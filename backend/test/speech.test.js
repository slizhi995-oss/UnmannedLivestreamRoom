import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AudioCache, CosyVoiceClient, MODELS, SpeechService, pcmToWav, wavInfo, inspectSample, validateApiBase, validateSpeechSettings } from '../src/speech.js'
import { COSYVOICE_PRESET_VOICES, findPresetVoice } from '../src/cosyvoice-voices.js'
import { DEFAULT_SETTINGS } from '../src/core.js'
import { ModelClient } from '../src/model.js'

test('音频校验、缓存复用、损坏重建及取消后不落盘', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-audio-test-'))
  try {
    const wav = pcmToWav(Buffer.alloc(24000 * 2 * 6)), sample = join(directory, 'sample.wav')
    assert.equal(wavInfo(wav).duration, 6); await writeFile(sample, wav)
    assert.equal((await inspectSample(sample)).sample_rate, 24000)
    assert.throws(() => wavInfo(wav.subarray(0, 100)))
    await writeFile(sample, pcmToWav(Buffer.alloc(100))); await assert.rejects(inspectSample(sample), /5～60/)
    const cache = new AudioCache(join(directory, 'cache')); let generated = 0
    const generate = async () => { generated++; return wav }
    const path = await cache.getOrCreate({ voice: 'test', text: '你好' }, generate)
    assert.equal(await cache.getOrCreate({ voice: 'test', text: '你好' }, generate), path); assert.equal(generated, 1)
    await writeFile(path, 'broken'); await cache.getOrCreate({ voice: 'test', text: '你好' }, generate); assert.equal(generated, 2)
    const cancel = new AbortController()
    await assert.rejects(cache.getOrCreate({ voice: 'test', text: '取消' }, async () => { cancel.abort(); return wav }, cancel.signal), { name: 'AbortError' })
  } finally { await rm(directory, { recursive: true, force: true }) }
})
test('语音服务限定百炼域名并检查音色模型绑定及审核状态', () => {
  assert.equal(validateApiBase('https://dashscope.aliyuncs.com/api/v1/'), 'https://dashscope.aliyuncs.com/api/v1')
  assert.throws(() => validateApiBase('https://evil.example/api/v1'))
  const s = { ...DEFAULT_SETTINGS, speech_provider: 'cosyvoice', clone_voice_id: 'voice-1', voice_profiles: [{ voice_id: 'voice-1', model: DEFAULT_SETTINGS.voice_model, api_base: DEFAULT_SETTINGS.voice_api_base, status: 'OK' }] }
  validateSpeechSettings(s); assert.throws(() => validateSpeechSettings({ ...s, voice_model: 'different' }))
  assert.throws(() => validateSpeechSettings({ ...s, voice_profiles: [{ ...s.voice_profiles[0], status: 'DEPLOYING' }] }))
})
test('停止到达创建请求期间，保留已返回的音色 ID', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-clone-test-'))
  try {
    const path = join(directory, 'sample.wav'); await writeFile(path, pcmToWav(Buffer.alloc(24000 * 2 * 6)))
    const client = new CosyVoiceClient(DEFAULT_SETTINGS.voice_api_base, DEFAULT_SETTINGS.voice_model, 'fake-key'), cancel = new AbortController()
    client.customize = async () => { cancel.abort(); return { voice_id: 'created-before-stop' } }
    assert.equal((await client.createVoice(path, 'live123', cancel.signal)).voice_id, 'created-before-stop')
  } finally { await rm(directory, { recursive: true, force: true }) }
})
test('模型答案通过事实数字和格式校验，重定向禁止传递密钥', async () => {
  const original = globalThis.fetch
  try {
    let answer = '本场5元/包。', options
    globalThis.fetch = async (url, opts) => { options = opts; return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answer }) } }] })) }
    const client = new ModelClient('https://example.com/v1', 'test', 'fake-key')
    assert.equal(await client.reply({ name: '抽纸', price: '5元/包', points: '' }, '多少钱'), answer)
    assert.equal(options.redirect, 'error')
    answer = '1000包库存'; assert.equal(await client.reply({ name: '抽纸', price: '5元/包', points: '' }, '库存'), '')
    answer = '加微信购买'; assert.equal(await client.reply({ name: '抽纸', price: '5元/包', points: '' }, '怎么买'), '')
    answer = '2元/支'; assert.equal(await client.reply({ name: '荧光笔', price: '4元/支', points: '', faq: '旧价格2元/支' }, '好多钱'), '')
  } finally { globalThis.fetch = original }
})

test('播报固定普通话指令、随机种子及当前音色，同一段落复用合成音频', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-mandarin-test-')), original = globalThis.fetch
  try {
    const calls = [], plays = [], settings = { ...structuredClone(DEFAULT_SETTINGS), speech_provider: 'cosyvoice', clone_voice_id: 'original-voice' }
    settings.voice_profiles = [{ voice_id: 'original-voice', model: settings.voice_model, api_base: settings.voice_api_base, status: 'OK' }]
    const service = new SpeechService(settings, { call: async (mode, body) => plays.push(body.path) }, 'fake-key', new AudioCache(directory))
    service.client.waitReady = async () => {}
    service.client.post = async (path, payload) => { calls.push(payload); return { output: { finish_reason: 'stop', audio: { url: 'https://test.aliyuncs.com/audio.pcm' } } } }
    globalThis.fetch = async () => new Response(Buffer.alloc(24000 * 2))
    settings.clone_voice_id = 'changed-after-start'
    await service.speak('这支荧光笔售价四元。'); await service.speak('这支荧光笔售价四元。')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].input.voice, 'original-voice')
    assert.equal(calls[0].input.seed, 42)
    assert.match(calls[0].input.instruction, /标准普通话/)
    assert.deepEqual(calls[0].input.language_hints, ['zh'])
    assert.equal(plays.length, 2); assert.equal(plays[0], plays[1])
  } finally { globalThis.fetch = original; await rm(directory, { recursive: true, force: true }) }
})

test('长话术先完整合成再合并为单个 WAV，一次播放不遗漏换行后的文字，循环不重新合成', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-whole-round-test-'))
  try {
    const settings = { ...structuredClone(DEFAULT_SETTINGS), speech_provider: 'cosyvoice', clone_voice_id: 'round-voice' }
    settings.voice_profiles = [{ voice_id: 'round-voice', model: settings.voice_model, api_base: settings.voice_api_base, status: 'OK' }]
    const calls = [], audio = [], plays = [], script = '首段。\n' + '中间内容'.repeat(510) + '\n最后一段不能漏掉。'
    const service = new SpeechService(settings, { call: async (mode, body) => {
      assert.equal(mode, 'play'); assert.equal(calls.join(''), script)
      const wav = await readFile(body.path)
      assert.deepEqual(wav.subarray(44), Buffer.concat(audio))
      plays.push(body.path)
    } }, 'fake-key', new AudioCache(directory))
    service.client.waitReady = async () => {}
    service.client.synthesize = async text => {
      assert.equal(plays.length, 0)
      calls.push(text)
      const pcm = Buffer.from([calls.length, 0, calls.length + 10, 0]); audio.push(pcm)
      return pcmToWav(pcm)
    }
    const playback = await service.prepare(script)
    assert.ok(calls.length > 1); assert.equal(plays.length, 0)
    await playback.play(); await playback.play()
    assert.equal(plays.length, 2); assert.equal(plays[0], plays[1])
    await service.speak(script)
    assert.equal(plays.length, 3)

    const cancel = new AbortController(); let partial = 0
    service.client.synthesize = async () => { partial++; if (partial === 2) cancel.abort(); return pcmToWav(Buffer.from([1, 0])) }
    await assert.rejects(service.speak('另一轮：' + '全新话术'.repeat(510), cancel.signal), { name: 'AbortError' })
    assert.equal(plays.length, 3, '合成未完成或已取消时不能播放半轮音频')
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('CosyVoice 预置音色目录校验、模型与地域限制及跳过复刻状态查询', async () => {
  assert.ok(COSYVOICE_PRESET_VOICES.length >= 80)
  assert.equal(new Set(COSYVOICE_PRESET_VOICES.map(v => v.voice_id)).size, COSYVOICE_PRESET_VOICES.length)
  for (const voice of COSYVOICE_PRESET_VOICES) {
    assert.ok(voice.models.every(m => MODELS.includes(m)))
  }
  assert.equal(findPresetVoice('longanyang')?.models.includes('cosyvoice-v3-plus'), true)

  validateSpeechSettings({ ...DEFAULT_SETTINGS, speech_provider: 'cosyvoice', voice_model: 'cosyvoice-v3-flash', clone_voice_id: 'longanxuan_v3' })
  validateSpeechSettings({ ...DEFAULT_SETTINGS, speech_provider: 'cosyvoice', voice_model: 'cosyvoice-v3-plus', clone_voice_id: 'longanyang' })
  assert.throws(() => validateSpeechSettings({ ...DEFAULT_SETTINGS, speech_provider: 'cosyvoice', voice_model: 'cosyvoice-v3.5-flash', clone_voice_id: 'longanyang' }), /不支持预置音色/)
  assert.throws(() => validateSpeechSettings({ ...DEFAULT_SETTINGS, speech_provider: 'cosyvoice', voice_model: 'cosyvoice-v3-plus', clone_voice_id: 'longanxuan_v3' }), /不支持预置音色/)
  assert.throws(() => validateSpeechSettings({ ...DEFAULT_SETTINGS, speech_provider: 'cosyvoice', voice_api_base: 'https://dashscope-intl.aliyuncs.com/api/v1', voice_model: 'cosyvoice-v3-flash', clone_voice_id: 'longanran_v3' }), /北京节点/)

  const directory = await mkdtemp(join(tmpdir(), 'live-preset-voice-test-')), original = globalThis.fetch
  try {
    const calls = [], plays = []
    const settings = { ...structuredClone(DEFAULT_SETTINGS), speech_provider: 'cosyvoice', voice_model: 'cosyvoice-v3-flash', clone_voice_id: 'longanxuan_v3' }
    const service = new SpeechService(settings, { call: async (mode, body) => plays.push(body.path) }, 'fake-key', new AudioCache(directory))
    service.client.waitReady = async () => { throw new Error('预置音色不应调用 waitReady') }
    service.client.post = async (path, payload) => { calls.push(payload); return { output: { finish_reason: 'stop', audio: { url: 'https://test.aliyuncs.com/audio.pcm' } } } }
    globalThis.fetch = async () => new Response(Buffer.alloc(24000 * 2))
    await service.speak('欢迎来到直播间，这款抽纸今天五元一包。')
    assert.equal(calls.length, 1)
    assert.equal(calls[0].input.voice, 'longanxuan_v3')
    assert.equal(calls[0].input.instruction, undefined)
    assert.deepEqual(calls[0].input.language_hints, ['zh'])
    assert.equal(plays.length, 1)
  } finally { globalThis.fetch = original; await rm(directory, { recursive: true, force: true }) }
})
