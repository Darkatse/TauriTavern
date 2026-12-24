# 模块文档

这里记录各模块的工作方式与源码入口。Agent 的整体说明集中在 [Agent](../Agent/README.md)，后端分层见 [后端结构](../BackendStructure.md)。

| 模块 | 文档内容 |
| --- | --- |
| [第三方扩展](ThirdPartyExtensions.md) | 加载、发现与资源访问 |
| [移动端视口](MobileStyleAdaptation.md) | 原生内容视口、窗口背景与第一方移动端行为 |
| [消息内嵌运行时](EmbeddedRuntime.md) | iframe 的生命周期与渲染 |
| [启动流程](StartupOptimization.md) | Shell、Core、Full 阶段 |
| [安全模式](SafeMode.md) | 进入方式、恢复范围与找回设置 |
| [Bootstrap](BootstrapOptimization.md) | 启动输入与内存开销 |
| [聊天存储](ChatPayload.md) | 完整历史、分页读取和保存 |
| [记忆扩展](MemoryExtensionApi.md) | 聊天查询与扩展存储 |
| [媒体资源](MediaAssetContract.md) | 浏览器资源与 Range 请求 |
| [系统 TTS](TTS.md) | Android Web Speech 接入与当前边界 |
| [同步](Sync.md) | LAN Sync 与 TT-Sync |
| [文件传输](FileTransfer.md) | 原生选取、交付与暂存 |
| [数据目录](DataDirectorySelection.md) | 桌面目录选择与迁移 |
| [原生模型 API](NativeApiFormats.md) | Responses、Claude、Gemini 等格式 |
| [文本补全](TextCompletion.md) | 自建服务器与云服务的类型、路由、生成与出错呈现 |
| [AI Horde](Horde.md) | 众包网络的文本生成、路由与轮询 |
| [预设工具条目](PresetToolEntries.md) | 工具定义、调用与响应条目，`fields` 与工具清单 |
| [iOS 策略](iOSPolicy.md) | 平台能力与分发设置 |
| [角色身份](CharacterIdentityContract.md) | 角色、聊天目录、重命名、世界书绑定与角色卡素材 |
| [日志](LoggingObservability.md) | tracing、Dev API 与 LLM 请求日志 |
| [请求查看器](RequestInspector.md) | LLM 请求的记录、结构化视图与发送前预览 |
| [资源缓存](HostResourceCaching.md) | 资源版本与条件请求 |
| [更新渠道](UpdateChannels.md) | Stable、Canary 与更新检测 |
| [Linux 分发](LinuxRepository.md) | APT、RPM 与 Nix |
| [Windows 分发](WindowsDistribution.md) | WinGet 与安装包 |
| [MCP](MCP.md) | 服务器、工具目录与模型调用 |
| [向量 API](VectorApi.md) | 索引、embedding 与查询 |
| [自有界面](FirstPartyUI.md) | React、TypeScript 与构建流程 |
| [Web Host](WebHost.md) | 浏览器嵌入方（Tavern Studio）使用的宿主实现 |
| [性能基线](PerfBaseline.md) | 前后端工作量的计量、基线与新增场景 |
