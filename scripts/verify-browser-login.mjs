import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { RoomBrowser } from '../backend/src/room-browser.js'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'

const directory = await mkdtemp(join(tmpdir(), 'browser-login-'))
process.env.LIVE_ASSISTANT_DATA = directory
const home = `<!doctype html><meta charset="utf-8"><title>本地模拟网页登录</title>
  <header data-e2e="user-self" id="self"></header>
  <button id="login" onclick="document.getElementById('panel').hidden=false;this.hidden=true">登录</button>
  <div id="panel" role="dialog" hidden><h1>登录抖音（本地测试）</h1><input id="phone" placeholder="模拟账号"><button id="complete" onclick="localStorage.setItem('fixture-signed-in','yes');signedIn()">模拟完成登录</button></div>
  <script>function signedIn(){document.getElementById('self').innerHTML='<a href="/user/test-browser-account"><span data-e2e="user-nickname">浏览器登录测试号</span></a>';document.getElementById('panel').hidden=true;document.getElementById('login').hidden=true}if(localStorage.getItem('fixture-signed-in'))signedIn()</script>`
const fixture = await readFile(new URL('./fixtures/room.html', import.meta.url), 'utf8')
const room = new RoomBrowser({ headless: false })
const uiBrowser = await chromium.launch({ headless: true })
let app, restored
try {
  // Launch the production persistent browser with a real desktop window;
  // intercept all its network traffic before visiting any login page.
  await room.ensureContext()
  let navigations = 0
  const route = route => {
    if (route.request().isNavigationRequest()) navigations++
    const url = new URL(route.request().url())
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: url.hostname === 'live.douyin.com' && /^\/\d+\/?$/.test(url.pathname) ? fixture : home })
  }
  await room.context.route('**/*', route)
  const controller = await new AssistantController(undefined, room).initialize({ hotkey: false })
  app = await createAssistantServer({ controller, port: 0 })
  const page = await uiBrowser.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.url)
  await page.locator('#btnWelcomeLogin').click()
  await page.locator('#btnWelcomeCheckLogin').waitFor({ state: 'visible' })
  assert.equal(room.state().login_mode, 'browser')
  assert.equal(await page.locator('#loginPageText').count(), 0)
  assert.equal(await page.locator('#embeddedDouyinLogin').isVisible(), false)
  const loginPage = room.accountPage
  assert.equal(loginPage.url(), 'https://live.douyin.com/', '浏览器登录直接打开 live.douyin.com')
  assert.equal(await loginPage.locator('#panel').isVisible(), false, '专用浏览器交由用户手动打开登录，不自动点击官方页面')
  await loginPage.locator('#login').click()
  await loginPage.locator('#panel').waitFor({ state: 'visible' })
  await loginPage.locator('#phone').fill('模拟账号内容')
  const count = room.context.pages().length, before = navigations
  let focused = 0
  const focus = loginPage.bringToFront.bind(loginPage)
  loginPage.bringToFront = async () => { focused++; await focus() }
  const response = page.waitForResponse(response => response.url().endsWith('/api/douyin/login'))
  await page.locator('#btnWelcomeLogin').click()
  assert.equal((await response).status(), 200)
  assert.equal(focused, 1, '重复登录应聚焦已有浏览器窗口')
  assert.equal(room.accountPage, loginPage)
  assert.equal(room.context.pages().length, count)
  assert.equal(navigations, before, '重复登录不得刷新正在填写的网页')
  assert.equal(await loginPage.locator('#phone').inputValue(), '模拟账号内容')
  await loginPage.locator('#complete').click()
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  assert.equal(room.account.user_id, 'test-browser-account')
  assert.equal(await page.locator('#sidebarAccountNickname').textContent(), '浏览器登录测试号')
  assert.deepEqual(errors, [])
  await app.close(); app = null

  // Closing and reopening the actual browser must retain its own login storage.
  restored = new RoomBrowser({ headless: false })
  await restored.ensureContext()
  await restored.context.route('**/*', route)
  await restored.login()
  assert.equal(restored.account.user_id, 'test-browser-account')
  assert.equal(await restored.accountPage.locator('#panel').isVisible(), false)
  console.log('PASS: 真实桌面浏览器直接登录、无额外输入框、重复点击聚焦原窗口且保留输入、自动进入工作台、持久会话重启恢复；全程使用本地模拟网页。')
} finally {
  await app?.close()
  await room.close()
  await restored?.close()
  await uiBrowser.close()
  await rm(directory, { recursive: true, force: true })
}
