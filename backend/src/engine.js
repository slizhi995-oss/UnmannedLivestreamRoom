import { CommentTracker, broadcastSegments, localAnswer, parseComments, trimReply, validateProduct, validateSettings } from './core.js'
import { ModelClient } from './model.js'
import { SpeechService, validateSpeechSettings } from './speech.js'
import { DraftNotVerified, wait } from './windows.js'
import { RoomBrowser } from './room-browser.js'

export class LiveEngine {
  constructor(bridge, emit, { room = new RoomBrowser(), speakerFactory = (s, key) => new SpeechService(s, bridge, key), modelFactory = (s, key) => new ModelClient(s.base_url, s.model, key || process.env.LIVE_AI_API_KEY || '') } = {}) {
    Object.assign(this, { bridge, room, emit, speakerFactory, modelFactory, tasks: [], running: false })
  }
  async start(product, settings, key, voiceKey, startSignal) {
    if (this.running) throw new Error('上一轮仍在停止，请稍候。')
    validateProduct(product); validateSettings(settings)
    const speech = settings.broadcast_enabled, live = settings.text_replies_enabled
    if (speech || settings.reply_audio) validateSpeechSettings(settings)
    let monitor = !!settings.room_url || this.room.state().connected, commentError = monitor ? '' : '请先粘贴并连接直播间链接。'
    if (monitor) {
      try {
        if (settings.room_url) await this.room.connect(settings.room_url, startSignal)
        else await this.room.inspect(startSignal)
        if (live && (!this.room.account?.logged_in || !this.room.account.nickname)) throw new Error('请先在外部直播窗口登录抖音并检测账号，再开启实际发送文字。')
        this.room.resetReading()
      } catch (e) { if (startSignal?.aborted) throw e; monitor = false; commentError = e.message }
    }
    if (!monitor && !speech) throw new Error(commentError)
    startSignal?.throwIfAborted()
    // Construct services before publishing running state, so invalid credentials fail early.
    const broadcastSpeaker = speech ? this.speakerFactory(settings, voiceKey) : null
    const replySpeaker = monitor && settings.reply_audio && !speech ? this.speakerFactory(settings, voiceKey) : null
    const model = monitor && settings.base_url && settings.model ? this.modelFactory(settings, key) : null
    this.stopController = new AbortController()
    const signal = this.stopController.signal
    this.running = true
    this.tasks = []
    if (speech && settings.reply_audio) this.emit('log', '循环播报持续运行；评论由独立回复任务处理，仅发送文字，不插播语音。')
    if (speech) this.tasks.push(this.broadcast(product, settings, broadcastSpeaker, signal))
    else this.emit('broadcast_state', '未启用循环播报')
    if (monitor) this.tasks.push(this.monitor(product, settings, model, replySpeaker, signal))
    else {
      this.emit('comment_state', `未启动 · ${commentError}`)
      this.emit('log', `评论回复未启动：${commentError} 循环播报独立运行。`)
    }
    this.completion = Promise.allSettled(this.tasks).then(() => {
      this.running = false
      this.emit('run_done', '')
      this.emit('log', '本轮运行已结束。')
    })
    return { speech, comments: monitor, live: live && monitor }
  }
  stop() { this.stopController?.abort() }
  async broadcast(product, settings, speaker, signal) {
    const segments = broadcastSegments(product)
    const text = segments.join('\n')
    let round = 1
    try {
      this.emit('broadcast_state', '正在准备完整话术音频，准备完成后连续播放…')
      const playback = speaker.prepare ? await speaker.prepare(text, signal) : { play: signal => speaker.speak(text, signal) }
      signal.throwIfAborted()
      while (!signal.aborted) {
        this.emit('broadcast_state', `第 ${round} 轮 · 连续播放完整话术（共 ${segments.length} 段）`)
        this.emit('speech', text)
        await playback.play(signal)
        signal.throwIfAborted()
        if (settings.speech_seconds) {
          this.emit('broadcast_state', `第 ${round} 轮播完 · 等待 ${settings.speech_seconds} 秒后播放下一轮`)
          await wait(settings.speech_seconds * 1000, signal)
        }
        round++
      }
    } catch (e) {
      if (!signal.aborted) { this.emit('error', `播报停止：${e.message}`); this.emit('broadcast_state', `播报异常 · ${e.message}`) }
    } finally { if (signal.aborted) this.emit('broadcast_state', '已停止') }
  }
  async monitor(product, settings, model, replySpeaker, signal) {
    const tracker = new CommentTracker({ ttl: settings.comment_ttl, replyExisting: settings.reply_existing })
    const pending = [], live = settings.text_replies_enabled
    const stopped = new AbortController(), runSignal = signal
    signal = AbortSignal.any([runSignal, stopped.signal])
    let nextReply = 0, sendingPaused = false
    const collect = async () => {
      while (!signal.aborted) {
        const began = Date.now()
        const batch = await this.room.read(signal)
        signal.throwIfAborted()
        this.emit('ocr_status', batch.message)
        if (!batch.ready) { this.emit('comment_state', batch.message); await wait(1000, signal); continue }
        if (live && !this.room.state().input_found) this.emit('comment_state', '评论输入框尚不可用，继续采集，等待登录或发言权限恢复。')
        if (batch.overflow) this.emit('log', '评论更新较快，部分早期消息已过期；继续处理最新消息。')
        const names = [settings.own_names, this.room.account?.nickname || ''].filter(Boolean).join('\n')
        const parsed = batch.comments.flatMap(comment => parseComments([`${comment.user}：${comment.text}`], names).map(item => ({ ...item, ...(comment.id ? { id: comment.id } : {}) })))
        for (const comment of tracker.observe(parsed)) {
          pending.push({ at: Date.now(), comment }); if (pending.length > 50) pending.shift()
          this.emit('comment', `${comment.user}：${comment.text}`)
        }
        await wait(Math.max(100, settings.poll_seconds * 1000 - (Date.now() - began)), signal)
      }
    }
    const reply = async () => {
      while (!signal.aborted) {
        while (pending.length && Date.now() - pending[0].at > 30000) pending.shift()
        if (sendingPaused || (live && !this.room.state().input_found) || !pending.length || Date.now() < nextReply) { await wait(100, signal); continue }
        const { comment, at } = pending.shift()
        const names = [settings.own_names, this.room.account?.nickname || ''].filter(Boolean).join('\n')
        let answer = localAnswer(product, comment.text)
        if (!answer && model) {
          try { answer = await model.reply(product, comment.text, signal) } catch (e) { if (signal.aborted) throw e; this.emit('error', e.message) }
        }
        signal.throwIfAborted()
        if (Date.now() - at > 30000) { this.emit('log', `跳过已过期的问题：${comment.text}`); continue }
        if (!answer) { this.emit('log', `跳过未能依据资料回答的问题：${comment.text}`); continue }
        this.emit('comment_state', `正在回复 ${comment.user}`)
        const mention = settings.reply_mention ? `@${comment.user} ` : ''
        answer = trimReply(answer, Math.max(20, settings.max_reply - [...mention].length))
        const message = live ? answer : mention + answer
        let skip = false
        if (live) {
          let confirmed
          try { confirmed = await this.room.sendText(message, names, signal, comment) }
          catch (e) {
            if (!(e instanceof DraftNotVerified)) throw e
            skip = true; this.emit('error', `${e.message}；已跳过本条，继续监测。`); this.emit('comment_state', '发送未核实 · 已跳过，继续监测')
          }
          if (!skip) {
            this.emit('submitted', `${comment.user} ← ${message}`)
            if (confirmed === false) {
              sendingPaused = true; skip = true
              this.emit('error', '已尝试发送，但未在评论列表确认回复；评论自动发送已暂停，避免重复提交。采集和播报继续，请检查抖音登录状态或发言权限后重新开始。')
              this.emit('comment_state', '发送待核实 · 已暂停自动发送，继续采集评论')
            }
            if (confirmed === true) { this.emit('delivered', `评论列表已看到发送账号的回复 · ${comment.user} ← ${message}`); this.emit('comment_state', `已在评论列表确认回复 · ${comment.user}；等待新评论`) }
          }
        } else { this.emit('preview', `${comment.user} ← ${message}`); if (!replySpeaker) this.emit('comment_state', '已生成预览 · 当前未启用实际发送文字') }
        if (!skip && replySpeaker) {
          this.emit('comment_state', `正在语音回复 ${comment.user}`)
          await replySpeaker.speak(mention ? `${comment.user}，${answer}` : answer, signal)
          signal.throwIfAborted(); this.emit('spoken_reply', `${comment.user} ← ${message}`); this.emit('comment_state', `已播放语音回复 · ${comment.user}；等待新评论`)
        }
        if (!skip) tracker.rememberReply(message)
        nextReply = Date.now() + settings.reply_seconds * 1000
      }
    }
    try {
      this.emit('log', settings.reply_existing ? '开始监测；会处理当前可见问题及后续新评论。' : '开始监测；首帧仅建立去重基线，后续新评论才会回复。')
      this.emit('comment_state', '监测中 · 等待新评论')
      const tasks = [collect(), reply()].map(task => task.catch(error => { stopped.abort(); throw error }))
      const results = await Promise.allSettled(tasks)
      if (!runSignal.aborted) {
        const failed = results.find(result => result.status === 'rejected' && result.reason?.name !== 'AbortError')
        if (failed) throw failed.reason
      }
    } catch (e) {
      if (!runSignal.aborted) { this.emit('error', `评论监测停止：${e.message}`); this.emit('comment_state', `评论异常 · ${e.message}`) }
    } finally { stopped.abort(); if (runSignal.aborted) this.emit('comment_state', '已停止') }
  }
}
