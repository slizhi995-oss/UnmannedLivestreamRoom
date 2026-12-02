import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AssistantController } from '../src/controller.js'
import { FakeRoom } from './fixtures/fake-room.js'
import { wait } from '../src/windows.js'

test('直播话术单独应用可在运行中保存，不修改商品售价或其他设置', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-script-apply-'))
  process.env.LIVE_ASSISTANT_DATA = directory
  const controller = await new AssistantController({ protect: async () => '' }, new FakeRoom()).initialize({ hotkey: false })
  controller.engine.speakerFactory = () => ({ prepare: async () => ({ play: signal => wait(60000, signal) }) })
  try {
    await controller.action('/api/start', { settings: { broadcast_enabled: true } })
    const price = controller.product.price, interval = controller.settings.speech_seconds
    const result = await controller.action('/api/broadcast/script', { points: ' 新的第一段\n新的第二段 ', product: { price: '错误价格' }, settings: { speech_seconds: 999 } })
    assert.equal(result.state.runtime.running, true)
    assert.equal(result.state.runtime.broadcast_script_pending, true)
    assert.equal(controller.product.price, price)
    assert.equal(controller.settings.speech_seconds, interval)
    assert.equal(controller.engine.broadcastPoints, '新的第一段\n新的第二段')
    const stored = JSON.parse(await readFile(join(directory, 'config.json'), 'utf8'))
    assert.equal(stored.product.points, controller.engine.broadcastPoints)
    for (const points of ['', '  ', null, 42]) await assert.rejects(controller.action('/api/broadcast/script', { points }))
    assert.equal(controller.product.points, stored.product.points)
    controller.stop(); await controller.engine.completion
    const idle = await controller.action('/api/broadcast/script', { points: '下次运行的稿件' })
    assert.equal(idle.state.runtime.broadcast_script_pending, false)
    assert.equal(idle.state.product.points, '下次运行的稿件')
  } finally { await controller.close(); delete process.env.LIVE_ASSISTANT_DATA; await rm(directory, { recursive: true, force: true }) }
})

test('开始接口返回可直接暂停的运行状态，无需等待状态推送或先停止', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-immediate-pause-'))
  process.env.LIVE_ASSISTANT_DATA = directory
  const controller = await new AssistantController({ protect: async () => '' }, new FakeRoom()).initialize({ hotkey: false })
  controller.engine.speakerFactory = () => ({ prepare: async () => ({ play: signal => wait(60000, signal) }) })
  try {
    const started = await controller.action('/api/start', { settings: { broadcast_enabled: true } })
    assert.equal(started.state.runtime.running, true)
    assert.equal(started.state.runtime.starting, false)
    const configured = await controller.action('/api/runtime-settings', { comment_replies_enabled: false, speech_seconds: 45 })
    assert.equal(configured.state.runtime.running, true)
    assert.equal(controller.engine.commentRepliesEnabled, false)
    assert.equal(controller.engine.runSettings.speech_seconds, 45)
    const stored = JSON.parse(await readFile(join(directory, 'config.json'), 'utf8'))
    assert.equal(stored.settings.comment_replies_enabled, false)
    assert.equal(stored.settings.speech_seconds, 45)
    for (const speech_seconds of ['', -1, 3601, 1.5, null]) await assert.rejects(controller.action('/api/runtime-settings', { speech_seconds }))
    await assert.rejects(controller.action('/api/runtime-settings', { comment_replies_enabled: 'false' }))
    assert.equal(controller.engine.runSettings.speech_seconds, 45)
    const paused = await controller.action('/api/broadcast/pause')
    assert.equal(paused.state.runtime.running, true)
    assert.equal(paused.state.runtime.broadcast_manual_paused, true)
    const played = await controller.action('/api/broadcast/play')
    assert.equal(played.state.runtime.running, true)
    assert.equal(played.state.runtime.broadcast_paused, false)
  } finally { await controller.close(); delete process.env.LIVE_ASSISTANT_DATA; await rm(directory, { recursive: true, force: true }) }
})

test('音色同步、刷新、模型绑定和资料持久化', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-voice-controller-')); process.env.LIVE_ASSISTANT_DATA = directory
  const controller = await new AssistantController({ protect: async () => '' }).initialize({ hotkey: false })
  const client = { base: controller.settings.voice_api_base, listVoices: async () => [{ voice_id: 'voice-test', target_model: controller.settings.voice_model, status: 'DEPLOYING' }], queryVoice: async () => 'OK' }
  controller.client = () => client
  try {
    const synced = await controller.action('/api/voice/sync', {}); assert.equal(synced.started, true)
    await controller.jobPromise
    assert.equal(controller.settings.voice_profiles.length, 1)
    await controller.action('/api/voice/refresh', { settings: { clone_voice_id: 'voice-test' } }); await controller.jobPromise
    assert.equal(controller.settings.voice_profiles[0].status, 'OK')
    const used = await controller.action('/api/voice/use', { settings: { clone_voice_id: 'voice-test' }, sync_profile_binding: true })
    assert.equal(used.state.settings.speech_provider, 'cosyvoice')
    const saved = JSON.parse(await readFile(join(directory, 'config.json'), 'utf8'))
    assert.equal(saved.settings.clone_voice_id, 'voice-test'); assert.equal(saved.settings.voice_profiles[0].status, 'OK')
  } finally { await controller.close(); delete process.env.LIVE_ASSISTANT_DATA; await rm(directory, { recursive: true, force: true }) }
})
test('连接房间期间收到停止，不得在连接返回后重新启动', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-start-cancel-')); process.env.LIVE_ASSISTANT_DATA = directory
  let release, checking
  const began = new Promise(resolve => { checking = resolve })
  const room = new FakeRoom()
  room.inspect = async () => { checking(); await new Promise(resolve => { release = resolve }); return room.state() }
  const controller = await new AssistantController({ protect: async () => '' }, room).initialize({ hotkey: false })
  controller.settings.region = [0, 0, 400, 200]; controller.settings.target = { title: '测试', x: 1, y: 2 }; controller.settings.own_names = '主播'
  try {
    const starting = controller.action('/api/start', {})
    await began; controller.stop(); release()
    await assert.rejects(starting, { name: 'AbortError' })
    assert.equal(controller.engine.running, false)
  } finally { await controller.close(); delete process.env.LIVE_ASSISTANT_DATA; await rm(directory, { recursive: true, force: true }) }
})

test('后台音色任务失败后显示失败原因，不滞留在处理中', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-voice-failure-'))
  process.env.LIVE_ASSISTANT_DATA = directory
  const controller = await new AssistantController({ protect: async () => '' }).initialize({ hotkey: false })
  controller.client = () => ({ listVoices: async () => { throw new Error('音色服务连接失败') } })
  try {
    await controller.action('/api/voice/sync', {})
    await controller.jobPromise
    assert.equal(controller.jobs, 0)
    assert.match(controller.state().voice.clone_state, /操作失败：音色服务连接失败/)
    assert.equal(controller.logs.at(-1).kind, 'error')
  } finally { await controller.close(); delete process.env.LIVE_ASSISTANT_DATA; await rm(directory, { recursive: true, force: true }) }
})

test('CosyVoice 预置音色可直接选用、自动绑定兼容模型并跳过审核刷新', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-preset-controller-'))
  process.env.LIVE_ASSISTANT_DATA = directory
  const controller = await new AssistantController({ protect: async () => '' }).initialize({ hotkey: false })
  controller.settings.voice_model = 'cosyvoice-v3.5-plus'
  controller.voiceKey = 'fake-voice-key'
  try {
    const refreshed = await controller.action('/api/voice/refresh', { settings: { clone_voice_id: 'longanxuan_v3' } })
    assert.match(refreshed.state.voice.clone_state, /无需审核/)

    const used = await controller.action('/api/voice/use', { settings: { clone_voice_id: 'longanxuan_v3' }, sync_profile_binding: true })
    assert.equal(used.state.settings.speech_provider, 'cosyvoice')
    assert.equal(used.state.settings.clone_voice_id, 'longanxuan_v3')
    assert.equal(used.state.settings.voice_model, 'cosyvoice-v3-flash')
    assert.match(used.state.voice.clone_state, /龙安宣/)
  } finally { await controller.close(); delete process.env.LIVE_ASSISTANT_DATA; await rm(directory, { recursive: true, force: true }) }
})

test('以 broadcast_paused 启动时默认关闭语音播报，点击播放后才准备并播报', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-start-paused-'))
  process.env.LIVE_ASSISTANT_DATA = directory
  const controller = await new AssistantController({ protect: async () => '' }, new FakeRoom()).initialize({ hotkey: false })
  let prepared = 0, played = 0
  controller.engine.speakerFactory = () => ({
    prepare: async () => { prepared++; return { play: signal => { played++; return wait(60000, signal) } } },
  })
  try {
    const started = await controller.action('/api/start', { settings: { broadcast_enabled: true, comment_replies_enabled: false }, broadcast_paused: true })
    assert.equal(started.state.runtime.running, true)
    assert.equal(started.state.runtime.broadcast_manual_paused, true)
    assert.equal(started.state.settings.comment_replies_enabled, false)
    await wait(80)
    assert.equal(prepared, 0)
    assert.equal(played, 0)
    const resumed = await controller.action('/api/broadcast/play')
    assert.equal(resumed.state.runtime.broadcast_manual_paused, false)
    const deadline = Date.now() + 2000
    while (played === 0 && Date.now() < deadline) await wait(10)
    assert.equal(prepared, 1)
    assert.equal(played, 1)
  } finally { await controller.close(); delete process.env.LIVE_ASSISTANT_DATA; await rm(directory, { recursive: true, force: true }) }
})
