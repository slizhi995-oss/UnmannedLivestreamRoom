import { useEffect, useRef, useState } from 'react'
import { MonitorPlay, Maximize2, Radio, ExternalLink } from 'lucide-react'
import { openRoomView } from './room-view'
import { useRoomFrames } from './use-room-frames'

type RoomState = { url?: string; status?: string; message?: string }

export function LiveRoomPreview() {
  const container = useRef<HTMLElement>(null)
  const screen = useRef<HTMLDivElement>(null)
  const [fill, setFill] = useState(true)
  const [frameRatio, setFrameRatio] = useState(1.6)
  const [screenSize, setScreenSize] = useState({ width: 0, height: 0 })
  const [room, setRoom] = useState<RoomState>({})
  const [liveStage, setLiveStage] = useState(false)
  const [visible, setVisible] = useState(false)
  const [retry, setRetry] = useState(0)
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState('')
  const [running, setRunning] = useState(false)
  const [loggingIn, setLoggingIn] = useState(false)
  const connected = !!room.url && !['disconnected', 'connecting'].includes(room.status || '')
  const { source, error, updated, setError } = useRoomFrames('room', visible && connected && liveStage, `${room.url || ''}:${retry}`)

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setScreenSize({ width, height })
    })
    if (screen.current) observer.observe(screen.current)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    setLiveStage(document.getElementById('tab-overview')?.dataset.stage === 'live')
    const state = (event: Event) => {
      const detail = (event as CustomEvent).detail
      setRoom(detail.room || {})
      setRunning(!!(detail.runtime?.running || detail.runtime?.starting))
      if (typeof detail.runtime?.running === 'boolean') setLiveStage(detail.runtime.running)
    }
    const stage = (event: Event) => setLiveStage((event as CustomEvent).detail === 'live')
    window.addEventListener('assistant-room-state', state)
    window.addEventListener('assistant-workspace-stage', stage)
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting))
    if (container.current) observer.observe(container.current)
    return () => { observer.disconnect(); window.removeEventListener('assistant-room-state', state); window.removeEventListener('assistant-workspace-stage', stage) }
  }, [])

  return <section className="card live-room-preview" id="liveRoomPreview" ref={container}>
    <div className="card-header">
      <h2><Radio size={17} aria-hidden="true" />直播间画面</h2>
      <div className="btn-row">
        <span className={`badge ${source ? 'badge-success' : 'badge-neutral'}`}>{source ? '画面同步中' : connected ? '等待画面' : '未连接'}</span>
        <button className="btn btn-ghost btn-sm" disabled={!connected} onClick={() => setRetry(value => value + 1)}>刷新</button>
        <button className="btn btn-outline btn-sm" disabled={!source} aria-pressed={!fill}
          title={fill ? '缩小画面，一次显示完整网页' : '等比例铺满预览框，可滚动查看完整网页'}
          onClick={() => setFill(value => !value)}>{fill ? '完整显示' : '铺满画面'}</button>
        <button className="btn btn-outline btn-sm" disabled={!connected || opening} onClick={async () => {
          setOpening(true); setOpenError('')
          try {
            const token = (window as unknown as { __ASSISTANT_TOKEN__?: string }).__ASSISTANT_TOKEN__ || sessionStorage.getItem('live-assistant-token') || ''
            const response = await fetch('/api/room/show', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assistant-Token': token }, body: '{}' })
            const result = await response.json()
            if (!response.ok || result.ok === false) throw new Error(result.error || '无法打开直播画面')
            window.dispatchEvent(new CustomEvent('assistant-room-view', { detail: 'room' }))
          } catch (err) { setOpenError((err as Error).message) }
          finally { setOpening(false) }
        }}><ExternalLink size={14} aria-hidden="true" />{opening ? '正在打开…' : '打开直播间操作画面'}</button>
        <button className="btn btn-outline btn-sm" disabled={!source} onClick={() => {
          const action = document.fullscreenElement ? document.exitFullscreen() : container.current?.requestFullscreen()
          action?.catch(() => setError('当前浏览器无法进入全屏，请使用浏览器缩放查看。'))
        }}><Maximize2 size={14} aria-hidden="true" />全屏</button>
      </div>
    </div>
    {room.message && <p className="hint-line" role="status">{room.message}</p>}
    {room.status === 'login_required' && <div className="btn-row">
      <button className="btn btn-primary-soft btn-sm" disabled={loggingIn} onClick={async () => {
        setLoggingIn(true); setOpenError('')
        try {
          const token = (window as unknown as { __ASSISTANT_TOKEN__?: string }).__ASSISTANT_TOKEN__ || sessionStorage.getItem('live-assistant-token') || ''
          if (running) {
            const response = await fetch('/api/stop', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assistant-Token': token }, body: '{}' })
            const result = await response.json()
            if (!response.ok || result.ok === false) throw new Error(result.error || '停止运行失败，请先点击顶部停止')
            // Stop acknowledges cancellation before every task has exited.
            // Wait for idle so a late response cannot lock the login view again.
            let stopped = result.state
            for (let attempt = 0; stopped?.runtime?.running || stopped?.runtime?.starting; attempt++) {
              if (attempt >= 100) throw new Error('仍在停止运行，请稍后再登录')
              await new Promise(resolve => setTimeout(resolve, 100))
              const stateResponse = await fetch('/api/state', { headers: { 'X-Assistant-Token': token }, cache: 'no-store' })
              const current = await stateResponse.json()
              if (!stateResponse.ok || !current.state) throw new Error(current.error || '无法确认停止状态')
              stopped = current.state
            }
            if (stopped) window.dispatchEvent(new CustomEvent('assistant-room-state', { detail: stopped }))
          }
          const response = await fetch('/api/douyin/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assistant-Token': token }, body: '{}' })
          const result = await response.json()
          if (!response.ok || result.ok === false) throw new Error(result.error || '无法打开登录网页')
          if (result.state) window.dispatchEvent(new CustomEvent('assistant-room-state', { detail: result.state }))
          if (result.room?.login_mode === 'embedded') openRoomView('login')
        } catch (err) { setOpenError((err as Error).message) }
        finally { setLoggingIn(false) }
      }}>{running ? '停止并登录当前直播页' : '登录当前直播页'}</button>
      <span className="hint-line">请在当前直播页完成登录，登录后再开始运行。</span>
    </div>}
    {openError && <p className="hint-line" role="alert">{openError}</p>}
    <div className="live-preview-screen" ref={screen}>
      {source ? <div className="live-preview-viewport" data-fit={fill ? 'fill' : 'contain'} tabIndex={0}
        role="region" aria-label={fill ? '直播间画面，可滚动查看完整网页' : '直播间完整网页画面'}>
        <img src={source} alt="已连接抖音直播间的完整页面画面"
          onLoad={event => setFrameRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)}
          style={fill ? {
            width: Math.max(screenSize.width, screenSize.height * frameRatio),
            height: Math.max(screenSize.height, screenSize.width / frameRatio),
          } : undefined} />
      </div> : <div className="live-preview-empty">
        <MonitorPlay size={42} strokeWidth={1.3} aria-hidden="true" />
        <strong>{error ? '画面暂时不可用' : connected ? '正在获取直播间画面…' : '在这里查看你的直播间'}</strong>
        <p>{error || (connected ? room.message : '先在开播准备中连接直播间，即可同步查看直播视频、商品和互动区。')}</p>
        {!connected && <button className="btn btn-primary-soft" onClick={() => window.dispatchEvent(new CustomEvent('assistant-goto-prepare'))}>前往连接直播间</button>}
      </div>}
    </div>
    <div className="live-preview-footer"><span>{fill ? '铺满画面 · 可滚动查看全页' : '完整页面'} · 静音预览 · 约每秒刷新一次</span><span>{updated ? `最近更新 ${updated}` : '连接与播报状态以工作台提示为准'}</span></div>
    {error && source && <p role="status" className="hint-line">{error}</p>}
  </section>
}
