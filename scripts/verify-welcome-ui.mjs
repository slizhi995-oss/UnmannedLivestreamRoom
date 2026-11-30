import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { FakeRoom } from '../backend/test/fixtures/fake-room.js'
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
  await page.goto(app.url); await page.waitForFunction(() => document.getElementById('inpProdName')?.value)
  assert.equal(await page.locator('#welcomePage').isVisible(), true)
  assert.equal(await page.locator('#workspacePage').isVisible(), false)
  return page
}
try {
  const page = await open()
  assert.equal(logins, 0)
  await page.screenshot({ path: `${output}/desktop.png`, animations: 'disabled' })
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: 900 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.equal(await page.locator('#btnWelcomeLogin').isVisible(), true)
    assert.equal(await page.locator('#btnWelcomeSkip').isVisible(), true)
    await page.screenshot({ path: `${output}/${width}.png`, fullPage: true, animations: 'disabled' })
  }
  await page.setViewportSize({ width: 1440, height: 960 })
  await page.locator('#btnWelcomeSkip').click()
  assert.equal(logins, 0)
  assert.equal(await page.locator('#workspacePage').isVisible(), true)
  assert.equal(await page.locator('#welcomePage').isVisible(), false)
  assert.equal(controller.state().room.account.logged_in, false)
  await page.locator('.nav-item[data-tab="product"]').click()
  await page.locator('#inpProdName').fill('跳过后编辑的商品')
  await page.locator('#btnSidebarLogin').click()
  await page.waitForFunction(() => !document.getElementById('btnSidebarLogin').disabled)
  if (await page.locator('#btnCloseLoginView').isVisible()) await page.locator('#btnCloseLoginView').click()
  assert.equal(logins, 1)
  loggedIn()
  await page.waitForFunction(() => document.getElementById('btnSidebarLogin').textContent === '抖音账号已登录')
  assert.equal(await page.locator('#inpProdName').inputValue(), '跳过后编辑的商品')
  assert.equal(await page.locator('#tab-product').isVisible(), true)

  // A fresh entry always shows the hero; an already verified account can continue.
  await page.reload(); await page.waitForFunction(() => document.getElementById('welcomeLoginLabel').textContent === '继续进入工作台')
  assert.equal(await page.locator('#welcomePage').isVisible(), true)
  await page.locator('#btnWelcomeLogin').click()
  assert.equal(await page.locator('#workspacePage').isVisible(), true)
  assert.equal(logins, 1)

  // First-time sign-in waits on the hero, then a verified SSE identity opens the workspace.
  loggedOut()
  const loginPage = await open()
  await loginPage.locator('#btnWelcomeLogin').click()
  await loginPage.waitForFunction(() => !document.getElementById('btnWelcomeCheckLogin').hidden)
  if (await loginPage.locator('#btnCloseLoginView').isVisible()) await loginPage.locator('#btnCloseLoginView').click()
  assert.equal(await loginPage.locator('#welcomePage').isVisible(), true)
  loggedIn()
  await loginPage.waitForFunction(() => !document.getElementById('workspacePage').hidden)
  assert.equal(await loginPage.locator('#welcomePage').isVisible(), false)

  // Manual account detection supports sites whose login state arrives late.
  loggedOut(); verifyOnCheck = true
  const checkPage = await open()
  await checkPage.locator('#btnWelcomeLogin').click()
  await checkPage.waitForFunction(() => !document.getElementById('btnWelcomeCheckLogin').hidden)
  if (await checkPage.locator('#btnCloseLoginView').isVisible()) await checkPage.locator('#btnCloseLoginView').click()
  await checkPage.locator('#btnWelcomeCheckLogin').click()
  await checkPage.waitForFunction(() => !document.getElementById('workspacePage').hidden)
  verifyOnCheck = false

  // Skipping while the login window is still waiting must also preserve the current page.
  loggedOut()
  const skippedLogin = await open()
  await skippedLogin.locator('#btnWelcomeLogin').click()
  await skippedLogin.waitForFunction(() => !document.getElementById('btnWelcomeCheckLogin').hidden)
  if (await skippedLogin.locator('#btnCloseLoginView').isVisible()) await skippedLogin.locator('#btnCloseLoginView').click()
  await skippedLogin.locator('#btnWelcomeSkip').click()
  await skippedLogin.locator('.nav-item[data-tab="product"]').click()
  await skippedLogin.locator('#inpProdName').fill('等待登录时继续编辑')
  loggedIn()
  await skippedLogin.waitForFunction(() => document.getElementById('btnSidebarLogin').textContent === '抖音账号已登录')
  assert.equal(await skippedLogin.locator('#tab-product').isVisible(), true)
  assert.equal(await skippedLogin.locator('#inpProdName').inputValue(), '等待登录时继续编辑')
  await skippedLogin.setViewportSize({ width: 390, height: 900 })
  await skippedLogin.evaluate(() => document.querySelector('.nav-item[data-tab="overview"]').click())
  assert.equal(await skippedLogin.locator('#btnDouyinLogin').isVisible(), true)

  // Failed/cancelled login leaves an explicit skip route and never invents authentication.
  loggedOut(); failLogin = true
  const errorPage = await open()
  await errorPage.locator('#btnWelcomeLogin').click()
  await errorPage.waitForFunction(() => document.getElementById('welcomeAuthStatus').dataset.state === 'error')
  assert.equal(await errorPage.locator('#welcomePage').isVisible(), true)
  assert.equal(controller.state().room.account.logged_in, false)
  await errorPage.locator('#btnWelcomeSkip').click()
  assert.equal(await errorPage.locator('#workspacePage').isVisible(), true)
  assert.deepEqual(errors, [])
  const report = { heroIsFirstPage: 'passed', skipWithoutLogin: 'passed', loginLaterPreservesEdits: 'passed', skipDuringLoginPreservesPage: 'passed', mobileLoginEntry: 'passed', verifiedLoginEntersWorkspace: 'passed', existingAccountContinue: 'passed', manualAccountCheck: 'passed', failedLoginCanSkip: 'passed', responsiveWidths: [390, 768, 1440], errors }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally { await browser.close(); await app.close(); await rm(directory, { recursive: true, force: true }) }
