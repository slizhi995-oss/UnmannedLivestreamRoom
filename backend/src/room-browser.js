import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { chromium } from 'playwright'
import { dataDir } from './storage.js'
import { liveRoomUrl, ownNames, normalize, textMatches } from './core.js'
import { wait, DraftNotVerified } from './windows.js'
import { installRoomReader } from './room-reader.js'
import { desktopRoomUrl, isSharePage, resolveSharedRoom } from './room-links.js'

const roomKey = value => {
  try { const url = new URL(value); const id = /^\/(?:follow\/live\/|live\/)?(\d+)\/?$/.exec(url.pathname)?.[1]; return id ? `room:${id}` : url.origin + url.pathname } catch { return '' }
}
async function markProfileClosed(directory) {
  const path = join(directory, 'Default', 'Preferences')
  let preferences
  try { preferences = JSON.parse(await readFile(path, 'utf8')) }
  catch (error) { if (error.code === 'ENOENT') return; throw error }
  // Playwright can leave Chrome's exit marker as Crashed after closing its
  // persistent browser. Only update our own profile after context.close().
  preferences.profile ||= {}
  preferences.profile.exit_type = 'Normal'
  preferences.profile.exited_cleanly = true
  const temporary = `${path}.assistant-${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify(preferences), { mode: 0o600, flag: 'wx' })
    await rename(temporary, path)
  } finally { await rm(temporary, { force: true }) }
}
async function abortable(operation, signal, cancel = () => {}) {
  signal?.throwIfAborted()
  if (!signal) return operation
  let onAbort
  const stopped = new Promise((resolve, reject) => { onAbort = () => { Promise.resolve(cancel()).catch(() => {}); reject(signal.reason) }; signal.addEventListener('abort', onAbort, { once: true }) })
  try { return await Promise.race([operation, stopped]) } finally { signal.removeEventListener('abort', onAbort) }
}

export class RoomBrowser extends EventEmitter {
  constructor({ contextFactory, headless = process.env.LIVE_ASSISTANT_BROWSER_HEADLESS === '1' || (process.env.LIVE_ASSISTANT_BROWSER_HEADLESS !== '0' && process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY), embeddedLogin = process.env.LIVE_ASSISTANT_EMBEDDED_LOGIN === '1' || headless, allowedUrl = value => { try { liveRoomUrl(value); return true } catch { return false } } } = {}) {
    super(); this.contextFactory = contextFactory; this.allowedUrl = allowedUrl
    this.headless = headless
    this.embeddedLogin = embeddedLogin
    this.info = { connected: false, status: 'disconnected', message: '粘贴房间链接后点击“连接直播间”，系统自动读取评论。', chat_found: false, input_found: false, send_found: false, url: '', comments: [], login_pending: false, login_error: '' }
    this.readGeneration = null; this.readSequence = null
    this.analysisGeneration = null; this.analysisSequence = null
    this.account = { logged_in: false, nickname: '', user_id: '', platform_id: '', avatar_url: '', message: '请先登录抖音。' }
    this.observedAccounts = new WeakMap()
  }
  state() { return structuredClone({ ...this.info, account: this.account, login_available: !!(this.accountPage && !this.accountPage.isClosed() || this.page && !this.page.isClosed()), login_mode: this.embeddedLogin ? 'embedded' : 'browser' }) }
  update(patch) {
    const next = { ...this.info, ...patch }
    if (JSON.stringify(next) !== JSON.stringify(this.info)) { this.info = next; this.emit('state', this.state()) }
    return this.state()
  }
  async createContext() {
    if (this.contextFactory) return this.contextFactory()
    const directory = join(dataDir(), 'room-browser-profile'); await mkdir(directory, { recursive: true })
    // Desktop users sign in directly in this persistent browser window. A server
    // without a display can use the embedded fallback with the same session.
    const options = {
      headless: this.headless, chromiumSandbox: true,
      // Visible windows follow their real size; a fixed emulated viewport
      // leaves a blank strip after maximizing and misrepresents click positions.
      viewport: this.embeddedLogin ? { width: 1280, height: 800 } : null,
      locale: 'zh-CN', args: ['--mute-audio', ...(this.embeddedLogin && !this.headless ? ['--window-size=1280,800'] : [])],
      // Keep Chrome's normal popup protection in this user-operated browser.
      ignoreDefaultArgs: ['--disable-popup-blocking'], timeout: 20000,
    }
    for (const channel of ['msedge', 'chrome', undefined]) {
      try { return await chromium.launchPersistentContext(directory, { ...options, ...(channel ? { channel } : {}) }) }
      catch (error) {
        if (/No usable sandbox|SUID sandbox|sandbox.*(?:failed|error)|Running as root without|Failed to move to new namespace|Failed to unshare/i.test(error.message)) throw new Error('浏览器沙箱启动失败。请使用普通系统用户运行服务，并检查 Chrome 沙箱及系统命名空间支持。')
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
    if (page.isClosed() || page !== this.page && page !== this.accountPage) return
    // An explicit prompt on the active live page overrides an old homepage
    // identity, even when the page still renders the previous avatar.
    if (page === this.accountPage && this.page && !this.page.isClosed() && this.page !== page && (this.info.status === 'login_required' || snapshot?.status === 'login_required')) return
    const fingerprint = JSON.stringify([snapshot?.status, snapshot?.account || null])
    if (this.observedAccounts.get(page) === fingerprint) return
    this.observedAccounts.set(page, fingerprint)
    if ((page === this.page || page === this.accountPage) && snapshot?.status === 'login_required') {
      if (this.hydrationUntil && Date.now() < this.hydrationUntil) {
        this.observedAccounts.delete(page)
        return
      }
      const wasLoggedIn = this.account.logged_in
      if (this.accountPage && this.accountPage !== page) this.observedAccounts.delete(this.accountPage)
      this.account = { logged_in: false, nickname: '', user_id: '', platform_id: '', avatar_url: '', message: '抖音登录已失效，请重新打开抖音登录。' }
      if (wasLoggedIn) this.emit('account-changed')
      this.emit('state', this.state())
    } else if (snapshot?.account) this.acceptAccount(snapshot.account)
  }
  async observeAccount(response) {
    try {
      const url = new URL(response.url())
      if (!['www.douyin.com', 'douyin.com', 'live.douyin.com'].includes(url.hostname) || !/(?:\/user\/profile\/self|\/webcast\/user\/me)\/?$/.test(url.pathname)) return
      // Observe the website's own authenticated self-profile response; never copy
      // browser cookies or call undocumented signed APIs on the user's behalf.
      const context = this.context
      const source = response.request().frame().page()
      const data = await response.json(), user = data.user || data.data
      if (!context || context !== this.context || source.isClosed()) return
      // The profile response may arrive just after a successful login, while
      // info still describes the old prompt. Read the current document before
      // deciding, and reject late responses from replaced documents/contexts.
      const snapshot = await source.evaluate(() => window.__liveAssistantRoom?.snapshot() || null)
      if (context !== this.context || source.isClosed() || !snapshot || snapshot.status === 'login_required') return
      if (source !== this.page && this.page && !this.page.isClosed() && this.info.status === 'login_required') return
      if (source === this.page) await this.inspect()
      if (context !== this.context || source.isClosed()) return
      const userId = user?.sec_uid || user?.uid || user?.id_str || (user?.id ? String(user.id) : '')
      if (data.status_code === 0 && user?.nickname && userId && String(userId) !== '0') {
        this.acceptAccount({
          nickname: user.nickname,
          user_id: userId,
          platform_id: user.unique_id || user.display_id || user.short_id,
          avatar_url: user.avatar_thumb?.url_list?.[0] || user.avatar_medium?.url_list?.[0] || '',
        })
      }
    } catch {}
  }
  async ensureContext(signal) {
    if (this.context) return
    // Login, connection and shutdown must never launch competing profiles.
    this.contextPromise ||= this.createContext()
    let context
    try { context = await this.contextPromise } finally { this.contextPromise = null }
    if (this.context) return
    if (signal?.aborted) { await context.close(); signal.throwIfAborted() }
    this.context = context
    context.on('response', response => { if (this.context === context) this.observeAccount(response) })
    context.on('close', () => {
      if (this.context !== context) return
      clearInterval(this.pollTimer); this.context = null; this.page = null; this.accountPage = null
      this.account = { logged_in: false, nickname: '', user_id: '', platform_id: '', avatar_url: '', message: '抖音浏览器会话已关闭，请重新登录或连接。' }
      this.update({ connected: false, status: 'disconnected', chat_found: false, input_found: false, comments: [], message: '抖音浏览器会话已关闭，点击连接可重新打开。' })
    })
    await context.addInitScript(installRoomReader)
  }
  startPolling() {
    clearInterval(this.pollTimer)
    this.pollTimer = setInterval(() => {
      if (!this.polling) {
        this.polling = true
        const context = this.context
        const task = (async () => {
          const hasLivePage = this.page && !this.page.isClosed()
          if (this.accountPage && !this.accountPage.isClosed() && (!hasLivePage || this.accountPage !== this.page)) await this.inspectAccount()
          if (hasLivePage) await this.inspect()
        })()
        task.catch(error => {
          if (context !== this.context) return
          // Login/verification redirects replace the document while it is read.
          // The next poll will inspect the new page; this is not a room failure.
          if (/Execution context was destroyed|Cannot find context with specified id|because of a navigation/i.test(error.message)) return
          this.update({ connected: false, status: 'error', chat_found: false, input_found: false, send_found: false, comments: [], message: error.message })
        }).finally(() => { this.polling = false })
      }
    }, 1000)
    this.pollTimer.unref?.()
  }
  async login(signal) {
    this.update({ login_pending: true, login_error: '' })
    try { return await this.openLogin(signal) }
    catch (error) {
      this.update({ login_error: signal?.aborted ? '' : error.message })
      throw error
    } finally { this.update({ login_pending: false }) }
  }
  async openLogin(signal) {
    await this.ensureContext(signal)
    // Sign in directly on live.douyin.com and reuse the same tab for room
    // connection so douyin.com and live.douyin.com never conflict.
    const liveLogin = this.page && !this.page.isClosed() && desktopRoomUrl(this.page.url())
    const isLiveHost = value => { try { return new URL(value).hostname === 'live.douyin.com' } catch { return false } }
    const page = liveLogin
      ? this.page
      : this.accountPage && !this.accountPage.isClosed()
        ? this.accountPage
        : this.context.pages().find(page => !page.isClosed() && (page.url() === 'about:blank' || isLiveHost(page.url()))) || await this.context.newPage()
    if (!liveLogin) this.accountPage = page
    await this.closeOtherLivePages(page, signal)
    this.emit('state', this.state())
    await page.bringToFront()
    if (!liveLogin) {
      // Repeated login clicks should focus the existing live.douyin.com form,
      // not reload an in-progress login or verification challenge.
      if (!isLiveHost(page.url()))
        await abortable(page.goto('https://live.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 30000 }), signal, () => page.close())
    }
    await this.inspectAccount(signal)
    // A visible browser is a direct handoff: the user operates the official
    // page. Embedded servers may open its login form for the remote viewer.
    if (this.embeddedLogin && (!this.account.logged_in || (liveLogin && ['login_required', 'verification'].includes(this.info.status)))) await this.openWebLogin(page, signal)
    if (!this.account.logged_in || liveLogin) this.account.message = this.embeddedLogin
      ? '请在下方抖音官方网页完成登录，系统会自动检测登录结果。'
      : '请在打开的浏览器窗口直接登录抖音，登录成功后会自动进入工作台。'
    await this.inspectAccount(signal); this.startPolling(); this.emit('state', this.state())
    return this.state()
  }
  async openWebLogin(page, signal) {
    signal?.throwIfAborted()
    // Open the official login form without choosing a login method for the user.
    const clickVisible = async locator => {
      const candidates = await locator.all()
      for (const item of candidates) {
        signal?.throwIfAborted()
        if (await item.isVisible()) { await item.click({ timeout: 2500 }); return true }
      }
      return false
    }
    try {
      const form = page.locator('[role="dialog"],[class*="login-panel"],[class*="login-dialog"]').filter({ hasText: /登录|验证/ })
        .or(page.locator('[id*="captcha"],iframe[src*="captcha"]'))
      for (const item of await form.all()) if (await item.isVisible()) return
      const loginButton = page.getByRole('button', { name: /^(登录|立即登录)$/ })
      const login = loginButton.or(page.getByText(/^登录$/))
      if (!this.account.logged_in) await login.first().waitFor({ state: 'visible', timeout: 8000 }).catch(() => {})
      if (!await clickVisible(loginButton)) await clickVisible(page.getByText(/^登录$/))
    } catch (error) {
      signal?.throwIfAborted()
      // The user can operate the official page directly if its layout changes.
    }
  }
  async inspectAccount(signal) {
    signal?.throwIfAborted()
    const context = this.context
    // Inspect the live page first; its login prompt is authoritative.
    const pages = [...new Set([this.page, this.accountPage])].filter(page => page && !page.isClosed())
    if (!pages.length) throw new Error('请先点击“登录抖音”打开官方登录网页。')
    for (const page of pages) {
      if (page === this.accountPage && page !== this.page && this.page && !this.page.isClosed() && this.info.status === 'login_required') continue
      if (!this.contextFactory && !['www.douyin.com', 'douyin.com', 'live.douyin.com'].includes(new URL(page.url()).hostname)) continue
      await abortable(page.evaluate(installRoomReader), signal)
      const snapshot = await abortable(page.evaluate(() => window.__liveAssistantRoom?.snapshot() || null), signal)
      if (context !== this.context || page.isClosed()) return this.state()
      this.acceptPageSnapshot(page, snapshot)
      if (page === this.page && snapshot) this.update({ connected: snapshot.status === 'ready' && snapshot.chat_found, status: snapshot.status, message: snapshot.message, input_found: snapshot.input_found })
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
    const wasLoggedIn = !!this.account.logged_in
    this.connecting = true; this.requestedUrl = url; this.boundKey = ''
    clearInterval(this.pollTimer)
    this.update({ connected: false, status: 'connecting', message: '正在打开直播间并自动查找评论区…', url, chat_found: false, input_found: false, send_found: false, comments: [] })
    try {
      await this.ensureContext(signal)
      // Reuse the live.douyin.com login tab instead of opening a second live tab
      // so the homepage stream and target room never compete on the same account.
      if (!this.page || this.page.isClosed()) {
        this.page = (this.accountPage && !this.accountPage.isClosed() ? this.accountPage : null)
          || this.context.pages().find(page => !page.isClosed())
          || await this.context.newPage()
      }
      this.accountPage = this.page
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
      this.hydrationUntil = wasLoggedIn ? Date.now() + 1500 : 0
      let state = await this.inspect(signal)
      while ((state.status === 'waiting' || (this.hydrationUntil && state.status === 'login_required' && Date.now() < this.hydrationUntil)) && Date.now() < deadline) {
        await wait(200, signal)
        state = await this.inspect(signal)
      }
      if (this.hydrationUntil) {
        this.hydrationUntil = 0
        if (state.status === 'login_required') state = await this.inspect(signal)
      }
      this.startPolling()
      return this.state()
    } catch (error) { this.update({ connected: false, status: 'error', message: signal?.aborted ? '连接已取消。' : error.message }); throw error }
    finally { this.hydrationUntil = 0; this.connecting = false }
  }
  async closeOtherLivePages(activePage, signal) {
    for (const page of this.context.pages()) {
      signal?.throwIfAborted()
      // This dedicated session owns one Douyin Live page. Multiple Douyin/live
      // tabs using the same account cause login conflicts or player eviction.
      if (page === activePage || page.isClosed()) continue
      let isDouyin = !!desktopRoomUrl(page.url())
      if (!isDouyin) {
        try { isDouyin = ['live.douyin.com', 'www.douyin.com', 'douyin.com'].includes(new URL(page.url()).hostname) } catch {}
      }
      if (isDouyin) await page.close()
    }
  }
  validatePage() {
    if (!this.page || this.page.isClosed()) throw new Error('抖音浏览器会话已关闭，请重新连接直播间。')
    if (!this.allowedUrl(this.page.url()) || !desktopRoomUrl(this.page.url()) || (this.boundKey && roomKey(this.page.url()) !== this.boundKey)) throw new Error('直播页面已切换到其他页面，请重新连接目标房间。')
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
  async viewFrame(target, viewport) {
    const page = this.viewPage(target)
    if (viewport && (target !== 'room' || ![viewport.width, viewport.height].every(value => Number.isInteger(value) && value >= 320 && value <= 4096))) {
      throw new Error('无效的直播画面尺寸。')
    }
    // Share matching captures. Serialize resizes and captures of the same page
    // so simultaneous displays cannot capture each other's viewport dimensions.
    this.frames ||= new WeakMap()
    const cached = this.frames.get(page)
    const key = viewport ? `${viewport.width}x${viewport.height}` : 'current'
    if (cached && cached.key === key && Date.now() - cached.at < 400) return cached.frame
    const entry = { key, at: Date.now(), frame: null }
    const frame = (async () => {
      if (cached) await cached.frame.catch(() => {})
      if (viewport) {
        const current = page.viewportSize()
        if (current?.width !== viewport.width || current?.height !== viewport.height) await page.setViewportSize(viewport)
      }
      // Preserve animations and input styles on the interactive login page.
      return page.screenshot({ type: 'jpeg', quality: 75, timeout: 5000, animations: 'allow', caret: 'initial' })
    })()
    entry.frame = frame
    this.frames.set(page, entry)
    try { return await frame } catch (error) {
      if (this.frames.get(page) === entry) this.frames.delete(page)
      throw error
    }
  }
  async viewInput(body, signal) {
    signal?.throwIfAborted()
    return abortable(this.applyViewInput(body, signal), signal)
  }
  async applyViewInput(body, signal) {
    signal?.throwIfAborted()
    const page = this.viewPage(body.target)
    const size = page.viewportSize() || await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
    const coordinate = (value, max) => {
      if (!Number.isFinite(value) || value < 0 || value > 1) throw new Error('无效的页面坐标。')
      return Math.min(max - 1, Math.round(value * max))
    }
    if (['click', 'down', 'move', 'up', 'wheel'].includes(body.type)) {
      const x = coordinate(body.x, size.width), y = coordinate(body.y, size.height)
      if (body.type === 'click') await page.mouse.click(x, y)
      else if (body.type === 'wheel') {
        if (!Number.isFinite(body.deltaY) || Math.abs(body.deltaY) > 2000) throw new Error('无效的滚动距离。')
        await page.mouse.move(x, y); await page.mouse.wheel(0, body.deltaY)
      } else {
        await page.mouse.move(x, y)
        signal?.throwIfAborted()
        if (body.type === 'down') await page.mouse.down()
        if (body.type === 'up') await page.mouse.up()
      }
    } else if (body.type === 'text') {
      if (typeof body.text !== 'string' || body.text.length > 2000) throw new Error('输入文字过长。')
      await page.keyboard.insertText(body.text)
    } else if (body.type === 'key') {
      if (!['Enter', 'Backspace', 'Delete', 'Tab', 'Escape', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'ControlOrMeta+A'].includes(body.key)) throw new Error('不支持的按键。')
      await page.keyboard.press(body.key)
    } else throw new Error('不支持的页面操作。')
    this.frames?.delete(page)
  }
  async snapshot(signal, cursor = null) {
    signal?.throwIfAborted(); this.validatePage()
    const page = this.page
    await abortable(page.evaluate(installRoomReader), signal)
    const snapshot = await abortable(page.evaluate(cursor => window.__liveAssistantRoom?.snapshot(typeof cursor === 'object' && cursor ? cursor.sequence : cursor, cursor?.generation) || null, cursor), signal)
    signal?.throwIfAborted()
    if (page !== this.page || page.isClosed()) throw new Error('抖音浏览器会话已关闭，请重新登录。')
    if (!snapshot) throw new Error('直播页面仍在加载，请稍后重新检测。')
    this.acceptPageSnapshot(page, snapshot)
    return snapshot
  }
  async inspect(signal) {
    // Analysis has its own cursor so voice replies cannot consume its comments.
    const snapshot = await this.snapshot(signal, { sequence: this.analysisSequence ?? 0, generation: this.analysisGeneration })
    const state = this.update({ connected: snapshot.status === 'ready' && snapshot.chat_found, status: snapshot.status, message: snapshot.message, chat_found: snapshot.chat_found, input_found: snapshot.input_found, send_found: snapshot.send_found, comments: snapshot.comments, url: this.page.url() })
    if (snapshot.status === 'ready') {
      const first = this.analysisGeneration !== snapshot.generation || this.analysisSequence === null
      const comments = (snapshot.events || []).filter(c => first || c.sequence > this.analysisSequence)
      const overflow = !first && !!snapshot.overflow
      this.analysisGeneration = snapshot.generation; this.analysisSequence = snapshot.sequence
      if (comments.length || overflow) this.emit('comments', { url: this.page.url(), account: this.account.user_id || '', generation: snapshot.generation, comments, overflow })
    }
    return state
  }
  resetAnalysisReading() { this.analysisGeneration = null; this.analysisSequence = null }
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
    if (before.status !== 'ready' || !before.input_found) throw new DraftNotVerified('评论输入框尚不可用，等待扫码登录或发言权限恢复')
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
    const context = this.context || await this.contextPromise?.catch(() => null)
    this.context = null; this.page = null; this.accountPage = null; this.requestedUrl = null
    let profileWarning = ''
    if (context) {
      await context.close()
      if (!this.contextFactory) {
        try { await markProfileClosed(join(dataDir(), 'room-browser-profile')) }
        catch { profileWarning = '浏览器退出标记未能保存，下次启动可能出现页面恢复提示。' }
      }
    }
    this.observedAccounts = new WeakMap()
    this.account = { logged_in: false, nickname: '', user_id: '', platform_id: '', avatar_url: '', message: '抖音浏览器会话已关闭，请重新登录。' }
    this.update({ connected: false, status: 'disconnected', chat_found: false, input_found: false, comments: [], message: '直播连接已断开。' + profileWarning })
  }
  async logout() {
    await this.close()
    // Cookies, localStorage, IndexedDB and service workers belong to the
    // server-side persistent browser, not the console visitor's browser.
    await rm(join(dataDir(), 'room-browser-profile'), { recursive: true, force: true })
    this.resetReading(); this.boundKey = ''
    this.account.message = '已退出抖音登录，请重新登录账号。'
    return this.update({ url: '', send_found: false, login_pending: false, login_error: '', message: '已退出登录，抖音会话已清除。' })
  }
}
