// Everything that goes through dbt, so it works with whatever database the project uses: the tables behind a new model, and the query that
// should find bad rows.

import type { EngineInterface } from 'claude-code'

import { type Look, look } from './look'
import { type Models, type Project, joinedFrom, parents } from './project'
import type { Table } from './table'

export type Counted = { rows: number } | { error: string } | { noDbt: true }

let dbt: readonly string[] | null = null
// Leaves dbt's own files as they are, so \`dbt retry\` and the logs still show the user's last run.
const QUIETLY = ['--quiet', '--no-use-colors', '--no-write-json', '--log-level-file', 'none']

async function findDbt($: EngineInterface, project: Project, command: string) {
  const places = ['.venv', 'venv', '../.venv'].flatMap(venv => [
    [`${project.root}/${venv}/Scripts/dbt.exe`],
    [`${project.root}/${venv}/bin/dbt`],
  ])
  const tries = [command.split(/\s+/).filter(Boolean), ['dbt'], ...places, ['uv', 'run', '--no-sync', 'dbt']]
  for (const argv of tries.filter(one => one.length > 0)) {
    const ran = await $.process
      .run([...argv, '--version'], { cwd: project.root, timeoutMs: 60_000 })
      .catch(() => null)
    if (ran?.exitCode === 0) return argv
  }
  return null
}

/**
 * Whether a query only reads: one SELECT, and no Jinja besides ref() and source(). It comes from the agent, or from a list in the project that
 * someone else may have written.
 */
export function onlyReads(query: string): boolean {
  const table = /\{\{\s*(ref|source)\(\s*(['"])[\w.$ -]+\2\s*(,\s*(['"])[\w.$ -]+\4\s*)?(,\s*v(ersion)?\s*=\s*['"]?\w+['"]?\s*)?\)\s*\}\}/g
  const rest = query.trim().replace(/;$/, '').replace(table, ' some_table ')
  const start = rest.replace(/^(\s*--.*\n)+/, '')
  return /^[\s(]*(select|with)\b/i.test(start) && !/[{};]/.test(rest) && !/\b(insert\s+into|update\s+\S+\s+set|delete\s+from|merge\s+into)\b/i.test(rest)
}

/** How many rows the query finds. */
export async function count($: EngineInterface, project: Project, command: string, query: string): Promise<Counted> {
  if (!onlyReads(query)) return { error: 'It has to be one plain SELECT, without a semicolon inside, and with ref() and source() as the only Jinja.' }
  dbt ??= await findDbt($, project, command)
  if (dbt === null) return { noDbt: true }
  const sql = `select count(*) as n from (\n${query.trim().replace(/;$/, '')}\n) as bad_rows`
  const argv = [...dbt, ...QUIETLY, 'show', '--inline', sql, '--output', 'json', '--limit', '1']
  try {
    const ran = await $.process.run(argv, { cwd: project.root, timeoutMs: 300_000 })
    const rows = /"n"\s*:\s*"?(\d+)/i.exec(ran.stdout)?.[1]
    if (ran.exitCode === 0 && rows !== undefined) return { rows: Number(rows) }
    return { error: `${ran.stdout}\n${ran.stderr}`.replace(/\s+/g, ' ').trim().slice(-500) || 'no answer from dbt' }
  } catch (problem) {
    return { error: String(problem).slice(0, 300) }
  }
}

const MOST = 40_000 // rows of a table. More take too long to hand over
const HUGE = 20_000_000 // rows. Reading so many could cost money, so that is left to the user and Claude
const PATIENCE = 120_000 // milliseconds for the whole query. After that Claude is asked to look by itself

/**
 * The tables in one query, as lines of text: first how many rows a table has, how many the one it is made from, and its columns. Then its
 * rows. A big table comes as a sample that goes by content, so that rows which are there twice stay together.
 */
function asLines(tables: readonly { code: string; from: string | null }[], words: readonly string[]): string {
  const relation = (name: string) => `adapter.get_relation(database=${name}.database, schema=${name}.schema, identifier=${name}.identifier)`
  const size = (name: string) => `run_query('select count(*) from ' ~ ${name}).columns[0].values()[0] | int`
  return `{%- set tables = [${tables.map(({ code, from }) => `[${code}, ${from ?? 'none'}]`).join(', ')}] -%}
{%- set words = ['${words.join("', '")}'] -%}
{%- if execute -%}{%- set parts = [] -%}
{%- for table, from in tables -%}{%- set found = ${relation('table')} -%}
{%- if found -%}{%- set names = [] -%}{%- set cells = [] -%}
{%- for column in adapter.get_columns_in_relation(found) -%}
{%- set name, type = column.name | lower, column.dtype | lower -%}
{%- if names | length < 24 and not modules.re.search('json|struct|array|map|variant|object|blob|bytes|binary|geo', type)
  and (names | length == 0 or name in words or modules.re.search('date|time', type) or modules.re.search('(^|_)id$|name$|currency|status|type$', name)) -%}
{%- do names.append(column.name) -%}
{%- set cell = "coalesce(substring(cast(" ~ adapter.quote(column.name) ~ " as " ~ dbt.type_string() ~ "), 1, 60), '')" -%}
{%- do cells.append("replace(" ~ cell ~ ", '\t', ' ')" if modules.re.search('char|text|string', type) else cell) -%}
{%- endif -%}{%- endfor -%}
{%- set size = ${size('found')} -%}{%- if size <= ${HUGE} -%}
{%- set line = ["'" ~ loop.index ~ "\tr'"] -%}
{%- for cell in cells -%}{%- do line.append("'\t'") -%}{%- do line.append(cell) -%}{%- endfor -%}
{%- set source = ${relation('from')} if from else none -%}
{%- set before = ${size('source')} if source else 0 -%}
{%- set part -%}select '{{ loop.index }}\th\t{{ size }}\t{{ before }}\t{{ names | join('\t') }}' as r union all
select {{ dbt.concat(line) }} as r from {{ found }}
{%- if size > ${MOST} %} where substring({{ dbt.hash(dbt.concat(cells[1:] or cells)) }}, 1, 4) < '{{ '%04x' | format(65536 * ${MOST} // size) }}'{% endif -%}
{%- endset -%}{%- do parts.append(part) -%}{%- endif -%}{%- endif -%}{%- endfor -%}
{{ parts | join(' union all ') or "select '' as r" }}{%- else -%}select '' as r{%- endif -%}`
}

/** The tables, with all their rows or a sample. Null if dbt can't hand over any, for example because they aren't built yet. */
export async function fetchTables(
  $: EngineInterface, project: Project, command: string, wanted: readonly { name: string; code: string; from: { name: string; code: string } | null }[], sql: string,
): Promise<Table[] | null> {
  dbt ??= wanted.length === 0 ? null : await findDbt($, project, command)
  if (dbt === null || wanted.length === 0) return null
  const words = [...new Set(sql.toLowerCase().match(/[a-z_][a-z0-9_]*/g) ?? [])].slice(0, 300)
  const query = asLines(wanted.map(({ code, from }) => ({ code, from: from?.code ?? null })), words)
  const out: string[] = []
  try {
    const argv = [...dbt, ...QUIETLY, 'show', '--inline', query, '--output', 'json', '--limit', '1000000']
    const pieces = $.process.spawn({ argv, cwd: project.root, env: { PYTHONUTF8: '1' } })
    const isLate = $.clock.sleep(PATIENCE).then(() => null)
    for (;;) {
      const piece = await Promise.race([pieces.next(), isLate])
      if (piece === null) {
        void pieces.return(undefined as never) // this also ends dbt
        return null
      }
      if (piece.done === true) break
      if (piece.value.stream === 'stdout') out.push(piece.value.text)
    }
    const { show } = JSON.parse(out.join('')) as { show: Record<string, string>[] }
    const tables = new Map<string, Table>()
    for (const row of show) {
      const [number = '', kind, ...cells] = String(Object.values(row)[0] ?? '').split('\t')
      if (kind !== 'h') continue
      const { name = '', from = null } = wanted[Number(number) - 1] ?? {}
      const [size = 0, before = 0] = [Number(cells[0]), Number(cells[1])]
      const columns = cells.slice(2)
      tables.set(number, {
        sheet: name, columns, cells: columns.map(() => []), size: 0, total: size, hiddenRows: 0, isHidden: false,
        ...(from !== null && before > size ? { lost: { rows: before - size, from: from.name } } : {}),
      })
    }
    for (const row of show) {
      const [number = '', kind, ...cells] = String(Object.values(row)[0] ?? '').split('\t')
      const table = tables.get(number)
      if (kind !== 'r' || table === undefined) continue
      table.cells.forEach((column, c) => column.push(cells[c] ?? ''))
      table.size += 1
    }
    const all = [...tables.values()].map(({ total, ...table }) => (total !== undefined && total > MOST ? { ...table, total } : table))
    return all.length === 0 ? null : all
  } catch {
    return null
  }
}

/** Goes through the tables that a model reads from. Null if dbt can't hand them over. */
export async function lookBehind(
  $: EngineInterface, project: Project, command: string, models: Models, name: string, today: string,
): Promise<Look[] | null> {
  const read = async (one: string) => $.fs.read(models.get(one) ?? '').catch(() => '')
  const sql = await read(name)
  const wanted = await Promise.all(parents(sql).slice(0, 5).map(async one => ({ ...one, from: joinedFrom(await read(one.name)) })))
  const tables = await fetchTables($, project, command, wanted, sql)
  return tables === null ? null : look(tables, today, sql)
}
