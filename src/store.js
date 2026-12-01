// 内存资料存储：加载/增量写入均按 fields.json 字段字典与引用关系校验。
// 不依赖任何第三方模块；记录出现顺序保留来源顺序，时间裁决全部在 engine 完成。
import { readFile } from 'node:fs/promises'

const TABLES = [
  'segments',
  'scoped_participants',
  'sources',
  'program_receipts',
  'archive_signoff',
  'source_operations',
  'session_signals',
  'original_policy',
  'terminals',
]

export class ValidationError extends Error {
  constructor(details) {
    super('资料校验未通过')
    this.name = 'ValidationError'
    this.details = details
  }
}

export async function loadSchema(path) {
  return JSON.parse(await readFile(path, 'utf8'))
}

export function emptyData() {
  return Object.fromEntries(TABLES.map(t => [t, []]))
}

export function validateData(data, schema) {
  const details = []
  for (const table of TABLES) {
    if (!Array.isArray(data[table])) {
      details.push({ table, reason: 'missingTable' })
      continue
    }
  }
  if (details.length) throw new ValidationError(details)

  const ids = {}
  for (const table of TABLES) ids[table] = new Set(data[table].map(row => row.id))

  for (const table of TABLES) {
    const fields = schema[table]
    for (const row of data[table]) {
      const where = { table, id: row.id }
      const keys = Object.keys(row)
      if (keys.length !== Object.keys(fields).length || keys.some(k => !(k in fields))) {
        details.push({ ...where, reason: 'fieldShapeMismatch' })
        continue
      }
      for (const [key, kind] of Object.entries(fields)) {
        const value = row[key]
        if (value === null) continue
        if (kind === 'int') {
          if (!Number.isSafeInteger(value)) details.push({ ...where, key, reason: 'notInteger' })
        } else if (kind.startsWith('@')) {
          const target = kind.slice(1)
          if (typeof value !== 'string' || !ids[target].has(value)) {
            details.push({ ...where, key, reason: 'brokenReference', target })
          }
        } else if (typeof value !== 'string') {
          details.push({ ...where, key, reason: 'notText' })
        }
      }
    }
  }
  if (details.length) throw new ValidationError(details)
  return true
}

export class Store {
  constructor(schema) {
    this.schema = schema
    this.data = emptyData()
  }

  static async fromFiles(recordsPath, schemaPath) {
    const [data, schema] = await Promise.all([
      readFile(recordsPath, 'utf8').then(JSON.parse),
      loadSchema(schemaPath),
    ])
    validateData(data, schema)
    const store = new Store(schema)
    store.data = data
    return store
  }

  replace(data) {
    validateData(data, this.schema)
    this.data = data
    return this.snapshot()
  }

  upsert(table, row) {
    if (!TABLES.includes(table)) throw new ValidationError([{ table, reason: 'unknownTable' }])
    const candidate = this.snapshot()
    const idx = candidate[table].findIndex(r => r.id === row.id)
    if (idx >= 0) candidate[table][idx] = row
    else candidate[table].push(row)
    validateData(candidate, this.schema)
    this.data = candidate
    return row
  }

  snapshot() {
    return Object.fromEntries(TABLES.map(t => [t, this.data[t].map(r => ({ ...r }))]))
  }
}

export { TABLES }
