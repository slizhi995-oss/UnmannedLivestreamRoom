import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { WindowsBridge, PlaybackControl } from '../backend/src/windows.js'
import { SpeechService, pcmToWav } from '../backend/src/speech.js'
import { createAssistantServer } from '../backend/src/server.js'
import { FakeRoom } from './fixtures/fake-room.mjs'

const directory = await mkdtemp(join(tmpdir(), 'web-audio-'))
process.env.LIVE_ASSISTANT_DATA = directory
const controller = await new AssistantController(new WindowsBridge(), new FakeRoom()).initialize({ hotkey: false })
const document = await controller.action('/api/knowledge/upload', {
  filename: '网页播音测试.md', content_base64: Buffer.from('测试商品售价5元。').toString('base64'),
})
controller.settings.knowledge_doc_ids = [document.document.id]
controller.product.points = '欢迎来到直播间，这是网页播音测试话术。'
const app = await createAssistantServer({ controller, port: 0 })
const browser = await chromium.launch({ headless: true, channel: process.env.TEST_BROWSER_CHANNEL || 'chrome' })
const errors = []
const headers = { 'X-Assistant-Token': app.token, 'Content-Type': 'application/json' }
const tone = seconds => {
  const pcm = Buffer.alloc(24000 * seconds * 2)
  for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(Math.sin(i * 2 * Math.PI * 440 / 24000) * 1600), i * 2)
  return pcmToWav(pcm)
}
const longPath = join(directory, 'long.wav'), shortPath = join(directory, 'short.wav')
await writeFile(longPath, tone(3)); await writeFile(shortPath, tone(.4))
const open = async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.on('pageerror', error => errors.push(error.message))
  await page.addInitScript(() => {
    window.__audioElements = []
    const NativeAudio = window.Audio
    window.Audio = function (...args) { const audio = new NativeAudio(...args); window.__audioElements.push(audio); return audio }
    const play = HTMLMediaElement.prototype.play
    HTMLMediaElement.prototype.play = function () {
      if (window.__blockPlayOnce) { window.__blockPlayOnce = false; return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError')) }
      return play.call(this)
    }
  })
  await page.goto(app.url)
  await page.waitForFunction(() => document.getElementById('btnEnableBrowserAudio')?.disabled === false)
  assert.equal(await page.locator('.browser-audio-control').isVisible(), false, '正常连接不显示声音选择或状态栏')
  await page.locator('.nav-item[data-tab="product"]').click()
  return page
}
const playing = page => page.waitForFunction(() => window.__audioElements.some(audio => !audio.paused && audio.currentTime > .05))
const until = async predicate => { const deadline = Date.now() + 10000; while (!predicate()) { if (Date.now() > deadline) throw new Error('状态等待超时'); await delay(25) } }
try {
  await assert.rejects(app.browserAudio.play(shortPath), /打开控制台/)
  const page = await open()
  const owner = app.browserAudio.owner
  const settings = { ...controller.settings, speech_provider: 'cosyvoice', clone_voice_id: 'longanxuan_v3', voice_model: 'cosyvoice-v3-flash' }
  const speaker = new SpeechService(settings, controller.bridge, 'fixture-key')
  let synthesized = 0
  speaker.client.synthesize = async () => { synthesized++; return tone(3) }
  const prepared = await speaker.prepare('网页音频完整链路测试', new AbortController().signal)
  const control = new PlaybackControl(), signal = new AbortController()
  let completed = false
  const playback = prepared.play(signal.signal, control).then(() => { completed = true })
  await playing(page)
  const id = [...app.browserAudio.jobs.keys()][0]
  assert.equal((await fetch(new URL(`/api/audio/file/${id}`, app.url))).status, 403)
  assert.equal((await fetch(new URL('/api/audio/file/missing', app.url), { headers })).status, 404)
  await control.setPaused(true)
  assert.equal(await page.evaluate(() => window.__audioElements[0].paused), true)
  const pausedAt = await page.evaluate(() => window.__audioElements[0].currentTime)
  const reply = app.browserAudio.play(shortPath, new AbortController().signal)
  await page.waitForFunction(() => window.__audioElements.length >= 2 && !window.__audioElements[1].paused)
  assert.equal(await page.evaluate(() => window.__audioElements.filter(audio => !audio.paused).length), 1, '评论回复不得与暂停的话术叠音')
  await reply
  assert.equal(completed, false, '暂停时不得提前报告播完')
  await control.setPaused(false)
  await page.waitForFunction(time => window.__audioElements[0].currentTime > time + .1, pausedAt)
  await playback
  assert.equal(synthesized, 1)
  assert.equal(app.browserAudio.jobs.size, 0)
  assert.equal((await fetch(new URL(`/api/audio/file/${id}`, app.url), { headers })).status, 404)

  // A second tab must not duplicate playback or acknowledge another tab's job.
  const other = await open()
  const latest = await open() // Three tabs must leave room for audio downloads and acknowledgements.
  assert.equal(app.browserAudio.owner, owner)
  assert.equal(await other.getByText('声音由另一个标签页播放', { exact: true }).count(), 0)
  const cancel = new AbortController()
  const cancelled = app.browserAudio.play(longPath, cancel.signal)
  const rejected = assert.rejects(cancelled, { name: 'AbortError' })
  await playing(page)
  const cancelId = [...app.browserAudio.jobs.keys()][0]
  const standby = [...app.browserAudio.clients.keys()].find(client => client !== owner)
  assert.throws(() => app.browserAudio.claim(standby), /先停止/)
  const spoof = await fetch(new URL('/api/audio/ack', app.url), { method: 'POST', headers, body: JSON.stringify({ client: standby, id: cancelId, status: 'ended' }) })
  assert.equal(spoof.status, 400)
  assert.equal(await other.evaluate(() => window.__audioElements.length), 0)
  cancel.abort(); await rejected
  await page.waitForFunction(() => window.__audioElements.every(audio => audio.paused))
  assert.equal(control.synchronize, null)

  // Closing the owner cancels its job; standby takes ownership without replay.
  const disconnected = assert.rejects(app.browserAudio.play(longPath), /断开/)
  await playing(page)
  await page.close(); await disconnected
  await until(() => app.browserAudio.owner === standby)
  assert.equal(app.browserAudio.jobs.size, 0)
  await other.evaluate(() => { window.__blockPlayOnce = true })
  const blocked = app.browserAudio.play(shortPath)
  await other.getByRole('button', { name: '启用声音，继续播报', exact: true }).waitFor()
  assert.equal(app.browserAudio.jobs.size, 1)
  await other.locator('#btnEnableBrowserAudio').click()
  await blocked
  assert.equal(app.browserAudio.jobs.size, 0)
  assert.equal(await other.locator('.browser-audio-control').isVisible(), false, '解锁后隐藏提示')

  const badPath = join(directory, 'corrupt.wav')
  await writeFile(badPath, 'invalid audio')
  await assert.rejects(app.browserAudio.play(badPath), /解码|播放/)
  assert.equal(app.browserAudio.jobs.size, 0)
  // Use the actual preview button in a later tab; no separate sound button.
  const originalAction = controller.action
  let previewed = false
  controller.action = async function (path, body) {
    if (path !== '/api/try-speech') return originalAction.call(this, path, body)
    await app.browserAudio.play(longPath)
    previewed = true
    return { state: this.state() }
  }
  const previousCount = await other.evaluate(() => window.__audioElements.length)
  await latest.locator('#btnTrySpeech').click()
  await playing(latest)
  assert.notEqual(app.browserAudio.owner, standby, '当前试听页面自动成为播放器')
  assert.equal(await other.evaluate(() => window.__audioElements.length), previousCount, '旧页面不重复出声')
  assert.equal(await latest.locator('.browser-audio-control').isVisible(), false)
  await until(() => previewed)
  controller.action = originalAction
  assert.equal(app.browserAudio.jobs.size, 0)
  const forbidden = await fetch(new URL('/api/audio/claim', app.url), { method: 'POST', headers: { ...headers, Origin: 'https://untrusted.example' }, body: '{}' })
  assert.equal(forbidden.status, 403)
  assert.deepEqual(errors, [])
  console.log('PASS: Linux 实际 HTMLAudioElement 播放、完整语音缓存链路、暂停确认、答评不叠音、原位置继续、自然播完、停止取消、单标签页播放、当前页面自动试听、正常状态不显示声音栏、断线停止、自动播放解锁、错误清理及接口鉴权。合成使用本地 WAV，不消耗 API 额度。')
} finally {
  await app.close(); await browser.close(); await rm(directory, { recursive: true, force: true })
}
