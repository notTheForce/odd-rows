// node --test cli/test.mjs
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const command = fileURLToPath(new URL('./odd-rows.mjs', import.meta.url))
const folder = mkdtempSync(join(tmpdir(), 'data-'))
const run = (args, input) => spawnSync(process.execPath, [command, ...args], { cwd: folder, input, encoding: 'utf8' })

const day = n => new Date(Date.UTC(2025, 0, 1) + n * 86_400_000).toISOString().slice(0, 10)
const rows = Array.from({ length: 181 * 4 }, (_, n) => `o${n},${day(Math.floor(n / 4))},${10 + ((n * 13) % 50)}`)
writeFileSync(join(folder, 'good.csv'), ['order,date,total', ...rows].join('\n'))
writeFileSync(join(folder, 'gap.csv'), ['order,date,total', ...rows.filter(row => !row.includes('2025-04'))].join('\n'))

test('a file with a gap, one without, and one that is not there', () => {
  const gap = run(['gap.csv'])
  assert.match(gap.stdout, /gap\.csv, 604 rows from 1 January 2025 to 30 June 2025\. This stands out:\n1\. There are no rows at all for April 2025\./)
  assert.match(gap.stdout, /Unusual doesn't have to mean wrong/)
  assert.equal(gap.status, 0)
  assert.match(run(['good.csv']).stdout, /nothing stands out/)
  const none = run(['none.csv'])
  assert.equal(none.status, 2)
  assert.match(none.stderr, /none\.csv doesn't exist/)
})

test('the same for code', () => {
  const [{ file, tables }] = JSON.parse(run(['--json', 'gap.csv']).stdout)
  assert.equal(file, 'gap.csv')
  assert.equal(tables[0].points[0].text, 'There are no rows at all for April 2025.')
})

test('an MCP client can list the tool and call it', () => {
  const ask = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params })
  const lines = [
    ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }),
    JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }), ask(2, 'tools/list'),
    ask(3, 'tools/call', { name: 'look_through_data', arguments: { path: join(folder, 'gap.csv') } }),
    ask(4, 'tools/call', { name: 'look_through_data', arguments: { path: join(folder, 'none.csv') } }), ask(5, 'something/else'), 'no json',
  ]
  const replies = run(['mcp'], `${lines.join('\n')}\n`).stdout.trim().split('\n').map(line => JSON.parse(line))
  assert.deepEqual(replies.map(reply => reply.id), [1, 2, 3, 4, 5, null])
  assert.equal(replies[0].result.protocolVersion, '2025-06-18')
  assert.equal(replies[1].result.tools[0].name, 'look_through_data')
  assert.match(replies[2].result.content[0].text, /There are no rows at all for April 2025/)
  assert.equal(replies[3].result.isError, true)
  assert.equal(replies[4].error.code, -32601)
})
