import { EventEmitter } from 'node:events'
import { mkdir, writeFile, unlink } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto'
import { DEFAULT_PRODUCT, DEFAULT_SETTINGS, broadcastSegments, liveRoomUrl, localAnswer, parseComments, trimReply, validateProduct, validateSettings } from './core.js'
import { AI_PROVIDERS, getProviderMeta, inferProvider, providerLabel } from './ai-providers.js'
import { WindowsBridge } from './windows.js'
import { LiveEngine } from './engine.js'
import { endpoint, ModelClient } from './model.js'
import { RoomBrowser } from './room-browser.js'
import { findPresetVoice } from './cosyvoice-voices.js'
import { CosyVoiceClient, MODELS, SpeechService, inspectSample, validateApiBase, validateSpeechSettings } from './speech.js'
import { dataDir, loadConfig, saveConfig } from './storage.js'
import { KnowledgeBase } from './knowledge.js'
import { answerQuestion } from './answer.js'
import { validatePersona } from '../../shared/host-personas.mjs'
import { CommentAnalysis } from './comment-analysis.js'
import { analyzeComments } from './comment-analysis-model.js'
import { DEFAULT_ANALYSIS_MODEL, DEEPSEEK_ANALYSIS_BASE } from '../../shared/comment-analysis.mjs'

const hashPassword = (password, salt = randomBytes(16).toString('hex')) => ({
  salt,
  hash: scryptSync(String(password), salt, 64).toString('hex'),
})
const verifyPassword = (password, admin) => {
  if (!admin?.password_hash || !admin?.password_salt) return false
  const derived = scryptSync(String(password), admin.password_salt, 64)
  const expected = Buffer.from(admin.password_hash, 'hex')
  return derived.length === expected.length && timingSafeEqual(derived, expected)
}
const keyHint = key => key.length >= 4 ? '••••' + key.slice(-4) : key ? '已设置' : ''

const labels = { log: '信息', error: '异常', comment: '新评论', preview: '回复预览', submitted: '已尝试发送', delivered: '列表已确认', speech: '播报', spoken_reply: '语音已播放' }
const stringKeys = ['work_mode', 'room_url', 'voice', 'base_url', 'model', 'ai_provider', 'ocr_language', 'speech_provider', 'voice_api_base', 'voice_model', 'clone_voice_id', 'reference_audio']
const boolKeys = ['text_replies_enabled', 'broadcast_enabled', 'reply_audio', 'comment_replies_enabled', 'reply_existing', 'reply_mention']
const intKeys = ['poll_seconds', 'reply_seconds', 'speech_seconds', 'max_reply', 'speech_rate']
export class AssistantController extends EventEmitter {
  constructor(bridge = new WindowsBridge(), room = new RoomBrowser()) {
    super()
    this.bridge = bridge
    this.room = room
    this.engine = new LiveEngine(bridge, (kind, text) => this.record(kind, text), { room })
    this.logs = []; this.logSeq = 0; this.jobs = 0; this.selecting = false
    this.counts = Object.fromEntries(['comment', 'preview', 'submitted', 'delivered', 'speech', 'spoken_reply'].map(k => [k, 0]))
    this.runtime = { status_text: '待机 · 点击开始后按勾选项运行', broadcast_state: '播报：待机', comment_state: '评论：待机' }
    this.ocr = { status: '登录抖音并连接房间链接，系统会自动定位评论区。', text: '', comments: [] }
    this.preview = { answer: '', source: '' }
    this.voice = { clone_state: '', sample_info: '支持 WAV / MP3 / M4A，≤10 MB；建议 10～20 秒，最长 60 秒，无背景音乐。' }
    this.probe = { languages: [], voices: [] }
    this.saveQueue = Promise.resolve()
    this.starting = false
    this.stateRevision = 0
    room.on('state', info => {
      if (!this.settings) return
      const names = [this.settings.own_names, info.account?.nickname || ''].filter(Boolean).join('\n')
      const comments = info.comments.flatMap(c => parseComments([`${c.user}：${c.text}`], names))
      this.ocr = { status: info.message, text: info.comments.map(c => `${c.user}：${c.text}`).join('\n'), comments }
      if (this.analysis && !this.closing) {
        if (info.connected) this.analysis.resumed(info.url, info.account?.user_id || '')
        else if (['error', 'disconnected', 'login_required', 'verification', 'session_conflict'].includes(info.status)) this.analysis.markGap('直播间连接中断或登录不可用，中断期间的评论可能未采集到。')
      }
      this.notify()
    })
    room.on('comments', batch => {
      if (!this.analysis || this.closing) return
      const names = [this.settings.own_names, this.room.account?.nickname || ''].filter(Boolean).join('\n')
      const comments = batch.comments.filter(c => parseComments([`${String(c.user || '').replace(/\r?\n/g, ' ')}：${String(c.text || '').replace(/\r?\n/g, ' ')}`], names).length)
      this.analysis.ingest({ ...batch, comments })
    })
    room.on('account-changed', () => { if (this.engine.running) { this.stop(); this.record('log', '检测到抖音账号切换，本轮运行已停止。核对账号后重新开始。') } })
  }
  async initialize({ hotkey = true } = {}) {
    this.knowledge = await new KnowledgeBase(dataDir()).initialize()
    this.engine.knowledge = this.knowledge
    let warning = ''
    try { Object.assign(this, await loadConfig()) }
    catch (e) { this.product = structuredClone(DEFAULT_PRODUCT); this.settings = structuredClone(DEFAULT_SETTINGS); this.admin = null; warning = `配置读取失败，已使用默认值：${e.message}` }
    const storedIds = this.settings.knowledge_doc_ids
    if (!Array.isArray(storedIds) || storedIds.length > 1 || storedIds.some(id => !this.knowledge.documents.some(doc => doc.id === id))) {
      this.settings.knowledge_doc_ids = []
      this.product.points = ''
      warning = '原知识库选择已失效或包含多份文档，请重新选择一份当前商品文档并生成话术。'
    }
    if (!this.admin?.password_hash || !this.admin?.password_salt) {
      const { salt, hash } = hashPassword(process.env.LIVE_ADMIN_PASSWORD || 'admin123')
      this.admin = { username: 'admin', password_salt: salt, password_hash: hash }
    }
    this.key = ''; this.voiceKey = ''; this.providerKeys = {}
    try { this.key = await this.bridge.protect(this.settings.api_key_protected, true) } catch { warning = '无法读取本机保存的模型密钥，请重新填写。' }
    try { this.voiceKey = await this.bridge.protect(this.settings.voice_api_key_protected, true) } catch { warning = '无法读取本机保存的语音密钥，请重新填写。' }
    this.analysisKey = ''
    try { this.analysisKey = await this.bridge.protect(this.settings.analysis_api_key_protected, true) } catch { warning = '无法读取评论分析密钥，请在 Admin 后台重新填写。' }
    for (const [id, cfg] of Object.entries(this.settings.ai_providers || {})) {
      if (!cfg?.api_key_protected) continue
      try { this.providerKeys[id] = await this.bridge.protect(cfg.api_key_protected, true) } catch {}
    }
    const activeProvider = this.settings.ai_provider || inferProvider(this.settings.base_url)
    if (activeProvider && this.settings.base_url && this.settings.model) {
      this.settings.ai_provider = activeProvider
      if (!this.settings.ai_providers[activeProvider]) {
        this.settings.ai_providers[activeProvider] = {
          base_url: this.settings.base_url,
          model: this.settings.model,
          api_key_protected: this.settings.api_key_protected || '',
        }
      }
      if (!this.providerKeys[activeProvider] && this.key) this.providerKeys[activeProvider] = this.key
    }
    this.voice.clone_state = this.cloneState()
    this.analysis = await new CommentAnalysis(dataDir(), {
      config: () => ({ enabled: this.settings.comment_analysis_enabled, key: this.analysisKey, model: this.settings.analysis_model }),
      changed: () => { if (!this.closing) this.notify() },
    }).initialize()
    if (hotkey) this.hotkey = this.bridge.watchHotkey(() => this.stop(), e => this.record('error', `F8 全局停止监听失败：${e.message}`))
    this.record('log', '就绪。登录抖音并连接房间后自动读取评论；' + (process.platform === 'win32' ? 'F8 可全局停止。' : '可点击页面“停止”结束运行。'))
    if (warning) this.record('error', warning)
    return this
  }
  notify() { this.stateRevision++; this.emit('state', this.state()) }
  cloneState() {
    const profile = this.settings.voice_profiles.find(p => p.voice_id === this.settings.clone_voice_id)
    if (profile) {
      const names = { OK: '就绪，可试听和播报', DEPLOYING: '审核 / 处理中，请稍后刷新', UNDEPLOYED: '未通过审核，不可使用' }
      return `${profile.name || '音色'}：${names[profile.status] || '待查询状态'}`
    }
    const preset = findPresetVoice(this.settings.clone_voice_id)
    if (preset) return `预置音色「${preset.name} (${preset.voice_id})」：就绪，可直接试听和播报`
    return '尚未选择 CosyVoice 音色，可从官方预置音色库选择或创建克隆音色。'
  }
  state() {
    const settings = structuredClone(this.settings)
    delete settings.api_key_protected; delete settings.voice_api_key_protected; delete settings.capture_window; delete settings.ai_providers
    delete settings.analysis_api_key_protected
    settings.own_names_input = settings.own_names.replaceAll('\n', ', ')
    const activeProvider = settings.ai_provider || inferProvider(settings.base_url)
    settings.ai_provider = activeProvider
    return {
      version: '0.5.2', revision: this.stateRevision, product: structuredClone(this.product), settings, knowledge: this.knowledge?.state(),
      ai_provider: activeProvider, ai_provider_label: providerLabel(activeProvider, settings.base_url),
      ai_connected: !!(settings.base_url && settings.model),
      has_api_key: !!this.key, api_key_hint: keyHint(this.key), has_voice_key: !!this.voiceKey, voice_key_hint: keyHint(this.voiceKey), models: MODELS,
      runtime: { ...this.runtime, running: this.engine.running, starting: this.starting, jobs: this.jobs, selecting: this.selecting, logging_out: !!this.loggingOut,
        broadcast_enabled: !!this.engine.broadcastEnabled, broadcast_paused: !!this.engine.broadcastControl?.paused,
        broadcast_manual_paused: !!this.engine.manualPaused, comment_priority: !!this.engine.commentPriority,
        broadcast_script_applied: !!(this.engine.running && this.engine.broadcastScriptApplied),
        broadcast_script_pending: !!(this.engine.running && this.engine.broadcastEnabled && this.engine.broadcastScriptApplied && !this.engine.manualPaused && this.engine.broadcastPoints !== this.engine.activeBroadcastPoints),
        pending_comments: this.engine.pendingComments || 0,
        region_text: this.room.state().message,
        target_text: this.room.account?.logged_in ? `抖音账号：${this.room.account.nickname}` : '请先登录抖音账号', segment_count: broadcastSegments(this.product).length },
      counts: { ...this.counts }, logs: structuredClone(this.logs), ocr: structuredClone(this.ocr), room: this.room.state(), preview: { ...this.preview }, voice: { ...this.voice }, probe: structuredClone(this.probe),
      comment_analysis: this.analysis?.state(),
    }
  }
  adminUsername() { return this.admin?.username || 'admin' }
  verifyAdminLogin(username, password) {
    if (String(username || '').trim() !== this.adminUsername() || !verifyPassword(password, this.admin)) {
      throw new Error('管理员账号或密码错误。')
    }
    return { username: this.adminUsername() }
  }
  adminState() {
    const activeProvider = this.settings.ai_provider || inferProvider(this.settings.base_url)
    const connected = !!(this.settings.base_url && this.settings.model)
    const providers = AI_PROVIDERS.map(meta => {
      const saved = this.settings.ai_providers?.[meta.id] || {}
      const isCurrent = connected && activeProvider === meta.id
      const pKey = this.providerKeys?.[meta.id] ?? (isCurrent ? this.key : '')
      return {
        ...meta,
        saved_base_url: saved.base_url || (isCurrent ? this.settings.base_url : meta.base_url),
        saved_model: saved.model || (isCurrent ? this.settings.model : meta.default_model),
        has_api_key: !!pKey,
        api_key_hint: keyHint(pKey),
        is_active: isCurrent,
      }
    })
    return {
      username: this.adminUsername(),
      active_provider: activeProvider,
      active_provider_label: providerLabel(activeProvider, this.settings.base_url),
      active_base_url: this.settings.base_url || '',
      active_model: this.settings.model || '',
      ai_connected: connected,
      has_api_key: !!this.key,
      api_key_hint: keyHint(this.key),
      providers,
      comment_analysis: { base_url: DEEPSEEK_ANALYSIS_BASE, model: this.settings.analysis_model, enabled: !!this.settings.comment_analysis_enabled,
        has_api_key: !!this.analysisKey, api_key_hint: keyHint(this.analysisKey), deepseek_has_key: !!(this.providerKeys?.deepseek) },
      voice: {
        voice_api_base: this.settings.voice_api_base || '',
        voice_model: this.settings.voice_model || MODELS[0],
        voice_models: MODELS,
        has_voice_key: !!this.voiceKey,
        voice_key_hint: keyHint(this.voiceKey),
        qwen_has_key: !!(this.providerKeys?.qwen),
      },
      policy: {
        poll_seconds: this.settings.poll_seconds,
        reply_seconds: this.settings.reply_seconds,
        speech_seconds: this.settings.speech_seconds,
        max_reply: this.settings.max_reply,
      },
      product: structuredClone(this.product),
      preview: { ...this.preview },
    }
  }
  record(kind, text) {
    if (kind === 'run_done') this.runtime.status_text = '已停止'
    else if (kind === 'broadcast_state' || kind === 'comment_state') this.runtime[kind] = (kind === 'broadcast_state' ? '播报：' : '评论：') + text
    else if (kind === 'ocr_status') this.ocr.status = text
    else if (kind === 'ocr') { this.ocr.text = text; this.ocr.comments = parseComments(text.split(/\r?\n/), this.settings.own_names) }
    else {
      const entry = { id: ++this.logSeq, time: new Date().toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }), kind, label: labels[kind] || kind, text }
      this.logs.push(entry); if (this.logs.length > 1000) this.logs.shift()
      if (kind in this.counts) this.counts[kind]++
      this.emit('log', entry)
    }
    this.notify()
  }
  assertIdle() { if (this.loggingOut || this.engine.running || this.jobs || this.selecting || this.starting) throw new Error('请先停止运行，或等待当前操作结束。') }
  knowledgeIds(value) {
    if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id)) throw new Error('知识库选择无效，请重新勾选文档。')
    const ids = [...new Set(value)]
    if (this.knowledge.getDocumentsByIds(ids).length !== ids.length) throw new Error('所选知识库文档不存在或已删除，请重新选择。')
    if (ids.length > 1) throw new Error('每次只能选择一份当前商品文档，请重新选择，避免混入其他商品。')
    return ids
  }
  async selectKnowledge(value) {
    const ids = this.knowledgeIds(value)
    if (JSON.stringify([...ids].sort()) === JSON.stringify([...(this.settings.knowledge_doc_ids || [])].sort())) return
    if (this.starting || this.selecting) throw new Error('请等待当前准备操作完成后再切换知识库。')
    this.jobController?.abort()
    // Publish the new scope and cancel old replies before awaiting disk or playback.
    this.settings.knowledge_doc_ids = ids
    this.product.points = ''
    this.preview = { answer: '', source: '' }
    await this.engine.updateKnowledgeSelection(ids)
    await this.save({ product: this.product, settings: this.settings, key: this.key, voiceKey: this.voiceKey })
    this.notify()
  }
  async parse(body, { requireScript = true } = {}) {
    const product = structuredClone(this.product), settings = structuredClone(this.settings)
    for (const key of Object.keys(product)) if (key in (body.product || {})) product[key] = String(body.product[key]).trim()
    const incoming = body.settings || {}
    validatePersona({ ...settings, ...Object.fromEntries(['host_persona', 'host_persona_prompt'].filter(key => key in incoming).map(key => [key, incoming[key]])) })
    for (const key of ['host_persona', 'host_persona_prompt']) if (key in incoming) settings[key] = incoming[key].trim()
    if ('knowledge_doc_ids' in body || 'knowledge_doc_ids' in incoming) settings.knowledge_doc_ids = this.knowledgeIds(body.knowledge_doc_ids ?? incoming.knowledge_doc_ids)
    for (const key of stringKeys) if (key in incoming) settings[key] = String(incoming[key]).trim()
    for (const key of boolKeys) if (key in incoming) { if (typeof incoming[key] !== 'boolean') throw new Error(`${key} 设置无效。`); settings[key] = incoming[key] }
    for (const key of intKeys) if (key in incoming) {
      if (!['number', 'string'].includes(typeof incoming[key]) || (typeof incoming[key] === 'string' && !incoming[key].trim()) || !Number.isInteger(Number(incoming[key]))) throw new Error('间隔、字数和语速请填写整数。')
      settings[key] = Number(incoming[key])
    }
    if ('clone_speed' in incoming) settings.clone_speed = Number(incoming.clone_speed)
    if ('own_names_input' in incoming || 'own_names' in incoming) settings.own_names = String(incoming.own_names_input ?? incoming.own_names).split(/[\n,，]/u).map(x => x.trim()).filter(Boolean).join('\n')
    const readKey = (action, value, previous) => action === 'clear' ? '' : action === 'set' ? String(value || '').trim() : previous
    const key = readKey(body.api_key_action, body.api_key, this.key), voiceKey = readKey(body.voice_api_key_action, body.voice_api_key, this.voiceKey)
    if (key !== this.key) settings.api_key_protected = await this.bridge.protect(key)
    if (voiceKey !== this.voiceKey) settings.voice_api_key_protected = await this.bridge.protect(voiceKey)
    const profile = settings.voice_profiles.find(p => p.voice_id === settings.clone_voice_id)
    if (profile && body.sync_profile_binding) { settings.voice_model = profile.model; settings.voice_api_base = profile.api_base }
    const preset = !profile ? findPresetVoice(settings.clone_voice_id) : null
    if (preset && body.sync_profile_binding && !preset.models.includes(settings.voice_model)) settings.voice_model = preset.models[0]
    validateProduct(product, { requireScript }); validateSettings(settings)
    return { product, settings, key, voiceKey }
  }
  async save(parsed) {
    Object.assign(this, parsed)
    this.voice.clone_state = this.cloneState()
    // Serialize atomic replacement so overlapping requests cannot share a temp file.
    const snapshot = { product: structuredClone(this.product), settings: structuredClone(this.settings), admin: structuredClone(this.admin) }
    const operation = this.saveQueue.catch(() => {}).then(() => saveConfig(snapshot.product, snapshot.settings, snapshot.admin))
    this.saveQueue = operation; await operation
    this.record('log', '配置已保存。')
  }
  async job(task, { background = false, message = '', allowWhileRunning = false } = {}) {
    if (allowWhileRunning) {
      if (this.jobs || this.selecting || this.starting) throw new Error('请等待当前操作结束。')
    } else {
      this.assertIdle()
    }
    this.jobController = new AbortController(); const signal = this.jobController.signal
    this.jobs++; if (message) this.voice.clone_state = message; this.notify()
    const run = async () => {
      try { return await task(signal) }
      finally { this.jobs--; if (!this.engine.running) this.runtime.status_text = signal.aborted ? '已停止' : '待机 · 测试结束'; this.notify() }
    }
    const operation = run()
    this.jobPromise = operation
    if (background) {
      this.jobPromise = operation.catch(e => {
        if (message) this.voice.clone_state = signal.aborted ? '操作已停止；已返回的音色 ID 会保留，可稍后刷新状态。' : `操作失败：${e.message}`
        if (!signal.aborted) this.record('error', e.message)
        else this.notify()
      })
      return { started: true }
    }
    return operation
  }
  stop() {
    this.startController?.abort(); this.engine.stop(); this.jobController?.abort(); this.selectionController?.abort(); this.roomInputController?.abort()
    this.runtime.status_text = '已请求停止'; this.notify()
  }
  async close() {
    this.closing = true
    this.analysisTestController?.abort()
    this.stop(); this.hotkey?.kill()
    await Promise.allSettled([this.engine.completion, this.jobPromise, this.selectionPromise, this.roomInputPromise, this.saveQueue].filter(Boolean))
    await this.room.close()
    await this.analysis?.close()
  }
  client(settings, voiceKey) { return new CosyVoiceClient(settings.voice_api_base, settings.voice_model, voiceKey || process.env.DASHSCOPE_API_KEY || '') }
  async acceptProfile(profile, select = true) {
    const index = this.settings.voice_profiles.findIndex(p => p.voice_id === profile.voice_id)
    if (index >= 0) this.settings.voice_profiles[index] = profile
    else this.settings.voice_profiles.push(profile)
    if (select) { this.settings.clone_voice_id = profile.voice_id; this.settings.voice_model = profile.model; this.settings.voice_api_base = profile.api_base }
    await this.save({ product: this.product, settings: this.settings, key: this.key, voiceKey: this.voiceKey })
  }
  async sample(path) {
    const info = await inspectSample(path)
    this.settings.reference_audio = info.path
    const detail = `${basename(path)} · ${(info.bytes / 1024 / 1024).toFixed(2)} MB${info.duration ? ` · ${info.duration} 秒 · ${info.sample_rate} Hz` : ''}`
    this.voice.sample_info = detail; this.notify()
    return { sample: info, detail }
  }
  async action(path, body = {}, options = {}) {
    if (this.loggingOut && !['/api/douyin/logout', '/api/stop'].includes(path)) throw new Error('正在退出登录，请稍候。')
    const stateResult = result => ({ ...result, state: this.state() })
    if (path === '/api/comment-analysis/analyze') return this.analysis.analyzeAll(body, options)
    if (path === '/api/comment-analysis/list') return this.analysis.list(body)
    if (path === '/api/comment-analysis/toggle') {
      if (typeof body.enabled !== 'boolean') throw new Error('评论分析开关无效。')
      if (body.enabled && !this.analysisKey) throw new Error('请先在 Admin 后台填写 DeepSeek 评论分析 API Key。')
      this.settings.comment_analysis_enabled = body.enabled
      await this.save({ settings: this.settings })
      this.analysis.configure()
      if (body.enabled && this.room.state().connected) { this.room.resetAnalysisReading?.(); await this.room.inspect() }
      return stateResult()
    }
    if (path === '/api/comment-analysis/new-session') {
      const room = this.room.state()
      if (!room.connected) throw new Error('请先连接直播间。')
      this.analysis.ensureSession(room.url, room.account?.user_id || '', true)
      this.analysis.schedule()
      return stateResult()
    }
    if (path === '/api/knowledge/upload') {
      const document = await this.job(signal => this.knowledge.upload(body, signal))
      this.record('log', `知识库文档已就绪：${document.filename}（${document.chunks} 个片段）`)
      return stateResult({ document })
    }
    if (path === '/api/knowledge/delete') {
      await this.knowledge.remove(String(body.id || ''))
      if (this.settings.knowledge_doc_ids?.includes(String(body.id))) await this.selectKnowledge(this.settings.knowledge_doc_ids.filter(id => id !== String(body.id)))
      this.notify(); return stateResult()
    }
    if (path === '/api/knowledge/select') {
      await this.selectKnowledge(body.knowledge_doc_ids)
      return stateResult()
    }
    if (path === '/api/knowledge/search') {
      const question = String(body.question || '').trim()
      if (!question) throw new Error('请输入要检索的问题。')
      return { sources: this.knowledge.search(question, 5, this.settings.knowledge_doc_ids) }
    }
    if (path === '/api/knowledge/ask') {
      const question = String(body.question || '').trim()
      if (!question) throw new Error('请输入要测试的问题。')
      const model = this.settings.base_url && this.settings.model ? new ModelClient(this.settings.base_url, this.settings.model, this.key || process.env.LIVE_AI_API_KEY || '', this.settings) : null
      const result = await this.job(signal => answerQuestion({ product: this.product, question, knowledge: this.knowledge, model, signal, knowledgeDocIds: this.settings.knowledge_doc_ids }))
      return stateResult({ ...result, answer: result.answer ? trimReply(result.answer, this.settings.max_reply) : model ? '现有资料不足以回答，请补充相关文档。' : '请先在 Admin 管理后台配置 AI 模型，再使用知识库生成回答。', passed: !!result.answer })
    }
    if (path === '/api/generate-script') {
      const docIds = this.knowledgeIds(body.knowledge_doc_ids ?? this.settings.knowledge_doc_ids)
      if (!docIds.length) throw new Error('请先勾选至少一份知识库文档，再生成话术。')
      const documents = this.knowledge.getDocumentsByIds(docIds)
      const { product, settings, key } = await this.parse(body, { requireScript: false })
      if (!settings.base_url || !settings.model) throw new Error('请先在 Admin 管理后台配置 AI 模型地址和模型名称，再生成话术。')
      const count = body.script_count ?? 1
      if (!Number.isInteger(count) || count < 1 || count > 5) throw new Error('生成话术数量应为 1～5 的整数。')
      const result = await this.job(async signal => {
        const client = new ModelClient(settings.base_url, settings.model, key || process.env.LIVE_AI_API_KEY || '', settings)
        const scripts = [], segments = []
        for (let i = 0; i < count; i++) {
          signal.throwIfAborted()
          const draft = await client.generateScript(product, signal, documents, scripts)
          if (scripts.some(text => text.replace(/\s+/gu, '') === draft.script.replace(/\s+/gu, ''))) throw new Error('AI 生成了重复话术，请重新生成。')
          scripts.push(draft.script); segments.push(...draft.segments)
        }
        return { script_count: count, scripts, segments, script: segments.join('\n') }
      }, { allowWhileRunning: true })
      // Return a draft. The browser applies it only if its source fields are unchanged.
      // Existing saved scripts stay intact until the user saves the resulting form.
      this.record('log', `话术生成依据：${documents[0].filename}`)
      return stateResult({ ...result, knowledge_doc_ids: docIds, source_documents: documents.map(({ id, filename }) => ({ id, filename })) })
    }
    if (path === '/api/persona') {
      this.assertIdle()
      const settings = Object.fromEntries(['host_persona', 'host_persona_prompt'].filter(key => key in body).map(key => [key, body[key]]))
      await this.save(await this.parse({ settings }, { requireScript: false }))
      return stateResult()
    }
    if (path === '/api/save') { this.assertIdle(); await this.save(await this.parse(body)); return stateResult() }
    if (path === '/api/start') {
      this.assertIdle(); this.starting = true
      this.startController = new AbortController(); const signal = this.startController.signal
      let active
      try {
        const parsed = await this.parse(body)
        signal.throwIfAborted()
        await this.save(parsed)
        signal.throwIfAborted()
        active = await this.engine.start(structuredClone(parsed.product), structuredClone(parsed.settings), parsed.key, parsed.voiceKey, signal, { broadcastPaused: true, broadcastScriptApplied: false })
        this.runtime.status_text = '运行中 · ' + [active.speech && (this.engine.manualPaused ? '播报已关闭' : '循环播报'), active.comments && (!parsed.settings.comment_replies_enabled ? '评论仅监测' : parsed.settings.reply_audio ? '评论优先语音回复' : active.live ? '发文字' : '回复预览')].filter(Boolean).join(' + ')
      } finally { this.starting = false; this.notify() }
      return stateResult({ active })
    }
    if (path === '/api/stop') { this.stop(); return stateResult() }
    if (path === '/api/broadcast/script') {
      if (this.starting || this.jobs || this.selecting) throw new Error('请等待当前准备或测试完成后再应用话术。')
      if (typeof body.points !== 'string' || !body.points.trim()) throw new Error('请至少填写一段播报话术。')
      const product = { ...this.product, points: body.points.trim() }
      validateProduct(product)
      const ids = this.knowledgeIds(body.knowledge_doc_ids ?? this.settings.knowledge_doc_ids)
      if (JSON.stringify([...ids].sort()) !== JSON.stringify([...this.settings.knowledge_doc_ids].sort())) throw new Error('知识库选择已改变，请重新生成后应用话术。')
      await this.save({ product, settings: this.settings, key: this.key, voiceKey: this.voiceKey })
      this.engine.updateBroadcastScript(product.points)
      this.notify()
      return stateResult()
    }
    if (path === '/api/runtime-settings') {
      if (this.starting || this.jobs || this.selecting) throw new Error('请等待当前准备或测试完成后再修改运行设置。')
      const settings = Object.fromEntries(['comment_replies_enabled', 'speech_seconds'].filter(key => key in body).map(key => [key, body[key]]))
      if (!Object.keys(settings).length) throw new Error('请设置评论回复开关或播报间隔。')
      const parsed = await this.parse({ settings }, { requireScript: false })
      await this.save(parsed)
      if (this.engine.running) {
        await this.engine.configureRun(parsed.settings)
        this.runtime.status_text = '运行中 · ' + [this.engine.broadcastEnabled && '循环播报', this.engine.commentsMonitoring && (parsed.settings.comment_replies_enabled ? '评论优先语音回复' : '评论仅监测')].filter(Boolean).join(' + ')
      }
      this.notify(); return stateResult()
    }
    if (path === '/api/broadcast/invalidate-script') {
      await this.engine.invalidateBroadcastScript()
      this.notify()
      return stateResult()
    }
    if (path === '/api/broadcast/pause' || path === '/api/broadcast/play') {
      await this.engine.pauseBroadcast(path === '/api/broadcast/pause')
      this.notify(); return stateResult()
    }
    if (path === '/api/probe') {
      const probe = await this.job(async signal => {
        const result = await this.bridge.call('probe', {}, signal)
        this.probe = { languages: result.languages || [], voices: result.voices || [] }
        this.record('log', '网页评论读取无需 OCR。'); this.record('log', '可用系统语音：' + (this.probe.voices.join('、') || '无'))
        return this.probe
      })
      return stateResult({ probe })
    }
    if (path === '/api/douyin/login') {
      const room = await this.job(signal => this.room.login(signal))
      return stateResult({ room })
    }
    if (path === '/api/douyin/logout') {
      if (!this.logoutPromise) {
        this.loggingOut = true
        this.stop()
        this.logoutPromise = (async () => {
          // Abort preparation, playback and pending replies before clearing
          // the browser profile. Closing also interrupts in-flight page work.
          await this.room.close()
          await Promise.allSettled([this.engine.completion, this.jobPromise, this.selectionPromise, this.roomInputPromise, this.saveQueue].filter(Boolean))
          await this.room.logout()
          this.settings.room_url = ''
          await this.save({ product: this.product, settings: this.settings, key: this.key, voiceKey: this.voiceKey })
        })().finally(() => { this.loggingOut = false; this.logoutPromise = null; this.notify() })
      }
      await this.logoutPromise
      return stateResult({ room: this.room.state() })
    }
    if (path === '/api/douyin/account') {
      const room = await this.job(signal => this.room.inspectAccount(signal))
      return stateResult({ room, summary: room.account.message })
    }
    if (path === '/api/open-room') {
      const value = String(body.room_url ?? this.settings.room_url).trim()
      if (!value) throw new Error('请先粘贴直播间链接或房间号。')
      const requestedUrl = liveRoomUrl(value)
      const room = await this.job(signal => this.room.connect(requestedUrl, signal))
      const url = room.url || requestedUrl
      this.settings.room_url = url
      await this.save({ product: this.product, settings: this.settings, key: this.key, voiceKey: this.voiceKey })
      return stateResult({ url, room })
    }
    if (path === '/api/room/show') {
      // Viewing is read-only and remains available while broadcasting/replying.
      return stateResult({ room: await this.room.show() })
    }
    if (path === '/api/room/view/input') {
      const check = () => {
        if (this.loggingOut || this.engine.running || this.starting || this.selecting) throw new Error('请先停止运行，再操作抖音页面。')
        if (this.room.connecting) throw new Error('请等待直播间连接完成。')
      }
      check()
      // Pointer down/up belong to one ordered interaction stream. Running
      // each event as a global job lets account detection reject mouse-up,
      // leaving the official page with its mouse button stuck down.
      if (!this.roomInputController || this.roomInputController.signal.aborted) this.roomInputController = new AbortController()
      const signal = this.roomInputController.signal
      const operation = (this.roomInputPromise || Promise.resolve()).catch(() => {}).then(async () => {
        signal.throwIfAborted(); check()
        await this.room.viewInput(body, signal)
      })
      this.roomInputPromise = operation
      await operation
      return {}
    }
    if (path === '/api/room/inspect') {
      const room = await this.job(signal => this.room.inspect(signal))
      return stateResult({ room, summary: room.message })
    }
    if (path === '/api/room/disconnect') {
      this.assertIdle(); await this.room.close(); return stateResult()
    }
    if (path === '/api/open-data') { await mkdir(dataDir(), { recursive: true }); await this.bridge.call('open', { path: dataDir() }); return { path: dataDir() } }
    if (['/api/try-speech', '/api/test-tablet-audio', '/api/voice/try'].includes(path)) {
      const parsed = await this.parse(body, { requireScript: path !== '/api/voice/try' })
      if (path === '/api/voice/try') parsed.settings.speech_provider = 'cosyvoice'
      const speaker = new SpeechService(parsed.settings, this.bridge, parsed.voiceKey)
      const text = path === '/api/test-tablet-audio' ? '这是直播助理的收音测试。请检查平板是否能清晰收到电脑音箱的声音。' : broadcastSegments(parsed.product)[0] || '你好，这是我的直播音色，欢迎来到直播间。'
      const result = await this.job(signal => speaker.speak(text, signal), { background: true })
      return stateResult(result)
    }
    if (["/api/select-region", "/api/clear-calibration", "/api/try-ocr"].includes(path)) {
      throw new Error("已改为抖音账号与房间链接自动连接，请使用直播间连接与重新检测。");
    }
    if (['/api/try-model', '/api/preview-question'].includes(path)) {
      const { product, settings, key } = await this.parse(body)
      const question = path === '/api/try-model' ? '请告诉我这个商品是什么、多少钱。' : String(body.question || '').trim()
      if (!question) throw new Error('请先输入评论。')
      const model = path === '/api/try-model' || (settings.base_url && settings.model) ? new ModelClient(settings.base_url, settings.model, key || process.env.LIVE_AI_API_KEY || '', settings) : null
      const result = await this.job(signal => answerQuestion({ product, question, knowledge: this.knowledge, model, signal, knowledgeDocIds: settings.knowledge_doc_ids, forceModel: path === '/api/try-model' }))
      let { answer, source } = result
      const passed = !!answer
      answer = answer ? trimReply(answer, settings.max_reply) : path === '/api/try-model' ? '接口已返回，但回答未通过校验。' : '资料不足，本条跳过。可以补充常见问答或配置 AI 接口。'
      this.preview = { answer, source, sources: result.sources }; this.notify(); return stateResult({ answer, source, passed, sources: result.sources })
    }
    if (path === '/api/pick-audio') {
      const result = await this.job(signal => this.bridge.call('pick', {}, signal, 300000))
      if (!result.path) return { cancelled: true }
      return stateResult({ cancelled: false, ...await this.sample(result.path) })
    }
    if (path === '/api/upload-audio') {
      this.assertIdle()
      const extension = extname(String(body.filename || '')).toLowerCase(), content = String(body.content_base64 || '')
      if (!['.wav', '.mp3', '.m4a'].includes(extension)) throw new Error('仅支持上传 WAV、MP3 或 M4A 音频文件。')
      if (content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(content)) throw new Error('音频文件编码无效。')
      const data = Buffer.from(content, 'base64')
      if (data.length < 44 || data.length > 10 * 1024 * 1024) throw new Error('参考音频应为有效音频文件，大小不超过 10 MB。')
      const directory = join(dataDir(), 'reference_uploads'); await mkdir(directory, { recursive: true })
      const target = join(directory, basename(String(body.filename), extension).replace(/[^A-Za-z0-9\u4e00-\u9fff_-]/gu, '_').slice(0, 40) + '_' + randomUUID() + extension)
      await writeFile(target, data)
      try { return stateResult(await this.sample(target)) } catch (e) { await unlink(target); throw e }
    }
    if (path === '/api/voice/select') {
      this.assertIdle()
      const incoming = body.settings || {}
      const settings = Object.fromEntries(['clone_voice_id', 'clone_speed'].filter(key => key in incoming).map(key => [key, incoming[key]]))
      settings.speech_provider = 'cosyvoice'
      const parsed = await this.parse({ settings, sync_profile_binding: true }, { requireScript: false })
      validateSpeechSettings(parsed.settings)
      await this.save(parsed)
      return stateResult()
    }
    if (path.startsWith('/api/voice/')) {
      this.assertIdle()
      const parsed = await this.parse(body), { settings, voiceKey } = parsed
      const selected = settings.voice_profiles.find(p => p.voice_id === (body.voice_id || settings.clone_voice_id))
      if (path === '/api/voice/use') {
        settings.speech_provider = 'cosyvoice'; validateSpeechSettings(settings); this.client(settings, voiceKey)
        await this.save(parsed)
        const usedPreset = !settings.voice_profiles.some(p => p.voice_id === settings.clone_voice_id) ? findPresetVoice(settings.clone_voice_id) : null
        this.voice.clone_state = usedPreset ? `已将预置音色「${usedPreset.name}」设为直播播报音色。下次启动并勾选“循环语音播报”后生效。` : '已设为直播播报音色。下次启动并勾选“循环语音播报”后生效。'
        this.notify(); return stateResult()
      }
      if (path === '/api/voice/create') {
        await inspectSample(settings.reference_audio)
        const name = String(body.clone_name || '').trim()
        if (!name || [...name].length > 40) throw new Error('音色名称请填写 1～40 个字。')
        const client = this.client(settings, voiceKey); await this.save(parsed)
        const result = await this.job(async signal => {
          const profile = await client.createVoice(settings.reference_audio, 'live' + randomUUID().replaceAll('-', '').slice(0, 6), signal)
          profile.name = name; await this.acceptProfile({ ...profile }); signal.throwIfAborted()
          this.record('log', '参考音频已上传，音色 ID 已返回，正在查询就绪状态。')
          profile.status = await client.waitReady(profile.voice_id, signal); signal.throwIfAborted(); await this.acceptProfile(profile)
          this.voice.clone_state = '克隆音色已就绪，可以试听。'; this.notify()
        }, { background: true, message: '正在上传并创建音色…' })
        return stateResult(result)
      }
      if (path === '/api/voice/sync') {
        const client = this.client(settings, voiceKey); await this.save(parsed)
        const result = await this.job(async signal => {
          let count = 0
          for (const remote of await client.listVoices(signal)) {
            signal.throwIfAborted()
            if (!MODELS.includes(remote.target_model) || !remote.voice_id) continue
            const existing = this.settings.voice_profiles.find(p => p.voice_id === remote.voice_id)
            await this.acceptProfile({ voice_id: remote.voice_id, model: remote.target_model, name: existing?.name || '已有音色-' + remote.voice_id.slice(-8), status: remote.status || 'DEPLOYING', api_base: client.base }, false); count++
          }
          this.voice.clone_state = `已同步 ${count} 个音色。请从列表选择后试听。`; this.record('log', `已同步 ${count} 个音色。`)
        }, { background: true, message: '正在同步账号已有音色…' })
        return stateResult(result)
      }
      if (path === '/api/voice/refresh') {
        const preset = !selected ? findPresetVoice(body.voice_id || settings.clone_voice_id) : null
        if (preset) {
          this.voice.clone_state = `预置音色「${preset.name}」无需审核，已就绪可用。`; this.notify(); return stateResult()
        }
        if (!selected) throw new Error('请先选择一个音色。')
        const client = this.client({ ...settings, voice_model: selected.model, voice_api_base: selected.api_base }, voiceKey)
        const result = await this.job(async signal => {
          const status = await client.queryVoice(selected.voice_id, signal); signal.throwIfAborted(); await this.acceptProfile({ ...selected, status }); this.voice.clone_state = status === 'OK' ? '音色就绪可用。' : '音色状态：' + status; this.notify()
        }, { background: true, message: '正在查询音色状态…' })
        return stateResult(result)
      }
    }
    if (path === '/api/logs/clear') { this.logs = []; this.notify(); return stateResult() }
    if (path === '/api/shutdown') { this.emit('shutdown'); return { closing: true } }
    throw new Error(`未知接口：${path}`)
  }
  resolveAdminModelInput(body = {}) {
    const rawProvider = String(body.provider || '').trim()
    const baseUrl = String(body.base_url ?? '').trim()
    const meta = getProviderMeta(rawProvider)
    const provider = meta ? meta.id : (inferProvider(baseUrl) || 'custom')
    const resolvedBase = baseUrl || meta?.base_url || ''
    const model = String(body.model ?? '').trim()
    const action = body.api_key_action || 'keep'
    const previousKey = this.providerKeys?.[provider] ?? (inferProvider(this.settings.base_url) === provider ? this.key : '')
    const key = action === 'clear' ? '' : action === 'set' ? String(body.api_key || '').trim() : previousKey
    return { provider, baseUrl: resolvedBase, model, key }
  }
  async adminAction(path, body = {}) {
    if (path === '/api/admin/state') return { admin_state: this.adminState(), state: this.state() }
    if (['/api/admin/comment-analysis/save', '/api/admin/comment-analysis/test'].includes(path)) {
      const action = body.api_key_action || 'keep'
      if (!['keep', 'set', 'clear'].includes(action)) throw new Error('评论分析密钥操作无效。')
      let key
      if (body.use_deepseek_key) {
        const deepseekKey = this.providerKeys?.deepseek || ''
        if (!deepseekKey) throw new Error('请先在上方配置并保存 DeepSeek 主模型的 API Key。')
        key = deepseekKey
      } else {
        key = action === 'clear' ? '' : action === 'set' ? String(body.api_key || '').trim() : this.analysisKey
        if (action === 'set' && (!key || key.length > 4096)) throw new Error('请填写有效的 DeepSeek API Key。')
      }
      const model = String(body.model ?? this.settings.analysis_model ?? DEFAULT_ANALYSIS_MODEL).trim()
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(model)) throw new Error('请填写有效的 DeepSeek 模型名称。')
      if (path.endsWith('/test')) {
        if (!key) throw new Error('请先填写 DeepSeek 评论分析 API Key。')
        this.analysisTestController?.abort()
        const controller = new AbortController(); this.analysisTestController = controller
        try {
          const [result] = await analyzeComments([{ id: 'connection-test', text: '太贵了，便宜点我就买' }], { key, model, signal: controller.signal })
          return { result, tested_model: model }
        } finally { if (this.analysisTestController === controller) this.analysisTestController = null }
      }
      const protectedKey = await this.bridge.protect(key)
      if (key && !this.analysisKey) this.settings.comment_analysis_enabled = true
      this.analysisKey = key
      this.settings.analysis_api_key_protected = protectedKey
      this.settings.analysis_model = model
      if (!key) this.settings.comment_analysis_enabled = false
      this.analysis.configure()
      await this.save({ settings: this.settings })
      return { admin_state: this.adminState(), state: this.state() }
    }
    if (path === '/api/admin/model/save') {
      this.assertIdle()
      const { provider, baseUrl, model, key } = this.resolveAdminModelInput(body)
      if (!baseUrl) throw new Error('请填写 API 基础地址。')
      endpoint(baseUrl)
      if (!model) throw new Error('请填写或选择模型名称。')
      const protectedKey = await this.bridge.protect(key)
      this.settings.ai_providers = {
        ...(this.settings.ai_providers || {}),
        [provider]: { base_url: baseUrl, model, api_key_protected: protectedKey },
      }
      this.providerKeys[provider] = key
      if (body.activate !== false) {
        this.settings.ai_provider = provider
        this.settings.base_url = baseUrl
        this.settings.model = model
        this.settings.api_key_protected = protectedKey
        this.key = key
      }
      await this.save({ product: this.product, settings: this.settings, key: this.key, voiceKey: this.voiceKey })
      if (body.activate !== false) {
        this.record('log', `Admin 已配置并连接 AI 模型：${providerLabel(provider, baseUrl)} (${model})`)
      }
      return { admin_state: this.adminState(), state: this.state() }
    }
    if (path === '/api/admin/model/disable') {
      this.assertIdle()
      this.settings.ai_provider = ''
      this.settings.base_url = ''
      this.settings.model = ''
      this.settings.api_key_protected = ''
      this.key = ''
      await this.save({ product: this.product, settings: this.settings, key: '', voiceKey: this.voiceKey })
      this.record('log', 'Admin 已停用外部 AI 模型，当前页面仅使用本地商品资料。')
      return { admin_state: this.adminState(), state: this.state() }
    }
    if (['/api/admin/try-model', '/api/admin/preview-question'].includes(path)) {
      const { baseUrl, model, key } = this.resolveAdminModelInput(body)
      const effectiveBase = baseUrl || this.settings.base_url
      const effectiveModel = model || this.settings.model
      const effectiveKey = (baseUrl || model || body.api_key_action) ? key : this.key
      const question = path === '/api/admin/try-model' ? '请告诉我这个商品是什么、多少钱。' : String(body.question || '').trim()
      if (!question) throw new Error('请先输入测试评论。')
      if (path === '/api/admin/try-model' && (!effectiveBase || !effectiveModel)) throw new Error('请先选择模型提供商并填写 API 基础地址和模型名称。')
      const client = effectiveBase && effectiveModel ? new ModelClient(effectiveBase, effectiveModel, effectiveKey || process.env.LIVE_AI_API_KEY || '', this.settings) : null
      const result = await this.job(signal => answerQuestion({ product: this.product, question, knowledge: this.knowledge, model: client, signal, knowledgeDocIds: this.settings.knowledge_doc_ids, forceModel: path === '/api/admin/try-model' }))
      let { answer, source } = result
      const passed = !!answer
      answer = answer ? trimReply(answer, this.settings.max_reply) : path === '/api/admin/try-model' ? '接口已返回，但回答未通过校验。' : '资料不足，本条跳过。可以补充常见问答或检查模型配置。'
      this.preview = { answer, source, sources: result.sources }; this.notify()
      return { answer, source, passed, sources: result.sources, admin_state: this.adminState(), state: this.state() }
    }
    if (path === '/api/admin/policy/save') {
      this.assertIdle()
      const parsed = await this.parse({ settings: body.policy || body }, { requireScript: false })
      await this.save(parsed)
      return { admin_state: this.adminState(), state: this.state() }
    }
    if (path === '/api/admin/voice/save') {
      this.assertIdle()
      const voiceApiBase = validateApiBase(String(body.voice_api_base ?? this.settings.voice_api_base ?? '').trim())
      const voiceModel = String(body.voice_model ?? this.settings.voice_model ?? '').trim()
      if (!MODELS.includes(voiceModel)) throw new Error('请选择支持复刻的 CosyVoice 模型。')
      let nextVoiceKey = this.voiceKey
      if (body.use_qwen_key) {
        const qwenKey = this.providerKeys?.qwen || ''
        if (!qwenKey) throw new Error('请先在上方配置并保存通义千问 (Qwen) 的 API Key。')
        nextVoiceKey = qwenKey
      } else if (body.voice_api_key_action === 'clear') {
        nextVoiceKey = ''
      } else if (body.voice_api_key_action === 'set') {
        nextVoiceKey = String(body.voice_api_key || '').trim()
      }
      this.settings.voice_api_base = voiceApiBase
      this.settings.voice_model = voiceModel
      if (nextVoiceKey !== this.voiceKey) {
        this.settings.voice_api_key_protected = await this.bridge.protect(nextVoiceKey)
      }
      await this.save({ product: this.product, settings: this.settings, key: this.key, voiceKey: nextVoiceKey })
      this.record('log', `Admin 已更新百炼 CosyVoice 语音服务配置 (${voiceModel})。`)
      return { admin_state: this.adminState(), state: this.state() }
    }
    if (path === '/api/admin/password') {
      this.assertIdle()
      const oldPassword = String(body.old_password || '')
      const newPassword = String(body.new_password || '')
      if (!verifyPassword(oldPassword, this.admin)) throw new Error('当前管理员密码不正确。')
      if ([...newPassword].length < 6) throw new Error('新密码至少需要 6 位字符。')
      const { salt, hash } = hashPassword(newPassword)
      this.admin = { username: this.adminUsername(), password_salt: salt, password_hash: hash }
      await this.save({ product: this.product, settings: this.settings, key: this.key, voiceKey: this.voiceKey })
      this.record('log', 'Admin 管理员密码已更新。')
      return { updated: true, admin_state: this.adminState() }
    }
    throw new Error(`未知接口：${path}`)
  }
}
