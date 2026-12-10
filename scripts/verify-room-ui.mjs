import assert from 'node:assert/strict'
import { readFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { RoomBrowser } from '../backend/src/room-browser.js'
import { createAssistantServer } from '../backend/src/server.js'
import { wait } from '../backend/src/windows.js'

const data = await mkdtemp(join(tmpdir(), 'live-room-ui-'))
process.env.LIVE_ASSISTANT_DATA = data
const fixture = await readFile(new URL('./fixtures/room.html', import.meta.url), 'utf8')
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
// Replies now require a selected document and model; keep this UI fixture local.
const productDocument = (await controller.action('/api/knowledge/upload', {
  filename: '抽纸测试资料.md',
  content_base64: Buffer.from('洁柔 Face 艺术油画抽纸，售价5元/包。四层，每包八十抽。').toString('base64'),
})).document
Object.assign(controller.settings, { knowledge_doc_ids: [productDocument.id], base_url: 'http://127.0.0.1:1/v1', model: 'room-ui-fixture' })
controller.engine.modelFactory = () => ({ reply: async () => '本场售价5元/包，请核对下单页金额。' })
const voiceReplies = []
let scriptStarts = 0
let releaseSync
controller.engine.speakerFactory = () => ({
  prepare: async text => ({ play: (signal, control) => {
    if (control) { scriptStarts++; return wait(60000, signal) }
    signal.throwIfAborted(); assert.equal(controller.engine.broadcastControl.paused, true); voiceReplies.push(text)
  } }),
  speak: async text => { assert.equal(controller.engine.broadcastControl.paused, true); voiceReplies.push(text) },
})
const app = await createAssistantServer({ controller, port: 0 })
const output = 'artifacts/room-connection'
await mkdir(output, { recursive: true })
try {
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } }), errors = []
  page.setDefaultTimeout(15000)
  const embeddedRequests = []
  page.on('request', request => { if (request.url().includes('/api/room/view/')) embeddedRequests.push(request.url()) })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.url); await page.waitForFunction(() => document.getElementById('inpProdPoints')?.value)
  await page.locator('#btnWelcomeLogin').click()
  await page.waitForFunction(() => !document.getElementById('workspacePage').hidden)
  assert.equal(await page.locator('[data-select]').count(), 0)
  assert.equal(await page.locator('.nav-item[data-tab="screen"], #tab-screen, input[name="work_mode"], #workModeBadge').count(), 0)
  assert.equal(await page.locator('#btnStagePrepare, #btnStageLive, #btnDouyinLogin, #btnShowRoom, #btnSidebarLogin, #btnOpenData, #btnShutdown').count(), 0)
  assert.equal(await page.locator('#tab-overview #workspaceVoicePanel').count(), 0)
  assert.equal(await page.locator('#tab-product #workspaceVoicePanel #selWorkspaceVoice').count(), 1)
  assert.equal(await page.locator('#roomConnection').isVisible(), true)
  assert.equal(await page.locator('#inpRoomUrl').isVisible(), true)
  assert.equal(await page.locator('#btnOpenRoom').isVisible(), true)
  assert.equal(await page.locator('#btnStart').isVisible(), true)
  assert.equal((await page.locator('label[for="inpRoomUrl"]').textContent()).trim(), '直播间链接')
  const cardLayout = await page.evaluate(() => {
    const front = document.getElementById('roomConnection').getBoundingClientRect()
    const back = document.getElementById('liveRoomCard').getBoundingClientRect()
    const label = document.querySelector('label[for="inpRoomUrl"]').getBoundingClientRect()
    const input = document.getElementById('inpRoomUrl').getBoundingClientRect()
    const btn = document.getElementById('btnOpenRoom').getBoundingClientRect()
    const rowCenter = (input.left + btn.right) / 2
    const labelCenter = (label.left + label.right) / 2
    return { front, back, rowCenter, labelCenter }
  })
  assert.ok(cardLayout.front.width >= 900 && cardLayout.front.height >= 700, '首页卡片应明显放大')
  assert.ok(Math.abs(cardLayout.front.width - cardLayout.back.width) < 0.5 && Math.abs(cardLayout.front.height - cardLayout.back.height) < 0.5, '正反两面卡片尺寸必须一致')
  assert.ok(Math.abs(cardLayout.labelCenter - cardLayout.rowCenter) < 2, '直播间链接标题应基于下方输入框和按钮居中对齐')
  assert.equal(await page.locator('#liveRoomPreview').isVisible(), false)
  assert.equal(await page.locator('#tab-overview').getAttribute('data-stage'), 'prepare')
  assert.equal(await page.locator('#sidebarAccountNickname').textContent(), '登录测试号')
  await page.screenshot({ path: `${output}/prepare-workspace.png`, animations: 'disabled' })

  await page.locator('#inpRoomUrl').fill('0- #在抖音，记录美好生活#【YY_hjk】正在直播，复制 https\\://v.douyin.com/SZuVr4vAU5g/ 2@1.com :8pm')
  await page.locator('#btnOpenRoom').click()
  await page.waitForFunction(() => document.getElementById('inpRoomUrl').value === 'https://live.douyin.com/12345')
  assert.equal(contexts, 1)
  assert.equal(await page.locator('#inpRoomUrl').inputValue(), 'https://live.douyin.com/12345')
  assert.equal(controller.settings.room_url, 'https://live.douyin.com/12345')
  assert.deepEqual(embeddedRequests, [])

  // Clicking Start flips to the live stage with top-right Fullscreen and Stop controls.
  await page.locator('#btnStart').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'live')
  await page.waitForFunction(() => document.querySelector('#liveRoomPreview img')?.naturalWidth > 0)
  await page.locator('#roomConnection').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('#roomConnection').isVisible(), false)
  assert.equal(await page.locator('#liveScriptPanel').isVisible(), true)
  assert.equal(await page.locator('#liveScriptPanel #audienceComments').isVisible(), false)
  assert.equal(await page.locator('#liveScriptPanel #chkBroadcastPlayback').isVisible(), true)
  assert.equal(await page.locator('#liveScriptPanel #inpBroadcastInterval').isVisible(), true)
  assert.equal(await page.locator('#broadcastProcess, #broadcastState, #commentState, #overviewLogFeed').count(), 0)
  assert.equal(await page.locator('#btnLiveFullscreen').isVisible(), true)
  assert.equal(await page.locator('#btnStop').isVisible(), true)
  assert.equal(await page.locator('#chkCommentReplies').isChecked(), false)
  assert.equal(await page.locator('#chkBroadcastPlayback').isEnabled(), true)
  assert.equal(await page.locator('#chkBroadcastPlayback').isChecked(), false)
  await page.evaluate(async () => { await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => {}))) })
  const flippedSize = await page.evaluate(() => {
    const front = document.getElementById('roomConnection').getBoundingClientRect()
    const back = document.getElementById('liveRoomCard').getBoundingClientRect()
    const preview = document.getElementById('liveRoomPreview').getBoundingClientRect()
    const right = document.getElementById('liveScriptPanel').getBoundingClientRect()
    const scriptSection = document.querySelector('#liveScriptPanel .live-script-section').getBoundingClientRect()
    const commentsSection = document.getElementById('audienceComments').getBoundingClientRect()
    return { front, back, preview, right, scriptSection, commentsSection }
  })
  assert.ok(Math.abs(flippedSize.front.width - flippedSize.back.width) < 0.5 && Math.abs(flippedSize.front.height - flippedSize.back.height) < 0.5, '翻转后正反面卡片尺寸必须一致')
  assert.ok(Math.abs(flippedSize.preview.width / flippedSize.right.width - 2) < 0.1, '直播间应占 2/3，右侧设置栏占 1/3')
  assert.ok(flippedSize.scriptSection.height > flippedSize.right.height * 0.7, '话术页应独占右侧主要空间')
  assert.deepEqual(await page.locator('#liveScriptPanel h2').allTextContents(), ['直播话术', '可解析观众评论'])
  // Tabs share the full sidebar and keep drafts, settings and nested comment views mounted.
  const initialScript = await page.locator('#inpLiveScript').inputValue()
  const initialInterval = await page.locator('#inpBroadcastInterval').inputValue()
  await page.locator('#inpLiveScript').fill('切换页签保留的未应用草稿')
  await page.locator('#inpBroadcastInterval').fill('19')
  assert.equal(await page.locator('#liveScriptTab').getAttribute('aria-selected'), 'true')
  assert.equal(await page.locator('#liveScriptTab').getAttribute('aria-controls'), 'liveScriptContent')
  assert.equal(await page.locator('#liveScriptContent').getAttribute('aria-labelledby'), 'liveScriptTab')
  assert.equal(await page.locator('#liveScriptContent').evaluate(el => getComputedStyle(el).overflowY), 'visible')
  assert.equal(await page.locator('#liveScriptContent').evaluate(el => el.scrollHeight <= el.clientHeight + 1), true)
  await page.locator('#liveCommentsTab').click()
  assert.equal(await page.locator('#liveCommentsTab').getAttribute('aria-selected'), 'true')
  assert.equal(await page.locator('#liveCommentsTab').getAttribute('aria-controls'), 'audienceComments')
  assert.equal(await page.locator('#liveScriptContent').isVisible(), false)
  assert.equal(await page.locator('#audienceComments').isVisible(), true)
  assert.equal(await page.locator('#audienceComments').evaluate(el => el.clientHeight > el.parentElement.clientHeight * 0.7), true)
  await page.locator('#analysisShowResults').click()
  await page.locator('#liveScriptTab').click()
  assert.equal(await page.locator('#inpLiveScript').inputValue(), '切换页签保留的未应用草稿')
  assert.equal(await page.locator('#inpBroadcastInterval').inputValue(), '19')
  await page.locator('#liveScriptTab').press('ArrowRight')
  await page.waitForFunction(() => document.getElementById('liveCommentsTab').getAttribute('aria-selected') === 'true')
  assert.equal(await page.locator('#liveCommentsTab').getAttribute('aria-selected'), 'true')
  assert.equal(await page.locator('#analysisView').isVisible(), true)
  await page.locator('#analysisShowRaw').click()
  await page.screenshot({ path: `${output}/live-comments-tab.png`, animations: 'disabled' })
  await page.locator('#liveCommentsTab').press('ArrowLeft')
  await page.waitForFunction(() => document.getElementById('liveScriptTab').getAttribute('aria-selected') === 'true')
  assert.equal(await page.locator('#liveScriptTab').getAttribute('aria-selected'), 'true')
  await page.locator('#inpLiveScript').fill(initialScript)
  await page.locator('#inpBroadcastInterval').fill(initialInterval)
  assert.equal(await page.locator('#liveVoicePanel').isVisible(), false)
  await page.locator('#btnToggleLiveVoice').click()
  assert.equal(await page.locator('#tab-overview.active').count(), 1, '点击音色按钮不得跳转到音色与话术页面')
  assert.equal(await page.locator('#liveVoicePanel').isVisible(), false, '开播后不再展开音色设置')
  assert.equal(await page.locator('#btnToggleLiveVoice').getAttribute('aria-expanded'), 'false')
  await page.getByText('现在已经开播了，请先停止直播后再设置音色。', { exact: true }).last().waitFor({ state: 'visible' })
  await page.locator('.nav-item[data-tab="product"]').click()
  assert.equal(await page.locator('#tab-overview.active').count(), 1, '开播后侧栏音色入口也应拦截')
  assert.equal(await page.locator('#tab-product').isVisible(), false)
  assert.equal(await page.locator('#broadcastIntervalSettings').isVisible(), true)
  assert.equal(await page.locator('#audienceComments').isVisible(), false)
  assert.equal(await page.locator('#liveScriptPanel .live-comments-divider').count(), 0)
  assert.equal(await page.locator('#inpBroadcastInterval').count(), 1)
  assert.equal(await page.locator('#screenParsedComments').count(), 1)
  assert.equal(await page.locator('#chkCommentReplies').isChecked(), false)
  await page.screenshot({ path: `${output}/live-voice-settings.png`, animations: 'disabled' })
  assert.equal(await page.locator('#liveBtnCreateClone').isDisabled(), true)
  assert.equal(await page.locator('#liveBtnUseCloneVoice').isDisabled(), true)
  for (const id of ['selWorkspaceVoice', 'liveSelWorkspaceVoice', 'selCloneVoice', 'liveSelCloneVoice', 'inpCloneSpeed', 'liveInpCloneSpeed']) {
    assert.equal(await page.locator('#' + id).isDisabled(), true, '开播后音色与倍速均不可修改')
  }
  assert.equal(await page.locator('#liveWorkspaceVoiceLibrary').count(), 0)
  assert.equal(await page.locator('#liveSelWorkspaceVoice option:not([value=""])').count(), 10)
  assert.ok(embeddedRequests.some(url => url.includes('/api/room/view/frame?target=room')))
  assert.equal(await page.locator('#broadcastIntervalSettings').isVisible(), true)
  assert.equal(await page.locator('#audienceComments').isVisible(), false)
  assert.equal(await page.locator('#liveScriptPanel .live-comments-divider').count(), 0)
  assert.equal(embeddedRequests.some(url => url.includes('/input')), false)
  await page.screenshot({ path: `${output}/live-workspace.png`, animations: 'disabled' })

  // Fullscreen enters browser fullscreen, hides the sidebar navigation, and spans the live page across the viewport.
  await page.locator('#btnLiveFullscreen').click()
  await page.waitForFunction(() => document.fullscreenElement === document.documentElement)
  assert.equal(await page.locator('#workspacePage.is-live-fullscreen').count(), 1)
  assert.equal(await page.locator('.sidebar').isVisible(), false)
  assert.equal(await page.locator('#btnLiveFullscreen').textContent(), '退出全屏')
  await page.screenshot({ path: `${output}/live-fullscreen.png`, animations: 'disabled' })
  await page.locator('#btnLiveFullscreen').click()
  await page.waitForFunction(() => document.fullscreenElement === null)
  assert.equal(await page.locator('.sidebar').isVisible(), true)

  // Live broadcast log isolation & recovery.
  controller.record('log', '配置变更不应混入播报过程')
  controller.record('broadcast_state', '第 1 轮 · 连续播放完整话术')
  controller.record('speech', '播报过程测试话术')

  // A capture failure removes the old frame and recovers without reconnecting.
  const originalFrame = room.viewFrame.bind(room)
  room.viewFrame = async () => { throw new Error('模拟画面暂时不可用') }
  await page.locator('#liveRoomPreview').getByRole('button', { name: '刷新', exact: true }).click()
  await page.waitForFunction(() => document.getElementById('liveRoomPreview').textContent.includes('模拟画面暂时不可用'))
  assert.equal(await page.locator('#liveRoomPreview img').count(), 0)
  room.viewFrame = originalFrame
  await page.waitForFunction(() => document.querySelector('#liveRoomPreview img')?.naturalWidth > 0)

  // Clicking Stop returns immediately to the initial prepare page and exits fullscreen.
  await page.locator('#btnLiveFullscreen').click()
  await page.locator('#btnStop').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'prepare')
  assert.equal(await page.locator('.sidebar').isVisible(), true)
  assert.equal(await page.locator('#roomConnection').isVisible(), true)
  await page.locator('.nav-item[data-tab="product"]').click()
  assert.equal(await page.locator('#workspaceVoicePanel').isVisible(), true, '停止后恢复音色设置')
  assert.equal(await page.locator('#selWorkspaceVoice').isEnabled(), true)
  assert.equal(await page.locator('#inpCloneSpeed').isEnabled(), true)
  await page.locator('.nav-item[data-tab="overview"]').click()

  // Live script saving preserves the saved voice settings.
  const storedName = controller.product.name
  const storedSpeed = controller.settings.clone_speed
  await page.locator('#btnStart').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'live')
  await page.locator('#inpLiveScript').fill('直播中控草稿\n第二段话术')
  controller.record('log', '实时推送不能覆盖话术草稿')
  assert.equal(await page.locator('#inpLiveScript').inputValue(), '直播中控草稿\n第二段话术')
  await page.locator('#btnApplyLiveScript').click()
  await page.waitForFunction(() => document.getElementById('liveScriptStatus').textContent.includes('已保存'))
  assert.equal(controller.product.points, '直播中控草稿\n第二段话术')
  assert.equal(controller.product.name, storedName)
  assert.equal(Number(await page.locator('#inpCloneSpeed').inputValue()), storedSpeed)
  assert.equal(controller.settings.clone_speed, storedSpeed)
  await page.locator('#btnStop').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'prepare')
  await page.locator('.nav-item[data-tab="product"]').click()
  assert.equal(await page.locator('#inpOwnNames').count(), 0)
  await page.locator('#btnSaveProduct').click()
  await page.waitForFunction(() => document.getElementById('workspacePage').dataset.dirty === 'false')
  assert.equal(controller.settings.work_mode, 'desktop')
  assert.equal(controller.settings.own_names, '')
  await page.locator('.nav-item[data-tab="overview"]').click()
  await page.locator('#btnStart').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'live')
  await room.page.evaluate(() => window.addComment('新观众', '什么时候发货', 'live-new'))
  await room.inspect()
  await page.waitForFunction(() => document.getElementById('screenParsedComments').textContent.includes('新观众'))
  await page.locator('#btnStop').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'prepare')
  // Even without state push, Start must return an immediately usable pause control.
  const controlsPage = await browser.newPage({ viewport: { width: 1500, height: 1100 } })
  controlsPage.on('pageerror', error => errors.push(error.message))
  await controlsPage.addInitScript(() => {
    // Suppress state pushes while retaining the real audio connection required by Start.
    const NativeEventSource = window.EventSource
    window.EventSource = class extends NativeEventSource {
      addEventListener(type, listener, options) {
        if (type !== 'state') super.addEventListener(type, listener, options)
      }
    }
  })
  await controlsPage.goto(app.url)
  await controlsPage.waitForFunction(() => document.getElementById('inpProdPoints')?.value)
  await controlsPage.locator('#workspacePage').waitFor({ state: 'visible' })
  await controlsPage.waitForFunction(() => !document.getElementById('workspacePage').hidden)
  const startingResponse = controlsPage.waitForResponse(response => response.url().endsWith('/api/start') && response.request().method() === 'POST')
  // Start enters live stage with both loop broadcast and comment voice replies turned off by default.
  await controlsPage.locator('#btnStart').click()
  const started = await (await startingResponse).json()
  assert.equal(started.state.runtime.starting, false)
  assert.equal(started.state.runtime.broadcast_manual_paused, true)
  assert.equal(started.state.runtime.broadcast_script_applied, false)
  assert.equal(started.state.settings.comment_replies_enabled, false)
  assert.equal(await controlsPage.locator('#tab-overview').getAttribute('data-stage'), 'live')
  assert.equal(await controlsPage.locator('#chkCommentReplies').isChecked(), false)
  assert.equal(await controlsPage.locator('#chkBroadcastPlayback').isEnabled(), true)
  assert.equal(await controlsPage.locator('#chkBroadcastPlayback').isChecked(), false)
  // Clicking broadcast playback before applying script must stay off and silent.
  await controlsPage.locator('#chkBroadcastPlayback').click()
  assert.equal(await controlsPage.locator('#chkBroadcastPlayback').isChecked(), false)
  assert.match(await controlsPage.locator('#liveScriptStatus').textContent(), /应用话术/)
  await assert.rejects(controller.action('/api/broadcast/play'), /应用话术/)
  await wait(200)
  assert.equal(scriptStarts, 0)
  assert.equal(voiceReplies.length, 0)
  await controlsPage.locator('#liveCommentsTab').click()
  await controlsPage.locator('#chkCommentReplies').check()
  await controlsPage.waitForFunction(() => !document.getElementById('chkCommentReplies').disabled)
  await room.page.evaluate(() => window.addComment('开启后观众', '多少钱', 'enable-reply-1'))
  const replyDeadline = Date.now() + 5000
  while (!voiceReplies.length && Date.now() < replyDeadline) await wait(10)
  assert.ok(voiceReplies.length >= 1)
  assert.equal(controller.settings.reply_audio, true)
  assert.equal(controller.settings.text_replies_enabled, false)
  await controlsPage.locator('#liveScriptTab').click()
  // Apply script first, then turn on broadcast playback to produce audio.
  await controlsPage.locator('#btnApplyLiveScript').click()
  await controlsPage.waitForFunction(() => document.getElementById('liveScriptStatus').textContent.includes('已应用'))
  assert.equal(scriptStarts, 0)
  await controlsPage.locator('#chkBroadcastPlayback').check()
  await controlsPage.waitForFunction(() => !document.getElementById('chkBroadcastPlayback').disabled)
  assert.equal(await controlsPage.locator('#chkBroadcastPlayback').isChecked(), true)
  const playDeadline = Date.now() + 2000
  while (scriptStarts === 0 && Date.now() < playDeadline) await wait(10)
  assert.ok(scriptStarts >= 1)
  // Editing the script while playing must immediately stop audio and uncheck playback until re-applied.
  await controlsPage.locator('#inpLiveScript').fill('运行时修改的话术\n重新应用后才可出声')
  const stopOnEditDeadline = Date.now() + 2000
  while ((!controller.engine.broadcastControl.paused || controller.engine.broadcastScriptApplied) && Date.now() < stopOnEditDeadline) await wait(10)
  assert.equal(controller.engine.broadcastControl.paused, true, '修改话术后应立即停止当前播报')
  assert.equal(controller.engine.broadcastScriptApplied, false)
  assert.equal(await controlsPage.locator('#chkBroadcastPlayback').isChecked(), false)
  const startsAfterEdit = scriptStarts
  await controlsPage.locator('#chkBroadcastPlayback').click()
  assert.equal(await controlsPage.locator('#chkBroadcastPlayback').isChecked(), false)
  await wait(150)
  assert.equal(scriptStarts, startsAfterEdit, '未重新应用话术前点击播放播报不得出声')
  await controlsPage.locator('#btnApplyLiveScript').click()
  await controlsPage.waitForFunction(() => document.getElementById('liveScriptStatus').textContent.includes('已应用'))
  assert.equal(controller.engine.running, true)
  assert.equal(controller.engine.broadcastPoints, '运行时修改的话术\n重新应用后才可出声')
  assert.equal(await room.page.evaluate(() => window.submissions), 0)
  assert.equal(await room.page.evaluate(() => window.replySubmissions.length), 0)
  await controlsPage.locator('#chkBroadcastPlayback').check()
  await controlsPage.waitForFunction(() => !document.getElementById('chkBroadcastPlayback').disabled)
  const reappliedPlayDeadline = Date.now() + 2000
  while (scriptStarts === startsAfterEdit && Date.now() < reappliedPlayDeadline) await wait(10)
  assert.equal(scriptStarts, startsAfterEdit + 1, '重新应用话术并开启播报后应从头播放新话术')
  await controlsPage.locator('#chkBroadcastPlayback').uncheck()
  await controlsPage.waitForFunction(() => !document.getElementById('chkBroadcastPlayback').disabled)
  assert.match(controller.runtime.broadcast_state, /手动暂停/)
  assert.match(controller.runtime.broadcast_state, /本轮已取消/)
  const previousStarts = scriptStarts
  assert.equal(controller.engine.broadcastControl.paused, true)
  assert.equal(await controlsPage.locator('#chkBroadcastPlayback').isEnabled(), true)
  assert.equal(await controlsPage.locator('#chkBroadcastPlayback').isChecked(), false)
  await controlsPage.locator('#chkBroadcastPlayback').check()
  await controlsPage.waitForFunction(() => !document.getElementById('chkBroadcastPlayback').disabled)
  assert.equal(await controlsPage.locator('#chkBroadcastPlayback').isChecked(), true)
  const restartDeadline = Date.now() + 2000
  while (scriptStarts === previousStarts && Date.now() < restartDeadline) await wait(10)
  assert.equal(scriptStarts, previousStarts + 1, '手动暂停后的播放应启动完整话术')
  assert.equal(controller.engine.broadcastControl.paused, false)
  // Both settings remain available while broadcasting and persist independently of product drafts.
  assert.equal(await controlsPage.locator('#chkCommentReplies').isEnabled(), true)
  assert.equal(await controlsPage.locator('#inpBroadcastInterval').isEnabled(), true)
  await controlsPage.locator('#inpBroadcastInterval').fill('17')
  controller.record('log', '设置间隔时的实时状态更新')
  assert.equal(await controlsPage.locator('#inpBroadcastInterval').inputValue(), '17')
  await controlsPage.locator('#btnApplyBroadcastInterval').click()
  await controlsPage.waitForFunction(() => !document.getElementById('btnApplyBroadcastInterval').disabled)
  assert.equal(controller.settings.speech_seconds, 17)
  assert.equal(controller.engine.runSettings.speech_seconds, 17)
  await controlsPage.locator('#inpBroadcastInterval').fill('3601')
  await controlsPage.locator('#btnApplyBroadcastInterval').click()
  assert.equal(controller.settings.speech_seconds, 17)
  await controlsPage.locator('#inpBroadcastInterval').fill('17')
  await controlsPage.locator('#liveCommentsTab').click()
  await controlsPage.locator('#chkCommentReplies').uncheck()
  await controlsPage.waitForFunction(() => !document.getElementById('chkCommentReplies').disabled)
  assert.equal(controller.engine.commentRepliesEnabled, false)
  assert.equal(controller.engine.running, true)
  await controlsPage.reload()
  await controlsPage.waitForFunction(() => document.getElementById('inpProdPoints')?.value)
  await controlsPage.locator('#workspacePage').waitFor({ state: 'visible' })
  await controlsPage.waitForFunction(() => !document.getElementById('workspacePage').hidden)
  await controlsPage.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'live')
  assert.equal(await controlsPage.locator('#chkCommentReplies').isChecked(), false)
  assert.equal(await controlsPage.locator('#inpBroadcastInterval').inputValue(), '17')
  await controlsPage.locator('#liveCommentsTab').click()
  await controlsPage.locator('#chkCommentReplies').check()
  await controlsPage.waitForFunction(() => !document.getElementById('chkCommentReplies').disabled)
  assert.equal(controller.engine.commentRepliesEnabled, true)
  await controlsPage.close()
  await room.page.evaluate(() => {
    document.querySelector('[data-e2e="user-nickname"]').textContent = '切换后的账号'
    document.querySelector('[data-e2e="user-self"] a').href = '/user/another-account'
  })
  await room.inspect()
  await page.waitForFunction(() => !document.getElementById('btnStart').disabled)
  assert.match(await page.locator('#sidebarAccountNickname').textContent(), /切换后的账号/)
  await page.evaluate(() => document.querySelectorAll('.toast').forEach(el => el.remove()))
  await page.locator('.nav-item[data-tab="overview"]').click()
  await page.locator('#btnStart').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'live')
  await page.locator('#liveCommentsTab').click()
  await page.locator('#screenParsedComments').scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${output}/comments.png`, animations: 'disabled' })
  await page.locator('#btnStop').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'prepare')
  await page.setViewportSize({ width: 390, height: 900 })
  await page.locator('#btnStart').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'live')
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await page.locator('#liveCommentsTab').click()
  await page.locator('#screenParsedComments').scrollIntoViewIfNeeded()
  assert.equal(await page.locator('#roomRunActions').evaluate(el => {
    const rect = el.getBoundingClientRect()
    return rect.left >= 0 && rect.right <= innerWidth
  }), true)
  await page.screenshot({ path: `${output}/mobile-workspace.png`, animations: 'disabled' })
  await page.locator('#btnStop').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'prepare')
  // Selecting a different voice survives live status updates. Background voice
  // actions stay disabled until completion and expose failures in the page.
  await page.setViewportSize({ width: 1500, height: 1100 })
  await page.locator('.nav-item[data-tab="product"]').click()
  controller.settings.voice_profiles = ['voice-a', 'voice-b'].map(voice_id => ({ voice_id, name: voice_id, model: controller.settings.voice_model, api_base: controller.settings.voice_api_base, status: 'OK' }))
  controller.settings.clone_voice_id = 'voice-a'
  controller.notify()
  await page.locator('#selCloneVoice option[value="voice-b"]').waitFor({ state: 'attached' })
  await page.locator('#selCloneVoice').selectOption('voice-b')
  controller.record('log', '测试音色选择保留')
  await page.waitForFunction(() => document.getElementById('selCloneVoice').value === 'voice-b')
  await page.locator('#btnToggleCloneUpload').click()
  let syncStarted
  const began = new Promise(resolve => { syncStarted = resolve })
  controller.client = () => ({ listVoices: async () => { syncStarted(); await new Promise(resolve => { releaseSync = resolve }); throw new Error('测试音色服务连接失败') } })
  await page.locator('#btnSyncVoices').click()
  let syncTimeout
  try {
    await Promise.race([began, new Promise((_, reject) => { syncTimeout = setTimeout(async () => reject(new Error(`同步任务未启动：${await page.locator('#toastStack').innerText()}`)), 10000) })])
  } finally { clearTimeout(syncTimeout) }
  await page.waitForFunction(() => document.getElementById('btnSyncVoices').disabled && document.getElementById('btnCreateClone').disabled)
  assert.equal(await page.locator('#btnCreateClone').isDisabled(), true)
  releaseSync()
  await page.waitForFunction(() => !document.getElementById('btnCreateClone').disabled)
  assert.match(controller.voice.clone_state, /操作失败：测试音色服务连接失败/)
  assert.equal(await page.locator('#btnCreateClone').isEnabled(), true)
  const response = await fetch(new URL('/api/select-region', app.url), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assistant-Token': app.token }, body: '{}' })
  assert.equal(response.status, 400)
  assert.deepEqual(errors, [])
  const report = { preparationAndLiveStages: 'passed', sameSessionPreview: 'passed', previewFailureAndRecovery: 'passed', liveScriptApplication: 'passed', savedVoicePreserved: 'passed', liveVoiceSettingsBlocked: 'passed', voiceSettingsRestoredAfterStop: 'passed', voiceSelectionSurvivesUpdates: 'passed', voiceBusyStateAndFailures: 'passed', mergedWorkspace: 'passed', removedDeviceMode: 'passed', preservedSavedWorkMode: 'passed', workspaceStatusJump: 'passed', mobileWorkspace: 'passed', externalWindowEntry: 'passed', noFramesDuringPreparation: 'passed', sameLoginAndRoomSession: 'passed', automaticAccountIdentity: 'passed', noManualSelection: 'passed', roomUrlParsing: 'passed', escapedMobileShare: 'passed', resolvedRoomUrlSaved: 'passed', liveComments: 'passed', voiceOnlyReplies: 'passed', noTextSubmissions: 'passed', manualPlaybackControls: 'passed', liveReplySwitch: 'passed', customIntervalAndPersistence: 'passed', intervalValidation: 'passed', accountSwitchStopsRun: 'passed', errors }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally { releaseSync?.(); controller.stop(); await browser.close(); await app.close(); await rm(data, { recursive: true, force: true }) }
