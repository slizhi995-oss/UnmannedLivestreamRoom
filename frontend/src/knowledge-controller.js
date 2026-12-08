export function createKnowledgeController({ apiPost, renderRuntimeState, encodeBufferToBase64 }) {
  const $ = id => document.getElementById(id)
  let pending = false, renderKey = ''
  function render(state) {
    const knowledge = state.knowledge || { documents: [], total_chunks: 0 }
    const key = JSON.stringify(knowledge)
    $('knowledgeCount').textContent = `${knowledge.documents.length} 份文档 · ${knowledge.total_chunks} 个片段`
    $('knowledgeModelStatus').textContent = state.ai_connected ? 'AI 模型已连接；评论回复前会先检索话术区勾选的文档，再依据检索内容回答。' : '尚未配置 AI 模型。可以先上传文档；使用 AI 生成话术或回答需在 Admin 后台配置模型。'
    $('knowledgeUpload').disabled = pending || !!(state.runtime?.jobs || state.runtime?.starting || state.runtime?.running)
    if (key === renderKey) return
    renderKey = key
    const root = $('knowledgeDocuments'); root.replaceChildren()
    if (!knowledge.documents.length) { const p = document.createElement('p'); p.className = 'empty-state'; p.textContent = '暂无文档，请上传商品资料。'; root.append(p) }
    for (const doc of knowledge.documents) {
      const row = document.createElement('div'); row.className = 'knowledge-document'
      const info = document.createElement('div'), name = document.createElement('strong'), detail = document.createElement('p')
      name.textContent = doc.filename; detail.className = 'hint-line'
      detail.textContent = `${(doc.bytes / 1024).toFixed(1)} KB · ${doc.characters} 字 · ${doc.chunks} 个片段 · 已就绪`
      info.append(name, detail)
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn btn-ghost btn-sm danger-text'; remove.textContent = '删除'; remove.setAttribute('aria-label', `删除 ${doc.filename}`)
      remove.onclick = async () => {
        remove.disabled = true
        try { renderRuntimeState((await apiPost('/api/knowledge/delete', { id: doc.id })).state) }
        catch (error) { $('knowledgeUploadStatus').textContent = error.message; remove.disabled = false }
      }
      row.append(info, remove); root.append(row)
    }
  }
  function wire() {
    $('knowledgeFiles').onchange = () => {
      const files = Array.from($('knowledgeFiles').files || [])
      $('knowledgeSelected').textContent = files.length ? `已选择 ${files.length} 份文档：${files.map(file => file.name).join('、')}` : '支持 Word、PDF 和 Markdown，可多选'
    }
    $('knowledgeUpload').onclick = async () => {
      const files = Array.from($('knowledgeFiles').files || [])
      if (!files.length) { $('knowledgeUploadStatus').textContent = '请先选择文档。'; return }
      if (pending) return
      pending = true; $('knowledgeUpload').disabled = true
      let succeeded = 0; const errors = []
      try {
        for (const file of files) {
          $('knowledgeUploadStatus').textContent = `正在解析 ${file.name}…`
          try {
            if (file.size > 10 * 1024 * 1024) throw new Error('文件超过 10 MB')
            const result = await apiPost('/api/knowledge/upload', { filename: file.name, content_base64: encodeBufferToBase64(await file.arrayBuffer()) })
            renderRuntimeState(result.state); succeeded++
          } catch (error) {
            errors.push(`${file.name}：${error.message}`)
            if (error.message.includes('操作已取消')) break
          }
        }
        $('knowledgeFiles').value = ''
        $('knowledgeSelected').textContent = '支持 Word、PDF 和 Markdown，可多选'
        $('knowledgeUploadStatus').textContent = `已入库 ${succeeded} 份文档。${errors.join('；')}`
      } finally { pending = false; $('knowledgeUpload').disabled = false }
    }
  }
  return { render, wire }
}
