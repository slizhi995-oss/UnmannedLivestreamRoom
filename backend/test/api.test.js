import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AssistantController } from '../src/controller.js'
import { createAssistantServer } from '../src/server.js'
import { pcmToWav } from '../src/speech.js'
import { FakeRoom } from './fixtures/fake-room.js'

test('HTTP/SSE 完整流程：鉴权、配置兼容、密钥脱敏、问答、OCR、上传和停止', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'live-node-api-')); process.env.LIVE_ASSISTANT_DATA = directory
  const bridge = {
    protect: async (text, decrypt) => !text ? '' : decrypt ? Buffer.from(text, 'base64').toString('utf8') : Buffer.from(text).toString('base64'),
    checkCaptureRegion: async () => {}, ocr: async () => ['观众甲:多少钱', '主播:欢迎'], call: async mode => mode === 'probe' ? { ok: true, languages: ['zh-Hans-CN'], voices: ['测试音色'] } : { ok: true },
  }
  const room = new FakeRoom([{ user: '观众甲', text: '多少钱' }, { user: '主播', text: '欢迎' }])
  room.viewFrame = async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9])
  room.viewInput = async () => {}
  const controller = await new AssistantController(bridge, room).initialize({ hotkey: false })
  const app = await createAssistantServer({ controller, port: 0 })
  const base = new URL(app.url).origin
  const request = (path, body, headers = {}) => fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers: { 'X-Assistant-Token': app.token, 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) })
  try {
    await t.test('接口及写操作要求令牌且拒绝跨站 Origin', async () => {
      assert.equal((await fetch(base + '/api/state')).status, 403)
      assert.equal((await request('/api/save', {}, { Origin: 'https://evil.example' })).status, 403)
      assert.equal((await request('/api/save', {}, { 'X-Assistant-Token': '' })).status, 403)
      assert.equal((await request('/api/state?token=' + app.token, undefined, { 'X-Assistant-Token': '' })).status, 403)
      assert.equal((await request('/api/state', undefined, { 'X-Assistant-Token': 'é'.repeat(app.token.length) })).status, 403)
      assert.equal((await fetch(base + '/api/room/view/frame?token=' + app.token)).status, 403)
      const frame = await request('/api/room/view/frame')
      assert.equal(frame.headers.get('content-type'), 'image/jpeg')
      assert.equal(frame.headers.get('cache-control'), 'no-store')
      assert.equal((await fetch(base + '/api/room/view/input', { method: 'POST', body: '{}' })).status, 403)
      controller.engine.running = true
      assert.equal((await request('/api/room/view/input', { type: 'click', x: 0, y: 0 })).status, 400)
      controller.engine.running = false
    })
    await t.test('写入、保留、清除密钥；重载清空标定', async () => {
      const saved = await (await request('/api/save', { product: { name: '测试商品', price: '9.9元/盒' }, settings: { own_names_input: '主播,观看小号' }, api_key_action: 'set', api_key: 'fake-test-1234', voice_api_key_action: 'set', voice_api_key: 'fake-voice-9876' })).json()
      assert.equal(saved.ok, true); assert.equal(saved.state.settings.own_names, '主播\n观看小号'); assert.equal(saved.state.api_key_hint, '••••1234')
      assert.equal(JSON.stringify(saved).includes('fake-test'), false); assert.equal('api_key_protected' in saved.state.settings, false)
      assert.equal((await (await request('/api/save', {})).json()).state.has_api_key, true)
      controller.settings.region = [0, 0, 400, 200]; controller.settings.target = { title: '测试窗口', x: 1, y: 2 }
      await request('/api/save', {})
      assert.equal(JSON.parse(await readFile(join(directory, 'config.json'), 'utf8')).settings.target, null)
      const reloaded = await new AssistantController(bridge).initialize({ hotkey: false })
      assert.equal(reloaded.settings.region, null); assert.equal(reloaded.settings.target, null); assert.equal(reloaded.key, 'fake-test-1234')
      assert.equal((await (await request('/api/save', { api_key_action: 'clear' })).json()).state.has_api_key, false)
    })
    await t.test('问答、网页评论自账号过滤和环境检查', async () => {
      assert.match((await (await request('/api/preview-question', { question: '多少钱' })).json()).answer, /9.9元\/盒/)
      assert.equal((await (await request('/api/preview-question', { question: '今天天气怎么样' })).json()).source, 'none')
      const inspected = await (await request('/api/room/inspect', {})).json()
      assert.equal(inspected.state.ocr.comments.length, 1); assert.equal(inspected.state.ocr.comments[0].user, '观众甲')
      assert.deepEqual((await (await request('/api/probe', {})).json()).probe.voices, ['测试音色'])
      assert.equal((await (await request('/api/room/disconnect', {})).json()).state.room.connected, false)
    })
    await t.test('上传 WAV 校验时长及格式，拒绝无效文件', async () => {
      assert.equal((await request('/api/upload-audio', { filename: 'bad.txt', content_base64: Buffer.alloc(44).toString('base64') })).status, 400)
      const wav = pcmToWav(Buffer.alloc(24000 * 2 * 6))
      const uploaded = await (await request('/api/upload-audio', { filename: '../授权音频.wav', content_base64: wav.toString('base64') })).json()
      assert.equal(uploaded.sample.duration, 6); assert.equal(uploaded.sample.path.startsWith(directory), true)
      assert.equal((await request('/api/upload-audio', { filename: 'bad.wav', content_base64: Buffer.alloc(100).toString('base64') })).status, 400)
      // Compressed audio metadata is verified by the cloud service, as before.
      // Exercise the full supported size without recursive base64 regex overflow.
      const maximum = Buffer.alloc(10 * 1024 * 1024).toString('base64')
      const large = await (await request('/api/upload-audio', { filename: 'maximum.mp3', content_base64: maximum })).json()
      assert.equal(large.ok, true); assert.equal(large.sample.bytes, 10 * 1024 * 1024)
    })
    await t.test('SSE 初始状态与实时日志，停止后端任务', async () => {
      const abort = new AbortController()
      const response = await fetch(base + '/api/events?token=' + app.token, { signal: abort.signal })
      const reader = response.body.getReader()
      assert.match(Buffer.from((await reader.read()).value).toString(), /event: state/)
      controller.record('log', 'SSE 测试')
      assert.match(Buffer.from((await reader.read()).value).toString(), /SSE 测试/)
      abort.abort(); await reader.cancel().catch(() => {})
      assert.equal((await (await request('/api/stop', {})).json()).ok, true)
    })
    await t.test('日志较多的大状态推送不会断开，后续暂停及停止状态继续送达', async () => {
      const abort = new AbortController()
      const timeout = setTimeout(() => abort.abort(), 5000)
      let reader
      try {
        const response = await fetch(base + '/api/events?token=' + app.token, { signal: abort.signal })
        reader = response.body.getReader()
        const decoder = new TextDecoder()
        let buffer = ''
        const readUntil = async marker => {
          while (!buffer.includes(marker)) {
            const { value, done } = await reader.read()
            assert.equal(done, false, '状态流不应因缓冲区满而断开')
            buffer += decoder.decode(value, { stream: true })
          }
        }
        await readUntil('event: state')
        controller.record('speech', '长话术测试。'.repeat(30000))
        await readUntil('长话术测试。'.repeat(30000))
        controller.record('broadcast_state', '已手动暂停 · 大状态后仍可暂停')
        await readUntil('大状态后仍可暂停')
        controller.record('broadcast_state', '已停止 · 大状态后仍可停止')
        await readUntil('大状态后仍可停止')
      } finally { clearTimeout(timeout); abort.abort(); await reader?.cancel().catch(() => {}) }
    })
  } finally { await app.close(); delete process.env.LIVE_ASSISTANT_DATA; await rm(directory, { recursive: true, force: true }) }
})
