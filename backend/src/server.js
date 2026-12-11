import http from 'node:http'
import { createReadStream } from 'node:fs'
import { BrowserAudio } from './browser-audio.js'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AssistantController } from './controller.js'
import { COSYVOICE_PRESET_CATEGORIES, COSYVOICE_PRESET_VOICES } from './cosyvoice-voices.js'

const frontendDist = fileURLToPath(new URL('../../frontend/dist/', import.meta.url))
const equals = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const contentTypes = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' }
export async function createAssistantServer({ controller, port = 8765, host = '127.0.0.1', token = randomBytes(24).toString('base64url'), frontendOrigin = process.env.FRONTEND_ORIGIN || '' } = {}) {
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('直播助理仅允许监听本机回环地址。')
  controller ||= await new AssistantController().initialize()
  const browserAudio = new BrowserAudio()
  controller.bridge.browserAudio = browserAudio
  const clients = new Set(), sockets = new Set(), adminSessions = new Map()
  const pendingStates = new Map()
  let closing = false
  const json = (res, status, data, headers = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers }); res.end(JSON.stringify(data)) }
  const readAdminSession = req => {
    const cookieVal = /(?:^|;\s*)live_admin_token=([^;]+)/.exec(req.headers.cookie || '')?.[1]
    const headerVal = req.headers['x-admin-token']
    for (const candidate of [headerVal, cookieVal]) {
      if (typeof candidate !== 'string' || !candidate) continue
      const entry = adminSessions.get(candidate)
      if (entry && entry.expiresAt > Date.now()) return { token: candidate, ...entry }
      if (entry) adminSessions.delete(candidate)
    }
    return null
  }
  /* ---- 工作台单点登录(2026-12-11)：门户点击「无人直播间」卡片取一次性 ticket(48 位 hex,60 秒)后
     以 /ai-living/?ticket=… 跳入；本端持服务令牌调工作台内部接口校验并消费，再按现有登录同路签发
     会话（见 POST /api/auth/sso 路由），不引入第二套会话存储。 ---- */
  const exchangeWorkbenchTicket = async rawTicket => {
    const ticket = String(rawTicket || '').trim()
    if (!/^[0-9a-f]{48}$/.test(ticket)) return { status: 400, error: '缺少单点登录票据，请从工作台门户重新进入。' }
    // 服务令牌与工作台地址按调用时读取：优先直播间专属令牌，回退全局 HR 服务令牌（与 MES/CRM/ERP 同款约定）
    const origin = (process.env.WORKBENCH_ORIGIN || 'http://127.0.0.1:4170').replace(/\/+$/, '')
    const serviceToken = String(process.env.LIVE_SSO_SERVICE_TOKEN || process.env.HR_SERVICE_TOKEN || '').trim()
    if (!serviceToken) return { status: 500, error: '直播间未配置单点登录服务令牌(LIVE_SSO_SERVICE_TOKEN)，门户直通不可用。' }
    let response
    try {
      response = await fetch(`${origin}/internal/api/sso/tickets/${encodeURIComponent(ticket)}`, {
        headers: { Authorization: `Bearer ${serviceToken}` },
        signal: AbortSignal.timeout(5000),
      })
    } catch { return { status: 502, error: '无法连接工作台校验登录票据，请稍后重试。' } }
    // 404=票据无效/已过期/已消费，403=服务令牌错误：对外统一 401 口径，不区分细节（收敛探测面）
    if (!response.ok) return { status: 401, error: '单点登录票据无效或已过期，请从工作台重新进入。' }
    const payload = await response.json().catch(() => null)
    const identity = payload?.user
    if (!identity || typeof identity.id !== 'string' || typeof identity.name !== 'string') {
      return { status: 401, error: '单点登录票据无效或已过期，请从工作台重新进入。' }
    }
    // 角色映射：直播间无多用户账号表，权限仅两档——控制台会话(live_assistant_token，普通用户层，
    // 不能访问 /api/admin/*)与管理员会话(adminSessions，唯一账号即 /api/admin/login 的管理员)。
    // workbench 'admin' → 管理员账号；'viewer'/未知角色 → 最低权限(仅控制台会话)。
    const isAdmin = identity.role === 'admin'
    const adminToken = isAdmin ? randomBytes(24).toString('base64url') : null
    if (adminToken) adminSessions.set(adminToken, { username: controller.adminUsername(), expiresAt: Date.now() + 24 * 60 * 60 * 1000 })
    return {
      ok: true,
      user: { id: identity.id, name: identity.name, role: isAdmin ? 'admin' : 'viewer' },
      admin_token: adminToken,
      username: isAdmin ? controller.adminUsername() : undefined,
    }
  }
  const broadcast = (name, data) => {
    const payload = `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
    for (const client of clients) {
      // A full state can exceed the stream buffer once logs accumulate. False
      // means wait for drain, not disconnect; retain only the newest state.
      if (client.writableNeedDrain) {
        if (name === 'state') pendingStates.set(client, payload)
        continue
      }
      client.write(payload)
    }
  }
  controller.on('state', state => broadcast('state', state)); controller.on('log', log => broadcast('log', log))
  const server = http.createServer(async (req, res) => {
    const address = server.address()
    // 工作台门户反代部署(nginx /ai-living/ → 本服务)时设 LIVE_TRUST_PROXY=1：信任反代传入的
    // Host 头并放行与其同主机的 http/https Origin；缺省仍只允许回环 Host，行为不变。
    const hosts = new Set([`127.0.0.1:${address.port}`, `localhost:${address.port}`, `[::1]:${address.port}`])
    if (process.env.LIVE_TRUST_PROXY === '1' && typeof req.headers.host === 'string') hosts.add(req.headers.host)
    const origin = req.headers.origin
    const allowedOrigin = !origin || [...hosts].some(h => origin === `http://${h}` || origin === `https://${h}`) || (frontendOrigin && origin === frontendOrigin)
    if (!hosts.has(req.headers.host) || !allowedOrigin) return json(res, 403, { ok: false, error: 'Host 或 Origin 不被允许。' })
    const url = new URL(req.url, `http://${req.headers.host}`)
    const cookie = /(?:^|;\s*)live_assistant_token=([^;]+)/.exec(req.headers.cookie || '')?.[1]
    const header = req.headers['x-assistant-token']
    const authorized = equals(header, token) || equals(cookie, token)
    try {
      if (req.method === 'GET' && url.pathname.startsWith('/api/audio/file/')) {
        if (!authorized) return json(res, 403, { ok: false, error: '未授权的音频访问。' })
        const path = browserAudio.file(url.pathname.slice('/api/audio/file/'.length))
        if (!path) return json(res, 404, { ok: false, error: '音频已结束或取消。' })
        const info = await stat(path)
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': info.size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        const stream = createReadStream(path)
        stream.on('error', () => res.destroy())
        res.on('close', () => stream.destroy())
        stream.pipe(res)
        return
      }
      if (req.method === 'GET' && url.pathname === '/api/room/view/frame') {
        if (!authorized) return json(res, 403, { ok: false, error: '未授权的访问请求。' })
        const viewport = url.searchParams.has('width') || url.searchParams.has('height')
          ? { width: Number(url.searchParams.get('width')), height: Number(url.searchParams.get('height')) } : undefined
        const frame = await controller.room.viewFrame(url.searchParams.get('target') || 'room', viewport)
        res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        return res.end(frame)
      }
      if (req.method === 'GET' && url.pathname === '/api/state') {
        if (!authorized) return json(res, 403, { ok: false, error: '未授权的访问请求。' })
        return json(res, 200, { ok: true, state: controller.state(), preset_voices: COSYVOICE_PRESET_VOICES, preset_categories: COSYVOICE_PRESET_CATEGORIES })
      }
      if (req.method === 'GET' && url.pathname === '/api/voice/presets') {
        if (!authorized) return json(res, 403, { ok: false, error: '未授权的访问请求。' })
        return json(res, 200, { ok: true, preset_voices: COSYVOICE_PRESET_VOICES, preset_categories: COSYVOICE_PRESET_CATEGORIES })
      }
      if (req.method === 'GET' && url.pathname === '/api/admin/session') {
        if (!authorized) return json(res, 403, { ok: false, error: '未授权的访问请求。' })
        const session = readAdminSession(req)
        return json(res, 200, { ok: true, authenticated: !!session, username: session?.username || controller.adminUsername() })
      }
      if (req.method === 'GET' && url.pathname === '/api/admin/state') {
        if (!authorized) return json(res, 403, { ok: false, error: '未授权的访问请求。' })
        if (!readAdminSession(req)) return json(res, 401, { ok: false, error: '请先登录 Admin 管理后台。' })
        return json(res, 200, { ok: true, ...await controller.adminAction('/api/admin/state') })
      }
      if (req.method === 'GET' && url.pathname === '/api/events') {
        if (!authorized && !equals(url.searchParams.get('token'), token)) return json(res, 403, { ok: false, error: '未授权的事件订阅。' })
        const audioClient = url.searchParams.get('audio_client')
        if (audioClient && (!/^[\w-]{8,100}$/.test(audioClient) || browserAudio.clients.has(audioClient))) return json(res, 400, { ok: false, error: '无效或重复的网页播放器。' })
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
        clients.add(res); res.write(`event: state\ndata: ${JSON.stringify(controller.state())}\n\n`)
        const detachAudio = audioClient ? browserAudio.attach(audioClient, command => res.write(`event: audio\ndata: ${JSON.stringify(command)}\n\n`)) : () => {}
        res.on('drain', () => {
          const latest = pendingStates.get(res)
          if (latest) { pendingStates.delete(res); res.write(latest) }
        })
        const heartbeat = setInterval(() => { if (!res.writableNeedDrain) res.write(': keepalive\n\n') }, 15000)
        req.on('close', () => { clearInterval(heartbeat); clients.delete(res); pendingStates.delete(res); detachAudio() }); return
      }
      if (req.method === 'POST' && url.pathname === '/api/auth/sso') {
        // 工作台单点登录：浏览器带着 ticket 首次进入时尚无本地会话，故本路由在常规令牌校验之前放行。
        // 校验通过后与现有登录完全同路签发：控制台会话(同一全局 token + live_assistant_token cookie，
        // 即正常打开控制台的签发路径)；workbench 'admin' 追加与 /api/admin/login 同一 adminSessions
        // 存储、同一 24h 时长的管理员会话(live_admin_token cookie)。
        const limit = 16 * 1024
        if (Number(req.headers['content-length']) > limit) return json(res, 413, { ok: false, error: '请求体过大。' })
        let size = 0; const parts = []
        for await (const chunk of req) { size += chunk.length; if (size > limit) { json(res, 413, { ok: false, error: '请求体过大。' }); return } parts.push(chunk) }
        let body
        try { body = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}') } catch { return json(res, 400, { ok: false, error: '请求 JSON 格式不正确。' }) }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { ok: false, error: '请求体必须是 JSON 对象。' })
        const result = await exchangeWorkbenchTicket(body.ticket)
        if (!result.ok) return json(res, result.status, { ok: false, error: result.error })
        const cookies = [`live_assistant_token=${token}; HttpOnly; SameSite=Strict; Path=/`]
        if (result.admin_token) cookies.push(`live_admin_token=${result.admin_token}; HttpOnly; SameSite=Strict; Path=/`)
        return json(res, 200, { ok: true, user: result.user, token, ...(result.admin_token ? { admin_token: result.admin_token, username: result.username } : {}) }, { 'Set-Cookie': cookies })
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
        if (!authorized || !equals(header, token)) return json(res, 403, { ok: false, error: '缺少安全令牌，请刷新页面。' })
        const limit = ['/api/upload-audio', '/api/knowledge/upload'].includes(url.pathname) ? 16 * 1024 * 1024 : 512 * 1024
        if (Number(req.headers['content-length']) > limit) return json(res, 413, { ok: false, error: '请求体过大。' })
        let size = 0; const parts = []
        for await (const chunk of req) { size += chunk.length; if (size > limit) { json(res, 413, { ok: false, error: '请求体过大。' }); return } parts.push(chunk) }
        let body
        try { body = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}') } catch { throw new Error('请求 JSON 格式不正确。') }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('请求体必须是 JSON 对象。')
        if (url.pathname === '/api/audio/ack') {
          browserAudio.acknowledge(body)
          return json(res, 200, { ok: true })
        }
        if (url.pathname === '/api/audio/claim') {
          browserAudio.claim(body.client)
          return json(res, 200, { ok: true })
        }
        if (url.pathname === '/api/admin/login') {
          let verified
          try { verified = controller.verifyAdminLogin(body.username, body.password) }
          catch (err) { return json(res, 401, { ok: false, error: err.message }) }
          const adminToken = randomBytes(24).toString('base64url')
          adminSessions.set(adminToken, { username: verified.username, expiresAt: Date.now() + 24 * 60 * 60 * 1000 })
          return json(res, 200, { ok: true, admin_token: adminToken, username: verified.username, admin_state: controller.adminState(), state: controller.state() }, {
            'Set-Cookie': `live_admin_token=${adminToken}; HttpOnly; SameSite=Strict; Path=/`,
          })
        }
        if (url.pathname === '/api/admin/logout') {
          const session = readAdminSession(req)
          if (session) adminSessions.delete(session.token)
          return json(res, 200, { ok: true, authenticated: false }, {
            'Set-Cookie': 'live_admin_token=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
          })
        }
        if (url.pathname.startsWith('/api/admin/')) {
          if (!readAdminSession(req)) return json(res, 401, { ok: false, error: '请先登录 Admin 管理后台。' })
          return json(res, 200, { ok: true, ...await controller.adminAction(url.pathname, body) })
        }
        if (url.pathname === '/api/comment-analysis/analyze') {
          const requestController = new AbortController()
          const cancel = () => { if (!res.writableFinished) requestController.abort() }
          res.once('close', cancel)
          try {
            const result = await controller.action(url.pathname, body, { signal: requestController.signal })
            return json(res, 200, { ok: true, ...result })
          } finally { res.off('close', cancel) }
        }
        return json(res, 200, { ok: true, ...await controller.action(url.pathname, body) })
      }
      if (req.method !== 'GET') return json(res, 405, { ok: false, error: '不支持的请求方法。' })
      if (url.pathname.startsWith('/api/')) return json(res, 404, { ok: false, error: '接口不存在。' })
      const isIndex = ['/', '/index.html', '/admin', '/admin/'].includes(url.pathname)
      // 工作台单点登录跳转形如 /ai-living/?ticket=<48位hex>(反代剥前缀后即 /?ticket=…)。
      // 无本地会话时放行外壳页但不注入令牌、不下发 cookie——伪造 ticket 只能拿到空壳页，
      // 真正的会话必须由前端 POST /api/auth/sso 经工作台校验换取。
      const grantConsole = authorized || equals(url.searchParams.get('token'), token)
      const ticketShaped = /^[0-9a-f]{48}$/.test(url.searchParams.get('ticket') || '')
      if (isIndex && !grantConsole && !ticketShaped) return json(res, 403, { ok: false, error: '请从直播助理启动入口打开控制台。' })
      const file = resolve(frontendDist, isIndex ? 'index.html' : '.' + decodeURIComponent(url.pathname))
      if (!file.startsWith(resolve(frontendDist) + sep)) return json(res, 404, { ok: false, error: '文件不存在。' })
      let data
      try { data = await readFile(file) } catch { return json(res, 404, { ok: false, error: isIndex ? '请先在项目根目录运行 npm run build。' : '文件不存在。' }) }
      if (isIndex && grantConsole) data = Buffer.from(data.toString('utf8').replace('</head>', `<script>window.__ASSISTANT_TOKEN__=${JSON.stringify(token)}</script></head>`))
      res.writeHead(200, { 'Content-Type': contentTypes[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(isIndex && grantConsole ? { 'Set-Cookie': `live_assistant_token=${token}; HttpOnly; SameSite=Strict; Path=/` } : {}) }); res.end(data)
    } catch (error) { if (!res.headersSent) json(res, error.name === 'AbortError' ? 409 : 400, { ok: false, error: error.name === 'AbortError' ? '操作已取消。' : error.message }) }
  })
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
  await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(port, host, resolveListen) })
  const url = `http://${host}:${server.address().port}/?token=${token}`
  const close = async () => {
    if (closing) return; closing = true
    browserAudio.close()
    for (const client of clients) client.end(); clients.clear(); pendingStates.clear()
    await controller.close()
    for (const socket of sockets) socket.destroy()
    await new Promise(resolveClose => server.close(resolveClose))
  }
  controller.on('shutdown', () => setTimeout(() => close(), 100))
  return { server, controller, browserAudio, token, url, close }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const app = await createAssistantServer({ port: Number(process.env.PORT || 8765), token: process.env.LIVE_ASSISTANT_DEV_TOKEN || undefined })
    // Also release the IPC channel used by the combined development launcher.
    app.server.once('close', () => process.exit(0))
    const frontend = process.env.FRONTEND_ORIGIN ? `${process.env.FRONTEND_ORIGIN}/?token=${app.token}` : app.url
    console.log(`直播助理 Node.js 服务已启动\n控制台：${frontend}`)
    if (!process.argv.includes('--no-open') && process.env.LIVE_ASSISTANT_NO_OPEN !== '1') await app.controller.bridge.call('open', { path: frontend }).catch(e => console.error(e.message))
    const stop = async () => { await app.close(); process.exit(0) }
    process.on('SIGINT', stop); process.on('SIGTERM', stop)
    process.on('message', message => { if (message?.type === 'shutdown') stop() })
    if (process.connected) process.on('disconnect', stop)
  } catch (e) { console.error(`启动失败：${e.message}`); process.exitCode = 1 }
}
