import { Button } from './ui/button'
import { Input } from './ui/input'
import { Label } from './ui/label'
import { Card } from './ui/card'

export function KnowledgePanel() {
  return <section className="tab-panel" id="tab-knowledge">
    <div className="page-head"><div><h1>商家知识库</h1><p className="page-desc">上传商品说明、使用指南或售后政策，AI 回复评论前自动检索相关内容。</p></div></div>
    <Card className="card">
      <div className="card-header"><h2>上传文档</h2><span className="badge badge-info" id="knowledgeCount">0 份文档</span></div>
      <div className="upload-zone"><div className="upload-zone-row"><Label className="btn btn-outline upload-label" htmlFor="knowledgeFiles">选择文档</Label><Input type="file" id="knowledgeFiles" accept=".doc,.docx,.pdf,.md,.markdown" multiple hidden /><span className="hint-inline" id="knowledgeSelected">支持 Word、PDF 和 Markdown，可多选</span></div></div>
      <p className="hint-line">每份不超过 10 MB，最多 50 份。支持 .doc / .docx / .pdf / .md / .markdown；扫描版 PDF 请先做 OCR。仅上传当前商品相关资料。</p>
      <div className="btn-row"><Button id="knowledgeUpload" className="btn btn-primary" type="button">上传并解析</Button></div>
      <p className="hint-line" id="knowledgeUploadStatus" role="status">文档在本机解析和保存；在话术区勾选后，用于生成话术和评论回复检索。</p>
      <p className="hint-line" id="knowledgeModelStatus" />
    </Card>
    <Card className="card">
      <div className="card-header"><h2>已入库文档</h2></div>
      <div id="knowledgeDocuments" className="knowledge-documents"><p className="empty-state">暂无文档，请上传商品资料。</p></div>
    </Card>
  </section>
}
