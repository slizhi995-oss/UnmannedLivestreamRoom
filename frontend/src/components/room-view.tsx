import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useRoomFrames } from './use-room-frames'

type Target = 'room' | 'login'
const token = () => (window as unknown as { __ASSISTANT_TOKEN__?: string }).__ASSISTANT_TOKEN__ || sessionStorage.getItem('live-assistant-token') || ''

export function openRoomView(target: Target) {
  window.dispatchEvent(new CustomEvent('assistant-room-view', { detail: target }))
}

export function RoomView({ target }: { target: Target }) {
  const [open, setOpen] = useState(false)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const { source, error } = useRoomFrames(target, open)
  const [inputError, setInputError] = useState('')
  const [text, setText] = useState('')
  const container = useRef<HTMLElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  const queue = useRef(Promise.resolve())
  const drag = useRef(false)
  const movedAt = useRef(0)
  const locked = useRef(false)
  const embeddedLogin = useRef(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const relocate = () => {
      if (target !== 'login') return
      const welcome = document.getElementById('welcomePage')
      setHost(document.getElementById(welcome && !welcome.hidden ? 'welcomeLoginMount' : 'workspaceLoginMount'))
    }
    const show = (event: Event) => {
      if ((event as CustomEvent).detail !== target) return
      if (target === 'login' && !embeddedLogin.current) return
      setOpen(true)
      relocate()
      if (target === 'room') setTimeout(() => container.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
    }
    const state = (event: Event) => {
      const detail = (event as CustomEvent).detail
      embeddedLogin.current = detail.room?.login_mode === 'embedded'
      const runtime = detail.runtime || {}
      locked.current = !!(runtime.running || runtime.starting)
      setBusy(locked.current)
      if (target === 'login' && embeddedLogin.current && detail.room?.login_pending && !detail.runtime?.logging_out) {
        setOpen(true)
      }
      if (detail.runtime?.logging_out || detail.room?.login_available === false && !detail.room?.login_pending) {
        setOpen(false)
        setText('')
        setInputError('')
      }
      if (target === 'login' && (!embeddedLogin.current || (detail.room?.account?.logged_in && !['login_required', 'verification'].includes(detail.room?.status)))) {
        setOpen(false)
      }
      // The console updates page visibility after dispatching the state event.
      queueMicrotask(relocate)
    }
    window.addEventListener('assistant-room-view', show)
    window.addEventListener('assistant-room-state', state)
    window.addEventListener('welcome-hero-version-change', relocate)
    return () => {
      window.removeEventListener('assistant-room-view', show)
      window.removeEventListener('assistant-room-state', state)
      window.removeEventListener('welcome-hero-version-change', relocate)
    }
  }, [target])

  useEffect(() => {
    if (open && host) container.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [open, host])

  const input = (body: Record<string, unknown>) => {
    if (locked.current) { setInputError('运行中可查看画面；请先停止运行再手动操作页面。'); return }
    queue.current = queue.current.then(async () => {
      if (locked.current) return
      const res = await fetch('/api/room/view/input', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assistant-Token': token() },
        body: JSON.stringify({ target, ...body }),
        signal: AbortSignal.timeout(10000),
      })
      if (!res.ok) throw new Error((await res.json()).error || '页面操作失败')
      setInputError('')
    }).catch(err => setInputError(err.name === 'TimeoutError' ? '页面操作超时，请取消登录后重试。' : err.message))
  }
  const position = (event: { clientX: number; clientY: number }) => {
    const rect = picture.current!.getBoundingClientRect()
    return { x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)), y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)) }
  }
  useEffect(() => {
    const element = picture.current
    if (!open || !element) return
    const scroll = (event: WheelEvent) => { event.preventDefault(); input({ type: 'wheel', ...position(event), deltaY: Math.max(-2000, Math.min(2000, event.deltaY)) }) }
    element.addEventListener('wheel', scroll, { passive: false })
    return () => element.removeEventListener('wheel', scroll)
  }, [open, source, host])

  const close = () => {
    if (drag.current) { input({ type: 'up', x: 0.5, y: 0.5 }); drag.current = false }
    setOpen(false)
  }
  const content = <>
    <div className="card-header">
      <h2>{target === 'login' ? '抖音网页登录' : '内置直播间'}</h2>
      <button className="btn btn-ghost btn-sm" id={target === 'login' ? 'btnCloseLoginView' : 'btnHideRoomView'} onClick={close}>收起画面</button>
    </div>
    <p className="hint-line">{busy ? '正在运行，画面可查看。停止运行后可手动操作。' : '下方为抖音官方网页，可直接选择登录方式、填写信息或完成安全验证。支持点击、滚动、拖动和键盘操作。'} 画面静音，收起后仍会保持连接。</p>
    <div className="room-view-screen">
      {!source && <p className="room-view-placeholder">{error || '正在加载页面画面…'}</p>}
      <img ref={picture} src={source || undefined} hidden={!source} alt="抖音页面实时画面" tabIndex={0} draggable={false}
        onPointerDown={event => {
          if (event.button !== 0 || locked.current) return
          // Focusing a partially visible preview must not scroll it before we
          // map this pointer's screen coordinates into the remote page.
          event.preventDefault(); event.currentTarget.focus({ preventScroll: true }); event.currentTarget.setPointerCapture(event.pointerId)
          drag.current = true; input({ type: 'down', ...position(event) })
        }}
        onPointerMove={event => { if (drag.current && Date.now() - movedAt.current > 80) { movedAt.current = Date.now(); input({ type: 'move', ...position(event) }) } }}
        onPointerUp={event => { if (drag.current) { drag.current = false; input({ type: 'up', ...position(event) }) } }}
        onPointerCancel={event => { if (drag.current) { drag.current = false; input({ type: 'up', ...position(event) }) } }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return
          const key = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a' ? 'ControlOrMeta+A' : event.key
          if (['Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'ControlOrMeta+A'].includes(key)) { event.preventDefault(); input({ type: 'key', key }) }
          else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); input({ type: 'text', text: key }) }
        }}
        onPaste={event => { event.preventDefault(); input({ type: 'text', text: event.clipboardData.getData('text') }) }} />
    </div>
    {source && error && <p role="status" className="hint-line">{error}</p>}
    {inputError && <p role="alert" className="hint-line">{inputError}</p>}
    <div className="room-view-input">
      <label htmlFor={`${target}PageText`}>页面文字输入（支持中文）</label>
      <div className="input-with-action">
        <input id={`${target}PageText`} className="form-input" type="text" autoComplete="off" maxLength={2000} value={text} disabled={busy} placeholder="先点击页面中的输入位置，再在这里输入" onChange={event => setText(event.target.value)} />
        <button className="btn btn-outline" disabled={busy || !text} onClick={() => { input({ type: 'text', text }); setText('') }}>输入到页面</button>
      </div>
    </div>
    {target === 'login' && <div className="btn-row"><button className="btn btn-primary" disabled={busy} onClick={() => window.dispatchEvent(new CustomEvent('assistant-check-account'))}>完成登录，检测账号</button></div>}
  </>
  if (target === 'login') return host && createPortal(<section ref={container} className="room-view douyin-inline-login" id="embeddedDouyinLogin" hidden={!open} aria-label="抖音网页登录">{open && content}</section>, host)
  return <section ref={container} className="room-view card" id="embeddedRoom" hidden={!open}>{open && content}</section>
}
