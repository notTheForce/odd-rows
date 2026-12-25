// Looks through tables without any model and lists what stands out. It can't know what is wrong, only what is unusual. So every point goes
// to the agent, which has to answer it.

import type { Cell, Table } from './table'

/** rows: 0 if they weren't counted. weight: 3 for what is nearly always wrong, 1 for what is often fine. of: the columns it is about, none for the table as a whole. */
export type Point = { text: string; rows: number; weight: number; of?: string[] }
export type Look = { sheet: string; about: string; points: Point[] }

type Column = {
  name: string
  kind: 'date' | 'year' | 'number' | 'text'
  cells: Cell[]
  numbers: Float64Array // NaN where there is none
  counts: Map<string, number> // how often each value occurs. Empty if every row has its own
  isUnique: boolean
  isMany: boolean // nearly every row has its own value, or half of them do
  extra: number // if nearly every row has its own value: how many rows don't
  isId: boolean
  isUsed: boolean
  isJoined: boolean // a date that comes from another table
}
/** Rows in order of time: the period of every row, and how many rows each period has, with those that have none. */
type Time = {
  column: string
  unit: 'day' | 'month' | 'year'
  of: string[]
  series: { name: string; rows: number }[]
  days: string[]
  perDay: Map<string, number>
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['Sundays', 'Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays']
const DAY = 86_400_000
const ID = /(^|[ _-])(id|no|nr|number|key|code|zip|phone)$|(Id|ID|Key)$/
const TOTAL = /^\s*(grand |sub)?-?totals?\b|^\s*(sum|gesamt|summe)\s*$/i
const NO_DATE = /^(0001-01-01|1753-01-01|1899-12-3[01]|1900-01-01|1970-01-01)/
const OFTEN_BELOW = /temp|celsius|fahrenheit|(^|_)(lat|lon|lng|net)(_|$)|latitude|longitude|change|diff|delta|growth|profit|margin|balance|return|gain|loss|variance|deviation|altitude|elevation|offset/i
const TEST = /(^|[^\p{L}])(test|tests|testing|training|dummy|fake|demo|qa|sample|example)([^\p{L}]|$)/iu
const WHO = /name|customer|client|account|user|mail|company|contact|owner|vendor|supplier|patient|member|guest|buyer/i // a QA engineer is no test, a customer called QA is
const SAME_PLACE = [
  ['usa', 'us', 'unitedstates', 'unitedstatesofamerica', 'america'], ['uk', 'unitedkingdom', 'greatbritain', 'gb', 'england'],
  ['uae', 'unitedarabemirates'], ['netherlands', 'thenetherlands', 'holland'], ['czechia', 'czechrepublic'], ['southkorea', 'korea', 'republicofkorea'],
  ['russia', 'russianfederation'], ['germany', 'deutschland', 'de'],
]

const show = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: Math.abs(value) < 100 ? 3 : 0 })
const percent = (part: number) => (part > 0 && part < 0.01 ? 'less than 1%' : `${show(Math.round(part * 100))}%`)
const exactly = (count: number) => `${show(count)} row${count === 1 ? '' : 's'}`
let share = 1 // how many rows of the table one row at hand stands for. More than 1 if it's a sample
const roughly = (count: number) => (share === 1 ? show(count) : show(Number((count * share).toPrecision(2))))
const rowsOf = (count: number) => (share === 1 ? exactly(count) : `about ${roughly(count)} rows`)
const some = (names: string[], most = 3) => names.slice(0, most).join(', ') + (names.length > most ? ` and ${names.length - most} more` : '')
const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1] ?? NaN
const add = (map: Map<string, number>, key: string, count = 1) => map.set(key, (map.get(key) ?? 0) + count)
const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

/** 2025-06 becomes June 2025, 2025-06-24 becomes 24 June 2025. */
function called(period: string): string {
  const [year = '', month, day] = period.split('-')
  return [day === undefined ? '' : `${Number(day)} `, month === undefined ? '' : `${MONTHS[Number(month) - 1]} `, year].join('')
}
/** Neighbours are told as one: 25 June 2025 to 30 June 2025. */
function calledAll(periods: string[], all: string[]): string {
  const at = new Map(all.map((one, n) => [one, n]))
  const groups: string[][] = []
  for (const one of periods) {
    const last = groups[groups.length - 1]
    if (last !== undefined && at.get(one) === (at.get(last[last.length - 1] ?? '') ?? -9) + 1) last.push(one)
    else groups.push([one])
  }
  return some(groups.map(group => (group.length === 1 ? called(group[0] ?? '') : `${called(group[0] ?? '')} to ${called(group[group.length - 1] ?? '')}`)), 4)
}

export function toNumber(cell: Cell): number {
  if (typeof cell === 'number') return cell
  if (cell === '') return NaN
  const plain = Number(cell)
  if (!Number.isNaN(plain)) return plain
  const digits = cell.replace(/[$€£\s,]/g, '').replace(/%$/, '')
  return digits === '' ? NaN : Number(digits)
}

function study(name: string, cells: Cell[], isUsed: boolean, isFirst: boolean, isJoined = false): Column {
  const filled: Cell[] = []
  for (let n = 0; n < cells.length && filled.length < 400; n += Math.max(1, Math.floor(cells.length / 1000))) {
    const cell = cells[n]
    if (cell !== undefined && cell !== '') filled.push(cell)
  }
  const most = (test: (cell: Cell) => boolean) => filled.length > 0 && filled.filter(test).length >= filled.length * 0.8
  const isDay = (cell: Cell) => (/^\d+$/.test(String(cell)) ? /date|day|(^|_)dt/i.test(name) && String(cell).length === 8 : true) && toDay(cell, true) !== ''
  const kind = most(isDay) ? 'date'
    : /year|season/i.test(name) && most(cell => /^(19|20)\d\d$/.test(String(cell))) ? 'year'
    : most(cell => !Number.isNaN(toNumber(cell))) ? 'number' : 'text'
  const counts = new Map<string, number>()
  let isMany = false
  let last = ''
  let run = 0 // files are often sorted, so equal values stand together
  for (let n = 0; n < cells.length; n++) {
    const cell = String(cells[n])
    if (cell === last) {
      run += 1
      continue
    }
    if (last !== '') add(counts, last, run)
    last = cell
    run = 1
    if (n > 20_000 && n < 20_100 && counts.size > n * 0.94) {
      isMany = true
      break
    }
  }
  if (last !== '' && !isMany) add(counts, last, run)
  isMany ||= cells.length > 20 && counts.size > cells.length * 0.8
  const isKey = isFirst || ID.test(name)
  // The first column is often a key, with its own value in every row. If only a few rows share theirs, that's worth a look.
  const own = isMany && isKey ? (counts.size > 0 && cells.length <= 20_000 ? counts.size : new Set(cells).size) : 0
  const isUnique = own === cells.length || (isMany && !isKey && counts.size === cells.length && kind !== 'number')
  isMany ||= counts.size > cells.length * 0.5
  if (isUnique) counts.clear()
  const canBeKey = isFirst && kind !== 'date' && !(kind === 'number' && filled.some(cell => toNumber(cell) % 1 !== 0))
  return {
    name, kind, cells, counts, isUnique, isMany, isUsed, isJoined, extra: canBeKey && own > cells.length * (ID.test(name) ? 0.8 : 0.97) ? cells.length - own : 0,
    isId: isUnique || (ID.test(name) && kind !== 'date'),
    numbers: kind === 'number' ? Float64Array.from(cells, toNumber) : new Float64Array(0),
  }
}

const NUMBERS = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d\d(?=$| ))/
/** The day of a cell as 2025-06-30, or '' if it holds none. A month such as 2025-06 or Jun 2025 stands for its first day. */
function toDay(cell: Cell, isDayFirst: boolean): string {
  const text = String(cell)
  if (/^\d{4}-\d\d-\d\d/.test(text)) return text.slice(0, 10)
  const day = (year = '', month = '', date = '1') => {
    const [m, d] = [Number(month), Number(date)]
    const full = year.length === 2 ? `${Number(year) < 70 ? 20 : 19}${year}` : year
    return m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${full}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : ''
  }
  const plain = /^((?:19|20)\d\d)([-/])(\d{1,2})(?:\2(\d{1,2}))?(?!\d)/.exec(text) ?? /^((?:19|20)\d\d)()(\d\d)(\d\d)$/.exec(text)
  if (plain !== null) return day(plain[1], plain[3], plain[4])
  const numbers = NUMBERS.exec(text)
  if (numbers !== null) return isDayFirst ? day(numbers[4], numbers[3], numbers[1]) || day(numbers[4], numbers[1], numbers[3]) : day(numbers[4], numbers[1], numbers[3]) || day(numbers[4], numbers[3], numbers[1])
  const words = /^(?:(\d{1,2})[ -])?([a-z]{3,9})\.?[ -](?:(\d{1,2}),? )?(\d{4}|\d\d$)/i.exec(text)
  const month = words === null ? -1 : MONTHS.findIndex(name => name.toLowerCase().startsWith((words[2] ?? '').toLowerCase()))
  return month === -1 ? '' : day(words?.[4], String(month + 1), words?.[1] ?? words?.[3])
}

function timeOf(columns: Column[], points: Point[], today: string): Time | null {
  const fit = [...columns.filter(one => one.kind === 'date' && one.counts.size !== 1), ...columns.filter(one => one.kind === 'year' && one.counts.size > 2)]
  const column = fit.find(one => one.isUsed) ?? fit[0]
  if (column === undefined) return null
  const [days, perDay] = [[] as string[], new Map<string, number>()]
  let of = column.cells.map(String)
  let unit: Time['unit'] = 'year'
  if (column.kind === 'date') {
    const sample = String(column.cells.find(cell => cell !== '') ?? '')
    const parts = NUMBERS.test(sample) ? column.cells.map(cell => NUMBERS.exec(String(cell))) : []
    const [dayFirst, monthFirst] = [1, 3].map(n => parts.filter(part => Number(part?.[n]) > 12).length) as [number, number]
    if (dayFirst > 0 && monthFirst > 0) {
      points.push({ of: [column.name], weight: 3, rows: Math.min(dayFirst, monthFirst), text: `${column.name} mixes two ways to write a date: in ${rowsOf(dayFirst)} the day comes first, in ${rowsOf(monthFirst)} the month.` })
    }
    // 03.04.2025 and 03-04-2025 are mostly April, 03/04/2025 mostly March, unless other rows say so.
    const isDayFirst = dayFirst + monthFirst > 0 ? dayFirst >= monthFirst : /\d[.-]\d/.test(sample)
    let [late, before, day] = [0, '' as Cell, '']
    for (const cell of column.cells) {
      if (cell !== before) day = toDay(cell, isDayFirst)
      before = cell
      if (day > today) late += 1
      days.push(day)
      if (day !== '') add(perDay, day)
    }
    // 1 January 1970 and the like are stand-ins, unless they fit in with the dates around them.
    const none = [...perDay].filter(([date]) => NO_DATE.test(date)).filter(([date, rows]) => {
      const others = [...perDay].filter(([other]) => other !== date)
      return !others.some(([other]) => Math.abs(Date.parse(other) - Date.parse(date)) < 366 * DAY) || rows >= Math.max(5, median(others.map(([, count]) => count)) * 5)
    })
    for (const [date] of none) {
      perDay.delete(date)
      days.forEach((one, r) => one === date && (days[r] = ''))
    }
    for (const [date, rows] of none) points.push({ of: [column.name], weight: 3, rows, text: `${column.name} is ${called(date)} in ${rowsOf(rows)}, a date that programs fill in when they have none.` })
    if (late > 0) points.push({ of: [column.name], weight: 2, rows: late, text: `${column.name} is later than today in ${rowsOf(late)}.` })
    const known = [...perDay.keys()].sort()
    const length = (Date.parse(known[known.length - 1] ?? '') - Date.parse(known[0] ?? '')) / DAY + 1
    unit = length > 92 || (length > 45 && column.cells.length < length * 10) ? 'month' : 'day'
    of = unit === 'month' ? days.map(one => one.slice(0, 7)) : days
  }
  const counts = new Map<string, number>()
  if (column.kind === 'date') for (const [day, count] of perDay) add(counts, unit === 'month' ? day.slice(0, 7) : day, count)
  else for (const one of of) if (one !== '') add(counts, one)
  const names = [...counts.keys()].sort()
  const series: Time['series'] = []
  for (let at = names[0] ?? ''; at !== '' && at <= (names[names.length - 1] ?? '') && series.length < 1000; ) {
    series.push({ name: at, rows: counts.get(at) ?? 0 })
    const [year = 0, month = 1, day = 1] = at.split('-').map(Number)
    at = new Date(Date.UTC(year + (unit === 'year' ? 1 : 0), month - 1 + (unit === 'month' ? 1 : 0), day + (unit === 'day' ? 1 : 0)))
      .toISOString().slice(0, { year: 4, month: 7, day: 10 }[unit])
  }
  return { column: column.name, unit, of, series, days, perDay }
}

/** Whether nearly all of these counts are the same, such as one row a day. Then even a small gap is one. */
function isRegular(counts: number[]): boolean {
  const some = counts.filter(count => count > 0)
  const usual = median([...some])
  return some.length > 5 && some.filter(count => count === usual).length >= some.length * 0.9
}

/** Periods without rows, and periods with far more or fewer rows than those around them. */
function overTime({ column, unit, series, perDay }: Time, size: number): Point[] {
  const points: Point[] = []
  const all = series.map(one => one.name)
  const isSteady = isRegular(series.map(one => one.rows))
  // A gap only counts where there are rows around it, so not in the thin first years of something that grew.
  const gaps = series.filter((one, n) => one.rows === 0 && (isSteady || median(series.slice(Math.max(0, n - 3), n + 4).map(other => other.rows)) >= Math.max(5, size / series.length / 10)))
  if (gaps.length > 0 && gaps.length <= series.length / 4) points.push({ weight: 3, rows: 0, text: `There are no rows at all for ${calledAll(gaps.map(one => one.name), all)}.` })
  if (unit !== 'day') {
    for (const [n, one] of series.entries()) {
      const around = series.slice(Math.max(0, n - 2), n + 3).filter(other => other !== one).map(other => other.rows)
      const [usual, before, after] = [median([...around]), series[n - 1]?.rows, series[n + 1]?.rows]
      if (before === undefined || after === undefined || Math.abs(one.rows - usual) < Math.max(20, size * 0.01)) continue
      const isHigh = one.rows >= usual * 1.7 && one.rows >= Math.max(before, after) * 1.4
      const isLow = one.rows > 0 && one.rows <= usual * 0.5 && one.rows <= Math.min(before, after) * 0.65
      if (isHigh || isLow) points.push({ weight: 2, rows: Math.abs(one.rows - usual), text: `${called(one.name)} has ${rowsOf(one.rows)}. The ${unit}s around it have about ${roughly(usual)}.` })
    }
  }
  const sorted = [...perDay.keys()].sort()
  const [first = '', last = ''] = [sorted[0], sorted[sorted.length - 1]]
  if (unit === 'month') {
    // Rows on nearly every day, but in one month only on a few of them.
    const daysIn = new Map<string, number>()
    for (const day of sorted) add(daysIn, day.slice(0, 7))
    const usual = median([...daysIn.values()])
    const rowsIn = new Map(series.map(one => [one.name, one.rows]))
    const thin = [...daysIn].filter(([month, count]) => count <= usual * 0.6 && (rowsIn.get(month) ?? 0) >= 100 && month !== last.slice(0, 7) && month !== first.slice(0, 7)).map(([month]) => month)
    if (usual >= 25 && thin.length > 0 && thin.length < daysIn.size / 2) {
      points.push({ weight: 3, rows: 0, text: `In ${calledAll(thin, all)} there are rows on only ${show(daysIn.get(thin[0] ?? '') ?? 0)} days of the month, in other months on about ${show(usual)}.` })
    }
    if (usual >= 25 && Number(last.slice(8)) < 25) points.push({ of: [column], weight: 1, rows: 0, text: `The last month isn't complete: the rows end on ${called(last)}.` })
  }
  // Single days, against the same weekday in the weeks around it.
  const length = (Date.parse(last) - Date.parse(first)) / DAY + 1
  const isSame = isRegular([...perDay.values()])
  const isAlways = sorted.length >= length * 0.9
  if (sorted.length < 14 || !(isAlways || (isSame && sorted.length >= length * 0.6))) return points
  const missing: string[] = []
  let expected = 0 // days without rows by pure chance, with so few rows a day
  const allDays = Array.from({ length }, (_, n) => new Date(Date.parse(first) + n * DAY).toISOString().slice(0, 10))
  // Not every business is open on every day of the week.
  const isOpen = WEEKDAYS.map((_, weekday) => {
    const dates = allDays.filter((_, n) => (new Date(first).getUTCDay() + n) % 7 === weekday)
    return isAlways || dates.filter(day => perDay.has(day)).length >= dates.length * 0.5
  })
  for (const [n, day] of allDays.entries()) {
    if (isOpen[(new Date(first).getUTCDay() + n) % 7] !== true) continue
    const rows = perDay.get(day) ?? 0
    const around = [-28, -21, -14, -7, 7, 14, 21, 28].map(step => perDay.get(allDays[n + step] ?? '')).filter(one => one !== undefined)
    const usual = median(around)
    if (usual > 0) expected += Math.exp(-usual)
    if (rows === 0 && (usual >= 5 || isSame) && !gaps.some(one => one.name === day || one.name === day.slice(0, 7))) missing.push(day)
    else if (around.length > 2 && usual >= 3 && (rows > usual || (n > 0 && n < length - 1)) && (rows >= usual * 5 || rows <= usual * 0.2) && Math.abs(rows - usual) >= Math.max(20, size * 0.0005)) {
      points.push({ weight: 2, rows: Math.abs(rows - usual), text: `${called(day)} has ${rowsOf(rows)}. Other ${WEEKDAYS[new Date(day).getUTCDay()]} around it have about ${roughly(usual)}.` })
    }
  }
  // Without weekends, single missing days are mostly holidays.
  const isLong = missing.some((day, n) => n > 1 && Date.parse(day) - Date.parse(missing[n - 2] ?? '') <= 4 * DAY)
  const isChance = !isSame && expected > 0.05 && missing.length <= 1 + 3 * expected
  if (missing.length > 0 && !isChance && (isAlways || isLong || missing.length <= 3)) {
    points.push({ weight: isAlways || isLong ? 3 : 1, rows: 0, text: `There are no rows for ${calledAll(missing, allDays)}, but for ${isAlways ? 'every other day' : 'nearly every other day of the kind'}.` })
  }
  return points
}

/** Rows that are there twice, also under another id, and days that repeat each other. */
function copies(columns: Column[], time: Time | null, size: number): Point[] {
  const points: Point[] = []
  const share = (chosen: Column[]) => {
    const seen = new Map<string, number>()
    const keys = new Array<string>(size)
    for (let r = 0; r < size; r++) {
      let key = ''
      for (const column of chosen) key += `${column.cells[r]}\u0001`
      keys[r] = key
      add(seen, key)
    }
    const found = new Map<string, number>()
    let total = 0
    for (let r = 0; r < size; r++) {
      if (seen.get(keys[r] ?? '') === 1) continue
      total += 1
      if (time !== null) add(found, time.of[r] ?? '')
    }
    return { total, found }
  }
  let isCopied = false
  if (!columns.some(column => column.isUnique)) {
    const { total, found } = share(columns)
    const where = found.size === 1 ? `, all in ${called([...found.keys()][0] ?? '')}` : ''
    // Without a telling column, such as a number or a name, two rows can be the same by chance.
    const isTelling = columns.some(column => !column.isJoined && (column.isMany || ID.test(column.name)))
    isCopied = total > 4 && total > size * 0.01 && (isTelling || (time !== null && found.size <= time.series.length / 4))
    if (isCopied) points.push({ weight: 3, rows: Math.round(total / 2), text: `${rowsOf(total)} have an exact copy in the table${where}.` })
  }
  const key = columns.find(column => column.extra > 0)
  if (key !== undefined && !isCopied) {
    points.push({ weight: 3, rows: key.extra, text: `${key.name} is different in nearly every row, but ${rowsOf(key.extra)} ${key.extra === 1 ? 'repeats' : 'repeat'} a value that is there already.` })
  }
  const isKey = (column: Column) => column.isUnique || (column.isId && column.counts.size > size * 0.2)
  const [ids, rest] = [columns.filter(isKey), columns.filter(column => !isKey(column) && !column.isJoined)]
  // First with the date. Then without, if another column says enough, such as a name.
  const others = rest.filter(column => column.name !== time?.column)
  for (const [n, chosen] of [rest, others].entries()) {
    if (isCopied || ids.length === 0 || chosen.length < 2 || time === null || (n === 1 && !(others.length > 2 && others.some(column => column.kind === 'text' && column.isMany)))) continue
    const { found } = share(chosen)
    const shares = time.series.filter(one => one.rows >= 20).map(one => ({ ...one, part: (found.get(one.name) ?? 0) / one.rows }))
    const usual = median(shares.map(one => one.part))
    const high = shares.filter(one => (n === 0 ? one.part >= 0.2 && one.part >= Math.max(usual, 0.01) * 10 : one.part >= Math.max(0.3, usual * 3)))
    if (shares.length > 2 && high.length > 0 && high.length < shares.length / 2) {
      points.push({
        weight: 3, rows: Math.round(high.reduce((sum, one) => sum + one.part * one.rows, 0) / (2 - n)),
        text: `Leaving out ${some([...ids.map(id => id.name), ...(n === 1 ? [time.column] : [])])}: ${percent(Math.max(...high.map(one => one.part)))} of the rows in ${calledAll(high.map(one => one.name), time.series.map(one => one.name))} have a twin. In other ${time.unit}s it is ${percent(usual)}.`,
      })
      break
    }
  }
  // A few numbers from another series, such as credit notes among invoices.
  const isCode = (one: Column) => one.kind === 'text' && (ID.test(one.name) || one.isUnique) && !/^[0-9a-f]{8}-|^[0-9a-f]{16,}$|\s/i.test(String(one.cells[0]))
  for (const column of size < 20 ? [] : columns.filter(isCode)) {
    const kinds = new Map<string, { rows: number; such: string }>()
    const step = Math.max(1, Math.floor(size / 20_000))
    for (let r = 0; r < size && kinds.size < 6; r += step) {
      const cell = String(column.cells[r])
      const start = /^[A-Za-z]{1,6}(?=[-_ ]?\d)/.exec(cell)?.[0]?.toUpperCase() ?? (/^\d/.test(cell) ? 'a digit' : '')
      if (start === '') continue
      const kind = kinds.get(start)
      if (kind === undefined) kinds.set(start, { rows: 1, such: cell })
      else kind.rows += 1
    }
    const [main, ...few] = [...kinds].sort((a, b) => b[1].rows - a[1].rows)
    const rows = few.reduce((sum, [, one]) => sum + one.rows, 0)
    if (step > 1 || main === undefined || few.length === 0 || few.length > 2 || rows > size * 0.2) continue
    const start = (name: string) => (name === 'a digit' ? name : `"${name}"`)
    points.push({ weight: 2, rows, text: `${column.name} starts with ${few.map(([name, one]) => `${start(name)} in ${rowsOf(one.rows)}, such as "${one.such}"`).join(', and with ')}. All others start with ${start(main[0])}.` })
  }
  if (time === null || time.days.length === 0) return points
  const { perDay } = time
  const sorted = [...perDay.keys()].sort()
  // Only days with as many rows as the day before can be the same as it.
  const alike = new Set(sorted.flatMap((day, n) => (n > 0 && perDay.get(day) === perDay.get(sorted[n - 1] ?? '') ? [day, sorted[n - 1] ?? ''] : [])))
  const amounts = columns.filter(column => column.kind === 'number' && !column.isId && column.counts.size > 9).slice(0, 6)
  if (alike.size < 2 || amounts.length === 0) return points
  const perColumn = amounts.map(({ numbers }) => {
    const held = new Map<string, number[]>()
    for (let r = 0; r < size; r++) {
      const day = time.days[r] ?? ''
      if (!alike.has(day)) continue
      const list = held.get(day)
      if (list === undefined) held.set(day, [numbers[r] ?? NaN])
      else list.push(numbers[r] ?? NaN)
    }
    return new Map([...held].map(([day, list]) => [day, list.length > 1 && list.every(one => one === list[0]) ? '' : list.sort((a, b) => a - b).join()]))
  })
  const repeats = (day: string, n: number) =>
    perColumn.map((held, c) => ({ name: amounts[c]?.name ?? '', now: held.get(day) }))
      .filter((one, c) => n > 0 && one.now !== undefined && one.now === perColumn[c]?.get(sorted[n - 1] ?? '') && Number(one.now) !== 0)
      .map(one => one.name)
  const same = sorted.map((day, n) => ({ day, names: repeats(day, n) })).filter(one => one.names.length > 1 || (one.names.length === 1 && amounts.length === 1 && (perDay.get(one.day) ?? 0) > 4))
    // With one row per date, two of several columns can match by chance.
    .filter(one => (perDay.get(one.day) ?? 0) > 2 || (size === sorted.length && one.names.length === amounts.length))
  const names = amounts.map(one => one.name).filter(name => same.every(one => one.names.includes(name)))
  if (same.length > 0 && same.length < sorted.length / 2 && names.length > 0) {
    const days = same.map(one => one.day)
    const start = sorted[sorted.indexOf(days[0] ?? '') - 1] ?? ''
    const isOneBlock = sorted.indexOf(days[days.length - 1] ?? '') - sorted.indexOf(start) === days.length
    points.push({
      of: names, weight: 3, rows: days.reduce((sum, day) => sum + (perDay.get(day) ?? 0), 0),
      text: `${calledAll(days, sorted)}: ${some(names)} ${names.length === 1 ? 'has' : 'have'} exactly the same values as ${isOneBlock ? called(start) : 'the date before'}.`,
    })
  }
  return points
}

type Typical = { period: string; list: number[]; middle: number } // the values of a period in order, and the one in the middle

/** The periods where the values are far from those in the others. */
function unusual(typical: Typical[], isByDay: boolean): { usual: number; off: Typical[] } {
  const usual = median(typical.map(one => one.middle))
  const spread = median(typical.map(one => Math.abs(one.middle - usual)))
  if (!(usual > 0)) return { usual, off: [] }
  const quarter = (one: Typical, part: number) => one.list[Math.floor((one.list.length - 1) * part)] ?? NaN
  const [low, high] = [median(typical.map(one => quarter(one, 0.25))), median(typical.map(one => quarter(one, 0.75)))]
  const far = typical.map(one => {
    const { middle } = one
    if (middle >= usual * 5) return quarter(one, 0.25) > high
    if (middle <= usual * 0.2) return quarter(one, 0.75) < low
    // A smaller step counts if the other periods hardly differ.
    return !isByDay && typical.length >= 6 && (usual >= 10 || usual % 1 !== 0) && spread <= usual * 0.08 && Math.abs(middle - usual) >= Math.max(usual * 0.25, spread * 5)
  })
  // Where it starts or ends there is a jump. Otherwise it's slow growth.
  const change = (a: number, b: number) => Math.abs(Math.log(Math.max(a, 1e-9) / Math.max(b, 1e-9)))
  const isJump = (from: number, step: number) => {
    let at = from
    while (far[at] === true) at += step
    const [inside, outside] = [typical[at - step], typical[at]]
    return inside === undefined || outside === undefined ? null : change(inside.middle, outside.middle) >= change(inside.middle, usual) / 2
  }
  const off = typical.filter((_, n) => far[n] === true && isJump(n, 1) !== false && isJump(n, -1) !== false)
  return { usual, off: off.length < typical.length / 2 ? off : [] }
}

/** For tables with one row per period, such as a sheet of monthly sums: the values that are far from those around them. */
function odd(name: string, numbers: Float64Array, time: Time): Point[] {
  const at = new Map(time.of.map((period, r) => [period, numbers[r] ?? NaN]))
  const list = time.series.map(one => ({ ...one, value: at.get(one.name) ?? NaN }))
  const steps = time.unit === 'day' ? [-21, -14, -7, 7, 14, 21] : [-3, -2, -1, 1, 2, 3]
  const all = list.map((one, n) => {
    const around = median(steps.map(step => list[n + step]?.value ?? NaN).filter(value => !Number.isNaN(value)))
    return { ...one, around, change: Math.abs(Math.log(one.value / around)) }
  }).filter(one => one.value > 0 && one.around > 0)
  const usual = median(all.map(one => one.change))
  const off = all.filter(one => one.change >= Math.max(Math.log(2.5), usual * 8))
  if (all.length < 6 || off.length > Math.max(3, all.length * 0.05)) return []
  return off.map(one => ({ of: [name], weight: 3, rows: 1, text: `${name} is ${show(one.value)} in ${called(one.name)}. ${time.unit === 'day' ? `Other ${WEEKDAYS[new Date(one.name).getUTCDay()]} around it have` : `The ${time.unit}s around it have`} about ${show(one.around)}.` }))
}

/** Values that come up too often, are on another scale for a while, or don't belong into their column. */
function values(columns: Column[], time: Time | null, size: number): Point[] {
  const points: Point[] = []
  const zero: { name: string; rows: number; lowest: number }[] = []
  const blank: { name: string; rows: number }[] = []
  const all = time?.series.map(one => one.name) ?? []
  for (const { name, kind, cells, numbers, counts, isUnique, isId, isUsed } of columns) {
    const of = [name]
    const [top, second] = [...counts].sort((a, b) => b[1] - a[1])
    let often: Point | null = null
    if (top !== undefined && !NO_DATE.test(top[0]) && counts.size >= 20 && !(kind === 'number' && Number(top[0]) === 0) && top[1] >= Math.max(30, size * 0.003) && top[1] >= (second?.[1] ?? 0) * 3) {
      often = {
        ...(kind === 'number' && !isId ? { of } : {}), weight: 3, rows: top[1],
        text: `${name} is ${kind === 'text' ? `"${top[0]}"` : top[0]} in ${rowsOf(top[1])}. The next most common value comes ${share === 1 ? '' : 'about '}${roughly(second?.[1] ?? 0)} times.`,
      }
      points.push(often)
    }
    const empty = cells.filter(cell => cell === '').length
    if (empty >= size * 0.01 && (empty > 2 || empty > size * 0.05) && empty < size * 0.6) {
      const found = new Map<string, number>()
      if (time !== null) cells.forEach((cell, r) => cell === '' && add(found, time.of[r] ?? ''))
      const mostly = (time?.series ?? []).filter(one => one.rows > 0 && (found.get(one.name) ?? 0) >= one.rows * 0.6)
      const isLate = mostly.length > 0 && mostly.reduce((sum, one) => sum + (found.get(one.name) ?? 0), 0) >= empty * 0.8 && mostly.length < all.length / 2
      if (isLate) points.push({ of, weight: 3, rows: empty, text: `${name} is empty in ${rowsOf(empty)}, nearly all of them in ${calledAll(mostly.map(one => one.name), all)}.` })
      else if (isUsed) blank.push({ name, rows: empty })
    }
    if (kind === 'text' && counts.size > 1 && counts.size <= 2000) {
      const ways = new Map<string, string[]>()
      for (const value of counts.keys()) {
        const key = bare(value)
        const place = counts.size <= 300 ? SAME_PLACE.findIndex(names => names.includes(key)) : -1
        const way = place === -1 ? key : `place ${place}`
        ways.set(way, [...(ways.get(way) ?? []), value])
      }
      const several = [...ways].filter(([way, names]) => way !== '' && names.length > 1).map(([, names]) => names)
      const names = several[0]
      if (names !== undefined) points.push({ of, weight: 3, rows: Math.min(...names.map(one => counts.get(one) ?? 0)), text: `${name} is written in more than one way: ${names.map(one => `"${one}" (${rowsOf(counts.get(one) ?? 0)})`).join(', ')}${several.length > 1 ? ` and ${several.length - 1} more like this` : ''}.` })
      const flags = [...counts.keys()].map(value => value.toLowerCase())
      if (flags.length <= 6 && [/^[tf]$/, /^[yn]$/, /^(true|false)$/, /^(yes|no)$/, /^[01]$/].filter(kinds => flags.some(flag => kinds.test(flag))).length > 1) {
        points.push({ of, weight: 3, rows: 0, text: `${name} mixes different ways to say yes and no: ${[...counts].map(([value, n]) => `"${value}" (${rowsOf(n)})`).join(', ')}.` })
      }
      if (counts.size <= 10 && /currency|(^|_)(curr|unit|uom)(_|$)/i.test(name)) points.push({ weight: 3, rows: second?.[1] ?? 0, text: `${name} holds more than one: ${[...counts].map(([value, n]) => `${value} (${rowsOf(n)})`).join(', ')}.` })
    }
    if (kind === 'text' && !ID.test(name) && WHO.test(name) && !/product|item|job|role|title|depart|categor|course/i.test(name)) {
      const tests = [...(isUnique ? new Set(cells.map(String)) : counts.keys())].filter(value => value.length < 60 && TEST.test(value))
      const rows = isUnique ? tests.length : tests.reduce((sum, value) => sum + (counts.get(value) ?? 0), 0)
      if (rows >= Math.max(2, size * 0.005) && rows <= size * 0.1 && tests.length <= 20) points.push({ weight: 2, rows, text: `${name} looks like a test in ${rowsOf(rows)}, such as "${tests[0]}".` })
    }
    if (kind !== 'number' || isUnique) continue
    const strange = cells.filter(cell => typeof cell === 'string' && cell !== '' && Number.isNaN(toNumber(cell)) && !TOTAL.test(cell))
    const asText = cells.some(cell => typeof cell === 'number') ? cells.filter(cell => typeof cell === 'string' && cell !== '') : []
    if (strange.length > 0) points.push({ of, weight: 2, rows: strange.length, text: `${name} holds something other than a number in ${rowsOf(strange.length)}, such as "${strange[0]}".` })
    else if (asText.length > 0) points.push({ of, weight: 3, rows: asText.length, text: `${name} is a number stored as text in ${rowsOf(asText.length)}, such as "${asText[0]}".` })
    const zeroes = counts.get('0') ?? 0
    if (zeroes > 0 && counts.size <= 11 && /rating|score|csat|stars|grade/i.test(name) && !counts.has('10')) points.push({ of, weight: 3, rows: zeroes, text: `${name} is 0 in ${rowsOf(zeroes)}. The other values are ${[...counts.keys()].filter(value => value !== '0').sort().join(', ')}.` })
    if (isId || (counts.size < 20 && size > 200)) continue
    const sorted = numbers.filter(value => !Number.isNaN(value)).sort()
    const [highest = 0, high = 0, middle = 0] = [sorted[sorted.length - 1], sorted[Math.floor(sorted.length * 0.95)], sorted[sorted.length >> 1]]
    const atTop = sorted.length - sorted.indexOf(highest)
    if (atTop >= 5 && middle > 0 && (highest >= Math.max(high, middle) * 5 || highest >= middle * 20)) points.push({ of, weight: 3, rows: atTop, text: `${name} is exactly ${show(highest)} in ${rowsOf(atTop)}, its highest value. Half of the values are below ${show(middle)}.` })
    const below = sorted.findIndex(value => value >= 0)
    const cantBe = /minute|hour|second|duration|days|(^|_)age(_|$)|count|qty|quantity|price|seats|users/i.test(name)
    if (below >= Math.max(2, size * 0.002) && (cantBe || (below <= size * 0.02 && !OFTEN_BELOW.test(name)))) points.push({ of, weight: cantBe ? 2 : 1, rows: below, text: `${name} is below 0 in ${rowsOf(below)}, down to ${show(sorted[0] ?? 0)}.` })
    const zeros = sorted.lastIndexOf(0) - sorted.indexOf(0) + 1
    const lowest = sorted.find(value => value > 0) ?? 0
    if (sorted[Math.max(0, below)] === 0 && zeros >= sorted.length * 0.01 && middle > 0 && lowest >= middle * 0.2 && (middle >= 10 || lowest % 1 !== 0 || lowest > 1)) zero.push({ name, rows: zeros, lowest })
    if (time === null || size > 300_000) continue
    if (time.series.length > 5 && time.series.every(one => one.rows < 2)) points.push(...odd(name, numbers, time))
    if (sorted.length > 0 && below > size * 0.02) continue // a scale only makes sense without a minus
    const perPeriod = new Map<string, number[]>()
    numbers.forEach((value, r) => {
      const period = time.of[r] ?? ''
      if (Number.isNaN(value) || period === '') return
      const list = perPeriod.get(period)
      if (list === undefined) perPeriod.set(period, [value])
      else list.push(value)
    })
    const typical = [...perPeriod].filter(([, list]) => list.length >= (size < 1000 ? 5 : 20)).map(([period, list]) => ({ period, list, middle: median(list) }))
    const { usual, off } = unusual(typical, time.unit === 'day')
    const rows = off.reduce((sum, one) => sum + (perPeriod.get(one.period)?.length ?? 0), 0)
    if (off.length > 0 && rows >= size * 0.005) {
      const change = (off[0]?.middle ?? 0) / usual
      const [what, weight] = change >= 2 || change <= 0.5 ? ['on another scale', 3] : [change > 1 ? 'unusually high' : 'unusually low', 2]
      points.push({ of, weight, rows, text: `${name} is ${what} in ${calledAll(off.map(one => one.period).sort(), all)}: typically ${show(off[0]?.middle ?? 0)}, in other ${time.unit}s ${show(usual)}.` })
    }
    const stuck = typical.filter(one => one.list.length >= 20).map(one => {
      let [best, most, run] = [0, 0, 0]
      one.list.forEach((value, n) => { // sorted by now, so equal values are neighbours
        run = value === one.list[n - 1] ? run + 1 : 1
        if (run > most) [best, most] = [value, run]
      })
      return { ...one, best, most }
    }).filter(one => one.best !== 0 && one.most >= one.list.length * 0.4 && one.most >= (counts.get(String(one.best)) ?? one.most) * 0.5)
    const one = stuck[0]
    if (one !== undefined && stuck.length < typical.length / 2 && counts.size >= 50) {
      if (often !== null) points.splice(points.indexOf(often), 1) // the same thing, told with less detail
      points.push({ of, weight: 3, rows: one.most, text: `${name} is exactly ${show(one.best)} in ${roughly(one.most)} of the ${rowsOf(one.list.length)} of ${called(one.period)}, and hardly ever in other ${time.unit}s.` })
    }
  }
  const [first, ...others] = blank.sort((a, b) => b.rows - a.rows)
  if (first !== undefined) {
    const more = others.length === 0 ? '' : ` There are also empty cells in ${some(others.map(one => `${one.name} (${roughly(one.rows)})`), 5)}.`
    points.push({ of: blank.map(one => one.name), weight: 1, rows: first.rows, text: `${first.name} is empty in ${rowsOf(first.rows)}.${more}` })
  }
  for (const rows of new Set(zero.map(one => one.rows))) {
    const same = zero.filter(one => one.rows === rows)
    points.push({ of: same.map(one => one.name), weight: (same[0]?.lowest ?? 0) >= 100 ? 2 : 1, rows, text: `${some(same.map(one => one.name))} ${same.length === 1 ? 'is' : 'are'} 0 in ${rowsOf(rows)}. The lowest other value is ${show(same[0]?.lowest ?? 0)}.` })
  }
  return points
}

/** A zero too many or a comma in the wrong place: exactly 10 or 100 times what the same customer or product always has. */
function zeros(columns: Column[], size: number): Point[] {
  const groups = columns.filter(one => one.kind === 'text' && !one.isUnique && one.counts.size > 1 && one.counts.size <= Math.min(2000, size / 3)).sort((a, b) => b.counts.size - a.counts.size)
  const amounts = columns.filter(one => one.kind === 'number' && !one.isId && one.counts.size >= 10).slice(0, 5)
  for (const group of size <= 100_000 ? groups.slice(0, 1) : []) for (const amount of amounts) {
    const held = new Map<string, number[]>()
    for (let r = 0; r < size; r++) {
      const [value = NaN, name] = [amount.numbers[r], String(group.cells[r])]
      if (!(value > 0) || name === '') continue
      const list = held.get(name)
      if (list === undefined) held.set(name, [value])
      else list.push(value)
    }
    const found: { name: string; value: number; usual: number }[] = []
    for (const [name, list] of held) {
      const usual = median([...list])
      if (list.length < 4 || usual < 10 || list.filter(one => Math.abs(one / usual - 1) < 0.1).length < list.length * 0.6) continue
      for (const value of list) if ([10, 100, 1000, 0.1, 0.01, 0.001].some(times => Math.abs(value / usual / times - 1) < 0.001)) found.push({ name, value, usual })
    }
    const [one] = found
    if (one === undefined || found.length > Math.max(3, size * 0.005)) continue
    const more = found.length > 1 ? ` ${found.length - 1} more like this.` : ''
    return [{ of: [amount.name], weight: 3, rows: found.length, text: `${amount.name} is ${show(one.value)} once for ${group.name} "${one.name}", which otherwise has ${show(one.usual)}.${more}` }]
  }
  return []
}

/** A value that is suddenly there, or far more common than before, such as a new name for an old product. */
function mix(columns: Column[], time: Time | null): Point[] {
  if (time === null) return []
  const points: Point[] = []
  for (const { name, kind, cells, counts } of columns) {
    if (kind !== 'text' || counts.size < 2 || counts.size > 60) continue
    const perPeriod = new Map<string, Map<string, number>>()
    for (let r = 0; r < cells.length; r++) {
      const period = time.of[r] ?? ''
      if (period === '') continue
      let found = perPeriod.get(period)
      if (found === undefined) perPeriod.set(period, (found = new Map<string, number>()))
      add(found, String(cells[r]))
    }
    const enough = Math.max(20, median(time.series.map(one => one.rows)) / 4)
    const periods = time.series.filter(one => one.rows >= enough).map(one => one.name)
    const best = { new: { gap: 0, value: '', from: '', before: 0, after: 0 }, more: { gap: 0, value: '', from: '', before: 0, after: 0 } }
    let peak = { gap: 0, value: '', periods: [] as string[], share: 0, usual: 0 }
    for (const value of counts.keys()) {
      const shares = periods.map(period => {
        const found = perPeriod.get(period) ?? new Map<string, number>()
        return (found.get(value) ?? 0) / [...found.values()].reduce((sum, n) => sum + n, 0)
      })
      // A lasting change: from then on the share is always higher than it ever was before. A season isn't one.
      const lowest = [...shares]
      for (let n = shares.length - 2; n >= 0; n--) lowest[n] = Math.min(shares[n] ?? 0, lowest[n + 1] ?? 0)
      let highest = Math.max(shares[0] ?? 0, shares[1] ?? 0)
      const start = shares.findIndex(share => share > 0)
      for (let n = 2; n < shares.length - 1; n++) {
        const kindOf = highest === 0 ? 'new' : 'more'
        const [before, after] = [highest === 0 ? 0 : median(shares.slice(Math.max(start, n - 6), n)), median(shares.slice(n))]
        if ((kindOf === 'new' || n - start > 1) && (lowest[n] ?? 0) > highest && after - before >= (highest === 0 ? 0.12 : 0.2) && (shares[n] ?? 0) - before > best[kindOf].gap) best[kindOf] = { gap: (shares[n] ?? 0) - before, value, from: periods[n] ?? '', before, after }
        highest = Math.max(highest, shares[n] ?? 0)
      }
      // Or a short peak.
      const usual = median([...shares])
      const spread = median(shares.map(one => Math.abs(one - usual)))
      const high = shares.flatMap((share, n) => (share - usual >= Math.max(0.25, spread * 8) ? [n] : []))
      const share = Math.max(...high.map(n => shares[n] ?? 0))
      if (shares.length > 5 && high.length > 0 && high.length <= Math.max(2, shares.length * 0.05) && share - usual > peak.gap) peak = { gap: share - usual, value, periods: high.map(n => periods[n] ?? ''), share, usual }
    }
    if (best.new.gap > 0) points.push({ of: [name], weight: 1, rows: 0, text: `${name} "${best.new.value}" only appears from ${called(best.new.from)} on, then with ${percent(best.new.after)} of the rows.` })
    if (best.more.gap > 0) points.push({ of: [name], weight: 2, rows: 0, text: `${name} "${best.more.value}" makes up ${percent(best.more.after)} of the rows from ${called(best.more.from)} on, before that ${percent(best.more.before)}.` })
    if (peak.gap > 0 && peak.periods.some(period => period !== best.more.from && period !== best.new.from)) {
      points.push({ of: [name], weight: 2, rows: 0, text: `${name} "${peak.value}" makes up ${percent(peak.share)} of the rows in ${calledAll(peak.periods, time.series.map(one => one.name))}, in other ${time.unit}s about ${percent(peak.usual)}.` })
    }
  }
  return points
}

/** Two amounts that go together, such as tax and subtotal, and stop doing so. Or two columns that are suddenly the same. */
function pairs(columns: Column[], time: Time | null, size: number): Point[] {
  if (time === null) return []
  const every = columns.filter(column => column.kind === 'number' && !column.isId && column.counts.size !== 1)
  const amounts = (every.filter(column => column.isUsed).length > 1 ? every.filter(column => column.isUsed) : every).slice(0, 5)
  const kinds = columns.filter(column => column.kind === 'text' && column.counts.size > 1 && column.counts.size <= 20).slice(0, 3)
  const groups: (Column | null)[] = kinds.length > 0 ? kinds : [null]
  const all = time.series.map(one => one.name)
  const step = Math.max(1, Math.floor(size / 20_000))
  const found: (Point & { change: number })[] = []
  const points: Point[] = []
  for (const [n, a] of amounts.entries()) for (const b of amounts.slice(n + 1)) {
    const same = new Map<string, [number, number]>()
    for (let r = 0; r < size; r += step) {
      const [x = NaN, y = NaN, period = ''] = [a.numbers[r], b.numbers[r], time.of[r]]
      if (Number.isNaN(x) || Number.isNaN(y) || period === '') continue
      const [equal, rows] = same.get(period) ?? [0, 0]
      same.set(period, [equal + (x === y ? 1 : 0), rows + 1])
    }
    const shares = [...same].filter(([, [, rows]]) => rows >= 20).map(([period, [equal, rows]]) => ({ period, part: equal / rows }))
    const usual = median(shares.map(one => one.part))
    const equal = shares.filter(one => one.part >= 0.9).map(one => one.period).sort()
    if (usual <= 0.5 && equal.length > 0 && equal.length < shares.length / 2) {
      points.push({ of: [a.name, b.name], weight: 3, rows: 0, text: `${a.name} and ${b.name} are the same in nearly every row of ${calledAll(equal, all)}, in other ${time.unit}s in ${percent(usual)} of the rows.` })
    }
    for (const group of groups) {
      const rate = new Map<string, Map<string, number[]>>()
      for (let r = 0; r < size; r += step) {
        const [x = NaN, y = NaN, period = ''] = [a.numbers[r], b.numbers[r], time.of[r]]
        if (!(x > 0 && y > 0) || period === '') continue
        const name = group === null ? '' : String(group.cells[r])
        let periods = rate.get(name)
        if (periods === undefined) rate.set(name, (periods = new Map<string, number[]>()))
        let list = periods.get(period)
        if (list === undefined) periods.set(period, (list = []))
        if (list.length < 200) list.push(Math.min(x, y) / Math.max(x, y))
      }
      for (const [name, periods] of rate) {
        const steady = [...periods].filter(([, list]) => list.length >= 15).map(([period, list]) => {
          const middle = median(list)
          return { period, middle, isSteady: list.filter(one => Math.abs(one / middle - 1) < 0.1).length >= list.length * 0.6 }
        }).filter(one => one.isSteady).sort((x, y) => (x.period < y.period ? -1 : 1))
        const start = steady[0]?.middle ?? NaN
        const other = steady.filter(one => one.middle >= start * 1.5 || one.middle <= start / 1.5)
        if (other.length === 0 || steady.length < 3) continue
        const later = other[0]?.middle ?? 0
        found.push({
          of: [a.name, b.name], weight: 3, rows: 0, change: Math.max(later / start, start / later),
          text: `${group === null ? '' : `For ${group.name} "${name}", `}${a.name} and ${b.name} are in another proportion in ${calledAll(other.map(one => one.period), all)}: ${percent(later)}, before that ${percent(start)}.`,
        })
      }
    }
  }
  return [...points, ...found.sort((a, b) => b.change - a.change).slice(0, 1).map(({ change: _, ...point }) => point)]
}

/** Rows that are totals of others. The label stands where a date belongs, or the other words of the row are missing. */
function totalRows(table: Table): boolean[] {
  const kinds = table.columns.map((name, c) => study(name, (table.cells[c] ?? []).slice(0, 2000), false, false).kind)
  const words = kinds.flatMap((kind, c) => (kind === 'number' ? [] : [c]))
  const cell = (c: number, r: number) => table.cells[c]?.[r] ?? ''
  return Array.from({ length: table.size }, (_, r) =>
    table.columns.some((_, c) => isTotal(cell(c, r)) && (kinds[c] !== 'text' || words.length === 1 || words.some(other => cell(other, r) === ''))))
}
const isTotal = (one: Cell) => typeof one === 'string' && one !== '' && one.charCodeAt(0) > 57 && one.length < 40 && TOTAL.test(one)

/** Tables that are read together: rows without a partner, and a date for those that have none of their own. */
function together(tables: Table[], isUsed: (name: string) => boolean): { tables: Table[]; points: Map<string, Point[]> } {
  const points = new Map<string, Point[]>()
  const isTime = (name: string, cells: Cell[]) => ['date', 'year'].includes(study(name, cells.slice(0, 2000), false, false).kind)
  const out = tables.map(table => {
    share = (table.total ?? table.size) / Math.max(1, table.size)
    let result = table
    for (const other of tables) {
      if (other === table || other.total !== undefined) continue
      for (const [c, name] of table.columns.entries()) {
        const at = other.columns.findIndex(one => one.toLowerCase() === name.toLowerCase())
        if (at === -1 || !ID.test(name)) continue
        const row = new Map((other.cells[at] ?? []).map((cell, r) => [String(cell), r]))
        if (row.size < other.size || other.size < 2) continue // it has to be the key of the other table
        const keys = table.cells[c] ?? []
        const lost = keys.filter(cell => cell !== '' && !row.has(String(cell))).length
        if (lost > 0 && lost < table.size * 0.5) points.set(table.sheet, [...(points.get(table.sheet) ?? []), { weight: 3, rows: lost, text: `${rowsOf(lost)} have a ${name} that isn't in ${other.sheet}.` }])
        if (result.columns.some((one, n) => isTime(one, result.cells[n] ?? []))) continue
        const times = other.columns.flatMap((one, n) => (isTime(one, other.cells[n] ?? []) ? [n] : []))
        const time = times.find(n => isUsed(other.columns[n] ?? '')) ?? times[0]
        if (time !== undefined) result = { ...result, columns: [...result.columns, other.columns[time] ?? ''], cells: [...result.cells, keys.map(cell => other.cells[time]?.[row.get(String(cell)) ?? -1] ?? '')] }
      }
    }
    return result
  })
  return { tables: out, points }
}

/**
 * What stands out in tables that are read together, the most suspicious first, and one line on what each holds. With the SQL that reads from
 * them, only what concerns the columns in it.
 */
export function look(given: Table[], today: string, sql = ''): Look[] {
  const used = new Set(sql.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [])
  const isUsed = (name: string) => sql === '' || used.has(name.toLowerCase())
  const { tables, points: lost } = together(given, isUsed)
  const looks = tables.map((table, n) => {
    const own = given[n]?.columns.length ?? 0
    share = (table.total ?? table.size) / Math.max(1, table.size)
    const points: Point[] = [...(lost.get(table.sheet) ?? [])]
    if (table.lost !== undefined) points.push({ weight: 3, rows: table.lost.rows, text: `${exactly(table.lost.rows)} of ${table.lost.from} ${table.lost.rows === 1 ? 'is' : 'are'} missing here, because a join finds no partner for ${table.lost.rows === 1 ? 'it' : 'them'}.` })
    const isSum = totalRows(table)
    const sums = isSum.filter(Boolean).length
    const hasSums = sums > 0 && sums < table.size * 0.2
    if (hasSums) {
      const label = table.cells.map(cells => cells[isSum.indexOf(true)] ?? '').find(isTotal)
      points.push({ weight: 3, rows: sums, text: `Between the data, ${rowsOf(sums)} ${sums === 1 ? 'is a total' : 'are totals'} of others, labelled for example "${label}".` })
    }
    const size = hasSums ? table.size - sums : table.size
    // A date from another table and the columns the SQL uses come first. Fourteen are enough, and it stays quick.
    const rank = (c: number) => (c >= own ? 2 : isUsed(table.columns[c] ?? '') ? 1 : 0)
    const order = table.columns.map((_, c) => c).sort((a, b) => rank(b) - rank(a) || a - b).slice(0, 14).sort((a, b) => a - b)
    const columns = order.map(c => {
      const cells = table.cells[c] ?? []
      return study(table.columns[c] ?? '', hasSums ? cells.filter((_, r) => !isSum[r]) : cells, isUsed(table.columns[c] ?? '') || c >= own, c === 0, c >= own)
    })
    const time = timeOf(columns, points, today)
    if (time !== null) points.push(...overTime(time, size))
    points.push(...copies(columns, time, size), ...pairs(columns, time, size), ...values(columns, time, size), ...zeros(columns, size), ...mix(columns, time))
    if (table.hiddenRows > 0) points.push({ weight: 2, rows: table.hiddenRows, text: `${rowsOf(table.hiddenRows)} are hidden in the sheet.` })
    if (table.isHidden) points.push({ weight: 2, rows: table.size, text: 'This sheet is hidden.' })
    const total = table.total ?? table.size
    if (/^(\d0{3,}|65535|65536|1048575)$/.test(String(total))) points.push({ weight: 2, rows: 0, text: `It has exactly ${show(total)} rows, which could be the limit of an export.` })
    const [first, last] = [time?.series[0]?.name, time?.series[time.series.length - 1]?.name]
    const days = [...(time?.perDay.keys() ?? [])].sort()
    const range = days.length > 0 ? ` from ${called(days[0] ?? '')} to ${called(days[days.length - 1] ?? '')}` : first === undefined ? '' : ` from ${first} to ${last}`
    const about = table.total === undefined ? exactly(table.size) : `a sample of ${show(table.size)} of ${exactly(table.total)}`
    const relevant = points.filter(point => point.of === undefined || point.of.some(isUsed)).sort((a, b) => b.weight - a.weight)
    return { sheet: table.sheet, about: `${about}${range}`, points: relevant.slice(0, 8).map(point => (share === 1 ? point : { ...point, rows: 0 })) }
  })
  share = 1
  // A dozen points are enough to answer.
  const best = new Set(looks.flatMap(one => one.points).sort((a, b) => b.weight - a.weight).slice(0, 12))
  return looks.map(one => ({ ...one, points: one.points.filter(point => best.has(point)) }))
}
