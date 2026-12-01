import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import { Store } from '../src/store.js'
import { createServer } from '../src/server.js'

const url = name => new URL('../samples/' + name, import.meta.url)
const [records, schema] = await Promise.all([
  readFile(url('records.json'), 'utf8').then(JSON.parse),
  readFile(url('fields.json'), 'utf8').then(JSON.parse),
])

async function start() {
  const store = new Store(schema)
  store.replace(structuredClone(records))
  const server = await createServer(store)
  await new Promise(resolve => server.listen(0, resolve))
  const port = server.address().port
  const base = 'http://127.0.0.1:' + port
  return {
    base,
    stop: () => new Promise(resolve => server.close(resolve)),
    store,
  }
}

test('健康检查与终端合法路径查询', async () => {
  const { base, stop } = await start()
  try {
    const health = await fetch(base + '/health').then(r => r.json())
    assert.deepEqual(health, { ok: true })

    const paths = await fetch(base + '/paths/public-stream?at=85').then(r => r.json())
    assert.ok(paths.paths.find(p => p.source === 'F4' && p.legal))
    assert.ok(!paths.paths.find(p => p.source === 'F3' && !p.legal))

    const missing = await fetch(base + '/paths/public-stream?at=80').then(r => r.json())
    assert.equal(missing.originalFallback[0].source, 'F5')
    assert.deepEqual(missing.originalFallback[0].interpretationMissing.sort(), ['es', 'fr'])

    const res = await fetch(base + '/paths/ghost?at=80')
    assert.equal(res.status, 404)
  } finally {
    await stop()
  }
})

test('回执裁决、来源状态、回听目录接口', async () => {
  const { base, stop } = await start()
  try {
    const e2 = await fetch(base + '/receipts?id=E2').then(r => r.json())
    assert.equal(e2.status, 'pending')
    assert.ok(e2.reasons.includes('relayCrossSegment'))

    const all = await fetch(base + '/receipts').then(r => r.json())
    assert.equal(all.length, records.program_receipts.length)

    const src = await fetch(base + '/sources?source=F3&at=85').then(r => r.json())
    assert.equal(src.available, true)
    assert.deepEqual(src.relayChain, ['F3', 'F4'])

    const replay = await fetch(base + '/replay').then(r => r.json())
    const s3 = replay.find(s => s.segment === 'S3')
    assert.deepEqual(s3.clips.map(c => c.receipt), ['E6'])
  } finally {
    await stop()
  }
})

test('增量接入换班事件后路径立即按新事实重算', async () => {
  const { base, stop, store } = await start()
  try {
    // 先确认 S4 关闭信号不存在；接入一条合法 close 后窗口更新。
    const before = await fetch(base + '/sessions?segment=S4').then(r => r.json())
    assert.equal(before.closeActual, null)

    const resp = await fetch(base + '/ingest/session_signals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'J6', segment: 'S4', kind: 'close', actual: 115, received: 116 }),
    })
    assert.equal(resp.status, 202)
    const after = await fetch(base + '/sessions?segment=S4').then(r => r.json())
    assert.equal(after.closeActual, 115)
    assert.equal(store.snapshot().session_signals.at(-1).id, 'J6')
  } finally {
    await stop()
  }
})

test('非法资料与坏请求被拒绝', async () => {
  const { base, stop } = await start()
  try {
    const bad = await fetch(base + '/ingest/sources', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'Fx', segment: 'NOPE', language: 'es', type: 'interp', relay: null, speaker: 'x' }),
    })
    assert.equal(bad.status, 422)
    const payload = await bad.json()
    assert.equal(payload.error, 'validationFailed')

    const broken = await fetch(base + '/ingest/session_signals', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not-json',
    })
    assert.equal(broken.status, 400)

    const noAt = await fetch(base + '/sources?source=F3').then(r => r.json())
    assert.equal(noAt.error, 'sourceAndAtRequired')
  } finally {
    await stop()
  }
})
