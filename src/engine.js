// 会段切换 / 同传接力领域引擎。
// 全部为纯函数：输入资料快照（与 samples/records.json 同构），输出裁决结果。
// 时间一律为会场 UTC 分钟；actual 是事件实际发生时刻，received 是后台收到时刻，
// 合法性按 actual 裁决，后台“何时可知”按 received 单独记录，两者不互相替代。

const OPEN = 'open'
const CLOSE = 'close'

const byTime = (a, b) => a.at - b.at || a.received - b.received || (a.id < b.id ? -1 : 1)

const index = data => {
  const map = new Map()
  for (const [table, rows] of Object.entries(data)) {
    for (const row of rows) map.set(table + ':' + row.id, row)
  }
  return map
}

const ref = (data, table, id) => data[table].find(row => row.id === id) || null

/** 秘书处会场记录给出的实际会段边界；预定时刻不参与裁决。 */
export function sessionWindow(data, segmentId) {
  const signals = data.session_signals
    .filter(s => s.segment === segmentId)
    .sort((a, b) => a.actual - b.actual || a.received - b.received)
  const open = signals.find(s => s.kind === OPEN) || null
  const close = signals.find(s => s.kind === CLOSE) || null
  return {
    segment: segmentId,
    openActual: open ? open.actual : null,
    openReceived: open ? open.received : null,
    closeActual: close ? close.actual : null,
    closeReceived: close ? close.received : null,
  }
}

export function isOpenAt(data, segmentId, at) {
  const w = sessionWindow(data, segmentId)
  if (w.openActual === null || at < w.openActual) return false
  if (w.closeActual !== null && at > w.closeActual) return false
  return true
}

/** 译员是否在该会段、该语言组内得到授权（议题/会段随 scoped 记录隔离）。 */
export function interpreterAuthorized(data, segmentId, person, language) {
  return data.scoped_participants.some(
    p =>
      p.segment === segmentId &&
      p.person === person &&
      p.language === language &&
      p.role === 'interpreter',
  )
}

function delegateScopes(data, person) {
  return data.scoped_participants.filter(p => p.person === person && p.role === 'delegate')
}

function operationsOf(data, sourceId) {
  return data.source_operations.filter(o => o.source === sourceId).sort(byTime)
}

/**
 * 来源在 actual 时刻 t 的状态。
 * 返回 { available, reasons, assignment, relayChain, regime, knownAt }。
 *
 * 两类服役方式：
 *  - steady：来源没有 accept/confirmUpstream 操作，按 sources.speaker 的既有排班服役，
 *    遇 end 操作终止；
 *  - handover：出现 accept 或 confirmUpstream 后，声道必须经换班确认才能上线，
 *    声道已上线消息（program_receipts.online）不能替代这些确认。
 * 中继来源实际使用的上游以最近一次 accept 选择的 relay 为准；静态 sources.relay 仅排班参考。
 */
export function sourceStateAt(data, sourceId, at, seen = new Set()) {
  const src = ref(data, 'sources', sourceId)
  if (!src) return { available: false, reasons: ['unknownSource'], assignment: null, relayChain: [] }
  if (seen.has(sourceId)) {
    return { available: false, reasons: ['relayCycle'], assignment: null, relayChain: [...seen, sourceId] }
  }
  seen.add(sourceId)

  const reasons = []
  const window = sessionWindow(data, src.segment)
  if (window.openActual === null || at < window.openActual) reasons.push('notOpened')
  if (window.closeActual !== null && at > window.closeActual) reasons.push('sessionClosed')

  const ops = operationsOf(data, sourceId)
  const prior = ops.filter(o => o.at <= at)
  const hasHandover = ops.some(o => o.kind === 'accept' || o.kind === 'confirmUpstream')
  const latest = prior.length ? prior[prior.length - 1] : null
  const latestAccept = [...prior].reverse().find(o => o.kind === 'accept') || null
  const ownConfirmation = prior.filter(o => o.kind === 'confirmUpstream')
  const ended = latest && latest.kind === 'end'
  const selectedRelay = latestAccept ? latestAccept.relay : src.relay

  let assignment = null
  let regime = 'steady'
  let gatingReceived = []

  if (hasHandover) {
    regime = 'handover'
    if (ended) {
      reasons.push('sourceEnded')
    } else if (latestAccept) {
      assignment = { person: latestAccept.person, relay: latestAccept.relay, at: latestAccept.at }
      gatingReceived.push(latestAccept.received)
      if (src.type === 'interp' && !interpreterAuthorized(data, src.segment, latestAccept.person, src.language)) {
        reasons.push('unauthorizedInterpreter')
      }
    } else if (ops.some(o => o.kind === 'confirmUpstream')) {
      // 无 accept 的接班声道（如 F4）：由排班译员值守，但其就绪必须经 confirmUpstream 确认。
      assignment = { person: src.speaker, relay: src.relay, at: ownConfirmation[0]?.at ?? null }
    } else {
      reasons.push('noClaim')
    }
    // 自身确认只约束“无上游”的接班声道；中继声道的就绪由上游确认承担。
    if (!selectedRelay && ownConfirmation.length === 0) reasons.push('notConfirmed')
    else if (ownConfirmation.length) gatingReceived.push(ownConfirmation[ownConfirmation.length - 1].received)
  } else {
    if (ended) {
      reasons.push('sourceEnded')
    } else {
      assignment = { person: src.speaker, relay: src.relay, at: null }
    }
    if (src.type === 'interp' && !interpreterAuthorized(data, src.segment, src.speaker, src.language)) {
      reasons.push('unauthorizedInterpreter')
    }
  }

  // 中继链路核验：每一跳都必须属于同一可听会段，闭门源不得混入开放节目。
  const relayChain = [sourceId]
  let relayId = assignment ? assignment.relay : src.relay
  let guard = 0
  while (relayId) {
    if (guard++ > 32) {
      reasons.push('relayCycle')
      break
    }
    const upstream = ref(data, 'sources', relayId)
    if (!upstream) {
      reasons.push('relayMissing')
      break
    }
    relayChain.push(relayId)
    if (upstream.segment !== src.segment) {
      reasons.push('relayCrossSegment')
      break
    }
    const upState = sourceStateAt(data, relayId, at, new Set(seen))
    if (!upState.available) reasons.push('upstreamUnavailable')
    // 选中的上游必须已得到对应就绪确认（steady 排班声道无需额外确认）。
    const upOps = operationsOf(data, relayId)
    const upHandover = upOps.some(o => o.kind === 'accept' || o.kind === 'confirmUpstream')
    const upConfirm = upOps.filter(o => o.kind === 'confirmUpstream' && o.at <= at)
    if (upHandover && upConfirm.length === 0) {
      reasons.push('relayNotConfirmed')
    } else {
      gatingReceived.push(...upConfirm.map(o => o.received))
    }
    relayId = upState.assignment ? upState.assignment.relay : upstream.relay
  }

  const available = reasons.length === 0 && assignment !== null
  const knownAt = available
    ? regime === 'handover'
      ? Math.max(window.openReceived ?? -Infinity, ...gatingReceived)
      : window.openReceived
    : null

  return {
    available,
    reasons: [...new Set(reasons)],
    assignment,
    relayChain,
    regime,
    knownAt,
    segment: src.segment,
    language: src.language,
    type: src.type,
  }
}

/** 把来源的可用性展开成 actual 时间轴上的区间，供事后报告与回执核对。 */
export function availabilityIntervals(data, sourceId) {
  const src = ref(data, 'sources', sourceId)
  if (!src) return []
  const w = sessionWindow(data, src.segment)

  // 该来源可能引用到的全部声道：自身、静态中继、各次 accept 实际选择的中继，递归展开。
  const related = new Set()
  const queue = [sourceId]
  while (queue.length) {
    const id = queue.shift()
    if (related.has(id)) continue
    related.add(id)
    const s = ref(data, 'sources', id)
    if (!s) continue
    if (s.relay) queue.push(s.relay)
    for (const op of operationsOf(data, id)) if (op.relay) queue.push(op.relay)
  }

  const points = new Set()
  if (w.openActual !== null) points.add(w.openActual)
  if (w.closeActual !== null) points.add(w.closeActual)
  for (const id of related) for (const op of operationsOf(data, id)) points.add(op.at)
  const bounds = [...points].sort((a, b) => a - b)
  const intervals = []
  for (let i = 0; i < bounds.length - 1; i++) {
    const from = bounds[i]
    const to = bounds[i + 1]
    const state = sourceStateAt(data, sourceId, from + 0.5)
    const last = intervals[intervals.length - 1]
    if (last && last.available === state.available && String(last.reasons) === String(state.reasons)) {
      last.to = to
    } else {
      intervals.push({ from, to, available: state.available, reasons: state.reasons, regime: state.regime })
    }
  }
  return intervals
}

/** 终端的静态权限范围（staff 终端绑定个人，publicTerminal 为公共节目）。 */
export function terminalRights(data, terminalName) {
  const terminal = data.terminals.find(t => t.name === terminalName)
  if (!terminal) return { terminal: null, kind: null, scopes: [] }
  const scopes = terminal.user ? delegateScopes(data, terminal.user) : []
  return { terminal, kind: terminal.kind, scopes }
}

function originalAllowedPublic(data, segmentId) {
  return data.original_policy.some(p => p.segment === segmentId && p.audience === 'public' && p.mode === 'allow')
}

function terminalCanReach(data, terminalName, source, at) {
  const { terminal, kind, scopes } = terminalRights(data, terminalName)
  if (!terminal) return { allowed: false, reasons: ['unknownTerminal'] }
  const reasons = []
  if (kind === 'publicTerminal') {
    const seg = ref(data, 'segments', source.segment)
    if (!seg || seg.public !== 'yes') reasons.push('segmentNotPublic')
    // 会段是否实际开放由 sourceStateAt 统一给出（notOpened/sessionClosed），这里不重复。
    if (source.type === 'original' && !originalAllowedPublic(data, source.segment)) reasons.push('originalDenied')
  } else {
    const inRoom = scopes.some(s => s.segment === source.segment)
    if (!inRoom) reasons.push('outOfScope')
    if (source.type === 'interp' && !scopes.some(s => s.segment === source.segment && s.language === source.language)) {
      reasons.push('languageNotScoped')
    }
  }
  return { allowed: reasons.length === 0, reasons }
}

/**
 * 终端在 actual 时刻 t 可接入的合法路径全集。
 * 公开终端缺译且原声政策允许时，只给原声并显式标注缺译；
 * staff 终端找不到合规口译时直接阻断，绝不静默切到另一议题的译流。
 */
export function legalPathsAt(data, terminalName, at) {
  const { terminal, kind } = terminalRights(data, terminalName)
  if (!terminal) return { terminal: terminalName, error: 'unknownTerminal', paths: [] }
  const paths = []
  for (const source of data.sources) {
    const reach = terminalCanReach(data, terminalName, source, at)
    const state = sourceStateAt(data, source.id, at)
    const blocked = [...reach.reasons, ...state.reasons]
    paths.push({
      source: source.id,
      segment: source.segment,
      item: ref(data, 'segments', source.segment)?.item ?? null,
      language: source.language,
      type: source.type,
      relayChain: state.relayChain,
      legal: blocked.length === 0,
      reasons: [...new Set(blocked)],
      knownAt: state.knownAt,
    })
  }
  const legal = paths.filter(p => p.legal)
  const fallback = []
  if (kind === 'publicTerminal') {
    for (const segmentId of new Set(data.sources.map(s => s.segment))) {
      const seg = ref(data, 'segments', segmentId)
      if (!seg || seg.public !== 'yes' || !isOpenAt(data, segmentId, at)) continue
      const originals = data.sources.filter(s => s.segment === segmentId && s.type === 'original')
      for (const original of originals) {
        const reach = terminalCanReach(data, terminalName, original, at)
        const state = sourceStateAt(data, original.id, at)
        if (!(reach.allowed && state.available)) continue
        // 仅在存在“无任何合规口译语种”时才退原声，并逐项列出缺译语种。
        const missing = [...new Set(
          data.sources
            .filter(s => s.segment === segmentId && s.type === 'interp')
            .filter(s => !legal.some(p => p.source === s.id))
            .map(s => s.language),
        )]
        if (missing.length === 0) continue
        fallback.push({ source: original.id, segment: segmentId, language: original.language, interpretationMissing: missing })
      }
    }
  }
  return { terminal: terminalName, at, kind, paths, originalFallback: fallback }
}

/**
 * 逐条裁决节目回执。actual 决定接入当时是否合法，received 用于迟到/可知性核对。
 * 结论：legal（合法）/ pending（待处理，含未经许可时段接入）/ denied（明确拒绝，如 noReplay）。
 */
export function adjudicateReceipt(data, receipt) {
  const source = ref(data, 'sources', receipt.source)
  const terminal = data.terminals.find(t => t.name === receipt.terminal)
  const result = {
    receipt: receipt.id,
    kind: receipt.kind,
    terminal: receipt.terminal,
    source: receipt.source,
    segment: source ? source.segment : null,
    actual: receipt.actual,
    received: receipt.received,
    status: 'pending',
    reasons: [],
    late: false,
  }
  if (!source) return { ...result, reasons: ['unknownSource'] }
  if (!terminal) return { ...result, reasons: ['unknownTerminal'] }

  const window = sessionWindow(data, source.segment)
  if (window.openActual === null || receipt.actual < window.openActual) result.reasons.push('outsideSessionWindow')
  if (window.closeActual !== null && receipt.actual > window.closeActual) result.reasons.push('outsideSessionWindow')
  if (window.closeReceived !== null && receipt.received > window.closeReceived) result.late = true

  const reach = terminalCanReach(data, receipt.terminal, source, receipt.actual)
  result.reasons.push(...reach.reasons)
  const state = sourceStateAt(data, source.id, receipt.actual)
  result.reasons.push(...state.reasons)
  result.relayChain = state.relayChain
  if (state.knownAt !== null && receipt.received < state.knownAt) {
    result.reasons.push('reportedBeforeConfirmationKnown')
  }

  if (receipt.kind === 'offline') {
    const hadLegalSpan = hasLegalOnlineSpan(data, receipt.terminal, receipt.source, receipt.actual)
    if (!hadLegalSpan) result.reasons.push('noLegalOnlineSpan')
    result.status = result.reasons.length === 0 && hadLegalSpan ? 'legal' : 'pending'
    return finalize(result)
  }

  if (receipt.kind === 'replayRequested') {
    const signoff = data.archive_signoff.find(r => r.segment === source.segment)
    if (!signoff || signoff.mode !== 'publicReplay') {
      result.status = 'denied'
      result.reasons.push(signoff ? 'replayDenied' : 'replayNotSignedOff')
      return finalize(result)
    }
    result.status = result.reasons.length === 0 ? 'legal' : 'pending'
    return finalize(result)
  }

  // online 及其它接入类回执：任何一项不满足都列为待处理，不得收入回听清单。
  result.status = result.reasons.length === 0 ? 'legal' : 'pending'
  return finalize(result)
}

function finalize(result) {
  result.reasons = [...new Set(result.reasons)]
  return result
}

function hasLegalOnlineSpan(data, terminalName, sourceId, untilActual) {
  return data.program_receipts.some(r => {
    if (r.terminal !== terminalName || r.source !== sourceId || r.kind !== 'online') return false
    if (r.actual > untilActual) return false
    return adjudicateReceipt(data, r).status === 'legal'
  })
}

/**
 * 回听目录：回听权限与现场权限分别核准。
 * publicReplay 只可引用签批（received <= signoff.at）前已合法接入的公共节目片段；
 * noReplay / 未签批会段不出目录；现场听取记录不会被回听签批覆盖。
 */
export function replayCatalog(data) {
  const verdicts = data.program_receipts.map(r => adjudicateReceipt(data, r))
  return data.segments.map(seg => {
    const signoff = data.archive_signoff.find(r => r.segment === seg.id) || null
    const base = {
      segment: seg.id,
      item: seg.item,
      signoff: signoff ? { mode: signoff.mode, editor: signoff.editor, at: signoff.at } : null,
      clips: [],
      excluded: [],
    }
    if (!signoff) return { ...base, authorized: false, reason: 'replayNotSignedOff' }
    if (signoff.mode !== 'publicReplay') return { ...base, authorized: false, reason: 'replayDenied' }

    for (const verdict of verdicts.filter(v => v.segment === seg.id)) {
      const receipt = ref(data, 'program_receipts', verdict.receipt)
      const terminal = data.terminals.find(t => t.name === receipt.terminal)
      if (receipt.kind !== 'online') {
        base.excluded.push({ receipt: receipt.id, reason: 'notAnOnlineClip' })
        continue
      }
      if (terminal?.kind !== 'publicTerminal') {
        base.excluded.push({ receipt: receipt.id, reason: 'notPublicProgram' })
        continue
      }
      if (verdict.status !== 'legal') {
        base.excluded.push({ receipt: receipt.id, reason: 'receiptNotLegal', detail: verdict.reasons })
        continue
      }
      if (receipt.received > signoff.at) {
        base.excluded.push({ receipt: receipt.id, reason: 'receivedAfterSignoff' })
        continue
      }
      base.clips.push({
        receipt: receipt.id,
        source: receipt.source,
        actual: receipt.actual,
        received: receipt.received,
      })
    }
    return { ...base, authorized: true }
  })
}

/** 单会段事后报告：排班时刻、实际边界、每语种可用性、缺译与回执台账。 */
export function segmentReport(data, segmentId) {
  const seg = ref(data, 'segments', segmentId)
  if (!seg) return null
  const window = sessionWindow(data, segmentId)
  const sources = data.sources.filter(s => s.segment === segmentId)
  const languages = {}
  for (const source of sources) {
    const intervals = availabilityIntervals(data, source.id)
    languages[source.language] = {
      source: source.id,
      type: source.type,
      scheduledRelay: source.relay,
      intervals,
      missing: intervals.some(i => !i.available),
    }
  }
  const receipts = data.program_receipts
    .filter(r => sources.some(s => s.id === r.source))
    .map(r => adjudicateReceipt(data, r))
  return {
    segment: segmentId,
    item: seg.item,
    kind: seg.kind,
    public: seg.public,
    scheduled: { from: seg.from, to: seg.to },
    actual: {
      open: window.openActual,
      openReceived: window.openReceived,
      close: window.closeActual,
      closeReceived: window.closeReceived,
    },
    originalPolicy: data.original_policy.filter(p => p.segment === segmentId),
    languages,
    receipts,
  }
}

/** 会务事后总报告：每种语言在哪段可用、缺译、回执处理与归档原因都可追溯。 */
export function fullReport(data) {
  return {
    segments: data.segments.map(s => segmentReport(data, s.id)),
    replay: replayCatalog(data),
    receipts: data.program_receipts.map(r => adjudicateReceipt(data, r)),
  }
}
