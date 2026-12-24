// The list of known problems in the data: DATA_ISSUES.md, next to dbt_project.yml or in the folder with the data files. People read
// and edit it too, so only the lines that change are rewritten and the rest of an entry stays as it is.

export const FILE = 'DATA_ISSUES.md'

const HEADER = `# Data issues

Problems in the data that make numbers from it wrong. The odd-rows plugin keeps this list. The query or code under an issue
finds its bad rows, so anyone can check if they are gone.

`

/** What the agent reports. */
export type Problem = {
  table: string
  what: string
  effect: string
  proof: string
  handled: boolean
  sameAs?: number
}

/** One entry of the list. */
export type Issue = {
  number: number
  table: string
  what: string
  isOpen: boolean
  effect: string
  affects: string[]
  handledIn: string[]
  proof: string
}

const line = (text: string) => text.replace(/\s+/g, ' ').trim()
const sentence = (text: string) => line(text).replace(/[.\s]+$/, '')
const names = (text: string) => text.split(',').map(line).filter(Boolean)
const sameQuery = (a: string, b: string) => {
  const bare = (sql: string) => line(sql).toLowerCase().replace(/;$/, '')
  return bare(a) === bare(b)
}

/** Work on \n, and give the text back with the line ends it came with. */
const withLineEnds = (original: string, text: string) =>
  original.includes('\r\n') ? text.replace(/\r?\n/g, '\r\n') : text

const split = (text: string) => text.replace(/\r\n/g, '\n').split(/^(?=## \d+\. )/m)
const isEntry = (part: string) => /^## \d+\. /.test(part)
const field = (entry: string, name: string) =>
  line(new RegExp(`^- ${name}:(.*)$`, 'm').exec(entry)?.[1] ?? '')

function setField(entry: string, name: string, value: string): string {
  const row = `- ${name}: ${value}`
  const old = new RegExp(`^- ${name}:.*$`, 'm')
  // A function as replacement, because "$223,122" would mean something in a string.
  return old.test(entry) ? entry.replace(old, () => row) : entry.replace(/^- Status:.*$/m, all => `${all}\n${row}`)
}

function toIssue(entry: string): Issue {
  const [, number = '0', table = '', what = ''] = /^## (\d+)\. ([^:\n]*):? ?(.*)$/m.exec(entry) ?? []
  return {
    number: Number(number),
    table: line(table),
    what: line(what),
    isOpen: !/^gone/i.test(field(entry, 'Status')),
    effect: field(entry, 'Effect'),
    affects: names(field(entry, 'Affects')),
    handledIn: names(field(entry, 'Handled in')),
    proof: /```\w*\n([\s\S]*?)\n```/.exec(entry)?.[1] ?? '',
  }
}

export const parse = (text: string): Issue[] => split(text).filter(isEntry).map(toIssue)

export const howMany = (rows: number) => `${rows.toLocaleString('en-US')} row${rows === 1 ? '' : 's'}`
/** How many rows are bad. Undefined if nobody counted them, null if there is a query that couldn't be run. */
export type Rows = number | null | undefined

/** Adds a problem to the list, or the model to the entry that already describes it. */
export function record(text: string, problem: Problem, model: string, rows: Rows, today: string) {
  const parts = split(text === '' ? HEADER : text)
  const found = rows === undefined ? today : `${today}, ${rows === null ? 'query not run' : howMany(rows)}`
  const column = problem.handled ? 'Handled in' : 'Affects'
  const at = parts.findIndex(part => {
    if (!isEntry(part)) return false
    const old = toIssue(part)
    return problem.sameAs === undefined
      ? old.table.toLowerCase() === line(problem.table).toLowerCase() &&
          (sameQuery(old.proof, problem.proof) || old.what === sentence(problem.what))
      : old.number === problem.sameAs
  })
  const known = parts[at]
  if (known !== undefined) {
    const models = [...new Set([...names(field(known, column)), model])]
    parts[at] = setField(setField(setField(known, column, models.join(', ')), 'Status', 'open'), 'Last seen', found)
    return { text: withLineEnds(text, parts.join('')), issue: toIssue(parts[at]), isNew: false }
  }
  const number = Math.max(0, ...parts.filter(isEntry).map(part => toIssue(part).number)) + 1
  const entry = `## ${number}. ${line(problem.table).replace(/:/g, '')}: ${sentence(problem.what)}

- Status: open
- Effect: ${line(problem.effect)}
- ${column}: ${model}
- Last seen: ${found}

\`\`\`${/^\s*(select|with)\b/i.test(problem.proof) ? 'sql' : ''}
${problem.proof.replace(/\r\n/g, '\n').trim().replace(/;$/, '')}
\`\`\`
`
  const before = parts.join('').replace(/\n*$/, '\n\n')
  return { text: withLineEnds(text, before + entry), issue: toIssue(entry), isNew: true }
}

/** After a new look: no rows closes the issue. */
export function seen(text: string, number: number, rows: number | undefined, today: string): string {
  const parts = split(text).map(part => {
    if (!isEntry(part) || toIssue(part).number !== number) return part
    return rows === 0
      ? setField(part, 'Status', `gone since ${today}`)
      : setField(part, 'Last seen', rows === undefined ? today : `${today}, ${howMany(rows)}`)
  })
  return withLineEnds(text, parts.join(''))
}

const noteStart = (number: number) => `-- Data issue ${number}, see ${FILE}:`

/** The same warning at the top of the model, where people and agents without this plugin see it. */
export function addNote(sql: string, issue: Issue): string {
  if (sql.includes(noteStart(issue.number))) return sql
  // dbt also reads what stands between double braces in a comment.
  const words = `${issue.table}: ${issue.what}. ${issue.effect}${/[.!?]$/.test(issue.effect) ? "" : "."}`.replace(/[{}]/g, '').split(' ')
  const rows = [noteStart(issue.number)]
  for (const word of words) {
    const last = rows[rows.length - 1] ?? ''
    if (last.length + word.length < 110) rows[rows.length - 1] = `${last} ${word}`
    else rows.push(`--   ${word}`)
  }
  return withLineEnds(sql, `${rows.join('\n')}\n${sql.replace(/\r\n/g, '\n')}`)
}

export function dropNote(sql: string, number: number): string {
  const note = new RegExp(`^${noteStart(number)}.*\\n(?:--   .*\\n)*`, 'm')
  return withLineEnds(sql, sql.replace(/\r\n/g, '\n').replace(note, ''))
}
