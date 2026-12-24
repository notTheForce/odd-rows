// The dbt project: where it is, which models it has, and what a model reads from.

import type { EngineInterface } from 'claude-code'

export type Project = { root: string; folders: string[] }
export type Models = Map<string, string>

const SKIP = /^(\..*|node_modules|venv|env|target|logs|dbt_packages|dbt_modules)$/

/** The folder with dbt_project.yml: this one, one above it, or up to two levels below. */
export async function findProject($: EngineInterface, cwd: string): Promise<Project | null> {
  const parts = cwd.split(/[\\/]/)
  const above = parts.map((_, n) => parts.slice(0, parts.length - n).join('/')).filter(Boolean)
  const here = await firstWith($, above.slice(0, 6))
  if (here !== null) return here
  const children = await foldersIn($, cwd)
  const child = await firstWith($, children)
  if (child !== null) return child
  const grandchildren = (await Promise.all(children.slice(0, 20).map(one => foldersIn($, one)))).flat()
  return firstWith($, grandchildren.slice(0, 100))
}

async function firstWith($: EngineInterface, folders: readonly string[]): Promise<Project | null> {
  const has = await Promise.all(folders.map(one => $.fs.exists(`${one}/dbt_project.yml`).catch(() => false)))
  const root = folders[has.indexOf(true)]
  return root === undefined ? null : { root, folders: modelFolders(await $.fs.read(`${root}/dbt_project.yml`)) }
}

async function foldersIn($: EngineInterface, folder: string): Promise<string[]> {
  const entries = await $.fs.list(folder).catch(() => [])
  return entries.filter(one => one.kind === 'dir' && !SKIP.test(one.name)).slice(0, 40).map(one => `${folder}/${one.name}`)
}

export function modelFolders(yml: string): string[] {
  const inline = /^model-paths:\s*\[([^\]]*)\]/m.exec(yml)?.[1]?.split(',')
  const listed = /^model-paths:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m.exec(yml)?.[1]?.split(/\r?\n/)
  const folders = (inline ?? listed ?? []).map(one => one.replace(/["']|^\s*-/g, '').trim()).filter(Boolean)
  return folders.length > 0 ? folders : ['models']
}

/** Every model by its name, with its file. */
export async function listModels($: EngineInterface, project: Project): Promise<Models> {
  const models: Models = new Map()
  const walk = async (folder: string, levels: number): Promise<void> => {
    const entries = await $.fs.list(folder).catch(() => [])
    await Promise.all(
      entries.map(async one => {
        const path = `${folder}/${one.name}`
        if (one.kind === 'dir' && levels > 0) await walk(path, levels - 1)
        else if (one.kind === 'file' && /\.sql$/i.test(one.name)) models.set(one.name.slice(0, -4), path)
      }),
    )
  }
  await Promise.all(project.folders.map(folder => walk(`${project.root}/${folder}`, 8)))
  return models
}

/** The tables a model names itself: other models, sources, and raw tables in plain SQL. */
export function readsFrom(sql: string): string[] {
  const code = sql.replace(/--.*$|\/\*[\s\S]*?\*\/|\{#[\s\S]*?#\}/gm, '')
  const all = (pattern: RegExp) => [...code.matchAll(pattern)].map(match => match[1] ?? '')
  const own = new Set(all(/(?:\bwith|,)\s+([a-z_]\w*)\s+as\s*\(/gi).map(name => name.toLowerCase()))
  const plain = all(/\b(?:from|join)\s+((?:"?\w+"?\.)*"?[a-z_]\w*"?)/gi)
    .map(name => name.replace(/"/g, '').split('.').pop() ?? '')
    .filter(name => !own.has(name.toLowerCase()) && !/^(unnest|generate_series|lateral|select|range)$/i.test(name))
  return [
    ...new Set([
      ...all(/\bref\(\s*(?:['"][^'"]+['"]\s*,\s*)?['"]([^'"]+)['"]/g),
      ...all(/\bsource\(\s*['"][^'"]+['"]\s*,\s*['"]([^'"]+)['"]/g),
      ...plain,
    ]),
  ].filter(Boolean)
}

/** The tables a model reads from directly, with the Jinja that names them. */
export function parents(sql: string): { name: string; code: string }[] {
  const code = sql.replace(/--.*$|\/\*[\s\S]*?\*\/|\{#[\s\S]*?#\}/gm, '')
  const calls = [...code.matchAll(/\b(ref|source)\(\s*((?:['"][^'"]+['"]\s*,\s*)?['"]([^'"]+)['"])[^)]*\)/g)]
  return [...new Map(calls.map(([, kind = '', names = '', name = '']) => [name, { name, code: `${kind}(${names.replace(/"/g, "'")})` }])).values()]
}

/** Where a model that only joins takes its rows from. Null if it leaves out rows on purpose. */
export function joinedFrom(sql: string): { name: string; code: string } | null {
  const code = sql.replace(/--.*$|\/\*[\s\S]*?\*\/|\{#[\s\S]*?#\}/gm, '')
  const isPlain = /\bjoin\b/i.test(code.replace(/\b(left|full|cross)\s+(outer\s+)?join\b/gi, '')) && !/\b(where|group\s+by|distinct|qualify|having|limit|union|except|intersect)\b/i.test(code)
  return isPlain ? parents(code)[0] ?? null : null
}

/** Everything a model stands on, back to the raw tables, nearest first. */
export async function upstream($: EngineInterface, models: Models, model: string): Promise<string[]> {
  const found: string[] = []
  let next = [model]
  while (next.length > 0 && found.length < 20) {
    const texts = await Promise.all(next.map(name => $.fs.read(models.get(name) ?? '').catch(() => '')))
    next = [...new Set(texts.flatMap(readsFrom))].filter(name => name !== model && !found.includes(name))
    found.push(...next)
    next = next.filter(name => models.has(name))
  }
  return found
}
