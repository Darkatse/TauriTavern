# 系统 TTS 现状

Android WebView 缺少 Web Speech Synthesis 时，宿主在文档开始加载时补齐 `window.speechSynthesis` 与 `window.SpeechSynthesisUtterance`，让现有脚本直接使用标准调用。其他平台沿用 WebView 自带实现。网络 TTS provider 与 `/api/*` 路由不经过此兼容层。

## 接入位置

- `src-tauri/crates/tauritavern/src/platform/speech_synthesis.rs`：注册 Android 插件，通过 Tauri 的 all-frame 初始化脚本安装兼容对象。
- `src/tauri/main/compat/android-speech-synthesis.js`：提供 Web API 对象、事件和状态，串行提交原生命令。它在 document-start 以经典脚本注入，早于应用模块和 Tauri 全局 API，因此不经 `tauri-bridge.js`，调用时才读取 `window.__TAURI__`。
- `src-tauri/crates/tauritavern/gen/android/app/src/main/java/com/tauritavern/client/SpeechSynthesisPlugin.kt`：连接系统默认 TTS 引擎，使用原生队列播放并回传进度。

插件命令权限在 host 的 `build.rs` 中声明，由 `capabilities/android-speech-synthesis.json` 仅向 Android 主窗口授予。

## 行为与边界

- 支持 `getVoices()`、`voiceschanged`、`speak()`、`cancel()`、`pending/speaking/paused`，以及 utterance 的 `text/lang/voice/rate/pitch/volume`、`start/end/error` 事件。事件支持属性处理器和 `addEventListener()`。
- 主页面和同源 iframe 共用一个系统语音队列，`cancel()` 会停止整个队列。跨源 frame 不获得此桥接。旧 WebView 缺少 `DOCUMENT_START_SCRIPT` 时，不能保证 `srcdoc` 等 frame 的首段脚本已获得兼容对象。
- 声音列表首次读取可能为空，初始化成功后通过 `voiceschanged` 更新；声音标识只在当前引擎中有意义。初始化失败不阻塞应用启动，后续调用可以重试。
- Android 原生队列负责播放顺序，进度回调决定 `start/end/error`。取消产生 `canceled` 或 `interrupted` 错误，已取消任务的迟到回调不再分发。
- `pitch=0` 映射到 Android 可接受的最低正值，具体音色范围由系统引擎决定。超过系统输入长度限制通过 `text-too-long` 报错。
- 首批不支持暂停/续播，`paused` 为 `false`，`pause()/resume()` 抛出 `NotSupportedError`。不承诺 SSML、词边界事件或后台持续播放。

## 内置 System provider

`src/scripts/extensions/tts/system.js` 使用相同的标准 API；`index.js` 监听声音列表变化刷新选项。分段朗读显式复制所需字段，失败向当前任务传播；短文本不会被丢弃，无空格长文本在无法匹配自然断点时按段长继续朗读。

## Provider 模块按选中项加载

`src/scripts/extensions/tts/index.js` 和 `provider-registry.js` 保留全部 30 个内置 provider 名称、已保存的选择及第三方 `registerTtsProvider()` 接口。启动时即使关闭了朗读，仍会导入已保存或默认选中的 provider。其余内置实现等首次选中时再导入，并发请求共享导入结果。

切换 provider 时，若旧实例提供 `dispose()` 就调用它。模块导入和设置加载完成后都会核对加载序号，丢弃已过期的结果。声线列表初始化只与当前实例共享，旧实例的迟到响应不会覆盖新选择。加载失败时在设置区显示错误，可点刷新重试。已求值的 ES 模块仍会在当前页面存活期间驻留。

如果设置表单已挂载，连接失败后仍可修改地址并刷新重试。Silero 和 XTTSv2 在加载时检查当前 Extras 能力，缺少对应模块时监听首次匹配的连接事件。匹配后或切换 provider 时移除监听，无需每两秒检查连接。

## 朗读队列与音频释放

只有启用朗读且队列中有可开始合成或播放的任务时，才每秒推进一次队列。等待 provider 加载、等待合成结果、仅播放当前音频和待播队列已满且无法出队时，停止轮询。新消息入队、provider 加载完成、音频片段就绪和播放结束会重新判断队列。关闭朗读会停止队列定时器，重新开启后继续处理已有任务。流式回复生成期间用于查找段落边界的定时器仍独立运行。

各平台只为朗读保留消息的 `name`、`mes`、`is_user`、`swipe_id` 和 `extra.display_text`，另记消息 ID 和手动朗读标记。这样能保留入队时的文本，无需深拷贝备选回复、附件和插件数据。相关 TTS 事件仍按原约定传递消息 ID、角色、文本、音频及 MIME 类型。

iOS 待播队列最多保留 2 段，正在播放的音频另计。队列满时暂停启动下一项合成，也暂停向当前异步迭代器拉取下一段。播放出队后按原顺序继续。重置队列会唤醒等待中的生产者并丢弃已取消任务的迟到响应。该限制不涵盖 provider 自身的缓存，也不限制单段字节大小。

iOS 播放音频 Blob 时使用临时对象 URL，省去 Base64 转码。播放结束、失败或取消重置时，播放器移除回调、清空 `src` 并释放媒体资源，只撤销宿主创建的对象 URL。provider 直接传入的字符串 URL 仍由它自行管理。播放失败后队列可继续推进，旧任务迟到的回调不会结束新任务。
