import { expect, test } from 'claude-code/testing'

const TOOL = 'mcp__odd-rows__data_check'
const LOOK = { rows: '432 rows, 79 copies', over_time: '2025-04: 158 rows, 200. 2025-05: 71 rows, 100', values: 'total: 1 to 90, mostly 5 (12 times)' }
const SQL = "with invoices as (select * from {{ ref('stg_invoices') }})\nselect month, sum(total) as total from invoices group by 1\n"

/** A folder in memory. dbt answers `rows` to every query, and `bash` says what a command prints. */
function world(on: any, files: Record<string, string>, rows: () => number | string, bash: (command: string) => string = () => '', isLate = false) {
  const calls: string[][] = []
  const plain = (path: string) => path.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/') // on Windows /shop arrives as C:\\shop
  on('clock.sleep', () => (isLate ? { value: undefined } : new Promise(() => {}))) // the time limit for dbt
  on('fs.exists', (_: unknown, e: any) => ({ value: plain(e.path) in files }))
  on('fs.read', (_: unknown, e: any) => {
    if (!(plain(e.path) in files)) throw new Error('fs.read failed: ENOENT')
    return { value: files[plain(e.path)] }
  })
  on('fs.write', (_: unknown, e: any) => {
    files[plain(e.path)] = e.data ?? e.content ?? e.text
    return { value: undefined }
  })
  on('fs.list', (_: unknown, e: any) => {
    const folder = `${plain(e.path)}/`
    const inside = Object.keys(files).filter(path => path.startsWith(folder)).map(path => path.slice(folder.length))
    const names = [...new Set(inside.map(path => path.split('/')[0] ?? ''))]
    return { value: names.map(name => ({ name, kind: inside.includes(name) ? 'file' : 'dir', size: 1, mtimeMs: 1, isLink: false })) }
  })
  on('process.run', (_: unknown, e: any) => {
    calls.push([...e.argv])
    const answer = rows()
    const isVersion = e.argv.includes('--version')
    return {
      value: {
        exitCode: isVersion || typeof answer === 'number' ? 0 : 2,
        stdout: isVersion ? 'dbt' : JSON.stringify({ show: [{ n: answer }] }),
        stderr: '', isStdoutTruncated: false, isStderrTruncated: false,
      },
    }
  })
  on('tool.register', (_: unknown, e: any) => ({ value: { tool: `mcp__odd-rows__${e.name ?? 'data_check'}` } }))
  on('command.register', () => ({ value: { command: 'data-issues' } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('prompt.context', (_: unknown, e: any) => ({ blocks: e.blocks }))
  on('prompt.submit', (_: unknown, e: any) => ({ text: e.text }))
  on('classic.Stop', () => ({}))
  on('tool.call', { tool: 'Write' }, (_: unknown, e: any) => {
    files[plain(e.file_path)] = e.content
    return { result: { filePath: e.file_path } }
  })
  on('tool.call', { tool: 'Bash' }, (_: unknown, e: any) => ({ result: { stdout: bash(e.command), stderr: '' } }))
  return calls
}

const project = () => ({
  '/shop/dbt_project.yml': "name: shop\nmodel-paths: ['models']\n",
  '/shop/models/staging/stg_invoices.sql': "select * from {{ source('app', 'raw_invoices') }}\n",
}) as Record<string, string>
const start = { cwd: '/shop', surface: null, isInteractive: false }
const stop = (last_assistant_message: string) => ({ stop_hook_active: false, last_assistant_message, permission_mode: 'default' }) as any
const april = {
  table: 'raw_invoices', what: 'April was loaded twice', effect: 'April is 200 instead of 100', proof: 'select id from raw_invoices group by 1 having count(*) > 1',
}

test('a new model is asked about, a problem is written down, told and remembered', async ($, on) => {
  const files = project()
  const calls = world(on, files, () => 79)
  await $.session.start(start as any)

  const wrote: any = await $.tool.call({ tool: 'Write', file_path: '/shop/models/marts/rpt_billing.sql', content: SQL } as any)
  expect(wrote.context.join('\n')).toContain('rpt_billing reads from: stg_invoices, raw_invoices.')

  const early: any = await $.classic.Stop(stop('Done.'))
  expect(early.block).toContain('data check for rpt_billing is still missing')

  const told: any = await $.tool.call({ tool: TOOL, model: 'rpt_billing', looked_at: LOOK, problems: [april] } as any)
  expect(told.result).toContain('Number 1 in DATA_ISSUES.md')
  expect(calls[calls.length - 1]?.join(' ')).toContain('having count(*) > 1')
  expect(files['/shop/DATA_ISSUES.md']).toContain('## 1. raw_invoices: April was loaded twice')
  expect(files['/shop/models/marts/rpt_billing.sql']).toMatch(/^-- Data issue 1, see DATA_ISSUES\.md: raw_invoices: April was loaded twice\./)

  const quiet: any = await $.classic.Stop(stop('I added the model.'))
  expect(quiet.block).toContain('April was loaded twice')
  const loud: any = await $.classic.Stop(stop('April was loaded twice, see DATA_ISSUES.md.'))
  expect(loud.block).toBeUndefined()

  const context: any = await $.prompt.context({ blocks: [] } as any)
  expect(context.blocks[0].text).toContain('1. raw_invoices: April was loaded twice. April is 200 instead of 100. Affects: rpt_billing.')
})

test('nothing wrong only counts after a look at the tables', async ($, on) => {
  const files = project()
  world(on, files, () => 0)
  await $.session.start(start as any)
  await $.tool.call({ tool: 'Write', file_path: '/shop/models/rpt_two.sql', content: SQL } as any)
  expect(JSON.stringify(await $.tool.call({ tool: TOOL, model: 'rpt_two', looked_at: { rows: 'fine' }, problems: [] } as any))).toContain('looked_at is incomplete')
  const fine = { tool: TOOL, model: 'rpt_two', looked_at: LOOK, problems: [] } as any
  expect(JSON.stringify(await $.tool.call(fine))).toContain('appears in a query')
  await $.tool.call({ tool: 'Bash', command: 'dbt show --inline "select count(*) from raw_invoices"' } as any)
  expect(((await $.tool.call(fine)) as any).result).toContain('data behind rpt_two is complete')
  expect(((await $.classic.Stop(stop('Done.'))) as any).block).toBeUndefined()
  expect(files['/shop/DATA_ISSUES.md']).toBeUndefined()
})

test('a query that finds nothing, or fails, is not recorded', async ($, on) => {
  const files = project()
  let rows: number | string = 0
  world(on, files, () => rows)
  await $.session.start(start as any)
  await $.tool.call({ tool: 'Write', file_path: '/shop/models/rpt_three.sql', content: SQL } as any)
  const report = { tool: TOOL, model: 'rpt_three', looked_at: LOOK, problems: [april] } as any
  expect(((await $.tool.call(report)) as any).result).toContain('finds no rows')
  rows = 'Binder Error'
  expect(((await $.tool.call(report)) as any).result).toContain("doesn't run")
  expect(files['/shop/DATA_ISSUES.md']).toBeUndefined()
})

test('a recheck closes what is gone and takes the note out of the model', async ($, on) => {
  const files = project()
  let rows = 79
  world(on, files, () => rows)
  await $.session.start(start as any)
  await $.tool.call({ tool: 'Write', file_path: '/shop/models/rpt_four.sql', content: SQL } as any)
  await $.tool.call({ tool: TOOL, model: 'rpt_four', looked_at: LOOK, problems: [april] } as any)
  const run = async (args: string) => ((await $.command.run({ command: 'data-issues', args } as any)) as any).text
  expect(await run('')).toContain('April is 200 instead of 100')
  expect(await run('recheck')).toContain('still there, 79 rows')
  rows = 0
  expect(await run('recheck')).toContain('gone')
  expect(files['/shop/DATA_ISSUES.md']).toContain('- Status: gone since')
  expect(files['/shop/models/rpt_four.sql']).toBe(SQL)
  expect(await run('')).toContain('No open data issues')
  expect(((await $.prompt.context({ blocks: [] } as any)) as any).blocks).toEqual([])
})

test('outside a dbt project nothing happens', async ($, on) => {
  const files = { '/notes/readme.txt': 'hi' } as Record<string, string>
  world(on, files, () => 0)
  await $.session.start({ ...start, cwd: '/notes' } as any)
  const wrote: any = await $.tool.call({ tool: 'Write', file_path: '/notes/models/a.sql', content: 'select 1' } as any)
  expect(wrote.context).toBeUndefined()
  expect(((await $.classic.Stop(stop('Done.'))) as any).block).toBeUndefined()
})

const twice = {
  file: 'sales.csv', what: 'May 2025 is there twice', effect: 'May is 200 instead of 100', rows: 79,
  proof: "print(df.duplicated('order_id').sum())",
}
const load = "import pandas as pd; df = pd.read_csv('data/sales.csv')"

test('numbers from a CSV: asked, proven, written down, told and remembered', async ($, on) => {
  const files = { '/shop/data/sales.csv': 'order_id,total\n1,2\n', '/shop/check.py': `${load}\n${twice.proof}` } as Record<string, string>
  world(on, files, () => 0, command => (command.includes('check.py') ? 'duplicates\n79\n' : 'order_id total\n'))
  await $.session.start({ ...start } as any)
  const bash = async (command: string) => (await $.tool.call({ tool: 'Bash', command } as any)) as any
  expect((await bash('ls -la data/*.csv')).context).toBeUndefined()
  expect((await bash(`python -c "${load}; print(df.head())"`)).context.join()).toContain('Read so far: data/sales.csv.')
  expect((await bash(`python -c "${load}; df.groupby('month').sum().to_csv('summary.csv')"`)).context).toBeUndefined()
  expect((await bash('python -c "print(open(\'summary.csv\').read())"')).context).toBeUndefined()

  expect(((await $.classic.Stop(stop('May is 200.'))) as any).block).toContain('data check for data/sales.csv is still missing')
  const report = (problem: object) => $.tool.call({ tool: TOOL, result: 'summary.csv', looked_at: LOOK, problems: [problem] } as any) as Promise<any>
  expect((await report(twice)).result).toContain("Its proof wasn't run in this session")
  await bash('python check.py')
  expect((await report({ ...twice, rows: 80 })).result).toContain("it didn't print 80")
  expect(JSON.stringify(await report({ ...twice, rows: undefined }))).toContain('needs rows')
  expect((await bash(`python -c "x = open(r'\\\\shop\\\\DATA\\\\sales.csv')"`)).context).toBeUndefined()
  expect(files['/shop/DATA_ISSUES.md']).toBeUndefined()
  expect((await report(twice)).result).toContain('Number 1 in DATA_ISSUES.md')
  expect(files['/shop/DATA_ISSUES.md']).toContain('- Affects: summary.csv\n')

  expect(((await $.classic.Stop(stop('May is 200.'))) as any).block).toContain('May 2025 is there twice')
  expect(((await $.classic.Stop(stop('May is there twice, see DATA_ISSUES.md.'))) as any).block).toBeUndefined()
  expect(((await $.prompt.context({ blocks: [] } as any)) as any).blocks[0].text).toContain('the data in this folder')
})

test('files: nothing wrong needs a second look, and an answer without numbers needs no check', async ($, on) => {
  world(on, { '/shop/Sales 2025.xlsx': '' }, () => 0)
  await $.session.start({ ...start } as any)
  const bash = (command: string) => $.tool.call({ tool: 'Bash', command } as any)
  await bash(`python -c "import pandas as pd; print(pd.read_excel('Sales 2025.xlsx').columns)"`)
  expect(((await $.classic.Stop(stop('It has the columns date and total.'))) as any).block).toBeUndefined()
  const fine = { tool: TOOL, result: 'columns', looked_at: LOOK, problems: [] } as any
  expect(JSON.stringify(await $.tool.call(fine))).toContain('was only opened once')
  await bash(`python -c "import pandas as pd; print(pd.read_excel('Sales 2025.xlsx').describe())"`)
  expect(((await $.tool.call(fine)) as any).result).toContain('is complete')
  expect(((await $.classic.Stop(stop('The total is 12.'))) as any).block).toBeUndefined()
})

/** Lets the plugin look through the files, not only see them. */
function readable(on: any, files: Record<string, string>) {
  const plain = (path: string) => path.replace(/^[A-Za-z]:/, '').replace(/\\/g, '/')
  on('fs.stat', (_: unknown, e: any) => ({ value: { size: files[plain(e.path)]?.length ?? 0, kind: 'file', mtimeMs: 1 } }))
}
const days = (from: number, to: number) => Array.from({ length: to - from }, (_, n) => new Date(Date.UTC(2025, 0, 1 + from + n)).toISOString().slice(0, 10))
const csv = (rows: string[]) => ['date,store,total', ...rows].join('\n')
const sales = (dates: string[]) => dates.flatMap((date, n) => [`${date},North,${10 + ((n * 7) % 31)}`, `${date},South,${50 + ((n * 11) % 37)}`])

test('a CSV with something odd: every point needs an answer, and what is wrong is written down and told', async ($, on) => {
  const all = sales(days(0, 181))
  const files = { '/shop/sales.csv': csv([...all, ...all.filter(row => row.startsWith('2025-04'))].sort()) } as Record<string, string>
  world(on, files, () => 0)
  readable(on, files)
  await $.session.start({ ...start } as any)
  const wrote: any = await $.tool.call({ tool: 'Bash', command: 'head -5 sales.csv' } as any)
  const text = wrote.context.join()
  expect(text).toContain('sales.csv, 422 rows from 1 January 2025 to 30 June 2025:')
  expect(text).toMatch(/1\. .* have an exact copy in the table, all in April 2025\./)
  expect(text).toContain('2. April 2025 has 120 rows. The months around it have about 6')
  expect(((await $.classic.Stop(stop('April is 200.'))) as any).block).toContain('have no answer yet')

  const report = (answers: object[]) => $.tool.call({ tool: TOOL, result: 'sales per month', answers } as any) as Promise<any>
  const copy = { point: 1, verdict: 'wrong', why: 'each April row is there twice', effect: 'April is 200 instead of 100', handled: true }
  expect(JSON.stringify(await report([{ ...copy, verdict: 'maybe' }]))).toContain('Every answer needs')
  const first = (await report([copy])).result
  expect(first).toContain('Number 1 in DATA_ISSUES.md: sales.csv')
  expect(first).toContain('Still without an answer: point 2.')
  expect((await report([{ point: 2, verdict: 'unclear', why: 'same copies', effect: 'none' }])).result).not.toContain('Still without')
  expect(files['/shop/DATA_ISSUES.md']).toContain('- Handled in: sales per month')
  expect(files['/shop/DATA_ISSUES.md']).not.toContain('## 2.')
  expect(((await $.classic.Stop(stop('April is 100.'))) as any).block).toContain('exact copy')
  expect(((await $.classic.Stop(stop('April was there twice, see DATA_ISSUES.md.'))) as any).block).toBeUndefined()
})

test('a CSV where nothing stands out: nobody is bothered', async ($, on) => {
  const files = { '/shop/sales.csv': csv(sales(days(0, 181))) } as Record<string, string>
  world(on, files, () => 0)
  readable(on, files)
  await $.session.start({ ...start } as any)
  expect(((await $.tool.call({ tool: 'Bash', command: 'head -5 sales.csv' } as any)) as any).context).toBeUndefined()
  expect(((await $.classic.Stop(stop('The total is 12,345.'))) as any).block).toBeUndefined()
})

test('a recheck looks through the file again', async ($, on) => {
  const all = sales(days(0, 181))
  const files = { '/shop/sales.csv': csv([...all, ...all.filter(row => row.startsWith('2025-04'))].sort()) } as Record<string, string>
  world(on, files, () => 0)
  readable(on, files)
  await $.session.start({ ...start } as any)
  await $.tool.call({ tool: 'Bash', command: 'head -5 sales.csv' } as any)
  const answers = [1, 2].map(point => ({ point, verdict: 'wrong', why: 'copies', effect: point === 1 ? 'April is 200 instead of 100' : 'none' }))
  await $.tool.call({ tool: TOOL, result: 'sales', answers } as any)
  const run = async () => ((await $.command.run({ command: 'data-issues', args: 'recheck' } as any)) as any).text
  expect(await run()).toContain('still there, 60 rows')
  files['/shop/sales.csv'] = csv(all)
  expect(await run()).toContain('gone')
  expect(files['/shop/DATA_ISSUES.md']).toContain('- Status: gone since')
})

test('dbt: the tables behind a new model are fetched and looked through', async ($, on) => {
  const files = project()
  world(on, files, () => 0)
  const asked: string[] = []
  const rows = sales(days(0, 181)).map(row => row.split(','))
  const twice = [...rows, ...rows.filter(row => row[0]?.startsWith('2025-04'))]
  let lines = ['1\th\t422\t430\tday\tstore\ttotal', ...twice.map(row => `1\tr\t${row.join('\t')}`)]
  on('process.spawn', async function* (_: unknown, e: any) {
    asked.push(e.argv.join(' '))
    const text = JSON.stringify({ show: lines.map(r => ({ r })) })
    yield { stream: 'stdout', text: text.slice(0, 1000) }
    yield { stream: 'stdout', text: text.slice(1000) }
    return { value: { code: 0, signal: null } }
  })
  files['/shop/models/staging/stg_invoices.sql'] = "select * from {{ source('app', 'raw_invoices') }} i join {{ ref('stg_stores') }} s using (store)\n"
  await $.session.start(start as any)
  const wrote: any = await $.tool.call({ tool: 'Write', file_path: '/shop/models/rpt_five.sql', content: "select day, sum(total) from {{ ref('stg_invoices') }} group by 1" } as any)
  expect(asked[0]).toContain("[[ref('stg_invoices'), source('app', 'raw_invoices')]]")
  const text = wrote.context.join()
  expect(text).toContain('stg_invoices, 422 rows from 1 January 2025 to 30 June 2025:')
  expect(text).toContain('1. 8 rows of raw_invoices are missing here, because a join finds no partner for them.')
  expect(text).toContain('2. 120 rows have an exact copy in the table, all in April 2025.')
  expect(((await $.classic.Stop(stop('Done.'))) as any).block).toContain('have no answer yet')
  const answers = [1, 2, 3].map(point => ({ point, verdict: point === 2 ? 'wrong' : 'real', why: 'copies', effect: 'April is 200 instead of 100' }))
  expect(((await $.tool.call({ tool: TOOL, model: 'rpt_five', answers } as any)) as any).result).toContain('Also noted at the top of models/rpt_five.sql.')
  expect(files['/shop/models/rpt_five.sql']).toMatch(/^-- Data issue 1, see DATA_ISSUES\.md: stg_invoices: 120 rows have an exact copy/)

  lines = ['1\th\t362\t0\tday\tstore\ttotal', ...rows.map(row => `1\tr\t${row.join('\t')}`)]
  const quiet: any = await $.tool.call({ tool: 'Write', file_path: '/shop/models/rpt_six.sql', content: "select day, sum(total) from {{ ref('stg_invoices') }} group by 1" } as any)
  expect(quiet.context).toBeUndefined()
  expect(((await $.classic.Stop(stop('April was twice, see DATA_ISSUES.md.'))) as any).block).toBeUndefined()
})

test('dbt: what is fine for one model is not asked again for the next', async ($, on) => {
  const files = project()
  world(on, files, () => 0)
  const rows = sales(days(0, 181)).map(row => row.split(','))
  const lines = ['1\th\t422\t0\tday\tstore\ttotal', ...[...rows, ...rows.filter(row => row[0]?.startsWith('2025-04'))].map(row => `1\tr\t${row.join('\t')}`)]
  on('process.spawn', async function* () {
    yield { stream: 'stdout', text: JSON.stringify({ show: lines.map(r => ({ r })) }) }
    return { value: { code: 0, signal: null } }
  } as any)
  await $.session.start(start as any)
  const write = async (name: string) =>
    ((await $.tool.call({ tool: 'Write', file_path: `/shop/models/${name}.sql`, content: "select day, sum(total) from {{ ref('stg_invoices') }} group by 1" } as any)) as any).context
  expect((await write('rpt_one')).join()).toContain('120 rows have an exact copy')
  const answers = [1, 2].map(point => ({ point, verdict: 'real', why: 'both were sold', effect: 'none' }))
  await $.tool.call({ tool: TOOL, model: 'rpt_one', answers } as any)
  expect(await write('rpt_two')).toBeUndefined()
})

test('"unclear" without an effect is asked back once', async ($, on) => {
  const files = { '/shop/sales.csv': csv(sales(days(0, 181)).filter(row => !row.startsWith('2025-04'))) } as Record<string, string>
  world(on, files, () => 0)
  readable(on, files)
  await $.session.start({ ...start } as any)
  await $.tool.call({ tool: 'Bash', command: 'head -5 sales.csv' } as any)
  const report = (effect: string) => $.tool.call({ tool: TOOL, result: 'sales', answers: [{ point: 1, verdict: 'unclear', why: 'April has no rows', effect }] } as any) as any
  expect(JSON.stringify(await report('none'))).toContain('Which numbers change')
  expect((await report('April is missing in the half-year')).result).toContain('Number 1 in DATA_ISSUES.md')
})

test('answers count however a model sends its list', async ($, on) => {
  const files = { '/shop/sales.csv': csv(sales(days(0, 181)).filter(row => !row.startsWith('2025-04'))) } as Record<string, string>
  world(on, files, () => 0)
  readable(on, files)
  await $.session.start({ ...start } as any)
  await $.tool.call({ tool: 'Bash', command: 'head -5 sales.csv' } as any)
  const one = { point: '1', verdict: 'Wrong', why: 'April has no rows', effect: 'April is missing', handled: 'false' }
  const send = (answers: unknown) => $.tool.call({ tool: TOOL, result: 'sales', answers, problems: null } as any) as any
  for (const answers of [JSON.stringify([one]), one, [one]]) expect((await send(answers)).result).toContain('Number 1 in DATA_ISSUES.md')
})

test('dbt: a database that never answers does not hold up the work', async ($, on) => {
  const files = project()
  world(on, files, () => 0, () => '', true)
  on('process.spawn', async function* () {
    await new Promise(() => {})
  } as any)
  await $.session.start(start as any)
  const wrote: any = await $.tool.call({ tool: 'Write', file_path: '/shop/models/rpt_slow.sql', content: "select * from {{ ref('stg_invoices') }}" } as any)
  expect(wrote.context.join()).toContain('rpt_slow reads from')
})
