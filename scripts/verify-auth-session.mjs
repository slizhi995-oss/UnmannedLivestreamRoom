import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { RoomBrowser } from '../backend/src/room-browser.js'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'
import { wait } from '../backend/src/windows.js'

const directory = await mkdtemp(join(tmpdir(), 'auth-session-'))
process.env.LIVE_ASSISTANT_DATA = directory
const channel = process.env.TEST_BROWSER_CHANNEL || 'chrome'
const browser = await chromium.launch({ headless: true, channel })
const fixture = await readFile(new URL('./fixtures/room.html', import.meta.url), 'utf8')
const guest = `<!doctype html><meta charset="utf-8"><header data-e2e="user-self" id="self"></header>
<button id="login" onclick="document.getElementById('panel').hidden=false">登录</button>
<div id="panel" role="dialog" hidden><h1>登录抖音</h1><button id="complete" onclick="signIn()">模拟完成登录</button></div>
<script>function signIn(){document.cookie='fixture_auth=yes; Domain=.douyin.com; Path=/';localStorage.setItem('fixture','saved');document.getElementById('self').innerHTML='<a href="/user/current-account"><span data-e2e="user-nickname">登录测试号</span></a>';document.getElementById('panel').hidden=true;document.getElementById('login').hidden=true}if(document.cookie.includes('fixture_auth=yes'))signIn()</script>`
let slowNavigation = null
const room = new RoomBrowser({ headless: true })
let releasePreparation
let preparation = new Promise(resolve => { releasePreparation = resolve })
const openWebLogin = room.openWebLogin.bind(room)
room.openWebLogin = async (...args) => {
  await openWebLogin(...args)
  if (preparation) await preparation
}
const createContext = room.createContext.bind(room)
room.createContext = async () => {
  const context = await createContext()
  await context.route('**/*', async route => {
    if (slowNavigation) await slowNavigation
    const url = new URL(route.request().url())
    const live = url.hostname === 'live.douyin.com' && /^\/\d+\/?$/.test(url.pathname)
    await route.fulfill({ contentType: 'text/html; charset=utf-8', body: live ? fixture : guest }).catch(() => {})
  })
  return context
}
const controller = await new AssistantController({ protect: async () => '' }, room).initialize({ hotkey: false })
controller.product.points = '登录会话回归测试话术'
controller.engine.speakerFactory = () => ({ prepare: async () => ({ play: signal => wait(60000, signal) }), speak: async () => {} })
let app = await createAssistantServer({ controller, port: 0 })
const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
page.setDefaultTimeout(12000)
const errors = []
page.on('pageerror', error => errors.push(error.message))
try {
  await page.goto(app.url)
  await page.locator('#btnWelcomeLogin').click()
  await page.locator('#welcomeLoginMount #embeddedDouyinLogin').waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.querySelector('#embeddedDouyinLogin img')?.naturalWidth > 0)
  await room.accountPage.locator('#complete').waitFor({ state: 'visible' })
  assert.equal(room.accountPage.url(), 'https://live.douyin.com/', 'initial login opens live.douyin.com directly')
  // Reproduce the real identity-verification freeze: the login request is
  // pending but its visible official page must already accept user input.
  assert.equal(controller.jobs, 1)
  const image = page.locator('#embeddedDouyinLogin img')
  await image.scrollIntoViewIfNeeded()
  const displayed = await image.boundingBox(), remote = await room.accountPage.locator('#complete').boundingBox()
  const size = room.accountPage.viewportSize()
  const inputResponses = []
  page.on('response', response => { if (response.url().endsWith('/api/room/view/input')) inputResponses.push(response.status()) })
  await page.mouse.click(displayed.x + (remote.x + remote.width / 2) / size.width * displayed.width,
    displayed.y + (remote.y + remote.height / 2) / size.height * displayed.height)
  await room.accountPage.locator('#self a').waitFor()
  await page.waitForFunction(() => document.querySelector('#embeddedDouyinLogin img')?.naturalWidth > 0)
  releasePreparation(); preparation = null
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  assert.deepEqual(inputResponses, [200, 200], 'both pointer events must work while login preparation holds the job lock')
  assert.equal(room.account.user_id, 'current-account')
  let releaseAccountCheck
  const accountCheckWait = new Promise(resolve => { releaseAccountCheck = resolve })
  const accountCheck = controller.job(async () => { await accountCheckWait; return room.inspectAccount() })
  try {
    for (const type of ['down', 'up']) {
      const response = await fetch(new URL('/api/room/view/input', app.url), {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assistant-Token': app.token },
        body: JSON.stringify({ target: 'login', type, x: 0.05, y: 0.95 }),
      })
      assert.equal(response.status, 200, 'account checks must not reject mouse-up and leave the pointer pressed')
    }
  } finally { releaseAccountCheck(); await accountCheck }
  const accountPage = room.accountPage
  await page.locator('#inpRoomUrl').fill('https://live.douyin.com/12345')
  await page.locator('#btnOpenRoom').click()
  await page.waitForFunction(() => !document.getElementById('btnOpenRoom').disabled)
  assert.equal(room.state().status, 'ready')
  assert.equal((await room.context.cookies('https://live.douyin.com')).some(c => c.name === 'fixture_auth'), true, 'homepage and room share the authenticated cookie jar')
  const livePage = room.page
  assert.equal(livePage, accountPage, 'room connection reuses the live.douyin.com login tab to avoid multi-tab conflict')
  assert.equal(room.context.pages().length, 1, 'only one live.douyin.com tab stays open')
  // A visible wrapper may contain a hidden login placeholder. It is not a prompt.
  await livePage.evaluate(() => {
    const composer = document.getElementById('composer')
    window.savedComposer = composer.innerHTML
    composer.innerHTML = '<div style="height:60px"><span hidden>需先登录，才能开始聊天</span></div>'
  })
  await room.inspect()
  assert.equal(room.state().status, 'ready', 'hidden login placeholder must not invalidate the account')
  assert.equal(room.account.logged_in, true)
  // The status can change while the account fingerprint is unchanged (null).
  await livePage.locator('[data-e2e="user-self"]').evaluate(el => el.remove())
  await room.inspect()
  await livePage.evaluate(() => { document.getElementById('composer').innerHTML = '<div>需先登录，才能开始聊天</div>' })
  await room.inspect()
  assert.equal(room.account.logged_in, false, 'an explicit live-page prompt invalidates the homepage identity')
  await room.inspectAccount()
  assert.equal(room.account.logged_in, false, 'the old homepage cannot restore a failed live-page login')
  const profileResponse = source => ({
    url: () => 'https://live.douyin.com/webcast/user/me/',
    request: () => ({ frame: () => ({ page: () => source }) }),
    json: async () => ({ status_code: 0, data: { nickname: '登录测试号', sec_uid: 'current-account', display_id: 'live123' } }),
  })
  await room.observeAccount(profileResponse(accountPage))
  assert.equal(room.account.logged_in, false, 'a stale homepage profile response cannot bypass the live-page prompt')
  await page.locator('#welcomePage').waitFor({ state: 'visible' })
  // Even stale self DOM must not override an explicit prompt on the same page.
  await livePage.evaluate(() => {
    const header = document.createElement('header')
    header.innerHTML = '<div data-e2e="user-self"><a href="/user/current-account"><span data-e2e="user-nickname">登录测试号</span></a></div>'
    document.body.prepend(header)
    const button = document.createElement('button');button.id='login';button.textContent='登录'
    button.onclick=()=>{ document.getElementById('composer').innerHTML=window.savedComposer;button.remove() }
    document.body.append(button)
  })
  await room.inspect()
  assert.equal(room.account.logged_in, false)
  const pages = room.context.pages().length
  await page.locator('#btnWelcomeLogin').click()
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  assert.equal(room.page, livePage)
  assert.equal(room.accountPage, accountPage)
  assert.equal(room.context.pages().length, pages, 'recovery reuses the existing live page')
  assert.equal(room.state().status, 'ready')
  // A self-profile response may be the only identity exposed after recovery.
  await livePage.locator('[data-e2e="user-self"]').evaluate(el => el.remove())
  room.account = { ...room.account, logged_in: false }
  room.info.status = 'login_required'
  await room.observeAccount(profileResponse(livePage))
  assert.equal(room.account.logged_in, true, 'fresh self-profile responses inspect the live page instead of trusting its old status')
  assert.equal(room.state().status, 'ready')
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  // Running work must be cancelled before logout deletes the profile.
  await page.locator('#btnStart').click()
  await page.waitForFunction(() => document.getElementById('workspaceRunBadge').textContent === '助理运行中')
  await page.locator('#btnDouyinLogout').click({ trial: true })
  await mkdir('artifacts/auth-session', { recursive: true })
  await page.screenshot({ path: 'artifacts/auth-session/desktop.png', animations: 'disabled' })
  await page.setViewportSize({ width: 390, height: 900 })
  await page.screenshot({ path: 'artifacts/auth-session/mobile.png', animations: 'disabled', fullPage: true })
  await page.locator('#btnMobileDouyinLogout').click()
  await page.locator('#welcomeAuthStatus').filter({ hasText: '已退出登录，抖音会话已清除。' }).waitFor()
  assert.equal(controller.engine.running, false)
  assert.equal(room.account.logged_in, false)
  assert.equal(room.context, null)
  await room.observeAccount(profileResponse(livePage))
  assert.equal(room.account.logged_in, false, 'late profile responses cannot revive a closed session')
  assert.equal(room.state().url, '')
  assert.equal(controller.settings.room_url, '')
  assert.equal(controller.product.points, '登录会话回归测试话术', 'logout preserves business configuration')
  await page.screenshot({ path: 'artifacts/auth-session/logged-out.png', animations: 'disabled' })
  await page.setViewportSize({ width: 1440, height: 960 })
  await assert.rejects(stat(join(directory, 'room-browser-profile')), { code: 'ENOENT' })
  await page.reload()
  await page.locator('#welcomeLoginLabel').filter({ hasText: '抖音账号登录' }).waitFor()
  await page.locator('#btnWelcomeLogin').click()
  await page.locator('#btnWelcomeCheckLogin').waitFor({ state: 'visible' })
  assert.equal(room.account.logged_in, false)
  assert.equal((await room.context.cookies()).some(c => c.name === 'fixture_auth'), false)
  assert.equal(await room.accountPage.evaluate(() => localStorage.getItem('fixture')), null)
  // Cancellation works during a pending navigation and cannot restore late state.
  await page.locator('#btnWelcomeLogout').click()
  await page.locator('#welcomeAuthStatus').filter({ hasText: '已退出登录，抖音会话已清除。' }).waitFor()
  let releaseNavigation
  slowNavigation = new Promise(resolve => { releaseNavigation = resolve })
  await page.locator('#btnWelcomeLogin').click()
  await page.locator('#btnWelcomeLogout').filter({ hasText: '取消登录' }).waitFor()
  const logout = page.waitForResponse(r => r.url().endsWith('/api/douyin/logout'))
  await page.locator('#btnWelcomeLogout').click()
  assert.equal((await logout).status(), 200)
  releaseNavigation(); slowNavigation = null
  await page.locator('#welcomeAuthStatus').filter({ hasText: '已退出登录，抖音会话已清除。' }).waitFor()
  assert.equal(controller.jobs, 0)
  assert.equal(room.context, null)
  assert.equal(room.account.logged_in, false)
  await app.close(); app = null
  const restarted = new AssistantController({ protect: async () => '' }, new RoomBrowser({ headless: true }))
  await restarted.initialize({ hotkey: false })
  assert.equal(restarted.room.account.logged_in, false)
  assert.equal(restarted.settings.room_url, '')
  assert.equal(restarted.product.points, '登录会话回归测试话术')
  await restarted.close()
  assert.deepEqual(errors, [])
  console.log('PASS: shared persistent login, hidden-prompt filtering, live-page invalidation, same-page recovery, logout while running, profile removal, reload/restart, pending-login cancellation; all Douyin traffic intercepted locally.')
} finally {
  releasePreparation?.()
  await app?.close()
  await room.close()
  await browser.close()
  await rm(directory, { recursive: true, force: true })
}
