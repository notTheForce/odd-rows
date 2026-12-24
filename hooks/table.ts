// Reads a CSV or Excel file into columns, without any other software.

import type { EngineInterface } from 'claude-code'

/** A cell is a number only if the file says so: always text in a CSV, and dates are text like 2025-06-30 or 2025-06-30 14:05. */
export type Cell = string | number
export type Table = {
  sheet: string
  columns: string[]
  cells: Cell[][]
  size: number
  total?: number // if these are only a part of the rows
  lost?: { rows: number; from: string } // rows of the table it is made from that a join left behind
  hiddenRows: number
  isHidden: boolean
}

const PIECE = 4 * 1024 * 1024 // the most $.fs.read hands over at once
const LIMIT = 24 * 1024 * 1024

/** The tables in a file, or null if it is too large or of a kind this can't read. */
export async function readTables($: EngineInterface, path: string): Promise<Table[] | null> {
  const isCsv = /\.(csv|tsv)$/i.test(path)
  if (!isCsv && !/\.(xlsx|xlsm)$/i.test(path)) return null
  const { size } = await $.fs.stat(path)
  if (size > (isCsv ? LIMIT : LIMIT / 3)) return null
  if (isCsv) {
    const parts: string[] = []
    for (let offset = 0; offset < size; offset += PIECE) parts.push(await $.fs.read(path, { offset, length: PIECE }))
    return fromCsv(parts.join(''))
  }
  const bytes = new Uint8Array(size)
  for (let offset = 0; offset < size; offset += PIECE) {
    const { base64 } = await $.fs.read(path, { as: 'bytes', offset, length: PIECE })
    bytes.set(fromBase64(base64), offset)
  }
  return fromExcel(bytes)
}

const fromBase64 = (text: string): Uint8Array =>
  (Uint8Array as unknown as { fromBase64: (text: string) => Uint8Array }).fromBase64(text)

/** Puts rows into columns. The first row with at least two filled cells holds the names. */
function toTable(rows: Cell[][], sheet = '', hiddenRows = 0, isHidden = false): Table | null {
  const top = rows.findIndex(row => row.filter(cell => cell !== '').length > 1)
  const names = rows[top]
  if (names === undefined || rows.length - top < 3) return null
  const filled = rows.slice(top + 1).filter(row => row.length > 1 || (row.length === 1 && row[0] !== ''))
  const cells = names.map((_, c) => filled.map(row => row[c] ?? ''))
  const size = filled.length
  return { sheet, columns: names.map((name, n) => String(name).trim() || `column ${n + 1}`), cells, size, hiddenRows, isHidden }
}

export function fromCsv(text: string): Table[] {
  const body = text.replace(/^\uFEFF/, '')
  const first = body.slice(0, body.search(/\r?\n|$/))
  const separator = [',', ';', '\t', '|'].reduce((best, one) => (first.split(one).length > first.split(best).length ? one : best), ',')
  const rows: Cell[][] = []
  let open: string | null = null // a quoted value can hold line breaks
  for (const part of body.split('\n')) {
    const end = part.endsWith('\r') ? part.slice(0, -1) : part
    const line: string = open === null ? end : `${open}\n${end}`
    if (!line.includes('"')) {
      rows.push(line.split(separator))
      open = null
    } else if ((line.split('"').length - 1) % 2 === 1) {
      open = line
    } else {
      rows.push(quoted(line, separator))
      open = null
    }
  }
  const table = toTable(rows)
  return table === null ? [] : [table]
}

function quoted(line: string, separator: string): string[] {
  const out: string[] = []
  let at = 0
  while (at <= line.length) {
    if (line[at] === '"') {
      let end = at + 1
      while (end < line.length && !(line[end] === '"' && line[end + 1] !== '"')) end += line[end] === '"' ? 2 : 1
      out.push(line.slice(at + 1, end).replace(/""/g, '"'))
      at = line.indexOf(separator, end)
    } else {
      const end = line.indexOf(separator, at)
      out.push(line.slice(at, end === -1 ? undefined : end))
      at = end
    }
    if (at === -1) break
    at += 1
  }
  return out
}

// Excel files are zip archives with XML in them.

export function fromExcel(bytes: Uint8Array): Table[] {
  const files = unzip(bytes)
  const text = (name: string) => {
    const read = files.get(name)
    return read === undefined ? '' : new TextDecoder().decode(read())
  }
  const plain = (xml: string) =>
    xml.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
  const strings = [...text('xl/sharedStrings.xml').matchAll(/<si>([\s\S]*?)<\/si>/g)].map(match =>
    [...(match[1] ?? '').matchAll(/<t(?: [^>]*)?>([\s\S]*?)<\/t>/g)].map(part => plain(part[1] ?? '')).join(''),
  )
  const styles = text('xl/styles.xml')
  const custom = new Map([...styles.matchAll(/<numFmt [^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g)].map(match => [Number(match[1]), match[2] ?? '']))
  const isDate = [...(/<cellXfs[\s\S]*?<\/cellXfs>/.exec(styles)?.[0] ?? '').matchAll(/<xf [^>]*numFmtId="(\d+)"/g)].map(match => {
    const id = Number(match[1])
    return (id >= 14 && id <= 22) || /[ymd]/i.test((custom.get(id) ?? '').replace(/"[^"]*"|\[[^\]]*\]/g, ''))
  })
  const links = new Map([...text('xl/_rels/workbook.xml.rels').matchAll(/<Relationship [^>]*>/g)].map(match => [
    /Id="([^"]+)"/.exec(match[0])?.[1] ?? '', (/Target="([^"]+)"/.exec(match[0])?.[1] ?? '').replace(/^\/?(xl\/)?/, 'xl/')]))
  const tables: Table[] = []
  for (const [tag] of text('xl/workbook.xml').matchAll(/<sheet [^>]*>/g)) {
    const xml = text(links.get(/r:id="([^"]+)"/.exec(tag)?.[1] ?? '') ?? '')
    const rows: Cell[][] = []
    let hidden = 0
    for (const [, head = '', inner = ''] of xml.matchAll(/<row([^>]*)>([\s\S]*?)<\/row>/g)) {
      if (/hidden="(1|true)"/.test(head)) hidden += 1
      const row: Cell[] = []
      for (const [, attributes = '', content = ''] of inner.matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const letters = /r="([A-Z]+)/.exec(attributes)?.[1] ?? ''
        const at = letters === '' ? row.length : [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1
        while (row.length < at) row.push('')
        const kind = /t="(\w+)"/.exec(attributes)?.[1]
        const value = /<v>([\s\S]*?)<\/v>/.exec(content)?.[1]
        if (kind === 's') row[at] = strings[Number(value)] ?? ''
        else if (kind === 'inlineStr') row[at] = plain(content)
        else if (value === undefined) row[at] = ''
        else if (kind === 'str' || kind === 'e' || kind === 'd') row[at] = plain(value).replace('T', ' ')
        else row[at] = isDate[Number(/s="(\d+)"/.exec(attributes)?.[1])] === true ? asDate(Number(value)) : Number(value)
      }
      rows.push(row)
    }
    const table = toTable(rows, plain(/name="([^"]*)"/.exec(tag)?.[1] ?? ''), hidden, /state="(hidden|veryHidden)"/.test(tag))
    if (table !== null) tables.push(table)
  }
  return tables
}

/** Excel counts days since the end of 1899. */
function asDate(days: number): string {
  const text = new Date(Math.round((days - 25569) * 86_400) * 1000).toISOString()
  return days % 1 === 0 ? text.slice(0, 10) : text.slice(0, 16).replace('T', ' ')
}

/** The files in a zip archive, each unpacked only when asked for. */
function unzip(bytes: Uint8Array): Map<string, () => Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let end = bytes.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1
  const files = new Map<string, () => Uint8Array>()
  if (end < 0) return files
  let at = view.getUint32(end + 16, true)
  for (let left = view.getUint16(end + 10, true); left > 0 && view.getUint32(at, true) === 0x02014b50; left--) {
    const [isPacked, packed, unpacked] = [view.getUint16(at + 10, true) !== 0, view.getUint32(at + 20, true), view.getUint32(at + 24, true)]
    const [nameSize, extra, comment, local] = [28, 30, 32].map(n => view.getUint16(at + n, true)).concat(view.getUint32(at + 42, true)) as [number, number, number, number]
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameSize))
    files.set(name, () => {
      const from = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true)
      const data = bytes.subarray(from, from + packed)
      if (unpacked > 200_000_000) throw new Error('This file is too large.')
      return isPacked ? inflate(data, unpacked) : data
    })
    at += 46 + nameSize + extra + comment
  }
  return files
}

/** Lookup table for one Huffman code: for every next 15 bits, the symbol and its length. */
function codes(lengths: readonly number[]): Uint16Array {
  const count = new Array<number>(16).fill(0)
  for (const length of lengths) if (length > 0) count[length] = (count[length] ?? 0) + 1
  const next = new Array<number>(16).fill(0)
  for (let bits = 1, code = 0; bits < 16; bits++) next[bits] = code = (code + (bits > 1 ? count[bits - 1] ?? 0 : 0)) << 1
  const table = new Uint16Array(1 << 15)
  lengths.forEach((length, symbol) => {
    if (length === 0) return
    let code = next[length] ?? 0
    next[length] = code + 1
    let turned = 0 // the stream holds codes back to front
    for (let n = 0; n < length; n++, code >>= 1) turned = (turned << 1) | (code & 1)
    for (let n = turned; n < 1 << 15; n += 1 << length) table[n] = (symbol << 4) | length
  })
  return table
}

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258]
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0]
const BACK_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577]
const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15]

/** Unpacks DEFLATE data, RFC 1951. */
export function inflate(data: Uint8Array, size: number): Uint8Array {
  const out = new Uint8Array(size)
  let [at, held, bits, end] = [0, 0, 0, 0]
  const fill = () => {
    while (bits <= 16) {
      held |= (data[at++] ?? 0) << bits
      bits += 8
    }
  }
  const take = (count: number) => {
    if (count === 0) return 0
    fill()
    const value = held & ((1 << count) - 1)
    held >>>= count
    bits -= count
    return value
  }
  const symbol = (table: Uint16Array) => {
    fill()
    const entry = table[held & 0x7fff] ?? 0
    held >>>= entry & 15
    bits -= entry & 15
    return entry >> 4
  }
  for (let isLast = false; !isLast; ) {
    if (at > data.length + 4 || end > size) throw new Error('This file is damaged.')
    isLast = take(1) === 1
    const kind = take(2)
    if (kind === 0) {
      at -= bits >> 3 // back to the next whole byte
      held = bits = 0
      const length = (data[at] ?? 0) | ((data[at + 1] ?? 0) << 8)
      out.set(data.subarray(at + 4, at + 4 + Math.min(length, size - end)), end)
      at += 4 + length
      end += length
      continue
    }
    let [literals, backs] = [codes([]), codes([])]
    if (kind === 1) {
      literals = codes(Array.from({ length: 288 }, (_, n) => (n < 144 ? 8 : n < 256 ? 9 : n < 280 ? 7 : 8)))
      backs = codes(new Array<number>(30).fill(5))
    } else {
      const [many, backMany, order] = [take(5) + 257, take(5) + 1, take(4) + 4]
      const first = new Array<number>(19).fill(0)
      for (let n = 0; n < order; n++) first[ORDER[n] ?? 0] = take(3)
      const short = codes(first)
      const lengths: number[] = []
      while (lengths.length < many + backMany) {
        const code = symbol(short)
        if (code < 16) lengths.push(code)
        else {
          const value = code === 16 ? lengths[lengths.length - 1] ?? 0 : 0
          for (let n = code === 16 ? take(2) + 3 : code === 17 ? take(3) + 3 : take(7) + 11; n > 0; n--) lengths.push(value)
        }
      }
      literals = codes(lengths.slice(0, many))
      backs = codes(lengths.slice(many))
    }
    for (let code = symbol(literals); code !== 256; code = symbol(literals)) {
      if (code < 256) out[end++] = code
      else {
        const length = (LENGTH_BASE[code - 257] ?? 0) + take(LENGTH_EXTRA[code - 257] ?? 0)
        const back = symbol(backs)
        const from = end - ((BACK_BASE[back] ?? 1) + take(back < 4 ? 0 : (back >> 1) - 1))
        for (let n = 0; n < length; n++) out[end++] = out[from + n] ?? 0
      }
      if (end > size) throw new Error('This file is damaged.')
    }
  }
  return out
}
