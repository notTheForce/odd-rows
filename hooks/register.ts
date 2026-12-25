// odd-rows: when an agent builds a new dbt model or takes numbers from a CSV or Excel file, the data behind them gets checked,
// problems are written down where the next person looks, and the person who asked is told. Otherwise it does nothing.

import type { EngineInterface, Register } from 'claude-code'

import { type Run, base, dataFiles, find, namedIn, shown, wasRun, withScripts } from './files'
import { type Look, look } from './look'
import { type Rows, howMany, FILE, type Issue, type Problem, addNote, dropNote, parse, record, seen } from './issues'
import { count, lookBehind } from './dbt'
import { type Models, type Project, findProject, listModels, upstream } from './project'
import { readTables } from './table'
import * as words from './words'

type NewModel = { name: string; tables: string[]; isLooked: boolean; isChecked: boolean; isReminded: boolean }
type DataFile = { name: string; looks: number; isChecked: boolean; isReminded: boolean }
type OpenPoint = { file: string; about: string; text: string; rows: number; isAnswered: boolean; isFine: boolean; isAsked: boolean; isReminded: boolean }

// What this session knows. The module is loaded once per session.
let project: Project | null = null
let before: Models = new Map() // the models that were there when the session started
const fresh = new Map<string, NewModel>()
const queries: string[] = [] // the commands the agent ran
const unspoken = new Map<number, Issue>() // recorded in this session, and not yet seen in a reply
let wasSentBack = false

const points = new Map<number, OpenPoint>() // what stood out in the data

// The same without a dbt project, for CSV and Excel files.
let folder = '' // where Claude Code was started, and where the list of problems goes
let isOffered = false // whether the report tool is there
const files = new Map<string, DataFile>() // the data files read so far, by their path in lower case
const made = new Set<string>() // files that the agent wrote itself, by name
const runs: Run[] = []
let wasDoubted = false

const FOUND = 'Found by odd-rows.' // starts the proof of a point
const NONE = /^(none|no effect)\b/i

const today = () => new Date().toISOString().slice(0, 10)

async function readList($: EngineInterface, root: string): Promise<string> {
  const file = `${root}/${FILE}`
  return (await $.fs.exists(file)) ? $.fs.read(file) : ''
}

async function openIssues($: EngineInterface, root: string): Promise<Issue[]> {
  return parse(await readList($, root)).filter(issue => issue.isOpen)
}

/** Finds models that are new since the start, and forgets the ones that were removed again. */
async function lookForNew($: EngineInterface, here: Project, dbt: string): Promise<NewModel[]> {
  const models = await listModels($, here)
  for (const name of fresh.keys()) if (!models.has(name)) fresh.delete(name)
  const found: NewModel[] = []
  for (const name of models.keys()) {
    if (before.has(name) || fresh.has(name)) continue
    const model = { name, tables: await upstream($, models, name), isLooked: false, isChecked: false, isReminded: false }
    fresh.set(name, model)
    found.push(model)
    const looks = await lookBehind($, here, dbt, models, name, today())
    if (looks === null) continue
    model.isLooked = model.isChecked = true // from here on its points count
    number(looks)
  }
  return found
}

/** Gives every point a number, under which the agent answers it. */
function number(looks: readonly Look[], name?: string): void {
  for (const { sheet, about, points: found } of looks) {
    const file = name === undefined ? sheet : looks.length > 1 ? `${name}, sheet ${sheet}` : name
    for (const { text, rows } of found) {
      if ([...points.values()].some(one => one.isFine && one.file === file && one.text === text)) continue // for another model already
      points.set(points.size + 1, { file, about, text, rows, isAnswered: false, isFine: false, isAsked: false, isReminded: false })
    }
  }
}

/** Whether something that odd-rows found is still there: 0 rows if it's gone, null if it can't tell. */
async function stillThere($: EngineInterface, dbt: string, issue: Issue): Promise<{ rows: number | undefined } | null> {
  const model = [...issue.affects, ...issue.handledIn][0] ?? ''
  const tables = project === null ? await readTables($, `${folder}/${issue.table.replace(/, sheet .*$/, '')}`).catch(() => null) : null
  const looks = project !== null ? await lookBehind($, project, dbt, await listModels($, project), model, today()) : tables === null ? null : look(tables, today())
  if (looks === null) return null
  const words = (text: string) => text.replace(/\babout |[\d.,]+/g, '') // the numbers may have changed
  const same = looks.flatMap(one => one.points).find(point => words(point.text) === words(issue.what))
  return { rows: same === undefined ? 0 : same.rows || undefined }
}

/** Takes the warning out of the models again, once its rows are gone. */
async function removeNotes($: EngineInterface, here: Project, issue: Issue): Promise<void> {
  const models = await listModels($, here)
  for (const name of issue.affects) {
    const path = models.get(name)
    if (path === undefined) continue
    const sql = await $.fs.read(path)
    const without = dropNote(sql, issue.number)
    if (without !== sql) await $.fs.write(path, without)
  }
}

/** The report tool and the command, for a folder without a dbt project. Only once there is something to report on. */
async function offerForFiles($: EngineInterface): Promise<void> {
  if (isOffered) return
  isOffered = true
  await $.tool.register(words.FILE_SPEC)
  await $.command.register({
    name: 'data-issues', description: "Show the known problems in this folder's data, or check which are gone", argumentHint: '[recheck]',
  })
}

/** What a tool printed, as text. */
function printed(result: unknown): string {
  const { stdout, stderr } = (result ?? {}) as { stdout?: unknown; stderr?: unknown }
  return typeof stdout === 'string' ? `${stdout}\n${String(stderr ?? '')}` : JSON.stringify(result ?? '')
}

/** Looks through a data file and numbers what stands out. False if it can't. */
async function lookThrough($: EngineInterface, path: string, file: DataFile): Promise<boolean> {
  const tables = await readTables($, path).catch(() => null)
  if (tables === null) return false
  number(look(tables, today()), file.name)
  file.isChecked = true // from here on its points count
  return true
}

type Answer = { point: number; verdict: string; why: string; effect: string; handled: boolean }

/** Ticks the points off, and gives back those that are a problem for the numbers. */
function answered(answers: readonly Answer[]): (Problem & { rows: number })[] {
  return answers.flatMap(({ point, verdict, why, effect, handled }) => {
    const about = points.get(point)
    if (about === undefined) return []
    about.isAnswered = true
    about.isFine = verdict === 'real'
    if (about.isFine || NONE.test(effect)) return []
    return [{ table: about.file, what: about.text, effect, proof: `${FOUND} ${why.charAt(0).toUpperCase()}${why.slice(1)}`, handled, rows: about.rows }]
  })
}

/** Some models send a list as text, or one entry without a list around it. */
function asList(value: unknown): unknown {
  if (value === undefined || value === null || value === '') return []
  if (typeof value !== 'string') return Array.isArray(value) || typeof value !== 'object' ? value : [value]
  try {
    return asList(JSON.parse(value))
  } catch {
    return value
  }
}

/** The agent's answers to the points, or what is missing in them. */
function readAnswers(given: unknown): Answer[] | string {
  const value = asList(given)
  if (!Array.isArray(value)) return 'answers has to be a list, empty if there were no points.'
  const answers = (value as Record<string, unknown>[]).map(one => ({
    point: Number(one?.point), verdict: String(one?.verdict ?? '').trim().toLowerCase(), why: String(one?.why ?? '').trim(),
    effect: String(one?.effect ?? '').trim(), handled: String(one?.handled) === 'true',
  }))
  const open = answers.filter(one => one.verdict === 'unclear' && NONE.test(one.effect) && points.get(one.point)?.isAsked === false)
  const bad = answers.find(one => !points.has(one.point) || !/^(wrong|unclear|real)$/.test(one.verdict) || one.why === '' || one.effect === '')
  if (bad !== undefined) return 'Every answer needs the number of a point that was listed, a verdict (wrong, unclear or real), why and effect.'
  for (const { point } of open) (points.get(point) as OpenPoint).isAsked = true
  return answers.filter(one => !open.includes(one)) // the others count already, withLeft asks for these
}

/** The report on data files. The plugin runs nothing here: the proof has to be something the agent ran already. */
async function reportOnFiles($: EngineInterface, input: Record<string, unknown>): Promise<{ result: string } | { deny: string }> {
  const answers = readAnswers(input.answers ?? [])
  if (typeof answers === 'string') return { deny: answers }
  const problems = readProblems(input.problems ?? [], 'file')
  if (typeof problems === 'string') return { deny: problems }
  const unread = [...files.values()].filter(file => !file.isChecked && file.looks < 2).map(file => file.name)
  if ([...files.values()].some(file => !file.isChecked) && !showsData(input.looked_at)) return { deny: words.NOT_SHOWN }
  if (problems.length === 0 && unread.length > 0 && !wasDoubted) {
    wasDoubted = true
    return { deny: words.notLookedFiles(unread) }
  }
  const result = String(input.result ?? '').trim() || 'the answer'
  const recorded: { issue: Issue; rows: Rows; note: string | null }[] = []
  const refused: string[] = []
  const counts = (asList(input.problems) as Record<string, unknown>[]).map(one => Number(one.rows ?? NaN))
  if (!counts.every(rows => Number.isInteger(rows) && rows >= 0)) return { deny: words.NO_COUNT }
  const write = async (problem: Problem, rows: Rows) => {
    const { text, issue } = record(await readList($, folder), problem, result, rows, today())
    await $.fs.write(`${folder}/${FILE}`, text)
    recorded.push({ issue, rows, note: null })
    unspoken.set(issue.number, issue)
    wasSentBack = false
  }
  for (const problem of answered(answers)) await write(problem, problem.rows || undefined)
  for (const [n, problem] of problems.entries()) {
    const rows = counts[n] ?? 0
    const proven = wasRun(runs, problem.proof, rows)
    if (proven !== 'yes') {
      refused.push(proven === 'never' ? words.notRun(problem.what) : words.otherNumber(problem.what, rows))
    } else if (rows > 0) {
      await write(problem, rows)
    } else if (problem.sameAs !== undefined) {
      await $.fs.write(`${folder}/${FILE}`, seen(await readList($, folder), problem.sameAs, 0, today()))
    } else {
      refused.push(words.noRows(problem.what))
    }
  }
  if (refused.length === 0 || recorded.length > 0) for (const file of files.values()) file.isChecked = true
  return { result: withLeft(words.answer(result, recorded, refused)) }
}

/** The answer to a report, and which points it left out. */
function withLeft(answer: string): string {
  const left = [...points].filter(([, point]) => !point.isAnswered).map(([at]) => at)
  const [asked, open] = [left.filter(at => points.get(at)?.isAsked), left.filter(at => !points.get(at)?.isAsked)]
  return [answer, ...(asked.length > 0 ? [words.noEffect(asked)] : []), ...(open.length > 0 ? [words.stillOpen(open)] : [])].join('\n\n')
}

/** Whether the report says what the data looks like, in numbers. */
function showsData(value: unknown): boolean {
  let look = value
  if (typeof look === 'string') {
    try {
      look = JSON.parse(look)
    } catch {
      return false
    }
  }
  const { rows, over_time, values } = (look ?? {}) as Record<string, unknown>
  return /\d/.test(String(rows ?? '')) && /\d|no date/i.test(String(over_time ?? '')) && String(values ?? '').trim() !== ''
}

/** The reported problems, or what is missing in them. */
function readProblems(given: unknown, place: 'table' | 'file' = 'table'): Problem[] | string {
  const value = asList(given)
  if (!Array.isArray(value)) return 'problems has to be a list, empty if nothing is wrong.'
  const problems: Problem[] = []
  for (const one of value as Record<string, unknown>[]) {
    const text = (key: string) => String(one?.[key] ?? '').trim()
    const empty = [place, 'what', 'effect', 'proof'].filter(key => text(key) === '')
    if (empty.length > 0) return `Every problem needs ${empty.join(' and ')}.`
    problems.push({
      table: text(place),
      what: text('what'),
      effect: text('effect'),
      proof: text('proof'),
      handled: String(one.handled) === 'true',
      ...(typeof one.same_as === 'number' ? { sameAs: one.same_as } : {}),
    })
  }
  return problems
}

export const register: Register = (on, options) => {
  const dbt = String(options.dbt ?? '')

  on('session.start', async ($, e, next) => {
    project = await findProject($, e.cwd)
    if (project !== null) {
      before = await listModels($, project)
      await $.tool.register(words.SPEC)
      await $.command.register({
        name: 'data-issues',
        description: "Show the known problems in this project's data, or check which are gone",
        argumentHint: '[recheck]',
      })
    } else {
      folder = e.cwd.replace(/\\/g, '/')
      if ((await dataFiles($, folder)).length > 0 || (await $.fs.exists(`${folder}/${FILE}`))) await offerForFiles($)
    }
    return next(e)
  })

  // A data file can also come later, or from another folder.
  on('prompt.submit', async ($, e, next) => {
    if (project === null && !isOffered && (namedIn(e.text).length > 0 || (await dataFiles($, folder)).length > 0)) await offerForFiles($)
    return next(e)
  })

  // What was found earlier is there from the first message on.
  on('prompt.context', async ($, e, next) => {
    const beneath = await next(e)
    const open = await openIssues($, project?.root ?? folder)
    const text = project === null ? words.known(open, 'the data in this folder') : words.known(open)
    return open.length === 0 ? beneath : { ...beneath, blocks: [...beneath.blocks, { name: 'dataIssues', text }] }
  })

  // A new model: say what its check covers, right where it was written.
  on('tool.call', { tool: ['Write', 'Edit', 'Bash', 'PowerShell'] }, async ($, e, next) => {
    const ran = await next(e)
    if (project === null || ran.deny !== undefined) return ran
    const input = e as { command?: unknown; file_path?: unknown }
    const text = String(input.command ?? input.file_path ?? '')
    if (input.command !== undefined) queries.push(text)
    if (!/\.sql\b|\bmodels\b/i.test(text)) return ran
    const known = points.size
    const found = await lookForNew($, project, dbt)
    if (found.length === 0) return ran
    const listed = await openIssues($, project.root)
    const open = listed.filter(issue => [issue.table, ...issue.affects].some(one => found.some(model => model.tables.includes(one))))
    const news = new Map([...points].filter(([at]) => at > known))
    const asks = [
      ...(news.size > 0 ? [words.askPoints(news, open, false)] : []),
      ...found.filter(model => !model.isLooked).map(({ name, tables }) => words.ask(name, tables, open)),
    ]
    return asks.length === 0 ? ran : { ...ran, context: [...(ran.context ?? []), ...asks] }
  })

  // A command that reads a data file for the first time: say what a check of it covers, right next to what it printed.
  on('tool.call', { tool: ['Bash', 'PowerShell', 'Read'] }, async ($, e, next) => {
    if (project !== null || !isOffered) return next(e)
    const input = e as { command?: unknown; file_path?: unknown }
    const text = await withScripts($, folder, input.command === undefined ? `"${String(input.file_path ?? '')}"` : String(input.command))
    const names = namedIn(text)
    // Looked up before the command runs, so that the files it makes don't count.
    const there = (await find($, folder, names)).filter(path => !made.has(base(path)))
    const ran = await next(e)
    if (ran.deny !== undefined) return ran
    runs.push({ text, output: printed(ran.result) })
    for (const name of names) if (!name.includes('*') && !there.some(path => base(path) === base(name))) made.add(base(name))
    const known = points.size
    const unseen: string[] = []
    for (const path of there) {
      const file = files.get(path.toLowerCase()) ?? { name: shown(folder, path), looks: 0, isChecked: false, isReminded: false }
      file.looks += 1
      files.set(path.toLowerCase(), file)
      if (file.looks === 1 && !(await lookThrough($, path, file))) unseen.push(file.name)
    }
    const news = new Map([...points].filter(([at]) => at > known))
    const open = await openIssues($, folder)
    const asks = [...(news.size > 0 ? [words.askPoints(news, open, true)] : []), ...(unseen.length > 0 ? [words.askFiles(unseen, open)] : [])]
    return asks.length === 0 ? ran : { ...ran, context: [...(ran.context ?? []), ...asks] }
  })

  on('tool.run', { tool: 'mcp__odd-rows__data_check' }, async ($, e) => {
    if (project === null) return reportOnFiles($, e as unknown as Record<string, unknown>)
    const here = project
    const input = e as unknown as { model?: unknown; answers?: unknown; looked_at?: unknown; problems?: unknown }
    const name = String(input.model ?? '').replace(/^.*[\\/]|\.sql$/g, '')
    const models = await listModels($, here)
    const path = models.get(name)
    if (path === undefined) return { deny: `There is no model called ${name}.` }
    await lookForNew($, here, dbt)
    const model = fresh.get(name) ?? { name, tables: await upstream($, models, name), isLooked: false, isChecked: false, isReminded: false }
    const answers = readAnswers(input.answers ?? [])
    if (typeof answers === 'string') return { deny: answers }
    const problems = readProblems(input.problems ?? [])
    if (typeof problems === 'string') return { deny: problems }
    if (!model.isLooked && points.size === 0 && !showsData(input.looked_at)) return { deny: words.NOT_SHOWN }

    // "Nothing wrong" only counts from someone who looked.
    const said = queries.join('\n').toLowerCase()
    const hasLooked = model.tables.length === 0 || model.tables.some(table => said.includes(table.toLowerCase()))
    if (problems.length === 0 && !hasLooked && !model.isReminded && !model.isLooked && points.size === 0) {
      model.isReminded = true
      return { deny: words.notLooked(name, model.tables) }
    }

    const recorded: { issue: Issue; rows: Rows; note: string | null }[] = []
    const refused: string[] = []
    const write = async (problem: Problem, rows: Rows) => {
      const { text, issue } = record(await readList($, here.root), problem, name, rows, today())
      await $.fs.write(`${here.root}/${FILE}`, text)
      if (!problem.handled) await $.fs.write(path, addNote(await $.fs.read(path), issue))
      recorded.push({ issue, rows, note: problem.handled ? null : path.slice(here.root.length + 1) })
      unspoken.set(issue.number, issue)
      wasSentBack = false
    }
    for (const problem of answered(answers)) await write(problem, problem.rows || undefined)
    for (const problem of problems) {
      const found = await count($, here, dbt, problem.proof)
      if ('error' in found) {
        refused.push(words.noRun(problem.what, found.error))
        continue
      }
      const rows = 'rows' in found ? found.rows : null
      if (rows === 0) {
        refused.push(words.noRows(problem.what))
        continue
      }
      await write(problem, rows)
    }
    model.isChecked ||= refused.length === 0 || recorded.length > 0
    return { result: withLeft(words.answer(name, recorded, refused)) }
  })

  // The end of a turn is the last chance: once for a missing check, once for a problem nobody was told about.
  on('classic.Stop', async ($, e, next) => {
    const beneath = await next(e)
    if (beneath.block !== undefined) return beneath
    const message = e.last_assistant_message ?? ''
    if (project !== null) await lookForNew($, project, dbt)
    const open = [...fresh.values()].filter(model => !model.isChecked && !model.isReminded)
    if (open.length > 0) {
      for (const model of open) model.isReminded = true
      return { ...beneath, block: words.missing(open) }
    }
    const left = new Map([...points].filter(([, point]) => !point.isAnswered && !point.isReminded))
    if (left.size > 0 && (project !== null || /\d/.test(message))) {
      for (const point of left.values()) point.isReminded = true
      return { ...beneath, block: words.unanswered(left) }
    }
    const unchecked = [...files.values()].filter(file => !file.isChecked && !file.isReminded)
    if (unchecked.length > 0 && /\d/.test(message)) {
      for (const file of unchecked) file.isReminded = true
      return { ...beneath, block: words.missingFiles(unchecked.map(file => file.name)) }
    }
    if (message.includes(FILE)) unspoken.clear()
    if (unspoken.size > 0 && !wasSentBack) {
      wasSentBack = true
      return { ...beneath, block: words.untold([...unspoken.values()]) }
    }
    return beneath
  })

  on('command.run', { command: 'data-issues' }, async ($, e) => {
    const isRecheck = /recheck/i.test(e.args)
    const root = project?.root ?? folder
    let text = await readList($, root)
    const open = parse(text).filter(issue => issue.isOpen)
    if (open.length === 0) return { text: `No open data issues in ${FILE}.` }
    const lines: string[] = []
    for (const issue of open) {
      const title = `${issue.number}. ${issue.table}: ${issue.what}`
      if (!isRecheck) {
        lines.push(`${title}\n   ${issue.effect}`)
        continue
      }
      const isOwn = issue.proof.startsWith(FOUND)
      const found = (isOwn ? await stillThere($, dbt, issue) : null) ?? (isOwn || project === null ? { error: 'Ask Claude if it is still there.' } : await count($, project, dbt, issue.proof))
      if ('rows' in found) {
        text = seen(text, issue.number, found.rows, today())
        if (found.rows === 0 && project !== null) await removeNotes($, project, issue)
        lines.push(`${title}\n   ${found.rows === 0 ? 'gone' : `still there${found.rows === undefined ? '' : `, ${howMany(found.rows)}`}`}`)
      } else {
        lines.push(`${title}\n   not checked: ${'error' in found ? found.error : 'dbt was not found'}`)
      }
    }
    if (isRecheck) await $.fs.write(`${root}/${FILE}`, text)
    return { text: lines.join('\n') }
  })
}
