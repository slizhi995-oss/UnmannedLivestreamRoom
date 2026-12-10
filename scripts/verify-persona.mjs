import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'
import { loadConfig } from '../backend/src/storage.js'
import { ModelClient } from '../backend/src/model.js'
import { FakeRoom } from './fixtures/fake-room.mjs'
import { HOST_PERSONAS, validatePersona } from '../shared/host-personas.mjs'

const directory = await mkdtemp(join(tmpdir(), 'host-persona-'))
process.env.LIVE_ASSISTANT_DATA = directory
const requests = [], errors = []
const model = createServer(async (req, res) => {
  const parts = []; for await (const part of req) parts.push(part)
  const payload = JSON.parse(Buffer.concat(parts)); requests.push(payload)
  const script = payload.messages[0].content.includes('话术撰稿助手')
  res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(script
    ? { segments: ['大家好，我是AI带货主播，今天介绍日常书写用笔。', '有选笔问题可以在评论区提问。'] }
    : { answer: '这款笔适合日常书写。' }) } }] }))
})
await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
const room = new FakeRoom()
const controller = await new AssistantController({ protect: async () => '' }, room).initialize({ hotkey: false })
Object.assign(controller.settings, { base_url: `http://127.0.0.1:${model.address().port}/v1`, model: 'test' })
controller.product.points = ''
const app = await createAssistantServer({ controller, port: 0 })
const browser = await chromium.launch({ headless: true })
try {
  assert.equal((await loadConfig()).settings.host_persona, 'general')
  assert.doesNotThrow(() => validatePersona({ host_persona: 'custom', host_persona_prompt: '字'.repeat(4000) }))
  assert.doesNotThrow(() => validatePersona({ host_persona: 'custom', host_persona_prompt: '🖊'.repeat(2000) }))
  for (const settings of [{ host_persona: 'missing' }, { host_persona: null }, { host_persona_prompt: null }, { host_persona: 'custom', host_persona_prompt: ' ' }, { host_persona_prompt: '字'.repeat(4001) }, { host_persona_prompt: '🖊'.repeat(2001) }]) {
    assert.throws(() => validatePersona(settings))
    await assert.rejects(controller.action('/api/persona', settings))
  }
  const document = (await controller.action('/api/knowledge/upload', {
    filename: '书写笔.md', content_base64: Buffer.from('这款笔适合日常书写。售价12元。').toString('base64'),
  })).document
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } })
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.url)
  await page.waitForFunction(() => document.getElementById('inpCloneSpeed')?.value === '1')
  assert.doesNotMatch(await page.locator('#toastStack').textContent(), /无法连接到本地服务|页面初始化失败/)
  controller.record('comment_state', '测试答评状态更新')
  await page.waitForFunction(() => document.getElementById('commentReplyStatus').textContent.includes('测试答评状态更新'))
  controller.record('log', '跳过未能依据资料回答的问题：测试评论')
  await page.waitForFunction(() => document.getElementById('commentReplyStatus').textContent.includes('测试评论'))
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  await page.locator('[data-tab="product"]').click()
  assert.deepEqual(await page.locator('#selHostPersona option').allTextContents(), ['通用带货主播', '服装穿搭顾问', '文具选笔顾问', '自定义人设'])
  assert.equal(await page.locator('#customPersonaFields').isVisible(), false)
  await page.locator('#selHostPersona').selectOption('custom')
  assert.equal(await page.locator('#customPersonaFields').isVisible(), true)
  await page.locator('#inpHostPersonaPrompt').fill(' ')
  await page.locator('#btnSavePersona').click()
  await page.waitForFunction(() => document.getElementById('toastStack').textContent.includes('请填写自定义人设提示词'))
  assert.equal(controller.settings.host_persona, 'general')
  assert.equal(await page.locator('#inpHostPersonaPrompt').getAttribute('maxlength'), '4000')

  // Personae can be saved before the first script exists and survive reload.
  await page.locator('#selHostPersona').selectOption('clothing')
  assert.match(await page.locator('#hostPersonaStatus').textContent(), /未保存/)
  await page.locator('#btnSavePersona').click()
  await page.waitForFunction(() => document.getElementById('hostPersonaStatus').textContent.includes('人设已保存'))
  assert.equal(controller.settings.host_persona, 'clothing')
  assert.equal(controller.product.points, '')
  assert.equal((await loadConfig()).settings.host_persona, 'clothing')
  await page.reload()
  await page.waitForFunction(() => document.getElementById('selHostPersona').value === 'clothing')
  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  await page.locator('[data-tab="product"]').click()
  await page.locator(`input[name="script_knowledge_doc"][value="${document.id}"]`).check()

  const custom = '你是一位温柔耐心的练字教练，用简洁的比喻讲解书写用途。'
  for (const { id, prompt } of [...HOST_PERSONAS, { id: 'custom', prompt: custom }]) {
    await page.locator('#selHostPersona').selectOption(id)
    if (id === 'custom') await page.locator('#inpHostPersonaPrompt').fill(prompt)
    await page.locator('#btnGenerateScript').click()
    await page.waitForFunction(() => document.getElementById('scriptGenerationStatus').textContent.startsWith('已根据所选文档'))
    assert.ok(requests.at(-1).messages[0].content.includes(prompt), `${id} generation prompt`)
    await page.locator('#btnSaveProduct').click()
    await page.waitForFunction(() => document.getElementById('workspacePage').dataset.dirty === 'false')
    const result = await controller.action('/api/knowledge/ask', { question: '适合什么用途？' })
    assert.equal(result.passed, true)
    assert.ok(requests.at(-1).messages[0].content.includes(prompt), `${id} knowledge reply prompt`)
    const client = new ModelClient(controller.settings.base_url, 'test', '', controller.settings)
    assert.ok(await client.reply(controller.product, '适合什么用途？'))
    assert.ok(requests.at(-1).messages[0].content.includes(prompt), `${id} product reply prompt`)
  }
  // Changing to a preset must retain the user's custom draft.
  await page.locator('#selHostPersona').selectOption('stationery')
  assert.equal(await page.locator('#customPersonaFields').isVisible(), false)
  await page.locator('#selHostPersona').selectOption('custom')
  assert.equal(await page.locator('#inpHostPersonaPrompt').inputValue(), custom)
  await page.reload()
  await page.waitForFunction(() => document.getElementById('inpHostPersonaPrompt').value.includes('练字教练'))
  assert.equal(await page.locator('#selHostPersona').inputValue(), 'custom')
  assert.equal((await loadConfig()).settings.host_persona_prompt, custom)

  // The actual live engine also constructs its model using the saved persona.
  room.comments = [{ user: '测试观众', text: '适合什么用途？', id: 'persona-comment' }]
  let timer, onLog
  try {
    const replied = new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('直播人设回复验证超时')), 10000)
      onLog = entry => { if (entry.kind === 'preview') { controller.stop(); resolve() } }
      controller.on('log', onLog)
    })
    await controller.engine.start(structuredClone(controller.product), { ...structuredClone(controller.settings), broadcast_enabled: false, reply_audio: false, comment_replies_enabled: true })
    await replied
    await controller.engine.completion
    assert.ok(requests.at(-1).messages[0].content.includes(custom), 'live engine persona')
  } finally { clearTimeout(timer); controller.off('log', onLog); controller.stop(); await controller.engine.completion }

  await page.locator('#workspacePage').waitFor({ state: 'visible' })
  await page.locator('[data-tab="product"]').click()
  await mkdir('artifacts/persona', { recursive: true })
  await page.screenshot({ path: 'artifacts/persona/custom.png', animations: 'disabled' })
  assert.deepEqual(errors, [])
  console.log('PASS: 三个预置人设、自定义提示词、独立保存、重载持久化、输入校验，以及话术/知识库/商品/实际直播回复的人设传递。使用本地模拟模型，未调用付费服务。')
} finally {
  await browser.close(); await app.close(); model.closeAllConnections()
  await new Promise(resolve => model.close(resolve))
  await rm(directory, { recursive: true, force: true })
}
