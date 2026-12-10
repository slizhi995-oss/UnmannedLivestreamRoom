import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'
import { FakeRoom } from './fixtures/fake-room.mjs'

const directory = await mkdtemp(join(tmpdir(), 'live-script-ui-'))
process.env.LIVE_ASSISTANT_DATA = directory
let hold = false, arrived, release, fail = false, repeated = false, calls = 0
const model = createServer(async (req, res) => {
  const parts = []; for await (const chunk of req) parts.push(chunk)
  const payload = JSON.parse(Buffer.concat(parts)), parsed = JSON.parse(payload.messages[1].content)
  const doc = parsed.documents?.[0]
  calls++
  if (hold) { arrived?.(); await new Promise(resolve => { release = resolve }) }
  if (!res.destroyed) {
    const alternatives = ['欢迎来到直播间', '刚进来的朋友看这里', '日常出门可以看看这款杯子']
    const segments = fail ? [null] : [
      `大家好，我是AI直播助理，${alternatives[repeated ? 0 : calls % alternatives.length]}，今天根据${doc?.filename || '商品资料'}为您介绍星河随行杯。`,
      '轻巧便携，容量350毫升，售价19元/个，请核对下单页。',
      '有问题可以在评论区提问。',
    ]
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ segments }) } }] }))
  }
})
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
const controller = await new AssistantController({ protect: async () => '' }, new FakeRoom()).initialize({ hotkey: false })
controller.settings.base_url = `http://127.0.0.1:${model.address().port}/v1`
controller.settings.model = 'mock-model'
const app = await createAssistantServer({ controller, port: 0 })
const browser = await chromium.launch({ headless: true })
const errors = [], output = 'artifacts/script-generation'
await mkdir(output, { recursive: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.url); await page.waitForFunction(() => document.getElementById('inpProdPoints')?.value)
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  await page.locator('[data-tab="knowledge"]').click()
  await page.locator('#knowledgeFiles').setInputFiles({
    name: '星河随行杯说明.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# 星河随行杯\n轻巧便携，容量350毫升，售价19元/个。'),
  })
  await page.locator('#knowledgeUpload').click()
  await page.waitForFunction(() => document.getElementById('knowledgeUploadStatus').textContent.includes('已入库 1'))

  await page.locator('.nav-item[data-tab="product"]').click()
  const assertResultVisible = async visible => {
    for (const selector of ['#scriptGenerationResult', '#inpProdPoints', '#btnTrySpeech', '#segmentPreviewList', '#segmentCountBadge']) {
      assert.equal(await page.locator(selector).isVisible(), visible, selector)
    }
  }
  await assertResultVisible(false)
  assert.equal(await page.locator('#inpProdName, #inpProdPrice, #inpProdBrand, #inpProdDescription').count(), 0)
  assert.equal(await page.locator('#inpScriptCount').inputValue(), '3')
  assert.equal(await page.locator('#liveInpScriptCount').inputValue(), '3')
  await page.locator('#inpScriptCount').selectOption('1')
  assert.equal(await page.locator('#liveInpScriptCount').inputValue(), '1')
  // Generating without selecting a knowledge doc shows guidance.
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('scriptGenerationStatus').textContent.includes('勾选至少一份知识库文档'))
  await assertResultVisible(false)

  await page.locator('input[name="script_knowledge_doc"]').first().check()
  await assertResultVisible(false)
  fail = true
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('scriptGenerationStatus').textContent.includes('格式不正确'))
  await assertResultVisible(false)
  fail = false; hold = true
  let began = new Promise(resolve => { arrived = resolve })
  await page.locator('#btnGenerateScript').click(); await began
  await assertResultVisible(false)
  release(); hold = false
  await page.waitForFunction(() => document.getElementById('inpProdPoints').value.includes('19元/个'))
  await assertResultVisible(true)
  assert.equal(await page.locator('#segmentCountBadge').textContent(), '3 段')
  assert.equal(await page.locator('#workspacePage').getAttribute('data-dirty'), 'true')
  await page.locator('#btnSaveProduct').click(); await page.waitForFunction(() => document.getElementById('workspacePage').dataset.dirty === 'false')
  await page.reload(); await page.waitForFunction(() => document.getElementById('inpProdPoints')?.value.includes('19元/个'))
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  await page.locator('.nav-item[data-tab="product"]').click()
  await assertResultVisible(true)
  assert.match(await page.locator('#inpProdPoints').inputValue(), /350毫升/)

  // Saving an empty script generates from selected docs and saves it without manual writing.
  await page.locator('input[name="script_knowledge_doc"]').first().check()
  await page.locator('#inpProdPoints').fill('')
  await page.locator('#btnSaveProduct').click()
  await page.waitForFunction(() => document.getElementById('inpProdPoints').value.includes('19元/个') && document.getElementById('workspacePage').dataset.dirty === 'false')
  assert.match(controller.product.points, /19元\/个/)

  // Typing during a slow generation must keep that newer content.
  hold = true
  began = new Promise(resolve => { arrived = resolve })
  await page.locator('#btnGenerateScript').click(); await began
  await page.locator('#inpProdPoints').fill('用户在生成期间编辑的新稿')
  release(); hold = false
  await page.waitForFunction(() => document.getElementById('scriptGenerationStatus').textContent.includes('未覆盖'))
  assert.equal(await page.locator('#inpProdPoints').inputValue(), '用户在生成期间编辑的新稿')

  // A failed or cancelled request leaves the existing draft alone.
  fail = true
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('scriptGenerationStatus').textContent.includes('格式不正确'))
  assert.equal(await page.locator('#inpProdPoints').inputValue(), '用户在生成期间编辑的新稿')
  fail = false; hold = true; began = new Promise(resolve => { arrived = resolve })
  await page.locator('#btnGenerateScript').click(); await began
  controller.stop(); release(); hold = false
  await page.waitForFunction(() => document.getElementById('scriptGenerationStatus').textContent.includes('取消'))
  assert.equal(await page.locator('#inpProdPoints').inputValue(), '用户在生成期间编辑的新稿')
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('scriptGenerationStatus').textContent.startsWith('已根据所选文档「星河随行杯说明.md」生成'))
  await page.locator('#btnSaveProduct').click(); await page.waitForFunction(() => document.getElementById('workspacePage').dataset.dirty === 'false')
  await page.screenshot({ path: `${output}/product.png`, animations: 'disabled' })

  // Live workbench (开播工作台) also supports selecting knowledge docs, script count, and AI generating scripts while running.
  await page.locator('.nav-item[data-tab="overview"]').click()
  await page.locator('#btnStart').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'live')
  assert.equal(await page.locator('#liveInpScriptCount').inputValue(), '3')
  await page.locator('#btnLiveClearSelectedDocs').click()
  await page.locator('#btnLiveGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('liveScriptGenerationStatus').textContent.includes('勾选至少一份知识库文档'))
  await page.locator('input[name="live_script_knowledge_doc"]').first().check()
  assert.equal(await page.locator('input[name="script_knowledge_doc"]').first().isChecked(), true)
  await page.locator('#inpLiveScript').fill('')
  await page.locator('#liveInpScriptCount').selectOption('2')
  assert.equal(await page.locator('#inpScriptCount').inputValue(), '2')
  await page.locator('#btnLiveGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('inpLiveScript').value.includes('19元/个'))
  assert.equal(await page.locator('#liveScriptCount').textContent(), '6 段')
  assert.match(await page.locator('#liveScriptGenerationStatus').textContent(), /生成 2 组、6 段/)
  await page.locator('#btnApplyLiveScript').click()
  await page.waitForFunction(() => document.getElementById('liveScriptStatus').textContent.includes('已保存'))
  assert.match(controller.product.points, /19元\/个/)
  await page.screenshot({ path: `${output}/live-workbench.png`, animations: 'disabled' })
  await page.locator('#btnStop').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').getAttribute('data-stage') === 'prepare')

  await page.locator('.nav-item[data-tab="product"]').click()
  assert.equal(await page.locator('#inpScriptCount').inputValue(), '2')
  await page.locator('#inpScriptCount').selectOption('3')
  assert.equal(await page.locator('#liveInpScriptCount').inputValue(), '3')
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('scriptGenerationStatus').textContent.includes('生成 3 组、9 段'))
  assert.equal(await page.locator('#segmentCountBadge').textContent(), '9 段')
  const combined = await page.locator('#inpProdPoints').inputValue()
  assert.equal(new Set(combined.split('\n').filter((_, i) => i % 3 === 0)).size, 3)
  await page.locator('#btnSaveProduct').click()
  await page.waitForFunction(() => document.getElementById('workspacePage').dataset.dirty === 'false')
  assert.equal(controller.product.points, combined)
  await assert.rejects(controller.action('/api/generate-script', { script_count: 0 }), /1～5/)
  repeated = true
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('scriptGenerationStatus').textContent.includes('重复话术'))
  assert.equal(await page.locator('#inpProdPoints').inputValue(), combined)
  assert.equal(controller.product.points, combined)
  await page.locator('#btnClearSelectedDocs').click()
  await assertResultVisible(false)
  assert.equal(await page.locator('#inpProdPoints').inputValue(), '')
  assert.deepEqual(errors, [])
  const report = { generation: 'passed', liveWorkbenchGeneration: 'passed', automaticGenerationOnSave: 'passed', persistence: 'passed', editsDuringGeneration: 'preserved', failuresAndCancellation: 'preserved', modelRequests: calls, errors }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  release?.(); await browser.close(); await app.close(); model.closeAllConnections(); await new Promise(resolve => model.close(resolve))
  await rm(directory, { recursive: true, force: true })
}
