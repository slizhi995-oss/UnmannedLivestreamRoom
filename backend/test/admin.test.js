import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AssistantController } from '../src/controller.js'
import { ModelClient } from '../src/model.js'
import { createAssistantServer } from '../src/server.js'

test('Admin 登录鉴权、千问/DeepSeek/Kimi 配置、主页面连接与密码修改', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'live-admin-test-'))
  const previousData = process.env.LIVE_ASSISTANT_DATA
  process.env.LIVE_ASSISTANT_DATA = directory
  const bridge = {
    protect: async (text, decrypt) => !text ? '' : decrypt ? Buffer.from(text, 'base64').toString('utf8') : Buffer.from(text).toString('base64'),
    call: async () => ({ ok: true }),
  }
  let lastModelUsed = ''
  const mockModelServer = http.createServer(async (req, res) => {
    const parts = []; for await (const chunk of req) parts.push(chunk)
    const body = JSON.parse(Buffer.concat(parts))
    lastModelUsed = body.model
    const isScript = body.messages[0].content.includes('话术撰稿助手')
    const content = isScript
      ? JSON.stringify({ segments: ['大家好，我是AI直播助理，本场洁柔抽纸5元/包。', '每包80抽，四层加厚。'] })
      : JSON.stringify({ answer: '洁柔抽纸本场售价5元/包。' })
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content } }] }))
  })
  await new Promise(resolve => mockModelServer.listen(0, '127.0.0.1', resolve))
  const mockBase = `http://127.0.0.1:${mockModelServer.address().port}/v1`

  const controller = await new AssistantController(bridge).initialize({ hotkey: false })
  const app = await createAssistantServer({ controller, port: 0 })
  const base = new URL(app.url).origin
  const req = (path, body, extraHeaders = {}) => fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'X-Assistant-Token': app.token, 'Content-Type': 'application/json', ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  })

  let adminToken = ''
  try {
    await t.test('未登录 Admin 时拒绝受保护接口，错误密码返回 401', async () => {
      assert.equal((await req('/api/admin/state')).status, 401)
      assert.equal((await req('/api/admin/model/save', { provider: 'qwen', base_url: mockBase, model: 'qwen-plus' })).status, 401)
      const sessionBefore = await (await req('/api/admin/session')).json()
      assert.equal(sessionBefore.authenticated, false)

      const badLogin = await req('/api/admin/login', { username: 'admin', password: 'wrong-password' })
      assert.equal(badLogin.status, 401)
    })

    await t.test('Admin 登录成功并包含千问、DeepSeek、Kimi 三个模型提供商', async () => {
      const loginRes = await req('/api/admin/login', { username: 'admin', password: 'admin123' })
      assert.equal(loginRes.status, 200)
      const data = await loginRes.json()
      assert.equal(data.ok, true)
      assert.ok(data.admin_token)
      adminToken = data.admin_token

      const ids = data.admin_state.providers.map(p => p.id)
      assert.deepEqual(ids, ['qwen', 'deepseek', 'kimi', 'custom'])
      assert.equal(data.admin_state.providers.find(p => p.id === 'qwen').base_url, 'https://dashscope.aliyuncs.com/compatible-mode/v1')
      assert.equal(data.admin_state.providers.find(p => p.id === 'deepseek').base_url, 'https://api.deepseek.com')
      assert.equal(data.admin_state.providers.find(p => p.id === 'kimi').base_url, 'https://api.moonshot.cn/v1')
    })

    await t.test('在 Admin 配置并测试模型后，工作台状态同步连接且密钥不泄露', async () => {
      const saveQwen = await (await req('/api/admin/model/save', {
        provider: 'qwen',
        base_url: mockBase,
        model: 'qwen-plus',
        api_key_action: 'set',
        api_key: 'qwen-secret-9999',
      }, { 'X-Admin-Token': adminToken })).json()
      assert.equal(saveQwen.ok, true)
      assert.equal(saveQwen.state.ai_connected, true)
      assert.equal(saveQwen.state.ai_provider, 'qwen')
      assert.equal(saveQwen.state.ai_provider_label, '千问')
      assert.equal(saveQwen.state.settings.model, 'qwen-plus')
      assert.equal(JSON.stringify(saveQwen).includes('qwen-secret-9999'), false)
      assert.equal('ai_providers' in saveQwen.state.settings, false)

      // 切换到 DeepSeek 保存后，千问的密钥仍独立保留
      await req('/api/admin/model/save', {
        provider: 'deepseek',
        base_url: mockBase,
        model: 'deepseek-chat',
        api_key_action: 'set',
        api_key: 'ds-secret-8888',
      }, { 'X-Admin-Token': adminToken })

      const adminState = await (await req('/api/admin/state', undefined, { 'X-Admin-Token': adminToken })).json()
      assert.equal(adminState.admin_state.active_provider, 'deepseek')
      assert.equal(adminState.admin_state.providers.find(p => p.id === 'qwen').api_key_hint, '••••9999')
      assert.equal(adminState.admin_state.providers.find(p => p.id === 'deepseek').api_key_hint, '••••8888')

      // 主页面保存商品配置不会覆盖 Admin 配置的 AI 模型
      const userSave = await (await req('/api/save', { product: { name: '洁柔抽纸', price: '5元/包', points: '大家好，售价5元/包。' }, settings: {} })).json()
      assert.equal(userSave.state.ai_connected, true)
      assert.equal(userSave.state.settings.model, 'deepseek-chat')

      // Admin 测试模型连接与主页面问答预览均可连通
      const tryRes = await (await req('/api/admin/try-model', {
        provider: 'kimi',
        base_url: mockBase,
        model: 'moonshot-v1-8k',
        api_key_action: 'set',
        api_key: 'kimi-secret-7777',
      }, { 'X-Admin-Token': adminToken })).json()
      assert.equal(tryRes.passed, true)
      assert.equal(lastModelUsed, 'moonshot-v1-8k')
      assert.match(tryRes.answer, /5元\/包/)

      const genRes = await (await req('/api/generate-script', {
        product: { name: '洁柔抽纸', price: '5元/包' },
        settings: {},
      })).json()
      assert.equal(genRes.segments.length, 2)
    })

    await t.test('Admin 配置百炼 CosyVoice 服务并支持复用千问密钥', async () => {
      const reused = await (await req('/api/admin/voice/save', {
        voice_api_base: 'https://dashscope.aliyuncs.com/api/v1',
        voice_model: 'cosyvoice-v3.5-plus',
        use_qwen_key: true,
      }, { 'X-Admin-Token': adminToken })).json()
      assert.equal(reused.ok, true)
      assert.equal(reused.state.has_voice_key, true)
      assert.equal(reused.state.voice_key_hint, '••••9999')
      assert.equal(reused.state.settings.voice_model, 'cosyvoice-v3.5-plus')
      assert.equal(reused.admin_state.voice.voice_key_hint, '••••9999')

      const updatedVoice = await (await req('/api/admin/voice/save', {
        voice_api_base: 'https://dashscope.aliyuncs.com/api/v1',
        voice_model: 'cosyvoice-v3-flash',
        voice_api_key_action: 'set',
        voice_api_key: 'voice-secret-4321',
      }, { 'X-Admin-Token': adminToken })).json()
      assert.equal(updatedVoice.state.voice_key_hint, '••••4321')
      assert.equal(JSON.stringify(updatedVoice).includes('voice-secret-4321'), false)

      const badVoice = await req('/api/admin/voice/save', {
        voice_api_base: 'https://evil.example/api/v1',
        voice_model: 'cosyvoice-v3-flash',
      }, { 'X-Admin-Token': adminToken })
      assert.equal(badVoice.status, 400)
    })

    await t.test('修改 Admin 密码、持久化以及退出登录', async () => {
      const chg = await (await req('/api/admin/password', {
        old_password: 'admin123',
        new_password: 'newpass456',
      }, { 'X-Admin-Token': adminToken })).json()
      assert.equal(chg.updated, true)

      // 密文存储而非明文密码
      const rawCfg = await readFile(join(directory, 'config.json'), 'utf8')
      assert.equal(rawCfg.includes('newpass456'), false)

      await req('/api/admin/logout', {}, { 'X-Admin-Token': adminToken })
      assert.equal((await req('/api/admin/state', undefined, { 'X-Admin-Token': adminToken })).status, 401)
      assert.equal((await req('/api/admin/login', { username: 'admin', password: 'admin123' })).status, 401)
      assert.equal((await req('/api/admin/login', { username: 'admin', password: 'newpass456' })).status, 200)
    })

    await t.test('GET /admin 路由可返回控制台 HTML', async () => {
      const pageRes = await fetch(`${base}/admin?token=${app.token}`)
      assert.equal(pageRes.status, 200)
      assert.match(await pageRes.text(), /window\.__ASSISTANT_TOKEN__/)
    })
  } finally {
    await app.close()
    mockModelServer.closeAllConnections()
    await new Promise(resolve => mockModelServer.close(resolve))
    if (previousData === undefined) delete process.env.LIVE_ASSISTANT_DATA
    else process.env.LIVE_ASSISTANT_DATA = previousData
    await rm(directory, { recursive: true, force: true })
  }
})

test('千问与 Kimi 请求兼容配置：正确发送 Chat Completions payload', async () => {
  const original = globalThis.fetch
  const seen = []
  try {
    globalThis.fetch = async (url, opts) => {
      seen.push({ url, payload: JSON.parse(opts.body) })
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '<think>reasoning</think>\n{"answer":"售价5元/包"}' } }] }))
    }
    const qwenAnswer = await new ModelClient('https://dashscope.aliyuncs.com/compatible-mode/v1', 'qwen-plus', 'k1').reply({ name: '抽纸', price: '5元/包' }, '你好')
    assert.equal(qwenAnswer, '售价5元/包')
    assert.equal(seen[0].url, 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
    assert.equal(seen[0].payload.enable_thinking, false)
    assert.equal(seen[0].payload.response_format.type, 'json_object')

    const kimiAnswer = await new ModelClient('https://api.moonshot.cn/v1', 'moonshot-v1-8k', 'k2').reply({ name: '抽纸', price: '5元/包' }, '你好')
    assert.equal(kimiAnswer, '售价5元/包')
    assert.equal(seen[1].url, 'https://api.moonshot.cn/v1/chat/completions')
    assert.equal(seen[1].payload.response_format.type, 'json_object')
  } finally {
    globalThis.fetch = original
  }
})
