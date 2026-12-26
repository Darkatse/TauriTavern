# Vector 兼容层当前契约

本文记录 TauriTavern 对 SillyTavern Vector 扩展的原生兼容边界。

## 1. 可观察契约

同源兼容层实现以下 `POST` 路由：

- `/api/vector/list`
- `/api/vector/insert`
- `/api/vector/delete`
- `/api/vector/query`
- `/api/vector/query-multi`
- `/api/vector/purge`
- `/api/vector/purge-all`
- 嵌入模型列表：`/api/openrouter/models/embedding` 与 `/api/openai/{chutes,nanogpt,siliconflow,workers-ai}/models/embedding`，返回形状与上游相同

前端请求经 `src/tauri/main/routes/vector-routes.js` 汇入一个 typed Tauri command，presentation 只转交 DTO，输入校验、provider 选择、secret 与 iOS policy 均由 `VectorService` 编排。

## 2. 边界与存储

```text
same-origin route
  -> vector_handle
  -> VectorService
     -> VectorRepository             -> tt-adapter-vector / redb
     -> LocalEmbeddingRepository     -> tt-adapter-vector / Candle
     -> RemoteEmbeddingRepository    -> tt-adapter-provider-http
```

索引位于 `default-user/vectors/tauritavern-v1.redb`。模型缓存位于 `_cache/embedding-models/`，只保留正在使用的本地模型；purge 只删除索引记录，不重复下载模型。数据库与模型均懒加载；初始化失败只令当前 Vector 请求失败，下一次请求重新初始化，不影响应用启动。

每个 scope 由 collection、source、model 与自建服务的 endpoint 共同确定；托管服务商的站点、区域与账号不改变 embedding 空间，不进入 scope。插入先完成整个 batch 的 embedding、数量/维度/有限值/非零校验与 L2 归一化，再以单个 redb write transaction 提交 metadata 和 `f32` bytes。相同 hash/index/text 的重试是幂等 upsert；delete 仍按上游 hash 语义删除所有分块。

文件索引以整份文件作为一个 `/insert` 工作单元；`VectorService` 可在内部对 provider 分批请求，但只有全部 embedding 成功后才提交索引，避免可恢复的中途失败留下“已有 hash、实际不完整”的状态。

## 3. 检索基线

当前使用归一化向量的精确 cosine scan，并按分数降序返回。`query-multi` 只计算一次 query embedding，再跨 collection 做全局 threshold 与 top-K。`hashes` 和 `metadata` 始终来自同一组 threshold 后的结果，避免上游实现的数组错位。

聊天生成拦截器在 dense 查询之外并行调用 `window.__TAURITAVERN__.api.chat` 的现有文本检索。两路各取最多 `insert * 4` 个候选（受后端 1000 条上限约束），lexical 路径最多扫描最近 1000 条消息；按 hash 去重后使用 Reciprocal Rank Fusion 合并排名，再截取 `insert` 条。重复 message chunks 不会重复增加同一路排名权重；同时命中 dense 与 lexical 的消息会自然前移。文本检索失败只令本轮退回 dense 结果并留下 console warning，不中止生成。

最终消息按原聊天顺序格式化和注入，而不是按相似度重排叙事顺序；lexical 查询用绝对 `endIndex` 排除 `protect` 范围，最终映射再对 dense 与 lexical 结果共同排除一次。该混合路径只作用于聊天，Data Bank、文件与 World Info 继续使用现有 dense 查询。

这是有意选择的 60/95 基线：聊天与文件集合通常远小于需要 ANN 生命周期的规模。只有真实 profile 显示 collection scan 延迟不可接受时，才在 `VectorRepository` 后替换为 ANN；GraphRAG、知识图谱抽取、reranker 和后台索引任务不属于 SillyTavern Vector 兼容层。

## 4. Embedding source

- `transformers`：本地模型由 `LocalEmbeddingModel` 列出，Vector 设置按质量优先、均衡、极速三档提供，未携带 `model` 时使用默认的 `Qwen/Qwen3-Embedding-0.6B`。模型首次使用时从 Hugging Face 与 ModelScope 按固定 commit 与 SHA-256 下载，下载期间 repository 经 `LocalModelDownloadEventPublisher` 发布进度，Vector 扩展以提示框显示；query 前缀与池化方式遵循各自的模型卡，document 保持原文。
- `webllm`：沿用前端预计算映射。
- `koboldcpp`：兼容 `/api/backends/kobold/embed`，并把服务端报告的实际 embedding model 带入 Vector scope，避免同一 endpoint 换模型后混合向量空间。
- OpenAI-compatible、Cohere、Nomic、Google AI Studio、Vertex AI、Extras、Ollama、llama.cpp、vLLM：由 provider HTTP adapter 按各自协议发送。

远端 source 在调用前读取 active secret，并遵守 iOS source allowlist 与 endpoint override policy。SiliconFlow 站点、Workers AI 账号与 Vertex AI 认证方式、区域、project 沿用上游请求体的字段名，由 `tt-domain` 中与聊天补全共用的类型解析。未知 source、缺失凭据、非法 URL、provider 数量或维度不一致都会显式失败，不创建或部分写入索引。

与上游一致，Vector 兼容层不区分交互式与批量请求，也不额外施加生成期或 embedding 专属超时；调用会等待本地推理或远端请求完成并正常传播错误。

本地模型 id、计算精度/runtime 版本、最大 token 长度和 prompt 版本共同组成 Vector profile。repository 同一时间只加载一个本地模型，换用其它模型时先释放当前模型；每段文本单独推理、不做填充，向量与同一请求中的其它文本无关。

## 5. 本地推理与内存回收

iOS 对同一个本地仓储一次只放行一个推理任务，避免并行分配多份中间张量。其它请求等待当前推理结束，繁忙时等待时间会变长。取消调用方也不会提前放行仍在执行的阻塞任务。远端请求和其它平台沿用各自的并发策略。

进入后台或收到内存警告后，宿主记下当前加载代次，异步排队获取仓储写锁。推理结束后，只有加载代次未变才卸载模型，避免延迟通知清掉后续请求刚加载的模型。加载权重和卸载模型的阻塞任务在完成前一直持有写锁，即使调用方取消也不会同时加载两套权重。此操作保留磁盘权重和向量索引。下次使用需重新加载模型，可能出现首次查询延迟。

每段输入从位置 0 开始。Qwen3 向量推理一次读入完整序列，每层结束注意力计算后即可释放本层的键和值，无需为后续解码保留跨层 KV 缓存。旋转位置表只预计算到模型配置与现有 8192 token 截断上限中较小的一项。分词仅取词元 ID，创建输入张量后即释放分词结果及溢出片段。输入长度上限、模型精度、池化、向量维度与索引标识均不变。
