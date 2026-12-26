# TauriTavern · iOS 18.6 第二轮深度优化方向与交接文档

**最新接手入口为 [Gemini 第二轮真机实测交接](./GEMINI_IOS_ROUND2_DEVICE_TEST_HANDOVER.md)，并附有[可复制提示词](./GEMINI_IOS_ROUND2_DEVICE_TEST_PROMPT.md)。第二轮候选代码为 `af96dfddc83a56c3561351bf9d8be883dd946df9`，第二轮 IPA 尚未生成，真机验收尚未开始。后文第一轮与早期第二轮记录按历史时点阅读。**

> **第一轮历史状态（2026-12-26 UTC+08:00）**：第一轮候选包（`ios-memory-dev` 提交 `20e52e7`，Codemagic Build #2）已签名装机并在同台 iPhone 16 Pro Max（iOS 18.6）完成 17.5 分钟、1982 条连续样本的同配置对照实测。第一轮优化已实证压低发送/切后台峰值并修复后台保活被拒，但 `WebContent` 常驻仍高达 `1270–1331 MiB`、聊天静置 CPU 仍达 `32–38%`（GPU `23–37%`）、插线持续升温至 `32.89 °C`。这些记录用于第二轮复测参照，需另记本次设备与运行构建状态。

相关文档：
- [第一轮 WDA 原版基线与候选 20e52e7 复测验收表](./IOS_MEMORY_WDA_BASELINE_HANDOVER.md)
- [原版 B-01 / B-02 系统高水位查杀与第一轮修复明细](./IOS_MEMORY_DEVICE_HANDOVER.md)
- 本地脱敏数据目录（不提交 Git）：`D:\杂活文件\TT-iOS-实测\live-186`（原版 3161 样本）、`D:\杂活文件\TT-iOS-实测\candidate-20e52e7`（候选 `20e52e7` 1982 样本）

---

## 1. 已验证事实与硬约束（接手必读）

### 1.1 iOS 18.6 内核硬约束
- 主 App 进程（`TauriTavern`）已开启 `increased-memory-limit` 与 `extended-virtual-addressing`，实测常驻 `275–336 MiB`，从未崩溃。
- **真正导致重载的瓶颈是 `com.apple.WebKit.WebContent` 子进程**：iOS 18.6 对其锁定 **`1536 MiB`（1.5 GB）** 高水位硬上限（RunningBoard `active 1536 inactive 1536`）。非越狱 iOS 无法通过代码或 entitlements 抬高 `WebContent` 限额，**唯一治本路线是将 `WebContent` 稳态与操作峰值稳定压回 `1536 MiB` 安全线以下**（建议目标：首页 `< 450 MiB`，打开真实聊天稳态 `< 900 MiB`，发送与叠加面板瞬峰 `< 1150 MiB`）。

### 1.2 第一轮（`20e52e7`）已实证成果 vs 剩余风险

| 维度 | 原版 2.5.1 | 第一轮候选 `20e52e7` | 判定 |
|---|---:|---:|---|
| 启动读取 19.2 MB `settings.json` | 连续 2 次 | **1 次**（打开世界信息后仍为 1 次） | 已实证修复 |
| iOS 18.6 生成后台保活 | 7–8 次被拒无保护 + 1 次 `GenerationError` | 首轮 **1 次**日志提示回退 `legacy background protection`，后续静默兜底；**0 次** `GenerationError`；两轮回复完整落盘 | 已实证修复 |
| 两轮真实发送 +10s 峰值 | `1531.9` / `1539.3 MiB` | **`1491.2`** / **`1374.0 MiB`**（`-40.7` / `-165.3 MiB`） | 明显改善，未越 1536 线 |
| 切后台返回 +17s 峰值（13s / 16s / 11s 生成中） | `1433.1` / `1352.1` / `1355.0 MiB` | **`1304.5`** / **`1282.5`** / **`1399.5 MiB`**（生成中 CPU 97.7% 存活） | 明显改善，全程 1982 样本零重载 |
| 聊天内常驻中位数 | `1345.1–1355.1 MiB` | **`1270.8–1327.7 MiB`** | **依然偏高**（距 1536 线仅剩 ~200 MiB 缓冲） |
| 聊天内叠加打开“世界信息”面板 | 未在聊天内叠加测 | 瞬峰 **`1557.7 MiB`**（触发 1 条 `exceeded mem`，未查杀，关闭回落至 `1317.4 MiB`） | **高风险剩余项** |
| 静置 CPU / GPU / 温升 | B-02：`18.69 → 27.59 °C` | 聊天静置 WebContent CPU **`32–38%`**、GPU **`23–37%`**；插线温度 `28.79 → 32.89 °C`、电流 `-1877 ~ +414 mA` | **高功耗发热未解决** |
| 第三方插件报错 | `LittleWhiteBox` 613、`omnic-core-engine` 4 | `LittleWhiteBox` 546、`omnic-core-engine` 3 | 未处理（高 CPU 时段与 `LittleWhiteBox` 报错风暴重合） |
| 纯首页 66s 静置、首页→打开聊天增量、B-02 6 分钟 8 轮压测 | 首页 `804.7 MiB`，打开聊天 `+504.7 MiB`，B-02 触发高水位查杀 | 本轮起始即在聊天内且第三方菜单插件改写关闭聊天入口，未覆盖上述三项 | **未验证**（第二轮需补测） |

### 1.3 铁律约束
1. **不砍功能**：必须完整保留生图、手机插件、酒馆助手（`tavern_helper`）、记忆插件、预设、世界书、Quick Reply 等全部功能，禁止以“默认禁用插件/降级功能”当作修复。
2. **隐私与合规**：严禁在文档、提交记录或回复中写入设备 UDID、聊天正文、角色名、世界书私有标题、API Key 或全机原始 syslog。
3. **保护工作树与设备状态**：`D:\杂活文件\TauriTavern` 位于分支 `ios-memory-dev`（已配置 `fork` 指向 `wynx1123/TauriTavern`，`user.name = WynxWorks`），严禁 `git reset --hard` 或丢弃已有改动；严禁卸载/重挂 DDI、擅自运行 `ios install` / `ios kill` / `ios memlimitoff` 或擅自发送真实聊天消息（发消息前必须经用户确认）。

---

## 2. 第二轮深度优化方向（按优先级与收益排序）

### 方向一（P0 · 先解剖再动刀）：用可观测手段剖开 `WebContent` 1300 MiB 构成
> 当前只知道“首页 `804.7 MiB` + 打开聊天 `+504.7 MiB` + 叠加世界信息 `+185 MiB`”，但**尚无 WebKit 内部对象占比证据**（JS 堆 vs DOM 节点 vs 解码图片/Canvas vs 子 iframe/JSContext vs CSS 合成层）。严禁盲猜优化。

- **优先动作**：
  1. 在 **桌面 WebKit / Playwright WebKit 复现环境**（利用 `D:\杂活文件\TT-iOS-实测` 既有脚本与脱敏构造负载，如 19.2 MB `settings.json` + 119 条 6.8 MB 聊天 + 14 个子 iframe）先做定量内存剖面（Heap / DOM / Image / Subframe）。
  2. 若需真机 WebKit Inspector 剖面，需先征得用户同意：在测试副本（或开启 `get-task-allow=true` 的开发签名）上连接 Safari Web Inspector 查看真实 JS Heap / Page / Layers / Subframes 分布（不修改原生产容器）。
- **产出要求**：把 `804.7 MiB`（首页）和 `+504.7 MiB`（开聊天）拆解为可验证的子项占比，再按占比最大项落地代码修复。

---

### 方向二（P0 · 内存大头）：攻克首页 `804.7 MiB` 与 19.2 MB `settings.json` 常驻膨胀
- **已掌握线索**：
  - 用户 `settings.json` 达 `19.20 MB`，其中 `extension_settings.tavern_helper.script.scripts` 占 `18.73 MB`（4 条启用 `6.43 MB` + **4 条已禁用 `12.29 MB`**，含 **92 个内联 `data:` URI**）。
  - 启动/重载后 1 秒内同时 commit **14 个 subframe**（`isMainFrame=0`），说明除聊天内 iframe 外，全局/扩展/后台常驻 iframe 数量很多。
- **核心排查与优化点**：
  1. **已禁用脚本/大型扩展配置按需加载**：评估在 Rust 设置服务（`src-tauri/crates/tt-application/src/services/settings_service.rs`）与前端启动路径（`src/script.js`、`src/scripts/extensions.js`）对超大非活跃脚本或内联 `data:` 资源做按需引用/延迟水合，避免 `12.29 MB` 已禁用脚本及其 JSON 拷贝长期驻留 JS 堆。
  2. **内联 `data:` 资源转本地协议 URL**：把 `data:image/...` / 大段 base64 落盘或映射为 Tauri 本地协议/对象 URL（并按生命周期释放），消除 Base64 字符串 + 解码位图 + 多份对象克隆的 3–5 倍内存放大。
  3. **审查启动期 14 个并发 subframe 来源**：逐个确认哪些是必要扩展运行时、哪些是隐身/未打开面板预创建的 iframe，对未打开面板的 iframe 做延迟挂载或卸载回收。

---

### 方向三（P0 · 聊天内 `+504.7 MiB` 核心主战场）：聊天虚拟化、离屏图片与 iframe 回收
- **已掌握线索**：
  - 用户当前 `tauritavern-settings.json` 中 **`chat_virtualization_enabled = false`**、**`panel_runtime_profile = "off"`**、`cold_swipes_enabled = true`。
  - 6.80 MB 聊天（119 条记录）在未虚拟化下全部 DOM + 图片 + 附件/扩展卡片一次性挂载，直接吃掉 **`+504.7 MiB`**。
  - 第一轮虽已将 iOS 聊天可回收 iframe 预算压至 `IOS_CHAT_RUNTIME_LIMIT = 4` 并关闭软驻留（`maxSoftParkedIframes: 0`），但仅压低稳态约 `27–84 MiB`，说明大头在**非 iframe 的全量聊天 DOM、解码图片位图、或未被适配器接管的 iframe/脚本**。
- **关键代码入口**：
  - `src/tauri/main/services/chat-surface/chat-virtualization-state.js`
  - `src/tauri/main/kernel/chat-surface/virtualization-config.js`
  - `src/tauri/main/services/chat-surface/install.js`
  - `src/tauri/main/services/embedded-runtime/embedded-runtime-profiles.js`
  - `src/tauri/main/adapters/embedded-runtime/chat-embedded-runtime-adapter.js`
- **核心排查与优化点**：
  1. **验证并打磨 iOS 聊天虚拟化（`chat_virtualization_enabled`）**：先实测在当前日常插件（生图、手机插件、酒馆助手、记忆插件）下开启聊天虚拟化是否会导致插件错位/状态丢失；针对发现的兼容问题做定点适配，让 iOS 默认可安全启用虚拟化（同时保留完整历史滚动与卡片恢复）。
  2. **离屏消息图片/媒体位图回收**：对离开视口一定距离的消息图片（含 `blob:` / `data:` / 角色立绘 / 生成图），释放解码位图或替换占位高度（`content-visibility` / 卸载 `src` 仅保留可恢复元数据），滚回视口时无缝恢复。
  3. **检查 `chat` 数组与 `swipes` 内存驻留**：确认 `cold_swipes_enabled=true` 在当前 6.80 MB 聊天（`swipes` 2.20 MB、`mes` 2.16 MB）中是否真正生效，避免未选中 swipe 全量留在前端 JS 内存。

---

### 方向四（P1 · 消除叠加面板 `1557.7 MiB` 尖峰）：面板运行时回收（`panel_runtime_profile`）与世界书渲染瘦身
- **已掌握线索**：
  - 在已打开聊天（`1372.9 MiB`）的基础上点开“世界信息”面板，瞬间冲到 **`1557.7 MiB`**（`+184.8 MiB`，触发系统 `exceeded mem`），关闭后回落到 `1317.4 MiB`；点开扩展 `+125 MiB`、AI 响应配置 `+106 MiB`、角色管理 `+92 MiB`。
  - 当前配置 `panel_runtime_profile = "off"`，所有顶部抽屉 DOM 在首次打开后常驻页面。
- **关键代码入口**：
  - `src/tauri/main/services/panel-runtime/panel-runtime-profiles.js`
  - `src/tauri/main/adapters/panel-runtime/top-settings-panel-parking.js`
  - `src/scripts/world-info.js`
- **核心排查与优化点**：
  1. 评估在 iOS 上启用安全的 `panel_runtime_profile`（关闭面板后真正卸载/冷回收非活跃抽屉 DOM，而非仅 `display: none` 驻留），并在不破坏第三方扩展 DOM 挂钩的前提下验证兼容性。
  2. 审查 `世界信息` 面板打开时为何暴涨 `~185 MiB`（是否一次性全量渲染所有世界书条目/DOM 表单控件或触发了重排与整本 JSON 深拷贝），引入分页/虚拟列表或按需展开条目 DOM。

---

### 方向五（P1 · 降发热与降功耗）：定位聊天静置 `32–38%` WebContent CPU + `23–37%` GPU CPU 元凶
- **已掌握线索**：
  - 聊天静置不做任何操作时，`WebContent` CPU 持续 **`32–38%`**、`GPU` 持续 **`23–37%`**，插线状态下电池仍净放电 `-1250 ~ -1877 mA`，机身温度升至 `32.89 °C`。
  - 原版日志记录了 **`129` 条 `DrawingArea_AcceleratedAnimationDidStart/End`** 队列溢出；Info.plist 开启了 `CADisableMinimumFrameDurationOnPhone = true` 且 Rust 启动日志输出 `WKWebView native display refresh rate enabled`（120Hz ProMotion 全速驱动）。
  - 生成中后段 WebContent CPU 飙至 **`100%+`**，与 `[3p:LittleWhiteBox]` 短时间爆发 **546–613 次 `TypeError: null is not an object (evaluating 'g.extra')`** 高度重合。
- **关键代码入口**：
  - `src-tauri/crates/tauritavern/src/infrastructure/apple_webview_refresh_rate.rs`
  - `src-tauri/crates/tauritavern/src/infrastructure/ios_webview.rs`
  - 前端流式渲染调度、CSS `backdrop-filter` / 无限动画 / `requestAnimationFrame` 轮询
- **核心排查与优化点**：
  1. **抓取静置 35% CPU + 30% GPU 的火焰图/定时器源头**：查明是哪个 CSS 无限动画 / `backdrop-filter` 合成层 / `setInterval` / `MutationObserver` / `requestAnimationFrame` 在静置时持续驱动 120Hz 合成。
  2. **iOS 120Hz 刷新率按需降频**：检查 `apple_webview_refresh_rate.rs` 与页面空闲状态，评估在无滚动/无流式输出时避免无意义的 120fps 重绘。
  3. **止血第三方插件异常风暴（不改用户私密插件源码）**：排查宿主侧事件派发 / 聊天对象传参为何导致 `LittleWhiteBox` 读到 `g == null`（546 次报错）以及回前台时 `omnic-core-engine` 触发 `_netGuard.onVisible`，核实是否为宿主兼容层事件载荷差异，并在不破坏插件逻辑的前提下做防御或节流。

---

## 3. 工程与构建快速参考（Codemagic + 真机复测）

### 3.1 云端免费编译链路（已跑通，增量极快）
- **Fork 仓库**：`https://github.com/wynx1123/TauriTavern`（本地 remote 名 `fork`，分支 `ios-memory-dev`，本地 git 身份 `WynxWorks`）。
- **CI 配置**：`codemagic.yaml`（`Mac mini M2`，Xcode 27.2，已配置 `~/.cargo` 和 `src-tauri/target` 缓存；首次冷编译 15 分钟，**第二轮起增量编译预计 2–4 分钟**）。
- **构建原理**：预编译 `libtauritavern_lib.a` 复制为 `Externals/arm64/release/libapp.a`，同步 `default/` 与 `src/scripts/templates/` 到 `gen/apple/assets/`，通过 `TAURITAVERN_SKIP_RUST_XCODE_SCRIPT=1` 走无签名 `xcodebuild archive`，产出 `dist-ios/TauriTavern-ios-memory-dev-<sha>-unsigned.ipa`。
- **注意**：GitHub Actions 免费 macOS runner 在该账号下长期排队无法获取机器，**直接用 Codemagic**（App ID `6b2ebfc656097aa972421be5`）构建并下载产物。

### 3.2 真机对照复测标准流程（每次出新包必须遵守）
1. **新建独立目录**：如 `D:\杂活文件\TT-iOS-实测\candidate-<shortsha>\`，严禁覆盖 `live-186` 或 `candidate-20e52e7`。
2. **复用已验证的采集脚本模板**：参考 `D:\杂活文件\TT-iOS-实测\candidate-20e52e7\` 中的 `record_cand.py`（调用 `live-186\meter.exe sysmontap`）、`signals_cand.py`（窄过滤 syslog）、`battery_cand.py`（每 10s 记录 `ios batteryregistry`）、`analyze_cand.py` / `report_phase2.py`。
3. **WDA 转发**：按需启动回环转发 `D:\杂活文件\TT-iOS-实测\live-186\ios-probe.exe forward 18100 8100`，优先使用轻量 `predicate string`（避免全树 `/source` 超时），测试完立刻停掉采集脚本与 18100 转发，**保留用户原有 WDA 与隧道**。
4. **必补未验证项**：
   - 冷启（或回首页）→ **首页 66s 静置中位数**（对比原版 `804.7 MiB`）
   - 首页依次开关 6 面板 → **重开同一聊天精确增量**（对比原版 `+504.7 MiB`）
   - 经用户确认后执行两轮真实发送 + 13s / 16s / 生成中 11s 切后台 + **聊天内叠加打开“世界信息”面板**（验证不再触碰 `1536 MiB`）
   - 经用户确认后补跑 **B-02 6 分钟多轮连续生成 + 切后台 16s 返回** 压测与电池温升对照。

### 3.3 待确认清理的旧临时文件
- `D:\杂活文件\TT-iOS-实测\TauriTavern-ios18.6-baseline-syslog.log`（早期过宽 syslog 抓包，不属于基线证据，核实后可删除）。

## 第二轮执行状态（2026-12-26）

本轮完成三项功能保留型优化、固定输入的桌面 WebKit 前后剖面和完整前端自动回归。详细指标与醒来后的真机清单见 [IOS_MEMORY_ROUND2_MORNING_REPORT.md](IOS_MEMORY_ROUND2_MORNING_REPORT.md)。

功能提交包括 cd2847a201a1813db2fd43df0e5b640e913b0cc2、e2e1a66c829e4ebf95a5292bf177ba2321d0894c 和 d440f4a10aaaf32096b23345339690f5af8d2906。额外提交补齐离线剖面、类型修正和 WebKit 本地化测试。

同场景首页 JS 堆下降 11.655 MiB，聊天 JS 堆下降 13.025 MiB，Quick Reply 静置 rAF 从 64.625 次/秒降到 0。聊天阶段 WebKit 进程工作集复测上升，图片内存估算不代表真实分配，因此聊天物理内存仍未证明下降。后续新增 iOS 世界信息单页 100 条上限，当前剖面 1000 条设置渲染 60,924 个节点，旧累计压力页为 98,726 个节点。旧累计基线包含前轮源差异，不能把全部差值归因分页。没有修改 panel_runtime_profile。

上一执行阶段的 Rstest Chromium 和 WebKit 各为 102 个文件、473/473 通过。Node contract tests 352 通过、2 跳过。WSL Rust 格式、边界检查和 workspace tests 均成功退出。旧稿的 Rust 精确计数日志当前不可复核，本次交接不重复保证该数字。

Codemagic 任务空间处于登出状态，已干净关闭。未触发构建，第二轮 IPA 未生成。此前三份交接文档中的其他本地改动均保留。

醒来后先恢复 Codemagic 登录并生成未签名 IPA，再完成 IPA 校验、签名覆盖安装、纯首页 66 秒、首页到聊天增量、叠开世界信息峰值及 B-02 六分钟复测。真机复测期间继续遵守不发送真实聊天消息的边界。

## 继续会话验证（2026-12-26）

- 新增 iOS 世界书单页上限为 100 条，桌面端配置保持原有 1000 条选项。世界书条目仍可通过分页、筛选、编辑、排序和打开条目访问。
- 新增事件监听器重复错误限流，保留首个完整诊断并按签名汇总后续重复错误，不会阻断其他监听器。
- 新增回归：事件错误边界和世界书分页 WebView 测试通过。完整 Chromium/WebKit 均为 102 个文件、473/473。
- 上一执行会话的完整 Rust workspace tests 成功退出，WSL 测试依赖已安装在 Ubuntu 环境中。旧稿精确计数的完整日志当前不可复核，最新交接不重复保证该数字。本次仅整理文档，未重跑门禁。
- 当前离线分页剖面：`D:\杂活文件\TT-iOS-实测\round2-offline-20261226\world-info-page-current.json`。1000 条设置在 iOS 上渲染 100 条页，DOM 60,924 个节点；旧 1000 条压力页为 98,726 个节点。
