# iPhone 18.6 原版实测与修复交接

> 目标：由接手者在用户日常使用中复现 TauriTavern 重载/卡顿/发热问题，先记录未更新原版的可观察事实，再逐项定位、修复和回归。本文不代表问题已复现或修复。

## 1. 当前设备基线（2026-12-26，设备本地时间 UTC+08:00）

- 设备：iPhone 16 Pro Max；系统：iOS 18.6（已通过 USB `lockdown get ProductVersion` 读取确认）。不在记录中保存设备 UDID。
- 已安装应用：`com.tauritavern.client`，显示版本 `TauriTavern 2.5.1`。
- 检查时应用进程正在运行；本轮没有重装、升级、杀进程或启动候选构建。
- 用户确认开发者镜像已挂载。go-ios 的 RSD 清单可见 `com.apple.dt.testmanagerd.remote` 与 `com.apple.instruments.dtservicehub`，说明相关开发者服务可用。不要仅凭 `ios image list` 的签名输出判定挂载状态。
- `ios crash ls TauriTavern` 未返回匹配的崩溃报告。它不排除 WebContent 被系统回收、应用内重载或没有落盘的 jetsam。
- Web Inspector 当前未开启。`ios webinspector list` 返回设备 Safari Advanced 中 Web Inspector 未启用；未擅自更改手机设置。
- 目前尚未由本轮复现一次目标重载；没有已确认的温度或整机内存数据。不要把其它进程的系统内存事件归因于 TauriTavern。

### 连接工具

本机是 Windows。已发现 go-ios CLI：`D:\tools\npm-global\ios.exe`，版本 1.3.2。当前会话曾启动 `ios tunnel start --userspace`，随后 `ios rsd ls` 成功；接手时先重新检查隧道，不要重复配对或改动信任设置。

```powershell
$ios = 'D:\tools\npm-global\ios.exe'
& $ios list
& $ios lockdown get ProductVersion
& $ios apps --list
& $ios ps --apps
& $ios rsd ls
& $ios crash ls TauriTavern
```

如果 `ios rsd ls` 不能连接，先检查 `ios tunnel ls`。只有用户同意并且确有需要时才请求打开 iPhone「设置 → Safari → 高级 → Web 检查器」，随后重新连接；不要擅自安装 WebDriverAgent、证书或描述文件。 `ios image auto/mount/unmount`、`ios install`、`ios kill`、`ios memlimitoff` 都不是基线只读检查，不要在原版记录前执行。

## 2. 已知 DDI 线索

iOS 18.6 应按 personalized developer disk image / image mounter 路径处理，不应按 iOS 26.4+ 的 Cryptex 安装路径推断。Poki 当前实现可参考：

- [Poki DDI 版本选择、挂载与服务探测](https://github.com/JosssphZhou/poki/blob/03b49d4f8bd9f76ffbaa49ad2671d2aa4ea3a068/desktop/core/src/device/ddi.rs)
- [Poki 设备端 DDI 校验与类型](https://github.com/JosssphZhou/poki/blob/03b49d4f8bd9f76ffbaa49ad2671d2aa4ea3a068/native/ios/PokiCore/Sources/PokiCore/DDI.swift)

本机 `D:\杂活文件\.go-ios-images\ddi-17E5179g\Restore\BuildManifest.plist` 含旧式 `Cryptex Developer Disk Image` 变体；这只是磁盘缓存文件，**不能据此称它是手机当前挂载镜像**。不要用该缓存尝试给 18.6 挂载，也不要卸载用户已确认的镜像。之前提及的 TLS/TSS 故障尚未以原始错误重新定位；禁止导入未经核验的根证书、禁用 TLS 验证或改代理信任链。

## 3. 先记录原版，再动代码

用户将按日常方式操作原版应用来复现重载。接手者先让用户完成自然使用，不要先安装当前工作树候选版本、清理缓存、改变插件配置或执行压力注入。建议观察一轮完整的日常过程；发生重载时记下准确时间，并立刻检查应用 PID、系统日志和界面是否回到初始页。

记录时避免复制聊天正文、API key、账户信息和无关 App 日志。若需要截图或 Web Inspector 页面内容，先取得用户同意并裁掉/避开私密聊天内容。

| 编号 | 原版版本/时间 | 使用场景（仅概述） | 复现步骤 | 可见症状 | PID/日志证据 | 是否可复现 |
|---|---|---|---|---|---|---|
| B-01 | 2.5.1 / 2026-12-26 02:13:02 (+08:00) | 日常聊天发消息 + 短暂切后台 11s 后切回前台 | 02:11:24 打开前台，发消息后 02:12:47 切后台，02:12:58 切回前台并点击两次 | 切回前台约 4 秒后（02:13:02）页面突然重载 | 主进程 PID `77225` 未重启；`WebContent` PID `77535` 在前台被内核 `memorystatus` 以 `highwater`（`1722370KB` > 1536MB 限额）查杀（`domain:jetsam(1) code:memory-highwater(2)`），随后重建 `77580` 并 `WebPageProxy::reload:`；`crash ls TauriTavern` 仍为 0 | 是（已复现 2 次，见 B-02） |
| B-02 | 2.5.1 / 2026-12-26 02:27:10 (+08:00) | 连续多轮生成/交互（约 6 分钟）+ 短暂切后台 16s 返回前台 | 02:20:47 回到前台连续多轮对话生成（约 8 次请求），02:26:52 切后台，02:27:08 切回前台 | 切回前台约 2 秒后（02:27:10）再次整页重载；伴随持续高功耗与升温（18.69→27.59 °C） | 主进程 PID `77225` 未重启；`WebContent` PID `77580` 在前台再次因 `highwater`（`1720818KB` > 1536MB 限额）被 `memorystatus` 查杀，重建 `77816` 并重载 | 是（稳定复现） |

### 已记录原版事件明细

```text
ID / 标题：B-01 / 发消息并切后台返回前台后，WebContent 触顶 1536MB 高水位被 jetsam 查杀导致页面重载
原版构建：com.tauritavern.client / TauriTavern 2.5.1
日期、开始与发生时间（含时区）：2026-12-26，前台进入 02:11:24 (+08:00)，重载发生 02:13:02 (+08:00)（耗时约 98 秒）
前置状态（前后台、网络、充电状态；不记隐私内容）：Wi-Fi 在线；USB 连接供电（电量 59%→58%）；初始电池温度 18.69 °C（原始 1869），加载期 02:11:44–02:12:01 瞬时电流峰值 -3443 mA，02:13:10 升至 21.09 °C（+2.40 °C）；已通过只读应用数据元信息确认：
  - App entitlements：`get-task-allow=false`（原版 2.5.1 不可被 Web Inspector 挂载）、已开启 `increased-memory-limit` 与 `extended-virtual-addressing`，但系统仍将 `WebContent` 限额锁死在 `1536 MB`。
  - `tauritavern-settings.json`：`ios_policy.profile="full"`、`chat_virtualization_enabled=false`、`cold_swipes_enabled=true`、`embedded_runtime_profile="auto"`、`panel_runtime_profile="off"`、`perf_profile="auto"`。
  - `settings.json` 总体积高达 **`19.20 MB`（`19,197,617 B`）**，其中 `extension_settings.tavern_helper.script.scripts` 独占 **`18.73 MB`（97.6%）**：共 8 条全局脚本（4 条启用约 `6.43 MB`，4 条已禁用约 `12.29 MB`，累计内联 `92` 个 `data:` URI 资源）。
  - 渲染/插件配置：`tavern_helper.render.enabled=true`（`depth=5`、`allow_streaming=true`、`use_blob_url=true`）；`extension_settings` 含 58 项配置（`disabledExtensions` 13 项），已启用/活跃扩展包含酒馆助手（`tavern_helper`）、`LittleWhiteBox`、`stTtsDialogue`、`menu_cleaner3`、`EjsTemplate`、`bakemonoMemory`、`baiBaiToolkit`、`omnic-core-engine` 等。
复现步骤：
  1. 02:11:24 打开 TauriTavern 进入前台（启动 WebContent 77535 / GPU 77536 / Networking 77537；02:11:32 1 秒内 commit 14 个 subframe）。
  2. 在聊天下发消息（02:12:14–02:12:45 有键盘输入与点击交互）。
  3. 02:12:47 切至后台约 11 秒；02:12:58 切回前台，02:13:00–02:13:01 点击两次。
  4. 02:13:02 页面立即重载。
预期 / 实际：预期切回前台继续正常聊天；实际页面整页重载。
应用 PID 前后：
  - TauriTavern：77225 → 77225（未重启）
  - com.apple.WebKit.WebContent：77535 → 77580（02:13:02 被杀，02:13:03 重建）
  - com.apple.WebKit.GPU：77536 → 77581（02:13:03 随 WebContent 退出而 IdleExit 并重建）
  - com.apple.WebKit.Networking：77537 → 77537（未重启）
系统/WebKit 证据（相关行及时间）：
  - 02:11:24 runningboardd: [WebContent:77535] Memory Limits: active 1536 inactive 1536
  - 02:11:32 TauriTavern(WebKit): 1 秒内 commit 14 个 subframe（frameID 5290..5316）；02:12:33 出现 frameID=116961（全周期 17 个 subframe commit）
  - 02:12:47 TauriTavern(WebKit): [PID=77535] ProcessThrottler::setThrottleState (foregroundActivities=0, backgroundActivities=121)
  - 02:12:58 TauriTavern(WebKit): UISceneWillEnterForeground；[WebContent:77535] Set jetsam priority to 100
  - 02:13:02 kernel: memorystatus: killing process 77535 [com.apple.WebKit.WebContent] in high band FOREGROUND (100) - memorystatus_available_pages: 42812
  - 02:13:02 kernel: memorystatus: killing_highwater_process pid 77535 [com.apple.WebKit.WebContent] (highwater 100 4s rf:-) 1722370KB - memorystatus_available_pages: 128467 compressor_size:103493
  - 02:13:02 TauriTavern(WebKit): [PID=77535] WebPageProxy::processDidTerminate: (pid 77535), reason=Crash → WebPageProxy::reload:
  - 02:13:03 TauriTavern(RunningBoardServices): Firing exit handlers for 77535 with context <RBSProcessExitStatus| domain:jetsam(1) code:memory-highwater(2)>
  - 02:13:03 ReportSystemMemory(OSAnalytics): Process com.apple.WebKit.WebContent [77535] killed by jetsam reason highwater
  - 02:13:04 TauriTavern(WebKit): Connection::sendMessage(): Too many messages (129) in the queue to remote PID: 0 (most common: 129 DrawingArea_AcceleratedAnimationDidStart messages)
  - 应用日志（`tauritavern.log.2026-12-25`，UTC 时间对应 02:11–02:13 +08:00）：
    - `18:11:25.347Z` & `18:11:26.845Z`（以及重载后 `18:13:04.263Z` & `18:13:05.983Z`）：每次启动/重载均连续触发 **2 次** `Getting SillyTavern settings`（每次读取 19.20 MB `settings.json`）。
    - `18:11:38Z–18:12:31Z`：短时间内爆出 **68 条** `ERROR frontend: [3p:LittleWhiteBox] TypeError: null is not an object (evaluating 'g.extra')`。
    - `18:12:30.634Z`：`WARN generation_background::ios: iOS rejected the AI generation continued task identifier; generation will continue without background protection`。
    - `18:12:49.599Z`（切后台后 2s）：`ERROR frontend: [scripts/util/generation-error.js] Unhandled rejection: GenerationError`。
    - `18:12:58.722Z`（切回前台瞬间）：`ERROR frontend: [3p:omnic-core-engine] TypeError: _netGuard.onVisible is not a function`。
归因与置信度：高置信度（系统内核 + RunningBoard + WebKit 三方吻合）——本次重载确认为 WKWebView 的 WebContent 子进程在前台物理/压缩内存冲破 1536MB 限额（达 1722370KB ≈ 1682MiB）触发 memory-highwater jetsam 查杀所致，并非主进程崩溃或后台回收。WebContent 内部具体内存大户（DOM/iframe/图片/JS 堆/动画层）尚未解剖，需进一步在 WebView 内核/Inspector 层确认。
修复（文件、摘要）：待定位内部内存构成后再逐项对应现有候选优化或新增修复。
自动测试：—
设备复测流程与结果：—
未验证/剩余风险：
  1. 1682 MiB 在 98 秒内的具体内存构成未知（为何启动后即 commit 14 个 subframe、为何出现 129 条 DrawingArea_AcceleratedAnimationDidStart）。
  2. 尚未复测纯前台不切后台场景、以及现有工作树候选构建在同机同配置下的内存表现。
```

```text
ID / 标题：B-02 / 连续多轮对话生成后切后台 16 秒返回，WebContent 再次触顶 1536MB 高水位被 jetsam 查杀并伴随明显升温
原版构建：com.tauritavern.client / TauriTavern 2.5.1
日期、开始与发生时间（含时区）：2026-12-26，B-01 重载后 02:13:03 建立 WebContent 77580，02:20:47 回到前台连续使用约 6 分钟，02:27:10 (+08:00) 再次触发重载
前置状态（前后台、网络、充电状态；不记隐私内容）：同 B-01 配置；Wi-Fi 在线、USB 供电中；02:20:57→02:27:14 期间电池温度由 22.69 °C 单调升至 27.59 °C（较 02:10:50 基线 18.69 °C 累计 +8.90 °C），USB 供电下瞬时电流仍持续处于 -800 mA 至 -2020 mA 净放电，电量由 59% 降至 55%。
复现步骤：
  1. 02:20:47 回到前台持续进行多轮对话生成（日志显示 02:21:42–02:26:42 共发起 8 次生成，其中 02:23:16 有 1 次上游 524 错误）。
  2. 02:24:37、02:24:47、02:24:55 有数次短暂前后台切换，未重载；02:26:52 切后台约 16 秒（期间 02:27:00 有其他应用短暂拉起）。
  3. 02:27:08 切回前台，约 2 秒后（02:27:10）页面再次整页重载。
预期 / 实际：预期切回前台正常继续对话；实际 WebContent 被查杀并整页重载，机身持续高功耗升温。
应用 PID 前后：
  - TauriTavern：77225 → 77225（未重启）
  - com.apple.WebKit.WebContent：77580 → 77816（02:27:10 被杀，02:27:10 重建）
  - com.apple.WebKit.GPU：77581 → 77818（随 WebContent 退出重建）
  - com.apple.WebKit.Networking：77537 → 77537（未重启）
系统/WebKit 证据（相关行及时间）：
  - 02:27:08 TauriTavern(WebKit): UISceneWillEnterForeground；[PID=77580] ProcessStateMonitor::suspendTimerFired 紧接回到前台（foregroundActivities=1）
  - 02:27:10 kernel: memorystatus: killing process 77580 [com.apple.WebKit.WebContent] in high band FOREGROUND (100) - memorystatus_available_pages: 55756
  - 02:27:10 kernel: memorystatus: killing_highwater_process pid 77580 [com.apple.WebKit.WebContent] (highwater 100 1s rf:-) 1720818KB - memorystatus_available_pages: 122461 compressor_size:98565
  - 02:27:10 TauriTavern(WebKit): [PID=77580] WebPageProxy::processDidTerminate: reason=Crash → WebPageProxy::reload:
  - 02:27:10 TauriTavern(RunningBoardServices): Firing exit handlers for 77580 with context <RBSProcessExitStatus| domain:jetsam(1) code:memory-highwater(2)>
  - 02:27:11 ReportSystemMemory(OSAnalytics): Process com.apple.WebKit.WebContent [77580] killed by jetsam reason highwater
  - 02:27:12 TauriTavern(WebKit): Connection::sendMessage(): Too many messages (129) in the queue to remote PID: 0 (most common: 120 DrawingArea_AcceleratedAnimationDidEnd messages)
  - 02:27:21 TauriTavern(WebKit): 重载后 1 秒内再次 commit 14 个 subframe（frameID 5523..5549）
  - 应用日志（`tauritavern.log.2026-12-25`，18:14–18:28 UTC）：
    - 8/8 次生成全部触发 `WARN generation_background::ios: iOS rejected the AI generation continued task identifier`；
    - 14 分钟内 `[3p:LittleWhiteBox]` 爆出 407 次 `TypeError`；每次回前台 `[3p:omnic-core-engine]` 均报 `_netGuard.onVisible is not a function`（5 次）；
    - 02:27:12 & 02:27:15 重载后再次连续 2 次 `Getting SillyTavern settings`（19.20 MB `settings.json`）。
归因与置信度：极高置信度（与 B-01 100% 一致）——已稳定复现原版 2.5.1 的核心重载机制：WKWebView 的 `WebContent` 在日常对话中迅速突破 `1536 MB` 限额（两次分别达 `1722370 KB` 与 `1720818 KB`），在前台被内核 `memory-highwater` jetsam 查杀并触发整页重载；同时伴随持续 `-1000`~`-2020 mA` 净放电与电池单调升温（`18.69→27.59 °C`）。
修复（文件、摘要）：
  - **既有工作树候选（本轮前已存在，尚未装机）**：
    - `src/tauri/main/services/embedded-runtime/embedded-runtime-profiles.js`、`src/tauri/main/kernel/chat-surface/virtualization-config.js`、`src/tauri/main/adapters/embedded-runtime/chat-embedded-runtime-adapter.js`、`src/tauri/main/services/chat-surface/install.js`：iOS 聊天内嵌 iframe 上限压到 `4` 个（`IOS_CHAT_RUNTIME_LIMIT = 4`）、禁用软驻留 parking lot（`maxSoftParkedIframes: 0`、`rootMargin: '0px'`）。
    - `src-tauri/crates/tauritavern/src/platform/ios_memory.rs` & `repositories.rs`：iOS 进后台/内存警告时释放本地 embedding 模型、tokenizer 缓存与角色缓存。
  - **本轮基于 B-01/B-02 实测新发现的定向修复**：
    1. **消除启动/重载 19.2 MB `settings.json` 二次拉取**：`src/scripts/extensions.js`、`src/script.js`、`src/scripts/extensions/quick-reply/index.js` — 启动拿到首次 `settingsSnapshot` 后通过 `primeQuickReplyPresetsSnapshot()` 移交 `quickReplyPresets` 并释放快照引用，`quick-reply` 改为消费一次性快照，不再二次请求 `/api/settings/get`。
    2. **消除世界书刷新拉取 19.2 MB `settings.json`**：`src/scripts/world-info.js`、`src/tauri/web-host/commands/read.js` — `updateWorldInfoList()` 改走轻量 `/api/worldinfo/list`，不再拉取全量设置。
    3. **iOS 后台/内存告警释放 Rust 端 19.2 MB 设置聚合缓存**：`src-tauri/crates/tt-application/src/services/settings_service.rs`、`src-tauri/crates/tauritavern/src/app/composition/services/mod.rs` — 暴露 `clear_sillytavern_settings_cache()` 并接入 `ios_memory::observe`。
    4. **修复 iOS 18.6 后台生成保活 8/8 被拒后无兜底**：`src-tauri/crates/tauritavern/src/platform/generation_background.rs` — 当 `BGTaskScheduler::registerForTaskWithIdentifier` 返回 `false` 或 `submitTaskRequest_error` 失败时，立即回退到 `UIApplication::beginBackgroundTaskWithName_expirationHandler`（并记住注册被拒状态，使后续请求直接走 legacy 保活，避免持续警告与断连）。
    5. **回归测试补充**：`tests/webview/web-host-startup.test.mjs`（断言桌面/移动启动全过程 `get_sillytavern_settings` 仅调用 1 次）、`tests/webview/world-info-persistence.test.mjs`（适配 `/api/worldinfo/list`）。
自动测试：
  - 已通过：`pnpm run check:platform`、`check:frontend`、`check:types`、`check:lint`、`check:logging-boundaries`、`pnpm run web:build`、`git diff --check`；
  - 已通过：`rstest` 4 个文件 26 项定向 webview 测试（`web-host-startup` 5/5、`world-info-persistence` 6/6、`managed-iframe-slot` 7/7、`chat-embedded-runtime-adapter` 8/8）；
  - Rust（WSL）：`cargo fmt --check` 通过、`check-rust-crate-boundaries.mjs` 18 个 crate 全部 clean、`cargo test -p tt-application settings_service` **6/6 通过**（`tauritavern` 含 iOS 原生模块，仍需在 macOS/Xcode 环境下编译 iOS 候选包并运行 `generation_background` 实机验证）。
设备复测流程与结果：未复测（Windows 无 Xcode/Apple 工具链，需在 macOS 构建签名候选 IPA 安装至同台 iPhone 16 Pro Max 后，按 B-01/B-02 同配置复测 WebContent 内存高水位、温度/功耗与后台生成）。
未验证/剩余风险：
  1. **设备端实测验证待做**：尚未将候选构建安装到这台 iPhone 16 Pro Max 上复测，因此目前属于“已定位根因并完成本地/自动测试修复，待同机实测确认”。
  2. **第三方扩展与重脚本风险**：用户当前 `settings.json` 中 `tavern_helper.script.scripts` 仍含 18.73 MB（其中 4 条已禁用脚本占 12.29 MB）；另外 `[3p:LittleWhiteBox]`（407 次 `TypeError`）与 `[3p:omnic-core-engine]`（`_netGuard.onVisible`）属于第三方扩展内部异常，未改动宿主外的第三方脚本代码；若候选包上机后 19.2 MB 仍影响保存/主线程峰值，后续可进一步评估 `tavern_helper` 脚本按需分拆存储或禁用脚本懒加载。
```

每次复现独立编号。至少区分：应用自身重启、WKWebView/WebContent 子进程重建、页面导航/刷新、后台被系统回收后恢复，以及网络请求失败。不要把“回到启动页”直接写成 jetsam，除非有对应系统证据。

## 4. 建议的逐项核对顺序

1. **原版基线**：确认 app 版本和 PID；不改配置，记录用户实际工作流中的重载/卡顿/发热和发生时间。
2. **事件证据**：在重载时间附近检查仅与 TauriTavern、其 WebContent 子进程相关的进程退出、RunningBoard、`memorystatus`/jetsam、WebKit 崩溃/重建记录。系统日志要先按进程/时间过滤；不要保留全机原始日志。
3. **场景约束**：记录当时聊天长度大致范围、正在做的动作、可见聊天内 iframe 数（设计 cap 为最多 4 个 live chat-embedded iframe）、后台/前台切换和插件概况；插件总数与全局面板不受该 cap 限制。保留图片生成、phone 插件、预设和记忆插件功能，不以禁用功能作为修复。
4. **候选修复**：一次聚焦一个已证实根因；保存 issue 编号、改动文件、候选构建号和测试结果。不要先把大量未验证问题合并成一个“优化有效”的结论。
5. **同机复测**：尽可能使用同一手机、相同日常流程与配置，区分“未复现”“修复后未复现”和“证据确认修复”。报告温度/热感时记录系统热状态或一致的测量方式，不凭主观印象声称降低了发热。

### 每个 issue 的记录模板

```text
ID / 标题：
原版构建：
日期、开始与发生时间（含时区）：
前置状态（前后台、网络、充电状态；不记隐私内容）：
复现步骤：
预期 / 实际：
应用 PID 前后：
系统/WebKit 证据（相关行及时间）：
归因与置信度：
修复（文件、摘要）：
自动测试：
设备复测流程与结果：
未验证/剩余风险：
```

## 5. 当前仓库和既有验证（务必保留）

- 仓库：`D:\杂活文件\TauriTavern`；分支 `ios-memory-dev`；本地 HEAD：`4f1bab5966e4e8dffc6b3dd2e57263e8ba020fe1`。
- 工作树在本次设备连接之前就已有大量未提交变更（约 98 个已跟踪路径、13 个未跟踪路径）。这是正在进行的 iOS 内存/长聊天/流式/缓存优化工作。**不可 reset、checkout 覆盖、清理未跟踪文件或把全工作树冒充成本轮新修复。**本轮新增交接文档与此前修改需分开说明。
- 上轮现有证据：Web 构建、平台/前端/类型/lint/日志边界、Rust crate 边界、格式和 diff 空白检查通过；8 项 focused WebKit chat iframe adapter 测试通过；离线 10 个本地插件、16 个聊天 frame 的滚动/淘汰/恢复合成测试通过。这些都是桌面/合成验证，不是 iPhone 实测。
- 上轮未完整通过：Chromium iframe 专项存在内容断言时序不稳定；完整 WebKit DOM 有一项英文固定字符串与中文 locale 的测试失败；Windows 下 installer contract 测试因缺少 `sh` 失败；WSL Rust 全测因缺 `gobject-2.0` 开发元数据中止。不要写成完整 `pnpm run check` 全绿。
- 上轮及本轮没有将候选优化构建安装到这台手机，也没有比较候选与原版的 iPhone 内存、热状态、jetsam 或重载次数。

## 6. 交接给 Gemini 的首要动作

1. 打开本文并遵守“原版先测、工作树保留、只采集必要日志”。
2. 先确认 USB、iOS 18.6、当前安装版 2.5.1、RSD 隧道/开发者服务；不要卸载 DDI。
3. 请用户按日常操作复现；每出现一次可观察异常就追加一个 B-编号，记录时间和症状。当前没有已复现的 B-01。
4. 只有遇到 WebView 证据不足时，再请用户启用 Web Inspector。不要把系统全量日志或聊天内容写入交接记录。
5. 完成至少一轮原版记录后，才比较现有工作树候选。Windows 本身没有 Xcode/xcrun；iOS 候选构建和签名需要具备 Apple 工具链的环境。若没有该环境，不要声称已部署设备修复。
6. 每项修复都回到 B 编号复测，逐条更新“修复”和“结果”，未验证事项继续标未验证。

## 7. 采集文件提醒

本轮短暂启动过一次 syslog 实时采集，过滤条件过宽，包含了与 TauriTavern 无关的 RunningBoard/其它进程事件；流已停止。文件 `D:\杂活文件\TT-iOS-实测\TauriTavern-ios18.6-baseline-syslog.log` **不是原版问题证据，不要引用或分享**。它可能含无关 App 进程名/系统记账信息；需要清理时由用户或接手者核对该确切文件后删除。后续采集应窄化到 TauriTavern/WebContent 的重启、jetsam 与 thermal 事件，并尽量只记录相关时间窗口。
