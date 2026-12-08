import { useEffect, useRef, useState } from 'react'

type Target = 'room' | 'login'
const token = () => (window as unknown as { __ASSISTANT_TOKEN__?: string }).__ASSISTANT_TOKEN__ || sessionStorage.getItem('live-assistant-token') || ''

export function openRoomView(target: Target) {
  window.dispatchEvent(new CustomEvent('assistant-room-view', { detail: target }))
}

export function RoomView({ target }: { target: Target }) {
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState('')
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const container = useRef<HTMLElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const picture = useRef<HTMLImageElement>(null)
  const queue = useRef(Promise.resolve())
  const drag = useRef(false)
  const movedAt = useRef(0)
  const locked = useRef(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const show = (event: Event) => {
      if ((event as CustomEvent).detail !== target) return
      setOpen(true)
      if (target === 'login') dialog.current?.showModal()
      else setTimeout(() => container.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
    }
    const state = (event: Event) => {
      const detail = (event as CustomEvent).detail
      const runtime = detail.runtime || {}
      locked.current = !!(runtime.running || runtime.starting)
      setBusy(locked.current)
      if (target === 'login' && detail.room?.account?.logged_in && !['login_required', 'verification'].includes(detail.room?.status)) {
        setOpen(false); setSource(''); dialog.current?.close()
      }
    }
    window.addEventListener('assistant-room-view', show)
    window.addEventListener('assistant-room-state', state)
    return () => {
      window.removeEventListener('assistant-room-view', show)
      window.removeEventListener('assistant-room-state', state)
    }
  }, [target])

  useEffect(() => {
    if (!open) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>, currentUrl = ''
    const refresh = async () => {
      try {
        if (document.visibilityState === 'hidden') return
        const res = await fetch(`/api/room/view/frame?target=${target}`, { headers: { 'X-Assistant-Token': token() }, signal: abort.signal, cache: 'no-store' })
        if (!res.ok) throw new Error((await res.json()).error || '画面暂时不可用')
        const next = URL.createObjectURL(await res.blob())
        if (abort.signal.aborted) { URL.revokeObjectURL(next); return }
        const previous = currentUrl
        currentUrl = next
        setSource(next); setError('')
        if (previous) URL.revokeObjectURL(previous)
      } catch (err) {
        if (!abort.signal.aborted) { setError((err as Error).message); setSource(''); if (currentUrl) URL.revokeObjectURL(currentUrl); currentUrl = '' }
      } finally {
        if (!abort.signal.aborted) timer = setTimeout(refresh, 650)
      }
    }
    refresh()
    return () => { abort.abort(); clearTimeout(timer); if (currentUrl) URL.revokeObjectURL(currentUrl) }
  }, [open, target])

  const input = (body: Record<string, unknown>) => {
    if (locked.current) { setError('运行中可查看画面；请先停止运行再手动操作页面。'); return }
    queue.current = queue.current.then(async () => {
      if (locked.current) return
      const res = await fetch('/api/room/view/input', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assistant-Token': token() },
        body: JSON.stringify({ target, ...body }),
      })
      if (!res.ok) throw new Error((await res.json()).error || '页面操作失败')
    }).catch(err => setError(err.message))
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
  }, [open, source])

  const close = () => {
    if (drag.current) { input({ type: 'up', x: 0.5, y: 0.5 }); drag.current = false }
    setOpen(false); setSource(''); dialog.current?.close()
  }
  const content = <>
    <div className="card-header">
      <h2>{target === 'login' ? '在系统内登录抖音' : '内置直播间'}</h2>
      <button className="btn btn-ghost btn-sm" id={target === 'login' ? 'btnCloseLoginView' : 'btnHideRoomView'} onClick={close}>收起画面</button>
    </div>
    <p className="hint-line">{busy ? '正在运行，画面可查看。停止运行后可手动操作。' : '可直接点击、滚动或拖动页面；点击画面后可使用键盘。扫码、手机号登录和页面验证均在这里完成。'} 画面静音，关闭画面后仍会保持连接。</p>
    <div className="room-view-screen">
      {!source && <p className="room-view-placeholder">{error || '正在加载页面画面…'}</p>}
      <img ref={picture} src={source || undefined} hidden={!source} alt="抖音页面实时画面" tabIndex={0} draggable={false}
        onPointerDown={event => {
          if (event.button !== 0 || locked.current) return
          event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId)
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
    {target === 'room' && <div className="room-view-input">
      <label htmlFor={`${target}PageText`}>页面文字输入（支持中文）</label>
      <div className="input-with-action">
        <input id={`${target}PageText`} className="form-input" type="text" autoComplete="off" maxLength={2000} value={text} disabled={busy} placeholder="先点击页面中的输入位置，再在这里输入" onChange={event => setText(event.target.value)} />
        <button className="btn btn-outline" disabled={busy || !text} onClick={() => { input({ type: 'text', text }); setText('') }}>输入到页面</button>
        <button className="btn btn-outline" disabled={busy || !text} onClick={() => { input({ type: 'click-text', text }) }}>点击该文字</button>
      </div>
    </div>}
    {target === 'login' && <div className="btn-row"><button className="btn btn-primary" onClick={() => {
      window.dispatchEvent(new CustomEvent('assistant-check-account'))
    }}>完成登录，检测账号</button></div>}
  </>
  if (target === 'login') return <dialog ref={dialog} className="room-view-dialog" onCancel={close}><section className="room-view card">{open && content}</section></dialog>
  return <section ref={container} className="room-view card" id="embeddedRoom" hidden={!open}>{open && content}</section>
}
