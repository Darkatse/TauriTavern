# 记忆类扩展 API（当前落地状态）

本文档记录 TauriTavern 记忆、数据库与检索类扩展 API 的当前状态。

TauriTavern 遵循 SillyTavern 的完整历史契约：`getContext().chat` 是当前聊天的完整、有序消息数组，数组下标就是 0-based 绝对消息索引。增强 API 不替代这一契约，而是把有界读取、定位、搜索和扩展状态持久化交给 Rust 后端。

## 1. 唯一入口

公开 ABI 刻意只有一个入口，不提供 alias：

```js
await (window.__TAURITAVERN__?.ready ?? window.__TAURITAVERN_MAIN_READY__);
const api = window.__TAURITAVERN__.api.chat;
```

## 2. 当前 chat 与身份

- `api.chat.current.ref()`：当前聊天引用。
- `api.chat.current.handle()`：当前聊天 handle。
- `api.chat.current.windowInfo()`：保留六字段 Promise ABI；`mode` 固定为 `'off'`，`windowStartIndex` 固定为 `0`，`windowLength === totalCount === chat.length`。
- `handle.stableId()`：可持久化的稳定聊天身份。
- `handle.summary({ includeMetadata? })`：无需读取消息正文的摘要。

## 3. 有界历史读取

- `handle.history.tail({ limit })`
- `handle.history.before(page, { limit })`
- `handle.history.beforePages(page, { limit, pages })`

这些方法单次只返回请求的页，适合后台批处理或避免扩展再创建一份全量数组。它们不会改变前端 `chat[]` 或 DOM。

分页 cursor 带文件签名；聊天被其他写入改变后，旧 cursor 会明确失败，调用方应重新从 `tail()` 开始。

## 4. 后端定位与搜索

- `handle.locate.findLastMessage({ role?, hasTopLevelKeys?, hasExtraKeys?, scanLimit? })`
- `handle.searchMessages({ query, limit?, filters? })`

`filters` 支持：

- `role?: 'user' | 'assistant' | 'system'`
- `startIndex?: number`
- `endIndex?: number`
- `scanLimit?: number`

当前搜索是轻量文本召回，不引入向量库或全量常驻索引。CJK/无空格 query 会扩展 bigram tokens；扩展应使用 `scanLimit` 明确性能边界。

## 5. 内置 Summarize

TauriTavern 保留 SillyTavern Summarize 扩展的三种来源：Main API、外部 Extras 与 WebLLM。新建设置默认使用已由 TauriTavern 支持的 Main API；已经显式保存的来源保持不变。Extras 仍是用户配置的外部服务，宿主不伪造同源 `/api/summarize` 模块。

摘要仍按上游逻辑写入 `message.extra.memory` 并通过原有 extension prompt 注入；请求完成时只检查当前聊天身份，避免将结果写入另一个聊天。

Main API 与 WebLLM 自动摘要仍须先达到聊天总条数门槛。间隔为 0 时关闭自动触发。检查从最新消息向前，遇到已有摘要就停，条数与词数均计入系统消息。任一阈值满足即停止检查，词数阈值关闭时跳过分词。手动执行 `/summarize` 不检查这两个阈值。

原始提示词模式和 WebLLM 在异步计算 token 前只快照上份摘要之后、最后一条消息之前的区间。请求跳过系统消息和空正文。系统提示词和上份摘要占用 token 预算，但不占每次请求的消息条数。

聊天混合召回的设计与边界见 `docs/CurrentState/VectorApi.md`。

## 6. 每聊天扩展状态

小状态写入 header 的 namespace：

- `handle.metadata.get()`
- `handle.metadata.setExtension({ namespace, value })`

大状态使用独立 KV JSON store：

- `handle.store.getJson({ namespace, key })`
- `handle.store.setJson({ namespace, key, value })`
- `handle.store.updateJson({ namespace, key, value })`
- `handle.store.renameKey({ namespace, key, newKey })`
- `handle.store.deleteJson({ namespace, key })`
- `handle.store.listKeys({ namespace })`

消息本身的修改仍应通过 `await getContext().saveChat()` 保存；不要 import `script.js` 内部实现，也不要直接写 JSONL。

## 7. 持续开发约束

- 保持 `getContext().chat` 完整、有序，不为内存优化改变数据契约。
- DOM 优化只能发生在渲染层。
- history 分页保持显式、只读，不参与当前聊天状态或 generation。
- API 错误直接传播，不做 silent fallback。
- 不新增公开 alias，不把大扩展状态塞进消息体。

## 8. 相关文档

- API 参考：`docs/API/Chat.md`
- 适配指南：`docs/API/Migration.md`
- Chat payload：`docs/CurrentState/ChatPayload.md`
