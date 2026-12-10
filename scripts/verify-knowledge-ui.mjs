import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'
import { FakeRoom } from './fixtures/fake-room.mjs'

const directory = await mkdtemp(join(tmpdir(), 'knowledge-ui-'))
process.env.LIVE_ASSISTANT_DATA = directory
const requests = []
const model = createServer(async (req, res) => {
  const parts = []; for await (const part of req) parts.push(part)
  requests.push(JSON.parse(Buffer.concat(parts)))
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ answer: '杯盖需拆下清洗，水温不超过40度。' }) } }] }))
})
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
const controller = await new AssistantController({ protect: async () => '' }, new FakeRoom()).initialize({ hotkey: false })
controller.product.name = '随行杯'
controller.settings.base_url = `http://127.0.0.1:${model.address().port}/v1`; controller.settings.model = 'test'
const app = await createAssistantServer({ controller, port: 0 })
const browser = await chromium.launch({ headless: true })
const errors = [], output = 'artifacts/knowledge-ui'
await mkdir(output, { recursive: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.url)
  await page.waitForFunction(() => document.getElementById('inpProdPoints')?.value)
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  // Uploading or receiving SSE must preserve other unsaved forms.
  await page.locator('[data-tab="product"]').click()
  await page.locator('#inpProdPoints').fill('尚未保存的新播报稿')
  await page.locator('[data-tab="knowledge"]').click()
  assert.equal(await page.locator('#knowledgeQuestion, #knowledgeSearch, #knowledgeAsk, #knowledgeSources, #knowledgeAnswer').count(), 0)
  await page.locator('#knowledgeFiles').setInputFiles({ name: '清洗指南.md', mimeType: 'text/markdown', buffer: Buffer.from('# 随行杯\n杯盖需拆下清洗，水温不超过40度。\n<script>window.KB_XSS = true</script>') })
  await page.locator('#knowledgeUpload').click()
  await page.waitForFunction(() => document.getElementById('knowledgeUploadStatus').textContent.includes('已入库 1'))
  assert.match(await page.locator('#knowledgeDocuments').textContent(), /清洗指南.md/)
  assert.equal(await page.locator('#inpProdPoints').inputValue(), '尚未保存的新播报稿')
  assert.equal(await page.evaluate(() => window.KB_XSS), undefined)
  await page.screenshot({ path: `${output}/desktop.png`, fullPage: true })
  await page.reload()
  await page.waitForFunction(() => document.getElementById('inpProdPoints')?.value)
  await page.locator('#workspacePage').waitFor({ state: 'visible' }); await page.locator('[data-tab="knowledge"]').click()
  assert.match(await page.locator('#knowledgeDocuments').textContent(), /清洗指南.md/)
  // Failed files must not replace successfully indexed documents.
  await page.locator('#knowledgeFiles').setInputFiles({ name: '损坏.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') })
  await page.locator('#knowledgeUpload').click()
  await page.waitForFunction(() => document.getElementById('knowledgeUploadStatus').textContent.includes('解析失败'))
  assert.equal(controller.knowledge.state().documents.length, 1)
  // Mobile layout remains usable without horizontal page overflow.
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: `${output}/mobile.png`, fullPage: true })
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true)
  await page.getByRole('button', { name: '删除 清洗指南.md', exact: true }).click()
  await page.waitForFunction(() => document.getElementById('knowledgeDocuments').textContent.includes('暂无文档'))
  assert.deepEqual(errors, [])
  const report = { upload: 'passed', retrievalCardRemoved: 'passed', persistence: 'passed', deletion: 'passed', failedUploadPreservesDocuments: 'passed', unsavedForms: 'preserved', untrustedMarkup: 'escaped', mobile: 'passed', modelRequests: requests.length, errors }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser.close(); await app.close(); model.closeAllConnections(); await new Promise(resolve => model.close(resolve))
  await rm(directory, { recursive: true, force: true })
}
