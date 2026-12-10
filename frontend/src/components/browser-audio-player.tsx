import { useEffect, useRef, useState } from 'react'

type Command = { action: string; active?: boolean; id?: string; url?: string; paused?: boolean; sequence?: number }
type Job = { id: string; audio: HTMLAudioElement; abort: AbortController; paused: boolean; sequence: number; blocked: boolean; url: string; heartbeat: ReturnType<typeof setInterval> }
export const browserAudioClientId = crypto.randomUUID()
const token = () => (window as unknown as { __ASSISTANT_TOKEN__?: string }).__ASSISTANT_TOKEN__ || sessionStorage.getItem('live-assistant-token') || ''

export function BrowserAudioPlayer() {
  const [active, setActive] = useState(false)
  const [connected, setConnected] = useState(false)
  const [message, setMessage] = useState('网页声音连接中…')
  const [blocked, setBlocked] = useState(false)
  const client = useRef(browserAudioClientId)
  const jobs = useRef(new Map<string, Job>())
  const context = useRef<AudioContext | null>(null)

  const post = async (path: string, body: object) => {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assistant-Token': token() }, body: JSON.stringify({ client: client.current, ...body }), keepalive: true })
    if (!response.ok) throw new Error((await response.json()).error || '网页声音连接失败')
  }
  const report = (job: Job, status: string, error = '') => post('/api/audio/ack', { id: job.id, status, sequence: job.sequence, error })
  const dispose = (job: Job) => {
    if (jobs.current.get(job.id) !== job) return
    jobs.current.delete(job.id)
    clearInterval(job.heartbeat); job.abort.abort()
    job.audio.onended = null; job.audio.onerror = null
    job.audio.pause(); job.audio.removeAttribute('src'); job.audio.load()
    if (job.url) URL.revokeObjectURL(job.url)
    setBlocked([...jobs.current.values()].some(item => item.blocked))
  }
  const start = async (job: Job) => {
    if (job.abort.signal.aborted || job.paused || !job.url) return
    try {
      await job.audio.play()
      if (job.abort.signal.aborted) return
      // A pause/Stop may arrive while play() is resolving.
      if (job.paused) { job.audio.pause(); return }
      job.blocked = false
      setBlocked([...jobs.current.values()].some(item => item.blocked))
      setMessage('正在通过网页播放语音')
      await report(job, 'playing')
    } catch (error) {
      if (job.abort.signal.aborted || job.paused) return
      if ((error as Error).name === 'NotAllowedError') {
        job.blocked = true; setBlocked(true)
        setMessage('浏览器需要你点击启用声音，才能继续播报')
        report(job, 'blocked').catch(() => {})
      } else {
        const text = (error as Error).message || '音频播放失败'
        setMessage(text); report(job, 'error', text).catch(() => {}); dispose(job)
      }
    }
  }

  useEffect(() => {
    const stopAll = () => { for (const job of [...jobs.current.values()]) dispose(job) }
    const receive = (event: Event) => {
      const command: Command = (event as CustomEvent).detail
      if (command.action === 'owner') {
        setConnected(true); setActive(!!command.active)
        if (!command.active) stopAll()
        setMessage(command.active ? '网页声音已连接' : '声音由另一个标签页播放')
        return
      }
      if (!command.id) return
      if (command.action === 'play' && command.url) {
        const audio = new Audio()
        const job: Job = { id: command.id, audio, abort: new AbortController(), paused: !!command.paused, sequence: command.sequence || 0, blocked: false, url: '', heartbeat: setInterval(() => { report(job, 'heartbeat').catch(() => {}) }, 5000) }
        jobs.current.set(job.id, job)
        audio.onended = () => {
          report(job, 'ended').catch(() => {}); dispose(job)
          setMessage(jobs.current.size ? '正在通过网页播放语音' : '网页声音已连接')
        }
        audio.onerror = () => {
          const error = '浏览器无法解码音频，请重新试听。'
          report(job, 'error', error).catch(() => {}); dispose(job); setMessage(error)
        }
        const url = command.url
        ;(async () => {
          try {
            const response = await fetch(url, { headers: { 'X-Assistant-Token': token() }, signal: job.abort.signal, cache: 'no-store' })
            if (!response.ok) throw new Error('音频已取消或下载失败')
            const blob = await response.blob()
            if (job.abort.signal.aborted) return
            job.url = URL.createObjectURL(blob); audio.src = job.url
            if (job.paused) await report(job, 'paused')
            else await start(job)
          } catch (error) {
            if (!job.abort.signal.aborted) { const text = (error as Error).message; report(job, 'error', text).catch(() => {}); dispose(job); setMessage(text) }
          }
        })()
        return
      }
      const job = jobs.current.get(command.id)
      if (!job) return
      job.sequence = command.sequence ?? job.sequence
      if (command.action === 'stop') { dispose(job); setMessage('网页播放已停止') }
      if (command.action === 'pause') {
        job.paused = true; job.audio.pause()
        // pause() is synchronous: only acknowledge once this clip is silent.
        report(job, 'paused').catch(() => {}); setMessage('话术已暂停，等待语音回复')
      }
      if (command.action === 'resume') { job.paused = false; start(job) }
    }
    const disconnected = () => { stopAll(); setConnected(false); setMessage('网页声音连接中断，正在重连…') }
    window.addEventListener('assistant-audio-command', receive)
    window.addEventListener('assistant-audio-disconnected', disconnected)
    return () => { window.removeEventListener('assistant-audio-command', receive); window.removeEventListener('assistant-audio-disconnected', disconnected); stopAll(); context.current?.close(); context.current = null }
  }, [])

  const enable = async () => {
    try {
      // These calls stay inside the click gesture, so autoplay can be unlocked.
      for (const job of jobs.current.values()) if (job.blocked && !job.paused) start(job)
      if (!context.current) context.current = new AudioContext()
      await context.current.resume()
      await post('/api/audio/claim', {})
      if (!jobs.current.size) {
        const oscillator = context.current.createOscillator(), gain = context.current.createGain()
        oscillator.frequency.value = 660; gain.gain.value = .06
        oscillator.connect(gain); gain.connect(context.current.destination)
        oscillator.start(); oscillator.stop(context.current.currentTime + .2)
      }
      setMessage('网页声音已启用，请保持此页面打开')
    } catch (error) { setMessage((error as Error).message) }
  }

  return <aside className="browser-audio-control" aria-label="网页声音">
    <span role="status">{message}</span>
    <button id="btnEnableBrowserAudio" className="btn btn-outline btn-sm" disabled={!connected} onClick={enable}>
      {blocked ? '启用声音，继续播报' : active ? '测试网页声音' : '在本页播放声音'}
    </button>
  </aside>
}
