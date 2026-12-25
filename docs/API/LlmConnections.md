# LLM Connection API

`api.llmConnections` 管理 Agent 可以引用的模型连接。连接保存 provider、端点、凭据引用和路由，Profile 另外选择模型 ID。

## 入口与方法

```js
await (window.__TAURITAVERN__?.ready ?? window.__TAURITAVERN_MAIN_READY__);
const connections = window.__TAURITAVERN__.api.llmConnections;
```

| 方法 | 返回值 |
| --- | --- |
| `list()` | `{ connections }`，连接摘要列表 |
| `load(connectionId)` | `{ connection }`，不存在时为 `null` |
| `save(connection)` | 保存完成后返回 |
| `delete(connectionId)` | 删除完成后返回 |

`load`、`delete` 也接受 `{ connectionId }`，`save` 也接受 `{ connection }`。

## 连接内容

```ts
type LlmConnectionDefinition = {
  schemaVersion: 1;
  kind: 'tauritavern.llmConnection';
  id: string;
  displayName: string;
  description?: string;
  provider: {
    chatCompletionSource: string;
    customApiFormat?: string;
  };
  endpoint?: {
    baseUrl?: string;
    sourceSpecific?: Record<string, unknown>;
  };
  auth: {
    secretRef?: { key: string; id: string; labelSnapshot?: string };
  };
  routing?: {
    reverseProxy?: { url: string } | { preset: string };
  };
  adapterHints?: Record<string, string>;
  capabilities?: Record<string, string>;
};
```

`id` 使用小写字母、数字、`-` 或 `_`，最长 128 字符。`auth.secretRef` 固定直连时使用的密钥，省略时使用该来源当前选中的密钥；经反代的请求使用反代密码。

`routing.reverseProxy` 仅用于支持反代的来源。`preset` 引用用户保存的反代预设，解析连接时读取预设的 URL 与密码，预设更新作用于后续解析；预设不存在时报错，URL 为空时直接连接。模型名按 Profile 指定的值传递。

## Profile 与 Model Target

Profile 使用 `model.mode = "connectionRef"`，保存 `connectionRef` 和 `modelId`。具体配置见 [Profile 与预设](../Agent/ProfilesAndPreset.md)。

Connection Manager 的 Model Target（渠道）以 `model-target-<target.id>` 作为连接 ID。它没有单独的副本：后端每次解析时读取用户设置中的 `extension_settings.connectionManager.modelTargets`，聊天与 Agent 因此始终使用相同的地址、密钥与参数。含多个模型的渠道只有一个连接 ID，Profile 用 `modelId` 指定其中的模型。

- `load` 返回渠道当前的连接，`list` 不包含渠道（渠道清单见 [Models API](Models.md)），`save` 与 `delete` 拒绝这类 ID。
- 渠道不是 Chat Completion 或配置无效时报告错误。渠道删除后，引用它的 Profile 报告连接不存在，需要重新选择模型。旧版本留下的副本文件不再读取。
- `adapterHints` 包含保存渠道时的提示词后处理，以及 Custom 端点的附加参数（`customIncludeHeaders`、`customIncludeBody`、`customExcludeBody`）。
- `modelId` 属于 Profile，修改渠道的模型名后，需要在 Profile 中重新选择才会采用新值。
- Run 启动、续跑与 Session 发送之前，前端先写完等待保存的设置（`flushSettings()`），因此总能读到刚刚的修改；写入失败时不启动。

已经准备好的 Invocation 继续使用其模型请求，连接更新供后续解析使用。独立模型绑定导出时会移除本机引用，导入后重新配置。

## 实现

- [llm_connection.rs](../../src-tauri/crates/tt-domain/src/models/llm_connection.rs)：连接结构。
- [llm_connection_service.rs](../../src-tauri/crates/tt-application/src/services/llm_connection_service.rs)：解析与请求字段应用。
- [channel.rs](../../src-tauri/crates/tt-application/src/services/llm_connection_service/channel.rs)：从渠道得到连接。
- [model-target-llm-connection.js](../../src/scripts/tauritavern/agent/model-target-llm-connection.js)：前端的渠道清单与 Profile 绑定。
