# 给 Gemini 的第二轮真机实测提示词

将下方正文整体复制给能够访问本机目录的 Gemini。使用前不需要补填设备标识、聊天名或密钥。

```text
请接手 TauriTavern 第二轮 iOS 18.6 真机验收，先读文档并检查真实状态，再按证据推进。你的目标是完成真机测量和功能兼容性报告。本任务以实测与交接为主，发现缺陷先记录，不擅自改应用源码、私密扩展或推送代码。

第一步读取
1. D:\杂活文件\TauriTavern\docs\GEMINI_IOS_ROUND2_DEVICE_TEST_HANDOVER.md
2. D:\杂活文件\TauriTavern\docs\IOS_MEMORY_ROUND2_HANDOVER.md
3. D:\杂活文件\TauriTavern\docs\IOS_MEMORY_ROUND2_MORNING_REPORT.md
4. D:\杂活文件\TauriTavern\docs\IOS_MEMORY_WDA_BASELINE_HANDOVER.md
5. D:\杂活文件\TauriTavern\docs\IOS_MEMORY_DEVICE_HANDOVER.md

以第一份文档的最新状态和授权边界为执行入口，其他文件的早期状态按历史记录处理。先运行 git status --short --branch，保留全部本地修改和未跟踪文件，禁止 reset --hard、git clean 或覆盖历史数据目录。

待测代码在 D:\杂活文件\TauriTavern 的 ios-memory-dev 分支，最低包含 af96dfddc83a56c3561351bf9d8be883dd946df9。该提交已在前次执行阶段推送到 fork，接手后重新核对本地和远端。第一轮 20e52e7 IPA 已存在，不能用它验收第二轮。第二轮 IPA 在交接时尚未生成。

若缺第二轮包，用 ego-browser 的用户登录态进入 Codemagic。App ID 为 6b2ebfc656097aa972421be5，workflow ID 为 ios-unsigned-ipa，名称为 Build Unsigned iOS IPA (Device Test)，Mac mini M2。核实实际构建 SHA，下载到 D:\杂活文件\TT-iOS-实测 的新文件名，检查 ZIP CRC、SHA-256、arm64 主程序、Info.plist、assets/default 和 assets/frontend-templates。登录或验证码需要人工时清楚说明并交还控制，不猜凭据，不购买额度，也不等待 GitHub Actions macOS 队列。

本次目标已进入真机阶段，可以做无破坏采样和已授权范围内的界面检查。签名覆盖安装前确认可恢复备份、签名方式、实际 bundle ID 与数据保留方案。现有授权不明确时一次性确认具体安装动作，不要卸载原应用或清除数据。真实发送、计费 LLM / 生图、外部工具写入和私有数据修改须先确认范围、次数与费用上限。未获得授权时先完成只读测试，将相关项标为未验证，不直接运行旧发送脚本。

历史设备为 iPhone 16 Pro Max、iOS 18.6、com.tauritavern.client、2.5.1，必须重新确认当前状态和实际运行构建，不能仅凭显示版本识别候选。新建 candidate-实际短SHA-时间戳 采集目录，保留 live-186 与 candidate-20e52e7。参考旧采样器前审查硬编码 PID、输出路径、覆盖写入、finish 标记和真实发送逻辑。重新发现宿主、WebContent、GPU、Networking 的归属，不使用旧 PID。WDA 使用局部 predicate，避免持续抓全树 /source。不要改内存限额、运行 memlimitoff、擅自 kill 应用或重挂 DDI。

按交接文档 R2-01 至 R2-08 执行
- 纯首页 66 秒静置，冷启动与普通回首页分开。
- 首页六面板依次开关，再打开同一聊天，测首页到聊天的增量与加载峰值。
- 聊天叠开世界信息，测打开与关闭窗口，验证日常页数、iOS 100 条有效上限及全部条目可访问、编辑保存、筛选、排序和定位。
- 历史滚动、图片离屏后恢复、立绘、内嵌卡片、手机插件、酒馆助手、记忆插件、预设、世界书和 Quick Reply 的兼容性。
- Quick Reply 编辑器关闭与打开静置的 CPU / GPU、输入、滚动、语法刷新和实际可测帧率。
- 在授权范围内做两轮生成，记录发送后 10 秒和 60 秒峰值、生成中后台约 11 秒、静置后台约 16 秒以及激活后 17 秒窗口，核对回复保存和按钮恢复。
- 在授权范围内完成 B-02 约 6 分钟多轮压力回放，记录实际轮数和费用，不为凑轮数并发补发。
- 主验收保留日常配置。chat_virtualization_enabled、cold_swipes_enabled、panel_runtime_profile 的收益与兼容性另做一次只改一个变量的实验，记录原值并恢复。

统一记录每阶段 WebContent physFootprint 中位数、P95、采样峰值、样本数、最大间隔和缺口。宿主 / GPU / Networking 分列，CPU、GPU 进程 CPU、帧率、温度与充电条件分开解释。历史 1536 MiB 仅作参考，单次越线、exceeded mem 或 WDA 超时不能确认为 jetsam。确认 highwater 重载需要目标进程退出原因和重建/重载证据相互吻合。

不要把离线桌面剖面当真机结果。旧基线源快照含前轮差异，不能将累计内存差值全归因分页。当前事件限流会降低重复日志条数，不等于插件根因修复或异常发生率下降。聊天真实内存收益、实际帧率与功耗仍需验证。保留失败样本，不禁用插件或删数据来制造通过。

所有输出只留脱敏统计，不出现 UDID、聊天正文、角色名、私有标题、API Key、签名密钥或全机原始 syslog。遇到重载、数据异常或温度告警时停止压力动作，先留证并说明状态。

最终交付
1. 新采样目录内的 REPORT.md 和脱敏证据索引。
2. D:\杂活文件\TauriTavern\docs\IOS_MEMORY_ROUND2_DEVICE_RESULTS.md，逐项填写已验证通过、本轮未复现、失败、未验证或具体阻塞。
3. 构建 SHA、Codemagic build ID、包路径 / 大小 / SHA-256、安装数据保留结果、内存 / CPU / 温升与功能结论。
4. 所有缺陷、采样限制和剩余待测项，不把未覆盖项写成通过。

停止自己创建的采样器与转发，保留用户原有 WDA 和隧道，恢复实验开关。客观阻塞只暂停依赖步骤，继续其余安全准备和测试，不反复询问已明确授权的例行操作。
```
