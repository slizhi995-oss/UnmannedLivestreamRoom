import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const directory = await mkdtemp(join(tmpdir(), 'live-dev-admin-'))
const output = 'artifacts/dev-admin'
await mkdir(output, { recursive: true })
let child, closed, url, browser, frontendPort
const start = async () => {
  let logs = ''
  url = undefined
  child = spawn(process.execPath, ['scripts/dev.mjs'], {
    windowsHide: true,
    env: { ...process.env, LIVE_ASSISTANT_DATA: directory, LIVE_ASSISTANT_NO_OPEN: '1', LIVE_ADMIN_PASSWORD: 'admin123', ...(frontendPort ? { FRONTEND_PORT: frontendPort } : {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  closed = new Promise(resolve => child.once('close', resolve))
  child.stdout.setEncoding('utf8').on('data', text => {
    logs += text
    url = logs.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+/)?.[0]
  })
  child.stderr.setEncoding('utf8').on('data', text => { logs += text })
  const deadline = Date.now() + 20000
  while (!url) {
    if (Date.now() > deadline || child.exitCode !== null) throw new Error('开发服务未就绪：' + logs)
    await delay(100)
  }
  frontendPort = new URL(url).port
}
const stop = async () => {
  if (!child || child.exitCode !== null) return
  if (url) {
    await fetch(new URL('/api/shutdown', url), {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assistant-Token': new URL(url).searchParams.get('token') }, body: '{}', signal: AbortSignal.timeout(5000),
    })
    let timer
    try {
      await Promise.race([closed, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('开发服务未正常退出')), 10000) })])
    } finally { clearTimeout(timer) }
  } else {
    if (process.platform === 'win32') await new Promise(resolve => spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).once('close', resolve))
    else child.kill('SIGTERM')
  }
}

try {
  await start()
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  const origin = new URL(url).origin
  const loginView = async () => {
    await page.waitForFunction(() => !document.getElementById('adminPage').hidden && !document.getElementById('adminLoginView').hidden)
    assert.equal(await page.locator('#adminLoginError').isVisible(), false)
  }
  const login = async () => {
    await page.locator('#inpAdminPassword').fill('admin123')
    await page.locator('#btnAdminLogin').click()
    await page.waitForFunction(() => !document.getElementById('adminConsoleView').hidden)
  }

  // No launch URL, cookies or sessionStorage: reproduce the reported /admin entry.
  await page.goto(`${origin}/admin`)
  await loginView()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('live-assistant-token')), new URL(url).searchParams.get('token'))
  assert.equal((await page.request.get(`${origin}/api/state`)).status(), 403)
  assert.equal((await page.request.post(`${origin}/api/admin/login`, { data: { username: 'admin', password: 'admin123' } })).status(), 403)
  const token = new URL(url).searchParams.get('token')
  assert.equal((await page.request.post(`${origin}/api/admin/login`, { headers: { 'X-Assistant-Token': token, Origin: 'https://untrusted.example' }, data: { username: 'admin', password: 'admin123' } })).status(), 403)
  assert.equal((await page.request.get(`${origin}/api/admin/state`, { headers: { 'X-Assistant-Token': token } })).status(), 401)

  await page.locator('#inpAdminPassword').fill('wrongpass')
  await page.locator('#btnAdminLogin').click()
  await page.waitForFunction(() => !document.getElementById('adminLoginError').hidden)
  assert.match(await page.locator('#adminLoginError').textContent(), /账号|密码/)
  await login()
  await page.screenshot({ path: `${output}/direct-admin-login.png`, animations: 'disabled' })
  await page.locator('#btnAdminLogout').click()
  await loginView()

  // A cached token and stale query parameter must not override this server's token.
  await page.evaluate(() => sessionStorage.setItem('live-assistant-token', 'expired-token'))
  await page.goto(`${origin}/admin/?token=expired-token`)
  await loginView()
  await login()

  // Existing tabs must recover after the service rotates its token on restart.
  await stop()
  await start()
  assert.equal(new URL(url).origin, origin)
  assert.notEqual(new URL(url).searchParams.get('token'), token)
  await page.reload()
  await loginView()
  await login()
  assert.equal(await page.evaluate(() => sessionStorage.getItem('live-assistant-token')), new URL(url).searchParams.get('token'))
  assert.deepEqual(errors, [])
  const report = { directAdminWithoutToken: 'passed', wrongPasswordRejected: 'passed', loginAndLogout: 'passed', staleStorageAndUrl: 'passed', refreshAfterRestart: 'passed', unauthenticatedRequestsRejected: 'passed', untrustedOriginRejected: 'passed', adminSessionRequired: 'passed', errors }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser?.close()
  await stop()
  await rm(directory, { recursive: true, force: true })
}
