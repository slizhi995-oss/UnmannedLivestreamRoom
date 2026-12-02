# Node.js 后端

Node.js 22.13+，使用原生 HTTP、SSE、fetch、AbortController 和 node:test。业务、网络请求、配置、队列、缓存全部由 Node.js 执行，不启动 Python。

知识库：`knowledge.js` 负责本地持久化、分段及中文 BM25 检索；`document-parser.js` 在可取消的 Worker 中解析 Word / PDF / UTF-8 Markdown；`answer.js` 统一直播、预览与测试的检索后回答流程。商家令牌保护的 POST 接口：`/api/knowledge/upload`（filename、content_base64）、`/api/knowledge/delete`（id）、`/api/knowledge/search` 和 `/api/knowledge/ask`（question）。文档列表及统计由 `/api/state` 的 `knowledge` 提供，完整正文不放入 SSE。解析失败不落库，更新串行并采用临时文件替换。知识库范围为当前本地数据目录，未实现多租户隔离。

系统语音、音频播放、DPAPI 和全局 F8 通过 `native/` 调用 Windows 系统组件。评论改由 Playwright 专用抖音浏览器会话读取，不需要 OCR、屏幕框选或系统模拟键盘发送。

在项目根目录运行 `npm start` 启动服务；默认 `127.0.0.1:8765`，服务输出带随机令牌的控制台地址。`PORT` 可调整生产端口。服务只监听本机，POST 要求 `X-Assistant-Token`，保留 Host、Origin 校验和 SSE 身份校验。

配置仍存放于 `%LOCALAPPDATA%\LiveSalesAssistant\config.json`，兼容原版本商品、设置、DPAPI 密钥与音色资料。`LIVE_ASSISTANT_DATA` 可覆盖数据目录。旧选区和坐标不再参与运行；专用抖音会话保存在数据目录的 `room-browser-profile/`，不复制日常浏览器会话。

主要模块：

- `src/controller.js`：API 操作、状态、后台任务、音色资料和停止。
- `src/engine.js`：可暂停及继续的话术播报、评论采集、去重与优先语音回复队列。
- `src/core.js`：原有商品默认值、解析规则、本地问答及输入校验。
- `src/model.js`：Chat Completions 与答案检查。
- `src/speech.js`：百炼音色克隆、合成、WAV 检查与音频缓存。
- `src/windows.js`：语音、音频暂停确认及继续播放、DPAPI、F8 等系统适配器。
- `src/room-browser.js`：同一浏览器会话中的登录、账号识别、房间连接、原生回复对象选择、草稿检查、发布确认及外部登录窗口。
- `src/room-reader.js`：评论区和输入框查找、网页变化缓冲与页面状态识别。
- `src/server.js`：HTTP、SSE、身份校验及生产前端文件服务。

在本目录运行 `npm test` 执行后端回归测试。测试使用临时目录与模拟接口；Windows 环境额外验证真实系统能力探测和 DPAPI，不向直播间发评论，也不使用真实 API Key。
