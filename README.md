# 会段切换时的同传接力与可听范围

## 数据约定

议程以 segment 区分会段，item 是议题。时间为会场 UTC 分钟。segments 是预定时刻，session_signals 是秘书处确认的实际边界。sources 的 relay 是上游源编号，source_operations 的 relay 是某次认领实际选择的上游，可随新认领变更。program_receipts 的 seq 由终端各自编号。语言代码、终端号和源编号各自独立。

资料为本地合成记录。JSON 中的 null 表示该来源未给出字段值。字段字典中的 `int` 是整数，`text` 是字符串，`@表名` 是对相应表记录号的引用。

- `segments` 包含 `id`, `item`, `kind`, `from`, `to`, `public`。
- `scoped_participants` 包含 `id`, `person`, `segment`, `language`, `role`。
- `sources` 包含 `id`, `segment`, `language`, `type`, `relay`, `speaker`。
- `program_receipts` 包含 `id`, `source`, `terminal`, `kind`, `actual`, `received`, `seq`。
- `archive_signoff` 包含 `id`, `segment`, `editor`, `mode`, `at`。
- `source_operations` 包含 `id`, `source`, `person`, `kind`, `at`, `relay`, `received`。
- `session_signals` 包含 `id`, `segment`, `kind`, `actual`, `received`。
- `original_policy` 包含 `id`, `segment`, `audience`, `mode`。
- `terminals` 包含 `id`, `name`, `user`, `kind`。

archive_signoff 中 publicReplay 允许公开回听，noReplay 表示不授权回听。terminals 的 staff 终端对应个人，publicTerminal 为公共节目。original_policy 记录哪个会段可将原声提供给公众。

## 使用资料

使用 Node.js 22.23.4。读取资料及检查关联只用 Node.js 自带模块。

```sh
npm ci --offline --ignore-scripts
npm test
npm run sample
```

`npm run sample -- segments` 只输出指定表。读取程序输出原始资料，可用于本地重放，记录的出现顺序以各来源说明为准。

## 协调服务

服务只做协调与裁决，不处理音频编码；所有判断基于资料快照，纯函数引擎在 `src/engine.js`，HTTP 外壳在 `src/server.js`，增量接入的资料按 `fields.json` 做字段与引用校验（`src/store.js`）。

```sh
npm test            # node:test，含引擎规则、资料校验、HTTP 接口
npm start           # 启动 HTTP 服务，端口取 PORT，默认 8080
npm run replay -- report                 # 会务事后总报告
npm run replay -- receipt E2             # 单条节目回执裁决
npm run replay -- paths public-stream 80 # 终端在某分钟的合法接入路径
npm run replay -- source F3 85           # 单条来源在某分钟的状态
npm run replay -- replay                 # 回听目录
```

### 裁决口径

- **时间双轨**：预定 `from/to` 只作排班依据；实际开闭会以 `session_signals` 的 `actual` 为准。接入合法性按回执的 `actual` 裁决，迟到/可知性按 `received` 单独标注，二者不互相替代。
- **会段与中继隔离**：中继链路每一跳都必须属于同一会段。样本里 F3 静态排班中继指向闭门会段 S2 的 F1，在开放会段 S3 内判为 `relayCrossSegment`；只有换班操作 A4 实际改指同会段 F4、且 F4 的 `confirmUpstream` 到达后，F3 才合法。
- **换班三确认**：接手人须在该会段、该语种授权名单内；接手 `accept` 与所选上游的就绪确认分开到达，只有两者齐备才可接入，`program_receipts.online` 不能替代确认。`end` 操作后旧声道立即关停，不等待新链路就绪。
- **权限按案/会段/语种隔离**：staff 终端按 `scoped_participants` 授权，代表获准参加某案闭门部分不延伸到下一案，也不延伸到同会段其它语种。
- **缺译回退**：公开节目在某语种无合规口译、且 `original_policy` 允许原声时，只给原声来源并在 `originalFallback` 显式列出缺译语种；闭门终端无静默回退，绝不切到另一议程的译流。
- **回执三态**：`legal` / `pending`（含未经许可时段接入，不得收入回听清单或重开旧会段）/ `denied`（如 noReplay 会段的回听申请）。
- **回听独立核准**：回听目录只收 `publicReplay` 签批前（`received <= signoff.at`）已合法接入的公共节目 online 片段；现场听取记录不会被回听签批覆盖，noReplay 与未签批会段不出目录，排除原因逐条保留。

### HTTP 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/health` | 健康检查 |
| GET | `/paths/:terminal?at=<分钟>` | 终端当前合法接入路径、阻断原因与原声回退 |
| GET | `/sources?source=<id>&at=<分钟>` | 单条来源状态、服役方式、中继链、可知时刻 |
| GET | `/segments` / `/segments?segment=<id>` | 事后总报告 / 单会段报告（预定与实际时间、每语种区间、回执台账） |
| GET | `/receipts` / `/receipts?id=<id>` | 回执裁决清单 / 单条裁决 |
| GET | `/replay` | 回听目录（含每条排除原因） |
| GET | `/sessions?segment=<id>` | 秘书处会场记录的实际边界 |
| POST | `/ingest/:table` | 议程决定、换班操作、节目回执等增量接入，校验失败返回 422 |
| POST | `/replace` | 整体替换资料快照（同样校验） |

常见原因码：`notOpened`/`sessionClosed`（会场记录外）、`relayCrossSegment`（中继跨会段）、`relayNotConfirmed`（上游未确认）、`notConfirmed`（接班声道未确认）、`sourceEnded`（旧授权已失效）、`unauthorizedInterpreter`（接手人不在授权名单）、`outOfScope`/`languageNotScoped`（代表权限隔离）、`segmentNotPublic`/`originalDenied`（公开节目与原声政策）、`outsideSessionWindow`（回执实际时刻越界）、`noLegalOnlineSpan`（离线找不到对应合法在线区间）、`replayDenied`/`replayNotSignedOff`（回听签批）。
