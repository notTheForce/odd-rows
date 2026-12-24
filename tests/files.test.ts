import { expect, test } from 'claude-code/testing'

import { namedIn, wasRun } from '../hooks/files'

test('data files are found in commands and scripts, however they are written', () => {
  expect(namedIn("df = pd.read_csv('data/sales.csv')\nx = pd.read_excel(\"Sales 2025.xlsx\", sheet_name='A')")).toEqual(['data/sales.csv', 'Sales 2025.xlsx'])
  expect(namedIn('python report.py ../in/orders.tsv > out.txt')).toEqual(['../in/orders.tsv'])
  expect(namedIn('head -5 My\\ File.csv | cut -c1-80')).toEqual(['My File.csv'])
  expect(namedIn("duckdb -c \"select * from 'data/2025-*.csv.gz'\"")).toEqual(['data/2025-*.csv.gz'])
  expect(namedIn('Import-Csv C:\\Users\\me\\sales.csv | Measure-Object total -Sum')).toEqual(['C:\\Users\\me\\sales.csv'])
  expect(namedIn('ls -la *.csv && find . -name "*.xlsx"; cp a.csv b.csv')).toEqual([])
  expect(namedIn("if name.endswith('.csv'): print(name)")).toEqual([])
  expect(namedIn('cat notes.csvx config.json')).toEqual([])
})

test('a proof counts if its lines were run and its number was printed', () => {
  const runs = [
    { text: "df = pd.read_csv('a.csv')\nbad = df[df.total > 9000]\nprint(len(bad))", output: 'rows\n1,315\n0.5' },
    { text: 'print(df.shape)', output: '(12, 4)' },
  ]
  expect(wasRun(runs, 'bad = df[ df.total>9000 ]\nprint(len(bad))', 1315)).toBe('yes')
  expect(wasRun(runs, 'bad = df[df.total > 9000]', 131)).toBe('another number')
  expect(wasRun(runs, 'bad = df[df.total > 9000]', 5)).toBe('another number')
  expect(wasRun(runs, 'bad = df[df.total > 8000]', 1315)).toBe('never')
  expect(wasRun(runs, '', 12)).toBe('never')
})
