import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'
import { FakeRoom } from '../backend/test/fixtures/fake-room.js'
import { SpeechService } from '../backend/src/speech.js'
import { pcmToWav } from '../backend/src/speech.js'
import { COSYVOICE_PRESET_VOICES } from '../shared/cosyvoice-voices.mjs'

const directory = await mkdtemp(join(tmpdir(), 'live-voice-ui-'))
process.env.LIVE_ASSISTANT_DATA = directory
const controller = await new AssistantController({ protect: async () => '', call: async () => ({ ok: true }) }, new FakeRoom()).initialize({ hotkey: false })
controller.voiceKey = 'fake-test-key'
controller.settings.voice_model = 'cosyvoice-v3.5-plus'
controller.settings.voice_profiles = [{ voice_id: 'test-clone', name: '测试克隆', model: 'cosyvoice-v3.5-plus', api_base: controller.settings.voice_api_base, status: 'OK' }]
const app = await createAssistantServer({ controller, port: 0 })
const browser = await chromium.launch({ headless: true })
const output = 'artifacts/voice-catalog'
await mkdir(output, { recursive: true })
const errors = [], synthesized = [], originalSpeak = SpeechService.prototype.speak
SpeechService.prototype.speak = async function () { synthesized.push({ voice: this.settings.clone_voice_id, model: this.settings.voice_model }) }
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  const applyVoice = async (selector, expectedState) => {
    const response = page.waitForResponse(r => r.url().endsWith('/api/voice/use') && r.request().method() === 'POST')
    await page.locator(selector).click()
    const body = await (await response).json()
    assert.equal(body.ok, true)
    assert.ok(body.state.voice.clone_state.includes(expectedState))
    await page.waitForFunction(() => !document.getElementById('btnUseCloneVoice').disabled)
  }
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
  await page.goto(app.url)
  await page.waitForFunction(() => document.getElementById('inpProdPoints').value)
  await page.locator('#btnWelcomeLogin').click()
  assert.equal(await page.locator('#tab-voice, .nav-item[data-tab="voice"]').count(), 0)
  assert.equal(await page.locator('#tab-overview #workspaceVoicePanel').count(), 0)
  await page.locator('.nav-item[data-tab="product"]').click()
  assert.deepEqual(await page.locator('#tab-product #workspaceVoicePanel h2').allTextContents(), ['语音与音色', '上传文件克隆音色'])
  assert.equal(await page.locator('#selWorkspaceVoice').isVisible(), true)
  assert.equal(await page.locator('#inpCloneSpeed').isVisible(), true)
  const optionCount = await page.locator('#selWorkspaceVoice option').count()
  assert.equal(optionCount, COSYVOICE_PRESET_VOICES.length + 2)
  await page.locator('#selWorkspaceVoice').selectOption('longanxuan_v3')
  await page.locator('#inpCloneSpeed').fill('1.3')
  controller.record('log', '工作台音色与倍速选择保留')
  await page.waitForFunction(() => document.getElementById('selWorkspaceVoice').value === 'longanxuan_v3')
  assert.equal(await page.locator('#inpCloneSpeed').inputValue(), '1.3')
  await page.locator('#workspaceVoiceLibrary > summary').click()
  assert.equal(await page.locator('#inpSysVoice, #btnTestTabletAudio, #voiceProviderSystem, #voiceServiceConfigSummary').count(), 0)
  assert.equal(await page.locator('#presetVoicesBody input').count(), COSYVOICE_PRESET_VOICES.length)
  assert.equal(await page.locator('#voiceCatalogServiceHint, #cloneStateText, #presetVoiceModelHint').count(), 0)
  await page.locator('#presetVoiceCategoryPills').getByRole('button', { name: '直播带货', exact: true }).click()
  assert.equal(await page.locator('#presetVoicesBody input').count(), COSYVOICE_PRESET_VOICES.filter(v => v.category === '直播带货').length)
  await page.locator('#workspaceVoicePanel input[value="longanxuan_v3"]').check()
  await page.locator('#presetVoicesBody tr', { has: page.locator('input[value="longanxuan_v3"]') }).getByRole('button', { name: '原声示例' }).click()
  assert.equal((await page.evaluate(() => window.__sampleUrls)).at(-1), COSYVOICE_PRESET_VOICES.find(v => v.voice_id === 'longanxuan_v3').sample_url)

  // Filtering out a pending selection, followed by SSE, must not switch the voice.
  await page.locator('#inpPresetVoiceSearch').fill('不存在的音色')
  controller.record('log', '测试音色选择期间的状态更新')
  await page.waitForFunction(() => document.getElementById('selectedVoiceSummary').textContent.includes('龙安宣'))
  await page.locator('#btnTryCloneSpeech').click()
  await page.waitForFunction(() => !document.getElementById('btnTryCloneSpeech').disabled)
  assert.deepEqual(synthesized, [{ voice: 'longanxuan_v3', model: 'cosyvoice-v3-flash' }])
  await applyVoice('#btnUseCloneVoice', '已将预置音色')
  assert.equal(controller.settings.clone_voice_id, 'longanxuan_v3')
  assert.equal(controller.settings.voice_model, 'cosyvoice-v3-flash')
  assert.equal(controller.settings.speech_provider, 'cosyvoice')
  assert.equal(controller.settings.clone_speed, 1.3)
  await page.locator('#inpPresetVoiceSearch').fill('')
  await page.locator('#presetVoiceCategoryPills button').first().click()
  await page.locator('#officialVoiceCard h2').scrollIntoViewIfNeeded()
  await page.screenshot({ path: `${output}/official-voices.png` })
  // Exercise file upload, clone creation and clone-specific preview/application.
  controller.client = () => ({
    createVoice: async () => ({ voice_id: 'uploaded-clone', model: 'cosyvoice-v3-flash', api_base: controller.settings.voice_api_base, status: 'DEPLOYING' }),
    waitReady: async () => 'OK',
  })
  await page.locator('#inpAudioFileUpload').setInputFiles({ name: '测试录音.wav', mimeType: 'audio/wav', buffer: pcmToWav(Buffer.alloc(24000 * 2 * 6)) })
  await page.waitForFunction(() => document.getElementById('inpRefAudioPath').value)
  await page.locator('#inpCloneName').fill('上传创建的音色')
  await page.locator('#btnCreateClone').click()
  await page.waitForFunction(() => document.getElementById('voiceProfilesBody').textContent.includes('上传创建的音色') && !document.getElementById('btnTryUploadedVoice').disabled)
  await page.locator('#workspaceVoicePanel input[value="uploaded-clone"]').check()
  await page.locator('#btnTryUploadedVoice').click()
  await page.waitForFunction(() => !document.getElementById('btnTryUploadedVoice').disabled)
  assert.equal(synthesized.at(-1).voice, 'uploaded-clone')
  await applyVoice('#btnUseUploadedVoice', '已设为直播播报音色')
  assert.equal(controller.settings.clone_voice_id, 'uploaded-clone')
  await page.locator('#cloneVoiceCard').screenshot({ path: `${output}/upload-clone.png` })
  // Leave an official selection active for the old-server compatibility check.
  await page.locator('#workspaceVoicePanel input[value="longanxuan_v3"]').check()
  await applyVoice('#btnUseCloneVoice', '已将预置音色')

  // A running server loaded before the catalog change lacks both response fields.
  await page.route('**/api/state', async route => {
    const response = await route.fetch(), body = await response.json()
    delete body.preset_voices; delete body.preset_categories
    await route.fulfill({ response, json: body })
  })
  await page.reload()
  await page.waitForFunction(() => document.getElementById('inpProdPoints').value)
  await page.locator('#btnWelcomeLogin').click()
  await page.locator('.nav-item[data-tab="product"]').click()
  await page.locator('#workspaceVoiceLibrary > summary').click()
  assert.equal(await page.locator('#presetVoicesBody input').count(), COSYVOICE_PRESET_VOICES.length)
  assert.equal(await page.locator('#voiceCatalogServiceHint').count(), 0)
  let oldServicePosts = 0
  page.on('request', req => { if (req.method() === 'POST' && /\/api\/voice\/(use|try)$/.test(req.url())) oldServicePosts++ })
  await page.locator('#btnUseCloneVoice').click()
  await page.waitForFunction(() => document.getElementById('toastStack').textContent.includes('本地语音服务仍是旧版'))
  assert.equal(oldServicePosts, 0)
  await page.locator('#selWorkspaceVoice').selectOption('test-clone')
  await applyVoice('#btnUseCloneVoice', '已设为直播播报音色')
  assert.equal(controller.settings.clone_voice_id, 'test-clone', '旧服务仍可使用原有克隆音色')
  assert.equal(controller.settings.voice_model, 'cosyvoice-v3.5-plus')
  for (const width of [390, 768]) {
    await page.setViewportSize({ width, height: 1000 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await page.locator('#officialVoiceCard h2').scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${output}/voices-${width}.png` })
  }
  assert.deepEqual(errors, [])
  const report = { count: COSYVOICE_PRESET_VOICES.length, integratedWorkspace: 'passed', voiceDropdownAndSpeed: 'passed', fileUploadAndClone: 'passed (mocked clone API)', filtering: 'passed', sample: 'passed (mocked audio)', selectionAcrossFiltersAndSSE: 'passed', synthesis: 'passed (mocked speech)', modelBinding: 'passed', oldBackendFallback: 'passed', errors }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  SpeechService.prototype.speak = originalSpeak
  await browser.close(); await app.close()
  delete process.env.LIVE_ASSISTANT_DATA
  await rm(directory, { recursive: true, force: true })
}
