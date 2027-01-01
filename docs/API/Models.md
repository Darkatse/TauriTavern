# Models API

`api.models` 是用户保存的模型清单。AI 响应配置面板的「模型」行、API 面板的渠道选择器与第三方扩展都读取它，也都通过它切换模型。

```js
await (window.__TAURITAVERN__?.ready ?? window.__TAURITAVERN_MAIN_READY__);
const { eventSource, event_types } = SillyTavern.getContext();

eventSource.on(event_types.APP_READY, () => {
    const models = window.__TAURITAVERN__.api.models;
    const refresh = () => render(models.list().filter(model => model.type === 'chat'), saved.id);
    models.subscribe(refresh);
    refresh();
});
```

| 方法 | 返回值 |
| --- | --- |
| `list()` | 全部条目：先是各渠道的模型，后是连接配置（Connection Profile） |
| `current()` | 当前选中的条目，没有时为 `null` |
| `select(id)` | 切换整个应用使用的模型，应用完成后返回；`null` 取消选择 |
| `subscribe(listener)` | 清单或选中项变化后调用 `listener()`，返回取消订阅函数 |

`ready` 只保证接口存在；清单由 Connection Manager 提供，在 `APP_READY` 之后读取（该事件过后再注册也会收到）。Connection Manager 停用时，`list`、`current` 与 `select` 抛出错误，不要当作清单为空。

`listener` 可能在没有变化时调用，也可能在切换完成之前调用，因此每次重新读取。`select` 未能完整应用时 reject，此时选中项可能已经改变，用 `current()` 确认。

需要区分的错误以固定的代码开头：

| `error.message` 开头 | 含义 |
| --- | --- |
| `models.unavailable:` | Connection Manager 停用 |
| `models.not_found:` | ID 不存在，选中项不变 |
| `models.superseded:` | 更晚的选择取代了这一次，无需提示用户 |

## 条目

```ts
type TauriTavernModel = {
  id: string;
  name: string;            // 仅供显示，格式会变
  type: 'chat' | 'text';   // Chat Completion，或其他文本生成 API
  api: string;             // Connection Manager 记录的 API，如 custom、koboldcpp；连接配置可能为空
  model: string;           // 可能为空
  channel: { id: string; name: string } | null; // 连接配置为 null
};
```

- 扩展保存 `id`，不要解析它。渠道模型的 ID 始终指同一渠道中的同一个模型：渠道改名、更换地址或密钥、增删其他模型都不影响它；该模型被移除或改名后 ID 失效，不会指向别的模型。需要在失效后帮用户重选时，同时保存 `channel.id` 与 `model`。连接配置的 ID 指该配置本身，其中的模型可能被用户更新。
- `type` 以后可能增加其他值。只使用认识的类型，忽略其余条目。
- 顺序仅供显示。条目不含地址、密钥与附加参数。

## 用某个模型发送请求

不切换当前模型、只用某个条目发送请求时，把 `id` 当作 profile ID 交给 SillyTavern 的 `ConnectionManagerRequestService`。同一段代码在 SillyTavern 中使用连接配置运行：

```js
const { ConnectionManagerRequestService: service } = SillyTavern.getContext();

service.handleDropdown('#my_model', saved.id, profile => { saved.id = profile?.id ?? ''; });

const { content } = await service.sendRequest(saved.id, [{ role: 'user', content: 'Hi' }], 512);

const start = await service.sendRequest(saved.id, messages, 512, { stream: true, signal });
for await (const { text } of start()) show(text); // text 是到目前为止的全文
```

- 请求使用条目自己的地址、密钥、反代、提示词后处理与附加参数（请求头、附加与排除 body）。旧条目没有记录附加参数时，请求里不带。渠道不带预设，采样参数由第五个参数 `overridePayload` 传入。
- 可以发送请求的条目以 `getSupportedProfiles()` 为准：`list()` 还包含 KoboldAI Classic、NovelAI 等该服务不支持的条目。`handleDropdown()` 只列出支持的条目，并随清单更新。
- Azure OpenAI、Workers AI、AWS Bedrock 等来源的部分必填项（如地址、账户 ID、区域）不属于条目，保存在预设里。用这些来源时，在 `overridePayload` 中自行提供。
- 已经使用这个服务的扩展无需修改。直接读取 `extensionSettings.connectionManager` 的 `profiles` 或 `selectedProfile` 的扩展只能看到连接配置；选中渠道模型时 `selectedProfile` 为 `null`。改用 `list()` 与 `current()`。
- 斜杠命令 `/profile`、`/profile-get` 与 `/profile-genstream` 也接受渠道模型的 ID 与名称；选中渠道模型时，`/profile` 返回它的 ID。

## 读取模型的配置

`service.getProfile(id)` 返回条目的连接配置，只读：`api`、`model`、`api-url`、`custom-api-format`、`proxy`（反代预设名）与 `secret-id`（没有时使用该来源当前选中的密钥）。`SillyTavern.getContext().CONNECT_API_MAP[api]` 给出对应的来源。密钥只留在后端，任何接口都不返回；`adapterHints` 里的自定义请求头可能含用户手写的凭据，不要显示或上传。

Agent Profile 用渠道 ID 与模型名引用同一个模型（仅 `type` 为 `chat` 的渠道模型）：

```js
profile.model = { mode: 'connectionRef', connectionRef: `model-target-${entry.channel.id}`, modelId: entry.model };
```

连接的完整结构见 [LLM Connection API](LlmConnections.md)。

## 实现

- [model-list.js](../../src/scripts/tauritavern/model-list.js)：清单、ID 与订阅。
- [connection-manager](../../src/scripts/extensions/connection-manager/index.js)：数据的所有者，负责应用选择。
