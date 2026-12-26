# TauriTavern iOS 18.6 第二轮晨间交付报告

**真机接手请从 [Gemini 第二轮真机实测交接](./GEMINI_IOS_ROUND2_DEVICE_TEST_HANDOVER.md) 开始，使用[配套提示词](./GEMINI_IOS_ROUND2_DEVICE_TEST_PROMPT.md)。当前候选代码为 `af96dfddc83a56c3561351bf9d8be883dd946df9`。本报告的桌面剖面与既有自动化结果均不代表第二轮已经装机验收。**

日期为 2026-12-26。当前交付为部分完成，未签名 IPA 和真机验收尚未完成。代码回归与本机 Rust 环境复核已在继续会话中补齐。

## 执行摘要

- 已完成三项功能保留型改动，新增离线 WebKit 剖面脚本，并提交到 `ios-memory-dev`。
- 相同脱敏输入的桌面 WebKit 配对剖面已完成。首页 JS 堆、聊天 JS 堆、世界信息阶段 JS 堆和 Quick Reply 静置 rAF 均有下降。
- 聊天阶段的 WebKit 进程工作集在复测中上升。图片像素量是按尺寸推算，不能当作真实分配量。因此聊天物理内存下降尚未证实。
- 继续会话新增 iOS 世界书分页上限回归。保留 1000 条条目可访问，将单页编辑 DOM 限制为 100 条，分页与编辑、排序、筛选、焦点和扩展事件均通过。
- Codemagic 任务空间显示登录页。未尝试猜测凭据，未触发云构建，未生成或下载 IPA。
- 没有连接或操作 iPhone，没有发送真实消息，没有触碰私密扩展文件，也没有使用 GitHub Actions。

## 改动与提交

| 范围 | 改动文件 | 提交 | 结果 |
| --- | --- | --- | --- |
| 大型禁用脚本 | `src/lib-bundle-core.js`、`src/lib.js`、`src/script.js`、`src/scripts/tauri/setting/settings-disabled-script-content.js`、`tests/webview/settings-disabled-script-content.test.mjs` | `cd2847a201a1813db2fd43df0e5b640e913b0cc2` | 延迟读取大型禁用脚本内容。序列化、启用、编辑和恢复测试通过。属性反射描述符变为 accessor，测试覆盖了常规读取、枚举、JSON 和 `structuredClone`。 |
| 聊天图片 | `src/tauri/main/services/chat-surface/install.js`、`src/tauri/main/services/chat-surface/offscreen-images.js`、`tests/webview/offscreen-chat-images.test.mjs` | `e2e1a66c829e4ebf95a5292bf177ba2321d0894c` | 远离视口时移除图片源，保留节点与布局，滚回时恢复。没有移除聊天 DOM。 |
| Quick Reply 与 iOS 刷新 | `src-tauri/crates/tauritavern/src/infrastructure/apple_webview_refresh_rate.rs`、`src-tauri/crates/tauritavern/src/infrastructure/ios_webview.rs`、`src/scripts/extensions/quick-reply/src/QuickReply.js`、`tests/webview/quick-reply-editor.test.mjs` | `d440f4a10aaaf32096b23345339690f5af8d2906` | 降低编辑器闲置语法刷新，并请求 iOS WKWebView 接近 60 FPS。实际 iPhone 刷新率和功耗仍需真机确认。 |
| 图片类型修正 | `src/tauri/main/services/chat-surface/offscreen-images.js` | `05b386304bbd4ab73d7fbf3089a95ba8b2d87c3e` | 修正严格类型检查中的 `Element` 与 `HTMLImageElement` 区分。 |
| 离线剖面 | `tests/perf/ios-memory-round2.mjs` | `4651f24b1a802395e20780faeaaa05f6780c3eb8` | 生成固定脱敏场景，只访问本地夹具或拦截请求，并检查滚入视口后的图片源恢复。 |
| WebKit 本地化回归 | `tests/webview/web-host-session.test.mjs` | `eb93f0ca4518e05bd80c09b3dad6f8a2b97c1e8f` | API 错误标记测试改为接受本地化标记并验证错误消息，修复 WebKit 环境语言导致的脆弱断言。 |

提交 `af96dfddc83a56c3561351bf9d8be883dd946df9` 新增 iOS 世界信息单页 100 条上限和事件重复错误日志限流，并包含分页、编辑、排序、筛选、定位、焦点及事件派发回归。世界信息默认页数仍为 25，桌面页数选项保留。没有移除全部条目、卸载可编辑行或强制改变 `panel_runtime_profile`。日志限流不会停止失败监听器的执行，不能据日志数减少判定第三方异常根因已修复。

## 离线 WebKit 对照

剖面运行在 Windows 桌面 Playwright WebKit。Inspector 用于 JS 堆和页面内存分类，Windows 进程工作集与 CPU 另行采样。场景输入在前后两份结果中完全一致。

| 阶段与指标 | 优化前 | 优化后 | 变化 |
| --- | ---: | ---: | ---: |
| 首页 JS 堆 | 103.374 MiB | 91.719 MiB | -11.655 MiB |
| 首页 Inspector 页面内存中位数 | 615.223 MiB | 599.789 MiB | -15.434 MiB |
| 首页 WebKit WebProcess 工作集 | 420.55 MiB | 412.94 MiB | -7.61 MiB |
| 聊天 JS 堆 | 104.990 MiB | 91.965 MiB | -13.025 MiB |
| 聊天 Inspector 页面内存中位数 | 965.188 MiB | 1158.926 MiB | +193.738 MiB |
| 聊天 WebProcess 工作集 | 789.65 MiB | 1004.31 MiB | +214.66 MiB |
| 聊天阶段保持加载的图片 | 242 | 3 | -239 张 |
| 图片像素尺寸估算 | 481.62 MiB | 5.50 MiB | -476.12 MiB |
| 世界信息阶段 JS 堆 | 115.303 MiB | 103.355 MiB | -11.948 MiB |
| 世界信息阶段 Inspector 页面内存中位数 | 1155.195 MiB | 1093.094 MiB | -62.101 MiB |
| 世界信息阶段 DOM 节点 | 98,726 | 98,726 | 无变化 |
| Quick Reply 静置 rAF | 64.625 次/秒 | 0 次/秒 | -100% |
| Quick Reply 静置 WebProcess CPU | 6.243% | 0.780% | -87.5% |
| Quick Reply 静置 GPU Process CPU | 0.390% | 0.000% | 本次采样下降 |

图片像素尺寸估算使用 `naturalWidth × naturalHeight × 4`，不是 WebKit 实际分配读数。聊天阶段两种实际内存采样都上升，所以不把图片估算描述成已释放的物理内存。世界信息阶段总内存有所下降，但 DOM 数相同，收益主要来自同一聊天阶段的图片资源回收与堆差异，不能归因于面板行卸载。

同一场景输入为 settings 19,368,392 字节，禁用脚本 12,290,000 字节，内联 data URI 92 个，120 条聊天共 7,048,577 字节，世界信息 1000 条，启动后 14 个 iframe。前后 settings 与 chat digest 一致。恢复检查确认 120 条记录、首条消息和滚入视口后的图片源均保留，脚本内容恢复后为 18,720,000 字节。两份完整剖面在以下路径。

- `D:\杂活文件\TT-iOS-实测\round2-offline-20261226\baseline-verified.json`
- `D:\杂活文件\TT-iOS-实测\round2-offline-20261226\optimized-verified.json`

这组数据不能替代 iOS 18.6 实机功耗或 WebKit 页面峰值测量。当前剖面默认 `cold_swipes_enabled=false`，并使用 Web Host 夹具，没有执行原生冷 swipe 文件读取。因此冷 swipe 的原生路径只验证正确性，未量化节省量。92 个 data URI 与 14 个 iframe 在本轮保持原样。

## 自动化门禁

- `pnpm run check:platform`、`check:frontend`、`check:types`、`check:lint`、`check:logging-boundaries` 和 `pnpm run web:build` 均通过。
- 继续会话的完整 Rstest Chromium 回归为 102 个文件、473/473 通过。完整 WebKit 回归为 102 个文件、473/473 通过。新增事件错误边界和世界书分页回归均包含在内。
- `pnpm run test:perf` 通过。Node contract tests 为 352 通过、0 失败、2 跳过。`node --test tests/cold-swipes.test.mjs` 为 3/3 通过。
- 上一执行会话记录 WSL `cargo fmt --check`、Rust crate 边界检查和完整 workspace Rust tests 均成功退出。旧稿 Rust 精确总数的完整计数日志当前不可复核，此处不重复保证该数字。本次文档整理未重跑这些门禁。
- 为解除原先环境阻塞，在 WSL Ubuntu 安装了 `libglib2.0-dev`、`libgtk-3-dev` 和 `libwebkit2gtk-4.1-dev`。这些是本机测试依赖，不是项目源文件。
- `pnpm test` 顶层包装在含中文的工作目录中，Node `--run` 仍未找到 package.json，因此使用组成命令直接运行。合同测试通过前将 Git `usr/bin` 加入进程 PATH，以提供 `sh`。

## 继续会话新增的世界书分页证据

当前工作树新增 `src/scripts/pagination.js` 的可选页数上限、iOS 世界书编辑器的 100 条单页上限，以及对应的事件错误边界和分页回归测试。桌面端仍保留 1000 条页数选项。

- 回归文件：`tests/webview/eventemitter-error-boundary.test.mjs`、`tests/webview/world-info-pagination.test.mjs`。
- 候选路径剖面为 `D:\杂活文件\TT-iOS-实测\round2-offline-20261226\world-info-page-current.json`。其中 iOS 25 条默认页的 DOM 为 57,774 个节点，1000 条设置被限制为 100 条页后为 60,924 个节点。该文件使用短窗口，只作为功能与渲染规模证据。
- `world-info-cumulative-baseline-older-src.json` 与 `world-info-p1-optimized.json` 分别记录世界书阶段 98,726 / 60,924 个节点、JS 堆 112.986 / 93.228 MiB、Inspector 页面内存中位数 1153.172 / 942.996 MiB。前者的源快照早于第二轮多项优化，因此这些数值是累计差异，不能全部归因于分页。精确当前提交快照的独立对照未跑通，不能把它写成分页净收益。
- JSON 的 `head` 记录运行时 Git HEAD，`sourceRoot` 可指向独立快照或当时未提交的工作树，二者需要一起解释。不得仅用 `head` 字段证明被测代码版本。
- 120 条聊天记录、首条消息、滚动恢复图片和 18,720,000 字节脚本内容均通过恢复检查。当前数据仍是 Windows 桌面 Playwright WebKit 夹具，不能替代 iPhone 18.6 实测。

## Codemagic 与 IPA

既有 ego-browser 任务空间打开的是 Codemagic 登录页，之后已调用 `task.finish({ keep: [] })` 关闭。没有凭据或验证码可用，因此未触发工作流。

- 应用：`6b2ebfc656097aa972421be5`
- 工作流：`Build Unsigned iOS IPA (Device Test)`
- 预期下载路径：`D:\杂活文件\TT-iOS-实测\TauriTavern-ios-memory-round2-unsigned.ipa`
- 本轮状态：文件未生成。ZIP、SHA-256、arm64 主程序、Info.plist 和 assets 校验均未执行。

提交推送到 fork 之后，恢复 Codemagic 登录态，按上述应用和工作流重新编译。下载 IPA 后先做完整性与资源校验，再安排签名覆盖安装。

## 醒来后的真机复测清单

1. 拉取 `fork/ios-memory-dev`，确认当前构建提交，并先恢复 Codemagic 登录以生成第二轮未签名 IPA。
2. 校验 IPA ZIP 结构、SHA-256、arm64 主程序、Info.plist，以及 `assets/default` 和 `assets/frontend-templates`。保存校验结果和安装包大小。
3. 使用现有签名配置签名，并覆盖安装到现有应用，不先卸载应用。检查聊天、设置和扩展状态仍在。
4. 使用同一脱敏重载配置完成纯首页 66 秒静置，记录首页峰值与 CPU/GPU。
5. 从首页打开 120 条聊天，记录首页到聊天的进程工作集和页面内存增量。验证历史滚动、swipe、图片恢复、内嵌卡片、生图、手机插件、酒馆助手、记忆插件、预设、世界书和 Quick Reply。
6. 在已打开的聊天上叠开世界信息，记录瞬时峰值和稳定值。分别记录实际页大小，注明是否为 25 条默认页或 1000 条压力页。
7. 执行 B-02 六分钟压测，记录前后内存、CPU/GPU、温度趋势、帧率与错误计数。全程不要发送真实聊天消息。
