import { setTimeout as delay } from 'node:timers/promises'

const desktopHosts = new Set(['www.douyin.com', 'douyin.com'])
const mobileHosts = new Set(['webcast.amemv.com', 'www.iesdouyin.com', 'iesdouyin.com'])
const safeUrl = value => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : null
  } catch { return null }
}
export function desktopRoomUrl(value) {
  const url = safeUrl(value)
  if (!url) return null
  const id = url.hostname === 'live.douyin.com'
    ? /^\/(\d{1,30})\/?$/.exec(url.pathname)?.[1]
    : desktopHosts.has(url.hostname) ? /^\/(?:follow\/live|live)\/(\d{1,30})\/?$/.exec(url.pathname)?.[1] : null
  return id ? `https://live.douyin.com/${id}${url.search}` : null
}
export function isSharePage(value) {
  const url = safeUrl(value)
  return !!url && (
    (url.hostname === 'v.douyin.com' && /^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) ||
    (desktopHosts.has(url.hostname) && /^\/share\/live\/\d+\/?$/.test(url.pathname)) ||
    (mobileHosts.has(url.hostname) && /^\/(?:douyin\/webcast\/reflow|share\/live)\/\d+\/?$/.test(url.pathname))
  )
}
export function liveRoomUrl(value) {
  value = String(value).normalize('NFKC').trim().replace(/\\([:/])/g, '$1')
  if (!value) return 'https://live.douyin.com/'
  if (/^[0-9]{1,30}$/.test(value)) return 'https://live.douyin.com/' + value
  const match = value.match(/https:\/\/[^\s<>"，。；）】]+/u)
  if (!match) throw new Error('请粘贴抖音直播间 HTTPS 链接、分享文字或数字直播间号。')
  const text = match[0].replace(/[.,;!?)]+$/, '')
  const desktop = desktopRoomUrl(text)
  if (desktop) return desktop
  const url = safeUrl(text)
  if (isSharePage(text) || (url?.hostname === 'live.douyin.com' && url.pathname === '/')) return text
  throw new Error('请使用抖音直播间的 HTTPS 链接、关注页直播链接或分享短链接。')
}

// Only use explicit desktop links / web_rid. The long ID in /reflow/ is an
// internal live-session ID and must never be substituted for a desktop room ID.
export function sharedPageTarget(currentUrl, links, ownerId = '', profile = false, sessionRoomId = '') {
  const current = safeUrl(currentUrl)
  if (!current) return null
  if (!profile && isSharePage(currentUrl)) {
    const id = current.searchParams.get('web_rid')
    if (id && /^\d{1,30}$/.test(id)) return `https://live.douyin.com/${id}`
  }
  const candidates = new Set()
  for (const link of links) {
    const target = desktopRoomUrl(link.href)
    if (!target) continue
    if (profile) {
      const query = new URL(target).searchParams
      const sameOwner = ownerId && query.get('anchor_id') === ownerId
      const sameSession = sessionRoomId && query.get('room_id') === sessionRoomId
      if (!sameOwner && !sameSession) continue
    }
    if (!profile && !link.canonical && !/进入直播间|观看直播/.test(link.text)) continue
    candidates.add(target)
  }
  // An ambiguous page must not send the assistant into another host's stream.
  return candidates.size === 1 ? [...candidates][0] : null
}

export async function resolveSharedRoom(page, { signal, navigate, timeout = 10000 } = {}) {
  const deadline = Date.now() + timeout
  let profileUrl = '', ownerId = '', sessionRoomId = '', onProfile = false, mobileSince = 0
  while (Date.now() < deadline) {
    signal?.throwIfAborted()
    const current = page.url()
    const desktop = desktopRoomUrl(current)
    if (desktop) return desktop
    const url = safeUrl(current)
    if (!url || (!isSharePage(current) && current !== profileUrl)) throw new Error('分享链接跳转到了非直播页面，请重新复制该直播间的分享链接。')
    if (!onProfile) {
      ownerId ||= url.searchParams.get('share_user_id') || ''
      // Compare the live-session ID with the profile link's room_id; it is
      // identity evidence only, never a substitute for the desktop room ID.
      sessionRoomId ||= /\/(?:reflow|share\/live)\/(\d+)\/?$/.exec(url.pathname)?.[1] || ''
      const secUid = url.searchParams.get('sec_user_id')
      if (secUid && /^[A-Za-z0-9_-]{10,200}$/.test(secUid)) profileUrl = `https://www.douyin.com/user/${secUid}`
    }
    let snapshot
    try {
      snapshot = await page.evaluate(() => ({
        text: (document.body?.innerText || '').slice(0, 12000),
        links: [...document.querySelectorAll('a[href],link[rel="canonical"]')].map(a => ({ href: a.href, text: a.innerText || a.textContent || '', canonical: a.tagName === 'LINK' })),
        verification: [...document.querySelectorAll('[id*="captcha"],[class*="captcha"],iframe[src*="captcha"]')].some(el => {
          if (el.closest('[hidden],[aria-hidden="true"]')) return false
          const style = getComputedStyle(el), rect = el.getBoundingClientRect()
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0 &&
            (typeof el.checkVisibility !== 'function' || el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
        }),
      }))
    } catch (error) {
      signal?.throwIfAborted()
      if (!/Execution context was destroyed|Cannot find context/.test(error.message)) throw error
      await delay(200, undefined, { signal }); continue
    }
    signal?.throwIfAborted()
    const target = sharedPageTarget(current, snapshot.links, ownerId, onProfile, sessionRoomId)
    if (target) { await navigate(target); continue }
    if (snapshot.verification || /请完成安全验证|拖动滑块完成/.test(snapshot.text)) throw new Error('抖音直播分享页需要安全验证。请点击“打开外部直播窗口”，在直播间 / 分享页标签完成验证后重新连接。')
    if (/直播已结束|主播已下播|暂未开播/.test(snapshot.text)) throw new Error('该分享对应的直播已结束或尚未开播，请开播后重新复制直播链接。')
    // Mobile landing pages may only offer an app deep link. The owner's public
    // profile provides the current desktop live entry using the same session.
    if (url.hostname !== 'v.douyin.com') mobileSince ||= Date.now()
    if (!onProfile && profileUrl && mobileSince && Date.now() - mobileSince >= 600) {
      await navigate(profileUrl); onProfile = true
    }
    await delay(200, undefined, { signal })
  }
  signal?.throwIfAborted()
  throw new Error(onProfile
    ? '已识别分享中的主播，但未找到可用的电脑端直播入口。请确认主播仍在直播；若窗口提示登录，请登录后重连，也可粘贴电脑浏览器中的完整直播间地址。'
    : '抖音分享页未提供可用的电脑端直播入口。请确认仍在直播，或粘贴电脑浏览器中 live.douyin.com 的完整房间地址。')
}
