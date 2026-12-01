// 会议秘书处口译协调服务（HTTP 外壳）。
// 不处理音频编码，只向终端说明：能接哪个会段、哪条语种、链路何时可用、能否保留回听。
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { Store, ValidationError } from './store.js'
import {
  legalPathsAt,
  adjudicateReceipt,
  fullReport,
  segmentReport,
  replayCatalog,
  sourceStateAt,
  sessionWindow,
} from './engine.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const recordsPath = path.join(here, '..', 'samples', 'records.json')
const schemaPath = path.join(here, '..', 'samples', 'fields.json')

const json = (res, status, payload) => {
  const body = JSON.stringify(payload)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(body)
}

const readBody = req =>
  new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', chunk => {
      raw += chunk
      if (raw.length > 1_000_000) reject(new Error('bodyTooLarge'))
    })
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {})
      } catch {
        reject(new Error('badJson'))
      }
    })
    req.on('error', reject)
  })

export async function createServer(store) {
  const activeStore = store ?? (await Store.fromFiles(recordsPath, schemaPath))
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    const data = () => activeStore.snapshot()
    try {
      if (req.method === 'GET' && url.pathname === '/health') {
        return json(res, 200, { ok: true })
      }

      // 终端查询当前合法接入路径：/paths/:terminal?at=分钟
      const pathsMatch = url.pathname.match(/^\/paths\/([^/]+)$/)
      if (req.method === 'GET' && pathsMatch) {
        const atText = url.searchParams.get('at')
        const at = atText === null ? Number.NaN : Number(atText)
        if (!Number.isSafeInteger(at)) return json(res, 400, { error: 'atRequired' })
        const terminalName = decodeURIComponent(pathsMatch[1])
        const answer = legalPathsAt(data(), terminalName, at)
        if (answer.error) return json(res, 404, answer)
        return json(res, 200, answer)
      }

      if (req.method === 'GET' && url.pathname === '/sources') {
        const source = url.searchParams.get('source')
        const atText = url.searchParams.get('at')
        const at = atText === null ? Number.NaN : Number(atText)
        if (!source || !Number.isSafeInteger(at)) return json(res, 400, { error: 'sourceAndAtRequired' })
        return json(res, 200, sourceStateAt(data(), source, at))
      }

      if (req.method === 'GET' && url.pathname === '/segments') {
        const segment = url.searchParams.get('segment')
        if (segment) return json(res, 200, segmentReport(data(), segment) ?? { error: 'unknownSegment' })
        return json(res, 200, fullReport(data()))
      }

      if (req.method === 'GET' && url.pathname === '/receipts') {
        const id = url.searchParams.get('id')
        const snapshot = data()
        if (id) {
          const receipt = snapshot.program_receipts.find(r => r.id === id)
          if (!receipt) return json(res, 404, { error: 'unknownReceipt' })
          return json(res, 200, adjudicateReceipt(snapshot, receipt))
        }
        return json(res, 200, snapshot.program_receipts.map(r => adjudicateReceipt(snapshot, r)))
      }

      if (req.method === 'GET' && url.pathname === '/replay') {
        return json(res, 200, replayCatalog(data()))
      }

      if (req.method === 'GET' && url.pathname === '/sessions') {
        const segment = url.searchParams.get('segment')
        if (!segment) return json(res, 400, { error: 'segmentRequired' })
        return json(res, 200, sessionWindow(data(), segment))
      }

      // 议程决定、口译间换班、节目端回执都走同一接入口：POST /ingest/:table
      const ingestMatch = url.pathname.match(/^\/ingest\/([^/]+)$/)
      if (req.method === 'POST' && ingestMatch) {
        const body = await readBody(req)
        const row = activeStore.upsert(ingestMatch[1], body)
        return json(res, 202, { accepted: true, table: ingestMatch[1], row })
      }

      if (req.method === 'POST' && url.pathname === '/replace') {
        const body = await readBody(req)
        return json(res, 202, activeStore.replace(body))
      }

      return json(res, 404, { error: 'notFound' })
    } catch (err) {
      if (err instanceof ValidationError) return json(res, 422, { error: 'validationFailed', details: err.details })
      if (err.message === 'badJson') return json(res, 400, { error: 'badJson' })
      if (err.message === 'bodyTooLarge') return json(res, 413, { error: 'bodyTooLarge' })
      return json(res, 500, { error: 'internalError', message: err.message })
    }
  })
  return server
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT || 8080)
  const server = await createServer()
  server.listen(port, () => process.stdout.write(`口译协调服务监听 :${port}\n`))
}
