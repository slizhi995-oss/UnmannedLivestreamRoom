/** Runs inside the room page. No requests, credentials, private APIs or OCR. */
export function installRoomReader() {
  const readerVersion = 14
  if (window.__liveAssistantRoom?.version === readerVersion) return
  window.__liveAssistantRoom?.dispose?.()
  let sequence = 0, dirty = true
  const history = [], seenNodes = new WeakMap()
  const generation = `${Date.now()}-${Math.random()}`
  const clean = value => (value || '').normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim()
  const visible = el => el instanceof Element && !el.hidden && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' && !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length)
  const all = (selector, root = document) => [...root.querySelectorAll(selector)]
  let renderText = '', paceCount = -1, renderUser = null
  const validNickname = value => value && !/^(登录|头像|我的头像|用户头像|我|我的主页|个人主页|我的作品|我的喜欢|我的收藏|关注|粉丝|退出登录)$/.test(value)
  const profileId = link => {
    try {
      const url = new URL(link.getAttribute('href'), location.href)
      if (!['http:', 'https:'].includes(url.protocol) || !['www.douyin.com', 'douyin.com', 'live.douyin.com'].includes(url.hostname)) return ''
      const id = /^\/user\/([^/]+)\/?$/.exec(url.pathname)?.[1] || ''
      return id
    } catch { return '' }
  }
  function extractJsonObject(source, startIndex) {
    const open = source.indexOf('{', startIndex)
    if (open < 0) return null
    let depth = 0, inString = false, escaped = false
    const limit = Math.min(source.length, open + 50000)
    for (let i = open; i < limit; i++) {
      const ch = source[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
      } else if (ch === '"') inString = true
      else if (ch === '{') depth++
      else if (ch === '}') {
        if (--depth === 0) return source.slice(open, i + 1)
      }
    }
    return null
  }
  function bootstrapUser() {
    const text = document.getElementById('RENDER_DATA')?.textContent || ''
    if (text) {
      if (text !== renderText) {
        renderText = text; paceCount = -1; renderUser = null
        if (text.length <= 2_000_000) {
          try { renderUser = JSON.parse(text).app?.user || null }
          catch { try { renderUser = JSON.parse(decodeURIComponent(text)).app?.user || null } catch {} }
        }
      }
      return renderUser
    }
    const pace = Array.isArray(window.__pace_f) ? window.__pace_f : null
    const count = pace ? pace.length : 0
    if (renderText !== '' || count !== paceCount) {
      renderText = ''; paceCount = count; renderUser = null
      if (pace && count <= 500) {
        for (const entry of pace) {
          const chunk = Array.isArray(entry) ? entry[1] : entry
          if (typeof chunk !== 'string' || !chunk.includes('defaultHeaderUserInfo')) continue
          const marker = chunk.indexOf('"defaultHeaderUserInfo"')
          const raw = marker >= 0 ? extractJsonObject(chunk, marker + 23) : null
          if (!raw) continue
          try {
            const parsed = JSON.parse(raw)
            if (parsed && typeof parsed === 'object') {
              const info = parsed.info && typeof parsed.info === 'object'
                ? Object.fromEntries(Object.entries(parsed.info).map(([k, v]) => [k, v === '$undefined' ? '' : v]))
                : null
              renderUser = { isLogin: parsed.isLogin === true, statusCode: parsed.statusCode ?? 0, info }
              break
            }
          } catch {}
        }
      }
    }
    return renderUser
  }
  function navigationAccount() {
    // The current Douyin / Douyin Live header uses divs, empty avatar alt text
    // and a hidden account menu. A visible avatar in this self-navigation area
    // is required; feed/host avatars must never become login evidence.
    const navigation = document.getElementById('douyin-header-menuCt')
    if (!navigation) return null
    const avatars = all('[data-e2e="live-avatar"]', navigation).filter(visible)
    const links = avatars.length
      ? avatars.map(avatar => avatar.closest('a[href]')).filter(link => link && navigation.contains(link) && profileId(link))
      : all('a[href*="/user/"]', navigation).filter(link => visible(link) && !link.closest('[class*="userMenuPanel"]') && all('img', link).some(visible) && profileId(link))
    const ids = [...new Set(links.map(profileId))]
    if (ids.length !== 1) return null
    const navigationId = ids[0], link = links[0]
    const currentBootstrap = bootstrapUser()
    const info = currentBootstrap?.info
    const matches = currentBootstrap?.isLogin === true && currentBootstrap.statusCode === 0 && info &&
      (navigationId === 'self' || [info.secUid, info.sec_uid, info.uid].some(id => id != null && String(id) === navigationId))
    const userId = navigationId === 'self' ? matches && String(info.secUid || info.sec_uid || info.uid || '') : navigationId
    if (!userId || userId === 'self') return null
    const menu = link.parentElement?.querySelector('[class*="userMenuPanel"]') || navigation.querySelector('[class*="userMenuPanel"]')
    // Read only the identity row around the menu avatar, excluding liked
    // videos, history and other links that also point at /user/self.
    const card = (menu?.querySelector('[data-e2e="live-avatar"]') || menu?.querySelector('a[href*="/user/"] img'))?.closest('a[href]')?.parentElement
    const names = card ? [...new Set(all('a[href*="/user/"]', card).filter(item => [navigationId, userId].includes(profileId(item)))
      .map(item => clean(item.textContent)).filter(validNickname))] : []
    const nickname = names.length === 1 ? names[0] : names.length === 0 && matches ? clean(info.nickname) : ''
    if (!validNickname(nickname)) return null
    if (navigationId === 'self' && nickname !== clean(info.nickname)) return null
    const avatar = link.querySelector('img')?.getAttribute('src') || (matches ? info.avatarUrl : '') || ''
    return { logged_in: true, nickname, user_id: userId,
      platform_id: matches ? String(info.uniqueId || info.shortId || '') : '',
      avatar_url: /^https?:\/\//i.test(avatar) ? avatar : '' }
  }
  function selfAccount() {
    // Only explicit self-account/navigation areas may identify the logged-in
    // user. A host card or a comment nickname is never a login identity.
    const self = document.querySelector('[data-e2e="user-self"],header [data-e2e="user-info"],nav [data-e2e="user-info"],header [data-e2e="user-profile"],[data-e2e="top-nav"] [data-e2e="user-info"]')
    const link = self?.querySelector('a[href*="/user/"]') || (self?.matches('a[href*="/user/"]') ? self : null)
    const nickname = clean(self?.querySelector('[data-e2e="user-nickname"],[class*="nickname"],[class*="user-name"]')?.textContent || self?.querySelector('img')?.getAttribute('alt'))
    const avatar = self?.querySelector('img')?.getAttribute('src') || ''
    return link && nickname && !/^(登录|头像|我的头像|用户头像|我)$/.test(nickname)
      ? { logged_in: true, nickname, user_id: link.getAttribute('href').split('/user/')[1]?.split(/[?#/]/)[0] || '', platform_id: '', avatar_url: /^https?:\/\//i.test(avatar) ? avatar : '' }
      : navigationAccount()
  }
  if (location.hostname !== 'live.douyin.com' || !/^\/(?:follow\/live\/|live\/)?\d+\/?$/.test(location.pathname)) {
    // Login pages stay under the user's control. Read identity on demand;
    // never mute media, mark editors or run continuous room scans here.
    window.__liveAssistantRoom = {
      version: readerVersion,
      snapshot() {
        const verification = all('[id*="captcha"],[class*="captcha"],iframe[src*="captcha"]').some(visible)
        const loginDialog = all('[role="dialog"],[class*="login-panel"],[class*="login-dialog"]').some(el => visible(el) && /登录|扫码/.test(el.innerText))
        const guestHeader = all('#douyin-header-menuCt button,#douyin-header-menuCt [role="button"]').some(el => visible(el) && /^(登录|立即登录)$/.test(clean(el.innerText)))
        const account = selfAccount()
        const login = loginDialog || (!account && guestHeader)
        return { account, status: verification ? 'verification' : login ? 'login_required' : 'waiting', chat_found: false, input_found: false, send_found: false, comments: [] }
      },
    }
    return
  }
  const contentSelector = '[data-e2e="chat-message-text"],[data-e2e="message-content"],[class*="content-with-emoji"],[class*="chat-message-content"],[class*="chatMessageContent"]'
  const userSelector = '[data-e2e="chat-message-user"],[data-e2e="message-user"],[class*="nickname"],[class*="NickName"],[class*="user-name"],[class*="userName"],a[href*="/user/"]'
  const rowSelector = '[data-e2e="chat-message"],[data-e2e="live-chat-message"],[data-message-id],[data-msg-id],[class*="chatroom___item"],[class*="chat-item"],[class*="chatItem"],[class*="ChatMessage"]'
  let current = { chat_found: false, input_found: false, send_found: false, comments: [], status: 'waiting', message: '正在等待直播间评论区加载。' }
  let activeRoot = null, currentRows = []
  function replyTarget() {
    const input = document.querySelector('[data-live-assistant-input="true"]')
    const composer = input?.closest('[data-e2e="chat-room"],.webcast-chatroom') || input?.parentElement?.parentElement
    const target = composer && all('[data-e2e="reply-target"],[data-reply-user],[class*="reply-target"],[class*="replyTarget"]', composer).find(visible)
    if (target) {
      const user = target.getAttribute('data-reply-user') || clean(target.textContent).replace(/^(?:正在)?回复\s*[:：]?\s*@?/, '').replace(/[:：×✕]$/, '').trim()
      return { user, mention: false }
    }
    // Slate and other native editors may keep the user ID in editor state,
    // while exposing only a non-editable mention node in the DOM.
    const entity = input && all('[contenteditable="false"],[data-e2e="mention-user"]', input).find(el => visible(el) && clean(el.textContent).startsWith('@'))
    if (entity) return { user: clean(entity.textContent).replace(/^@/, '').trim(), mention: true }
    const placeholder = input?.getAttribute('placeholder') || input?.getAttribute('data-placeholder') || ''
    const match = placeholder.match(/^回复\s*@?(.+?)\s*[:：]?$/)
    return match ? { user: match[1].trim(), mention: false } : null
  }
  function parseRow(row) {
    if (row.closest('[contenteditable="true"],textarea,input')) return null
    const kind = (row.getAttribute('data-message-type') || row.getAttribute('data-msg-type') || '').toLowerCase()
    if (kind && !['chat', 'comment', 'text', 'danmaku', '1'].includes(kind)) return null
    const userNode = row.querySelector(userSelector), bodyNode = row.querySelector(contentSelector)
    let user = clean(userNode?.textContent).replace(/[:：]$/, '').trim(), text = clean(bodyNode?.textContent)
    if (!user || !text) {
      const raw = clean(row.innerText || row.textContent), match = raw.match(/^(.{1,32}?)\s*[:：]\s*(.{1,300})$/u)
      if (!match) return null
      user = match[1].trim(); text = match[2].trim()
    }
    if (!user || !text || text.length > 300 || user.length > 32) return null
    const id = row.getAttribute('data-message-id') || row.getAttribute('data-msg-id') || ''
    const user_id = profileId(userNode?.closest('a[href]') || userNode?.querySelector('a[href]') || row.querySelector('a[href*="/user/"]'))
    return { user, text, ...(id ? { id } : {}), ...(user_id ? { user_id } : {}) }
  }
  function remember(row, comment) {
    const fingerprint = `${comment.id || ''}|${comment.user}|${comment.text}`
    if (seenNodes.get(row) === fingerprint) return
    seenNodes.set(row, fingerprint)
    history.push({ ...comment, sequence: ++sequence, at: Date.now() })
    if (history.length > 1000) history.shift()
  }
  function scan() {
    dirty = false
    for (const media of document.querySelectorAll('video,audio')) media.muted = true
    const editors = all('textarea,input:not([type="password"]):not([type="hidden"]),[contenteditable="true"]').filter(visible)
    // Douyin removes data-placeholder and our marker when Slate rebuilds a
    // non-empty editor. Locate the composer by its stable container as well.
    const input = editors.find(el => el.closest('[data-e2e="live-chatting"],#chatInput,.webcast-chatroom___input-container')) || editors.find(el => el.hasAttribute('data-live-assistant-input')) || editors.find(el => /互动|说点|聊点|发言|评论|发送弹幕|^回复/.test([el.getAttribute('placeholder'), el.getAttribute('data-placeholder'), el.getAttribute('aria-label'), el.parentElement?.innerText].filter(Boolean).join(' '))) || null
    // Composer/emoji/send classes share "webcast-chatroom" with the actual
    // room. A substring closest() selects the composer and loses every row.
    const rootSelector = '[data-e2e="chat-room"],[data-e2e="live-chat-room"],[data-e2e="chat-list"],[data-e2e="live-chat"],[role="log"],.webcast-chatroom'
    const roots = all(rootSelector + ',[class*="chatroom"],[class*="ChatRoom"]').filter(visible)
    let root = input?.closest(rootSelector) || roots.find(el => el.querySelector(rowSelector)) || roots.find(el => el.childElementCount > 0)
    // Hashed layout classes: infer the chat column from its composer and nickname colon rows.
    if (!root && input) {
      for (let parent = input.parentElement, depth = 0; parent && parent !== document.body && depth < 6; parent = parent.parentElement, depth++) {
        if (all('span,a', parent).some(el => /^(?:.{1,32})?[:：]$/.test(clean(el.textContent))) || parent.querySelector(rowSelector)) { root = parent; break }
      }
    }
    activeRoot = root
    const candidates = root ? all(rowSelector, root) : []
    if (root?.matches(rowSelector)) candidates.push(root)
    if (root && !candidates.length) {
      for (const colon of all('span,a', root).filter(el => /^(?:.{1,32})?[:：]$/.test(clean(el.textContent)))) {
        for (let row = colon.parentElement, depth = 0; row && row !== root && depth < 3; row = row.parentElement, depth++) {
          if (parseRow(row)) { candidates.push(row); break }
        }
      }
    }
    const comments = [], visited = new Set()
    currentRows = []
    for (const row of candidates) {
      // Do not count a wrapper and its nested message twice.
      if (candidates.some(other => other !== row && row.contains(other) && parseRow(other))) continue
      const comment = parseRow(row)
      if (!comment) continue
      currentRows.push({ row, comment })
      const fingerprint = `${comment.id || ''}|${comment.user}|${comment.text}`
      if (visited.has(fingerprint)) continue
      visited.add(fingerprint); comments.push(comment)
      remember(row, comment)
    }
    for (const el of all('[data-live-assistant-input]')) if (el !== input) el.removeAttribute('data-live-assistant-input')
    if (input) input.setAttribute('data-live-assistant-input', 'true')
    let send = null
    if (input) {
      for (let parent = input.parentElement, depth = 0; parent && parent !== document.body && depth < 4; parent = parent.parentElement, depth++) {
        // Keep the disabled button marked too: React enables it asynchronously
        // after an edit, and Enter in the rich editor only inserts a newline.
        send = all('button,[role="button"],[data-e2e*="send"],[class*="webcast-chatroom___send-btn"]', parent).find(el => visible(el) && (el.matches('[class*="webcast-chatroom___send-btn"]') || /^(?:发送|发言|发送评论|发送弹幕)$/.test(clean(el.innerText || el.getAttribute('aria-label') || el.getAttribute('title')))))
        if (send) break
      }
    }
    for (const el of all('[data-live-assistant-send]')) if (el !== send) el.removeAttribute('data-live-assistant-send')
    if (send) send.setAttribute('data-live-assistant-send', 'true')
    const ended = all('div,p,span,h1,h2').some(el => visible(el) && !root?.contains(el) && /^(?:直播已结束|直播已关闭|主播暂未开播|主播已下播|直播尚未开始)[。！!\s]*$/.test(clean(el.innerText || el.textContent)))
    const away = all('div,p,span').some(el => visible(el) && !root?.contains(el) && /^主播离开一会[，,\s]*请耐心等待[。！!\s]*$/.test(clean(el.innerText || el.textContent)))
    const verification = all('[id*="captcha"],[class*="captcha"],iframe[src*="captcha"]').some(visible)
    const displaced = all('div,p,span').some(el => visible(el) && /^(?:账号已在其他地方进入直播间|已退出直播间[，,\s]*无法评论)[。！!\s]*$/.test(clean(el.innerText || el.textContent)))
    const loginDialog = all('[role="dialog"],[class*="login-panel"],[class*="login-dialog"]').find(el => visible(el) && /登录|扫码/.test(el.innerText))
    const loginInput = input && /登录后|登录即可|请先登录/.test([input.getAttribute('placeholder'), input.getAttribute('data-placeholder'), input.parentElement?.innerText].join(' '))
    // textContent includes hidden login placeholders inside visible wrappers.
    // Only rendered text is evidence that this page actually needs a login.
    const loginComposer = !input && all('div,p,span').some(el => visible(el) && /^(?:需先登录[，,\s]*才能开始聊天|登录后即可参与互动)$/.test(clean(el.innerText)))
    const inputReady = !!input && !input.disabled && !input.readOnly && input.getAttribute('aria-disabled') !== 'true' && !loginInput
    let status = root ? 'ready' : 'waiting', message = root ? `${away ? '抖音提示主播暂时离开。' : ''}已自动定位评论区，当前读取到 ${comments.length} 条评论。${comments.length ? '' : '等待观众发言。'}` : '直播页面已打开，正在自动等待评论区加载。可点击“打开外部直播窗口”查看页面状态。'
    if (displaced) { status = 'session_conflict'; message = '抖音提示同一账号在其他直播标签看播，当前页面已退出，无法读取评论。点击“连接直播间”恢复；请保留一个直播标签。' }
    else if (ended) { status = 'ended'; message = '直播已结束或尚未开播，请检查房间链接。' }
    else if (verification) { status = 'verification'; message = '直播页面需要验证，请在外部直播窗口手动完成。' }
    else if (loginDialog || loginInput || loginComposer) { status = 'login_required'; message = '请点击登录当前直播页，在官方网页完成登录后会自动检测评论区。' }
    const account = selfAccount()
    const sendReady = !!send && !send.hasAttribute('disabled') && send.getAttribute('aria-disabled') !== 'true' && !send.matches('.disable,.disabled,[data-disabled="true"]') && getComputedStyle(send).pointerEvents !== 'none'
    current = { chat_found: !!root && !displaced, input_found: inputReady && !displaced, send_found: sendReady && !displaced, send_present: !!send && !displaced, comments: displaced ? [] : comments.slice(-200), status, message, account }
  }
  const observer = new MutationObserver(mutations => {
    dirty = true
    // Preserve short-lived/virtualized rows that disappear before the next poll.
    for (const mutation of mutations) {
      if (!activeRoot?.contains(mutation.target)) continue
      for (const node of mutation.addedNodes) {
        if (!(node instanceof HTMLElement)) continue
        const rows = node.matches(rowSelector) ? [node] : all(rowSelector, node)
        for (const row of rows) { const comment = parseRow(row); if (comment) remember(row, comment) }
      }
    }
  })
  const begin = () => { observer.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'disabled', 'readonly', 'contenteditable', 'aria-disabled', 'placeholder', 'data-placeholder'] }); scan() }
  if (document.documentElement) begin(); else document.addEventListener('DOMContentLoaded', begin, { once: true })
  const timer = setInterval(() => { if (dirty) scan() }, 200)
  addEventListener('pagehide', () => { clearInterval(timer); observer.disconnect() }, { once: true })
  window.__liveAssistantRoom = {
    version: readerVersion,
    dispose() { clearInterval(timer); observer.disconnect() },
    snapshot(cursor = null, expectedGeneration = null) {
      if (dirty) scan()
      return { ...current, reply_target: replyTarget(), generation, sequence, events: cursor === null ? [] : history.filter(entry => entry.sequence > (expectedGeneration && expectedGeneration !== generation ? 0 : cursor)), overflow: cursor !== null && history.length && cursor < history[0].sequence - 1 }
    },
    markReplyComment(comment) {
      scan()
      for (const el of all('[data-live-assistant-reply-row]')) el.removeAttribute('data-live-assistant-reply-row')
      for (const el of all('[data-live-assistant-reply-hit]')) el.removeAttribute('data-live-assistant-reply-hit')
      const matches = currentRows.filter(item => visible(item.row) && (!comment.id || item.comment.id === comment.id) && clean(item.comment.user) === clean(comment.user) && clean(item.comment.text) === clean(comment.text))
      if (matches.length !== 1) return false
      matches[0].row.setAttribute('data-live-assistant-reply-row', 'true')
      const hit = matches[0].row.querySelector(contentSelector) || matches[0].row
      hit.setAttribute('data-live-assistant-reply-hit', 'true')
      return true
    },
    markReplyAction(menu = false) {
      for (const el of all('[data-live-assistant-reply-action]')) el.removeAttribute('data-live-assistant-reply-action')
      const scope = menu ? document : document.querySelector('[data-live-assistant-reply-row="true"]')
      const isReply = el => /^(?:回复|回复评论|回复\s*TA|回复\s*他|回复\s*她)$/i.test(clean(el.textContent))
      const actions = scope ? all('button,a,span,div,[role="menuitem"],[role="button"]', scope).filter(el => visible(el) && !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true' && isReply(el) && !all('button,a,span,div,[role="menuitem"],[role="button"]', el).some(child => visible(child) && isReply(child))) : []
      if (actions.length !== 1) return false
      actions[0].setAttribute('data-live-assistant-reply-action', 'true')
      return true
    },
  }
}
