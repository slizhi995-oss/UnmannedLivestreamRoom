import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright'
import { dataDir } from './storage.js'
import { liveRoomUrl, ownNames, normalize, textMatches } from './core.js'
import { wait, DraftNotVerified } from './windows.js'
import { installRoomReader } from './room-reader.js'
import { desktopRoomUrl, isSharePage, resolveSharedRoom } from './room-links.js'

const roomKey = value => {
  try { const url = new URL(value); const id = /^\/(?:follow\/live\/|live\/)?(\d+)\/?$/.exec(url.pathname)?.[1]; return id ? `room:${id}` : url.origin + url.pathname } catch { return '' }
}
async function abortable(operation, signal, cancel = () => {}) {
  signal?.throwIfAborted()
  if (!signal) return operation
  let onAbort
  const stopped = new Promise((resolve, reject) => { onAbort = () => { Promise.resolve(cancel()).catch(() => {}); reject(signal.reason) }; signal.addEventListener('abort', onAbort, { once: true }) })
  try { return await Promise.race([operation, stopped]) } finally { signal.removeEventListener('abort', onAbort) }
}

export class RoomBrowser extends EventEmitter {
  constructor({ contextFactory, allowedUrl = value => { try { liveRoomUrl(value); return true } catch { return false } } } = {}) {
    super(); this.contextFactory = contextFactory; this.allowedUrl = allowedUrl
    this.info = { connected: false, status: 'disconnected', message: '粘贴房间链接后点击“连接直播间”，系统自动读取评论。', chat_found: false, input_found: false, send_found: false, url: '', comments: [] }
    this.readGeneration = null; this.readSequence = null
    this.account = { logged_in: false, nickname: '', user_id: '', platform_id: '', avatar_url: '', message: '请先登录抖音。' }
    this.observedAccounts = new WeakMap()
  }
  state() { return structuredClone({ ...this.info, account: this.account }) }
  update(patch) {
    const next = { ...this.info, ...patch }
    if (JSON.stringify(next) !== JSON.stringify(this.info)) { this.info = next; this.emit('state', this.state()) }
    return this.state()
  }
  async createContext() {
    if (this.contextFactory) return this.contextFactory()
    const directory = join(dataDir(), 'room-browser-profile'); await mkdir(directory, { recursive: true })
    // The external window and the embedded preview must expose the same page.
    // bringToFront() cannot show a browser launched in headless mode.
    // 部署可选：LIVE_BROWSER_PROXY（如 socks5://127.0.0.1:1080 或 http://host:port）
    // 让抖音浏览器走指定出口，规避机房 IP 的登录风控。未设置时保持直连。
    const proxyServer = String(process.env.LIVE_BROWSER_PROXY || '').trim()
    // 反自动化检测：抖音风控会读取 navigator.webdriver / --enable-automation 标记，
    // 命中后校验页仍渲染但事件被冻结（表现为"所有按钮都点不动"）。
    const options = {
      headless: false, viewport: { width: 1280, height: 800 }, locale: 'zh-CN', timeout: 20000,
      args: ['--mute-audio', '--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check'],
      ignoreDefaultArgs: ['--enable-automation'],
      ...(proxyServer ? { proxy: { server: proxyServer } } : {}),
    }
    for (const channel of ['msedge', 'chrome', undefined]) {
      try { return await chromium.launchPersistentContext(directory, { ...options, ...(channel ? { channel } : {}) }) }
      catch (error) {
        if (!/not found|doesn't exist|executable|distribution/i.test(error.message)) throw new Error('无法启动内置直播浏览器，可能已有旧实例占用抖音会话。请退出旧直播助理后重试。')
      }
    }
    throw new Error('未找到可用浏览器，请安装 Edge / Chrome，或运行 npx playwright install chromium。')
  }
  acceptAccount(account) {
    if (!account?.nickname || !account?.user_id) return
    const previous = this.account
    const nextUserId = String(account.user_id)
    const sameUser = previous.logged_in && previous.user_id === nextUserId
    this.account = {
      logged_in: true,
      nickname: String(account.nickname),
      user_id: nextUserId,
      platform_id: String(account.platform_id || (sameUser ? previous.platform_id : '') || ''),
      avatar_url: String(account.avatar_url || (sameUser ? previous.avatar_url : '') || ''),
      message: '已登录抖音，房间连接与发言使用此账号。',
    }
    if (previous.logged_in && previous.user_id !== this.account.user_id) this.emit('account-changed')
    if (JSON.stringify(previous) !== JSON.stringify(this.account)) this.emit('state', this.state())
  }
  acceptPageSnapshot(page, snapshot) {
    const fingerprint = JSON.stringify(snapshot?.account || null)
    if (this.observedAccounts.get(page) === fingerprint) return
    this.observedAccounts.set(page, fingerprint)
    if (snapshot?.account) this.acceptAccount(snapshot.account)
    else if (page === this.accountPage && snapshot?.status === 'login_required' && this.account.logged_in) {
      this.account = { logged_in: false, nickname: '', user_id: '', platform_id: '', avatar_url: '', message: '抖音登录已失效，请在抖音窗口重新登录。' }
      this.emit('account-changed'); this.emit('state', this.state())
    }
  }
  async observeAccount(response) {
    try {
      const url = new URL(response.url())
      if (!['www.douyin.com', 'douyin.com', 'live.douyin.com'].includes(url.hostname) || !/\/user\/profile\/self\/?$/.test(url.pathname)) return
      // Observe the website's own authenticated self-profile response; never copy
      // browser cookies or call undocumented signed APIs on the user's behalf.
      const data = await response.json(), user = data.user
      if (data.status_code === 0 && user?.nickname && (user.sec_uid || user.uid)) this.acceptAccount({ nickname: user.nickname, user_id: user.sec_uid || user.uid, platform_id: user.unique_id || user.short_id, avatar_url: user.avatar_thumb?.url_list?.[0] || user.avatar_medium?.url_list?.[0] || '' })
    } catch {}
  }
  async ensureContext(signal) {
    if (this.context) return
    const context = await this.createContext()
    if (signal?.aborted) { await context.close(); signal.throwIfAborted() }
    this.context = context
    context.on('response', response => { this.observeAccount(response) })
    context.on('close', () => {
      clearInterval(this.pollTimer); this.context = null; this.page = null; this.accountPage = null
      this.account = { logged_in: false, nickname: '', user_id: '', platform_id: '', avatar_url: '', message: '抖音浏览器会话已关闭，请重新登录或连接。' }
      this.update({ connected: false, status: 'disconnected', chat_found: false, input_found: false, comments: [], message: '抖音浏览器会话已关闭，点击连接可重新打开。' })
    })
    await context.addInitScript(() => {
      try {
        Object.defineProperty(navigator, 'webdriver', { get: () => false })
        if (!navigator.languages || !navigator.languages.length) Object.defineProperty(navigator, 'languages', { get: () => ['zh-CN', 'zh'] })
        if (!navigator.plugins || navigator.plugins.length === 0) Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] })
        if (!window.chrome) window.chrome = { runtime: {} }
      } catch {}
    })
    await context.addInitScript(installRoomReader)
  }
  startPolling() {
    clearInterval(this.pollTimer)
    this.pollTimer = setInterval(() => {
      if (!this.polling) {
        this.polling = true
        const task = (async () => {
          if (this.accountPage && !this.accountPage.isClosed()) await this.inspectAccount()
          if (this.page && !this.page.isClosed()) await this.inspect()
        })()
        task.catch(error => this.update({ connected: false, status: 'error', chat_found: false, input_found: false, send_found: false, comments: [], message: error.message })).finally(() => { this.polling = false })
      }
    }, 1000)
    this.pollTimer.unref?.()
  }
  async login(signal) {
    await this.ensureContext(signal)
    // Once a room is open, sign in on that exact page, even if its login
    // prompt has not yet been detected. Do not create another live session.
    const liveLogin = this.page && !this.page.isClosed() && desktopRoomUrl(this.page.url())
    const page = liveLogin ? this.page : this.accountPage && !this.accountPage.isClosed() ? this.accountPage : await this.context.newPage()
    if (!liveLogin) {
      this.accountPage = page
      await abortable(page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }), signal, () => page.close())
    }
    await page.bringToFront()
    if (!this.account.logged_in || liveLogin) this.account.message = '请在外部抖音窗口点击登录，完成扫码或手机号登录后，回到控制台点击“检测账号”。'
    await this.inspectAccount(signal); this.startPolling(); this.emit('state', this.state())
    return this.state()
  }
  async inspectAccount(signal) {
    signal?.throwIfAborted()
    const pages = [this.accountPage, this.page].filter(page => page && !page.isClosed())
    if (!pages.length) throw new Error('请先点击“登录抖音”打开外部登录窗口。')
    for (const page of pages) {
      if (!this.contextFactory && !['www.douyin.com', 'douyin.com', 'live.douyin.com'].includes(new URL(page.url()).hostname)) continue
      const snapshot = await abortable(page.evaluate(() => window.__liveAssistantRoom?.snapshot() || null), signal)
      this.acceptPageSnapshot(page, snapshot)
    }
    if (this.page && !this.page.isClosed()) await this.inspect(signal)
    return this.state()
  }
  async connect(value, signal) {
    signal?.throwIfAborted()
    if (!String(value || '').trim()) throw new Error('请先粘贴直播间链接或房间号。')
    const url = this.contextFactory ? String(value) : liveRoomUrl(value)
    if (!this.allowedUrl(url)) throw new Error('不支持的直播间链接。')
    if (this.connecting) throw new Error('直播间正在连接，请稍候。')
    if (this.page && !this.page.isClosed() && this.info.connected && this.requestedUrl === url && this.boundKey === roomKey(this.page.url()) && this.allowedUrl(this.page.url())) {
      await this.closeOtherLivePages(this.page, signal)
      const state = await this.inspect(signal)
      if (state.status !== 'session_conflict') return state
    }
    this.connecting = true; this.requestedUrl = url; this.boundKey = ''
    clearInterval(this.pollTimer)
    this.update({ connected: false, status: 'connecting', message: '正在打开直播间并自动查找评论区…', url, chat_found: false, input_found: false, send_found: false, comments: [] })
    try {
      await this.ensureContext(signal)
      if (!this.page || this.page.isClosed()) this.page = this.context.pages().find(page => page !== this.accountPage && !page.isClosed()) || await this.context.newPage()
      const page = this.page
      await this.closeOtherLivePages(page, signal)
      page.setDefaultTimeout(5000)
      this.readGeneration = null; this.readSequence = null
      const navigate = target => abortable(page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 }), signal, () => page.close())
      await navigate(url)
      signal?.throwIfAborted()
      if (isSharePage(url) || isSharePage(page.url())) {
        this.update({ message: '正在解析抖音分享链接，查找电脑端直播入口…' })
        await resolveSharedRoom(page, { signal, navigate })
      }
      signal?.throwIfAborted()
      if (!this.allowedUrl(page.url()) || !desktopRoomUrl(page.url())) throw new Error('当前页面没有进入目标直播间，请使用电脑端完整直播间地址；抖音首页和主播主页不能读取直播评论。')
      this.boundKey = roomKey(page.url())
      const deadline = Date.now() + 12000
      let state = await this.inspect(signal)
      while (state.status === 'waiting' && Date.now() < deadline) {
        await wait(200, signal)
        state = await this.inspect(signal)
      }
      this.startPolling()
      return this.state()
    } catch (error) { this.update({ connected: false, status: 'error', message: signal?.aborted ? '连接已取消。' : error.message }); throw error }
    finally { this.connecting = false }
  }
  async closeOtherLivePages(activePage, signal) {
    for (const page of this.context.pages()) {
      signal?.throwIfAborted()
      // This dedicated session owns one live room. Multiple live tabs using
      // the same account cause Douyin to evict the previous player/chat.
      if (page !== activePage && !page.isClosed() && desktopRoomUrl(page.url())) await page.close()
    }
  }
  validatePage() {
    if (!this.page || this.page.isClosed()) throw new Error('抖音浏览器会话已关闭，请重新连接直播间。')
    if (!this.allowedUrl(this.page.url()) || !desktopRoomUrl(this.page.url()) || (this.boundKey && roomKey(this.page.url()) !== this.boundKey)) throw new Error('外部直播窗口已切换到其他页面，请重新连接目标房间。')
  }
  async show(signal) {
    signal?.throwIfAborted()
    if (!this.page || this.page.isClosed()) throw new Error('尚未打开直播间，请先粘贴链接并点击“连接直播间”。')
    await this.page.bringToFront()
    return this.state()
  }
  viewPage(target = 'room') {
    if (!['room', 'login'].includes(target)) throw new Error('无效的页面类型。')
    const page = target === 'login'
      ? (this.page && !this.page.isClosed() && desktopRoomUrl(this.page.url()) ? this.page : this.accountPage)
      : this.page
    if (!page || page.isClosed()) throw new Error(target === 'login' ? '请先点击登录抖音。' : '请先连接直播间。')
    const url = new URL(page.url())
    if (!['www.douyin.com', 'douyin.com', 'live.douyin.com'].includes(url.hostname)) throw new Error('当前页面不支持内置查看，请重新连接。')
    return page
  }
  async viewFrame(target) {
    const page = this.viewPage(target)
    // One capture per page, shared by concurrent viewers. Never cache after close.
    this.frames ||= new WeakMap()
    const cached = this.frames.get(page)
    if (cached && Date.now() - cached.at < 400) return cached.frame
    const frame = page.screenshot({ type: 'jpeg', quality: 75, timeout: 5000, animations: 'disabled' })
    this.frames.set(page, { at: Date.now(), frame })
    try { return await frame } catch (error) { this.frames.delete(page); throw error }
  }
  // 坐标点击兜底：抖音登录/风控弹窗可能渲染在跨域 iframe 或带透明遮罩的容器里，
  // 仅靠 page.mouse 有时进不去。这里按 frame 偏移换算坐标，直接在命中的元素上
  // 派发 mousedown/mouseup/click，确保"点画面"能落到真实控件上。
  async domClickAt(x, y) {
    const pages = [...new Set([this.page, this.accountPage, ...(this.context?.pages() || [])])].filter(p => p && !p.isClosed())
    for (const target of pages) {
      for (const frame of target.frames()) {
        try {
          let originX = 0, originY = 0
          if (frame !== target.mainFrame()) {
            const handle = await frame.frameElement()
            const box = handle && await handle.boundingBox()
            if (!box) continue
            originX = box.x; originY = box.y
          }
          const lx = Math.round(x - originX), ly = Math.round(y - originY)
          if (lx < 0 || ly < 0) continue
          const hit = await frame.evaluate(([px, py]) => {
            const el = document.elementFromPoint(px, py)
            if (!el) return false
            const opts = { bubbles: true, cancelable: true, clientX: px, clientY: py, button: 0, buttons: 1, pointerType: 'mouse' }
            try { el.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1 })) } catch {}
            el.dispatchEvent(new MouseEvent('mousedown', opts))
            try { el.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0, pointerId: 1 })) } catch {}
            el.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 }))
            el.dispatchEvent(new MouseEvent('click', { ...opts, buttons: 0 }))
            if (typeof el.focus === 'function') el.focus()
            return true
          }, [lx, ly])
          if (hit) return true
        } catch {}
      }
    }
    return false
  }
  async viewInput(body, signal) {
    signal?.throwIfAborted()
    const page = this.viewPage(body.target), size = page.viewportSize() || { width: 1280, height: 800 }
    const coordinate = (value, max) => {
      if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('无效的页面坐标。')
      return Math.min(max - 1, Math.round(value * max))
    }
    if (['click', 'down', 'move', 'up', 'wheel'].includes(body.type)) {
      const x = coordinate(body.x, size.width), y = coordinate(body.y, size.height)
      if (body.type === 'click') {
        await page.bringToFront().catch(() => {})
        await page.mouse.move(x, y, { steps: 3 })
        await page.mouse.down(); await page.waitForTimeout(50); await page.mouse.up()
        await this.domClickAt(x, y)
      }
      else if (body.type === 'wheel') {
        if (!Number.isFinite(body.deltaY) || Math.abs(body.deltaY) > 2000) throw new Error('无效的滚动距离。')
        await page.mouse.move(x, y); await page.mouse.wheel(0, body.deltaY)
      } else {
        await page.mouse.move(x, y)
        if (body.type === 'down') await page.mouse.down()
        if (body.type === 'up') await page.mouse.up()
      }
    } else if (body.type === 'text') {
      if (typeof body.text !== 'string' || body.text.length > 2000) throw new Error('输入文字过长。')
      await page.keyboard.insertText(body.text)
    } else if (body.type === 'key') {
      if (!['Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'ControlOrMeta+A'].includes(body.key)) throw new Error('不支持的按键。')
      await page.keyboard.press(body.key)
    } else if (body.type === 'click-text') {
      // 跨 frame 按可见文字点击：抖音登录/风控弹窗常渲染在跨域 iframe 中，
      // 坐标鼠标事件可能落不进去，这里用各 frame 的 locator 直接命中元素。
      const text = String(body.text || '').trim()
      if (!text || text.length > 100) throw new Error('请输入要点击的文字（100 字以内）。')
      let clicked = false
      const pages = [...new Set([page, ...(this.context?.pages() || [])])].filter(p => p && !p.isClosed())
      const safe = text.replace(/["'\\]/g, '')
      for (const target of pages) {
        for (const frame of target.frames()) {
          if (clicked) break
          const candidates = [
            () => frame.getByText(text, { exact: false }).first(),
            () => frame.locator(`[placeholder*="${safe}"]`).first(),
            () => frame.locator(`[aria-label*="${safe}"]`).first(),
          ]
          for (const candidate of candidates) {
            if (clicked) break
            try {
              const locator = candidate()
              if (!(await locator.count())) continue
              await locator.click({ timeout: 5000 })
              clicked = true
            } catch {}
          }
        }
      }
      if (!clicked) throw new Error(`页面中没有找到可点击的文字：「${text}」`)
    } else throw new Error('不支持的页面操作。')
    this.frames?.delete(page)
  }
  async snapshot(signal, cursor = null) {
    signal?.throwIfAborted(); this.validatePage()
    const page = this.page
    const snapshot = await abortable(page.evaluate(cursor => window.__liveAssistantRoom?.snapshot(cursor) || null, cursor), signal)
    signal?.throwIfAborted()
    if (!snapshot) throw new Error('直播页面仍在加载，请稍后重新检测。')
    this.acceptPageSnapshot(page, snapshot)
    return snapshot
  }
  async inspect(signal) {
    const snapshot = await this.snapshot(signal)
    return this.update({ connected: snapshot.status === 'ready' && snapshot.chat_found, status: snapshot.status, message: snapshot.message, chat_found: snapshot.chat_found, input_found: snapshot.input_found, send_found: snapshot.send_found, comments: snapshot.comments, url: this.page.url() })
  }
  resetReading() { this.readGeneration = null; this.readSequence = null }
  async read(signal) {
    const snapshot = await this.snapshot(signal, this.readSequence)
    this.update({ connected: snapshot.status === 'ready' && snapshot.chat_found, status: snapshot.status, message: snapshot.message, chat_found: snapshot.chat_found, input_found: snapshot.input_found, send_found: snapshot.send_found, comments: snapshot.comments })
    if (snapshot.status !== 'ready') return { ready: false, comments: [], message: snapshot.message }
    const first = this.readGeneration !== snapshot.generation || this.readSequence === null
    const comments = first ? snapshot.comments : snapshot.events
    this.readGeneration = snapshot.generation; this.readSequence = snapshot.sequence
    return { ready: true, comments, message: snapshot.message, overflow: !!snapshot.overflow }
  }
  async selectReplyTarget(comment, signal) {
    const page = this.page
    const found = await abortable(page.evaluate(comment => window.__liveAssistantRoom?.markReplyComment(comment), comment), signal)
    if (!found) throw new DraftNotVerified('原评论已移出列表或无法唯一定位，本条不发送')
    const row = page.locator('[data-live-assistant-reply-row="true"]')
    const hit = page.locator('[data-live-assistant-reply-hit="true"]')
    const action = async menu => {
      signal?.throwIfAborted(); this.validatePage()
      if (!await page.evaluate(menu => window.__liveAssistantRoom?.markReplyAction(menu), menu)) return false
      await page.locator('[data-live-assistant-reply-action="true"]').click()
      return true
    }
    await row.hover()
    let selected = await action(false)
    if (!selected) {
      await hit.click(); await wait(150, signal)
      selected = await action(true)
    }
    if (!selected) {
      await page.keyboard.press('Escape')
      await hit.click({ button: 'right' }); await wait(150, signal)
      selected = await action(true)
    }
    if (!selected) {
      await page.keyboard.press('Escape')
      await hit.click({ delay: 700 }); await wait(150, signal)
      selected = await action(true)
    }
    if (!selected) throw new DraftNotVerified('当前网页未提供可识别的原生“回复”入口，未发送普通评论')
    for (let attempt = 0; attempt < 5; attempt++) {
      const snapshot = await this.snapshot(signal)
      if (snapshot.reply_target && normalize(snapshot.reply_target.user) === normalize(comment.user)) return snapshot.reply_target
      await wait(100, signal)
    }
    throw new DraftNotVerified('无法确认原生回复对象，未发送普通评论')
  }
  async sendText(message, names, signal, comment = null) {
    signal?.throwIfAborted()
    if (!this.account.logged_in || !this.account.nickname) throw new Error('请先在抖音窗口登录抖音并检测账号。')
    const sendingAccount = this.account.user_id
    const before = await this.snapshot(signal, 0)
    if (before.status !== 'ready' || !before.input_found) throw new DraftNotVerified('评论输入框尚不可用，等待外部直播窗口登录或发言权限恢复')
    const input = this.page.locator('[data-live-assistant-input="true"]')
    let submitted = false, ownedDraft = ''
    const draftText = value => normalize(value).replace(/[\u200b-\u200d\ufeff]/g, '').trim()
    try {
      if (comment) {
        const existing = await input.evaluate(el => el.value ?? el.innerText ?? el.textContent)
        if (draftText(existing)) throw new DraftNotVerified('评论框已有未发送内容，请先清理草稿，本条未发送')
      }
      const target = comment ? await this.selectReplyTarget(comment, signal) : null
      ownedDraft = target?.mention ? `@${comment.user}` : ''
      if (target?.mention) {
        // Keep the native mention entity and its user ID intact.
        const draft = await input.evaluate(el => el.innerText || el.textContent)
        if (draftText(draft) !== draftText(`@${comment.user}`)) throw new DraftNotVerified('回复框已有其他草稿，本条未发送')
        await input.focus(); await this.page.keyboard.press('ControlOrMeta+End')
        ownedDraft = `@${comment.user} ${message}`
        await this.page.keyboard.insertText(' ' + message)
      } else { ownedDraft = message; await input.fill(message) }
      signal?.throwIfAborted(); this.validatePage()
      const draft = await input.evaluate(el => el.value ?? el.innerText ?? el.textContent)
      const expected = target?.mention ? `@${comment.user} ${message}` : message
      if (draftText(draft) !== draftText(expected)) throw new DraftNotVerified('网页评论草稿校验失败，未按发送，请检查输入框是否可用。')
      // Wait for the site's input handler to enable or rebuild its send button.
      // Never fall back to Enter merely because a rich-editor button is disabled.
      const send = this.page.locator('[data-live-assistant-send="true"]')
      const deadline = Date.now() + 3000
      let useButton = false
      for (;;) {
        const current = await this.snapshot(signal)
        if (current.status !== 'ready' || !current.input_found) throw new DraftNotVerified('直播页面状态已变化，本条未发送，等待评论框恢复')
        if (comment && (!current.reply_target || normalize(current.reply_target.user) !== normalize(comment.user))) throw new DraftNotVerified('回复对象已改变，本条未发送')
        if (draftText(await input.evaluate(el => el.value ?? el.innerText ?? el.textContent)) !== draftText(expected)) throw new DraftNotVerified('等待发送期间草稿发生变化，本条未发送')
        if (current.send_found && await send.count()) { useButton = true; break }
        if (!current.send_present && await input.evaluate(el => el.tagName === 'TEXTAREA' || el.tagName === 'INPUT')) break
        if (Date.now() >= deadline) throw new DraftNotVerified('发送按钮未就绪，本条未发送，请检查登录状态或发言权限')
        await wait(100, signal)
      }
      if (this.account.user_id !== sendingAccount) throw new Error('抖音账号已切换，请停止后重新开始。')
      signal?.throwIfAborted(); this.validatePage()
      // Once submission starts, never automatically retry an ambiguous result.
      submitted = true
      if (useButton) await send.click(); else await input.press('Enter')
      const own = new Set(ownNames(this.account.nickname))
      for (let attempt = 0; attempt < 10; attempt++) {
        await wait(500, signal)
        const after = await this.snapshot(signal, before.sequence)
        if (after.generation !== before.generation) throw new Error('发送期间直播页面重新加载，无法确认发布结果。')
        const numbers = value => JSON.stringify(value.match(/\d+(?:\.\d+)?/g) || [])
        if (after.events.some(sent => sent.sequence > before.sequence && own.has(normalize(sent.user).replaceAll('_', '')) && textMatches(message, sent.text) && numbers(message) === numbers(sent.text.replace(/^@\S+\s+/, '')))) return true
      }
      return false
    } catch (error) {
      if (signal?.aborted) throw error
      if (submitted) return false
      if (error.name === 'TimeoutError') throw new DraftNotVerified('评论输入框或回复菜单已重建，本条未发送，继续监测新评论')
      throw error
    } finally {
      // Remove only our own unsent draft, so one failed attempt cannot block
      // every later question. A human's different draft is always preserved.
      if (!submitted && ownedDraft && !signal?.aborted) {
        try {
          await this.snapshot(signal)
          if (draftText(await input.evaluate(el => el.value ?? el.innerText ?? el.textContent)) === draftText(ownedDraft)) await input.fill('')
        } catch {}
      }
    }
  }
  async close() {
    clearInterval(this.pollTimer)
    const context = this.context; this.context = null; this.page = null; this.requestedUrl = null
    if (context) await context.close()
    this.update({ connected: false, status: 'disconnected', chat_found: false, input_found: false, comments: [], message: '直播连接已断开。' })
  }
}
