# 会段切换时的同传接力与可听范围

## 数据约定

议程的 segment 每案内唯一，from 与 to 是会场 UTC 分钟，源终端同时携带实际接入及回执收件时间。relay 是被用作中继的语种源 ID，语言代码不等于源 ID。每个接入方拥有自己的确认流水。

资料为本地合成记录。表与表通过各自辖域的标识关联，缺失值用 JSON `null` 表示。字段字典里的 `int` 表示整数，`text` 表示字符串，`@表名` 表示引用对应表的一条记录。

- `segments` 包含 `id`, `item`, `kind`, `from`, `to`, `public`。
- `scoped_participants` 包含 `id`, `person`, `segment`, `language`, `role`。
- `sources` 包含 `id`, `segment`, `language`, `type`, `relay`, `speaker`。
- `program_receipts` 包含 `id`, `source`, `terminal`, `kind`, `actual`, `received`。
- `archive_signoff` 包含 `id`, `segment`, `editor`, `mode`, `at`。
- `source_operations` 包含 `id`, `source`, `person`, `kind`, `at`。

## 使用资料

使用 Node.js 22.23.4。读取资料及检查关联只用 Node.js 自带模块。

```sh
npm ci --offline --ignore-scripts
npm test
npm run sample
```

`npm run sample -- segments` 只输出指定表。读取程序输出原始资料，可用于本地重放，记录的出现顺序以各来源说明为准。
