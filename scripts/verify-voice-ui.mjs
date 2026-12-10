import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'
import { FakeRoom } from './fixtures/fake-room.mjs'
import { SpeechService, pcmToWav } from '../backend/src/speech.js'
import { COSYVOICE_PRESET_VOICES } from '../shared/cosyvoice-voices.mjs'

const directory = await mkdtemp(join(tmpdir(), 'live-voice-ui-'))
process.env.LIVE_ASSISTANT_DATA = directory
const controller = await new AssistantController({ protect: async () => '', call: async () => ({ ok: true }) }, new FakeRoom()).initialize({ hotkey: false })
controller.voiceKey = 'fake-test-key'
controller.settings.voice_model = 'cosyvoice-v3.5-plus'
controller.settings.voice_profiles = [
  { voice_id: 'test-clone', name: '测试克隆', model: 'cosyvoice-v3.5-plus', api_base: controller.settings.voice_api_base, status: 'OK' },
  { voice_id: 'pending-clone', name: '审核中音色', model: 'cosyvoice-v3.5-plus', api_base: controller.settings.voice_api_base, status: 'DEPLOYING' },
]
// Unsaved-script checks need a selected document and an editable script result.
const voiceDocument = await controller.action('/api/knowledge/upload', {
  filename: '音色测试资料.md', content_base64: Buffer.from('测试商品售价5元，适合日常使用。').toString('base64'),
})
controller.settings.knowledge_doc_ids = [voiceDocument.document.id]
controller.product.points = '欢迎来到直播间，这是当前商品的测试播报稿。'
const app = await createAssistantServer({ controller, port: 0 })
const browser = await chromium.launch({ headless: true })
const output = 'artifacts/voice-catalog'
await mkdir(output, { recursive: true })
const errors = [], synthesized = [], originalSpeak = SpeechService.prototype.speak
let holdPlayback = false
SpeechService.prototype.speak = async function (text, signal) {
  synthesized.push({ voice: this.settings.clone_voice_id, model: this.settings.voice_model, text })
  if (holdPlayback) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
}
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(() => {
    window.__sampleUrls = []
    window.Audio = class {
      constructor(url) { window.__sampleUrls.push(url) }
      addEventListener() {}
      play() { return Promise.resolve() }
      pause() {}
    }
  })
  const choose = async (selector, voiceId, apply = true) => {
    const savedId = controller.settings.clone_voice_id
    await page.locator(selector).selectOption(voiceId)
    assert.equal(controller.settings.clone_voice_id, savedId, "选择本身不应用")
    if (!apply) return
    const response = page.waitForResponse(r => r.url().endsWith('/api/voice/select') && r.request().method() === 'POST')
    await page.locator("#btnUseCloneVoice").click()
    const body = await (await response).json()
    assert.equal(body.ok, true, body.error)
    await page.waitForFunction(() => !document.getElementById('selWorkspaceVoice').disabled)
    assert.equal(controller.settings.clone_voice_id, voiceId)
  }
  const enter = async () => {
    await page.waitForFunction(() => document.getElementById('inpProdPoints').value)
    await page.locator('#workspacePage').waitFor({ state: 'visible' })
    await page.locator('.nav-item[data-tab="product"]').click()
  }
  await page.goto(app.url); await enter()
  assert.equal(await page.locator('#workspaceVoiceLibrary, #btnTryCloneSpeech, #btnTryUploadedVoice, #btnUseUploadedVoice').count(), 0)
  assert.equal(await page.locator('#cloneVoiceCard, #liveCloneVoiceCard, #voiceProfilesBody, #liveVoiceProfilesBody').count(), 0)
  for (const [card, panel, toggle] of [['#officialVoiceCard', '#cloneVoiceUploadPanel', '#btnToggleCloneUpload'], ['#liveOfficialVoiceCard', '#liveCloneVoiceUploadPanel', '#liveBtnToggleCloneUpload']]) {
    assert.equal(await page.locator(`${card} ${panel}`).count(), 1, '上传表单与音色选择在同一卡片内')
    assert.equal(await page.locator(panel).getAttribute('hidden'), '')
    assert.equal(await page.locator(toggle).getAttribute('aria-controls'), panel.slice(1))
  }
  await page.locator('#btnToggleCloneUpload').click()
  assert.equal(await page.locator('#cloneVoiceUploadPanel').isVisible(), true)
  assert.equal(await page.locator('#btnToggleCloneUpload').getAttribute('aria-expanded'), 'true')
  await page.locator('#btnToggleCloneUpload').click()
  assert.equal(await page.locator('#cloneVoiceUploadPanel').isVisible(), false)
  assert.equal(await page.locator('#btnToggleCloneUpload').getAttribute('aria-expanded'), 'false')
  assert.equal(await page.locator('#inpCloneName').inputValue(), '我的直播音色')
  assert.equal(await page.locator('#selWorkspaceVoice option:not([value=""])').count(), 10)
  assert.equal(await page.locator('#selCloneVoice option:not([value=""])').count(), 2)
  assert.equal(await page.locator('#selCloneVoice option[value="pending-clone"]').isDisabled(), true)
  const left = await page.locator('#selWorkspaceVoice').boundingBox(), right = await page.locator('#selCloneVoice').boundingBox()
  assert.ok(left.x < right.x && Math.abs(left.y - right.y) < 1)
  for (const [select, button] of [['#selWorkspaceVoice', '#btnVoiceOriginal'], ['#selCloneVoice', '#btnCloneVoicePlay']]) {
    const field = await page.locator(select).boundingBox(), icon = await page.locator(button).boundingBox()
    assert.ok(icon.x >= field.x && icon.x + icon.width <= field.x + field.width && icon.y >= field.y && icon.y + icon.height <= field.y + field.height, '播放图标在下拉框内部')
  }
  assert.equal(await page.locator('#btnUseCloneVoice, #liveBtnUseCloneVoice').count(), 2)
  await choose('#selWorkspaceVoice', 'longanxuan_v3', false)
  assert.equal(await page.locator('#workspacePage').getAttribute('data-dirty'), 'false')
  await page.locator('#btnVoiceOriginal').click()
  assert.equal((await page.evaluate(() => window.__sampleUrls)).at(-1), COSYVOICE_PRESET_VOICES.find(v => v.voice_id === 'longanxuan_v3').sample_url)
  assert.equal(await page.locator('#btnVoiceOriginal svg').count(), 2)
  assert.equal(await page.locator('#btnVoiceOriginal').getAttribute('aria-pressed'), 'true')
  await page.locator('#btnVoiceOriginal').click()
  assert.equal(await page.locator('#btnVoiceOriginal').getAttribute('aria-pressed'), 'false')
  assert.equal(controller.settings.clone_voice_id, '')
  await choose('#selWorkspaceVoice', 'longanxuan_v3')
  assert.equal(controller.settings.voice_model, 'cosyvoice-v3-flash')

  // Voice selection saves no unrelated form changes.
  const savedScript = controller.product.points, savedPersona = controller.settings.host_persona
  await page.locator('#inpProdPoints').fill('尚未保存的话术草稿')
  await page.locator('#selHostPersona').selectOption('clothing')
  await choose('#selCloneVoice', 'test-clone')
  assert.equal(controller.product.points, savedScript)
  assert.equal(controller.settings.host_persona, savedPersona)
  assert.equal(await page.locator('#inpProdPoints').inputValue(), '尚未保存的话术草稿')
  assert.equal(controller.settings.voice_model, 'cosyvoice-v3.5-plus')
  assert.equal(await page.locator('#selWorkspaceVoice').inputValue(), 'longanxuan_v3')
  assert.equal(await page.locator('#liveSelWorkspaceVoice').inputValue(), 'longanxuan_v3')
  assert.equal(await page.locator('#liveSelCloneVoice').inputValue(), 'test-clone')
  controller.record('log', 'SSE 保留两边的音色选择')
  await page.waitForFunction(() => document.getElementById('selectedVoiceSummary').textContent.includes('测试克隆'))
  holdPlayback = true
  await page.locator('#btnCloneVoicePlay').click()
  await page.waitForFunction(() => document.getElementById('btnCloneVoicePlay').getAttribute('aria-pressed') === 'true' && document.getElementById('selCloneVoice').disabled)
  await page.locator('#btnCloneVoicePlay').click()
  await page.waitForFunction(() => !document.getElementById('selCloneVoice').disabled)
  assert.equal(synthesized.at(-1).voice, 'test-clone')
  holdPlayback = false
  await page.locator('#inpCloneSpeed').fill('1.3')
  await page.locator('#inpCloneSpeed').blur()
  assert.notEqual(controller.settings.clone_speed, 1.3, '调整倍速本身不应用')
  controller.record('log', '倍速草稿在状态更新后保留')
  await page.waitForFunction(() => document.getElementById('selectedVoiceSummary').textContent.includes('待应用'))
  const speedSaved = page.waitForResponse(r => r.url().endsWith('/api/voice/select'))
  await page.locator('#btnUseCloneVoice').click(); await speedSaved
  assert.equal(controller.settings.clone_speed, 1.3)
  await page.locator('#officialVoiceCard').screenshot({ path: `${output}/voice-pickers.png` })
  await page.reload(); await enter()
  assert.equal(await page.locator('#selCloneVoice').inputValue(), 'test-clone')
  assert.equal(await page.locator('#inpCloneSpeed').inputValue(), '1.3')
  // Preview works with an empty script as well.
  controller.product.points = ''
  await page.locator('#btnCloneVoicePlay').click()
  await page.waitForFunction(() => !document.getElementById('selCloneVoice').disabled)
  assert.ok(synthesized.at(-1).text)
  controller.product.points = savedScript; controller.notify()

  controller.client = () => ({
    createVoice: async () => ({ voice_id: 'uploaded-clone', model: 'cosyvoice-v3-flash', api_base: controller.settings.voice_api_base, status: 'DEPLOYING' }),
    waitReady: async () => 'OK',
  })
  await page.locator('#btnToggleCloneUpload').click()
  await page.locator('#inpAudioFileUpload').setInputFiles({ name: '测试录音.wav', mimeType: 'audio/wav', buffer: pcmToWav(Buffer.alloc(24000 * 2 * 6)) })
  await page.waitForFunction(() => document.getElementById('inpRefAudioPath').value)
  await page.locator('#inpCloneName').fill('上传创建的音色')
  await page.locator('#btnToggleCloneUpload').click()
  await page.locator('#btnToggleCloneUpload').click()
  assert.equal(await page.locator('#inpCloneName').inputValue(), '上传创建的音色')
  await page.locator('#btnCreateClone').click()
  await page.waitForFunction(() => document.querySelector('#selCloneVoice option[value="uploaded-clone"]') && !document.getElementById('selCloneVoice').disabled)
  await choose('#selCloneVoice', 'uploaded-clone')
  await page.locator('#btnCloneVoicePlay').click()
  await page.waitForFunction(() => !document.getElementById('selCloneVoice').disabled)
  assert.equal(synthesized.at(-1).voice, 'uploaded-clone')
  await page.locator('#officialVoiceCard h2').scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${output}/official-voices.png` })
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: 1000 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.equal(await page.locator('#cloneVoiceUploadPanel').isVisible(), true)
    const uploadButton = await page.locator('#btnCreateClone').boundingBox()
    assert.ok(uploadButton.x >= 0 && uploadButton.x + uploadButton.width <= width, '小屏幕上传按钮完整显示')
    await page.locator('#officialVoiceCard h2').scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${output}/voices-${width}.png` })
  }
  assert.deepEqual(errors, [])
  const report = { exampleCount: 10, dualDropdowns: 'passed', inlinePlaybackAndStop: 'passed (mocked audio)', explicitVoiceAndSpeedApply: 'passed', unrelatedDraftsPreserved: 'passed', speedAndPersistence: 'passed', uploadedCloneInDropdown: 'passed', integratedUploadPanel: 'passed', uploadDraftPreserved: 'passed', responsive: 'passed', errors }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  controller.stop(); SpeechService.prototype.speak = originalSpeak
  await browser.close(); await app.close()
  delete process.env.LIVE_ASSISTANT_DATA
  await rm(directory, { recursive: true, force: true })
}
