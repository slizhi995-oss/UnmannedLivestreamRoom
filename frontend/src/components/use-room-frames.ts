import { useEffect, useRef, useState } from 'react'

// Decode the next frame before displaying it, and keep the last good frame
// during a temporary capture failure. Object URLs live until React replaces them.
export function useRoomFrames(target: 'room' | 'login', enabled: boolean, identity = '', viewport?: { width: number; height: number }) {
  const [source, setSource] = useState('')
  const [error, setError] = useState('')
  const [updated, setUpdated] = useState('')
  const captureViewport = useRef(viewport)
  captureViewport.current = viewport
  const urls = useRef(new Set<string>())
  const release = (url: string) => { URL.revokeObjectURL(url); urls.current.delete(url) }

  useEffect(() => () => { if (source) release(source) }, [source])

  useEffect(() => {
    setSource(''); setError(''); setUpdated('')
    if (!enabled) return
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const owned = new Set<string>()
    const refresh = async () => {
      let next = ''
      try {
        if (document.visibilityState === 'hidden') return
        const token = (window as unknown as { __ASSISTANT_TOKEN__?: string }).__ASSISTANT_TOKEN__ || sessionStorage.getItem('live-assistant-token') || ''
        const query = new URLSearchParams({ target })
        const size = captureViewport.current
        if (target === 'room' && size) {
          query.set('width', String(size.width)); query.set('height', String(size.height))
        }
        const response = await fetch(`/api/room/view/frame?${query}`, {
          headers: { 'X-Assistant-Token': token }, signal: abort.signal, cache: 'no-store',
        })
        if (!response.ok) throw new Error((await response.json()).error || '画面暂时不可用')
        next = URL.createObjectURL(await response.blob())
        urls.current.add(next); owned.add(next)
        const image = new Image()
        image.src = next
        await image.decode()
        if (target === 'room' && size && Math.abs(image.naturalWidth * size.height / (image.naturalHeight * size.width) - 1) > 0.01) {
          throw new Error('直播画面尺寸未同步，请重启直播助理后重试。')
        }
        if (abort.signal.aborted) return
        setSource(next); next = ''
        setError('')
        setUpdated(new Date().toLocaleTimeString('zh-CN', { hour12: false }))
      } catch (err) {
        if (!abort.signal.aborted) setError((err as Error).message)
      } finally {
        if (next) { release(next); owned.delete(next) }
        // Drop retired URLs from this capture session's cleanup list.
        for (const url of owned) if (!urls.current.has(url)) owned.delete(url)
        if (!abort.signal.aborted) timer = setTimeout(refresh, 650)
      }
    }
    refresh()
    return () => {
      abort.abort(); clearTimeout(timer)
      for (const url of owned) release(url)
    }
  }, [target, enabled, identity])

  return { source, error, updated, setError }
}
