import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'
import { FakeRoom } from './fixtures/fake-room.mjs'
import { KnowledgeBase, chunkSections } from '../backend/src/knowledge.js'

const directory = await mkdtemp(join(tmpdir(), 'knowledge-selection-'))
// Price wording must find a later chunk even when the comment has no product name.
const retrieval = new KnowledgeBase(directory)
retrieval.documents = [{ id: 'long-pencil', filename: '铅笔.md', chunks: chunkSections([{ text: '铅笔的使用介绍。'.repeat(150) + '\n售价12元。' }]) }]
retrieval.reindex()
assert.match(retrieval.search('多少钱', 5, ['long-pencil'])[0].text, /售价12元/)
assert.deepEqual(retrieval.search('多少钱', 5, []), [])
process.env.LIVE_ASSISTANT_DATA = directory
const requests = [], spoken = []
let hold = false, arrived, release, failReplies = false
const model = createServer(async (req, res) => {
  const parts = []; for await (const part of req) parts.push(part)
  const payload = JSON.parse(Buffer.concat(parts)); requests.push(payload)
  const script = payload.messages[0].content.includes('话术撰稿助手')
  const input = payload.messages.map(item => item.content).join('\n')
  const pencil = input.includes('铅笔')
  const steel = input.includes('钢笔')
  if (hold) { arrived?.(); await new Promise(resolve => { release = resolve }) }
  const content = script
    ? { segments: [steel ? '我是AI直播助理，今天介绍得力钢笔。' : pencil ? '我是AI直播助理，今天介绍木杆铅笔。' : '我是AI直播助理，今天介绍荧光笔。', steel ? '钢笔售价16元，使用墨囊。' : pencil ? '铅笔售价12元，适合书写。' : '荧光笔售价29元，适合标记。'] }
    : { answer: failReplies ? '' : pencil ? '铅笔售价12元。' : '荧光笔售价29元。' }
  if (!res.destroyed) res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] }))
})
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
const room = new FakeRoom()
const controller = await new AssistantController({ protect: async () => '' }, room).initialize({ hotkey: false })
Object.assign(controller.product, { name: '荧光笔', price: '29元', spec: '荧光标记', faq: '多少钱|荧光笔29元' })
Object.assign(controller.settings, { base_url: `http://127.0.0.1:${model.address().port}/v1`, model: 'test' })
controller.engine.speakerFactory = () => ({
  prepare: async text => ({ play: async (signal, control) => {
    signal.throwIfAborted()
    if (control) return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    spoken.push(text)
  } }),
  speak: async (text, signal) => { signal.throwIfAborted(); spoken.push(text) },
})
const highlight = (await controller.action('/api/knowledge/upload', { filename: '荧光笔.md', content_base64: Buffer.from('# 荧光笔\n荧光笔售价29元，适合标记。').toString('base64') })).document
const pencil = (await controller.action('/api/knowledge/upload', { filename: '铅笔.md', content_base64: Buffer.from('# 木杆铅笔\n铅笔售价12元，适合书写。').toString('base64') })).document
const steel = (await controller.action('/api/knowledge/upload', { filename: '得力钢笔.md', content_base64: Buffer.from('# 得力钢笔\n钢笔售价16元，使用墨囊。').toString('base64') })).document
const app = await createAssistantServer({ controller, port: 0 })
const browser = await chromium.launch({ headless: true })
const errors = []
try {
  const page = await browser.newPage()
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.url)
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  await page.locator('.nav-item[data-tab="product"]').click()
  // This fixture returns one fixed script per product; avoid requesting duplicate groups.
  await page.locator('#inpScriptCount').selectOption('1')
  const highlightBox = page.locator(`input[name="script_knowledge_doc"][value="${highlight.id}"]`)
  const pencilBox = page.locator(`input[name="script_knowledge_doc"][value="${pencil.id}"]`)
  const steelBox = page.locator(`input[name="script_knowledge_doc"][value="${steel.id}"]`)
  await highlightBox.check()
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('inpProdPoints').value.includes('荧光笔'))
  assert.match(requests.at(-1).messages[0].content, /本直播间的AI带货主播/)
  await page.locator('#btnSaveProduct').click()
  await page.waitForFunction(() => document.getElementById('workspacePage').dataset.dirty === 'false')

  // Switching documents must clear both script editors and send only pencil facts.
  // Directly select the new product without manually clearing the previous choice.
  await pencilBox.check()
  assert.equal(await page.locator('#scriptGenerationResult').isVisible(), false)
  assert.equal(await highlightBox.isChecked(), false)
  assert.equal(await page.locator('input[name="script_knowledge_doc"]:checked').count(), 1)
  assert.match(await page.locator('#scriptKnowledgeSelection').textContent(), /铅笔.md/)
  assert.equal(await page.locator('#inpProdPoints').inputValue(), '')
  assert.equal(await page.locator('#inpLiveScript').inputValue(), '')
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('inpProdPoints').value.includes('木杆铅笔'))
  assert.equal(await page.locator('#scriptGenerationResult').isVisible(), true)
  assert.doesNotMatch(await page.locator('#inpProdPoints').inputValue(), /荧光笔/)
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /荧光笔|29元/)
  await page.locator('#btnSaveProduct').click()
  await page.waitForFunction(() => document.getElementById('workspacePage').dataset.dirty === 'false')
  await page.reload(); await page.locator('#workspacePage').waitFor({ state: 'visible' })
  await page.locator('.nav-item[data-tab="product"]').click()
  await page.locator('#inpScriptCount').selectOption('1')
  assert.equal(await pencilBox.isChecked(), true)
  assert.equal(await highlightBox.isChecked(), false)
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'config.json'))).settings.knowledge_doc_ids, [pencil.id])

  // Price and generic questions retrieve selected context, never the legacy price/FAQ.
  for (const question of ['多少钱', '介绍一下']) {
    const result = await controller.action('/api/preview-question', { question })
    assert.equal(result.answer, '铅笔售价12元。')
    assert.ok(result.sources.length)
    assert.ok(result.sources.every(source => source.document_id === pencil.id))
    assert.match(requests.at(-1).messages[0].content, /本直播间的AI带货主播/)
    assert.match(requests.at(-1).messages[0].content, /亲切热情/)
    assert.match(requests.at(-1).messages[0].content, /唯一的商品事实依据/)
    assert.match(requests.at(-1).messages[0].content, /答案正文不要再加昵称、宝贝/)
    assert.doesNotMatch(JSON.stringify(requests.at(-1)), /荧光笔|29元/)
  }
  failReplies = true
  assert.equal((await controller.action('/api/preview-question', { question: '多少钱' })).passed, false)
  failReplies = false
  await assert.rejects(controller.action('/api/generate-script', { knowledge_doc_ids: [pencil.id, 'deleted'] }), /已删除/)
  await assert.rejects(controller.action('/api/generate-script', { knowledge_doc_ids: [highlight.id, pencil.id] }), /只能选择一份/)
  assert.equal(await page.locator('#btnSelectAllDocs, #btnLiveSelectAllDocs').count(), 0)
  // Reproduce the screenshot: the previously selected highlighter is above the
  // scrolled viewport, and choosing the steel pen must still replace it.
  await highlightBox.check()
  await page.locator('#scriptKnowledgeDocList').evaluate(el => { el.scrollTop = el.scrollHeight })
  await steelBox.check()
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('inpProdPoints').value.includes('得力钢笔'))
  assert.equal(await highlightBox.isChecked(), false)
  assert.equal(await pencilBox.isChecked(), false)
  assert.equal(await page.locator('input[name="script_knowledge_doc"]:checked').count(), 1)
  assert.match(await page.locator('#scriptKnowledgeSelection').textContent(), /得力钢笔.md/)
  assert.doesNotMatch(JSON.stringify(requests.at(-1)), /荧光笔|铅笔|29元|12元/)

  // An old generation arriving after a switch cannot refill either editor.
  hold = true
  const began = new Promise(resolve => { arrived = resolve })
  await page.locator('#btnGenerateScript').click(); await began
  await highlightBox.check()
  assert.equal(await pencilBox.isChecked(), false)
  release(); hold = false
  await page.waitForFunction(() => !document.getElementById('btnGenerateScript').disabled)
  assert.equal(await page.locator('#inpProdPoints').inputValue(), '')
  assert.equal(await page.locator('#scriptGenerationResult').isVisible(), false)

  // The running comment engine reads updated scope and aborts in-flight old replies.
  await controller.action('/api/knowledge/select', { knowledge_doc_ids: [highlight.id] })
  controller.product.points = '荧光笔售价29元。'
  controller.settings.poll_seconds = 2
  controller.settings.reply_seconds = 5
  controller.settings.comment_replies_enabled = true
  await controller.action('/api/start', { broadcast_paused: true, settings: { broadcast_enabled: true, reply_audio: true } })
  hold = true
  const replying = new Promise(resolve => { arrived = resolve })
  room.comments = [{ id: 'old', user: '观众甲', text: '多少钱' }]
  await replying
  await controller.action('/api/knowledge/select', { knowledge_doc_ids: [pencil.id] })
  release(); hold = false
  assert.deepEqual(controller.engine.runSettings.knowledge_doc_ids, [pencil.id])
  assert.equal(controller.engine.manualPaused, true)
  await assert.rejects(controller.action('/api/broadcast/play'), /生成并应用新话术/)
  room.comments = [{ id: 'new', user: '观众乙', text: '多少钱' }]
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 10000
    const poll = () => spoken.some(text => text.includes('铅笔售价12元')) ? resolve() : Date.now() > deadline ? reject(new Error('No spoken reply')) : setTimeout(poll, 50)
    poll()
  })
  assert.equal(spoken[0], '观众乙宝贝')
  assert.ok(spoken.slice(1).every(text => text.includes('铅笔售价12元') && !text.includes('荧光笔')))
  await page.locator('.nav-item[data-tab="overview"]').click()
  await page.locator(`input[name="live_script_knowledge_doc"][value="${steel.id}"]`).check()
  await page.waitForFunction(() => !document.getElementById('btnLiveGenerateScript').disabled)
  assert.deepEqual(controller.engine.runSettings.knowledge_doc_ids, [steel.id])
  assert.equal(await page.locator('input[name="live_script_knowledge_doc"]:checked').count(), 1)
  assert.equal(await steelBox.isChecked(), true)
  assert.match(await page.locator('#liveScriptKnowledgeSelection').textContent(), /得力钢笔.md/)
  assert.equal(await page.locator('#inpLiveScript').inputValue(), '')
  controller.stop(); await controller.engine.completion
  await controller.action('/api/knowledge/select', { knowledge_doc_ids: [] })
  const count = requests.length
  assert.equal((await controller.action('/api/knowledge/ask', { question: '多少钱' })).passed, false)
  assert.equal(requests.length, count)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ productSwitch: 'passed', selectionPersistence: 'passed', scopedRetrievalAndPrice: 'passed', staleGeneration: 'discarded', liveReplySwitch: 'passed', oldReply: 'cancelled', emptySelection: 'no old fallback', errors }, null, 2))
} finally {
  release?.(); await browser.close(); await app.close()
  model.closeAllConnections(); await new Promise(resolve => model.close(resolve))
  await rm(directory, { recursive: true, force: true })
}
