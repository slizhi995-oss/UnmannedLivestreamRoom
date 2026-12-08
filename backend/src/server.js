import http from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AssistantController } from './controller.js'
import { dataDir } from './storage.js'
import { COSYVOICE_PRESET_CATEGORIES, COSYVOICE_PRESET_VOICES } from './cosyvoice-voices.js'

const frontendDist = fileURLToPath(new URL('../../frontend/dist/', import.meta.url))
const equals = (a, b) => typeof a === 'string' && Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const contentTypes = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' }
export async function createAssistantServer({ controller, port = 8765, host = '127.0.0.1', token = process.env.ASSISTANT_TOKEN || randomBytes(24).toString('base64url'), frontendOrigin = process.env.FRONTEND_ORIGIN || '' } = {}) {
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error('直播助理仅允许监听本机回环地址。')
  controller ||= await new AssistantController().initialize()
  // 部署可选：由前置 nginx 做访问控制（如 Basic Auth）时，置 ASSISTANT_OPEN_ACCESS=1
  // 可让应用本身不再校验 URL 令牌，保持地址干净；未设置时行为与上游完全一致。
  const openAccess = process.env.ASSISTANT_OPEN_ACCESS === '1'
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
  controller.on('audio', payload => broadcast('audio', payload))
  const server = http.createServer(async (req, res) => {
    const address = server.address(), hosts = new Set([`127.0.0.1:${address.port}`, `localhost:${address.port}`, `[::1]:${address.port}`])
    const origin = req.headers.origin
    const allowedOrigin = !origin || [...hosts].some(h => origin === `http://${h}`) || (frontendOrigin && origin === frontendOrigin)
    if (!hosts.has(req.headers.host) || !allowedOrigin) return json(res, 403, { ok: false, error: 'Host 或 Origin 不被允许。' })
    const url = new URL(req.url, `http://${req.headers.host}`)
    const cookie = /(?:^|;\s*)live_assistant_token=([^;]+)/.exec(req.headers.cookie || '')?.[1]
    const header = req.headers['x-assistant-token']
    const authorized = openAccess || equals(header, token) || equals(cookie, token)
    try {
      if (req.method === 'GET' && url.pathname === '/api/audio') {
        if (!authorized) return json(res, 403, { ok: false, error: '未授权的访问请求。' })
        const name = basename(String(url.searchParams.get('file') || ''))
        if (!/^[a-f0-9]{64}\.wav$/.test(name)) return json(res, 404, { ok: false, error: '音频不存在。' })
        let data
        try { data = await readFile(join(dataDir(), 'voice_audio_cache', name)) } catch { return json(res, 404, { ok: false, error: '音频不存在。' }) }
        res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': data.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' })
        return res.end(data)
      }
      if (req.method === 'GET' && url.pathname === '/api/room/view/frame') {
        if (!authorized) return json(res, 403, { ok: false, error: '未授权的访问请求。' })
        const frame = await controller.room.viewFrame(url.searchParams.get('target') || 'room')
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
        if (!openAccess && !authorized && !equals(url.searchParams.get('token'), token)) return json(res, 403, { ok: false, error: '未授权的事件订阅。' })
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
        clients.add(res); res.write(`event: state\ndata: ${JSON.stringify(controller.state())}\n\n`)
        res.on('drain', () => {
          const latest = pendingStates.get(res)
          if (latest) { pendingStates.delete(res); res.write(latest) }
        })
        const heartbeat = setInterval(() => { if (!res.writableNeedDrain) res.write(': keepalive\n\n') }, 15000)
        req.on('close', () => { clearInterval(heartbeat); clients.delete(res); pendingStates.delete(res) }); return
      }
      if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
        if (!openAccess && (!authorized || !equals(header, token))) return json(res, 403, { ok: false, error: '缺少安全令牌，请刷新页面。' })
        const limit = ['/api/upload-audio', '/api/knowledge/upload'].includes(url.pathname) ? 16 * 1024 * 1024 : 512 * 1024
        if (Number(req.headers['content-length']) > limit) return json(res, 413, { ok: false, error: '请求体过大。' })
        let size = 0; const parts = []
        for await (const chunk of req) { size += chunk.length; if (size > limit) { json(res, 413, { ok: false, error: '请求体过大。' }); return } parts.push(chunk) }
        let body
        try { body = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}') } catch { throw new Error('请求 JSON 格式不正确。') }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('请求体必须是 JSON 对象。')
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
        return json(res, 200, { ok: true, ...await controller.action(url.pathname, body) })
      }
      if (req.method !== 'GET') return json(res, 405, { ok: false, error: '不支持的请求方法。' })
      if (url.pathname.startsWith('/api/')) return json(res, 404, { ok: false, error: '接口不存在。' })
      const isIndex = ['/', '/index.html', '/admin', '/admin/'].includes(url.pathname)
      if (isIndex && !openAccess && !authorized && !equals(url.searchParams.get('token'), token)) return json(res, 403, { ok: false, error: '请从直播助理启动入口打开控制台。' })
      const file = resolve(frontendDist, isIndex ? 'index.html' : '.' + decodeURIComponent(url.pathname))
      if (!file.startsWith(resolve(frontendDist) + sep)) return json(res, 404, { ok: false, error: '文件不存在。' })
      let data
      try { data = await readFile(file) } catch { return json(res, 404, { ok: false, error: isIndex ? '请先在项目根目录运行 npm run build。' : '文件不存在。' }) }
      if (isIndex) data = Buffer.from(data.toString('utf8').replace('</head>', `<script>window.__ASSISTANT_TOKEN__=${JSON.stringify(token)}</script></head>`))
      res.writeHead(200, { 'Content-Type': contentTypes[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(isIndex ? { 'Set-Cookie': `live_assistant_token=${token}; HttpOnly; SameSite=Strict; Path=/` } : {}) }); res.end(data)
    } catch (error) { if (!res.headersSent) json(res, error.name === 'AbortError' ? 409 : 400, { ok: false, error: error.name === 'AbortError' ? '操作已取消。' : error.message }) }
  })
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)) })
  await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(port, host, resolveListen) })
  const url = `http://${host}:${server.address().port}/?token=${token}`
  const close = async () => {
    if (closing) return; closing = true
    for (const client of clients) client.end(); clients.clear(); pendingStates.clear()
    await controller.close()
    for (const socket of sockets) socket.destroy()
    await new Promise(resolveClose => server.close(resolveClose))
  }
  controller.on('shutdown', () => setTimeout(() => close(), 100))
  return { server, controller, token, url, close }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const app = await createAssistantServer({ port: Number(process.env.PORT || 8765) })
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
