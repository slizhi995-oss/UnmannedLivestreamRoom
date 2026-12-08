import { readFile, stat, mkdir, writeFile, rename, readdir, unlink } from 'node:fs/promises'
import { extname, join, resolve } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { fetchJson, readLimited } from './network.js'
import { dataDir } from './storage.js'
import { wait } from './windows.js'
import { findPresetVoice } from './cosyvoice-voices.js'
import { compileSpeechDelivery, plainSpeechText } from './speech-tags.js'
export const MODELS = ['cosyvoice-v3-flash', 'cosyvoice-v3.5-flash', 'cosyvoice-v3-plus', 'cosyvoice-v3.5-plus']
const MAX_SAMPLE = 10 * 1024 * 1024, MAX_PCM = 20 * 1024 * 1024, MAX_ROUND_PCM = 150 * 1024 * 1024
const hash = value => createHash('sha256').update(value).digest('hex')
export const SPEECH_STYLE = Object.freeze({ language_hints: ['zh'], seed: 42, pitch: 1, instruction: '请使用标准普通话，以亲切热情、自然有活力的带货主播语气朗读，节奏明快、重点清晰，保持统一的音色和语速，不喊叫、不刻意拖长停顿。' })
const speechStyle = (model, preset = null) => {
  if (preset) return { language_hints: [preset.lang_hint || 'zh'], seed: SPEECH_STYLE.seed, pitch: SPEECH_STYLE.pitch }
  return model === 'cosyvoice-v3-plus' ? { language_hints: SPEECH_STYLE.language_hints, seed: SPEECH_STYLE.seed, pitch: SPEECH_STYLE.pitch } : SPEECH_STYLE
}

export function apiBaseRegion(base = '') {
  try {
    const host = new URL(base.trim()).hostname.toLowerCase()
    if (host === 'dashscope-intl.aliyuncs.com' || host.endsWith('.ap-southeast-1.maas.aliyuncs.com')) return 'ap-southeast-1'
    if (host === 'dashscope.aliyuncs.com' || host.endsWith('.cn-beijing.maas.aliyuncs.com')) return 'cn-beijing'
  } catch {}
  return ''
}

export function validateApiBase(base) {
  const url = new URL(base.trim())
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash || !(['dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com'].includes(url.hostname) || /^[a-zA-Z0-9-]+\.(?:cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/.test(url.hostname)) || url.pathname.replace(/\/+$/, '') !== '/api/v1') throw new Error('语音服务地址请使用以 /api/v1 结尾的百炼官方 HTTPS 地址。')
  return base.trim().replace(/\/+$/, '')
}
export function wavInfo(data) {
  if (data.length < 44 || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') throw new Error('无法读取 WAV，请使用标准 16-bit PCM WAV。')
  let format, audio
  for (let offset = 12; offset + 8 <= data.length;) {
    const name = data.toString('ascii', offset, offset + 4), size = data.readUInt32LE(offset + 4), start = offset + 8
    if (start + size > data.length) throw new Error('音频文件不完整。')
    if (name === 'fmt ' && size >= 16) format = { encoding: data.readUInt16LE(start), channels: data.readUInt16LE(start + 2), sample_rate: data.readUInt32LE(start + 4), bits: data.readUInt16LE(start + 14) }
    if (name === 'data') audio = size
    offset = start + size + size % 2
  }
  if (!format || !audio || !format.sample_rate || !format.channels || format.bits !== 16 || format.encoding !== 1) throw new Error('音频应为完整的 16-bit PCM WAV。')
  return { ...format, duration: audio / (format.sample_rate * format.channels * format.bits / 8) }
}
export async function inspectSample(path) {
  const mime = { '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4' }[extname(path).toLowerCase()]
  if (!mime || !(await stat(path)).isFile()) throw new Error('请选择 WAV、MP3 或 M4A 参考音频。')
  const data = await readFile(path)
  if (data.length < 44 || data.length > MAX_SAMPLE) throw new Error('参考音频应为有效音频文件，大小不超过 10 MB。')
  const result = { path: resolve(path), mime, bytes: data.length }
  if (mime === 'audio/wav') {
    const info = wavInfo(data)
    if (![1, 2].includes(info.channels) || info.sample_rate < 16000) throw new Error('WAV 需为 16-bit、至少 16 kHz、单声道或双声道。')
    if (info.duration < 5 || info.duration > 60) throw new Error('参考音频应为 5～60 秒，建议使用 10～20 秒清晰人声。')
    Object.assign(result, { duration: Math.round(info.duration * 100) / 100, sample_rate: info.sample_rate })
  }
  return result
}
export function pcmToWav(pcm, maxBytes = MAX_PCM) {
  if (!pcm.length || pcm.length % 2 || pcm.length > maxBytes) throw new Error('语音服务返回的 PCM 音频不完整或过大。')
  const header = Buffer.alloc(44)
  header.write('RIFF'); header.writeUInt32LE(pcm.length + 36, 4); header.write('WAVEfmt ', 8); header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(24000, 24); header.writeUInt32LE(48000, 28)
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}
export class CosyVoiceClient {
  constructor(base, model, key) {
    this.base = validateApiBase(base)
    if (!MODELS.includes(model)) throw new Error('请选择支持复刻的 CosyVoice 模型。')
    if (!key?.trim()) throw new Error('请先在 Admin 管理后台配置百炼语音 API Key。')
    this.model = model; this.key = key.trim()
  }
  async post(suffix, payload, signal) {
    const result = await fetchJson(this.base + suffix, payload, { key: this.key, signal, timeout: 45000, limit: 2000000 })
    if (result.code && !result.output) throw new Error(`百炼接口错误：${String(result.code).replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 80)}。请检查模型权限、额度或参考音频。`)
    return result
  }
  async customize(input, signal) { return (await this.post('/services/audio/tts/customization', { model: 'voice-enrollment', input }, signal)).output || {} }
  async listVoices(signal) { return (await this.customize({ action: 'list_voice', page_index: 0, page_size: 100 }, signal)).voice_list || [] }
  async createVoice(path, prefix, signal) {
    if (!/^[A-Za-z0-9]{1,10}$/.test(prefix)) throw new Error('音色代号需为 1～10 位英文字母或数字。')
    const info = await inspectSample(path), data = await readFile(info.path)
    signal?.throwIfAborted()
    // Keep a returned ID even when Stop arrives during the create request.
    const output = await this.customize({ action: 'create_voice', target_model: this.model, prefix, audio: `data:${info.mime};base64,${data.toString('base64')}`, language_hints: ['zh'] })
    if (typeof output.voice_id !== 'string' || !output.voice_id) throw new Error('服务未返回音色 ID；请查询音色列表确认是否创建成功后再重试。')
    return { voice_id: output.voice_id, name: prefix, model: this.model, api_base: this.base, status: 'DEPLOYING', sample_sha256: hash(data) }
  }
  async queryVoice(voiceId, signal) {
    const output = await this.customize({ action: 'query_voice', voice_id: voiceId }, signal)
    if (!['OK', 'DEPLOYING', 'UNDEPLOYED'].includes(output.status)) throw new Error('无法识别音色状态，请稍后刷新。')
    if (output.target_model !== this.model) throw new Error('该音色绑定的模型与当前选择不一致。')
    return output.status
  }
  async waitReady(id, signal) {
    const deadline = Date.now() + 60000
    for (;;) {
      signal?.throwIfAborted()
      const status = await this.queryVoice(id, signal)
      if (status === 'OK') return status
      if (status === 'UNDEPLOYED') throw new Error('该音色未通过服务审核，请更换合适的授权音频。')
      if (Date.now() >= deadline) throw new Error('音色仍在处理中，ID 已保留，请稍后点击“刷新音色状态”。')
      await wait(2000, signal)
    }
  }
  async synthesize(text, id, speed = 1, signal, preset = undefined) {
    if (!text.trim() || [...text].length > 2000 || speed < .5 || speed > 2) throw new Error('合成文字或 CosyVoice 语速无效。')
    const selectedPreset = preset === undefined ? findPresetVoice(id) : preset
    const style = speechStyle(this.model, selectedPreset)
    const delivery = compileSpeechDelivery(text, this.model, selectedPreset)
    if (!delivery.text) throw new Error('播报话术不能为空。')
    const input = { text: delivery.text, voice: id, format: 'pcm', sample_rate: 24000, rate: speed, ...style }
    if (delivery.instruction) input.instruction = [style.instruction, delivery.instruction].filter(Boolean).join(' ')
    const result = await this.post('/services/audio/tts/SpeechSynthesizer', { model: this.model, input }, signal)
    signal?.throwIfAborted()
    if (result.output?.finish_reason !== 'stop') throw new Error('语音尚未完整生成，请稍后重试。')
    const url = new URL(result.output?.audio?.url || '')
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.endsWith('.aliyuncs.com') || url.username || url.password || (url.port && !['80', '443'].includes(url.port))) throw new Error('语音服务返回了不受支持的音频下载地址。')
    url.protocol = 'https:'; url.port = ''
    const combined = AbortSignal.any([AbortSignal.timeout(45000), ...(signal ? [signal] : [])])
    const response = await fetch(url, { redirect: 'error', signal: combined })
    if (!response.ok) throw new Error('合成完成，但音频下载失败。请稍后重试。')
    return pcmToWav(await readLimited(response, MAX_PCM, combined))
  }
}
export function validateSpeechSettings(s) {
  if (!['system', 'cosyvoice'].includes(s.speech_provider)) throw new Error('请选择系统语音或 CosyVoice 音色。')
  if (s.speech_provider === 'cosyvoice') {
    const profile = s.voice_profiles.find(p => p.voice_id === s.clone_voice_id)
    const preset = !profile ? findPresetVoice(s.clone_voice_id) : null
    if (!profile && !preset) throw new Error('请先选择 CosyVoice 预置音色或创建克隆音色。')
    if (profile) {
      if (profile.status !== 'OK') throw new Error('音色尚未就绪，请先刷新音色状态。')
      if (profile.model !== s.voice_model || profile.api_base !== s.voice_api_base.replace(/\/+$/, '')) throw new Error('当前接口地址或模型与音色绑定信息不一致，请重新选择音色。')
    } else if (preset) {
      if (!preset.models.includes(s.voice_model)) throw new Error(`当前模型（${s.voice_model}）不支持预置音色“${preset.name}”，请切换为 ${preset.models[0]} 或重新点击“设为直播播报音色”。`)
      const region = apiBaseRegion(s.voice_api_base)
      if (region && !preset.regions.includes(region)) throw new Error(`预置音色“${preset.name}”暂不支持当前地域节点，请更换其他音色或使用北京节点。`)
    }
    if (!(s.clone_speed >= .5 && s.clone_speed <= 2)) throw new Error('CosyVoice 语速应为 0.5～2。')
  }
}
export class AudioCache {
  constructor(directory = join(dataDir(), 'voice_audio_cache')) { this.directory = directory }
  async getOrCreate(identity, generate, signal) {
    signal?.throwIfAborted()
    const path = join(this.directory, hash(JSON.stringify(identity)) + '.wav')
    await mkdir(this.directory, { recursive: true })
    try { wavInfo(await readFile(path)); return path } catch {}
    const data = await generate(); signal?.throwIfAborted(); wavInfo(data)
    const temporary = join(this.directory, randomUUID() + '.tmp')
    try { await writeFile(temporary, data); signal?.throwIfAborted(); await rename(temporary, path) }
    finally { await unlink(temporary).catch(() => {}) }
    const files = await Promise.all((await readdir(this.directory)).filter(n => /^[a-f0-9]{64}\.wav$/.test(n)).map(async name => ({ path: join(this.directory, name), ...await stat(join(this.directory, name)) })))
    files.sort((a, b) => b.mtimeMs - a.mtimeMs)
    let total = 0
    for (let i = 0; i < files.length; i++) { total += files[i].size; if (files[i].path !== path && (i >= 300 || total > 200 * 1024 * 1024)) await unlink(files[i].path) }
    return path
  }
}
export class SpeechService {
  constructor(settings, bridge, key = '', cache = new AudioCache()) {
    validateSpeechSettings(settings)
    const preset = settings.speech_provider === 'cosyvoice' && !settings.voice_profiles.some(p => p.voice_id === settings.clone_voice_id)
      ? findPresetVoice(settings.clone_voice_id)
      : null
    Object.assign(this, { settings: structuredClone(settings), bridge, cache, ready: !!preset, preset })
    if (settings.speech_provider === 'cosyvoice') this.client = new CosyVoiceClient(settings.voice_api_base, settings.voice_model, key || process.env.DASHSCOPE_API_KEY || '')
  }
  async prepare(text, signal) {
    signal?.throwIfAborted()
    const s = this.settings
    if (!plainSpeechText(text)) throw new Error('播报话术不能为空。')
    if (!this.client) return { play: (signal, control) => this.bridge.speak(plainSpeechText(text), s.voice, s.speech_rate, signal, control) }
    if (!this.ready) { await this.client.waitReady(s.clone_voice_id, signal); this.ready = true }
    const base = { endpoint: this.client.base, model: this.client.model, voice_id: s.clone_voice_id, speed: s.clone_speed, style: speechStyle(this.client.model, this.preset), delivery_version: 1 }
    const path = await this.cache.getOrCreate({ ...base, text, format: 'pcm24k-whole-round-v1' }, async () => {
      const remaining = [...text], chunks = []
      let bytes = 0
      while (remaining.length) {
        signal?.throwIfAborted()
        let length = Math.min(2000, remaining.length)
        if (remaining.length > length) {
          for (let i = length - 1; i >= 1500; i--) if (/[。！？；\n]/u.test(remaining[i])) { length = i + 1; break }
        }
        const piece = remaining.splice(0, length).join('')
        if (!piece.trim()) continue
        const piecePath = await this.cache.getOrCreate({ ...base, text: piece, format: 'pcm24k-v2-mandarin' }, () => this.client.synthesize(piece, s.clone_voice_id, s.clone_speed, signal, this.preset), signal)
        const wav = await readFile(piecePath), info = wavInfo(wav)
        if (info.sample_rate !== 24000 || info.channels !== 1) throw new Error('整轮音频的采样率或声道不一致，未执行播放。')
        for (let offset = 12; offset + 8 <= wav.length;) {
          const size = wav.readUInt32LE(offset + 4)
          if (wav.toString('ascii', offset, offset + 4) === 'data') {
            bytes += size
            if (bytes > MAX_ROUND_PCM) throw new Error('整轮话术音频过大，请缩短话术后重试。')
            chunks.push(wav.subarray(offset + 8, offset + 8 + size))
          }
          offset += 8 + size + size % 2
        }
      }
      signal?.throwIfAborted()
      return pcmToWav(Buffer.concat(chunks), MAX_ROUND_PCM)
    }, signal)
    signal?.throwIfAborted()
    const { duration } = wavInfo(await readFile(path))
    return { play: (signal, control) => this.bridge.call('play', { path }, signal, Math.max(600000, Math.ceil(duration * 1000) + 60000), control) }
  }
  async speak(text, signal) {
    const playback = await this.prepare(text, signal)
    signal?.throwIfAborted()
    return playback.play(signal)
  }
}
