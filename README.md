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
