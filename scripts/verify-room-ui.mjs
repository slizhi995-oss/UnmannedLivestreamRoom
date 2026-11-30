import assert from 'node:assert/strict'
import { readFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { RoomBrowser } from '../backend/src/room-browser.js'
import { createAssistantServer } from '../backend/src/server.js'

const data = await mkdtemp(join(tmpdir(), 'live-room-ui-'))
process.env.LIVE_ASSISTANT_DATA = data
const fixture = await readFile(new URL('../backend/test/fixtures/room.html', import.meta.url), 'utf8')
const browser = await chromium.launch({ headless: true })
let contexts = 0
const room = new RoomBrowser({ contextFactory: async () => {
  contexts++
  const context = await browser.newContext({ offline: true })
  // All room traffic is intercepted: this verification never reaches Douyin.
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    const mobile = 'https://webcast.amemv.com/douyin/webcast/reflow/7713868908020763442?web_rid=12345'
    const body = url.hostname === 'v.douyin.com' ? `<script>location.replace(${JSON.stringify(mobile)})</script>` : fixture
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body })
  })
  return context
} })
let shown = 0
const originalShow = room.show.bind(room)
room.show = async (...args) => { shown++; return originalShow(...args) }
const controller = await new AssistantController({ protect: async () => '' }, room).initialize({ hotkey: false })
controller.settings.work_mode = 'desktop'
const app = await createAssistantServer({ controller, port: 0 })
const output = 'artifacts/room-connection'
await mkdir(output, { recursive: true })
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } }), errors = []
  page.setDefaultTimeout(15000)
  const embeddedRequests = []
  page.on('request', request => { if (request.url().includes('/api/room/view/')) embeddedRequests.push(request.url()) })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.url); await page.waitForFunction(() => document.getElementById('inpProdName')?.value)
  await page.locator('#btnWelcomeSkip').click()
  assert.equal(await page.locator('[data-select]').count(), 0)
  assert.equal(await page.locator('.nav-item[data-tab="screen"], #tab-screen, input[name="work_mode"], #workModeBadge').count(), 0)
  assert.equal(await page.locator('#tab-overview h1').textContent(), '开播工作台')
  assert.deepEqual(await page.locator('#tab-overview > .card > .card-header h2').allTextContents(), ['直播间连接', '可解析观众评论', '播报过程'])
  assert.equal(await page.locator('#tab-overview #screenOcrRaw, #tab-overview .readiness-grid, #tab-overview .kpi-strip').count(), 0)
  for (const id of ['inpRoomUrl', 'screenRegionText', 'screenTargetText', 'screenParsedComments']) {
    assert.equal(await page.locator(`#tab-overview #${id}`).count(), 1)
  }
  controller.record('log', '配置变更不应混入播报过程')
  controller.record('broadcast_state', '第 1 轮 · 连续播放完整话术')
  controller.record('speech', '播报过程测试话术')
  await page.waitForFunction(() => document.getElementById('broadcastState').textContent.includes('第 1 轮'))
  await page.waitForFunction(() => document.getElementById('overviewLogFeed').textContent.includes('播报过程测试话术'))
  assert.doesNotMatch(await page.locator('#overviewLogFeed').textContent(), /配置变更不应混入/)
  await page.locator('#btnDouyinLogin').click()
  await page.waitForFunction(() => document.getElementById('douyinAccountText').textContent.includes('登录测试号'))
  await page.locator('#inpRoomUrl').fill('0- #在抖音，记录美好生活#【YY_hjk】正在直播，复制 https\\://v.douyin.com/SZuVr4vAU5g/ 2@1.com :8pm')
  await page.locator('#btnOpenRoom').click()
  await page.waitForFunction(() => document.getElementById('screenRegionBadge').textContent === '自动读取中')
  // The room emits readiness before the connect HTTP response updates the URL.
  await page.waitForFunction(() => document.getElementById('inpRoomUrl').value === 'https://live.douyin.com/12345')
  assert.equal(contexts, 1)
  assert.equal(await page.locator('#inpRoomUrl').inputValue(), 'https://live.douyin.com/12345')
  assert.equal(controller.settings.room_url, 'https://live.douyin.com/12345')
  await page.locator('#btnShowRoom').click()
  assert.equal(shown, 1)
  assert.equal(await page.locator('#embeddedRoom, .room-view-dialog').count(), 0)
  assert.match(await page.locator('#btnShowRoom').textContent(), /外部/)
  assert.deepEqual(embeddedRequests, [])
  await page.screenshot({ path: `${output}/external-room-controls.png`, animations: 'disabled' })
  assert.equal(room.page.url(), 'https://live.douyin.com/12345')
  assert.match(await page.locator('#screenTargetText').textContent(), /登录测试号/)
  await page.locator('#screenConnectionStatus').scrollIntoViewIfNeeded()
  assert.equal(await page.locator('#tab-overview').getAttribute('class'), 'tab-panel active')
  assert.equal(await page.locator('#screenConnectionStatus').evaluate(el => {
    const rect = el.getBoundingClientRect(), main = document.querySelector('.main-content').getBoundingClientRect()
    return rect.top >= main.top - 1 && rect.top < main.bottom
  }), true)
  await page.waitForFunction(() => document.getElementById('screenParsedComments').textContent.includes('观众甲'))
  await page.locator('.nav-item[data-tab="product"]').click()
  assert.equal(await page.locator('#inpOwnNames').count(), 0)
  await page.locator('#btnSaveProduct').click()
  await page.waitForFunction(() => document.getElementById('workspacePage').dataset.dirty === 'false')
  assert.equal(controller.settings.work_mode, 'desktop')
  assert.equal(controller.settings.own_names, '')
  await page.locator('.nav-item[data-tab="overview"]').click()
  await room.page.evaluate(() => window.addComment('新观众', '什么时候发货', 'live-new'))
  await room.inspect()
  await page.waitForFunction(() => document.getElementById('screenParsedComments').textContent.includes('新观众'))
  // Start reads and replies using the logged-in account, without OCR or coordinates.
  await page.locator('#btnStart').click()
  await page.waitForFunction(() => Number(document.getElementById('logCountDelivered').textContent) >= 1)
  assert.ok(await room.page.evaluate(() => window.submissions >= 1))
  assert.ok(await room.page.evaluate(() => window.replySubmissions.length >= 1))
  await room.page.evaluate(() => {
    document.querySelector('[data-e2e="user-nickname"]').textContent = '切换后的账号'
    document.querySelector('[data-e2e="user-self"] a').href = '/user/another-account'
  })
  await room.inspect()
  await page.waitForFunction(() => !document.getElementById('btnStart').disabled)
  assert.match(await page.locator('#douyinAccountText').textContent(), /切换后的账号/)
  await page.evaluate(() => document.querySelectorAll('.toast').forEach(el => el.remove()))
  await page.locator('#screenParsedComments').scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${output}/comments.png`, animations: 'disabled' })
  await page.locator('.nav-item[data-tab="overview"]').click()
  await page.evaluate(() => document.querySelector('.main-content').scrollTop = 0)
  await page.screenshot({ path: `${output}/account.png`, animations: 'disabled' })
  await page.setViewportSize({ width: 390, height: 900 })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.locator('#screenParsedComments').scrollIntoViewIfNeeded()
  assert.equal(await page.locator('#roomRunActions').evaluate(el => {
    const rect = el.getBoundingClientRect()
    return rect.left >= 0 && rect.right <= innerWidth
  }), true)
  await page.screenshot({ path: `${output}/mobile-workspace.png`, animations: 'disabled' })
  // Selecting a different voice survives live status updates. Background voice
  // actions stay disabled until completion and expose failures in the page.
  await page.setViewportSize({ width: 1500, height: 1100 })
  controller.settings.voice_profiles = ['voice-a', 'voice-b'].map(voice_id => ({ voice_id, name: voice_id, model: controller.settings.voice_model, api_base: controller.settings.voice_api_base, status: 'OK' }))
  controller.settings.clone_voice_id = 'voice-a'
  controller.notify()
  await page.locator('.nav-item[data-tab="voice"]').click()
  await page.locator('input[name="selected_clone_voice"][value="voice-b"]').check()
  controller.record('log', '测试音色选择保留')
  await page.waitForFunction(() => document.querySelector('input[name="selected_clone_voice"][value="voice-b"]')?.checked)
  let releaseSync, syncStarted
  const began = new Promise(resolve => { syncStarted = resolve })
  controller.client = () => ({ listVoices: async () => { syncStarted(); await new Promise(resolve => { releaseSync = resolve }); throw new Error('测试音色服务连接失败') } })
  await page.locator('#btnSyncVoices').click()
  await began
  await page.waitForFunction(() => document.getElementById('btnSyncVoices').textContent === '同步已有音色' && document.getElementById('btnSyncVoices').disabled)
  assert.equal(await page.locator('#voiceOperationHint').isVisible(), true)
  assert.equal(await page.locator('#btnCreateClone').isDisabled(), true)
  releaseSync()
  await page.waitForFunction(() => !document.getElementById('btnCreateClone').disabled)
  assert.match(controller.voice.clone_state, /操作失败：测试音色服务连接失败/)
  assert.equal(await page.locator('#btnCreateClone').isEnabled(), true)
  const response = await fetch(new URL('/api/select-region', app.url), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assistant-Token': app.token }, body: '{}' })
  assert.equal(response.status, 400)
  assert.deepEqual(errors, [])
  const report = { voiceSelectionSurvivesUpdates: 'passed', voiceBusyStateAndFailures: 'passed', mergedWorkspace: 'passed', removedDeviceMode: 'passed', preservedSavedWorkMode: 'passed', workspaceStatusJump: 'passed', mobileWorkspace: 'passed', externalWindowEntry: 'passed', noEmbeddedFrameRequests: 'passed', sameLoginAndRoomSession: 'passed', automaticAccountIdentity: 'passed', noManualSelection: 'passed', roomUrlParsing: 'passed', escapedMobileShare: 'passed', resolvedRoomUrlSaved: 'passed', liveComments: 'passed', loggedInAccountReply: 'confirmed', accountSwitchStopsRun: 'passed', errors }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally { await app.close(); await browser.close(); await rm(data, { recursive: true, force: true }) }
