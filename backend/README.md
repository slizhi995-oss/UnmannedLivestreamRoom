# Node.js 后端

Node.js 22.13+，使用原生 HTTP、SSE、fetch 和 AbortController。业务、网络请求、配置、队列、缓存全部由 Node.js 执行，不启动 Python。

知识库：`knowledge.js` 负责本地持久化、分段及中文 BM25 检索；`document-parser.js` 在可取消的 Worker 中解析 Word / PDF / UTF-8 Markdown；`answer.js` 统一直播、预览与测试的检索后回答流程。商家令牌保护的 POST 接口：`/api/knowledge/upload`（filename、content_base64）、`/api/knowledge/delete`（id）、`/api/knowledge/search` 和 `/api/knowledge/ask`（question）。文档列表及统计由 `/api/state` 的 `knowledge` 提供，完整正文不放入 SSE。解析失败不落库，更新串行并采用临时文件替换。知识库范围为当前本地数据目录，未实现多租户隔离。

模型配置与调用、知识库、网页登录和评论读取支持 Linux 与 Windows。评论由 Playwright 专用抖音浏览器会话读取，不需要 OCR、屏幕框选或系统模拟键盘发送。CosyVoice 音频通过认证 SSE 调度到控制台网页播放，Linux 与 Windows 均可使用，浏览器回传暂停、完成及失败状态。系统语音、DPAPI 和全局 F8 仍通过 `native/` 调用 Windows 系统组件，Linux 请使用 CosyVoice 音色与页面“停止”按钮。

在项目根目录运行 `npm start` 启动服务；默认 `127.0.0.1:8765`，服务输出带随机令牌的控制台地址。`PORT` 可调整生产端口。服务只监听本机，POST 要求 `X-Assistant-Token`，保留 Host、Origin 校验和 SSE 身份校验。

Windows 配置存放于 `%LOCALAPPDATA%\LiveSalesAssistant\config.json`，API Key 继续使用当前账户的 DPAPI。Linux 配置默认存放于 `~/LiveSalesAssistant/config.json`，API Key 使用 AES-256-GCM 加密，本机随机密钥保存在同一目录的 `credentials.key`（权限 `0600`），备份恢复时须配套保留。DPAPI 密钥不能在 Linux 解密，跨系统迁移后需重新填写 API Key。`LIVE_ASSISTANT_DATA` 可覆盖数据目录。旧选区和坐标不再参与运行；专用抖音会话保存在数据目录的 `room-browser-profile/`，不复制日常浏览器会话。

`POST /api/douyin/logout` 会取消任务、关闭专用浏览器、删除 `room-browser-profile/` 并清空当前房间链接，保留商品、知识库、模型和音色配置。清除访问者的浏览记录不会清除部署服务器上的抖音会话。当前直播页明确要求登录时会清除旧账号状态；登录页采用被动账号识别，可见浏览器交由用户操作，评论扫描只在电脑端直播页运行。

主要模块：

- `src/controller.js`：API 操作、状态、后台任务、音色资料和停止。
- `src/engine.js`：可暂停及继续的话术播报、评论采集、去重与优先语音回复队列。
- `src/core.js`：原有商品默认值、解析规则、本地问答及输入校验。
- `src/model.js`：Chat Completions 与答案检查。
- `src/speech.js`：百炼音色克隆、合成、WAV 检查与音频缓存。
- `src/windows.js`：云端音频转交网页播放，保留 Windows 系统语音、DPAPI、F8 等系统适配器。
- `src/browser-audio.js`：网页音频单标签页归属、播放任务、暂停确认、取消及连接存活检查。音频文件仅按当前任务 ID 提供，不接受客户端传入文件路径。
- `src/local-credentials.js`：Linux API Key 加密及本机密钥文件管理。
- `src/room-browser.js`：同一浏览器会话中的登录、账号识别、房间连接、原生回复对象选择、草稿检查、发布确认及正常浏览器窗口登录（无桌面服务器保留内嵌备用方式，`LIVE_ASSISTANT_BROWSER_HEADLESS=1/0` 可指定隐藏或可见模式）。
- `src/room-reader.js`：评论区和输入框查找、网页变化缓冲与页面状态识别。
- `src/server.js`：HTTP、SSE、身份校验及生产前端文件服务。

后端 `test/` 目录已移除并加入 Git 忽略规则。项目根目录的 `npm run check` 执行前端类型检查；`node scripts/verify-credentials.mjs` 验证真实平台密钥保存、跨进程恢复及加密完整性，管理页面验证使用真实平台加密适配器。`node scripts/verify-browser-login.mjs` 在可用桌面上验证真实浏览器窗口登录、无额外输入框、重复点击及登录持久化；`node scripts/verify-login-frames.mjs` 验证无桌面服务器的内嵌备用方式。其他页面验证命令见根目录 README。
