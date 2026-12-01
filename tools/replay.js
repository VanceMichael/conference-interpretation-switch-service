// 本地重放与会务排查工具：读取资料快照，输出裁决结果，不做任何写入。
// 用法：
//   node tools/replay.js report                 事后总报告（会段/语种/回执/归档）
//   node tools/replay.js receipt E2             单条节目回执裁决
//   node tools/replay.js paths public-stream 85 终端在某时刻的合法接入路径
//   node tools/replay.js source F3 85           单条来源在某时刻的状态
//   node tools/replay.js replay                 回听目录
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  adjudicateReceipt,
  fullReport,
  legalPathsAt,
  replayCatalog,
  sourceStateAt,
} from '../src/engine.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const data = JSON.parse(
  await readFile(path.join(here, '..', 'samples', 'records.json'), 'utf8'),
)

const [command, ...args] = process.argv.slice(2)
const out = value => process.stdout.write(JSON.stringify(value, null, 2) + '\n')
const fail = message => {
  process.stderr.write(message + '\n')
  process.exitCode = 1
}

switch (command) {
  case 'report':
    out(fullReport(data))
    break
  case 'receipt': {
    const receipt = data.program_receipts.find(r => r.id === args[0])
    if (!receipt) fail('找不到回执：' + args[0])
    else out(adjudicateReceipt(data, receipt))
    break
  }
  case 'paths': {
    const [terminal, atText] = args
    const at = Number(atText)
    if (!terminal || !Number.isSafeInteger(at)) fail('用法：paths <terminal> <at>')
    else out(legalPathsAt(data, terminal, at))
    break
  }
  case 'source': {
    const [source, atText] = args
    const at = Number(atText)
    if (!source || !Number.isSafeInteger(at)) fail('用法：source <source> <at>')
    else out(sourceStateAt(data, source, at))
    break
  }
  case 'replay':
    out(replayCatalog(data))
    break
  default:
    fail('可用命令：report | receipt <id> | paths <terminal> <at> | source <id> <at> | replay')
}
