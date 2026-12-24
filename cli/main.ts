// The same search without Claude Code: a command for every agent or script that can run one, and an MCP server for apps that can't.

import { spawn } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'

import { version } from '../.claude-plugin/plugin.json'
import { lookBehind } from '../hooks/dbt'
import { type Look, look } from '../hooks/look'
import { findProject, listModels } from '../hooks/project'
import { fromCsv, fromExcel } from '../hooks/table'

const HELP = `odd-rows looks through data without any AI and lists what stands out.

  odd-rows sales.csv                  a CSV, TSV or Excel file, or several
  odd-rows models/rpt_sales.sql       the tables behind a dbt model, through your dbt
  odd-rows --json sales.csv           the same for your own code
  odd-rows mcp                        an MCP server for apps that can't run commands

  --dbt "uv run dbt"                  how to start dbt, if it isn't found`

const LARGEST = 100_000_000 // bytes. Larger files take too much memory

const WHAT_NOW = `Unusual doesn't have to mean wrong. So look at the rows behind each point before you use numbers from this data:
- real, only if the rows themselves show the cause, such as a new store
- wrong, if the rows are certainly wrong
- unclear, otherwise. A likely story, such as a busy month, is still unclear.

Open your answer with the points that are wrong or unclear and change its numbers: what stands out, which numbers it changes, and whether these are corrected. Leave out the other points. Only leave out rows that are certainly wrong.`

const today = () => new Date().toISOString().slice(0, 10)

/** What the search needs from Claude Code, done by Node. */
const engine = {
  fs: {
    read: (path: string) => fs.readFile(path, 'utf8'),
    exists: (path: string) => fs.access(path).then(() => true, () => false),
    list: async (path: string) => (await fs.readdir(path, { withFileTypes: true })).map(one => ({ name: one.name, kind: one.isDirectory() ? 'dir' : 'file' })),
  },
  clock: { sleep: (ms: number) => new Promise<void>(done => void setTimeout(done, ms).unref()) },
  process: {
    async run(argv: string[], options: { cwd?: string } = {}) {
      const out = { stdout: '', stderr: '', exitCode: 0 }
      for await (const { stream, text } of start(argv, options.cwd, {}, code => (out.exitCode = code))) out[stream] += text
      return out
    },
    spawn: ({ argv, cwd, env }: { argv: string[]; cwd?: string; env?: Record<string, string> }) => start(argv, cwd, env ?? {}, () => {}),
  },
}

/** Runs a program and hands over what it prints. Leaving the loop ends it. */
async function* start(argv: string[], cwd: string | undefined, env: Record<string, string>, ended: (code: number) => void) {
  const child = spawn(argv[0] ?? '', argv.slice(1), { cwd, env: { ...process.env, ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const pieces: { stream: 'stdout' | 'stderr'; text: string }[] = []
  let [wake, isOver, problem] = [() => {}, false, null as Error | null]
  for (const stream of ['stdout', 'stderr'] as const) {
    child[stream].setEncoding('utf8').on('data', (text: string) => {
      pieces.push({ stream, text })
      wake()
    })
  }
  child.on('error', error => {
    ;[problem, isOver] = [error, true]
    wake()
  })
  child.on('close', code => {
    ended(code ?? 1)
    isOver = true
    wake()
  })
  try {
    for (;;) {
      const piece = pieces.shift()
      if (piece !== undefined) yield piece
      else if (problem !== null) throw problem
      else if (isOver) return
      else await new Promise<void>(done => (wake = done))
    }
  } finally {
    if (!isOver) child.kill()
  }
}

type Found = { file: string; looks: Look[] }

/** Goes through one file, or through the tables behind a dbt model. */
async function lookThrough(file: string, dbt: string): Promise<Found> {
  const path = resolve(file)
  const { size } = await fs.stat(path).catch(() => {
    throw new Error(`${file} doesn't exist.`)
  })
  if (/\.sql$/i.test(path)) {
    const $ = engine as never
    const project = await findProject($, dirname(path).replace(/\\/g, '/'))
    if (project === null) throw new Error(`${file} isn't in a dbt project.`)
    const name = path.replace(/^.*[\\/]|\.sql$/gi, '')
    const looks = await lookBehind($, project, dbt, await listModels($, project), name, today())
    if (looks === null) throw new Error(`dbt couldn't hand over the tables behind ${name}. They have to be built, and dbt has to work in this folder.`)
    return { file, looks }
  }
  if (!/\.(csv|tsv|xlsx|xlsm)$/i.test(path)) throw new Error(`${file} is no CSV, TSV or Excel file and no dbt model.`)
  if (size > LARGEST) throw new Error(`${file} is larger than ${LARGEST / 1e6} MB, too large for this.`)
  const bytes = await fs.readFile(path)
  const tables = /\.xls[xm]$/i.test(path) ? fromExcel(new Uint8Array(bytes)) : fromCsv(bytes.toString('utf8'))
  return { file, looks: look(tables, today()) }
}

/** The result in words, for the model that reads it. */
function inWords(all: readonly Found[]): string {
  let number = 0
  const parts = all.flatMap(({ file, looks }) =>
    looks.map(({ sheet, about, points }) => {
      const name = /\.sql$/i.test(file) ? sheet : looks.length > 1 ? `${file}, sheet ${sheet}` : file
      if (points.length === 0) return `${name}, ${about}: nothing stands out.`
      return `${name}, ${about}. This stands out:\n${points.map(point => `${(number += 1)}. ${point.text}`).join('\n')}`
    }),
  )
  return `${parts.join('\n\n')}\n\n${number > 0 ? WHAT_NOW : "That doesn't prove that the data is right, only that nothing looks unusual."}`
}

const TOOL = {
  name: 'look_through_data',
  description:
    'Goes through a CSV or Excel file, or the tables behind a dbt model, and lists what stands out: rows that are there twice, missing days or ' +
    'months, sudden jumps, amounts on another scale, stand-in dates and prices, two spellings of one thing. Call it before using numbers from ' +
    'such a file, and check every point it lists.',
  inputSchema: {
    type: 'object',
    required: ['path'],
    properties: { path: { type: 'string', description: 'The full path of the .csv, .tsv, .xlsx or .xlsm file, or of the dbt model (.sql)' } },
  },
}

/** An MCP server on standard input and output: one JSON message per line. */
async function serve(dbt: string): Promise<void> {
  const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`)
  for await (const line of createInterface({ input: process.stdin })) {
    if (line.trim() === '') continue
    let message: { id?: unknown; method?: string; params?: { protocolVersion?: string; name?: string; arguments?: { path?: unknown } } }
    try {
      message = JSON.parse(line)
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'This is not JSON.' } })
      continue
    }
    const { id, method, params } = message
    if (id === undefined) continue // a notification
    const reply = (result: unknown) => send({ jsonrpc: '2.0', id, result })
    if (method === 'initialize') {
      reply({
        protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'odd-rows', version },
        instructions: `Before you use numbers from a CSV or Excel file, or build a dbt model, call ${TOOL.name} and check every point it lists.`,
      })
    } else if (method === 'ping') reply({})
    else if (method === 'tools/list') reply({ tools: [TOOL] })
    else if (method === 'tools/call' && params?.name === TOOL.name) {
      try {
        reply({ content: [{ type: 'text', text: inWords([await lookThrough(String(params.arguments?.path ?? ''), dbt)]) }] })
      } catch (problem) {
        reply({ content: [{ type: 'text', text: (problem as Error).message }], isError: true })
      }
    } else send({ jsonrpc: '2.0', id, error: { code: -32601, message: `${method} isn't known here.` } })
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const at = args.indexOf('--dbt')
  const dbt = at === -1 ? '' : (args.splice(at, 2)[1] ?? '')
  const isJson = args.includes('--json')
  const files = args.filter(one => one !== '--json')
  if (files[0] === 'mcp') return serve(dbt)
  if (files.includes('--version')) return console.log(version)
  if (files.length === 0 || files.some(one => one.startsWith('-'))) return console.log(HELP)
  const all: Found[] = []
  for (const file of files) {
    try {
      all.push(await lookThrough(file, dbt))
    } catch (problem) {
      console.error((problem as Error).message)
      process.exitCode = 2
    }
  }
  if (all.length > 0) console.log(isJson ? JSON.stringify(all.map(({ file, looks }) => ({ file, tables: looks })), null, 2) : inWords(all))
}

await main()
