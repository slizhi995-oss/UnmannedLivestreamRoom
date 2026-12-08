import { parentPort, workerData } from 'node:worker_threads'

// Parsing stays off the HTTP thread and can be cancelled or timed out.
const MAX_TEXT = 500_000
try {
  const buffer = Buffer.from(workerData.buffer)
  let sections = []
  if (workerData.extension === '.md' || workerData.extension === '.markdown') {
    let text
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer) }
    catch { throw new Error('Markdown 请使用 UTF-8 编码保存后上传。') }
    sections = [{ text }]
  } else if (workerData.extension === '.docx') {
    const { default: mammoth } = await import('mammoth')
    sections = [{ text: (await mammoth.extractRawText({ buffer })).value }]
  } else if (workerData.extension === '.doc') {
    const { default: WordExtractor } = await import('word-extractor')
    sections = [{ text: (await new WordExtractor().extract(buffer)).getBody() }]
  } else {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const task = getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useSystemFonts: true, verbosity: 0 })
    try {
      const pdf = await task.promise
      if (pdf.numPages > 500) throw new Error('PDF 最多支持 500 页，请拆分后上传。')
      let total = 0
      for (let page = 1; page <= pdf.numPages; page++) {
        const item = await pdf.getPage(page)
        const content = await item.getTextContent()
        const text = content.items.map(part => part.str ? part.str + (part.hasEOL ? '\n' : ' ') : '').join('')
        total += text.length
        if (total > MAX_TEXT) throw new Error('文档正文超过 50 万字，请拆分后上传。')
        sections.push({ page, text }); item.cleanup()
      }
    } finally { await task.destroy() }
  }
  if (sections.reduce((sum, s) => sum + s.text.length, 0) > MAX_TEXT) throw new Error('文档正文超过 50 万字，请拆分后上传。')
  parentPort.postMessage({ sections })
} catch (error) {
  const message = error.name === 'PasswordException' ? 'PDF 已加密，请解除密码后上传。' : error.name === 'InvalidPDFException' ? 'PDF 文件无效或已损坏，请重新导出后上传。' : error.message
  parentPort.postMessage({ error: message })
}
