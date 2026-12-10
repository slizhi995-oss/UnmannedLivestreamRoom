import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'
import { FakeRoom } from './fixtures/fake-room.mjs'

const directory = await mkdtemp(join(tmpdir(), 'live-admin-ui-'))
process.env.LIVE_ASSISTANT_DATA = directory
const seenModels = []
const modelServer = createServer(async (req, res) => {
  const parts = []; for await (const chunk of req) parts.push(chunk)
  const payload = JSON.parse(Buffer.concat(parts))
  seenModels.push(payload.model)
  const isScript = payload.messages[0].content.includes('话术撰稿助手')
  const content = isScript
    ? JSON.stringify({ segments: ['大家好，我是AI直播助理，为您介绍洁柔抽纸，售价5元/包。', '每包80抽，四层加厚，欢迎评论提问。'] })
    : JSON.stringify({ answer: '测试回复：本场洁柔抽纸售价5元/包。' })
  res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }))
})
await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve))
const mockBase = `http://127.0.0.1:${modelServer.address().port}/v1`

const controller = await new AssistantController(undefined, new FakeRoom()).initialize({ hotkey: false })
const app = await createAssistantServer({ controller, port: 0 })
const browser = await chromium.launch({ headless: true })
const output = 'artifacts/admin-portal'
await mkdir(output, { recursive: true })
const errors = []

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } })
  page.on('pageerror', err => errors.push(err.message))
  await page.goto(app.url)
  await page.waitForFunction(() => document.getElementById('inpProdPoints')?.value)

  // 1. Main workspace must NOT contain "AI 模型与试用" or CosyVoice key/endpoint inputs
  assert.equal(await page.locator('.nav-item[data-tab="ai"]').count(), 0)
  assert.equal(await page.locator('#tab-ai').count(), 0)
  assert.equal(await page.locator('#inpVoiceApiKey').count(), 0)
  assert.equal(await page.locator('#inpVoiceApiBase').count(), 0)
  assert.equal(await page.locator('#selVoiceModel').count(), 0)
  assert.equal(await page.locator('#productAiBadge, #btnProductAdmin').count(), 0)

  // 2. Open the Admin login through its direct route.
  await page.goto(`${new URL(app.url).origin}/admin?token=${app.token}`)
  await page.waitForFunction(() => !document.getElementById('adminPage').hidden && !document.getElementById('adminLoginView').hidden)
  await page.screenshot({ path: `${output}/admin-login.png`, animations: 'disabled' })

  // Wrong password fails cleanly
  await page.locator('#inpAdminPassword').fill('wrongpass')
  await page.locator('#btnAdminLogin').click()
  await page.waitForFunction(() => !document.getElementById('adminLoginError').hidden)

  // Correct login enters Admin Console
  await page.locator('#inpAdminPassword').fill('admin123')
  await page.locator('#btnAdminLogin').click()
  await page.waitForFunction(() => !document.getElementById('adminConsoleView').hidden)

  // Verify Qwen, DeepSeek, Kimi provider cards are present
  for (const id of ['qwen', 'deepseek', 'kimi', 'custom']) {
    assert.equal(await page.locator(`.admin-provider-card[data-provider="${id}"]`).count(), 1)
  }

  // 3. Configure Qwen (千问), test connection, and save to connect workspace
  await page.locator('.admin-provider-card[data-provider="qwen"]').click()
  assert.match(await page.locator('#adminInpBaseUrl').inputValue(), /dashscope\.aliyuncs\.com/)
  await page.locator('#adminInpBaseUrl').fill(mockBase)
  await page.locator('#adminInpModelName').fill('qwen-plus')
  await page.locator('#adminInpApiKey').fill('sk-qwen-test-1234')
  await page.locator('#adminBtnTryModel').click()
  await page.waitForFunction(() => document.getElementById('adminLabAnswerText').textContent.includes('5元/包'))
  assert.equal(seenModels.includes('qwen-plus'), true)
  await page.locator('#adminBtnSaveModel').click()
  await page.waitForFunction(() => document.getElementById('adminConnPillText').textContent.includes('千问'))
  await page.screenshot({ path: `${output}/admin-console-qwen.png`, animations: 'disabled' })

  // Also verify DeepSeek & Kimi cards auto-fill official endpoints
  await page.locator('.admin-provider-card[data-provider="deepseek"]').click()
  assert.equal(await page.locator('#adminInpBaseUrl').inputValue(), 'https://api.deepseek.com')
  assert.equal(await page.locator('#adminInpModelName').inputValue(), 'deepseek-chat')
  await page.locator('.admin-provider-card[data-provider="kimi"]').click()
  assert.equal(await page.locator('#adminInpBaseUrl').inputValue(), 'https://api.moonshot.cn/v1')
  assert.equal(await page.locator('#adminInpModelName').inputValue(), 'moonshot-v1-8k')

  // Configure CosyVoice in Admin (reuse Qwen key + select model)
  await page.locator('#adminSelVoiceModel').selectOption('cosyvoice-v3.5-plus')
  await page.locator('#adminBtnReuseQwenKey').click()
  await page.waitForFunction(() => document.getElementById('adminVoiceKeyStatusBadge').textContent.includes('1234'))
  await page.screenshot({ path: `${output}/admin-console-cosyvoice.png`, animations: 'disabled' })

  // 4. Return to workspace and verify current page is connected to Qwen & CosyVoice
  await page.locator('#btnAdminBackToWorkspace').click()
  await page.waitForFunction(() => !document.getElementById('workspacePage').hidden)
  assert.equal(controller.settings.model, 'qwen-plus')
  assert.equal(controller.state().has_voice_key, true)
  assert.equal(controller.settings.voice_model, 'cosyvoice-v3.5-plus')
  await page.locator('.nav-item[data-tab="knowledge"]').click()
  await page.locator('#knowledgeFiles').setInputFiles({ name: '抽纸说明.md', mimeType: 'text/markdown', buffer: Buffer.from('洁柔抽纸 5元/包 四层加厚 80抽') })
  await page.locator('#knowledgeUpload').click()
  await page.waitForFunction(() => document.getElementById('knowledgeUploadStatus').textContent.includes('已入库 1'))
  await page.locator('.nav-item[data-tab="product"]').click()
  assert.equal(await page.locator('#tab-product #selWorkspaceVoice').isVisible(), true)
  await page.locator('input[name="script_knowledge_doc"]').first().check()
  assert.equal(await page.locator('#inpProdPoints').inputValue(), '')
  await page.locator('#inpScriptCount').selectOption('1')
  await page.locator('#btnGenerateScript').click()
  await page.waitForFunction(() => document.getElementById('inpProdPoints').value.includes('四层加厚'))
  assert.equal(seenModels.filter(m => m === 'qwen-plus').length, 2)
  await page.screenshot({ path: `${output}/workspace-connected.png`, animations: 'disabled' })

  // 5. Direct /admin URL works and logout returns to login view
  await page.goto(`${new URL(app.url).origin}/admin?token=${app.token}`)
  await page.waitForFunction(() => !document.getElementById('adminConsoleView').hidden)
  await page.locator('#btnAdminLogout').click()
  await page.waitForFunction(() => !document.getElementById('adminLoginView').hidden)

  assert.deepEqual(errors, [])
  const report = {
    aiTabRemovedFromWorkspace: 'passed',
    adminLoginGate: 'passed',
    providersQwenDeepseekKimi: 'passed',
    adminModelTestAndSave: 'passed',
    workspaceAutoConnected: 'passed',
    scriptGenerationWithAdminModel: 'passed',
    adminLogout: 'passed',
    seenModels,
    errors,
  }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  await browser.close()
  await app.close()
  modelServer.closeAllConnections()
  await new Promise(resolve => modelServer.close(resolve))
  await rm(directory, { recursive: true, force: true })
}
