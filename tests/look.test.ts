import { expect, test } from 'claude-code/testing'

import { look } from '../hooks/look'
import { type Cell, type Table, fromCsv, fromExcel } from '../hooks/table'

const table = (columns: string[], rows: Cell[][]): Table =>
  ({ sheet: '', columns, cells: columns.map((_, c) => rows.map(row => row[c] ?? '')), size: rows.length, hiddenRows: 0, isHidden: false })
const day = (n: number) => new Date(Date.UTC(2025, 0, 1) + n * 86_400_000).toISOString().slice(0, 10)
const found = (columns: string[], rows: Cell[][]) => (look([table(columns, rows)], '2026-12-24')[0]?.points ?? []).map(point => point.text)

/** Half a year of orders, six a day, with nothing wrong. */
const orders = () => Array.from({ length: 181 * 6 }, (_, n) =>
  [`o${n}`, day(Math.floor(n / 6)), n % 2 ? 'North' : 'South', `c${(n * 7) % 97}`, String(10 + ((n * 13) % 50)), String((10 + ((n * 13) % 50)) / (n % 2 ? 10 : 20))])
const COLUMNS = ['order', 'date', 'store', 'customer', 'total', 'tax']
const in4 = (row: Cell[]) => String(row[1]).startsWith('2025-04')

test('nothing stands out in ordinary data', () => {
  expect(found(COLUMNS, orders())).toEqual([])
  expect(look([table(COLUMNS, orders())], '2026-12-24')[0]?.about).toBe('1,086 rows from 1 January 2025 to 30 June 2025')
})

test('what stands out is found and said in plain words', () => {
  const twice = orders().flatMap(row => (in4(row) ? [row, [`x${row[0]}`, ...row.slice(1)]] : [row]))
  expect(found(COLUMNS, twice).join()).toContain('Leaving out order: 100% of the rows in April 2025 have a twin.')
  expect(found(COLUMNS, twice).join()).toContain('April 2025 has 360 rows. The months around it have about 186.')
  expect(found(COLUMNS, orders().filter(row => !in4(row)))).toEqual(['There are no rows at all for April 2025.'])
  expect(found(COLUMNS, orders().map(row => (in4(row) ? [...row.slice(0, 4), Number(row[4]) * 100, Number(row[5]) * 100] : row))).join()).toContain('total is on another scale in April 2025')
  expect(found(COLUMNS, orders().map(row => (String(row[1]) >= '2025-05' && row[2] === 'North' ? [...row.slice(0, 5), Number(row[4]) / 2] : row))).join())
    .toContain('For store "North", total and tax are in another proportion in May 2025 to June 2025: 50%, before that 10%.')
  expect(found(COLUMNS, orders().map((row, n) => (n % 90 === 0 ? [...row.slice(0, 4), '9999', row[5] ?? ''] : row))).join()).toContain('total is exactly 9,999 in 13 rows')
  expect(found(COLUMNS, orders().map((row, n) => (n % 9 === 0 ? [...row.slice(0, 3), 'Test', ...row.slice(4)] : row))).join()).toContain('customer is "Test" in 121 rows.')
  expect(found(COLUMNS, [...orders(), ['', 'Total', '', '', '9', '1']])[0]).toBe('Between the data, 1 row is a total of others, labelled for example "Total".')
  const usage = Array.from({ length: 30 * 9 }, (_, n) => [day(Math.floor(n / 9)), `w${n % 9}`, String((Math.min(Math.floor(n / 9), 20) * 31 + n % 9 * 17) % 101)])
  expect(found(['date', 'space', 'calls'], usage)).toEqual(['22 January 2025 to 30 January 2025: calls has exactly the same values as 21 January 2025.'])
})

test('one day without rows is chance in a small shop, and a gap in a busy one', () => {
  const shop = (perDay: number) => Array.from({ length: 365 }, (_, d) => d)
    .filter(d => d !== 142).flatMap(d => Array.from({ length: perDay + ((d * 7) % 3) }, (_, n) => [`o${d}-${n}`, day(d), String(10 + ((d * 13 + n * 7) % 50))]))
  expect(found(['order', 'date', 'total'], shop(6))).toEqual([])
  expect(found(['order', 'date', 'total'], shop(20))).toEqual(['There are no rows for 23 May 2025, but for every other day.'])
})

test('a table with one row a month: a typo is found, a chance match is not', () => {
  const month = (n: number) => `${2024 + Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}-01`
  const costs = Array.from({ length: 24 }, (_, n) => [month(n), 18000 + ((n * 370) % 900), 9000 + ((n * 530) % 1100), n === 4 ? 1330 : 1300 + n * 10])
  expect(found(['month', 'wages', 'goods', 'energy'], costs)).toEqual([])
  expect(found(['month', 'wages', 'goods', 'energy'], costs.map((row, n) => (n === 14 ? [...row.slice(0, 3), 14400] : row))))
    .toEqual(['energy is 14,400 in March 2025. The months around it have about 1,450.'])
})

test('only somebody can be a test, not a job', () => {
  const staff = (column: string) => found([column, 'date', 'pay'], orders().map((row, n) => [n % 40 ? `Kim ${n % 300}` : 'QA Engineer', String(row[1]), String(row[4])])).join()
  expect(staff('job_role')).not.toContain('looks like a test')
  expect(staff('customer')).toContain('customer looks like a test in 28 rows, such as "QA Engineer".')
})

test('with a sample, the numbers of rows are estimates for the whole table', () => {
  const rows = orders()
  const twice = table(COLUMNS, [...rows, ...rows.filter(in4)])
  const text = (total?: number) => (look([{ ...twice, ...(total === undefined ? {} : { total }) }], '2026-12-24')[0]?.points ?? []).map(point => [point.text, point.rows])
  const [exact, sampled] = [text()[0], text(twice.size * 10)[0]]
  expect(exact?.[0]).toMatch(/^\d+ rows have an exact copy/)
  expect(sampled?.[0]).toMatch(/^about [\d,]+0 rows have an exact copy/)
  expect(sampled?.[1]).toBe(0)
})

test('CSV files are read with their quotes, line breaks and separators', () => {
  const [one] = fromCsv('\uFEFFa;b\r\n1;"x; ""y"""\r\n2;"two\nlines"\r\n3;z\r\n')
  expect(one).toMatchObject({ columns: ['a', 'b'], size: 3, cells: [['1', '2', '3'], ['x; "y"', 'two\nlines', 'z']] })
})

test('Excel files are read with their dates, texts and numbers', () => {
  const bytes = (Uint8Array as any).fromBase64(EXCEL)
  expect(fromExcel(bytes)).toEqual([{
    sheet: 'Sales & more', columns: ['date', 'store', 'total'], size: 3, hiddenRows: 0, isHidden: false,
    cells: [['2025-01-31', '2025-02-01', '2025-02-02 14:05'], ['Köln <1>', 'Köln <1>', ''], [12.5, '1,300.00', 7]],
  }])
})

// Made with openpyxl.
const EXCEL =
  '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'
