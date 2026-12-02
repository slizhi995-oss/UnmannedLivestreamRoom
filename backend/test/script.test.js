import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AssistantController } from '../src/controller.js'
import { ModelClient } from '../src/model.js'
import { loadConfig } from '../src/storage.js'
import { DEFAULT_PRODUCT } from '../src/core.js'

test('AI 话术：使用商品资料生成、空稿、持久化、错误与停止', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'live-script-test-'))
  const previousData = process.env.LIVE_ASSISTANT_DATA
  process.env.LIVE_ASSISTANT_DATA = directory
  let response = { segments: ['大家好，我是AI直播助理，今天介绍星河随行杯。', '这款杯子方便随身携带，售价19元/个，请核对商品详情。', '有问题可以在评论区提问。'] }, finishReason = 'stop', seen, hold = false, arrived, release
  const model = http.createServer(async (req, res) => {
    const parts = []; for await (const chunk of req) parts.push(chunk)
    seen = { payload: JSON.parse(Buffer.concat(parts)), authorization: req.headers.authorization }
    if (hold) { arrived?.(); await new Promise(resolve => { release = resolve }) }
    if (!res.destroyed) res.end(JSON.stringify({ choices: [{ finish_reason: finishReason, message: { content: JSON.stringify(response) } }] }))
  })
  await new Promise(resolve => model.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${model.address().port}/v1`
  const controller = await new AssistantController({ protect: async text => text ? Buffer.from(text).toString('base64') : '' }).initialize({ hotkey: false })
  const product = { name: '随行杯', brand: '星河', description: '方便随身携带', price: '19元/个', spec: '', material: '', shipping: '', aftersales: '', points: '', faq: '' }
  const body = { product, settings: { base_url: base, model: 'mock-model' }, api_key_action: 'set', api_key: 'fake-test-key' }
  try {
    await t.test('首次空白播报稿可直接生成，旧内容和密钥不进入提示词', async () => {
      const oldScript = controller.product.points
      const result = await controller.action('/api/generate-script', body)
      assert.equal(result.segments.length, 3); assert.match(result.script, /19元\/个/)
      assert.equal(controller.product.points, oldScript)
      const facts = JSON.parse(seen.payload.messages[1].content)
      assert.equal(facts.brand, '星河'); assert.equal(facts.description, '方便随身携带')
      assert.equal('points' in facts, false); assert.equal('faq' in facts, false)
      assert.equal(seen.authorization, 'Bearer fake-test-key')
      assert.equal(JSON.stringify(seen.payload).includes('fake-test-key'), false)
      assert.equal(JSON.stringify(result).includes('fake-test-key'), false)
      await controller.action('/api/save', { ...body, product: { ...product, points: result.script } })
      const loaded = await loadConfig()
      assert.equal(loaded.product.brand, '星河'); assert.equal(loaded.product.description, '方便随身携带'); assert.equal(loaded.product.points, result.script)
    })
    await t.test('模型缺失时提示配置；空名称或价格不能生成', async () => {
      await assert.rejects(controller.action('/api/generate-script', { ...body, settings: { base_url: '', model: '' } }), /配置/)
      await assert.rejects(controller.action('/api/generate-script', { ...body, product: { ...product, name: '' } }), /名称和售价/)
    })
    await t.test('格式不符、未完成及资料之外的数字拒绝覆盖原稿', async () => {
      const saved = controller.product.points
      response = { segments: ['本款售价999元。'] }
      await assert.rejects(controller.action('/api/generate-script', body), /未提供的数字/)
      response = { segments: ['访问 https://example.com 下单'] }
      await assert.rejects(controller.action('/api/generate-script', body), /不适合播报/)
      response = { segments: [null] }
      await assert.rejects(controller.action('/api/generate-script', body), /格式/)
      finishReason = 'length'; response = { segments: ['部分结果'] }
      await assert.rejects(controller.action('/api/generate-script', body), /未完整结束/)
      finishReason = 'stop'; assert.equal(controller.product.points, saved); assert.equal(controller.jobs, 0)
    })
    await t.test('停止期间丢弃迟到结果并保留原稿', async () => {
      hold = true
      const began = new Promise(resolve => { arrived = resolve })
      response = { segments: ['大家好，我是AI直播助理。'] }
      const saved = controller.product.points
      const pending = controller.action('/api/generate-script', body)
      await began; assert.equal(controller.jobs, 1); controller.stop()
      const stoppingRevision = controller.state().revision
      release()
      await assert.rejects(pending, { name: 'AbortError' })
      assert.equal(controller.product.points, saved); assert.equal(controller.jobs, 0)
      assert.ok(controller.state().revision > stoppingRevision)
      hold = false
    })
    await t.test('旧配置补全品牌和描述，已有商品不会误带默认品牌', async () => {
      await writeFile(join(directory, 'config.json'), JSON.stringify({ product: { ...DEFAULT_PRODUCT, name: '旧商品' }, settings: {} }))
      const raw = JSON.parse(await readFile(join(directory, 'config.json'), 'utf8'))
      delete raw.product.brand; delete raw.product.description
      await writeFile(join(directory, 'config.json'), JSON.stringify(raw))
      const loaded = await loadConfig()
      assert.equal(loaded.product.brand, ''); assert.equal(loaded.product.description, '')
    })
    await t.test('支持选择知识库文档生成话术，并允许文档中的数字', async () => {
      const uploaded = await controller.action('/api/knowledge/upload', {
        filename: '保温杯说明.md',
        content_base64: Buffer.from('# 极光保温杯\n容量500毫升，售价79元，保温12小时，316不锈钢内胆。').toString('base64'),
      })
      response = { segments: ['大家好，我是AI直播助理，今天推荐极光保温杯。', '容量500毫升，采用316不锈钢内胆，保温12小时，售价79元。', '欢迎在评论区提问了解详情。'] }
      const result = await controller.action('/api/generate-script', {
        ...body,
        knowledge_doc_ids: [uploaded.document.id],
      })
      assert.equal(result.segments.length, 3)
      assert.match(result.script, /500毫升/)
      assert.match(result.script, /79元/)
      const sent = JSON.parse(seen.payload.messages[1].content)
      assert.equal(sent.documents.length, 1)
      assert.equal(sent.documents[0].filename, '保温杯说明.md')
      assert.equal('name' in sent, false)

      controller.engine.running = true
      try {
        const whileRunning = await controller.action('/api/generate-script', {
          ...body,
          knowledge_doc_ids: [uploaded.document.id],
        })
        assert.equal(whileRunning.segments.length, 3)
        assert.match(whileRunning.script, /极光保温杯/)
        assert.equal(controller.engine.running, true)
      } finally {
        controller.engine.running = false
      }
    })
  } finally {
    release?.(); await controller.close(); model.closeAllConnections(); await new Promise(resolve => model.close(resolve))
    if (previousData === undefined) delete process.env.LIVE_ASSISTANT_DATA; else process.env.LIVE_ASSISTANT_DATA = previousData
    await rm(directory, { recursive: true, force: true })
  }
})

test('DeepSeek 话术请求启用 JSON 并为长稿保留足够输出空间', async () => {
  const original = globalThis.fetch
  let options
  try {
    globalThis.fetch = async (url, opts) => {
      options = opts
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"segments":["大家好，我是AI直播助理，欢迎了解抽纸。"]}' } }] }))
    }
    await new ModelClient('https://api.deepseek.com', 'test', 'fake-key').generateScript(DEFAULT_PRODUCT)
    const payload = JSON.parse(options.body)
    assert.equal(payload.response_format.type, 'json_object'); assert.equal(payload.thinking.type, 'disabled'); assert.ok(payload.max_tokens > 512)
  } finally { globalThis.fetch = original }
})
