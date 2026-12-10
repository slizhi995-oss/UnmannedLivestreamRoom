import { DatabaseSync } from 'node:sqlite'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ANALYSIS_SENTIMENTS, ANALYSIS_INTENTS, ANALYSIS_TAGS, NEGATIVE_TAGS, validateAnalysisResult } from '../../shared/comment-analysis.mjs'
import { analyzeComments } from './comment-analysis-model.js'

const roomScope = value => {
  try { const url = new URL(value); return /^\/(?:follow\/live\/|live\/)?(\d+)\/?$/.exec(url.pathname)?.[1] || url.origin + url.pathname }
  catch { return '' }
}
const rowComment = row => row && ({ ...row, tags: JSON.parse(row.tags || '[]'), manual: !!row.manual, viewed: !!row.viewed })

export class CommentAnalysis {
  constructor(directory, { config, changed = () => {}, analyze = analyzeComments, clock = Date.now } = {}) {
    Object.assign(this, { directory, config, changed, analyze, clock })
    this.revision = 0; this.error = ''; this.storageError = ''; this.fallbackSeen = new Map()
  }
  async initialize() {
    await mkdir(this.directory, { recursive: true })
    this.db = new DatabaseSync(join(this.directory, 'comment-analysis.sqlite'))
    this.db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS analysis_sessions (
        id TEXT PRIMARY KEY, room TEXT NOT NULL, account TEXT NOT NULL, started_at INTEGER NOT NULL,
        gaps INTEGER NOT NULL DEFAULT 0, last_gap TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS analysis_comments (
        id TEXT PRIMARY KEY, session_id TEXT NOT NULL, source_key TEXT NOT NULL, user TEXT NOT NULL, text TEXT NOT NULL,
        at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
        next_attempt INTEGER NOT NULL DEFAULT 0, sentiment TEXT, purchase_intent TEXT, tags TEXT NOT NULL DEFAULT '[]',
        reason TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', manual INTEGER NOT NULL DEFAULT 0,
        viewed INTEGER NOT NULL DEFAULT 0, error TEXT NOT NULL DEFAULT '', UNIQUE(session_id, source_key)
      );
      CREATE INDEX IF NOT EXISTS analysis_session_time ON analysis_comments(session_id, at DESC);
      CREATE INDEX IF NOT EXISTS analysis_queue ON analysis_comments(status, next_attempt, at);
      UPDATE analysis_comments SET status='pending' WHERE status='analyzing';`)
    this.session = this.db.prepare('SELECT * FROM analysis_sessions ORDER BY started_at DESC, rowid DESC LIMIT 1').get() || null
    this.schedule()
    return this
  }
  touch() { this.revision++; this.changed() }
  sessions() { return this.db.prepare('SELECT * FROM analysis_sessions ORDER BY started_at DESC, rowid DESC LIMIT 100').all() }
  ensureSession(url, account = '', force = false) {
    const room = roomScope(url)
    if (!room) throw new Error('请先连接直播间。')
    if (!force && this.session?.room === room && this.session.account === account) return this.session
    const session = { id: randomUUID(), room, account, started_at: this.clock(), gaps: 0, last_gap: '' }
    this.db.prepare('INSERT INTO analysis_sessions(id,room,account,started_at) VALUES(?,?,?,?)').run(session.id, room, account, session.started_at)
    this.session = session
    this.fallbackSeen.clear()
    this.touch()
    return session
  }
  ingest({ url, account = '', generation = '', comments = [], overflow = false, at = this.clock() }) {
    if (!this.config().enabled || this.closed) return
    try {
      const session = this.ensureSession(url, account)
      let count = 0
      const insert = this.db.prepare('INSERT OR IGNORE INTO analysis_comments(id,session_id,source_key,user,text,at) VALUES(?,?,?,?,?,?)')
      this.db.exec('BEGIN')
      try {
        for (const c of comments) {
          if (!c.user || !c.text) continue
          let key = c.id ? `platform:${c.id}` : Number.isInteger(c.sequence) ? `event:${generation}:${c.sequence}` : ''
          if (!key) {
            const fingerprint = JSON.stringify([session.id, c.user, c.text])
            const previous = this.fallbackSeen.get(fingerprint)
            if (previous && at - previous.at < 15000) key = previous.key
            else { key = `fallback:${randomUUID()}`; this.fallbackSeen.set(fingerprint, { at, key }) }
          }
          count += Number(insert.run(randomUUID(), session.id, key, c.user.slice(0, 32), c.text.slice(0, 300), at).changes)
        }
        if (overflow) {
          this.db.prepare('UPDATE analysis_sessions SET gaps=gaps+1,last_gap=? WHERE id=?').run('评论更新过快，采集缓冲发生溢出，部分评论未采集到。', session.id)
          this.session = this.db.prepare('SELECT * FROM analysis_sessions WHERE id=?').get(session.id)
        }
        this.db.exec('COMMIT')
      } catch (error) { this.db.exec('ROLLBACK'); throw error }
      for (const [key, item] of this.fallbackSeen) if (at - item.at > 15000) this.fallbackSeen.delete(key)
      this.storageError = ''
      if (count || overflow) this.touch()
      this.schedule(count >= 10 ? 0 : 2000)
    } catch { this.storageError = '评论分析记录保存失败，请检查数据目录的可写权限和剩余空间。'; this.touch() }
  }
  markGap(message) {
    if (!this.session || !this.config().enabled || this.lastGap === message) return
    this.lastGap = message
    this.db.prepare('UPDATE analysis_sessions SET gaps=gaps+1,last_gap=? WHERE id=?').run(message, this.session.id)
    this.session = this.db.prepare('SELECT * FROM analysis_sessions WHERE id=?').get(this.session.id)
    this.touch()
  }
  resumed() { this.lastGap = '' }
  configure() {
    this.requestController?.abort()
    clearTimeout(this.timer); this.timer = null
    this.error = ''
    this.touch(); this.schedule()
  }
  schedule(delay = 2000) {
    if (this.closed || this.running || !this.config().enabled || !this.config().key) return
    if (this.timer && delay) return
    clearTimeout(this.timer)
    this.timer = setTimeout(() => { this.timer = null; this.running = this.drain().catch(() => {
      this.storageError = '评论分析队列暂不可用，请检查数据目录。'; this.touch()
    }).finally(() => { this.running = null; this.schedule() }) }, delay)
    this.timer.unref?.()
  }
  async drain() {
    const config = this.config()
    if (this.closed || !config.enabled || !config.key) return
    const batch = this.db.prepare("SELECT * FROM analysis_comments WHERE status='pending' AND next_attempt<=? ORDER BY at,rowid LIMIT 10").all(this.clock())
    if (!batch.length) return
    const controller = new AbortController(); this.requestController = controller
    for (const row of batch) this.db.prepare("UPDATE analysis_comments SET status='analyzing' WHERE id=?").run(row.id)
    this.touch()
    try {
      const results = await this.analyze(batch, { ...config, signal: controller.signal })
      controller.signal.throwIfAborted()
      // Validate the full batch before committing any result, including injected adapters.
      const ids = new Set(batch.map(row => row.id)), seen = new Set()
      if (!Array.isArray(results) || results.length !== batch.length) throw new Error('评论分析结果数量不匹配。')
      const valid = results.map(result => {
        if (!ids.has(result.id) || seen.has(result.id)) throw new Error('评论分析结果 ID 不匹配或重复。')
        seen.add(result.id); return { id: result.id, ...validateAnalysisResult(result) }
      })
      this.db.exec('BEGIN')
      try {
        const update = this.db.prepare("UPDATE analysis_comments SET status='done',sentiment=?,purchase_intent=?,tags=?,reason=?,model=?,error='' WHERE id=? AND manual=0 AND status='analyzing'")
        for (const result of valid) update.run(result.sentiment, result.purchase_intent, JSON.stringify(result.tags), result.reason, config.model, result.id)
        this.db.exec('COMMIT')
      } catch (error) { this.db.exec('ROLLBACK'); throw error }
      this.error = ''
    } catch (error) {
      const aborted = controller.signal.aborted
      this.error = aborted ? '' : error.message
      for (const row of batch) {
        const attempts = row.attempts + Number(!aborted)
        this.db.prepare("UPDATE analysis_comments SET status=?,attempts=?,next_attempt=?,error=? WHERE id=? AND manual=0 AND status='analyzing'")
          .run(attempts >= 3 ? 'failed' : 'pending', attempts, this.clock() + (aborted ? 0 : attempts * 5000), aborted ? '' : error.message, row.id)
      }
    } finally { this.requestController = null; this.touch() }
  }
  queryScope({ session_id, window = 'session' } = {}) {
    if (!['session', '5m'].includes(window)) throw new Error('请选择本场累计或最近 5 分钟。')
    const id = session_id || this.session?.id || ''
    const session = this.db.prepare('SELECT * FROM analysis_sessions WHERE id=?').get(id) || null
    if (session_id && !session) throw new Error('分析场次不存在。')
    return { session, params: [id, window === '5m' ? this.clock() - 300000 : 0], where: 'session_id=? AND at>=?' }
  }
  summary(options = {}) {
    const { session, where, params } = this.queryScope(options)
    const counts = { total: 0, done: 0, pending: 0, failed: 0, positive: 0, negative: 0, neutral: 0, mixed: 0, unknown: 0, high: 0, unviewed_high: 0 }
    const groups = this.db.prepare(`SELECT status,sentiment,purchase_intent,viewed,COUNT(*) n FROM analysis_comments WHERE ${where} GROUP BY status,sentiment,purchase_intent,viewed`).all(...params)
    for (const row of groups) {
      counts.total += row.n
      if (row.status === 'done') {
        counts.done += row.n; counts[row.sentiment] += row.n
        if (row.purchase_intent === 'high') { counts.high += row.n; if (!row.viewed) counts.unviewed_high += row.n }
      } else if (row.status === 'failed') counts.failed += row.n
      else counts.pending += row.n
    }
    const tags = this.db.prepare(`SELECT j.value tag,COUNT(*) count FROM analysis_comments c,json_each(c.tags) j WHERE ${where} AND status='done' GROUP BY j.value ORDER BY count DESC`).all(...params)
    const denominator = counts.done - counts.unknown
    return { session, counts, tags, denominator, percentages: Object.fromEntries(Object.keys(ANALYSIS_SENTIMENTS).filter(key => key !== 'unknown').map(key => [key, denominator ? Math.round(counts[key] / denominator * 100) : 0])) }
  }
  alerts(sessionId = this.session?.id) {
    const rows = this.db.prepare(`SELECT j.value tag,COUNT(*) count,COUNT(DISTINCT c.user) nicknames FROM analysis_comments c,json_each(c.tags) j
      WHERE session_id=? AND at>=? AND status='done' AND sentiment IN ('negative','mixed') GROUP BY j.value`).all(sessionId || '', this.clock() - 300000)
    // Persistent cards are updated in place, avoiding repeated popup notifications.
    return rows.filter(row => NEGATIVE_TAGS.includes(row.tag) && row.count >= 5 && row.nicknames >= 3)
  }
  state() {
    return { revision: this.revision, enabled: !!this.config().enabled, configured: !!this.config().key,
      model: this.config().model, error: this.storageError || this.error, summary: this.summary(), alerts: this.alerts() }
  }
  list(options = {}) {
    const { session, where, params } = this.queryScope(options)
    let clause = where
    const filter = options.filter || 'all', tag = options.tag || ''
    if (Object.hasOwn(ANALYSIS_SENTIMENTS, filter)) { clause += " AND status='done' AND sentiment=?"; params.push(filter) }
    else if (filter === 'purchase') clause += " AND status='done' AND purchase_intent IN ('high','medium','low')"
    else if (filter === 'pending') clause += " AND status IN ('pending','analyzing')"
    else if (filter === 'failed') clause += " AND status='failed'"
    else if (filter !== 'all') throw new Error('评论筛选条件无效。')
    if (tag) {
      if (!Object.hasOwn(ANALYSIS_TAGS, tag)) throw new Error('评论标签无效。')
      clause += ' AND EXISTS(SELECT 1 FROM json_each(tags) WHERE value=?)'; params.push(tag)
    }
    const page = Number(options.page ?? 0)
    if (!Number.isSafeInteger(page) || page < 0 || page > 1000000) throw new Error('评论页码无效。')
    const total = this.db.prepare(`SELECT COUNT(*) n FROM analysis_comments WHERE ${clause}`).get(...params).n
    const comments = this.db.prepare(`SELECT * FROM analysis_comments WHERE ${clause} ORDER BY at DESC,rowid DESC LIMIT 50 OFFSET ?`).all(...params, page * 50).map(rowComment)
    return { comments, total, page, session, summary: this.summary(options), alerts: this.alerts(session?.id), sessions: this.sessions(), revision: this.revision }
  }
  correct(id, value) {
    const result = validateAnalysisResult(value)
    const row = this.db.prepare('SELECT * FROM analysis_comments WHERE id=?').get(id)
    if (!row) throw new Error('评论不存在。')
    this.db.prepare("UPDATE analysis_comments SET status='done',sentiment=?,purchase_intent=?,tags=?,reason=?,manual=1,error='' WHERE id=?")
      .run(result.sentiment, result.purchase_intent, JSON.stringify(result.tags), result.reason, id)
    this.touch()
  }
  markViewed(id) {
    if (!this.db.prepare('UPDATE analysis_comments SET viewed=1 WHERE id=?').run(id).changes) throw new Error('评论不存在。')
    this.touch()
  }
  retry(id) {
    if (!this.db.prepare("UPDATE analysis_comments SET status='pending',attempts=0,next_attempt=0,error='',manual=0 WHERE id=? AND status='failed'").run(id).changes) throw new Error('仅分析失败的评论可重试。')
    this.touch(); this.schedule(0)
  }
  async close() {
    this.closed = true; clearTimeout(this.timer); this.requestController?.abort()
    await this.running
    this.db?.close()
  }
}
