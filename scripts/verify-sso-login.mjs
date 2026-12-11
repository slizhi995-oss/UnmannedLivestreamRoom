import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createAssistantServer } from '../backend/src/server.js'

// 离线验证工作台单点登录(POST /api/auth/sso + /?ticket= 外壳页签发)：
// 不启动真实工作台，用进程内 fetch 桩模拟 /internal/api/sso/tickets/:ticket 一次性消费契约
// (200→{user:{id,name,role}}、404→票据无效、403→令牌错)，服务绑定在临时回环端口并随用随关。

const previousEnv = {}
for (const key of ['WORKBENCH_ORIGIN', 'LIVE_SSO_SERVICE_TOKEN', 'HR_SERVICE_TOKEN']) {
  previousEnv[key] = process.env[key]
  delete process.env[key]
}
const restoreEnv = () => {
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

// 进程内工作台桩：一次性票据表 + 服务令牌校验，覆盖 200/404/403 与连接失败分支。
const SERVICE_TOKEN = 'sso-test-service-token'
const tickets = new Map()
const issueTicket = (id, name, role) => {
  const ticket = (id === 'replay' ? 'c' : tickets.size === 0 ? 'a' : 'b').repeat(48).slice(0, 48)
  tickets.set(ticket, { id, name, role })
  return ticket
}
const realFetch = globalThis.fetch
let workbenchDown = false
const fakeFetch = async (url, options = {}) => {
  const target = new URL(url)
  if (!target.pathname.startsWith('/internal/api/sso/tickets/')) return realFetch(url, options)
  if (workbenchDown) throw new TypeError('fetch failed (simulated)')
  const ticket = target.pathname.split('/').pop()
  if ((options.headers?.Authorization || '') !== `Bearer ${SERVICE_TOKEN}`) {
    return new Response(JSON.stringify({ error: '没有访问权限' }), { status: 403 })
  }
  const entry = tickets.get(ticket)
  tickets.delete(ticket)
  if (!entry) return new Response(JSON.stringify({ error: 'ticket无效或已过期' }), { status: 404 })
  return new Response(JSON.stringify({ user: entry }), { status: 200 })
}
globalThis.fetch = fakeFetch

const controller = new EventEmitter()
controller.bridge = {}
controller.state = () => ({ room: { account: {} } })
controller.adminUsername = () => 'admin'
controller.adminAction = async () => ({})
controller.action = async () => ({})
controller.close = async () => {}

const app = await createAssistantServer({ controller, port: 0, token: 'assistant-test-token' })
const base = `http://127.0.0.1:${app.server.address().port}`

try {
  const adminTicket = issueTicket('wb-1', '管理员甲', 'admin')
  const viewerTicket = issueTicket('wb-2', '观众乙', 'viewer')
  assert.equal(adminTicket, 'a'.repeat(48))
  assert.equal(viewerTicket, 'b'.repeat(48))

  // 1. 外壳页：无会话带 ticket 形参 → 放行但不注入令牌、不下发 cookie
  const shell = await fetch(`${base}/?ticket=${adminTicket}`)
  assert.equal(shell.status, 200)
  assert.equal((await shell.text()).includes('__ASSISTANT_TOKEN__'), false, 'ticket 外壳页不得注入控制台令牌')
  assert.equal(shell.headers.get('set-cookie'), null, 'ticket 外壳页不得下发会话 cookie')

  // 2. 无会话无 ticket → 仍然 403 拒绝
  assert.equal((await fetch(`${base}/`)).status, 403)

  // 3. 管理员票据换取：200 + 控制台令牌/管理员令牌 + 两枚会话 cookie，角色映射 admin
  process.env.WORKBENCH_ORIGIN = 'http://127.0.0.1:4170'
  process.env.LIVE_SSO_SERVICE_TOKEN = SERVICE_TOKEN
  const adminRes = await fetch(`${base}/api/auth/sso`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: adminTicket }),
  })
  assert.equal(adminRes.status, 200)
  const adminBody = await adminRes.json()
  assert.equal(adminBody.ok, true)
  assert.deepEqual(adminBody.user, { id: 'wb-1', name: '管理员甲', role: 'admin' })
  assert.equal(adminBody.token, 'assistant-test-token', '控制台会话必须复用现有登录令牌')
  assert.equal(typeof adminBody.admin_token, 'string')
  assert.equal(adminBody.username, 'admin')
  const adminCookies = adminRes.headers.getSetCookie()
  assert.ok(adminCookies.some(c => c.startsWith('live_assistant_token=assistant-test-token;')), '控制台 cookie 与打开控制台同路')
  assert.ok(adminCookies.some(c => c.startsWith('live_admin_token=')), '管理员追加 live_admin_token cookie')
  assert.ok(adminCookies.every(c => c.includes('HttpOnly') && c.includes('SameSite=Strict')))

  // 4. 管理员会话与 /api/admin/login 同路：签发后可访问 /api/admin/*（经控制台令牌校验）
  const adminState = await fetch(`${base}/api/admin/state`, { headers: { 'X-Assistant-Token': adminBody.token, 'X-Admin-Token': adminBody.admin_token } })
  assert.equal(adminState.status, 200, 'SSO 签发的管理员会话必须能访问 Admin 接口')

  // 5. viewer 票据换取：仅控制台会话，无管理员令牌；Admin 接口仍被拒(权限最小层)
  const viewerRes = await fetch(`${base}/api/auth/sso`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: viewerTicket }),
  })
  assert.equal(viewerRes.status, 200)
  const viewerBody = await viewerRes.json()
  assert.deepEqual(viewerBody.user, { id: 'wb-2', name: '观众乙', role: 'viewer' })
  assert.equal(viewerBody.admin_token, undefined)
  const viewerCookies = viewerRes.headers.getSetCookie()
  assert.equal(viewerCookies.length, 1)
  assert.ok(viewerCookies[0].startsWith('live_assistant_token='))
  const viewerAdmin = await fetch(`${base}/api/admin/state`, { headers: { 'X-Assistant-Token': viewerBody.token } })
  assert.equal(viewerAdmin.status, 401, 'viewer 层不得访问 Admin 接口')

  // 6. 一次性：同一票据重复消费 → 401 统一口径文案
  const replay = issueTicket('replay', '重放丙', 'admin')
  assert.equal(replay, 'c'.repeat(48))
  const first = await fetch(`${base}/api/auth/sso`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: replay }) })
  assert.equal(first.status, 200)
  const second = await fetch(`${base}/api/auth/sso`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: replay }) })
  assert.equal(second.status, 401)
  assert.equal((await second.json()).error, '单点登录票据无效或已过期，请从工作台重新进入。')

  // 7. 服务令牌错误(403)对外同样是 401 统一口径
  process.env.LIVE_SSO_SERVICE_TOKEN = 'wrong-token'
  const badToken = await fetch(`${base}/api/auth/sso`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: 'd'.repeat(48) }) })
  assert.equal(badToken.status, 401)
  assert.equal((await badToken.json()).error, '单点登录票据无效或已过期，请从工作台重新进入。')

  // 8. 工作台不可达 → 502
  workbenchDown = true
  const down = await fetch(`${base}/api/auth/sso`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: 'e'.repeat(48) }) })
  assert.equal(down.status, 502)
  assert.match((await down.json()).error, /无法连接工作台/)
  workbenchDown = false

  // 9. 缺票据/畸形票据 → 400；未配置服务令牌 → 500
  delete process.env.LIVE_SSO_SERVICE_TOKEN
  delete process.env.HR_SERVICE_TOKEN
  const missing = await fetch(`${base}/api/auth/sso`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) })
  assert.equal(missing.status, 400)
  assert.match((await missing.json()).error, /缺少单点登录票据/)
  const malformed = await fetch(`${base}/api/auth/sso`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: 'not-a-ticket' }) })
  assert.equal(malformed.status, 400)
  const unconfigured = await fetch(`${base}/api/auth/sso`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: 'f'.repeat(48) }) })
  assert.equal(unconfigured.status, 500)
  assert.match((await unconfigured.json()).error, /未配置单点登录服务令牌/)

  // 10. HR_SERVICE_TOKEN 回退生效
  process.env.HR_SERVICE_TOKEN = SERVICE_TOKEN
  const fallbackTicket = tickets.size === 0 ? issueTicket('wb-3', '回退丁', 'viewer') : [...tickets.keys()][0]
  const fallback = await fetch(`${base}/api/auth/sso`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket: fallbackTicket }) })
  assert.equal(fallback.status, 200, 'HR_SERVICE_TOKEN 回退必须生效')

  // 11. 带 ?token= 的正常入口不受影响：注入令牌并下发 cookie
  const granted = await fetch(`${base}/?token=assistant-test-token`)
  assert.equal(granted.status, 200)
  assert.ok((await granted.text()).includes('__ASSISTANT_TOKEN__'))
  assert.ok(granted.headers.getSetCookie().some(c => c.startsWith('live_assistant_token=')))

  console.log('PASS: workbench SSO shell-page gating, admin/viewer role sessions on the existing login path, one-time replay, unified 401 wording, 400/401/502/500 failures, HR_SERVICE_TOKEN fallback, and the ?token= entry remain intact.')
} finally {
  globalThis.fetch = realFetch
  restoreEnv()
  await app.close()
}
