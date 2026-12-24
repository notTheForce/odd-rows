// Numbers from CSV and Excel files: which files a command reads, and whether a report rests on something that was really run.

import type { EngineInterface } from 'claude-code'

const KINDS = '\\.(?:csv|tsv|xlsx|xlsm|xls|ods|parquet)(?:\\.gz)?'
const QUOTED = new RegExp(`(["'\`])([^"'\`\\n]*?${KINDS})\\1`, 'gi') // may contain spaces
const BARE = new RegExp(`(?:\\\\ |[^\\s"'\`=(),;|<>&])+${KINDS}(?!\\w)`, 'gi')
const SCRIPT = /[^\s"'`=(),;|<>&]+\.(?:py|r|sql|js|mjs|ts|jl|ipynb)\b/gi
const HANDLING = /^\s*(?:ls|ll|dir|find|get-childitem|gci|stat|du|rm|mv|cp|mkdir|cd|git)\b(?!\s*[=(])/i // moves files, doesn't read them
const SKIP = /^(\..*|node_modules|venv|env|site-packages|__pycache__|dist|build|target|tests?|__tests__|testdata|fixtures?|mocks?)$/i

/** Something the agent ran, with the scripts it named, and what it printed. */
export type Run = { text: string; output: string }

const slash = (path: string) => path.replace(/\\/g, '/').replace(/([^/])\/{2,}/g, '$1/')
export const base = (path: string) => (slash(path).split('/').pop() ?? '').toLowerCase()

/** The data files that a command or script names, also with stars in them. */
export function namedIn(text: string): string[] {
  const code = text.split(/\r?\n|&&|\|\||;|\|/).filter(part => !HANDLING.test(part)).join('\n')
  const quoted = [...code.matchAll(QUOTED)].map(match => match[2] ?? '')
  const bare = [...code.replace(QUOTED, ' ').matchAll(BARE)].map(match => match[0].replace(/\\ /g, ' '))
  return [...new Set([...quoted, ...bare])].filter(name => !base(name).startsWith('.'))
}

/** The data files in a folder and up to three levels below. Looks into 150 folders at most, so it's quick anywhere. */
export async function dataFiles($: EngineInterface, folder: string): Promise<string[]> {
  const found: string[] = []
  let level = [slash(folder)]
  let left = 150
  for (let depth = 0; depth < 4 && level.length > 0 && left > 0; depth++) {
    const now = level.slice(0, left)
    left -= now.length
    const lists = await Promise.all(now.map(one => $.fs.list(one).catch(() => [])))
    level = []
    lists.forEach((entries, n) => {
      for (const one of entries) {
        if (one.kind === 'dir' && !SKIP.test(one.name)) level.push(`${now[n]}/${one.name}`)
        if (one.kind === 'file' && new RegExp(`${KINDS}$`, 'i').test(one.name) && !one.name.startsWith('~$')) found.push(`${now[n]}/${one.name}`)
      }
    })
  }
  return found
}

/** A name from a command as a full path: from this folder, from the home folder, or as Git Bash writes drives. */
async function full($: EngineInterface, folder: string, name: string): Promise<string> {
  let path = slash(name).replace(/^\.\//, '')
  if (/^(~|\$HOME)\//.test(path)) {
    const home = (await $.env.get('HOME')) ?? (await $.env.get('USERPROFILE')) ?? '~'
    path = path.replace(/^(~|\$HOME)/, () => slash(home))
  }
  if (/^[a-z]:/i.test(folder)) path = path.replace(/^\/([a-z])\//i, (_, drive: string) => `${drive.toUpperCase()}:/`)
  return /^([a-z]:)?\//i.test(path) ? path : `${slash(folder)}/${path}`
}

/** Those of these names that are files by now. A name whose folder isn't known, as in f"{here}/sales.csv", is looked up around here. */
export async function find($: EngineInterface, folder: string, names: readonly string[]): Promise<string[]> {
  if (names.length === 0) return []
  const around = await dataFiles($, folder)
  const found = await Promise.all(
    names.map(async name => {
      if (slash(name).split('/').slice(0, -1).some(part => /^(tests?|__tests__|testdata|fixtures?|mocks?)$/i.test(part))) return []
      if (name.includes('*')) {
        const pattern = new RegExp(`^${base(name).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*+/g, '.*')}$`)
        return around.filter(path => pattern.test(base(path)))
      }
      const path = await full($, folder, name)
      if (await $.fs.exists(path).catch(() => false)) return [path]
      return around.filter(one => base(one) === base(name))
    }),
  )
  return [...new Set(found.flat())]
}

/** A command together with the scripts it runs. */
export async function withScripts($: EngineInterface, folder: string, command: string): Promise<string> {
  const scripts = [...new Set(command.match(SCRIPT) ?? [])].slice(0, 5)
  const texts = await Promise.all(
    scripts.map(async name => (await $.fs.read(await full($, folder, name)).catch(() => '')).slice(0, 200_000)),
  )
  return [command, ...texts].join('\n')
}

/** How a file is called in what people read: from this folder if it is in it. */
export function shown(folder: string, path: string): string {
  const inside = `${slash(folder)}/`
  return path.toLowerCase().startsWith(inside.toLowerCase()) ? path.slice(inside.length) : path
}

/** Whether every line of this code was run, and in the same go printed this number. */
export function wasRun(runs: readonly Run[], code: string, number: number): 'yes' | 'never' | 'another number' {
  const bare = (text: string) => text.replace(/[\s\\;]+/g, '')
  const lines = code.split(/\r?\n/).map(bare).filter(Boolean)
  const same = runs.filter(run => lines.length > 0 && lines.every(one => bare(run.text).includes(one)))
  if (same.length === 0) return 'never'
  const printed = new RegExp(`(?<![\\d.])${number}(?!\\d|\\.\\d*[1-9])`)
  return same.some(run => printed.test(run.output.replace(/(?<=\d)[,_](?=\d{3}(?!\d))/g, ''))) ? 'yes' : 'another number'
}
