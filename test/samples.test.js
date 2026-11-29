import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const load = async name => JSON.parse(await readFile(new URL('../samples/' + name, import.meta.url), 'utf8'))
const [data, schema] = await Promise.all([load('records.json'), load('fields.json')])
const row = (table, id) => data[table].find(item => item.id === id)

test('样本字段、记录号及关联表可以独立读取', () => {
  assert.deepEqual(Object.keys(data), Object.keys(schema))
  for (const [table, fields] of Object.entries(schema)) {
    assert.ok(data[table].length > 0)
    const ids = new Set(data[table].map(item => item.id))
    assert.equal(ids.size, data[table].length, table)
    for (const item of data[table]) {
      assert.deepEqual(Object.keys(item), Object.keys(fields), table)
      for (const [key, kind] of Object.entries(fields)) {
        const value = item[key]
        if (value === null) continue
        if (kind === 'int') assert.ok(Number.isSafeInteger(value), table + '.' + key)
        else if (kind.startsWith('@')) assert.ok(row(kind.slice(1), value), table + '.' + key)
        else assert.equal(typeof value, 'string', table + '.' + key)
      }
    }
  }
})

test('关联样本保留来源范围和实际发生顺序', () => {
  assert.equal(row('sources','F3').relay,'F1'); assert.notEqual(row('sources','F1').segment,row('sources','F3').segment)
  assert.ok(row('session_signals','J2').actual > row('segments','S3').from)
  assert.ok(row('program_receipts','E2').actual < row('session_signals','J2').actual)
  assert.equal(row('source_operations','A4').relay,'F4')
  assert.ok(row('program_receipts','E4').received > row('source_operations','A4').received)
})
