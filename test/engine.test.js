import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

import {
  adjudicateReceipt,
  availabilityIntervals,
  fullReport,
  isOpenAt,
  legalPathsAt,
  replayCatalog,
  segmentReport,
  sessionWindow,
  sourceStateAt,
} from '../src/engine.js'

const load = async name => JSON.parse(await readFile(new URL('../samples/' + name, import.meta.url), 'utf8'))
const data = await load('records.json')
const row = (table, id) => data[table].find(item => item.id === id)
const verdict = id => adjudicateReceipt(data, row('program_receipts', id))
const find = (rows, id) => rows.find(r => (r.receipt ?? r.segment ?? r.id) === id)

test('实际边界以秘书处会场记录为准，预定时刻不决定开闭会', () => {
  const w = sessionWindow(data, 'S3')
  assert.deepEqual([w.openActual, w.closeActual], [78, 90])
  assert.equal(isOpenAt(data, 'S3', 75), false) // 预定 75 开会，但会场记录 78 才实际开
  assert.equal(isOpenAt(data, 'S3', 78), true)
  assert.equal(isOpenAt(data, 'S3', 90), true)
  assert.equal(isOpenAt(data, 'S3', 91), false)
})

test('静态中继指向闭门会段时该链路非法，同会段上游就绪后才可接入', () => {
  // F3 排班中继是 S2 的 F1，S3 开放时属于跨会段（闭门源混入开放节目）。
  let state = sourceStateAt(data, 'F3', 80)
  assert.equal(state.available, false)
  assert.ok(state.reasons.includes('relayCrossSegment'))
  assert.deepEqual(state.relayChain, ['F3', 'F1'])

  // A4（84）实际改指同会段 F4，但 F4 的 confirmUpstream 84 才确认、88 才送达：
  // actual 85 已满足全部事实确认，链路合法；76 早于会议实际开始，仍非法。
  state = sourceStateAt(data, 'F3', 85)
  assert.equal(state.available, true)
  assert.deepEqual(state.relayChain, ['F3', 'F4'])
  assert.equal(state.knownAt, 88) // 后台到 88 才能知道链路可用

  state = sourceStateAt(data, 'F3', 76)
  assert.equal(state.available, false)
  assert.ok(state.reasons.includes('notOpened'))
  assert.ok(state.reasons.includes('relayCrossSegment'))
})

test('接手人及实际上游双确认缺一不可，声道上线消息不能替代确认', () => {
  // F4 无中继，confirmUpstream 在 82：81 时不可用，82 起可用。
  assert.equal(sourceStateAt(data, 'F4', 81).available, false)
  assert.deepEqual(sourceStateAt(data, 'F4', 81).reasons, ['notConfirmed'])
  assert.equal(sourceStateAt(data, 'F4', 82).available, true)

  // E3 是 81 上报的 online：早于上游确认，只能列为待处理。
  assert.equal(verdict('E3').status, 'pending')
  assert.ok(verdict('E3').reasons.includes('notConfirmed'))
})

test('接手译员必须在授权案与语言组内，未授权接手被阻断', () => {
  const tampered = structuredClone(data)
  // 新增一条由未获 S3/es 授权的译员发起的 accept。
  tampered.source_operations.push({
    id: 'A9', source: 'F3', person: 'int-a', kind: 'accept', at: 86, relay: 'F4', received: 87,
  })
  const state = sourceStateAt(tampered, 'F3', 87)
  assert.equal(state.available, false)
  assert.ok(state.reasons.includes('unauthorizedInterpreter'))
})

test('代表的闭门授权按案、会段、语种隔离，不能延伸到下一案或别的语种', () => {
  // rep-1 只有 S2/es：S3 任何来源都 outOfScope；S2 的 fr 来源 F1 语种不匹配。
  const s2 = legalPathsAt(data, 'closed-room', 63)
  const f1 = s2.paths.find(p => p.source === 'F1')
  const f2 = s2.paths.find(p => p.source === 'F2')
  assert.equal(f1.legal, false)
  assert.ok(f1.reasons.includes('languageNotScoped'))
  assert.equal(f2.legal, true)

  const s3 = legalPathsAt(data, 'closed-room', 85)
  assert.ok(s3.paths.every(p => !p.legal))
  assert.ok(s3.paths.find(p => p.source === 'F3').reasons.includes('outOfScope'))

  // rep-2 的 S4 授权不回溯 D-1 的任何会段。
  const d1 = legalPathsAt(data, 'other-room', 85)
  assert.ok(d1.paths.filter(p => p.item === 'D-1').every(p => !p.legal))
})

test('旧授权失效立即关停旧声道，不等新链路就绪', () => {
  // F2 在 75 收到 end：76 时 S2 仍实际开会（78 才闭），但 F2 已必须关停。
  const state = sourceStateAt(data, 'F2', 76)
  assert.equal(state.available, false)
  assert.ok(state.reasons.includes('sourceEnded'))
  assert.equal(sourceStateAt(data, 'F2', 63).available, true)
})

test('节目端回执按 actual/received 双时间核对，未经许可接入列为待处理', () => {
  // E1：S2 实际会段内、终端有权限、链路可用 → 合法。
  assert.equal(verdict('E1').status, 'legal')

  // E2：actual 76 早于 S3 实际开会 78，且当时中继跨会段 → 待处理。
  const e2 = verdict('E2')
  assert.equal(e2.status, 'pending')
  assert.ok(e2.reasons.includes('outsideSessionWindow'))
  assert.ok(e2.reasons.includes('relayCrossSegment'))

  // E6：88 分钟接入，F3/F4 双确认已齐 → 合法。
  assert.equal(verdict('E6').status, 'legal')

  // E4：rep-1 无 fr 授权，且找不到对应的合法 online 区间，迟到送达 → 待处理。
  const e4 = verdict('E4')
  assert.equal(e4.status, 'pending')
  assert.ok(e4.reasons.includes('languageNotScoped'))
  assert.ok(e4.reasons.includes('noLegalOnlineSpan'))
  assert.equal(e4.late, true)
})

test('回听权限独立于现场权限，noReplay 会段拒绝回听申请', () => {
  const e5 = verdict('E5')
  assert.equal(e5.status, 'denied')
  assert.ok(e5.reasons.includes('replayDenied'))
})

test('回听目录只收签批前已合法接入的公共节目片段，现场记录不被签批覆盖', () => {
  const catalog = replayCatalog(data)
  const s1 = find(catalog, 'S1')
  const s2 = find(catalog, 'S2')
  const s3 = find(catalog, 'S3')
  const s4 = find(catalog, 'S4')

  assert.equal(s1.authorized, true) // 有 publicReplay 签批，但没有任何片段可引
  assert.deepEqual(s1.clips, [])
  assert.equal(s2.authorized, false)
  assert.equal(s2.reason, 'replayDenied')
  assert.equal(s4.authorized, false)
  assert.equal(s4.reason, 'replayNotSignedOff')

  // S3：只有 E6 满足“合法 + 公共节目 + 签批（96）前送达”。
  assert.deepEqual(s3.clips.map(c => c.receipt), ['E6'])
  const excluded = Object.fromEntries(s3.excluded.map(e => [e.receipt, e.reason]))
  assert.equal(excluded.E2, 'receiptNotLegal')
  assert.equal(excluded.E3, 'receiptNotLegal')

  // 闭门现场听取（E1）即使后来有签批也不会被收入公共回听。
  assert.ok(!s3.clips.some(c => c.receipt === 'E1'))
})

test('公开节目缺译时可退原声并显式标注缺译，闭门终端不得静默切到别案译流', () => {
  // 80 分钟：S3 已实际开会，但 es/fr 口译都未就绪；原声政策允许 → 只给 F5 并标注缺译。
  const at80 = legalPathsAt(data, 'public-stream', 80)
  assert.deepEqual(at80.paths.filter(p => p.legal).map(p => p.source), ['F5'])
  assert.equal(at80.originalFallback.length, 1)
  assert.deepEqual(at80.originalFallback[0].interpretationMissing.sort(), ['es', 'fr'])

  // 85 分钟：F4 已合规，原声回退取消。
  const at85 = legalPathsAt(data, 'public-stream', 85)
  assert.deepEqual(at85.originalFallback, [])
  assert.ok(at85.paths.find(p => p.source === 'F4').legal)

  // 闭门会段 S2 对公众原声政策 deny：公开终端拿不到 S2 任何路径。
  const at63 = legalPathsAt(data, 'public-stream', 63)
  assert.ok(at63.paths.filter(p => p.segment === 'S2').every(p => !p.legal))
  assert.deepEqual(at63.originalFallback, [])

  // staff 终端在无合规口译时没有任何静默回退。
  const staff = legalPathsAt(data, 'other-room', 95)
  assert.equal(staff.paths.every(p => !p.legal), true)
  assert.deepEqual(staff.originalFallback, [])
})

test('事后报告能追溯每语种可用区间、缺译与归档原因', () => {
  const report = fullReport(data)
  const s3 = find(report.segments, 'S3')
  const es = s3.languages.es
  assert.equal(es.source, 'F3')
  const good = es.intervals.filter(i => i.available)
  assert.deepEqual([good[0].from, good[good.length - 1].to], [84, 90])
  assert.equal(es.missing, true) // 78–84 缺译

  const fr = s3.languages.fr
  assert.deepEqual(fr.intervals.filter(i => i.available).map(i => [i.from, i.to]), [[82, 90]])

  const receiptIds = report.receipts.map(r => r.receipt)
  assert.deepEqual(new Set(receiptIds), new Set(data.program_receipts.map(r => r.id)))
  assert.ok(report.replay.some(s => s.segment === 'S2' && s.reason === 'replayDenied'))
})

test('可用性区间在换班点正确分段，且中继循环被识别', () => {
  const intervals = availabilityIntervals(data, 'F3')
  assert.ok(intervals.length >= 3)
  assert.ok(intervals.some(i => i.from === 84 && i.available))

  const cyclic = structuredClone(data)
  cyclic.sources.find(s => s.id === 'F4').relay = 'F3'
  cyclic.source_operations.find(o => o.id === 'A4').relay = 'F4'
  const state = sourceStateAt(cyclic, 'F3', 86)
  assert.equal(state.available, false)
  assert.ok(state.reasons.includes('relayCycle') || state.reasons.includes('relayCrossSegment'))
})

test('单会段报告保留预定与实际两套时间', () => {
  const s2 = segmentReport(data, 'S2')
  assert.deepEqual(s2.scheduled, { from: 45, to: 75 })
  assert.deepEqual(s2.actual.open, 45)
  assert.deepEqual(s2.actual.close, 78)
})
