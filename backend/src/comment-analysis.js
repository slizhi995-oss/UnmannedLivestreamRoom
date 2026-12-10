import { DatabaseSync } from 'node:sqlite'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  ANALYSIS_SENTIMENTS, ANALYSIS_TAGS, NEGATIVE_TAGS,
  ALERT_WINDOW_MS, ALERT_MIN_COUNT, ALERT_MIN_NICKNAMES, ALERT_MIN_RATIO, ALERT_COOLDOWN_MS,
  validateAnalysisResult,
} from '../../shared/comment-analysis.mjs'
import { analyzeComments } from './comment-analysis-model.js'

const roomScope = value => {
  try { const url = new URL(value); return /^\/(?:follow\/live\/|live\/)?(\d+)\/?$/.exec(url.pathname)?.[1] || url.origin + url.pathname }
  catch { return '' }
}
const rowComment = row => row && ({ ...row, tags: JSON.parse(row.tags || '[]'), manual: !!row.manual, viewed: !!row.viewed })
const NEGATIVE_TAG_SQL = NEGATIVE_TAGS.map(tag => `'${tag}'`).join(',')

export class CommentAnalysis {
  constructor(directory, { config, changed = () => {}, analyze = analyzeComments, clock = Date.now, shouldDefer = () => false } = {}) {
    Object.assign(this, { directory, config, changed, analyze, clock, shouldDefer })
    this.revision = 0; this.error = ''; this.storageError = ''
    this.fallbackSeen = new Map()
    this.prevGenerationSeen = new Map()
    this.alertCooldowns = new Map()
    this.activeSessionId = ''
    this.deferStartedAt = 0
    this.timerDue = 0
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
    if (!force && this.session?.room === room) {
      if (!this.session.account && account) {
        this.db.prepare('UPDATE analysis_sessions SET account=? WHERE id=?').run(account, this.session.id)
        this.session = { ...this.session, account }
        this.activeSessionId = this.session.id
        this.touch()
        return this.session
      }
      if (this.session.account === account || !account) {
        this.activeSessionId = this.session.id
        return this.session
      }
    }
    const session = { id: randomUUID(), room, account, started_at: this.clock(), gaps: 0, last_gap: '' }
    this.db.prepare('INSERT INTO analysis_sessions(id,room,account,started_at) VALUES(?,?,?,?)').run(session.id, room, account, session.started_at)
    this.session = session
    this.activeSessionId = session.id
    this.lastGap = ''
    this.fallbackSeen.clear()
    this.prevGenerationSeen.clear()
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
          const commentAt = Number.isFinite(c.at) ? c.at : at
          let key = ''
          if (c.id) {
            key = `platform:${c.id}`
          } else if (Number.isInteger(c.sequence)) {
            const fp = JSON.stringify([session.id, c.user, c.text])
            const prev = this.prevGenerationSeen.get(fp)
            // Reloading the room page resets generation and re-emits visible backlog; skip immediate cross-generation duplicates.
            if (prev && generation && prev.generation && prev.generation !== generation && commentAt - prev.at < 60000) continue
            key = `event:${generation}:${c.sequence}`
            this.prevGenerationSeen.set(fp, { at: commentAt, generation })
          } else {
            const fingerprint = JSON.stringify([session.id, c.user, c.text])
            const previous = this.fallbackSeen.get(fingerprint)
            if (previous && commentAt - previous.at < 15000) key = previous.key
            else { key = `fallback:${randomUUID()}`; this.fallbackSeen.set(fingerprint, { at: commentAt, key }) }
          }
          count += Number(insert.run(randomUUID(), session.id, key, c.user.slice(0, 32), c.text.slice(0, 300), commentAt).changes)
        }
        if (overflow) {
          this.db.prepare('UPDATE analysis_sessions SET gaps=gaps+1,last_gap=? WHERE id=?').run('评论更新过快，采集缓冲发生溢出，部分评论未采集到。', session.id)
          this.session = this.db.prepare('SELECT * FROM analysis_sessions WHERE id=?').get(session.id)
        }
        this.db.exec('COMMIT')
      } catch (error) { this.db.exec('ROLLBACK'); throw error }
      for (const [key, item] of this.fallbackSeen) if (at - item.at > 15000) this.fallbackSeen.delete(key)
      for (const [key, item] of this.prevGenerationSeen) if (at - item.at > 60000) this.prevGenerationSeen.delete(key)
      this.storageError = ''
      if (count || overflow) this.touch()
      this.schedule()
    } catch { this.storageError = '评论分析记录保存失败，请检查数据目录的可写权限和剩余空间。'; this.touch() }
  }
  markGap(message) {
    if (!this.session || this.activeSessionId !== this.session.id || !this.config().enabled || this.lastGap) return
    this.lastGap = message
    this.db.prepare('UPDATE analysis_sessions SET gaps=gaps+1,last_gap=? WHERE id=?').run(message, this.session.id)
    this.session = this.db.prepare('SELECT * FROM analysis_sessions WHERE id=?').get(this.session.id)
    this.touch()
  }
  resumed() { this.lastGap = '' }
  configure() {
    this.requestController?.abort()
    clearTimeout(this.timer); this.timer = null; this.timerDue = 0
    this.deferStartedAt = 0
    this.error = ''
    this.touch(); this.schedule()
  }
  schedule(requestedDelay = 2000) {
    if (this.closed || this.running || !this.db || !this.config().enabled || !this.config().key) return
    const now = this.clock()
    const stats = this.db.prepare("SELECT COUNT(*) total, SUM(CASE WHEN next_attempt<=? THEN 1 ELSE 0 END) ready, MIN(CASE WHEN next_attempt>? THEN next_attempt END) next_due FROM analysis_comments WHERE status='pending'").get(now, now)
    if (!stats || !stats.total) {
      clearTimeout(this.timer); this.timer = null; this.timerDue = 0
      return
    }
    const ready = Number(stats.ready || 0)
    const delay = ready >= 10 ? 0 : ready > 0 ? requestedDelay : Math.max(200, Number(stats.next_due) - now)
    const due = now + delay
    if (this.timer && delay > 0 && this.timerDue <= due) return
    clearTimeout(this.timer)
    this.timerDue = due
    this.timer = setTimeout(() => {
      this.timer = null; this.timerDue = 0
      if (this.closed || this.running || !this.config().enabled || !this.config().key) return
      if (this.shouldDefer?.()) {
        const current = this.clock()
        if (!this.deferStartedAt) this.deferStartedAt = current
        if (current - this.deferStartedAt < 3000) { this.schedule(500); return }
      }
      this.deferStartedAt = 0
      this.running = this.drain().catch(() => {
        this.storageError = '评论分析队列暂不可用，请检查数据目录。'; this.touch()
      }).finally(() => { this.running = null; this.schedule() })
    }, delay)
    this.timer.unref?.()
  }
  async drain() {
    const config = this.config()
    if (this.closed || !config.enabled || !config.key) return
    const batch = this.db.prepare("SELECT * FROM analysis_comments WHERE status='pending' AND next_attempt<=? ORDER BY (session_id=?) DESC, at, rowid LIMIT 10").all(this.clock(), this.session?.id || '')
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
    return { session, params: [id, window === '5m' ? this.clock() - ALERT_WINDOW_MS : 0], where: 'session_id=? AND at>=?' }
  }
  summary(options = {}) {
    const { session, where, params } = this.queryScope(options)
    const counts = {
      total: 0, done: 0, pending: 0, analyzing: 0, retrying: 0, failed: 0,
      positive: 0, negative: 0, neutral: 0, mixed: 0, unknown: 0,
      high: 0, medium: 0, low: 0, purchase_total: 0, unviewed_high: 0,
    }
    const groups = this.db.prepare(`SELECT status,attempts,sentiment,purchase_intent,viewed,COUNT(*) n FROM analysis_comments WHERE ${where} GROUP BY status,attempts,sentiment,purchase_intent,viewed`).all(...params)
    for (const row of groups) {
      counts.total += row.n
      if (row.status === 'done') {
        counts.done += row.n
        if (row.sentiment in counts) counts[row.sentiment] += row.n
        if (row.purchase_intent === 'high') { counts.high += row.n; counts.purchase_total += row.n; if (!row.viewed) counts.unviewed_high += row.n }
        else if (row.purchase_intent === 'medium') { counts.medium += row.n; counts.purchase_total += row.n }
        else if (row.purchase_intent === 'low') { counts.low += row.n; counts.purchase_total += row.n }
      } else if (row.status === 'failed') {
        counts.failed += row.n
      } else {
        counts.pending += row.n
        if (row.status === 'analyzing') counts.analyzing += row.n
        if (row.status === 'pending' && row.attempts > 0) counts.retrying += row.n
      }
    }
    const tags = this.db.prepare(`SELECT j.value tag,COUNT(*) count FROM analysis_comments c,json_each(c.tags) j WHERE ${where} AND status='done' GROUP BY j.value ORDER BY count DESC`).all(...params)
    const negative_issues = this.db.prepare(`SELECT j.value tag,COUNT(*) count,COUNT(DISTINCT c.user) nicknames FROM analysis_comments c,json_each(c.tags) j
      WHERE ${where} AND status='done' AND sentiment IN ('negative','mixed') AND j.value IN (${NEGATIVE_TAG_SQL})
      GROUP BY j.value ORDER BY count DESC, nicknames DESC`).all(...params)
    const denominator = counts.done - counts.unknown
    return {
      session, counts, tags, negative_issues, top_negative_issue: negative_issues[0] || null, denominator,
      percentages: Object.fromEntries(Object.keys(ANALYSIS_SENTIMENTS).filter(key => key !== 'unknown').map(key => [key, denominator ? Math.round(counts[key] / denominator * 100) : 0])),
    }
  }
  alerts(sessionId = this.session?.id) {
    const id = sessionId || ''
    if (!id) return []
    const now = this.clock()
    const since = now - ALERT_WINDOW_MS
    const doneRow = this.db.prepare("SELECT COUNT(*) n FROM analysis_comments WHERE session_id=? AND at>=? AND status='done'").get(id, since)
    const total5m = Number(doneRow?.n || 0)
    const rows = this.db.prepare(`SELECT j.value tag,COUNT(*) count,COUNT(DISTINCT c.user) nicknames FROM analysis_comments c,json_each(c.tags) j
      WHERE session_id=? AND at>=? AND status='done' AND sentiment IN ('negative','mixed') AND j.value IN (${NEGATIVE_TAG_SQL})
      GROUP BY j.value ORDER BY count DESC, nicknames DESC`).all(id, since)
    for (const [key, until] of this.alertCooldowns) if (until <= now) this.alertCooldowns.delete(key)
    return rows
      .filter(row => row.count >= ALERT_MIN_COUNT && row.nicknames >= ALERT_MIN_NICKNAMES
        && (total5m === 0 || row.count / total5m >= ALERT_MIN_RATIO)
        && (this.alertCooldowns.get(`${id}:${row.tag}`) || 0) <= now)
      .map(row => ({ ...row, percent: total5m ? Math.round(row.count / total5m * 100) : 0, total_5m: total5m }))
  }
  acknowledgeAlert(tag, sessionId = this.session?.id) {
    if (!NEGATIVE_TAGS.includes(tag)) throw new Error('无效的负面提醒标签。')
    const id = sessionId || this.session?.id || ''
    if (!id) throw new Error('分析场次不存在。')
    this.alertCooldowns.set(`${id}:${tag}`, this.clock() + ALERT_COOLDOWN_MS)
    this.touch()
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
    else if (filter === 'negative_or_mixed') clause += " AND status='done' AND sentiment IN ('negative','mixed')"
    else if (filter === 'purchase') clause += " AND status='done' AND purchase_intent IN ('high','medium','low')"
    else if (filter === 'high_intent') clause += " AND status='done' AND purchase_intent='high'"
    else if (filter === 'unviewed_high') clause += " AND status='done' AND purchase_intent='high' AND viewed=0"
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
  markAllViewed(sessionId = this.session?.id) {
    const id = sessionId || this.session?.id || ''
    if (!id) return 0
    const changes = Number(this.db.prepare("UPDATE analysis_comments SET viewed=1 WHERE session_id=? AND status='done' AND purchase_intent='high' AND viewed=0").run(id).changes)
    if (changes) this.touch()
    return changes
  }
  retry(id) {
    if (!this.db.prepare("UPDATE analysis_comments SET status='pending',attempts=0,next_attempt=0,error='',manual=0 WHERE id=? AND status='failed'").run(id).changes) throw new Error('仅分析失败的评论可重试。')
    this.touch(); this.schedule(0)
  }
  retryFailed(sessionId = this.session?.id) {
    const id = sessionId || this.session?.id || ''
    const result = id
      ? this.db.prepare("UPDATE analysis_comments SET status='pending',attempts=0,next_attempt=0,error='',manual=0 WHERE session_id=? AND status='failed'").run(id)
      : this.db.prepare("UPDATE analysis_comments SET status='pending',attempts=0,next_attempt=0,error='',manual=0 WHERE status='failed'").run()
    const changes = Number(result.changes)
    if (changes) { this.touch(); this.schedule(0) }
    return changes
  }
  async close() {
    this.closed = true; clearTimeout(this.timer); this.timer = null; this.timerDue = 0; this.requestController?.abort()
    await this.running
    this.db?.close()
  }
}
