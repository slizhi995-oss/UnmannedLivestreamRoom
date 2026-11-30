import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AssistantController } from '../src/controller.js'
import { FakeRoom } from './fixtures/fake-room.js'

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
