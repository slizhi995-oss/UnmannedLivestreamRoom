import { CommentTracker, broadcastSegments, localAnswer, parseComments, trimReply, validateProduct, validateSettings } from './core.js'
import { ModelClient } from './model.js'
import { SpeechService, validateSpeechSettings } from './speech.js'
import { DraftNotVerified, PlaybackControl, wait } from './windows.js'
import { RoomBrowser } from './room-browser.js'
import { answerQuestion } from './answer.js'
import { plainSpeechText, supportsSpeechExpressions } from './speech-tags.js'

export class LiveEngine {
  constructor(bridge, emit, { room = new RoomBrowser(), speakerFactory = (s, key) => new SpeechService(s, bridge, key), modelFactory = (s, key) => new ModelClient(s.base_url, s.model, key || process.env.LIVE_AI_API_KEY || '', s) } = {}) {
    Object.assign(this, { bridge, room, emit, speakerFactory, modelFactory, tasks: [], running: false })
  }
  async start(product, settings, key, voiceKey, startSignal, { broadcastPaused = false, broadcastScriptApplied = false } = {}) {
    if (this.running) throw new Error('上一轮仍在停止，请稍候。')
    validateProduct(product); validateSettings(settings)
    // Voice replies take precedence over legacy text sending, including old configs.
    const speech = settings.broadcast_enabled, live = settings.text_replies_enabled && !settings.reply_audio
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
    const replySpeaker = monitor && settings.reply_audio ? this.speakerFactory(settings, voiceKey) : null
    const model = monitor && settings.base_url && settings.model ? this.modelFactory(settings, key) : null
    this.stopController = new AbortController()
    const signal = this.stopController.signal
    this.running = true
    this.runSettings = settings
    this.commentRepliesEnabled = settings.comment_replies_enabled
    this.commentsMonitoring = monitor
    this.broadcastEnabled = speech
    this.broadcastPoints = product.points
    this.activeBroadcastPoints = ''
    this.broadcastScriptApplied = Boolean(broadcastScriptApplied)
    this.broadcastControl = new PlaybackControl()
    this.broadcastAttempt = null
    this.manualPaused = Boolean(broadcastPaused) || !this.broadcastScriptApplied
    this.broadcastControl.paused = this.manualPaused
    this.commentPriority = false
    this.pendingComments = 0
    this.answering = false
    this.tasks = []
    if (settings.reply_audio) this.emit('log', '评论仅用语音回复；新评论优先暂停话术，积压达到 3 条时持续优先答评，处理完后自动继续播报。')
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
  updateBroadcastScript(points) {
    this.broadcastPoints = points
    if (this.running) this.broadcastScriptApplied = true
  }
  async invalidateBroadcastScript() {
    this.broadcastScriptApplied = false
    if (!this.running || !this.broadcastEnabled || this.stopController?.signal.aborted) return
    if (!this.manualPaused || !this.broadcastControl.paused || this.broadcastAttempt) {
      await this.pauseBroadcast(true)
    }
    this.emit('broadcast_state', '话术待应用 · 请先点击“应用话术”再开启播放播报')
  }
  async updateKnowledgeSelection(ids) {
    if (!this.running) return
    this.runSettings.knowledge_doc_ids = [...ids]
    this.commentReplyController?.abort()
    this.broadcastPoints = ''
    this.broadcastScriptApplied = false
    if (this.broadcastEnabled) await this.pauseBroadcast(true)
    await this.clearPendingReplies?.(true)
  }
  async configureRun(settings) {
    const changed = this.commentRepliesEnabled !== settings.comment_replies_enabled
    this.runSettings.speech_seconds = settings.speech_seconds
    this.runSettings.comment_replies_enabled = settings.comment_replies_enabled
    this.commentRepliesEnabled = settings.comment_replies_enabled
    if (!this.commentRepliesEnabled) this.commentReplyController?.abort()
    await this.clearPendingReplies?.()
    if (changed && this.commentsMonitoring) this.emit('comment_state', this.commentRepliesEnabled ? '监测中 · 等待新评论' : '语音回复已关闭 · 继续采集评论')
  }
  async pauseBroadcast(paused) {
    if (!this.running || !this.broadcastEnabled || this.stopController.signal.aborted) throw new Error('请先开始循环播报。')
    if (!paused) {
      if (!this.broadcastPoints?.trim()) throw new Error('知识库已切换，请先生成并应用新话术。')
      if (!this.broadcastScriptApplied) throw new Error('请先点击“应用话术”后再开启播放播报。')
    }
    this.manualPaused = paused
    if (paused) {
      // Discard this round (including its interval); the next Play starts afresh.
      this.broadcastControl.paused = true
      this.broadcastAttempt?.controller.abort()
    }
    await this.updateBroadcastPriority()
  }
  async updateBroadcastPriority() {
    if (!this.broadcastEnabled || this.stopController?.signal.aborted) return
    const attempt = this.broadcastAttempt
    if (attempt?.controller.signal.aborted) await attempt.done
    if (this.stopController.signal.aborted) return
    const paused = this.manualPaused || this.commentPriority
    if (paused) this.emit('broadcast_state', this.manualPaused ? '已手动暂停 · 本轮已取消，再次播放将从头播报' : this.pendingComments >= 3 ? `评论较多（待处理 ${this.pendingComments} 条）· 暂停话术，优先语音答评` : '已暂停话术 · 优先语音回复评论')
    else if (this.broadcastControl.paused) this.emit('broadcast_state', '准备播放话术')
    try { await this.broadcastControl.setPaused(paused) }
    catch (error) {
      // A manual pause may cancel a native auto-pause acknowledgement in flight.
      if (!attempt?.controller.signal.aborted || this.stopController.signal.aborted) throw error
      await attempt.done
      await this.updateBroadcastPriority()
    }
  }
  async broadcast(product, settings, speaker, signal) {
    let segments = broadcastSegments(product)
    let text = segments.join('\n')
    let round = 1
    try {
      const prepare = text => speaker.prepare ? speaker.prepare(text, signal) : { play: (signal, control) => speaker.speak(text, signal, control) }
      let playback = null
      this.activeBroadcastPoints = ''
      if (this.manualPaused) this.emit('broadcast_state', this.broadcastScriptApplied ? '语音播报已关闭 · 打开播放开关开启' : '话术待应用 · 请先点击“应用话术”再开启播放播报')
      while (!signal.aborted) {
        await this.broadcastControl.waitUntilPlaying(signal)
        if (this.manualPaused || !this.broadcastScriptApplied) { await wait(50, signal); continue }
        // Swap only between complete rounds; comment collection and the current
        // player retain their existing lifetime. Reuse audio until the draft changes.
        if (!playback || this.broadcastPoints !== this.activeBroadcastPoints) {
          const points = this.broadcastPoints
          segments = broadcastSegments({ points }); text = segments.join('\n')
          this.emit('broadcast_state', playback ? '正在准备更新后的话术音频…' : '正在准备完整话术音频，准备完成后连续播放…')
          playback = await prepare(text)
          signal.throwIfAborted()
          this.activeBroadcastPoints = points
          // A second edit during synthesis supersedes this version before playback.
          if (this.broadcastPoints !== points || this.manualPaused || !this.broadcastScriptApplied) continue
        }
        const controller = new AbortController()
        const playbackSignal = AbortSignal.any([signal, controller.signal])
        let finishAttempt
        const attempt = { controller, done: new Promise(resolve => { finishAttempt = resolve }) }
        this.broadcastAttempt = attempt
        try {
          this.emit('broadcast_state', `第 ${round} 轮 · 连续播放完整话术（共 ${segments.length} 段）`)
          this.emit('speech', text)
          await playback.play(playbackSignal, this.broadcastControl)
          playbackSignal.throwIfAborted()
          const endedAt = Date.now()
          let displayedInterval = -1
          while (Date.now() - endedAt < settings.speech_seconds * 1000) {
            if (displayedInterval !== settings.speech_seconds && !this.broadcastControl.paused) {
              displayedInterval = settings.speech_seconds
              this.emit('broadcast_state', `第 ${round} 轮播完 · 等待 ${settings.speech_seconds} 秒后播放下一轮`)
            }
            await wait(Math.min(100, Math.max(1, settings.speech_seconds * 1000 - (Date.now() - endedAt))), playbackSignal)
          }
        } catch (error) {
          if (signal.aborted || !controller.signal.aborted) throw error
        } finally {
          this.broadcastAttempt = null
          finishAttempt()
        }
        round++
      }
    } catch (e) {
      if (!signal.aborted) { this.emit('error', `播报停止：${e.message}`); this.emit('broadcast_state', `播报异常 · ${e.message}`) }
    } finally { if (signal.aborted) this.emit('broadcast_state', '已停止') }
  }
  async monitor(product, settings, model, replySpeaker, signal) {
    const tracker = new CommentTracker({ ttl: settings.comment_ttl, replyExisting: settings.reply_existing })
    const pending = [], live = settings.text_replies_enabled && !replySpeaker
    const stopped = new AbortController(), runSignal = signal
    signal = AbortSignal.any([runSignal, stopped.signal])
    let nextReply = 0, sendingPaused = false, collectingReady = false, interruption = '', answering = false
    let expressionCooldown = 0
    const updatePriority = async () => {
      if (!replySpeaker) return
      const count = (this.commentRepliesEnabled ? pending.length : 0) + Number(answering), priority = count > 0
      const changed = this.commentPriority !== priority || this.pendingComments !== count
      this.pendingComments = count
      this.commentPriority = priority
      if (changed) await this.updateBroadcastPriority()
    }
    this.clearPendingReplies = async (clearAll = false) => {
      if (clearAll || !this.commentRepliesEnabled) pending.length = 0
      await updatePriority()
    }
    const collect = async () => {
      while (!signal.aborted) {
        const began = Date.now()
        let batch
        try { batch = await this.room.read(signal) }
        catch (error) {
          signal.throwIfAborted()
          collectingReady = false; pending.length = 0
          await updatePriority()
          if (interruption !== error.message) this.emit('error', `评论读取暂不可用：${error.message}；持续检测，页面恢复后自动继续。`)
          interruption = error.message
          this.emit('comment_state', `等待恢复 · ${error.message}`)
          await wait(1000, signal)
          continue
        }
        signal.throwIfAborted()
        this.emit('ocr_status', batch.message)
        if (!batch.ready) {
          collectingReady = false; pending.length = 0; interruption = batch.message || '等待评论区'
          await updatePriority()
          this.emit('comment_state', `${interruption} 页面恢复后自动继续监测。`)
          await wait(1000, signal)
          continue
        }
        collectingReady = true
        if (interruption) {
          this.emit('log', '直播评论区已恢复，自动继续采集和回复。')
          this.emit('comment_state', '监测已恢复 · 等待新评论')
          interruption = ''
        }
        if (live && !this.room.state().input_found) this.emit('comment_state', '评论输入框尚不可用，继续采集，等待登录或发言权限恢复。')
        if (batch.overflow) this.emit('log', '评论更新较快，部分早期消息已过期；继续处理最新消息。')
        const names = [settings.own_names, this.room.account?.nickname || ''].filter(Boolean).join('\n')
        const parsed = batch.comments.flatMap(comment => parseComments([`${comment.user}：${comment.text}`], names).map(item => ({ ...item, ...(comment.id ? { id: comment.id } : {}) })))
        for (const comment of tracker.observe(parsed)) {
          if (this.commentRepliesEnabled) { pending.push({ at: Date.now(), comment }); if (pending.length > 50) pending.shift() }
          this.emit('comment', `${comment.user}：${comment.text}`)
        }
        // Set the pause flag synchronously; native acknowledgement is awaited by reply().
        updatePriority().catch(error => { if (!signal.aborted) this.emit('error', `暂停播报失败：${error.message}`) })
        await wait(Math.max(100, settings.poll_seconds * 1000 - (Date.now() - began)), signal)
      }
    }
    const reply = async () => {
      while (!signal.aborted) {
        while (pending.length && Date.now() - pending[0].at > 30000) pending.shift()
        await updatePriority()
        if (!this.commentRepliesEnabled || !collectingReady || sendingPaused || (live && !this.room.state().input_found) || !pending.length || Date.now() < nextReply) { await wait(100, signal); continue }
        answering = true; this.answering = true
        const replyController = new AbortController()
        this.commentReplyController = replyController
        const replySignal = AbortSignal.any([signal, replyController.signal])
        const { comment, at } = pending.shift()
        try {
          await updatePriority()
          if (replySpeaker && this.broadcastEnabled) await this.updateBroadcastPriority()
          replySignal.throwIfAborted()
          const names = [settings.own_names, this.room.account?.nickname || ''].filter(Boolean).join('\n')
          let answer = '', speechText = ''
          try {
            const result = await answerQuestion({ product, question: comment.text, knowledge: this.knowledge, model, signal: replySignal, knowledgeDocIds: settings.knowledge_doc_ids })
            answer = result.answer
            speechText = result.speechText || answer
            if (result.source === 'knowledge') this.emit('log', `知识库参考：${[...new Set(result.sources.map(s => s.filename))].join('、')}`)
          } catch (e) {
            if (replySignal.aborted) throw e
            this.emit('error', e.message); answer = Array.isArray(settings.knowledge_doc_ids) ? '' : plainSpeechText(localAnswer(product, comment.text))
          }
          replySignal.throwIfAborted()
          if (!collectingReady) continue
          if (Date.now() - at > 30000) { this.emit('log', `跳过已过期的问题：${comment.text}`); continue }
          if (!answer) { this.emit('log', `跳过未能依据资料回答的问题：${comment.text}`); continue }
          this.emit('comment_state', `正在回复 ${comment.user}`)
          const mention = settings.reply_mention ? `@${comment.user} ` : ''
          answer = trimReply(answer, Math.max(20, settings.max_reply - [...mention].length))
          const message = live ? answer : mention + answer
          let skip = false
          if (live) {
            let confirmed
            try { confirmed = await this.room.sendText(message, names, replySignal, comment) }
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
          } else if (!replySpeaker) { this.emit('preview', `${comment.user} ← ${message}`); this.emit('comment_state', '已生成预览 · 当前未启用实际发送文字') }
          if (!skip && replySpeaker) {
            this.emit('comment_state', `正在语音回复 ${comment.user}`)
            try {
              // Prepare both clips before speaking so synthesis does not extend
              // the brief pause after the viewer's name.
              const prepare = text => replySpeaker.prepare ? replySpeaker.prepare(text, replySignal) : { play: signal => replySpeaker.speak(text, signal) }
              const greeting = await prepare(`${plainSpeechText(comment.user)}宝贝`)
              // Keep text replies clean; discard delivery if the length guard replaced
              // the answer, the voice lacks support, or recent replies used an effect.
              const expressive = expressionCooldown === 0 && supportsSpeechExpressions(settings) && speechText !== answer && plainSpeechText(speechText) === answer
              const response = await prepare(expressive ? speechText : answer)
              replySignal.throwIfAborted()
              await greeting.play(replySignal)
              this.emit('comment_state', `已称呼 ${comment.user}宝贝 · 等待 0.3 秒后回答`)
              await wait(300, replySignal)
              this.emit('comment_state', `正在回答 ${comment.user}的问题`)
              await response.play(replySignal)
              expressionCooldown = expressive ? 2 : Math.max(0, expressionCooldown - 1)
            }
            catch (error) {
              replySignal.throwIfAborted()
              skip = true
              this.emit('error', `本条语音回复失败：${error.message}；继续处理后续评论。`)
              this.emit('comment_state', '语音回复失败 · 已跳过，继续监测')
            }
            if (!skip) {
              replySignal.throwIfAborted(); this.emit('spoken_reply', `${comment.user} ← ${message}`); this.emit('comment_state', `已播放语音回复 · ${comment.user}；等待新评论`)
            }
          }
          if (!skip) tracker.rememberReply(message)
          nextReply = Date.now() + (replySpeaker ? 0 : settings.reply_seconds * 1000)
        } catch (error) {
          if (signal.aborted || !replyController.signal.aborted) throw error
        } finally {
          answering = false; this.answering = false; this.commentReplyController = null
          await updatePriority()
          if (!this.commentRepliesEnabled && !signal.aborted) this.emit('comment_state', '语音回复已关闭 · 继续采集评论')
        }
      }
    }
    try {
      this.emit('log', settings.reply_existing ? '开始监测；会处理当前可见问题及后续新评论。' : '开始监测；首帧仅建立去重基线，后续新评论才会回复。')
      this.emit('comment_state', this.commentRepliesEnabled ? '监测中 · 等待新评论' : '语音回复已关闭 · 继续采集评论')
      const tasks = [collect(), reply()].map(task => task.catch(error => { stopped.abort(); throw error }))
      const results = await Promise.allSettled(tasks)
      if (!runSignal.aborted) {
        const failed = results.find(result => result.status === 'rejected' && result.reason?.name !== 'AbortError')
        if (failed) throw failed.reason
      }
    } catch (e) {
      if (!runSignal.aborted) { this.emit('error', `评论监测停止：${e.message}`); this.emit('comment_state', `评论异常 · ${e.message}`) }
    } finally {
      stopped.abort(); pending.length = 0; answering = false; this.answering = false
      this.clearPendingReplies = null
      await updatePriority().catch(() => {})
      if (runSignal.aborted) this.emit('comment_state', '已停止')
    }
  }
}
