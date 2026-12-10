import { randomUUID } from 'node:crypto'

// One connected page owns sound. Jobs complete only after the browser confirms
// playback; a pause acknowledgement must arrive before comment audio can start.
export class BrowserAudio {
  clients = new Map()
  jobs = new Map()
  owner = null

  attach(id, send) {
    if (!/^[\w-]{8,100}$/.test(id) || this.clients.has(id)) throw new Error('无效或重复的网页播放器。')
    this.clients.set(id, send)
    if (!this.owner) this.owner = id
    this.publishOwner()
    return () => {
      if (this.clients.get(id) !== send) return
      this.clients.delete(id)
      if (this.owner === id) {
        for (const job of [...this.jobs.values()]) this.finish(job, new Error('播放网页已断开，请重新打开控制台后开始播报。'))
        this.owner = this.clients.keys().next().value || null
        this.publishOwner()
      }
    }
  }
  publishOwner() {
    for (const [id, send] of this.clients) send({ action: 'owner', active: id === this.owner })
  }
  claim(id) {
    if (!this.clients.has(id)) throw new Error('网页声音尚未连接，请刷新页面。')
    if (this.owner !== id && this.jobs.size) throw new Error('另一网页正在播放，请先停止播报再切换。')
    this.owner = id
    this.publishOwner()
  }
  send(job, command) {
    this.clients.get(job.owner)?.({ id: job.id, ...command })
  }
  finish(job, error) {
    if (!this.jobs.delete(job.id)) return
    clearInterval(job.watchdog)
    job.signal?.removeEventListener('abort', job.abort)
    if (job.control?.synchronize === job.synchronize) job.control.synchronize = null
    for (const pending of job.pending.values()) { clearTimeout(pending.timer); error ? pending.reject(error) : pending.resolve() }
    if (error) { this.send(job, { action: 'stop' }); job.reject(error) }
    else job.resolve({ ok: true, played: true })
  }
  play(path, signal, control) {
    signal?.throwIfAborted()
    if (!this.owner) return Promise.reject(new Error('请打开控制台网页并启用网页声音，再开始播报。'))
    return new Promise((resolve, reject) => {
      const job = { id: randomUUID(), owner: this.owner, path, signal, control, resolve, reject, pending: new Map(), sequence: 0, aliveUntil: Date.now() + 30000 }
      job.abort = () => this.finish(job, signal.reason)
      job.synchronize = () => {
        if (!this.jobs.has(job.id)) return Promise.resolve()
        const sequence = ++job.sequence
        const paused = !!control.paused
        let acknowledgement = Promise.resolve()
        if (paused) acknowledgement = new Promise((resolve, reject) => {
          const timer = setTimeout(() => {
            const error = new Error('网页播放器未确认暂停，已停止音频以避免叠音。')
            this.finish(job, error)
          }, 5000)
          job.pending.set(sequence, { resolve, reject, timer })
        })
        this.send(job, { action: paused ? 'pause' : 'resume', sequence })
        return acknowledgement
      }
      this.jobs.set(job.id, job)
      if (control) control.synchronize = job.synchronize
      signal?.addEventListener('abort', job.abort, { once: true })
      job.watchdog = setInterval(() => {
        if (Date.now() > job.aliveUntil) this.finish(job, new Error('网页播放器响应超时，请刷新页面并重新启用声音。'))
      }, 5000)
      job.watchdog.unref?.()
      this.send(job, { action: 'play', url: `/api/audio/file/${job.id}`, paused: !!control?.paused, sequence: 0 })
    })
  }
  acknowledge({ client, id, status, sequence, error }) {
    const job = this.jobs.get(id)
    if (!job) return // Late completion after Stop must never revive playback.
    if (job.owner !== client) throw new Error('此网页不是当前音频的播放器。')
    if (!['heartbeat', 'playing', 'paused', 'blocked', 'ended', 'error'].includes(status)) throw new Error('无效的播放状态。')
    job.aliveUntil = Date.now() + 30000
    if (status === 'paused') {
      const pending = job.pending.get(sequence)
      if (pending) { job.pending.delete(sequence); clearTimeout(pending.timer); pending.resolve() }
    }
    if (status === 'ended') this.finish(job)
    if (status === 'error') this.finish(job, new Error(String(error || '网页音频播放失败。').slice(0, 300)))
  }
  file(id) { return this.jobs.get(id)?.path }
  close() {
    for (const job of [...this.jobs.values()]) this.finish(job, new Error('服务已关闭。'))
    this.clients.clear(); this.owner = null
  }
}
