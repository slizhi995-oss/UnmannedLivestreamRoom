import { Worker } from 'node:worker_threads'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024
const extensions = new Set(['.doc', '.docx', '.pdf', '.md', '.markdown'])
const clean = text => text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/(\p{Script=Han})[\t ]+(?=\p{Script=Han})/gu, '$1').trim()
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const stopWords = new Set(['这个', '这款', '商品', '请问', '一下', '多少', '什么', '怎么', '可以', '是否', '你们', '我们', '一个', '还有', '有没有', '请', '我', '的', '了', '吗', '呢', '啊', '是', '有', '能'])
function terms(text) {
  const normalized = text.normalize('NFKC').toLowerCase()
  const result = []
  for (const { segment, isWordLike } of segmenter.segment(normalized)) {
    if (!isWordLike || stopWords.has(segment)) continue
    if (/\p{Script=Han}/u.test(segment) && segment.length > 2) {
      for (let i = 0; i < segment.length - 1; i++) result.push(segment.slice(i, i + 2))
    }
    result.push(segment)
  }
  return result
}
export function chunkSections(sections) {
  const chunks = []
  for (const section of sections) {
    const text = clean(section.text)
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + 900, text.length)
      if (end < text.length) {
        const boundary = Math.max(text.lastIndexOf('\n', end - 1), text.lastIndexOf('。', end - 1))
        if (boundary > start + 450) end = boundary + 1
      }
      const value = text.slice(start, end).trim()
      if (value) chunks.push({ index: chunks.length + 1, page: section.page || null, text: value })
      if (end === text.length) break
      start = end - 120
    }
  }
  return chunks
}
function parseDocument(buffer, extension, signal) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./document-parser.js', import.meta.url), { workerData: { buffer, extension }, resourceLimits: { maxOldGenerationSizeMb: 256 } })
    let finished = false
    const finish = (error, value) => {
      if (finished) return
      finished = true; clearTimeout(timer); signal?.removeEventListener('abort', abort)
      void worker.terminate()
      error ? reject(error) : resolve(value)
    }
    const abort = () => finish(signal.reason || new DOMException('操作已取消。', 'AbortError'))
    const timer = setTimeout(() => finish(new Error('文档解析超时，请拆分文档后重试。')), 30000)
    signal?.addEventListener('abort', abort, { once: true })
    worker.once('message', result => finish(result.error ? new Error('文档解析失败：' + result.error) : null, result.sections))
    worker.once('error', () => finish(new Error('文档无法解析，请确认文件格式正确且未损坏。')))
    worker.once('exit', () => { if (!finished) finish(new Error('文档解析进程已退出，请检查文件。')) })
  })
}

export class KnowledgeBase {
  constructor(directory) { this.directory = join(directory, 'knowledge'); this.documents = []; this.queue = Promise.resolve(); this.index = [] }
  async initialize() {
    try {
      const stored = JSON.parse(await readFile(join(this.directory, 'documents.json'), 'utf8'))
      if (stored.version !== 1 || !Array.isArray(stored.documents)) throw new Error('知识库文件格式不正确。')
      this.documents = stored.documents
    } catch (error) { if (error.code !== 'ENOENT') throw error }
    this.reindex(); return this
  }
  state() {
    return { documents: this.documents.map(({ chunks, hash, ...doc }) => ({ ...doc, chunks: chunks.length })), total_chunks: this.index.length }
  }
  getDocumentsByIds(ids = []) {
    const idSet = new Set(Array.isArray(ids) ? ids.map(String) : [])
    if (!idSet.size) return []
    return this.documents
      .filter(doc => idSet.has(doc.id))
      .map(doc => ({
        id: doc.id,
        filename: doc.filename,
        text: doc.chunks.map(c => c.text).join('\n'),
      }))
  }
  reindex() {
    this.index = this.documents.flatMap(doc => doc.chunks.map(chunk => {
      const tokens = terms(chunk.text), counts = new Map()
      for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1)
      return { doc, chunk, counts, length: tokens.length }
    }))
    this.frequencies = new Map()
    for (const entry of this.index) for (const token of entry.counts.keys()) this.frequencies.set(token, (this.frequencies.get(token) || 0) + 1)
    this.averageLength = this.index.reduce((sum, x) => sum + x.length, 0) / (this.index.length || 1)
  }
  mutate(fn) {
    const task = this.queue.then(async () => {
      const next = fn(this.documents)
      await mkdir(this.directory, { recursive: true })
      const path = join(this.directory, 'documents.json'), temp = path + '.tmp'
      await writeFile(temp, JSON.stringify({ version: 1, documents: next }), { mode: 0o600 })
      await rename(temp, path)
      this.documents = next; this.reindex()
    })
    this.queue = task.catch(() => {}); return task
  }
  async upload(body, signal) {
    const filename = basename(String(body.filename || '').replaceAll('\\', '/')).replace(/[\u0000-\u001f]/g, '').trim()
    const extension = extname(filename).toLowerCase()
    if (!extensions.has(extension)) throw new Error('请选择 Word（.doc/.docx）、PDF 或 Markdown（.md/.markdown）文档。')
    if (filename.length > 200) throw new Error('文件名请控制在 200 字以内。')
    const encoded = body.content_base64
    if (typeof encoded !== 'string' || !encoded.length || encoded.length > Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4 || encoded.length % 4 || /[^A-Za-z0-9+/=]/.test(encoded)) throw new Error('文档内容无效或超过 10 MB。')
    const buffer = Buffer.from(encoded, 'base64')
    if (!buffer.length || buffer.length > MAX_DOCUMENT_BYTES || buffer.toString('base64') !== encoded) throw new Error('文档内容无效或超过 10 MB。')
    const hash = createHash('sha256').update(buffer).digest('hex')
    const sections = await parseDocument(buffer, extension, signal)
    signal?.throwIfAborted()
    const chunks = chunkSections(sections)
    if (!chunks.length || !chunks.some(c => /[\p{L}\p{N}]/u.test(c.text))) throw new Error('未提取到可检索正文。扫描版 PDF 或图片文档请先进行 OCR 文字识别。')
    const document = { id: randomUUID(), filename, format: extension.slice(1), bytes: buffer.length, characters: sections.reduce((sum, s) => sum + s.text.trim().length, 0), uploaded_at: new Date().toISOString(), hash, chunks }
    await this.mutate(docs => {
      signal?.throwIfAborted()
      if (docs.some(d => d.hash === hash)) throw new Error('该文档内容已在知识库中，无需重复上传。')
      if (docs.length >= 50 || docs.reduce((sum, d) => sum + d.characters, document.characters) > 5_000_000) throw new Error('知识库已达到容量上限（50 份或 500 万字），请先删除旧文档。')
      return [...docs, document]
    })
    return this.state().documents.find(d => d.id === document.id)
  }
  async remove(id) {
    await this.mutate(docs => {
      if (!docs.some(d => d.id === id)) throw new Error('文档不存在或已删除。')
      return docs.filter(d => d.id !== id)
    })
  }
  search(question, limit = 5, documentIds) {
    const selected = Array.isArray(documentIds) ? new Set(documentIds) : null
    const entries = selected ? this.index.filter(entry => selected.has(entry.doc.id)) : this.index
    const text = String(question).slice(0, 300)
    const hints = []
    if (/多少钱|多钱|价格|售价|几元|几块|怎么卖|啥价/.test(text)) hints.push('价格 售价 单价 元')
    if (/包邮|邮费|运费|发货|到货|快递|配送/.test(text)) hints.push('运费 发货 配送 包邮')
    if (/规格|尺寸|多大|多长|几支|多少支/.test(text)) hints.push('规格 尺寸 长度 数量')
    const query = [...new Set(terms([text, ...hints].join(' ')))]
    const ranked = entries.map(entry => {
      let score = 0, matches = 0
      for (const token of query) {
        const count = entry.counts.get(token) || 0
        if (!count) continue
        matches++
        const df = this.frequencies.get(token)
        score += Math.log(1 + (this.index.length - df + .5) / (df + .5)) * count * 2.2 / (count + 1.2 * (.25 + .75 * entry.length / (this.averageLength || 1)))
      }
      return { entry, score: query.length ? score * matches / query.length : 0 }
    }).filter(x => x.score > 0).sort((a, b) => b.score - a.score)
    // Short comments such as “多少钱” need the selected product's context too.
    if (selected) {
      const used = new Set(ranked.map(item => item.entry))
      for (const id of selected) {
        const entry = entries.find(item => item.doc.id === id && !used.has(item))
        if (entry) { ranked.push({ entry, score: 0 }); used.add(entry) }
      }
    }
    return ranked.slice(0, limit).map(({ entry, score }) => ({
      document_id: entry.doc.id, filename: entry.doc.filename, chunk: entry.chunk.index, page: entry.chunk.page, text: entry.chunk.text, score: Number(score.toFixed(4)),
    }))
  }
}
