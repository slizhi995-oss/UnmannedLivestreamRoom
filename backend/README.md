# Node.js 后端

Node.js 22.13+，使用原生 HTTP、SSE、fetch 和 AbortController。业务、网络请求、配置、队列、缓存全部由 Node.js 执行，不启动 Python。

知识库：`knowledge.js` 负责本地持久化、分段及中文 BM25 检索；`document-parser.js` 在可取消的 Worker 中解析 Word / PDF / UTF-8 Markdown；`answer.js` 统一直播、预览与测试的检索后回答流程。商家令牌保护的 POST 接口：`/api/knowledge/upload`（filename、content_base64）、`/api/knowledge/delete`（id）、`/api/knowledge/search` 和 `/api/knowledge/ask`（question）。文档列表及统计由 `/api/state` 的 `knowledge` 提供，完整正文不放入 SSE。解析失败不落库，更新串行并采用临时文件替换。知识库范围为当前本地数据目录，未实现多租户隔离。

模型配置与调用、知识库、网页登录和评论读取支持 Linux 与 Windows。评论由 Playwright 专用抖音浏览器会话读取，不需要 OCR、屏幕框选或系统模拟键盘发送。CosyVoice 音频通过认证 SSE 调度到控制台网页播放，Linux 与 Windows 均可使用，浏览器回传暂停、完成及失败状态。系统语音、DPAPI 和全局 F8 仍通过 `native/` 调用 Windows 系统组件，Linux 请使用 CosyVoice 音色与页面“停止”按钮。

在项目根目录运行 `npm start` 启动服务；默认 `127.0.0.1:8765`，服务输出带随机令牌的控制台地址。`PORT` 可调整生产端口。服务只监听本机，POST 要求 `X-Assistant-Token`，保留 Host、Origin 校验和 SSE 身份校验。

工作台单点登录：`POST /api/auth/sso`（`{ticket}`，免 `X-Assistant-Token`）持服务令牌调工作台 `GET {WORKBENCH_ORIGIN}/internal/api/sso/tickets/{ticket}` 校验一次性票据（5 秒超时），通过后按现有登录同路签发控制台会话；工作台 `admin` 角色追加与 `/api/admin/login` 同一 `adminSessions` 存储的 24 小时管理员会话，`viewer` 及未知角色仅控制台会话。环境变量：`WORKBENCH_ORIGIN`（默认 `http://127.0.0.1:4170`）、`LIVE_SSO_SERVICE_TOKEN`（回退 `HR_SERVICE_TOKEN`）、`LIVE_TRUST_PROXY=1`（反代部署时信任反代 Host 头）。详见根目录 README「工作台单点登录」。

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


## 评论分析测试接口

`POST /api/comment-analysis/analyze` 立即分析评论，复用每 20 分钟定时汇总的模型、提示词、分批校验和人数去重逻辑，无需等待定时任务。使用 Admin 中保存的评论分析专用 DeepSeek 密钥和模型；需要 `X-Assistant-Token`，不需要额外的 Admin 登录令牌。

- 传入 `{"comments":[...]}`：分析指定的测试评论，无需连接直播间，也不要求开启自动分析。
- 传入 `{}`：分析当前场次已经入库的**全部评论**，包括已经完成定时汇总的历史时段。不会只分析当前待处理的 20 分钟。
- 测试结果直接返回，不写入直播汇总、不改变当前计时或自动分析开关。每次只运行一个手动测试，请等待上一次完成。

指定评论时，`comments` 为 1～1000 个对象，请求体仍受 512 KiB 限制。每条对象的字段：

| 字段 | 要求 |
| --- | --- |
| `text` | 必填，非空字符串，最多 300 字符；不会静默截断 |
| `user_id` | 可选，观众账号，最多 128 字符；优先用于人数去重 |
| `user` | 可选，观众昵称，最多 32 字符；缺少账号时用于去重。`user` 与 `user_id` 至少提供一项 |
| `id` | 可选，唯一评论编号，最多 128 字符；省略时按输入位置生成 `comment-1`、`comment-2` 等。生成后也不能与其他编号重复 |

从项目根目录调用示例（启动链接中的 `token` 参数即商家令牌；实际端口以启动日志为准）：

```bash
export ASSISTANT_TOKEN='替换为启动链接中的 token 值'
curl -sS 'http://127.0.0.1:8765/api/comment-analysis/analyze' \
  -H 'Content-Type: application/json' \
  -H "X-Assistant-Token: ${ASSISTANT_TOKEN}" \
  --data-binary @backend/examples/comment-analysis.json
```

分析当前场次全部评论：

```bash
curl -sS 'http://127.0.0.1:8765/api/comment-analysis/analyze' \
  -H 'Content-Type: application/json' \
  -H "X-Assistant-Token: ${ASSISTANT_TOKEN}" \
  --data-binary '{}'
```

成功响应包含 `ok`、`source`（`provided` 或 `session`）、`session_id`、`model`、`comment_count`、`viewer_count`、`purchase_viewers`、`summary` 和 `comments`。`comments` 按输入顺序返回原编号、正文及观众标识，并为每条附加布尔值 `has_purchase_intent`，方便逐条对比预期判断。传入测试评论时 `session_id` 为 `null`。`summary` 示例：“本次共分析 4 条评论，涉及 3 位观众，其中 2 位观众表达了购买意向。同一观众重复发言只计 1 人。”实际判断以模型返回为准。

模型仅接收评论的 `id` 和 `text`，昵称及账号用于本机去重。缺少令牌返回 HTTP 403，请求过大返回 413，输入不合法、尚无已采集场次、未配置模型、模型分析失败或已有手动测试进行时返回 400，并带有 `{"ok":false,"error":"具体原因"}`。任何批次失败都不会返回看似完整的部分统计；客户端断开连接时取消这次手动测试。
