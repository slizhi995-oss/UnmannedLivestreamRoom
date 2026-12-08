import defaults from './defaults.json' with { type: 'json' }
import { validatePersona } from '../../shared/host-personas.mjs'
export const DEFAULT_PRODUCT = defaults.DEFAULT_PRODUCT
export const DEFAULT_SETTINGS = defaults.DEFAULT_SETTINGS
export const normalize = value => String(value).normalize('NFKC').replace(/\s+/gu, '').toLowerCase()
export const ownNames = value => String(value).split(/[\n,，]/).map(n => normalize(n).replaceAll('_', '')).filter(Boolean)
export const cleanOcrLine = value => String(value).normalize('NFKC').trim().replace(/([\u3400-\u9fff])\s+(?=[\u3400-\u9fff])/gu, '$1')

import { liveRoomUrl } from './room-links.js'
export { liveRoomUrl }

const systemNames = new Set(['系统', '系统消息', '直播公告', '提示', '公告', 'cpu', 'gpu', '内存', '码率', '码', '码莹', '码蛮', '码萃', '码函', '帧率', '推流帧率', '实时码率', '延迟', '迟', '零迟', '苓迟', '说点什么'])
const arrivals = new Set(['来了', '进入直播间', '进入了直播间', '加入直播间', '加入了直播间', '点赞了直播间'])
export function parseComments(lines, names = '') {
  const own = new Set(ownNames(names))
  const result = []
  for (const raw of lines) {
    const line = cleanOcrLine(raw)
    let match = line.match(/^(.{1,32}?)\s*[:：]\s*(.{1,300})$/u)
    if (!match) {
      match = line.match(/^([A-Za-z0-9_ .-]{2,32})\s*([\u3400-\u9fff].{0,299})$/u)
      if (!match || !/[A-Za-z]/.test(match[1]) || !/[\d_]/.test(match[1])) continue
    }
    const [, u, t] = match, user = u.trim(), text = t.trim()
    if (!user || !text || own.has(normalize(user).replaceAll('_', ''))) continue
    if (arrivals.has(normalize(text).replace(/[!！。.]+$/, ''))) continue
    if (/^\d+$/u.test(user) || systemNames.has(normalize(user))) continue
    if (/(?:cpu|gpu)\s*:\s*[\d.]+\s*%/i.test(line)) continue
    if (/^[\d.]+\s*(?:%|[/\\、]+|[km]?b(?:it)?(?:ps|\/s)|fps)\s*$/i.test(text)) continue
    if (/^[\d.\s]+(?:m[s5]|毫秒|[km]?[b庙底席]?\s*[/\\]\s*s|fps|%)$/i.test(text)) continue
    if (/^(?:码|帧|推流|延|零迟|苓迟)/u.test(normalize(user)) && /^[\d.\s]+/.test(text)) continue
    result.push({ user, text })
  }
  return result
}

export function textMatches(expected, observed) {
  const clean = s => normalize(s).replace(/[^\p{L}\p{N}_]/gu, '')
  const a = [...clean(expected)], b = [...clean(observed)]
  if (!a.length || !b.length) return false
  const required = Math.min(12, Math.max(4, Math.ceil(a.length * .7)), a.length)
  let previous = new Uint32Array(b.length + 1)
  for (const char of a) {
    const next = new Uint32Array(b.length + 1)
    for (let j = 0; j < b.length; j++) if (char === b[j]) {
      next[j + 1] = previous[j] + 1
      if (next[j + 1] >= required) return true
    }
    previous = next
  }
  return false
}

export function replyOccurrences(lines, answer, names) {
  const own = new Set(ownNames(names))
  let count = 0
  lines.forEach((line, index) => {
    const [comment] = parseComments([line])
    if (!comment || !own.has(normalize(comment.user).replaceAll('_', ''))) return
    let body = comment.text
    for (const continuation of lines.slice(index + 1, index + 4)) {
      if (parseComments([continuation]).length) break
      body += cleanOcrLine(continuation)
    }
    if (textMatches(answer, body)) count++
  })
  return count
}

export function commentCaptureRegion(region, target) {
  if (!region || !target?.rect) return region
  const [x, y, w, h] = region, [left, top, right, bottom] = target.rect
  const nx = Math.max(x, left), ny = Math.max(y, top)
  const width = Math.min(x + w, right) - nx, height = Math.min(y + h, bottom, target.y - 25) - ny
  if (width < 40 || height < 30) throw new Error('评论选区与输入框不在同一位置，请重新框选评论列表。')
  return [nx, ny, width, height]
}

export class CommentTracker {
  constructor({ ttl = 90, capacity = 1000, clock = () => performance.now() / 1000, replyExisting = false } = {}) {
    Object.assign(this, { ttl, capacity, clock, primed: replyExisting, seen: new Map(), ownReplies: new Map() })
  }
  rememberReply(text) { this.ownReplies.set(normalize(text), this.clock()) }
  observe(comments) {
    const now = this.clock(), result = []
    for (const cache of [this.seen, this.ownReplies]) for (const [key, stamp] of cache) if (now - stamp >= this.ttl) cache.delete(key)
    for (const comment of comments) {
      const key = comment.id ? `id:${comment.id}` : JSON.stringify([normalize(comment.user), normalize(comment.text)])
      if (!this.seen.has(key) && !this.ownReplies.has(normalize(comment.text)) && this.primed) result.push(comment)
      this.seen.delete(key); this.seen.set(key, now)
    }
    for (const cache of [this.seen, this.ownReplies]) while (cache.size > this.capacity) cache.delete(cache.keys().next().value)
    this.primed = true
    return result
  }
}

export function validateProduct(product, { requireScript = true } = {}) {
  if (!product.name?.trim() || !product.price?.trim()) throw new Error('请填写商品名称和售价。')
  if (requireScript && !product.points?.trim()) throw new Error('请至少填写一段播报稿，或点击“AI 生成话术”。')
  for (const line of (product.faq || '').split(/\r?\n/)) {
    const i = line.indexOf('|')
    if (line.trim() && (i < 1 || !line.slice(0, i).trim() || !line.slice(i + 1).trim())) throw new Error('常见问答每行使用：关键词|回复内容。')
  }
}
export function validateSettings(s, live = false) {
  validatePersona(s)
  if (!['desktop', 'tablet'].includes(s.work_mode)) throw new Error('请选择电脑开播或平板开播模式。')
  for (const key of ['reply_audio', 'comment_replies_enabled', 'text_replies_enabled', 'broadcast_enabled', 'reply_existing', 'reply_mention']) if (typeof s[key] !== 'boolean') throw new Error(`${key} 设置无效。`)
  const limits = { poll_seconds: [2, 60], reply_seconds: [5, 600], speech_seconds: [0, 3600], comment_ttl: [30, 3600], max_reply: [20, 200], speech_rate: [-10, 10], clone_speed: [.5, 2] }
  for (const [key, [low, high]] of Object.entries(limits)) if (typeof s[key] !== 'number' || !Number.isFinite(s[key]) || s[key] < low || s[key] > high) throw new Error(`${key} 应介于 ${low} 和 ${high} 之间。`)
  if (s.region && (!Array.isArray(s.region) || s.region.length !== 4 || !s.region.every(Number.isFinite) || s.region[2] < 40 || s.region[3] < 30)) throw new Error('评论区域太小，请重新框选。')
  if (live && !s.room_url?.trim()) throw new Error('请先填写直播间链接。')
}

export function localAnswer(p, question) {
  const q = normalize(question)
  if (['你是真人', '你是ai', '人工智能', '机器人吗'].some(x => q.includes(x))) return '我是AI直播助理，负责商品讲解和常见问题解答。'
  const groups = [
    [['多少钱', '好多钱', '价格', '几块', '售价'], p.price],
    [['怎么买', '怎么拍', '哪里买'], '请在直播间商品栏选择这款商品下单。'],
    [['几层', '多少层', '多少抽', '几抽', '规格', '尺寸', '多大', '几张'], p.spec || '这款的具体规格暂未录入，请查看商品详情。'],
    [['退货', '退款', '售后', '破损', '质量问题', '无理由', '运费险'], p.aftersales || '请在订单页查看售后服务，或联系店铺客服。'],
    [['包邮', '邮费', '运费', '发货', '到货', '快递', '配送'], p.shipping || '运费和发货时间请查看商品详情及结算页。'],
    [['材质', '木浆', '竹浆', '原料', '荧光', '婴儿', '宝宝', '食品级'], p.material || '原料和适用范围暂未核实，请查看商品包装及详情说明。'],
    [['什么牌', '哪个牌', '品牌'], p.brand || p.name],
  ]
  if (/^(?:请问|问下|这个|这款|这个纸|这款纸|这包|一包|这|纸巾|抽纸)*(?:多少|多钱|几元|啥价|什么价|怎么卖|咋卖|怎么个价)(?:钱|元|块|一包|每包|啊|呀|呢|吗|嘛|[?？!！。])*$/u.test(q)) return groups[0][1]
  for (const [keywords, answer] of groups) if (keywords.some(k => q.includes(k))) return answer
  for (const line of (p.faq || '').split(/\r?\n/)) {
    const i = line.indexOf('|'), keyword = normalize(line.slice(0, i))
    if (i > 0 && keyword && q.includes(keyword)) return line.slice(i + 1).trim()
  }
  return ''
}
export const broadcastSegments = product => product.points.split(/\r?\n/).map(x => x.trim()).filter(Boolean)
export function trimReply(value, limit = 80) {
  value = String(value).replace(/\s+/gu, ' ').trim()
  return [...value].length <= limit ? value : '这项说明较长，请查看商品详情或联系店铺客服确认。'
}
