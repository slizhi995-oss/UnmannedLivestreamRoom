import { DatabaseSync } from 'node:sqlite'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { ANALYSIS_INTERVAL_MS } from '../../shared/comment-analysis.mjs'
import { analyzeComments, summarizeComments } from './comment-analysis-model.js'

const roomScope = value => {
  try { const url = new URL(value); return /^\/(?:follow\/live\/|live\/)?(\d+)\/?$/.exec(url.pathname)?.[1] || url.origin + url.pathname }
  catch { return '' }
}
const time = value => new Date(value).toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })

export class CommentAnalysis {
  constructor(directory, { config, changed = () => {}, analyze = analyzeComments, clock = Date.now } = {}) {
    Object.assign(this, { directory, config, changed, analyze, clock })
    this.revision = 0; this.error = ''; this.timerDue = 0; this.connected = false
    this.previousGeneration = new Map()
  }
  available() { const config = this.config(); return !!(config.enabled && config.key) }
  async initialize() {
    await mkdir(this.directory, { recursive: true })
    this.db = new DatabaseSync(join(this.directory, 'comment-analysis.sqlite'))
    // Separate tables retain the previous version's historical classifications.
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS intent_sessions (
        id TEXT PRIMARY KEY, room TEXT NOT NULL, account TEXT NOT NULL, started_at INTEGER NOT NULL,
        cursor INTEGER NOT NULL, gaps INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS intent_comments (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, source_key TEXT NOT NULL,
        viewer TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE(session_id,source_key)
      );
      CREATE INDEX IF NOT EXISTS intent_comment_time ON intent_comments(session_id,at);
      CREATE TABLE IF NOT EXISTS intent_reports (
        session_id TEXT NOT NULL, start_at INTEGER NOT NULL, end_at INTEGER NOT NULL,
        status TEXT NOT NULL, comment_count INTEGER NOT NULL DEFAULT 0, viewer_count INTEGER NOT NULL DEFAULT 0,
        purchase_viewers INTEGER, text TEXT NOT NULL DEFAULT '', attempts INTEGER NOT NULL DEFAULT 0,
        retry_at INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', PRIMARY KEY(session_id,start_at)
      );
      UPDATE intent_reports SET status='pending' WHERE status='analyzing';`)
    this.session = this.db.prepare('SELECT * FROM intent_sessions ORDER BY started_at DESC,rowid DESC LIMIT 1').get() || null
    this.enabled = this.available()
    return this
  }
  touch() { this.revision++; this.changed() }
  ensureSession(url, account = '', force = false) {
    const room = roomScope(url)
    if (!room) throw new Error('请先连接直播间。')
    if (!force && this.session?.room === room && (!this.session.account || !account || this.session.account === account)) {
      if (!this.session.account && account) {
        this.db.prepare('UPDATE intent_sessions SET account=? WHERE id=?').run(account, this.session.id)
        this.session.account = account
      }
      return this.session
    }
    this.requestController?.abort()
    const now = this.clock()
    this.session = { id: randomUUID(), room, account, started_at: now, cursor: now, gaps: 0 }
    this.db.prepare('INSERT INTO intent_sessions(id,room,account,started_at,cursor) VALUES(?,?,?,?,?)')
      .run(this.session.id, room, account, now, now)
    this.previousGeneration.clear(); this.error = ''; this.touch()
    return this.session
  }
  resumed(url, account = '') {
    this.connected = true; this.connection = { url, account }; this.lastGap = false
    if (this.available() && url) { this.ensureSession(url, account); this.schedule() }
  }
  markGap() {
    this.connected = false
    clearTimeout(this.timer); this.timer = null; this.timerDue = 0
    if (!this.session || !this.available() || this.lastGap) return
    this.lastGap = true; this.session.gaps++
    this.db.prepare('UPDATE intent_sessions SET gaps=gaps+1 WHERE id=?').run(this.session.id)
    this.touch()
  }
  ingest({ url, account = '', generation = '', comments = [], overflow = false, at = this.clock() }) {
    if (this.closed || !this.available()) return
    try {
      const session = this.ensureSession(url, account)
      const insert = this.db.prepare('INSERT OR IGNORE INTO intent_comments(id,session_id,source_key,viewer,text,at) VALUES(?,?,?,?,?,?)')
      let count = 0
      this.db.exec('BEGIN')
      try {
        for (const c of comments) {
          if (!c.user || !c.text) continue
          const viewer = c.user_id ? `id:${c.user_id}` : `name:${c.user}`
          const fingerprint = createHash('sha256').update(JSON.stringify([viewer, c.text])).digest('hex')
          const previous = this.previousGeneration.get(fingerprint)
          if (!c.id && previous && previous.generation !== generation && at - previous.at < 60000) continue
          const source = c.id ? `platform:${c.id}` : Number.isInteger(c.sequence) ? `event:${generation}:${c.sequence}` : `text:${fingerprint}`
          // Timestamp the first observation here; a browser clock or replay cannot move a comment into a completed window.
          count += Number(insert.run(randomUUID(), session.id, source, viewer, c.text.slice(0, 300), at).changes)
          this.previousGeneration.set(fingerprint, { generation, at })
        }
        if (overflow) this.db.prepare('UPDATE intent_sessions SET gaps=gaps+1 WHERE id=?').run(session.id)
        this.db.exec('COMMIT')
      } catch (error) { this.db.exec('ROLLBACK'); throw error }
      for (const [key, value] of this.previousGeneration) if (at - value.at >= 60000) this.previousGeneration.delete(key)
      if (count || overflow) this.touch()
      this.schedule()
    } catch { this.error = '评论保存失败，请检查数据目录的可写权限和剩余空间。'; this.touch() }
  }
  configure() {
    this.requestController?.abort()
    clearTimeout(this.timer); this.timer = null; this.timerDue = 0
    const enabled = this.available()
    if (enabled && !this.enabled && this.connected && this.connection?.url) this.ensureSession(this.connection.url, this.connection.account, true)
    this.enabled = enabled; this.error = ''; this.touch(); this.schedule()
  }
  schedule() {
    if (this.closed || this.running || !this.available() || !this.connected || !this.session) return
    const retry = this.db.prepare("SELECT retry_at FROM intent_reports WHERE session_id=? AND start_at=? AND status='pending'").get(this.session.id, this.session.cursor)
    const due = Math.max(this.session.cursor + ANALYSIS_INTERVAL_MS, retry?.retry_at || 0)
    if (this.timer && this.timerDue === due) return
    clearTimeout(this.timer); this.timerDue = due
    this.timer = setTimeout(() => {
      this.timer = null; this.timerDue = 0
      void this.drain().catch(() => { this.error = '评论汇总暂不可用，请稍后重试。'; this.touch() })
    }, Math.max(0, due - this.clock()))
    this.timer.unref?.()
  }
  async drain() {
    if (this.running) return this.running
    this.running = this.runWindow()
    try { await this.running } finally { this.running = null; this.schedule() }
  }
  async runWindow() {
    if (this.closed || !this.available() || !this.connected || !this.session) return
    clearTimeout(this.timer); this.timer = null; this.timerDue = 0
    const session = { ...this.session }, now = this.clock()
    if (now < session.cursor + ANALYSIS_INTERVAL_MS) return
    const retry = this.db.prepare('SELECT * FROM intent_reports WHERE session_id=? AND start_at=?').get(session.id, session.cursor)
    if (retry?.retry_at > now) return
    let start = session.cursor
    // After a long shutdown, skip wholly empty old intervals instead of creating thousands of empty reports.
    if (!retry) {
      const first = this.db.prepare('SELECT MIN(at) at FROM intent_comments WHERE session_id=? AND at>=?').get(session.id, start).at
      const latest = start + (Math.floor((now - start) / ANALYSIS_INTERVAL_MS) - 1) * ANALYSIS_INTERVAL_MS
      start = first == null ? latest : Math.min(latest, start + Math.floor((first - start) / ANALYSIS_INTERVAL_MS) * ANALYSIS_INTERVAL_MS)
    }
    if (start !== session.cursor) this.advance(session.id, start)
    const end = start + ANALYSIS_INTERVAL_MS
    const comments = this.db.prepare('SELECT id,viewer,text FROM intent_comments WHERE session_id=? AND at>=? AND at<? ORDER BY at,rowid').all(session.id, start, end)
    const controller = new AbortController(); this.requestController = controller
    this.db.prepare("INSERT INTO intent_reports(session_id,start_at,end_at,status) VALUES(?,?,?,'analyzing') ON CONFLICT(session_id,start_at) DO UPDATE SET status='analyzing'").run(session.id, start, end)
    this.touch()
    try {
      const summary = await summarizeComments(comments, { ...this.config(), signal: controller.signal }, { analyze: this.analyze })
      controller.signal.throwIfAborted()
      const text = comments.length
        ? `${time(start)} 至 ${time(end)} 的 20 分钟内，共采集 ${comments.length} 条评论，涉及 ${summary.viewer_count} 位观众，其中 ${summary.purchase_viewers} 位观众表达了购买意向。同一观众重复发言只计 1 人。`
        : `${time(start)} 至 ${time(end)} 的 20 分钟内，未采集到观众评论，暂未发现表达购买意向的观众。`
      this.db.prepare("UPDATE intent_reports SET status='done',comment_count=?,viewer_count=?,purchase_viewers=?,text=?,error='',retry_at=0 WHERE session_id=? AND start_at=?")
        .run(comments.length, summary.viewer_count, summary.purchase_viewers, text, session.id, start)
      this.advance(session.id, end); this.error = ''
    } catch (error) {
      if (controller.signal.aborted) {
        this.db.prepare("UPDATE intent_reports SET status='pending' WHERE session_id=? AND start_at=?").run(session.id, start)
      } else {
        const attempts = (retry?.attempts || 0) + 1
        this.db.prepare("UPDATE intent_reports SET status=?,attempts=?,retry_at=?,error=? WHERE session_id=? AND start_at=?")
          .run(attempts >= 3 ? 'failed' : 'pending', attempts, this.clock() + 60000, error.message, session.id, start)
        if (attempts >= 3) this.advance(session.id, end)
        this.error = attempts >= 3 ? '该时段分析失败，未将未完成的分析计为零人；下一时段将继续自动汇总。' : '本轮分析暂未完成，将在 1 分钟后自动重试。'
      }
    } finally { if (this.requestController === controller) this.requestController = null; this.touch() }
  }
  async analyzeAll(body = {}, { signal } = {}) {
    if (this.closed) throw new Error('评论分析服务已关闭。')
    if (this.evaluation) throw new Error('已有评论分析测试正在进行，请等待完成。')
    const config = this.config()
    if (!config.key || !config.model) throw new Error('请先在 Admin 后台配置 DeepSeek 评论分析密钥和模型。')
    const provided = Object.hasOwn(body, 'comments')
    let comments
    if (provided) {
      if (!Array.isArray(body.comments) || !body.comments.length || body.comments.length > 1000) throw new Error('comments 必须包含 1～1000 条评论。')
      const ids = new Set()
      comments = body.comments.map((comment, index) => {
        if (!comment || typeof comment !== 'object' || Array.isArray(comment)) throw new Error(`第 ${index + 1} 条评论必须是对象。`)
        const field = (name, max, required = false) => {
          const value = comment[name]
          if (value === undefined && !required) return ''
          if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw new Error(`第 ${index + 1} 条评论的 ${name} 必须是${required ? '非空' : ''}字符串，最多 ${max} 字符。`)
          return value.trim()
        }
        const id = comment.id === undefined ? `comment-${index + 1}` : field('id', 128, true)
        if (ids.has(id)) throw new Error('评论 id 不得重复。')
        ids.add(id)
        const text = field('text', 300, true), user = field('user', 32), user_id = field('user_id', 128)
        if (!user && !user_id) throw new Error(`第 ${index + 1} 条评论需要 user 或 user_id，以便按观众去重。`)
        return { id, text, ...(user ? { user } : {}), ...(user_id ? { user_id } : {}), viewer: user_id ? `id:${user_id}` : `name:${user}` }
      })
    } else {
      if (!this.session) throw new Error('暂无已采集的评论，请先连接直播间，或通过 comments 传入测试评论。')
      comments = this.db.prepare('SELECT id,viewer,text FROM intent_comments WHERE session_id=? ORDER BY at,rowid').all(this.session.id).map(row => ({
        ...row, ...(row.viewer.startsWith('id:') ? { user_id: row.viewer.slice(3) } : { user: row.viewer.slice(5) }),
      }))
    }
    // Take a snapshot of all input before awaiting the model; live collection and its timer remain independent.
    const sessionId = provided ? null : this.session.id
    const controller = new AbortController(); this.evaluationController = controller
    const abort = () => controller.abort()
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    this.evaluation = summarizeComments(comments, { ...config, signal: controller.signal }, { analyze: this.analyze })
    try {
      const { results, ...counts } = await this.evaluation
      const byId = new Map(results.map(result => [result.id, result]))
      return { source: provided ? 'provided' : 'session', session_id: sessionId, model: config.model, ...counts,
        summary: `本次共分析 ${counts.comment_count} 条评论，涉及 ${counts.viewer_count} 位观众，其中 ${counts.purchase_viewers} 位观众表达了购买意向。同一观众重复发言只计 1 人。`,
        comments: comments.map(({ viewer, ...comment }) => ({ ...comment, has_purchase_intent: byId.get(comment.id).has_purchase_intent })),
      }
    } finally {
      signal?.removeEventListener('abort', abort)
      this.evaluation = null; this.evaluationController = null
    }
  }
  advance(id, cursor) {
    this.db.prepare('UPDATE intent_sessions SET cursor=? WHERE id=?').run(cursor, id)
    if (this.session?.id === id) this.session.cursor = cursor
  }
  state() {
    const report = this.session ? this.db.prepare("SELECT * FROM intent_reports WHERE session_id=? AND status IN ('done','failed') ORDER BY start_at DESC LIMIT 1").get(this.session.id) || null : null
    const pending = this.session ? this.db.prepare('SELECT COUNT(*) n FROM intent_comments WHERE session_id=? AND at>=?').get(this.session.id, this.session.cursor).n : 0
    return { revision: this.revision, enabled: this.available(), configured: !!this.config().key, model: this.config().model,
      interval_ms: ANALYSIS_INTERVAL_MS, connected: this.connected, analyzing: !!this.requestController,
      next_analysis_at: this.available() && this.connected && this.session ? this.timerDue || this.session.cursor + ANALYSIS_INTERVAL_MS : null,
      pending_comments: pending, error: this.error, report, session: this.session ? { ...this.session } : null }
  }
  list() { return this.state() }
  async close() {
    this.closed = true; clearTimeout(this.timer); this.timer = null; this.timerDue = 0; this.requestController?.abort()
    this.evaluationController?.abort()
    await Promise.allSettled([this.running, this.evaluation])
    this.db?.close()
  }
}
