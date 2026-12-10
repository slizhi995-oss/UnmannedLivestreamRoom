import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { FakeRoom } from './fixtures/fake-room.mjs'
import { createAssistantServer } from '../backend/src/server.js'

const directory = await mkdtemp(join(tmpdir(), 'live-welcome-ui-'))
process.env.LIVE_ASSISTANT_DATA = directory
const room = new FakeRoom()
const loggedOut = () => { room.account = { logged_in: false, nickname: '', user_id: '', platform_id: '', message: '请在抖音窗口完成扫码登录。' }; room.emit('state', room.state()) }
loggedOut(); room.info.connected = false
let logins = 0, failLogin = false, verifyOnCheck = false
const loggedIn = () => { room.account = { logged_in: true, nickname: '首页测试账号', user_id: 'welcome-test', platform_id: 'test123', message: '已登录抖音。' }; room.emit('state', room.state()) }
room.login = async () => { logins++; if (failLogin) throw new Error('测试窗口无法打开'); return room.state() }
room.inspectAccount = async () => { if (verifyOnCheck) loggedIn(); return room.state() }
const controller = await new AssistantController({ protect: async () => '' }, room).initialize({ hotkey: false })
const app = await createAssistantServer({ controller, port: 0 })
const browser = await chromium.launch({ headless: true })
const output = 'artifacts/welcome-hero'
await mkdir(output, { recursive: true })
const errors = []
const open = async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.url); await page.waitForFunction(() => document.getElementById('inpProdPoints')?.value)
  assert.equal(await page.locator('#welcomePage').isVisible(), true)
  assert.equal(await page.locator('#workspacePage').isVisible(), false)
  return page
}
try {
  const page = await open()
  assert.equal(logins, 0)
  assert.equal(await page.locator('#btnWelcomeSkip').count(), 0)
  await page.locator('#welcomeTitle').click()
  assert.equal(await page.locator('#welcomePage').isVisible(), true)
  assert.equal(await page.locator('#workspacePage').isVisible(), false)
  assert.equal(await page.locator('#btnWelcomeAdmin').isVisible(), true)
  const loginBox = await page.locator('#btnWelcomeLogin').boundingBox()
  const adminBox = await page.locator('#btnWelcomeAdmin').boundingBox()
  assert.equal(adminBox.width < loginBox.width && adminBox.height < loginBox.height, true)
  await page.screenshot({ path: `${output}/desktop.png`, animations: 'disabled' })
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: 900 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.equal(await page.locator('#btnWelcomeLogin').isVisible(), true)
    assert.equal(await page.locator('#btnWelcomeAdmin').isVisible(), true)
    await page.screenshot({ path: `${output}/${width}.png`, fullPage: true, animations: 'disabled' })
  }
  await page.setViewportSize({ width: 1440, height: 960 })

  // Small Admin login button on welcome page opens Admin login view and back returns to welcome page.
  await page.locator('#btnWelcomeAdmin').click()
  await page.waitForFunction(() => !document.getElementById('adminPage').hidden && !document.getElementById('adminLoginView').hidden)
  assert.equal(await page.locator('#welcomePage').isVisible(), false)
  await page.locator('#btnAdminLoginBack').click()
  await page.waitForFunction(() => !document.getElementById('welcomePage').hidden && document.getElementById('adminPage').hidden)

  // Must log in before entering workspace; verified SSE identity opens workspace and shows account in sidebar.
  await page.locator('#btnWelcomeLogin').click()
  await page.waitForFunction(() => !document.getElementById('btnWelcomeCheckLogin').hidden)
  assert.equal(logins, 1)
  assert.equal(await page.locator('#welcomePage').isVisible(), true)
  assert.equal(await page.locator('#workspacePage').isVisible(), false)
  loggedIn()
  await page.waitForFunction(() => !document.getElementById('workspacePage').hidden)
  assert.equal(await page.locator('#welcomePage').isVisible(), false)
  assert.equal(await page.locator('#btnSidebarLogin, #btnOpenData, #btnShutdown').count(), 0)
  assert.equal(await page.locator('#sidebarAccountDock').isVisible(), true)
  assert.equal(await page.locator('#sidebarAccountNickname').textContent(), '首页测试账号')
  assert.equal(await page.locator('#sidebarAccountStatusText').textContent(), '已登录')
  assert.match(await page.locator('#sidebarAccountMeta').textContent(), /test123/)
  await page.screenshot({ path: `${output}/workspace-account-dock.png`, animations: 'disabled' })

  // Restored accounts enter automatically, including reload and new tabs.
  await page.reload()
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  assert.equal(await page.locator('#welcomePage').isVisible(), false)
  assert.equal(logins, 1, 'restored entry must not launch another login')
  assert.equal(await page.locator('#sidebarAccountNickname').textContent(), '首页测试账号')
  const restoredPage = await browser.newPage()
  restoredPage.on('pageerror', error => errors.push(error.message))
  await restoredPage.goto(app.url)
  await restoredPage.locator('#workspacePage').waitFor({ state: 'visible' })
  assert.equal(logins, 1)
  // An authenticated account must not redirect an active Admin page.
  const adminPage = await browser.newPage()
  adminPage.on('pageerror', error => errors.push(error.message))
  const adminUrl = new URL(app.url); adminUrl.hash = 'admin'
  await adminPage.goto(adminUrl.href)
  await adminPage.locator('#adminPage').waitFor({ state: 'visible' })
  await adminPage.waitForFunction(() => document.getElementById('sidebarAccountStatusText').textContent === '已登录')
  assert.equal(await adminPage.locator('#workspacePage').isVisible(), false)
  await adminPage.close(); await restoredPage.close()

  // Session expiration while inside workspace returns to login page.
  loggedOut()
  await page.waitForFunction(() => !document.getElementById('welcomePage').hidden && document.getElementById('workspacePage').hidden)

  // A login completed outside this tab must also enter automatically.
  loggedIn()
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  assert.equal(logins, 1, 'SSE confirmation must not require another login click')
  loggedOut()
  await page.locator('#welcomePage').waitFor({ state: 'visible' })

  // Manual account detection supports sites whose login state arrives late.
  loggedOut(); verifyOnCheck = true
  const checkPage = await open()
  await checkPage.locator('#btnWelcomeLogin').click()
  await checkPage.waitForFunction(() => !document.getElementById('btnWelcomeCheckLogin').hidden)
  if (await checkPage.locator('#btnCloseLoginView').isVisible()) await checkPage.locator('#btnCloseLoginView').click()
  await checkPage.locator('#btnWelcomeCheckLogin').click()
  await checkPage.waitForFunction(() => !document.getElementById('workspacePage').hidden)
  assert.equal(await checkPage.locator('#sidebarAccountNickname').textContent(), '首页测试账号')
  verifyOnCheck = false

  // Failed/cancelled login stays on login page with no skip route.
  loggedOut(); failLogin = true
  const errorPage = await open()
  await errorPage.locator('#btnWelcomeLogin').click()
  await errorPage.waitForFunction(() => document.getElementById('welcomeAuthStatus').dataset.state === 'error')
  assert.equal(await errorPage.locator('#welcomePage').isVisible(), true)
  assert.equal(await errorPage.locator('#workspacePage').isVisible(), false)
  assert.equal(controller.state().room.account.logged_in, false)
  assert.deepEqual(errors, [])
  const report = { heroIsFirstPage: 'passed', loginRequiredBeforeEntry: 'passed', oldDockButtonsRemoved: 'passed', sidebarAccountDisplayed: 'passed', mobileLoginEntry: 'passed', verifiedLoginEntersWorkspace: 'passed', restoredAccountAutoEntry: 'passed', newTabAutoEntry: 'passed', externalLoginAutoEntry: 'passed', adminRoutePreserved: 'passed', sessionExpiryReturnsToLogin: 'passed', manualAccountCheck: 'passed', failedLoginStaysOnLogin: 'passed', responsiveWidths: [390, 768, 1440], errors }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally { await browser.close(); await app.close(); await rm(directory, { recursive: true, force: true }) }
