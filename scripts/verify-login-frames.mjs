import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { RoomBrowser } from '../backend/src/room-browser.js'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'

const directory = await mkdtemp(join(tmpdir(), 'login-frames-'))
process.env.LIVE_ASSISTANT_DATA = directory
const browser = await chromium.launch({ headless: true, ...(process.env.TEST_BROWSER_CHANNEL ? { channel: process.env.TEST_BROWSER_CHANNEL } : {}) })
const room = new RoomBrowser({ headless: true, contextFactory: async () => {
  const context = await browser.newContext()
  await context.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `
    <style>@keyframes pulse {from {opacity:.9} to {opacity:1}}
    @keyframes appear {from {opacity:.9} to {opacity:1}}
    #qr {animation:pulse 60s infinite} #panel {animation:appear 60s}</style>
    <button id="login" onclick="document.getElementById('panel').hidden=false">登录</button>
    <div id="panel" hidden><button onclick="document.getElementById('qr').hidden=false">扫码登录</button><div id="qr" class="login-qrcode" hidden>扫码登录（本地测试）<canvas id="qrcode" width="192" height="192"></canvas></div><input id="phone" placeholder="请输入手机号"></div>
    <div class="qrcode-sidebar">分享页面<canvas id="unrelated" width="240" height="240"></canvas></div>
    <button id="verify" style="position:fixed;left:36%;top:48%;width:28%;height:60px" onclick="window.verifyClicks=(window.verifyClicks||0)+1">接收短信验证码（本地测试）</button>
    <script>window.animationEvents=[]; window.inputStyleChanges=0;
    const qrCanvas=document.getElementById('qrcode'),ctx=qrCanvas.getContext('2d'); ctx.fillStyle='#fff';ctx.fillRect(0,0,192,192);ctx.fillStyle='#000';for(let y=16;y<176;y+=8)for(let x=16;x<176;x+=8)if((x+y)%24===0)ctx.fillRect(x,y,8,8);
    new MutationObserver(mutations => inputStyleChanges += mutations.length).observe(document.getElementById('phone'), {attributes:true, attributeFilter:['style']});
    document.addEventListener('animationcancel', e => animationEvents.push(e.type));
    document.addEventListener('animationend', e => animationEvents.push(e.type));</script>` } ))
  return context
} })
const controller = await new AssistantController({ protect: async () => '' }, room).initialize({ hotkey: false })
const app = await createAssistantServer({ controller, port: 0 })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(10000)
  const errors = []
  const popups = [], qrRequests = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('popup', popup => popups.push(popup.url()))
  page.on('request', request => { if (request.url().includes('target=login-qr')) qrRequests.push(request.url()) })
  await page.addInitScript(() => { window.externalOpens = 0; window.open = () => { window.externalOpens++; return null } })
  let captures = 0
  const original = room.viewFrame.bind(room)
  room.viewFrame = async (...args) => { const frame = await original(...args); captures++; return frame }
  await page.goto(app.url)
  await page.locator('#btnWelcomeLogin').click()
  await page.locator('#btnWelcomeCheckLogin').waitFor({ state: 'visible' })
  await delay(1500)
  assert.ok(captures > 0, '直接显示官方登录网页')
  assert.equal(await page.locator('dialog[open]').count(), 0)
  const panel = page.locator('#welcomeLoginMount #embeddedDouyinLogin')
  const image = panel.locator('img')
  await panel.waitFor({ state: 'visible' })
  await page.waitForFunction(() => document.querySelector('#embeddedDouyinLogin img')?.naturalWidth > 0)
  assert.equal(await panel.getByRole('heading', { name: '抖音网页登录', exact: true }).isVisible(), true)
  assert.equal(await room.accountPage.locator('#panel').isVisible(), true)
  assert.equal(await room.accountPage.locator('#qr').isVisible(), false, '不自动选择扫码登录页签')
  assert.equal(await page.locator('.douyin-login-qr, #btnRefreshLoginQr, #btnToggleLoginVerification').count(), 0)
  // Click through the preview instead of operating the hidden browser directly.
  const clickPreview = async (selector, scroll = true) => {
    if (scroll) await image.scrollIntoViewIfNeeded()
    const remote = await room.accountPage.locator(selector).boundingBox()
    const viewport = room.accountPage.viewportSize()
    const displayed = await image.boundingBox()
    const response = page.waitForResponse(res => res.url().endsWith('/api/room/view/input') && res.request().postDataJSON()?.type === 'up')
    await page.mouse.click(displayed.x + (remote.x + remote.width / 2) / viewport.width * displayed.width,
      displayed.y + (remote.y + remote.height / 2) / viewport.height * displayed.height)
    assert.equal((await response).status(), 200)
  }
  await clickPreview('#panel button')
  await room.accountPage.locator('#qr').waitFor({ state: 'visible', timeout: 5000 })
  await page.setViewportSize({ width: 1920, height: 600 })
  await page.evaluate(() => {
    document.activeElement.blur()
    const image = document.querySelector('#embeddedDouyinLogin img')
    window.scrollBy(0, image.getBoundingClientRect().top - 250)
  })
  const scrollBeforeClick = await page.evaluate(() => window.scrollY)
  await clickPreview('#verify', false)
  assert.equal(await page.evaluate(() => window.scrollY), scrollBeforeClick, '聚焦部分可见的登录画面不得滚动外层页面，避免点击坐标偏移')
  await room.accountPage.waitForFunction(() => window.verifyClicks === 1, null, { timeout: 5000 })
  for (const version of ['v1', 'v2']) {
    await page.locator('#btnWelcomeVersionTrigger').click()
    await page.getByRole('option', { name: version, exact: true }).click()
    await page.locator(`#welcomePage[data-hero-version="${version}"] #embeddedDouyinLogin`).waitFor({ state: 'visible' })
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 960 })
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
      await image.evaluate(element => element.blur())
      const before = await room.accountPage.evaluate(() => window.verifyClicks || 0)
      await clickPreview('#verify')
      await room.accountPage.waitForFunction(before => window.verifyClicks === before + 1, before, { timeout: 5000 })
    }
  }
  await clickPreview('#phone')
  await page.locator('#loginPageText').fill('123')
  await panel.getByRole('button', { name: '输入到页面', exact: true }).click()
  await room.accountPage.waitForFunction(() => document.getElementById('phone').value === '123')
  const animationStart = await room.accountPage.evaluate(() => document.getAnimations().map(a => a.currentTime))
  let fullCaptures = 0
  room.viewFrame = async (...args) => { const frame = await original(...args); fullCaptures++; return frame }
  const deadline = Date.now() + 10000
  while (fullCaptures < 4 && Date.now() < deadline) await delay(100)
  assert.ok(fullCaptures >= 4)
  assert.deepEqual(await room.accountPage.evaluate(() => animationEvents), [], '预览不得取消或提前完成登录动画')
  assert.equal(await room.accountPage.evaluate(() => inputStyleChanges), 0, '截图不得反复修改登录输入框样式')
  const animationEnd = await room.accountPage.evaluate(() => document.getAnimations().map(a => a.currentTime))
  assert.equal(animationEnd.length, animationStart.length)
  assert.ok(animationEnd.every((value, index) => value > animationStart[index] + 1500), '动画时间应连续前进')
  assert.equal(await room.accountPage.locator('#phone').inputValue(), '123')
  assert.equal(await room.accountPage.evaluate(() => document.activeElement.id), 'phone')

  // Neither a failed capture nor a corrupt image should erase the official page.
  room.viewFrame = async () => { throw new Error('临时截图失败') }
  await page.getByRole('status').filter({ hasText: '临时截图失败' }).waitFor()
  // Let an already pending successful response settle before comparing frames.
  const previous = await image.getAttribute('src')
  await delay(750)
  assert.equal(await image.getAttribute('src'), previous)
  assert.equal(await image.evaluate(el => el.complete && el.naturalWidth > 0), true)
  room.viewFrame = async () => Buffer.from('invalid jpeg')
  await page.getByRole('status').filter({ hasText: '临时截图失败' }).waitFor({ state: 'hidden' })
  assert.equal(await image.getAttribute('src'), previous)
  assert.equal(await image.evaluate(el => el.complete && el.naturalWidth > 0), true)
  room.viewFrame = original
  await page.waitForFunction(previous => document.querySelector('#embeddedDouyinLogin img')?.src !== previous, previous)
  await page.locator('#embeddedDouyinLogin [role="status"]').waitFor({ state: 'hidden' })
  // Verification remains visible in the official webpage without another panel.
  await room.accountPage.evaluate(() => {
    const challenge = document.createElement('div')
    challenge.id = 'captcha'
    challenge.textContent = '请在官方网页手动完成安全验证（本地测试）'
    document.body.append(challenge)
  })
  const beforeChallenge = await image.getAttribute('src')
  await page.waitForFunction(previous => document.querySelector('#embeddedDouyinLogin img')?.src !== previous, beforeChallenge)
  assert.equal(await panel.isVisible(), true)
  await mkdir('artifacts/login-web', { recursive: true })
  await page.screenshot({ path: 'artifacts/login-web/official-page.png', fullPage: true, animations: 'disabled' })
  await room.accountPage.locator('#captcha').evaluate(element => element.remove())
  room.acceptAccount({ nickname: '网页登录测试账号', user_id: 'web-test-account' })
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  await page.locator('#embeddedDouyinLogin').waitFor({ state: 'hidden' })
  assert.deepEqual(qrRequests, [])
  assert.deepEqual(popups, [])
  assert.equal(await page.evaluate(() => window.externalOpens), 0)
  assert.equal(new URL(page.url()).host, new URL(app.url).host, '登录全程停留在系统页面')
  assert.deepEqual(errors, [])
  console.log('PASS: 官方网页登录直接显示、不提取二维码、不强制扫码、两版首页及三种屏宽、同页验证、自动识别账号；预览保持动画与输入，截图失败自动恢复。使用本地模拟页面，未提交真实登录。')
} finally {
  await app.close()
  await browser.close()
  await rm(directory, { recursive: true, force: true })
}
