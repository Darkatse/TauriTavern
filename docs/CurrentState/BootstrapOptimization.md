# Bootstrap Optimization（现状）

本文记录 **已经落地** 的 bootstrap / 启动阶段优化中，与“冷启动内存基线”强相关的部分实现快照。

> 完整的分阶段启动（Shell/Core/Full/APP_READY）链路请看：`docs/CurrentState/StartupOptimization.md`。

## TokenCache（Chat Completions）按聊天分桶

### 解决的问题

计数缓存省掉重新计数：长聊天打开时重新计数要数秒，载入一个桶只要几毫秒。缓存不能整库常驻内存，也不能随聊天历史无限增长。

### 当前实现（契约）

- **按聊天分桶**：每个聊天一个桶 `tokenCache:${版本}:${chatId}`（localforage 实例 `SillyTavern_ChatCompletions`）。键的计法改变时升版本，启动后空闲时删除其他版本的桶。
- **只常驻正在使用的桶**：`CHAT_CHANGED` 换到新聊天的桶，第一次计数前载入。
- **桶只写本次用到的计数**：自载入以来读到或算出的计数。只属于旧消息、旧滑动、旧模型的计数在下一次写入时离开桶，桶的大小以一段会话用到的计数为界。
- **有新计数时写入**：离开聊天、保存聊天、应用转入后台或退出（生命周期 flush `token-cache`）。
- **桶的载入、写入与删除按发出的顺序进行**，桶是最后一次操作留下的样子。
- **随聊天删除**：`CHAT_DELETED` / `GROUP_CHAT_DELETED` 删除聊天的桶；`CHAT_RENAMED` 删除旧名字的桶，聊天在新名字下重新计数。
- iOS 异步计算 Chat Completions 消息的 token 数时，缓存未命中的记录按 JSON 文本长度顺序分批，每批最多 131072 个 UTF-16 码元。单条超过此限时整条单独发送。计算缓存键时生成的 JSON 同时用于请求快照，已提交批次不再保留逐条文本。仅拆分计数请求，宏展开顺序、上下文预算及最终模型请求不变。各批分别判断回退，结果按消息原位置写回。
- iOS 上界面预估和实际发送可能同时统计相互重叠的历史区间。每个聊天按模型和消息键登记正在计数的批次。只有存在重叠时才等待对应批次，发送前重查缓存，只重试未得到有效计数的消息。没有重叠的请求仍可并行，登记在批次结束时清除。
- iOS 世界书前缀计数请求失败时，分段构造累计前缀并使用普通消息计数。每批按实际 JSON 请求长度计量，包括换行等字符转义后的长度。每批结束时按原生 `stop_at` 规则检查预算，达到预算后剩余条目重复首次达到预算的数值，不再发送后续批次。
- 异步分词时，用同一批次的文本快照做失败估算。即使插件在等待期间修改正文或多模态消息中的文本片段，估算仍使用发送时的内容。原生分词器返回的有效回退计数直接使用，估算和回退计数均不写入缓存。
- 需要估算 token 数时，同步计数器首次使用时分配一块 32 KiB 缓冲区。短文本直接编码到这块缓冲区，长文本分段计算 UTF-8 字节数，沿用原有的计数比例和取整规则。这块内存不与异步传输中的聊天帧共用。
- **键由实际分词器与内容组成**：best match 与“当前 API”在查缓存之前解析，缓存与计数用同一个分词器；文本补全服务器的分词器另加它所服务的模型。
- **只缓存分词器自己的计数**：计数响应写明 `fallback`，缓存只收下 `fallback: false` 的计数；分词器失败后改用的估算或其他分词器也不缓存。

### 兼容性边界

- 缓存只影响性能，任何桶都不会给出错误的计数。
- 上游导出的 `saveTokenCache()` 写入正在使用的桶。

### 关键代码位置

- `src/scripts/tokenizers.js`：`resolveTokenizer` 与 `getTextTokenCacheKey`、`TokenCacheState`、`readCachedCount` / `rememberCount`、`writeTokenCache`、`removeTokenCache`、`initTokenizers()` 的事件与生命周期挂载
- 回退标记：`tt-ports` 的 `Estimated`，`tt-adapter-tokenization` 的 `estimate_with`

---

## iOS 原生分词器驻留上限

iOS 宿主在组装仓储时设置上限，保留最近使用的两个模型分词器。其他平台沿用原策略。这个上限只约束跨请求保留的分词器，不影响插件运行、模型列表或聊天上下文。

- 每次请求在异步准备完成后持有自己的分词器。切换模型不会使排队中的计数、编码、解码或偏置计算失效。并发使用多种模型时，存活数量可以暂时超过两个。同一模型仍在使用时，下一次请求可以复用它。
- 已经释放的模型再次使用时从磁盘加载，首次精确编码或解码还要重建精确引擎。频繁轮换三个及以上模型会增加延迟和 CPU 开销。每个分词器的片段缓存仍为 8 MiB。
- 下载失败后的重试间隔仍为十分钟。估算可以返回带有回退标记的结果，精确方法仍然报告原模型不可用。缓存淘汰不会删除磁盘文件或清除下载失败记录。

宿主只在 UIKit 通知应用已进入后台或收到内存警告时安排原生回收。打开控制中心等短暂失焦不会触发后台回收。通知回调将清理移交给阻塞线程，系统若立即挂起或终止应用，清理可能来不及完成。

- 进入后台时最多保留最近使用的一个分词器，收到内存警告时清空驻留列表。清理前已排队、正在冷加载或使用中的计数仍可完成。已被清理的引擎不会因为这些请求完成而重新驻留。后续新请求按前台上限正常缓存。
- 角色列表的浅索引在读取期间用 `Arc` 共享同一份快照。回收时尝试释放仓储持有的引用，不等待正在访问缓存的任务。磁盘索引、角色卡和聊天文件保持不变。完整角色卡沿用按需读取。
- 同一通知还会请求释放本地向量模型，具体行为见 [Vector 兼容层](VectorApi.md)。

相关实现见 `tt-adapter-tokenization` 的 `MiktikTokenizerRepository` 和 `tt-ports` 的 `PreparedTokenizer`。

---

## ItemizedPrompts（Prompt Inspector）避免 chat-open whole-load

### 解决的问题

历史实现会在打开聊天时执行 `loadItemizedPrompts(getCurrentChatId())`，并从 IndexedDB 一次性加载 `chatId -> itemizedPrompts[]` 整包数组。

该数组的单条 record 内含大量长字符串（`rawPrompt/finalPrompt/worldInfo/...`），体积通常远大于聊天正文，导致移动端 WebView renderer 常驻集显著膨胀。

### 当前实现（契约）

- **存储形态（Index + Record）**：
  - Index：`tt_prompts_index:${chatId}` → `Array<{ mesId, recordId }>`
  - Record：`tt_prompts_record:${chatId}:${recordId}` → 单条 prompt artifacts（原 record 全量）
- **打开聊天只加载 Index**：`loadItemizedPrompts(chatId)` 仅恢复 `mesId -> recordId` 映射，不加载任何 record。
- **点击才加载 Record**：`.mes_prompt` 点击后，`promptItemize()` 按 `mesId` 懒加载对应 record（以及可选的上一条 record 用于 diff）并渲染 Inspector。
- **生成后写入明细**。同一时间只有一个写入任务，先写 record 再更新 index。空闲写入期间到达的新记录在本轮或下一个空闲时段写入，显式保存会等待当前任务并排空队列。查看明细时不会向控制台输出整个记录。
- **写入失败**。仍有效的写入最多重试一次。重试也失败时记录告警，取消该聊天的待写明细并释放内存，不发布失效索引，也不发送该次保存成功事件。重新打开聊天会从磁盘读取已有索引。聊天正文保存独立进行。
- **消息编辑语义保持**：
  - `swapItemizedPrompts()`：仅交换 index 的 `mesId` 映射
  - `deleteItemizedPromptForMessage()`：按上游语义 shift 后续 `mesId`，并删除被删除消息的 record
  - 从某一楼层删除到末尾时一次截断索引，保存后分批清理对应记录。查看详情时按当前索引确定楼层号，等待磁盘读取时若已切换聊天就取消此次展示。
- **删除/清理覆盖完整**：
  - chat 删除会清理 Index + Records（不留磁盘残留）
  - `clearPrompts` 会清空整个实例

### 兼容性边界

- 仍复用 `localforage` 实例名 `SillyTavern_Prompts`，保证与上游/生态对存储实例名的假设一致。
- legacy 格式（`chatId -> array`）在首次进入该 chat 且 index 不存在时，会被迁移为 Index + Records 并删除旧 key（一次性成本，后续打开聊天不再 whole-load）。

### 关键代码位置

- `src/scripts/itemized-prompts.js`：Index/Record keys、加载/迁移、Inspector 懒加载、swap/delete 语义
- `src/script.js`：生成写入、按钮显示（index presence）
