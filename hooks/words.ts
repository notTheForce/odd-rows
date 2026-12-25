// Everything the agent reads from this plugin.

import { type Rows, howMany, FILE, type Issue } from './issues'

export const TOOL = 'mcp__odd-rows__data_check'

/** What a check has to have looked at. Nobody can fill this in without looking, also not for a report that nothing is wrong. */
const LOOKED_AT = {
  type: 'object',
  description: 'What the data looks like, with the numbers that were printed. Needed too if nothing is wrong',
  required: ['rows', 'over_time', 'values'],
  properties: {
    rows: { type: 'string', description: 'How many rows, how many of them are copies, and how many values are empty, or text where a number belongs' },
    over_time: {
      type: 'string',
      description:
        'Rows and sum of every number used, per month, or per day for less than three months. Also if the question is about something else. ' +
        '"no dates" if there are none',
    },
    values: { type: 'string', description: 'For every number used: the lowest, the highest and the most common value, and how often that occurs' },
  },
}

/** The answers to the points that odd-rows found itself. */
const ANSWERS = {
  type: 'array',
  description: 'One answer for every numbered point. Empty if there were none',
  items: {
    type: 'object',
    required: ['point', 'verdict', 'why', 'effect'],
    properties: {
      point: { type: 'integer' },
      verdict: {
        type: 'string',
        enum: ['wrong', 'unclear', 'real'],
        description:
          'real only if the rows themselves show the cause, such as a new store. wrong if the rows are certainly wrong. ' +
          'unclear otherwise, also if there is a likely story, such as a busy month',
      },
      why: { type: 'string', description: 'What in the rows shows it' },
      effect: {
        type: 'string',
        description: 'Which of the numbers for the user it changes, as they are and without it. "none" if it changes none of them by 1% or more',
      },
      handled: { type: 'boolean', description: 'true if the numbers or the model are already corrected for it' },
    },
  },
}

export const SPEC = {
  name: 'data_check',
  title: 'Data check',
  description:
    'Answers the points that odd-rows listed for the tables behind a new dbt model, once per model and before the final message. ' +
    `Problems that it didn't list can be added. They all go into ${FILE} and to the top of the model's file, so that the next person sees them too.`,
  isDeferred: false,
  inputSchema: {
    type: 'object',
    required: ['model', 'answers'],
    properties: {
      model: { type: 'string', description: 'The model that was added or changed, without .sql' },
      answers: ANSWERS,
      looked_at: { ...LOOKED_AT, description: `${LOOKED_AT.description}. Only for tables that odd-rows couldn't look through itself` },
      problems: {
        type: 'array',
        description: 'Problems in the data that odd-rows did not list',
        items: {
          type: 'object',
          required: ['table', 'what', 'effect', 'proof'],
          properties: {
            table: { type: 'string', description: 'The table with the bad rows, as far back as they can be traced' },
            what: { type: 'string', description: 'What is wrong, in one sentence for a colleague who knows nothing about it' },
            effect: {
              type: 'string',
              description: 'Which numbers in the model it makes wrong or incomplete, with the wrong and the likely right value',
            },
            proof: {
              type: 'string',
              description:
                'A SELECT that returns the bad rows, or one row per missing day or key, and nothing once the data is repaired. ' +
                "{{ ref('stg_orders') }} works in it",
            },
            handled: { type: 'boolean', description: 'true if the model already corrects these rows or leaves them out' },
            same_as: { type: 'integer', description: `The number of the issue in ${FILE}, if it is listed there already` },
          },
        },
      },
    },
  },
}

const list = (items: readonly string[]) => (items.length > 0 ? items.join(', ') : 'nothing it could find')
const stop = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)
const oneLine = (issue: Issue) =>
  `${issue.number}. ${issue.table}: ${stop(issue.what)} ${stop(issue.effect)}` +
  (issue.affects.length > 0 ? ` Affects: ${issue.affects.join(', ')}.` : '') +
  (issue.handledIn.length > 0 ? ` Corrected in: ${issue.handledIn.join(', ')}.` : '')

const CHECK = `A result that matches its source is still wrong if the source is wrong. So the check looks at the rows of those tables, back to the raw ones:
- Twice: exact copies, or the same thing again under another id or date.
- Time: rows per day or month. Gaps, jumps, periods that repeat each other, impossible dates, one table that ends before the others.
- Values: the lowest, highest and most common value of every column the model uses. Stand-ins such as 0, 9999 or "unknown", one group or period that is 10 or 100 times off, the same number over and over.
- Names: two spellings of one thing, test records, codes that end up in an "other" branch.
- Links: rows that drop out of a join, or sit under the wrong name.
- Sense: amounts, rates and totals that should agree with another column or table.

It is a problem if it makes a number in this model wrong or incomplete by 1% or more. It isn't one if the data shows a reason for it, if the model doesn't use that column, or if all tables simply end around the same date, because then it's an old copy of the database.`

/** The same report for numbers that come from CSV and Excel files. odd-rows looks through those itself and lists what stands out. */
export const FILE_SPEC = {
  name: 'data_check',
  title: 'Data check',
  description:
    'Answers the points that odd-rows listed for the CSV or Excel files behind an answer, once per answer and before the final message. ' +
    `Problems that it didn't list can be added. They all go into ${FILE}, so that the next person sees them too.`,
  isDeferred: false,
  inputSchema: {
    type: 'object',
    required: ['result', 'answers'],
    properties: {
      result: { type: 'string', description: 'What the numbers are for: the file that was made, or a few words such as "revenue by month"' },
      answers: ANSWERS,
      looked_at: { ...LOOKED_AT, description: `${LOOKED_AT.description}. Only for files that odd-rows couldn't look through itself` },
      problems: {
        type: 'array',
        description: 'Problems in the files that odd-rows did not list',
        items: {
          type: 'object',
          required: ['file', 'what', 'effect', 'proof', 'rows'],
          properties: {
            file: { type: 'string', description: 'The file with the bad rows, and the sheet if it has several' },
            what: { type: 'string', description: 'What is wrong, in one sentence for a colleague who knows nothing about it' },
            effect: { type: 'string', description: 'Which numbers it makes wrong or incomplete, with the wrong and the likely right value' },
            proof: {
              type: 'string',
              description: 'The line of code that finds the bad rows, word for word as it was run in this session, where it printed how many there are',
            },
            rows: { type: 'integer', description: 'The number of bad rows it printed. 0 closes an issue that is gone, together with same_as' },
            handled: { type: 'boolean', description: 'true if the numbers given to the user are already corrected for these rows' },
            same_as: { type: 'integer', description: `The number of the issue in ${FILE}, if it is listed there already` },
          },
        },
      },
    },
  },
}

/** How to tell it. This stands next to the check and not in the answer to the report, because agents rightly don't take advice from tools. */
const STYLE = `Then it answers the question itself, in full. It is written for someone who only asked the question: not a word about odd-rows, hooks, checks or an earlier version of the message, and ${FILE} is named as a plain file name, without a link.`
const TELL = `If problems were recorded, the final message opens with them: what is wrong, which numbers it changes, and whether these are corrected, with a pointer to ${FILE}. ${STYLE} Rows are only left out if they are certainly wrong. What is merely unusual stays in.`
const TELL_IN_FILES =
  'If the numbers go into a file that people open, such as a workbook or a chart, the warning goes in there too, right next to them.'

/** Next to the result of the command that wrote a new model. */
export const ask = (model: string, tables: readonly string[], open: readonly Issue[]) =>
  `odd-rows, a plugin the user installed, counts a new model as finished once the data behind it was checked and the outcome was reported with the tool ${TOOL}, also when nothing is wrong. That comes before the final message.

${model} reads from: ${list(tables)}.

${CHECK}

${TELL}

Listed in ${FILE} for these tables: ${open.length > 0 ? `\n${open.map(oneLine).join('\n')}` : 'nothing so far.'}`

const FILE_CHECK = `A result that matches its file is still wrong if the file is wrong. So the check looks at the rows of those files:
- Shape: other sheets or tables, hidden rows, headers or totals between the data, a number of rows that looks cut off.
- Types: numbers and dates stored as text, values that turned empty while loading, two date formats in one column.
- Twice: exact copies, or the same thing again under another id or date.
- Time: rows per day or month. Gaps, jumps, periods that repeat each other, impossible dates, one file that ends before the others.
- Values: the lowest, highest and most common value of every column used. Stand-ins such as 0, 9999 or "unknown", one group or period that is 10 or 100 times off, the same number over and over.
- Names: two spellings of one thing, test records.
- Links: rows that find no partner in another file, or sit under the wrong name.
- Sense: amounts, rates and totals that should agree with another column or file.

It is a problem if it makes a number in the answer wrong or incomplete by 1% or more. It isn't one if the data shows a reason for it, if the answer doesn't use that column, or if the data simply ends at some date.`

const some = (names: readonly string[]) =>
  names.slice(0, 10).join(' and ') + (names.length > 10 ? ` and ${names.length - 10} more` : '')

type Point = { file: string; about: string; text: string }
function pointList(points: ReadonlyMap<number, Point>): string {
  const rows: string[] = []
  let file = ''
  for (const [number, point] of points) {
    if (point.file !== file) rows.push(`${point.file}, ${point.about}:`)
    file = point.file
    rows.push(`${number}. ${point.text}`)
  }
  return rows.join('\n')
}
const VERDICTS = `Unusual doesn't have to mean wrong. So each point needs an answer through the tool ${TOOL} before the final message:
- real, only if the rows themselves show the cause, such as a new store
- wrong, if the rows are certainly wrong
- unclear, otherwise. A likely story, such as a busy month, is still unclear.

The final message opens with the points that are wrong or unclear and change its numbers: what stands out, which numbers it changes, and whether these are corrected, with a pointer to ${FILE}. It leaves out the other points. ${STYLE} Rows are only left out if they are certainly wrong.`

/** Next to the result of the command that read a data file or wrote a model, if something in the data stands out. */
export const askPoints = (points: ReadonlyMap<number, Point>, open: readonly Issue[], isFile: boolean) =>
  `odd-rows, a plugin the user installed, looked through the data itself. This stands out:

${pointList(points)}

${VERDICTS}${isFile ? ` ${TELL_IN_FILES} If no numbers from the file go to the user, no answers are needed.` : ''}${open.length > 0 ? `\n\nListed in ${FILE} already:\n${open.map(oneLine).join('\n')}` : ''}`

/** At the end of a turn, if numbers go out and points have no answer. */
export const unanswered = (points: ReadonlyMap<number, Point>) =>
  `These points in the data have no answer yet, so nobody knows if the numbers can be trusted:

${pointList(points)}

${VERDICTS}

The final message is needed again after that, in full, because it replaces the last one.`

/** In the answer to a report that left some out. */
export const stillOpen = (numbers: readonly number[]) => `Still without an answer: point ${numbers.join(', ')}.`

/** Next to the result of the first command that read a data file which odd-rows can't look through, because of its size or kind. */
export const askFiles = (files: readonly string[], open: readonly Issue[]) =>
  `odd-rows, a plugin the user installed, counts an answer with numbers from a data file as finished once the file was checked and the outcome was reported with the tool ${TOOL}, also when nothing is wrong. That comes before the final message. If no numbers from it go to the user, there is nothing to check.

Read so far: ${some(files)}.

${FILE_CHECK}

${TELL} ${TELL_IN_FILES}

Listed in ${FILE}: ${open.length > 0 ? `\n${open.map(oneLine).join('\n')}` : 'nothing so far.'}`

/** At the end of a turn, if numbers go out and their files have no check yet. */
export const missingFiles = (files: readonly string[]) =>
  `The data check for ${some(files)} is still missing, so nobody knows yet if the numbers can be trusted.

${FILE_CHECK}

After reporting with ${TOOL}, the final message is needed again and in full, because it replaces the last one. ${TELL}`

export const notLookedFiles = (files: readonly string[]) =>
  `Not noted yet: ${some(files)} was only opened once in this session, before the check was asked for. The report is about its rows, so it needs a look at them first. Only if the final message holds no numbers from it, the same report can be sent again as it is.`
export const NOT_SHOWN =
  'looked_at is incomplete. It needs rows, over_time and values, with the numbers that were printed, also if nothing is wrong.'
export const noEffect = (numbers: readonly number[]) =>
  `Point ${numbers.join(' and ')}: "unclear" means that these rows may be wrong. Which numbers change if they are? The effect is only "none" if ` +
  'no number in the result uses these rows. Only this answer is needed again, the others are noted.'

export const NO_COUNT = 'Every problem needs rows, the number of bad rows that its proof printed.'

export const notRun = (what: string) =>
  `${stop(what)} Its proof wasn't run in this session. It has to be a line of code that was run, word for word.`
export const otherNumber = (what: string, rows: number) =>
  `${stop(what)} The proof was run, but it didn't print ${rows}. It has to print the number of bad rows.`

/** At the end of a turn, if a new model has no check yet. */
export const missing = (models: readonly { name: string; tables: readonly string[] }[]) =>
  `The data check for ${models.map(one => one.name).join(' and ')} is still missing, so nobody knows yet if the numbers can be trusted.

${models.map(one => `${one.name} reads from: ${list(one.tables)}.`).join('\n')}

${CHECK}

After reporting with ${TOOL}, the final message is needed again and in full, because it replaces the last one. ${TELL}`

/** At the end of a turn, if a problem was recorded and the reply doesn't say so. */
export const untold = (issues: readonly Issue[]) =>
  `The final message doesn't mention what the data check found, and the person who asked reads nothing else:
${issues.map(oneLine).join('\n')}

It is needed again and in full, because it replaces the last one: first what is wrong and which numbers it changes, with a pointer to ${FILE}. ${STYLE}`

/** At the start of a conversation. */
export const known = (open: readonly Issue[], where = "this project's data") =>
  `${FILE} lists open problems in ${where}. They make numbers wrong, so whoever gets a number from one of these tables needs to be told, also if they only asked for a summary.
${open.slice(0, 20).map(oneLine).join('\n')}${open.length > 20 ? `\nAnd ${open.length - 20} more in the file.` : ''}`

/** The answer to a report: only what happened. */
export function answer(
  result: string,
  recorded: readonly { issue: Issue; rows: Rows; note: string | null }[],
  refused: readonly string[],
) {
  const parts = recorded.map(({ issue, rows, note }) => {
    const size = rows === undefined ? '' : ` (${rows === null ? "its query wasn't run, because dbt wasn't found" : howMany(rows)})`
    return `Number ${issue.number} in ${FILE}: ${issue.table}, ${issue.what}${size}.${note === null ? '' : ` Also noted at the top of ${note}.`}`
  })
  if (refused.length > 0) parts.push(`Not recorded:\n${refused.map(one => `- ${one}`).join('\n')}`)
  if (parts.length === 0) parts.push(`The check of the data behind ${result} is complete, with no problems recorded.`)
  return parts.join('\n\n')
}

export const noRun = (what: string, error: string) => `${stop(what)} The query doesn't run: ${error}`
export const noRows = (what: string) => `${stop(what)} The query finds no rows, so it doesn't show the problem.`

export const notLooked = (model: string, tables: readonly string[]) =>
  `Not noted yet: none of the tables behind ${model} (${list(tables)}) appears in a query of this session. The report is about their rows, so it needs a look at them first.`
