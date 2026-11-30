import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'

const directory = await mkdtemp(join(tmpdir(), 'live-script-ui-'))
process.env.LIVE_ASSISTANT_DATA = directory
let hold = false, arrived, release, fail = false, calls = 0
const model = createServer(async (req, res) => {
  const parts = []; for await (const chunk of req) parts.push(chunk)
  const payload = JSON.parse(Buffer.concat(parts)), facts = JSON.parse(payload.messages[1].content)
  calls++
  if (hold) { arrived?.(); await new Promise(resolve => { release = resolve }) }
  if (!res.destroyed) {
    const segments = fail ? [null] : [`大家好，我是AI直播助理，今天介绍${facts.brand || ''}${facts.name}。`, `${facts.description || '欢迎了解商品详情'}，售价${facts.price}，请核对下单页。`, '有问题可以在评论区提问。']
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ segments }) } }] }))
  }
})
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
const controller = await new AssistantController({ protect: async () => '' }).initialize({ hotkey: false })
controller.settings.base_url = `http://127.0.0.1:${model.address().port}/v1`
controller.settings.model = 'mock-model'
const app = await createAssistantServer({ controller, port: 0 })
const browser = await chromium.launch({ headless: true })
const errors = [], output = 'artifacts/script-generation'
await mkdir(output, { recursive: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.url); await page.waitForFunction(() => document.getElementById('inpProdName')?.value)
  await page.locator('#btnWelcomeSkip').click()
  await page.locator('.nav-item[data-tab="product"]').click()
  await page.locator('#inpProdName').fill('随行杯'); await page.locator('#inpProdBrand').fill('星河')
  await page.locator('#inpProdDescription').fill('轻巧便携，方便出门携带')
  await page.locator('#inpProdPrice').fill('19元/个'); await page.locator('#inpProdPoints').fill('')
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('inpProdPoints').value.includes('19元/个'))
  assert.equal(await page.locator('#segmentCountBadge').textContent(), '3 段')
  assert.equal(await page.locator('#workspacePage').getAttribute('data-dirty'), 'true')
  await page.locator('#btnSaveProduct').click(); await page.waitForFunction(() => document.getElementById('workspacePage').dataset.dirty === 'false')
  await page.reload(); await page.waitForFunction(() => document.getElementById('inpProdBrand')?.value === '星河')
  await page.locator('#btnWelcomeSkip').click()
  await page.locator('.nav-item[data-tab="product"]').click()
  assert.match(await page.locator('#inpProdDescription').inputValue(), /轻巧便携/)

  // Saving an empty script generates and saves it without manual writing.
  await page.locator('#inpProdPrice').fill('21元/个'); await page.locator('#inpProdPoints').fill('')
  await page.locator('#btnSaveProduct').click()
  await page.waitForFunction(() => document.getElementById('inpProdPoints').value.includes('21元/个') && document.getElementById('workspacePage').dataset.dirty === 'false')
  assert.match(controller.product.points, /21元\/个/)

  // Typing during a slow generation must keep that newer content.
  hold = true
  let began = new Promise(resolve => { arrived = resolve })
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
  await page.locator('.nav-item[data-tab="overview"]').click()
  await page.locator('#btnStop').click(); release(); hold = false
  await page.locator('.nav-item[data-tab="product"]').click()
  await page.waitForFunction(() => document.getElementById('scriptGenerationStatus').textContent.includes('取消'))
  assert.equal(await page.locator('#inpProdPoints').inputValue(), '用户在生成期间编辑的新稿')
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('scriptGenerationStatus').textContent.startsWith('已生成'))
  await page.locator('#btnSaveProduct').click(); await page.waitForFunction(() => document.getElementById('workspacePage').dataset.dirty === 'false')
  await page.screenshot({ path: `${output}/product.png`, animations: 'disabled' })
  assert.deepEqual(errors, [])
  const report = { generation: 'passed', automaticGenerationOnSave: 'passed', persistence: 'passed', editsDuringGeneration: 'preserved', failuresAndCancellation: 'preserved', modelRequests: calls, errors }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  release?.(); await browser.close(); await app.close(); model.closeAllConnections(); await new Promise(resolve => model.close(resolve))
  await rm(directory, { recursive: true, force: true })
}
