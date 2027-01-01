# TauriTavern 前端指南

本文档描述 TauriTavern 当前前端（基于 SillyTavern 1.19.1）在 Tauri 环境下的集成架构与开发方式。

宿主层对外契约清单见：`docs/FrontendHostContract.md`（重构时优先保障其不回归）。

共同控件与无障碍约定见 [FrontendAccessibility](FrontendAccessibility.md)。

## 1. 目标与原则

- **最小侵入**：尽量保持上游 SillyTavern 前端行为不变。
- **模块化**：将 Tauri 注入逻辑拆分为独立模块，避免单文件膨胀。
- **低耦合**：路由注册、请求拦截、业务上下文分离。
- **入口收敛**：统一走 `init.js -> tauri-main.js -> tauri/main/*`，减少重复入口。

## 2. 启动链路

当前前端启动顺序如下（宿主身份在页面脚本运行前已写入，见 2.1）：

1. `src/init.js` 等待[可选的开发资源桥就绪信号](FrontendHostContract.md#22-就绪信号publicproject)，随后动态导入：`lib.js` -> `tauri-main.js` -> `script.js`
2. `src/lib.js` 静态导入 `src/dist/lib.core.bundle.js`，统一提供 ESM 导出；`highlight.js` 通过 `getHljs()` 按需加载
3. `src/tauri-main.js` 仅调用 `bootstrapTauriMain()`（薄入口）
4. `src/tauri/main/bootstrap.js` 负责：
   - 创建运行上下文（`context`）
   - 注册前端路由（`router + routes/*`）
   - 安装请求拦截器（`fetch` 与 `jQuery.ajax`）
   - 安装平台 ABI：`window.__TAURITAVERN__`（小而稳定的宿主对外接口）
   - 安装同源窗口下载桥（所有宿主的浏览器式导出 → 原生交付）
   - 安装 Tauri mobile 兼容层（runtime polyfills，仅移动端）
   - 为宿主接管的路由响应注入追踪 header：`x-tauritavern-trace-id`
   - 安装后端错误桥并等待 `BackendReadiness`
   - Tauri 就绪后安装窗口快照、窗口背景发布与抽屉栏发布（仅移动端）

### 2.1 宿主身份

宿主身份 `{ platform, kind }` 由 Rust 按编译目标生成（契约见 `docs/FrontendHostContract.md` §2.2）。前端只通过 `src/scripts/util/host-identity.js` 读取：`hostPlatform()` 返回平台，`isMobileHost()` / `isDesktopHost()` 返回宿主类别。测试由 harness 安装身份。

与平台有关的判断，先分清在问什么：

| 问题 | 依据 | 例子 |
| --- | --- | --- |
| 宿主属于哪一类外壳 | `isMobileHost()` / `isDesktopHost()` | 移动端兼容层、F11 全屏、数据目录选择、软键盘相关的自动聚焦 |
| 选用哪个平台的实现，或某个平台独有的问题 | `hostPlatform()` | Windows 托盘、Android WebView 的剪贴板与 IME |
| 可选能力是否存在 | 插件、原生桥或 DOM API 本身 | 扫码插件、Android 原生桥 |
| 屏幕与交互形态 | 上游 Bowser `isMobile()`、CSS 媒体查询 | select2、MovingUI、`{{isMobile}}` |

约束：

- 不用 UA、`navigator.platform` 或 `maxTouchPoints` 推断宿主：iPadOS 报告为 Macintosh，OpenHarmony 的 UA 不含 Android。
- 用正向条件表达类别，不用 `!android && !ios` 代表桌面。为每个平台选择实现时，`switch` 列出全部平台，`default` 抛错；某个平台独有的处理用正向判断即可。
- 上游 Bowser `isMobile()` 与 CSS 媒体查询属于上游布局语义，保持不变。规则同时取决于宿主类别与窗口方向时（如聊天宽度），组合 `isMobileHost()` 与 `util/window-layout.js` 的 `isWindowPortrait()`。

`pnpm run check:platform`（已接入 `pnpm run check`）检查以上约束，报错指向本节。

### 2.2 原生能力

TT 前端总是运行在宿主之上，代码中不判断“是否在 Tauri 中”。应用模块只通过 `tauri-bridge.js` 使用原生能力，能力缺失时由 bridge 在调用处报错。可选插件由对应 service 判断是否可用，例如扫码的 `canScanQrCode()`。唯一例外是 Rust 在 document-start 注入的 Android 语音脚本，见[系统 TTS](CurrentState/TTS.md#接入位置)。`__TAURI_RUNNING__` 只是对外标记，内部不读取。`check:frontend` 检查这条边界。

页面里的代码，包括第三方扩展和同源 iframe 中的卡片脚本，共用同一组原生能力，宿主不区分调用者。因此页面不持有文件系统能力：capability 不授予 `fs:*` 与 `dialog:*`，也不启用 asset 协议。宿主文件只以命令交出的字节资源到达页面，交出什么由命令决定，页面经 `read_bytes` 读取（`services/files/byte-stream-service.js`）。页面交给宿主的文件路径只能是暂存路径，选取面板由宿主打开，见[文件传输](CurrentState/FileTransfer.md#3-暂存)。

页面也不能替用户确认。让宿主数据或密钥离开本机或交给页面的信任决定，例如[用户端点与导入来源](CurrentState/UserEndpointAccess.md)的授权、[同步配对](CurrentState/Sync.md#lan-发现与信任)、开启密钥显示（`set_keys_exposure`）和启用 Request Proxy（`set_request_proxy`），只由 Rust 原生对话框作出。对话框的文案与对象由宿主组装，页面只提供 locale。用户取消时命令返回 `Cancelled`，这是正常结果，不按错误显示。

宿主错误写成 `<种类>: <消息>`，例如 `Not found: …`，种类决定路由的 HTTP 状态；`Cancelled` 不写进文本。原始拒绝值与 `safeInvoke` 交出的 `Error`，都经 `scripts/util/command-error-utils.js` 读成同一段文本与状态，也由它判断取消；其他代码不自行拼接或解析这些文本。

## 3. 目录结构（前端集成相关）

```text
src/
├── tauri-bridge.js            # 低层 bridge：invoke/listen/convertFileSrc
├── tauri-main.js              # 新入口：只做 bootstrap
├── tauri/
│   └── main/
│       ├── bootstrap.js       # 组合根（composition root）
│       ├── context.js         # 兼容 shim（re-export `context/index`）
│       ├── context/           # Host Kernel facade + types（对外契约保持稳定）
│       ├── kernel/            # 纯逻辑（策略/计算/键生成/追踪等）
│       ├── services/          # 有状态能力（assets/thumbnails/characters/android…）
│       ├── adapters/          # 触碰 window/DOM/上游 ST 的适配层
│       ├── download-bridge.js # 同源窗口下载桥接
│       ├── http-utils.js      # URL/Body/Response 工具
│       ├── interceptors.js    # fetch/jQuery 注入
│       ├── router.js          # 轻量路由注册与分发
│       └── routes/
│           ├── system-routes.js
│           ├── settings-routes.js
│           ├── extensions-routes.js
│           ├── resource-routes.js
│           ├── character-routes.js
│           ├── chat-routes.js
│           ├── ai-routes.js
│           ├── text-completion-routes.js
│           └── horde-routes.js
└── scripts/
    ├── extensions/runtime/      # 第三方插件运行时（资源解析/模块重写/加载器）
    └── ...                    # 上游 SillyTavern 功能模块
```

## 4. 核心模块职责

### 4.1 `bootstrap.js`

- 组装模块依赖并执行初始化。
- 确保只 bootstrap 一次。
- 在后端就绪后再次尝试 patch 运行时补丁（处理加载时序问题）。
- 统一发现页面中的 iframe。需要装进每个同源 iframe 的能力（请求拦截、下载、日志捕获、运行时兼容）都在这里接入，并在 iframe 每次加载后重新安装。
- 维护对第三方可见的宿主 ABI（`window.__TAURITAVERN__`）与请求追踪 header。

### 4.2 `context.js`

- `context.js` 仅作为兼容入口（避免外部 import 路径变化）。
- 真实实现位于 `src/tauri/main/context/index.js`：作为 Host Kernel facade 组装 `kernel + services + adapters`。
- `safeInvoke` 具备可配置的 invoke 策略（dedupe / write-behind / TTL cache），集中在 `src/tauri/main/kernel/invokes/invoke-policies.js`。
- Host 侧已知的 Rust 命令名收敛为类型：`src/tauri/main/kernel/invokes/tauri-commands.js`（`TauriInvokeCommand`）。
- 与第三方直接交互的全局符号（如缩略图 helpers）属于 Public Contract（见 `docs/FrontendHostContract.md`）。

#### 4.2.1 `window.__TAURITAVERN__.api.chat`（扩展/记忆类插件 API）

> 这是 TauriTavern 独有 API 的**唯一入口**（刻意不做 alias），为扩展提供有界历史读取、后端定位、检索与持久化能力；它增强上游完整 `chat[]` 契约，不替代该契约。

- 安装位置：`src/tauri/main/api/chat.js`（在 `src/tauri/main/bootstrap.js` 中安装到 `window.__TAURITAVERN__.api.chat`）。
- 类型声明：`src/types.d.ts`（便于扩展作者用 TS/JSDoc 一键上手）。
- 详细 API 文档与适配指南：`docs/API/`。

### 4.3 `interceptors.js`

- 代理 `window.fetch`。
- 代理 `$.ajax` 并保持 Deferred/jqXHR 行为兼容。
- 接管整个 `/api/*` 命名空间与其他已注册路由，其余请求透传原生实现（见 `FrontendHostContract.md` §4.2）。

### 4.4 `download-bridge.js`

- 处理所有宿主同源窗口中的浏览器式下载（如 `blob:` / `data:` / 同源 URL + `a[download]`）。
- Android 上为同源窗口中的 `<img>` 补上 `contextmenu` 默认行为（保存图片）：用户确认后，图片进入同一条导出链路。
- 页面可读的内容交给 `deliverBlob()`，先暂存再交付；远程图片交给 `deliverRemoteFile()`，由宿主下载并保管，页面只为它命名。见[文件传输](CurrentState/FileTransfer.md)。
- 不参与 API 路由判断，避免与请求拦截职责混合。

### 4.5 `router.js` + `routes/*`

- `router.js` 提供简洁注册接口：`get/post/all`。
- `routes/*` 按业务域组织，降低文件复杂度与改动冲突。

## 5. 请求注入流程

1. 前端发起 `fetch('/api/...')` 或 `$.ajax('/api/...')`
2. 拦截器通过 `router.canHandle(method, path)` 判断是否由本地路由接管
3. 命中后交给路由分发到 `routes/*`
4. 路由通过 `context.safeInvoke(...)` 调用 Rust 命令
5. 返回标准 `Response` 给前端调用方

补充：

- `/csrf-token` 在 `system-routes.js` 中返回固定 token，用于通过前端初始化流程中的 CSRF 依赖检查。
- 所有宿主接管的路由响应都会附带 `x-tauritavern-trace-id`，用于将 DevTools Network 与 console/perf-hud 关联定位问题（header 名也可从 `window.__TAURITAVERN__?.traceHeader` 获取）。

## 6. 路由分域说明

| 文件 | 负责范围 |
|------|----------|
| `system-routes.js` | ping/version/csrf 等系统基础接口 |
| `settings-routes.js` | 设置、快照、密钥、预设 |
| `extensions-routes.js` | 扩展发现、安装、更新、删除等 |
| `resource-routes.js` | 头像、背景、主题、群组等资源接口 |
| `character-routes.js` | 角色列表、创建、编辑、导入导出、重命名 |
| `chat-routes.js` | 聊天读写、搜索、最近记录、导出 |
| `ai-routes.js` | Chat Completion（OpenAI / Claude / Gemini / OpenCode） |
| `text-completion-routes.js` | Text Completion（自建服务器与云服务） |
| `horde-routes.js` | AI Horde（状态、worker 与文本模型列表、用户信息与文本生成流） |
| `tokenizer-routes.js` | tokenizer count/encode/decode/bias 与上游本地 tokenizer 兼容路由；本地 tokenizer 的文本计数走 `count-text`，不经 `encode`；文本补全的远程分词 |

## 6.1 聊天 payload 与 DOM 边界

- 上游接管点：`src/script.js`（character chat）与 `src/scripts/group-chats.js`（group chat）。
- 统一入口：上游只 import `src/scripts/chat-payload-transport.js`，不要直接依赖 `src/scripts/tauri/chat/*`。
- 第一方加载全部楼层，可选[历史滑动按需加载](CurrentState/ChatPayload.md#21-历史滑动按需加载)。header 与消息数组分离，generation、扩展和保存共享完整、有序的 canonical `chat[]`。
- `chat_truncation` 只限制初始 DOM。Show More 从完整 `chat[]` 补挂楼层，不发起分页 I/O，不改变消息绝对索引。
- 当前聊天完整保存与 metadata 保存共用 `enqueueChatSave()` 和 transport 提交会话；transport 自身不重复入队。提交捕获独立快照并原子发布，保存期间的修改不混入本次提交。
- `saveMetadata()` 只保存 header 的 `chat_metadata`，不保存消息，也不取消待执行的完整保存。修改消息的扩展必须显式调用完整保存。
- tail/before/beforePages 只属于 `api.chat.history` 与 Agent 的显式只读查询，不参与前端当前聊天状态。
- 聊天格式遵循 [ChatPayload §1.1](CurrentState/ChatPayload.md#11-统一格式底线)；解析失败必须传播，不能提交部分历史。

保存规则与职责见 [ChatPayload](CurrentState/ChatPayload.md)；兼容 get/save 路由及事件契约见 [FrontendHostContract §4.3](FrontendHostContract.md#43-路由表public)。

## 6.2 ChatSurface 所有权与 participant

- `chat[]` 仍是完整、唯一的数据事实源；ChatSurface 只拥有 `#chat > .mes` 的当前视图投影。
- `installChatSurfaceRuntime()` 是 `script.js` 唯一的 concrete composition seam；结构/投影位于 kernel，生命周期协调位于 services，真实 DOM/scroll 写入位于 adapters。
- 外部 renderer 通过 `window.__TAURITAVERN__.api.chatSurface.registerParticipant()` 接入，不直接控制投影，也不依赖伪造消息事件。
- 异步模板通过独立的 `registerContentProcessor()` 准备显示 HTML；`content-preparation.js` 保存消息内容结果，滚动重挂载不重复求值。manifest `hooks.chatSurface` 在首次投影前完成注册，内容结果通过既有同步事务交给 participant。
- 同步与批量格式化共用一条链路，对外只交付最终 HTML；正文与 reasoning 共用 ChatSurface 内容刷新。核心通过 `finalizeMessageContent()` 等待内容提交后发送消息事件，`commitContent()` 只提交已准备内容。
- renderer 在入口只调用一次 `isManagedOwnershipRequired()`：`true` 时只启用 participant owner，`false` 时只启用原 static owner；API 是否存在和当前 DOM 形状都不能替代该决策。
- 结构 reconcile 与纯 range projection 分离：前者只在 canonical `chat[]` 结构改变时 O(N) 执行，后者携带 epoch/revision token 并保持 O(M)。
- mount lease 与 content lease 分离；streaming 中间帧只提交内容，最终帧才恢复 decorator/runtime。
- streaming 中间帧（含思考中的 reasoning）按顶层块格式化和写入：regex 仍作用于整条文本，切块见 [message-blocks.js](../src/scripts/tauri/message/message-blocks.js)；未变的块沿用 HTML 与节点，变化的块原地 morph。最终帧用 `messageFormatting` 整体写入。
- 聊天中的流式预览只有一条路径：普通流式与 Agent 实时写入共用 `createStreamingMesTextWriter()`、补齐未闭合标记的 `balanceStreamingMarkup()`，停止串每次生成只算一次。刷新不超过 `streaming_fps`；由推送驱动的预览（Agent 实时写入、Agent Timeline）用 `createStreamingRenderScheduler()` 按同一间隔排到下一帧。
- `chat_virtualization_enabled=false` 是默认值并保持上游 Show More 语义；TauriTavern Settings 的“聊天 DOM 虚拟化”开关直接绑定这个布尔值并在保存后 reload。用户显式开启后，experimental bounded 使用 TanStack 几何提交 `V ∪ T`，true tail 常驻且 `.mes` 上界为 `32 + 1`。
- TanStack symbols 由 `lib.js` vendor facade 在 composition root 注入单一 adapter；原生 ESM 源码不直接解析 bare package。virtualizer 的 `scrollToFn` 也注入既有 ChatScrollAdapter，因此 `#chat` 的物理滚动写入仍只有一个 owner。
- bounded 的 runtime candidate 由独立 grant lease 管理；viewport 滚动可以 revoke/re-grant，而不会伪造 content commit 或消息业务事件。
- runtime demand 只按 visible 与 overscan 排序；常驻 true tail 不额外预留 runtime 名额。真实全局 reflow 会保持独立 follow-tail 意图，或以稳定消息 key + clamp 后的楼内 offset 恢复锚点；普通 settings save 与 IME height-only resize 不再清空全部历史测量。
- 可由 `chat[mesid]` 推导的楼层状态由 materializer 负责；bounded DOM commit 后，私有 `syncMountedChatViewState()` 在最终测量前幂等重放 swipe/delete 等临时核心 UI。该 seam 不发送 SillyTavern 业务事件。
- 旧扩展直接删除消息 root 时，兼容桥只负责释放相应 root 的 lease；它不会接管第三方的内容写入或重编号。bounded policy 必须先通过 participant capability gate。
- Project raw API 见 `docs/API/ChatSurface.md`。

## 6.3 Theme 作用域与所有权

- `power_user.theme` 始终表示当前实际生效的命名 Theme；主题 CRUD、斜杠命令与扩展上下文继续遵循这一上游语义。
- `power_user.theme_fallback` 保存无局部绑定时的全局 Theme；系统动态主题只更新该 fallback，不覆盖当前聊天、角色或群组绑定。
- Theme 解析顺序固定为 `chat_metadata.theme -> character/group binding -> theme_fallback`。角色绑定以未经转换的 avatar filename 为键，群组绑定以 group id 为键。
- Theme 文件只保存可移植的外观快照，不包含本机角色或聊天身份。聊天绑定随 JSONL header metadata 持久化；角色与群组绑定随 settings 持久化。
- 所有生效切换必须经 `src/scripts/power-user.js` 的统一入口；Tauri appearance adapter 不模拟 `#themes` 的 DOM change 事件。

## 6.4 Chat Completion 参数管理

实现位于 `src/scripts/tauri/generation-params/`，在 `APP_READY` 后导入并挂载。参数发现、渠道支持与值的读写沿用上游设置和控件。

- 面板只列正在使用的参数，列出即使用。名称旁的 × 停用参数并收起这一行，保留原值；「更多参数」在原位置列出未使用的，用 + 加回来。开关类由 × 和 + 代替上游的勾选框，后者仍是事实来源。没有条目的 Logit 偏置和为 -1 的种子不发送，不算在用；刚加回来的在本次运行中保留。流式输出始终列出。行的结构各不相同，名称和说明以外的部分由面板标为 `.tt-gp-rest`，未使用时收起。旧预设缺少 Fast Mode 字段时明确关闭。
- 停用的请求参数保存在预设 `extensions.tauritavern.omit_params`。快速提示词编辑、角色名称行为等没有可停用的参数，只能隐藏，内容照常生效，列表保存在同处的 `hidden_blocks`，并记为这台设备的默认，供没有该字段的预设使用。SillyTavern 不读取这两个字段，但导入、另存和导出时原样保留。旧预设保持原行为，可以停用的范围限于可选参数，不能删除 `messages`、`model` 等结构字段。
- Prompt 组装和生成判断使用本次生效设置，`createGenerationParameters()` 出口统一省略字段；用户显式配置的 Additional Parameters 仍拥有最终覆盖权。
- `</>` 在面板内展开完整参数对象。改动在停顿、离开编辑器或收起时保存；无法保存的文本留在原处并说明原因，此时不能收起；切换预设或连接会放弃它并提示。只写回改动的键，没有改动的继续跟随预设与模型。表单能容纳的值写回上游控件；其余的键和值都是自定义参数，写入当前来源的 Additional Parameters（`include_body`），由后端在最后覆盖请求。界面不判断它们是否有效，由服务商判断。已经是自定义参数的键保持自定义，表单里同名的行变淡，包括写在分组里的（如 `generationConfig.topP`）。附加参数含没加引号的宏时，YAML 无法原样写回，面板不修改它，正在展开的编辑框随之收起。读写见 `body-changes.js`。
- 控件的说明文字（`.toggle-description`、`.range-input-description`）由 `block-hints.js` 收进标题旁的说明按钮：悬停显示，点击在原位展开，只取当前来源适用的部分。上游元素与 id 保留，新增说明照常写在 `index.html`。标题旁的文档链接移到说明末尾，一行只有一个说明图标。标题「请求参数管理」收起其下的参数，状态只记在设备上；扩展插在其间的内容保持显示。数字控件占一行，滑块参数之外的见 `COMPACT_CONTROL_IDS`。
- 「编辑完整请求体」（`body-editor.js`、`request-body.js`）显示服务商收到的请求体：底稿来自 `api.dev.requestInspector.previewBaseBody()`，聊天与工具以占位文字代替。扩展与预设脚本在 `CHAT_COMPLETION_SETTINGS_READY` 或 `fetch` 处的改写发生在此之后，不在其中。保存的只是与底稿的最小差异：控件原样写入请求体的字段写回控件，包括分组里的（如 `generationConfig.topP`）；删除控件持有的可选参数等于停用它；其余改动写入 `include_body`，其余删除写入 `exclude_body`；没有改动的字段继续跟随渠道、模型与预设。后端按顶层字段替换，所以改动分组里的其他内容时整组固定下来。`model`、`stream` 与占位字段不能在这里改，它们有各自的入口，应用也依赖它们。
- 自定义参数属于连接：`editAdditionalParameters()` 触发 `ADDITIONAL_PARAMETERS_EDITED`，面板显示的正是选中条目的连接时，Connection Manager 随即记入该条目。其他参数属于预设。编辑框不是最终请求预览；最终发出的请求在[请求查看器](CurrentState/RequestInspector.md)里看。

## 6.5 CodeMirror 编辑器

挂载与生命周期在 `src/scripts/tauri/codemirror-editor.js`，编辑器本体在按需加载的 `src/lib-bundle-editor.js`。设置关闭时保留原生 textarea。

- 源 textarea 是编辑器的事实来源：值、只读状态与名称（`getEditorName()` 从标签得出）都取自它；描述直接引用源的 `aria-describedby` 元素（element reflection 可以跨出 shadow root），随这些元素的文字变化。编辑器通过 `onChange` 通知改动，调用方需要文本时用 `flush()` 写回源 textarea，`flush({ input: true })` 还会在源上派发 `input`，沿用原有的处理链。源的 `disabled`/`readOnly` 或标签改变后，调用方用 `updateReadOnly()` / `updateName()` 原位更新。
- 外壳 `.tt-codemirror-editor` 接管源 textarea 的盒子（含 `flex` 与 `min-height`）。读取尺寸时不排版源文本，除非源的高度由内容决定（`field-sizing: content`）。挂载等调用方当前的同步工作结束后进行（例如抽屉显示出源 textarea）；编辑器包已加载时，挂载在下一帧之前完成：编辑器在页面外建好后一次性放入，源 textarea 不会单独渲染。全屏结束后恢复用户调整过的尺寸。
- 源 textarea 可调整大小时，编辑器在右下角画自己的拖动块，按源的 `resize` 方向调整外壳，每帧最多写一次尺寸。外壳不用 CSS `resize`，因为 WebKit 中 CodeMirror 的定位层会挡住外壳的拖动角。拖动过的外壳退出 flex 伸缩，否则 flex 会忽略拖出的高度。
- 编辑器 DOM 的位置随引擎而定，判断集中在 `codemirror-editor.js`。Chromium 宿主（Windows、Android、OpenHarmony）把它放在外壳的 open shadow root 中：Blink 每次 DOM 变化都会重查编辑器外围的 `:has()` 锚点，隔离后页面选择器既不匹配它，也不会因它重算样式。WebKit 宿主（macOS、iOS、Linux）把它留在页面中：在 WebKit 的 shadow root 里，替换一段延伸到最后一行的选区的编辑，会把页面内容拉进编辑器。页面 CSS 和脚本不依赖编辑器内部 DOM 是否可见。
- 页面中的编辑器样式由 style-mod 写进 `<head>` 的一个 `<style>`。`patches/style-mod@4.1.3.patch` 让它在文本不变时不重写，挂载不会让整页重算样式；升级 style-mod 时确认上游是否已经修好。
- 原始 `input`/`beforeinput` 停在外壳；键盘与焦点事件照常冒泡，判断焦点时需要看进 shadow root（见 `isInputElementInFocus()`）。
- 页面通过两处与编辑器样式交互：主题自定义属性自然继承，`--tt-editor-tools: none` 隐藏工具栏（查找替换仍可打开）；查找面板打开时外壳带 `data-search-open`。
- 调用方传入 `format`（按钮标签与文本变换）时，工具栏多一个格式化按钮；变换结果作为单独一步撤销写入，返回原文时不改动。
- 使用原生光标和选区，每次按键只产生一帧。

## 6.6 样式与合成成本

- Blink 的所有 `:has()` 规则共用一个失效集，锚点包住的界面越大，DOM 变化时重查的代价越大。所以：
  - `:has()` 写在规则主体上，不挂在 `body`、`#top-settings-holder` 这类大容器上；
  - 参数里不检查 `style` 属性，需要按显示状态选择时，由改变状态的代码写类或属性；
  - `:has()` 之后的最右复合带类、ID 或属性；
  - 不要为了绕开 `:has()` 改用已知类名的白名单，扩展插入的控件会漏掉。
- 兄弟组合子（`+`、`~`）之后的复合带类、ID 或属性；用 `:is()`、`:where()` 时，每个参数的最右复合都要带。Blink 只按这一段决定重算哪些兄弟，不看祖先；这一段是裸标签、`*` 或只有 `:not()` 时，页面上任何状态变化或节点增删都会重算后面的兄弟，规则不匹配任何元素也一样。兄弟之间的间距用父元素的 `gap` 或 `> :not(:first-child)`。
- WebKit 中，`:has()` 后面接兄弟组合子、参数又检查状态伪类时（如 `#a:has(#b:checked) ~ #c`），页面上任何该状态的变化都会引起整页重查。改写成后代关系：`#共同父元素:has(#b:checked) #c`。
- 上面两条由 `scripts/check-css-guardrails.mjs` 检查，范围是 `src/lib` 与 `*.min.css` 以外的全部 CSS。
- 运行中的 CSS 动画让合成器每帧出图，`steps()` 只减少取值变化，不减少帧数。长时间显示的循环指示改由低频节拍切换属性，帧数随节拍；节拍只在元素可见且未要求减少动态时运行。
- 成批出现的控件不要成为滚动容器，每个可见的滚动容器都会增加每一帧的合成成本。世界书标题因此按内容自适应高度，设为 `overflow: hidden`。
- WebKit 有两种情况会重算整个文档的样式：内存占用较高时（macOS 上约 1.5 GB 以上）每 30 s 一次，以及每次打开、关闭模态 `<dialog>`。成本随渲染树里的元素数增长；原生下拉框还要重新测量选项文字，含 U+FE0F（emoji 表现选择符）的文字尤其慢。所以成批出现的下拉框，选项文字不带 U+FE0F；长列表里远离可见区域的行，不留在渲染树里。
- 单行省略（`nowrap` 加 `text-overflow: ellipsis`）的文字先截短再放进 DOM。浏览器会排完整行，不管露出多少。
- 中日韩文字多的地方，等宽字体在拉丁等宽字体之后直接接 `sans-serif`（如 `'Noto Sans Mono', sans-serif`），不经过 `--monoFontFamily` 的 `'Courier New', Consolas, monospace`：WebKit 沿这条链为缺字的文字逐个找回退字体，排版慢数倍。
- 长列表的条目用 `content-visibility: auto`，并按实际高度给出 `contain-intrinsic-block-size`。WebKit 的 `content-visibility` 不省样式计算，所以世界书还会让远离可见区域的条目休眠：由 `IntersectionObserver` 判断远近，休眠条目设为 `content-visibility: hidden`，标题栏 `display: none`。休眠要守住两点：
  - 不改变条目尺寸。`hidden` 让条目保持上次渲染的高度；否则条目会在唤醒前塌缩，快速滚动停下后列表会反复伸缩、闪烁。
  - 不让内容变得无法测量。只隐藏标题栏，其余部分仍能读取布局，休眠时打开的条目也能正确挂载编辑器。依赖布局的初始化（如测量标题）放到唤醒时做；持有焦点的条目不休眠。
- 一次显示的长文本按换行切成块，块用 `content-visibility: auto` 跳过可见区域外的排版。块之间的换行由块边界画出，不留在文字里，跨块复制时浏览器会补回。
- 代码直接设置滚动位置时（如滚到末尾、删除末尾条目），浏览器还没判断条目离视口远近，带进视口的条目按记录或占位的高度排版，读者会停在别处。这类操作能到达的条目要一直保持真实高度，既不跳过渲染，图片也不懒加载。聊天里就是末尾三楼，由 `isAtChatEnd()` 判定，ChatSurface 据此写 `data-tt-chat-end`。
- 其余历史楼层的正文图片和图片附件在挂载时设为 `loading="lazy"`，作者写明 `loading` 的保留原样，`src` 不变。已在页面里的楼层更换附件时不懒加载，等新图加载好再替换，避免图片区塌缩。
- 把读者带到末尾后立即调用 `scrollOnMediaLoad()`，调用方不要自己延迟：一秒内每有图片、视频或音频加载完就回到末尾，读者一操作聊天就停。
- 模态 `<dialog>` 打开后，页面其余部分不可选。Chromium 仍保留原来的选区，并在每一帧为它在页面里搜索显示位置，页面越大越慢；WebKit 会丢掉这个选区。`scripts/tauri/perf/modal-selection.js` 在焦点从外部进入模态对话框时清除选区；焦点落在可编辑元素上时不清除，由它接管选区。
- WebKit 每次按下鼠标、或删除持有选区的节点时，会在页面里搜索放置选区的位置，在由表单组成的长列表里要好几秒。世界书列表因此对字段以外的按下调用 `preventDefault()`，同时让当前焦点 `blur()`（`change` 时保存的字段靠失焦提交）；拆除列表前先清除其中的选区。不要用 `user-select: none` 代替，WKWebView 仍会搜索。

## 6.7 紧凑选择行

`src/scripts/tauri/compact-rows/` 提供「标签 | 下拉框 | 常用按钮 | ⋯」紧凑行的样式与 ⋯ 菜单。AI 响应配置面板顶部的各行都用它，标签等宽，上下对齐。

- 「模型」行（`connection-manager/model-row.js`）在所有 API 的预设行上方。它与 API 面板的渠道选择器都从 [api.models](API/Models.md) 读取清单、切换模型：左侧列出每个模型，面板里每个渠道只占一项，模型在其下的列表中选择。当前 API 类型的条目在前，另一类型归入最后一组。保存与菜单动作交给 API 面板的按钮。
- 「预设」行：`installCompactPresetRows()` 为每个 API 的预设区安装，在系统扩展挂载按钮和 Panel Runtime 停放面板之前执行。原控件加 `FOLDED_CLASS`（`.tt-row-folded`）收起，id 与事件处理不变，由菜单项点击；它们离开焦点顺序与可访问树，菜单项就是键盘、读屏与 Agent 入口。标题栏为 `display: contents`，扩展加在标题栏或按钮栏里的按钮仍然可见。下拉框的名称仍来自收起的标题。
- Chat Completion 的两个导出项对应导出弹窗「是否导出连接数据」的两个选项（`exportOpenAIPreset({ includeConnection })`），文件格式与上游相同。「导出预设」先去掉连接字段，再就剩下的敏感字段询问；直接点击 `#export_oai_preset` 仍走原来的弹窗。
- 「Agent」行：Agent System 挂在 Chat Completion 预设行下方（`agent-system/src/preset-agent-row.ts`），可选择生效的 Profile、开关 Agent 模式，⋯ 中打开 Agent 系统与当前预设的 Agent 资源。它与扩展设置里的入口共用一个 controller。Agent 模式只支持 Chat Completion，其他预设区没有这一行，Agent 资源按钮仍在按钮栏里。
- ⋯ 菜单由 `createRowMenu({ id, subjectId, items })` 创建，打开、关闭与焦点交给 `initPopupMenu`（见 [FrontendAccessibility](FrontendAccessibility.md)）。菜单挂在 `body` 上，抽屉裁剪不到它，并列入「按下抽屉外即收起抽屉」的排除目标；Android 返回键先关闭菜单，再关闭抽屉。菜单项每次打开时重新读取；`disabledReason` 让菜单项不可用但仍可聚焦，并说明原因。

### 连接由谁决定

`openai.js` 用同一条规则决定预设是否携带连接字段，加载与保存一致：绑定开关打开，且没有选中的模型拥有连接时才携带。模型条目不记录的连接设置（`PRESET_ROUTING_KEYS`，如 OpenRouter 的供应商、Azure 的地址）始终只看绑定开关，留在预设里。

- 选中 Model Target，或同时记录了 API 与模型的 Connection Profile 时，由它拥有连接（Connection Manager 通过 `setConnectionOwner()` 登记），绑定开关停用。其他 Profile 仍依赖预设补全连接；Profile 应用期间，其中的 `/preset` 也照常按绑定开关加载连接字段。
- 预设不携带连接时，加载不改变当前连接；覆盖、另存与重命名保留预设原先存储的连接字段，不写入当前连接。
- 附加参数（请求头、附加与排除 body）常含密钥，不能跟着切换到别的端点。渠道（所有来源）与 Custom 端点的 Profile 把它们记录在 `adapterHints`，其他 Profile 的仍来自预设。旧条目在启动时、应用任何条目之前补记，只记确定属于它的；应用仍没有记录的 Custom 条目且端点改变时，清空并提示（`connection-manager/request-hints.js`）。

### 一个渠道多个模型

界面里的「渠道」就是 Model Target：一份连接配置（API、地址、密钥、代理、附加参数）加一组模型。

- `model` 是默认模型；只有多个模型时才写 `models`（默认模型在首位）。单模型的 Target 与旧数据完全相同，不迁移，也不自动合并。读取一律经过 `modelTargetModels()`。
- 选中的模型记在 `selectedItem.model`。模型菜单的选项值是 `api.models` 的 ID（`modelTarget:<id>:<model>`），始终指明模型。
- 需要平铺模型的界面使用 `listSavedModelTargets()`，它为每个模型返回一项；用 `modelTargetKey()` 区分，用 `modelTargetLabel()` 显示。
- 模型的上限（温度、惩罚项）只在使用该模型时代替用户或预设的数值：换到容得下的模型时恢复，保存预设与设置时写入原来的数值。见 `openai.js` 的 `modelLimits`。上下文长度没有模型上限，由用户填写；预设里的 `max_context_unlocked` 只为与 SillyTavern 交换而保留。
- 模型列表（`connection-manager/channel-models.js`）位于 API 面板中各来源的模型控件处，用户在列表里的改动（填写、挑选、移除、全部加入）立即写入当前渠道；从别处设置的模型（如 `/model`）显示在列表里但不自动保存。面板显示的 API、格式、地址、反代或密钥与渠道保存的不同时，列表不属于该渠道，和面板其他字段一样是草稿：保存、另存或新建时写入，切换条目时丢弃。其他字段不自动保存，否则试一下别的来源就会覆盖渠道。单选按钮标出正在使用的模型，选择它等同于执行 `/model`；每行的测试按钮用面板当前的连接向该模型发一条短消息，不切换模型，原 `#test_api_button` 随之收起。Custom 来源隐藏原有的模型 ID 与可用模型控件，但它们仍是设置的所有者；其他来源保留自己的下拉框。
- 「+」新建 Model Target，只问名称。已有的 Connection Profile 继续可用、可改、可删，新建只保留 `/profile-create` 与「另存为」。
- API 类型 `#main_api` 决定其下的全部内容，渠道选择器紧随其后。`#tt_api_advanced` 收纳不常用的项，放在各 API 区块之外：Panel Runtime 会把未使用的区块移出页面，而自动连接与查看密钥对所有 API 有效。只用于 Chat Completion 的项加 `.tt-chat-completion-only`。
- 模型在别处被改变时（预设、`/model`、原下拉框），列表只有一个模型则替换它，有多个则加入列表。拉取模型会用面板当前的设置连接一次，连接失败时仍可手填。

## 7. 插件系统前端适配

### 7.1 设计目标

- 保持上游 `scripts/extensions.js` 的调用语义不变（manifest 结构、启用逻辑、依赖检查）。
- 将 Tauri 专属逻辑限制在独立 runtime 子模块，减少与上游同步冲突。
- 支持第三方插件从用户数据目录加载 JS/CSS/静态资源，不依赖 Node.js 后端。

### 7.2 模块分层

- `src/scripts/extensions.js`：插件激活编排层（发现、排序、依赖/版本检查、触发加载）。
- `src/scripts/browser-fixes.js`：上游浏览器补丁（保持与 SillyTavern 同步）。
- `src/tauri/main/compat/mobile/mobile-runtime-compat.js`：Tauri mobile 运行时 polyfills（补齐旧 WebView 缺失 JS API）。
- `src/scripts/util/window-layout.js`：移动端原生窗口快照；`src/scripts/window-backdrop.js`：第一方背景唯一写入与条带发布入口。
- `src/scripts/drawer-bar.js`：iOS 宿主在系统 bar 区域绘制抽屉按钮时，发布顶层抽屉并转发原生点按。
- `src/scripts/extensions/runtime/resource-paths.js`：扩展资源路径规范化与 third-party 判定。
- `src/scripts/extensions/runtime/third-party-runtime.js`：第三方扩展样式兼容层（legacy WebView 下为样式 URL 附加 `ttCompat=layer`，触发 Rust 端点做 `@layer` 展平；不再走前端预取/Blob 注入）。
- `src/scripts/extensions/runtime/asset-loader.js`：脚本与样式注入、超时保护、重复注入幂等控制。

### 7.3 端到端加载链路

1. 启动 core 阶段确认宿主就绪后，才开始扩展发现。
2. 前端通过 `/api/extensions/discover` 获取扩展列表与类型，读取 manifest 并进入 `activateExtensions()`。
3. 对每个扩展执行 `addExtensionLocale()` + `addExtensionScript()` + `addExtensionStyle()`。
4. 当扩展为 `third-party/*` 时：
   - JS 入口脚本直接从 `/scripts/extensions/third-party/*` 加载（真实同源静态资源端点）。
   - CSS 仅在旧 WebView 不支持 `@layer` 时由 runtime 附加 `ttCompat=layer` query；由 Rust 端点返回展平后的 CSS bytes（否则仍走原始 URL）。
5. `/scripts/extensions/third-party/*` 由 Rust 协议层端点提供（WebView `on_web_resource_request` hook），统一返回 bytes + `Content-Type` + 404 语义。

### 7.3.1 当前实现结论

- 当前实现已经从“前端模拟静态文件服务”收敛为“前端只负责编排，Rust 负责 third-party 资源端点”。
- `src/scripts/extensions/runtime/third-party-runtime.js` 不再承担 JS 源码重写或伪服务器职责，主要只保留第三方样式兼容修复。
- 面向持续开发的现状说明见 `docs/CurrentState/ThirdPartyExtensions.md`；涉及实现边界或改动前，先读该文档，再决定是改前端 runtime 还是改后端资源端点。

### 7.3.2 First-party React extension

TauriTavern 自有的状态型 UI 作为 SillyTavern first-party extension 挂载 React client island。当前 Agent、MCP 与 Settings owned scope 均遵循这一基线：

- manifest、locale 和 SmartTheme CSS 仍遵循现有扩展资源契约；不引入 Next.js、独立页面 shell 或第二套路由。
- `src/index.tsx` 只负责等待 Host ABI、解析 concrete actions、创建 extension container 与 `createRoot()`。
- React presentation 只接收 strict typed initial state、actions 与 translator；不得直接 `invoke()`、操作 jQuery 或读取 Rust command 名。
- 跨窗口和长期数据继续由 Rust/Host service 拥有；局部 React state 只表示当前视图，不能成为平台事实源或持久 cache。
- 样式必须使用 `--SmartTheme*`、字体、动画与边框变量，保留 SillyTavern vanilla 视觉和用户主题覆盖能力。
- `tsconfig.ui.json`、React Hooks/TypeScript lint 与 Rstest/Testing Library 显式覆盖 Agent、MCP 和 `src/scripts/tauri/setting` 三个 owned scope；`pnpm check` 是统一验收入口。
- production 与 development 共用 `createRspackConfigs(mode)`。标准 Tauri dev server 在首次 development 编译成功后才监听，并只在成功重编译后 reload。
- `scripts/check-first-party-ui-guardrails.mjs` 为自有扩展架构限定为 React + Strict TypeScript。
当前工程基线、冻结 handle 与 bundle 数据见 `docs/CurrentState/FirstPartyUI.md`。

### 7.4 契约与约束

- third-party 扩展命名约定为 `third-party/<folder>`，前后端均按该约定解析。
- 扩展命令参数统一使用 camelCase（如 `extensionName`），避免 invoke 参数缺失。
- 客户端版本检查仍遵循上游格式：`SillyTavern:<version>:TauriTavern`，用于 `minimum_client_version` 判断。
- 拦截器是否接管请求由 `router.canHandle(method, path)` 决定，不再维护分散的路径白名单。
- `/api/extensions/branches` 返回远端 branch 的 `{ name, commit, current, label }`；`label` 当前有意为空，前端仅在非空时显示。
- `/api/extensions/switch` 接受 branch 短名并在成功时返回空 `204`；现有 reload/settings 时序保持不变，不新增 switch hook或借机触发 update hook。

### 7.5 常见问题定位

- `Extension module is not JavaScript`：
  - 通常表示拿到了 HTML 回包而非模块文件。
  - 优先检查 `/scripts/extensions/third-party/*` 是否被协议层端点正确响应（应返回 404 或 JS bytes，而不是 `index.html`）。
- `missing required key extensionName`：
  - 表示 invoke 参数命名不匹配，检查路由 body -> 命令参数映射。
- legacy WebView 样式 `@layer` 仍不生效：
  - 检查样式请求是否带 `?ttCompat=layer`；并验证 `/scripts/extensions/third-party/*` 端点返回的是 `text/css` bytes（非 404/HTML）。

### 7.6 后续开发规则

- 新增插件加载能力时，优先扩展 `src/scripts/extensions/runtime/*`，不要把 Tauri 细节回灌到 `extensions.js`。
- 新增插件 API 时，优先在 `src/tauri/main/routes/extensions-routes.js` 封装，再通过 `context.safeInvoke()` 调 Rust 命令。
- 若调整 third-party 静态资源路径约定，必须同时更新 `resource-paths.js` 与 Rust 协议层端点的前缀解析逻辑。

### 7.7 移动端插件兼容（新增）

#### 7.7.1 JS 运行时兼容（Android 旧 WebView）

- 实现位置：`src/tauri/main/compat/mobile/mobile-runtime-compat.js`。
- 入口：`src/tauri/main/bootstrap.js` 中安装（仅 Tauri mobile）。
- 行为：基础 API 仅在缺失时补齐；Android 的 Web Clipboard 写入统一映射到原生写入器；整体只执行一次。
- 当前按需补齐：
  - `Array.prototype.at`
  - `String.prototype.at`
  - `Array.prototype.findLast`
  - `Array.prototype.findLastIndex`
  - `Array.prototype.toSorted`
  - `Array.prototype.toReversed`
  - `Object.hasOwn`
  - `navigator.clipboard.writeText`（仅 Android；保留 Clipboard 对象上的其他方法）

该策略用于修复移动端第三方插件在初始化阶段出现的 `TypeError: *.at is not a function`，以及 Android WebView 拒绝 Web Clipboard 写入的问题。TauriTavern 第一方代码在所有平台直接使用 `src/tauri-bridge.js` 的原生写入器；宿主只授予 `clipboard-manager:allow-write-text`，不授予剪贴板读取能力，也不需要申请操作系统运行时权限。

#### 7.7.2 CSS `@layer` 降级（Android 旧 WebView）

- 实现位置：`src/scripts/extensions/runtime/third-party-runtime.js`（样式加载链路）。
- 触发条件：
  - 样式内容包含 `@layer`；
  - 当前 WebView 不支持 CSS Cascade Layers。
- 处理方式：
  - runtime 将样式 URL 改写为 `...?ttCompat=layer`；
  - Rust 协议层端点识别该 query 并移除 `@layer` 包裹（展平层级），返回可被旧 WebView 直接应用的 CSS。

该策略用于修复移动端插件面板（如 `TH-custom-tailwind`）样式大面积失效导致的布局错乱。

#### 7.7.3 原生内容视口与窗口背景

原生宿主拥有主 WebView 的矩形，系统栏、刘海和停靠键盘在原生层消费一次，网页按普通视口排版。前端只做三件事：`util/window-layout.js` 接收窗口快照并设置 `#bg1` 的窗口矩形；`window-backdrop.js` 的 `applyWindowBackdrop()` 是第一方背景的唯一写入点，新增背景来源接入它；快照宣告 `drawerBar` 时，`drawer-bar.js` 把顶层抽屉发布给原生抽屉栏，页面隐藏自己的顶栏。只有高度变化的 resize 不触发与宽度相关的工作。

细节见 [CurrentState/MobileStyleAdaptation.md](CurrentState/MobileStyleAdaptation.md)，扩展可见的契约见 [API/Layout.md](API/Layout.md)。

#### 7.7.4 调试建议

- 若看到 `*.at is not a function`：
  - 检查是否为 Tauri mobile 会话，并确认 `window.__TAURITAVERN_MOBILE_RUNTIME_COMPAT__ === true`。
- 若 Android 复制失败：
  - 检查 `plugin:clipboard-manager|write_text` invoke 的拒绝原因；该链路不会静默回退到 Web Clipboard。
- 若插件样式错乱但 CSS 已成功请求：
  - 优先检查是否命中 `@layer` 降级分支；
  - 关注 `resolveStylesheetUrl()` 是否返回带 `ttCompat=layer` 的 URL。
- 若脚本弹窗贴顶到状态栏：
  - 所有内容一起偏移时，检查原生 WebView 矩形是否与政策避让一致；
  - 只有某个面板溢出时，检查其硬编码尺寸、负坐标或内部滚动边界。

### 7.8 嵌入式运行时（Embedded Runtime，消息内 iframe）

> 架构状态：仅保留为 static compatibility。它不是 ChatSurface bounded 路线的 runtime owner；新虚拟化开发不得继续扩展 parking/ghost/slot 体系。

该旧机制把消息内 iframe 包装成带预算、park/hydrate 与自愈的 slot，并在 static 消息重渲染时尽量避免 iframe teardown。bounded 启动会跳过该 chat owner；renderer 必须通过唯一 ChatSurface participant 接入，两套 owner 不得并存。

当前落地点（代码）：

- 安装入口：`src/tauri/main/services/embedded-runtime/install.js`
  - `bootstrap.js` 在 main ready 后按 bootstrap mirror 决定是否加载；在 `APP_READY` 后安装 chat adapters。
- Manager 与 profiles：`src/tauri/main/services/embedded-runtime/*`
  - 全局调试入口：`globalThis.__TAURITAVERN_EMBEDDED_RUNTIME__`
  - 配置来源：`tauritavern-settings.embedded_runtime_profile`
  - bootstrap mirror：`localStorage tt:embeddedRuntimeProfile = 'off' | 'auto' | 'compat' | 'mobile-safe'`
  - 旧版 `localStorage tt:runtimeProfile` 仅用于迁移
- 聊天适配器：`src/tauri/main/adapters/embedded-runtime/chat-embedded-runtime-adapter.js`
  - 已支持：JS-Slash-Runner（`.TH-render`）与 LittleWhiteBox（`.xiaobaix-iframe-wrapper`）。
- 消息写入 facade：`src/scripts/tauri/message/mes-text-write.js`
  - 上游调用点统一依赖 facade；`off` 时直接恢复普通 `.mes_text` HTML 写入语义。
- 渲染事务：`src/tauri/main/adapters/embedded-runtime/message-render-transaction.js`
  - 作为 facade 在 ER 开启时的底层实现，避免把 iframe runtime 当成普通 DOM 反复销毁重建。

当前边界说明：

- 已纳入管控：**消息内 iframe runtime**（JSR/LWB）。
- 上述边界只描述 legacy profile 的当前事实，不是后续 bounded 架构的扩展清单。

更多“当前如何工作/哪些契约不能破坏/回归点”见：`docs/CurrentState/EmbeddedRuntime.md`。

## 8. 兼容层策略

- `src/tauri-main.js`：新主入口（推荐）。
- 新开发统一集中在 `src/tauri/main/*`，避免重复实现与多处注入链路并存。

## 9. 如何新增一个 Tauri 注入接口

1. 在 Rust 后端新增/确认命令（`src-tauri/crates/tauritavern/src/presentation/commands/*`）。
2. 若宿主层会调用该命令，将命令名加入 `src/tauri/main/kernel/invokes/tauri-commands.js`（`TauriInvokeCommand`，避免字符串拼写漂移）。
3. 若该命令为高频/可合并写入的调用，按需在 `src/tauri/main/kernel/invokes/invoke-policies.js` 增加/调整策略（dedupe / write-behind）。
4. 在 `src/tauri/main/routes/` 对应业务域中新增路由：路由层禁止直接引用 `window`，需要浏览器能力时下沉到 `adapters/` 或 `services/`。
5. 路由内只做参数校验、DTO 组装、`context.safeInvoke` 调用；错误直接暴露（避免 silent fallback）。
6. 保持返回结构稳定（状态码 + JSON 结构），避免破坏上游前端调用假设。返回本次请求新建、JSON 兼容且路由不再持有的大对象时用 `ownedJsonResponse`：`json()` 直接交出该对象，其他读取方式按需序列化。
7. 跑 `pnpm run check`，确保完整工程门禁通过。

## 10. 调试与验证

建议最小验证流程：

1. `pnpm run check`
2. `pnpm run dev`
3. 启动后确认：
   - 首屏加载正常
   - 不再出现 CSRF 初始化错误
   - 角色/聊天/设置等核心接口可用

如需快速定位问题：

- 查看 DevTools 中请求是否命中本地注入路径。
- 查看控制台 `invoke` 报错信息与路由返回状态码。
- 检查对应 `routes/*` 是否遗漏请求字段映射。

### 10.1 轻量性能仪表（Perf HUD）

用于快速定位移动端/低端机型的主线程卡顿、DOM 膨胀、以及 invoke 热点。

- 默认关闭。
- 启用（需 reload 才能抓启动打点）：
  - 控制台：`localStorage.setItem('tt:perf','1'); location.reload();`
  - 或 URL：`?ttPerf=1`
- 启用后等待就绪：`await window.__TAURITAVERN_PERF_READY__`
- 常用导出命令：
  - `window.__TAURITAVERN_PERF__.downloadReport()` 下载 JSON（便于交给 AI 分析）
  - `window.__TAURITAVERN_PERF__.exportJson({ includeResources: true })` 直接拿到 JSON 字符串
  - `await window.__TAURITAVERN_PERF__.copyReport()` 通过原生写入器复制到剪贴板
- HUD 操作：拖动标题栏移动（位置持久化），点击标题栏展开/收起；桌面端可用 `Ctrl+Alt+P` 切换开关。

### 10.2 性能基线

`pnpm run check` 会在固定场景里计量工作量并与记录比较。失败时的处理、重新记录与新增场景见 [性能基线](CurrentState/PerfBaseline.md)。

## 11. 工程守护（Guardrails + 类型检查）

目标：把宿主层（`src/tauri/main/*`）限制在**可长期维护**的规模与依赖形态，避免再次回到单文件膨胀与隐式耦合。

- 一键检查：`pnpm run check`（宿主边界、类型、架构边界、全部测试与 Clippy）。
- Guardrails（`scripts/check-frontend-guardrails.mjs`）：
  - 行数预算：默认单文件 `<= 500` 行；关键聚合文件受 `scripts/guardrails/frontend-lines-baseline.json` 的基线约束。
  - 依赖边界：`kernel/ports` 不得 import `services/routes/adapters`；`services` 不得 import `routes`。
  - 路由契约：`src/tauri/main/routes/*` 禁止直接引用 `window`（需要触碰浏览器/DOM/上游 ST 时，新增 `adapters/*`）。
- CSS 守护（`scripts/check-css-guardrails.mjs`）：兄弟组合子与 WebKit `:has()` 两条样式规则，见 §6.6。
- 类型检查（`tsc -p tsconfig.host.json`）：
  - `strict` + `exactOptionalPropertyTypes` + `noUncheckedIndexedAccess` 等强约束。
  - JS 文件默认不强制检查；需要在文件头加 `// @ts-check` 并配合 JSDoc（Host Kernel 目录已按此标准化）。
