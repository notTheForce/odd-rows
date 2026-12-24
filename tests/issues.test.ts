import { expect, test } from 'claude-code/testing'

import { addNote, dropNote, parse, record, seen } from '../hooks/issues'

const april = {
  table: 'raw_invoices',
  what: 'April 2025 was loaded twice.',
  effect: 'April shows $223,122 instead of $111,561',
  proof: 'select inv_id from raw_invoices group by 1 having count(*) > 1;',
  handled: false,
}
const june = { ...april, what: 'June is in cents', effect: 'June is 100 times too high', proof: 'select 1 from raw_invoices where total > 100000' }

test('a problem comes back from the file as it went in', () => {
  const { text, issue, isNew } = record('', april, 'rpt_billing', 79, '2026-12-24')
  expect(isNew).toBe(true)
  expect(parse(text)).toEqual([issue])
  expect(issue).toEqual({
    number: 1,
    table: 'raw_invoices',
    what: 'April 2025 was loaded twice',
    isOpen: true,
    effect: 'April shows $223,122 instead of $111,561',
    affects: ['rpt_billing'],
    handledIn: [],
    proof: 'select inv_id from raw_invoices group by 1 having count(*) > 1',
  })
})

test('the same problem in a second model joins the first entry, another problem gets its own', () => {
  const one = record('', april, 'rpt_billing', 79, '2026-12-24').text
  const again = record(one, { ...april, what: 'Doubled April', handled: true }, 'rpt_region', 79, '2026-12-25')
  expect(again.isNew).toBe(false)
  expect(again.issue).toMatchObject({ number: 1, affects: ['rpt_billing'], handledIn: ['rpt_region'] })
  const two = record(again.text, june, 'rpt_billing', 47, '2026-12-25').text
  expect(parse(two).map(issue => issue.number)).toEqual([1, 2])
  const named = record(two, { ...june, proof: 'select 2', sameAs: 2 }, 'rpt_region', 47, '2026-12-26')
  expect(named.issue).toMatchObject({ number: 2, affects: ['rpt_billing', 'rpt_region'] })
})

test("what people wrote in the file stays, and so do Windows line ends", () => {
  const windows = record('', april, 'rpt_billing', 79, '2026-12-24')
    .text.replace('```sql', 'Asked the billing team on Monday.\n\n```sql')
    .replace(/\n/g, '\r\n')
  const { text } = record(windows, june, 'rpt_billing', 47, '2026-12-25')
  expect(text).toContain('Asked the billing team on Monday.')
  expect(text.replace(/\r\n/g, '')).not.toContain('\n')
  expect(parse(text)).toHaveLength(2)
  expect(parse(text)[0]?.proof).toBe('select inv_id from raw_invoices group by 1 having count(*) > 1')
})

test('an issue closes when its rows are gone, and opens again when they are back', () => {
  const { text } = record('', april, 'rpt_billing', 79, '2026-12-24')
  const closed = seen(text, 1, 0, '2026-12-30')
  expect(parse(closed)[0]?.isOpen).toBe(false)
  expect(closed).toContain('- Status: gone since 2026-12-30')
  expect(seen(text, 1, 12, '2026-12-30')).toContain('- Last seen: 2026-12-30, 12 rows')
  expect(record(closed, april, 'rpt_billing', 5, '2027-01-02').issue.isOpen).toBe(true)
})

test('the note goes to the top of the model once, and comes off without a trace', () => {
  const sql = "{{ config(materialized='table') }}\nselect 1\n"
  const { issue } = record('', { ...april, what: 'Bad {{ ref() }} text '.repeat(9) }, 'rpt_billing', 79, '2026-12-24')
  const noted = addNote(sql, issue)
  expect(noted).toMatch(/^-- Data issue 1, see DATA_ISSUES\.md: raw_invoices: Bad/)
  expect(noted.split('{{')).toHaveLength(2)
  expect(Math.max(...noted.split('\n').map(row => row.length))).toBeLessThan(121)
  expect(addNote(noted, issue)).toBe(noted)
  expect(dropNote(noted, 1)).toBe(sql)
  expect(dropNote(noted, 2)).toBe(noted)
})
