import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { Store, ValidationError, emptyData, validateData } from '../src/store.js'

const url = name => new URL('../samples/' + name, import.meta.url)
const [records, schema] = await Promise.all([
  readFile(url('records.json'), 'utf8').then(JSON.parse),
  readFile(url('fields.json'), 'utf8').then(JSON.parse),
])

test('样本资料整体通过字段与引用校验', () => {
  assert.equal(validateData(structuredClone(records), schema), true)
})

test('断引用、错类型、字段缺漏都会被拒绝', () => {
  const bad = structuredClone(records)
  bad.scoped_participants[0].segment = 'S999' // fields.json 中 segment 声明为 @segments
  assert.throws(() => validateData(bad, schema), ValidationError)
  assert.throws(() => validateData(bad, schema), err => err.details.some(d => d.reason === 'brokenReference'))

  const badType = structuredClone(records)
  badType.segments[0].from = '30'
  assert.throws(() => validateData(badType, schema), err => err.details.some(d => d.reason === 'notInteger'))

  const badShape = structuredClone(records)
  delete badShape.terminals[0].user
  assert.throws(() => validateData(badShape, schema), err => err.details.some(d => d.reason === 'fieldShapeMismatch'))
})

test('Store 支持增量接入并保持不可变快照', () => {
  const store = new Store(schema)
  store.replace(structuredClone(records))
  const before = store.snapshot()
  store.upsert('session_signals', {
    id: 'J6', segment: 'S4', kind: 'close', actual: 115, received: 116,
  })
  const after = store.snapshot()
  assert.equal(before.session_signals.length, 5)
  assert.equal(after.session_signals.length, 6)
  // 旧快照不被污染。
  assert.equal(before.session_signals.some(s => s.id === 'J6'), false)

  assert.throws(
    () => store.upsert('unknown_table', { id: 'X' }),
    ValidationError,
  )
  assert.throws(
    () => store.upsert('sources', { id: 'Fx', segment: 'NOPE', language: 'es', type: 'interp', relay: null, speaker: 'nobody' }),
    ValidationError,
  )
})

test('空库结构固定为九张表', () => {
  assert.deepEqual(Object.keys(emptyData()).sort(), Object.keys(schema).sort())
})
