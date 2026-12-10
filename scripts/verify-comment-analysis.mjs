import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, readFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { CommentAnalysis } from '../backend/src/comment-analysis.js'
import { analyzeComments } from '../backend/src/comment-analysis-model.js'
import { AssistantController } from '../backend/src/controller.js'
import { RoomBrowser } from '../backend/src/room-browser.js'
import { createAssistantServer } from '../backend/src/server.js'
import { DEFAULT_ANALYSIS_MODEL } from '../shared/comment-analysis.mjs'

const directory = await mkdtemp(join(tmpdir(), 'comment-analysis-'))
process.env.LIVE_ASSISTANT_DATA = join(directory, 'app')
const classification = { sentiment: 'neutral', purchase_intent: 'none', tags: [], reason: '普通咨询，没有明确情绪' }
const resultsFor = comments => comments.map(c => ({ id: c.id, ...classification }))
const waitUntil = async predicate => { const end = Date.now() + 15000; while (!predicate()) { if (Date.now() > end) throw new Error('等待评论分析状态超时'); await new Promise(resolve => setTimeout(resolve, 30)) } }
const stopTimer = service => { clearTimeout(service.timer); service.timer = null; service.timerDue = 0 }
let service, restored, app, browser, modelServer
const nativeFetch = globalThis.fetch
try {
  let now = 1800000000000
  let defer = false
  const config = { enabled: true, key: 'unit-only', model: DEFAULT_ANALYSIS_MODEL }
  const options = { config: () => config, analyze: async comments => resultsFor(comments), clock: () => now, shouldDefer: () => defer }
  service = await new CommentAnalysis(join(directory, 'unit'), options).initialize()
  // Idle service schedules no polling timer.
  assert.equal(service.timer, null, '空队列不应启动空闲轮询定时器')

  // Account late-binding: connecting with empty account then receiving account ID stays in the same session.
  service.ingest({ url: 'https://live.douyin.com/12345', account: '', generation: 'g1', comments: [{ id: 'p1', user: '甲', text: '怎么买' }] }); stopTimer(service)
  const initialSession = service.session.id
  const batch = { url: 'https://live.douyin.com/12345', account: 'self', generation: 'g1', comments: [
    { id: 'p1', user: '甲', text: '怎么买' }, { id: 'p2', user: '乙', text: '怎么买' },
    { sequence: 3, user: '丙', text: '贵了' }, { sequence: 4, user: '丙', text: '贵了' },
  ] }
  service.ingest(batch); service.ingest(batch); stopTimer(service)
  assert.equal(service.session.id, initialSession, '账号信息晚到时绑定到同一场次，不拆分成重复场次')
  assert.equal(service.session.account, 'self')
  assert.equal(service.summary().counts.total, 4, '重复读取去重，不同消息及观众的相同正文分别计数')

  // Cross-generation page reload does not double-count recent ID-less visible backlog.
  service.ingest({ url: 'https://live.douyin.com/12345', account: 'self', generation: 'g2', comments: [{ sequence: 1, user: '丙', text: '贵了' }] }); stopTimer(service)
  assert.equal(service.summary().counts.total, 4, '页面刷新换代后短时间内的无 ID 历史评论不重复计入')

  await service.drain()
  assert.equal(service.summary().counts.done, 4)
  service.schedule()
  assert.equal(service.timer, null, '全部处理完成后自动停止定时调度')

  const originalSession = service.session.id
  service.ingest({ ...batch, comments: [{ id: 'p5', user: '丁', text: '买两件' }] }); stopTimer(service)
  let release
  service.analyze = comments => new Promise(resolve => { release = () => resolve(resultsFor(comments)) })
  const inFlight = service.drain()
  const pending = service.list({ filter: 'pending' }).comments[0]
  service.correct(pending.id, { sentiment: 'positive', purchase_intent: 'high', tags: ['wants_buy'], reason: '人工确认明确购买两件' })
  release(); await inFlight
  assert.equal(service.summary().counts.high, 1, '进行中的模型结果不能覆盖人工纠正')
  assert.equal(service.list({ filter: 'unviewed_high' }).total, 1)
  service.markViewed(pending.id)
  assert.equal(service.summary().counts.unviewed_high, 0)

  // Disconnect records data gap on active session; resumed() allows recording subsequent disconnects.
  service.markGap('连接中断')
  service.markGap('连接中断')
  assert.equal(service.summary().session.gaps, 1, '单次断连仅计一次缺口')
  service.resumed()
  service.markGap('再次断连')
  assert.equal(service.summary().session.gaps, 2, '恢复后再次断连正常计次')

  // Switching rooms creates an isolated session.
  service.ingest({ ...batch, url: 'https://live.douyin.com/67890', comments: [{ id: 'p1', user: '甲', text: '新房间' }] }); stopTimer(service)
  assert.equal(service.summary().counts.total, 1, '相同消息 ID 在不同房间分别保存')
  assert.equal(service.summary({ session_id: originalSession }).counts.total, 5)

  // Retry 3 times then fail; batch retryFailed recovers it.
  let attempts = 0
  service.analyze = async () => { attempts++; throw new Error('模拟模型超时') }
  for (let i = 0; i < 3; i++) { await service.drain(); now += 20000 }
  assert.equal(attempts, 3)
  assert.equal(service.summary().counts.failed, 1, '三次失败后明确标记失败，不计入中性')
  assert.equal(service.summary().counts.neutral, 0)
  assert.equal(service.retryFailed(), 1); stopTimer(service)
  service.analyze = async comments => resultsFor(comments)
  await service.drain()
  assert.equal(service.summary().counts.failed, 0)

  // A complete batch must be validated before any comment is committed.
  service.ingest({ ...batch, url: 'https://live.douyin.com/67890', comments: [{ id: 'bad1', user: '甲', text: 'A' }, { id: 'bad2', user: '乙', text: 'B' }] }); stopTimer(service)
  service.analyze = async comments => [resultsFor(comments)[0], { ...resultsFor(comments)[1], sentiment: '__proto__' }]
  await service.drain()
  assert.equal(service.summary().counts.done, 1)
  assert.equal(service.summary().counts.pending, 2)
  assert.equal(service.summary().counts.retrying, 2, '重试等待中的评论计入 retrying')
  service.analyze = async comments => resultsFor(comments)
  now += 20000; await service.drain()

  // Cumulative 10 pending comments across multiple small ingests schedules immediate batch (delay = 0).
  service.ingest({ ...batch, url: 'https://live.douyin.com/67890', comments: Array.from({ length: 4 }, (_, i) => ({ id: `cum-a-${i}`, user: `用户${i}`, text: '普通咨询' })) })
  assert.ok(service.timerDue > now, '累计不足 10 条时延迟 2 秒触发')
  service.ingest({ ...batch, url: 'https://live.douyin.com/67890', comments: Array.from({ length: 6 }, (_, i) => ({ id: `cum-b-${i}`, user: `用户${i}`, text: '普通咨询' })) })
  assert.equal(service.timerDue, now, '累计达到 10 条时立即触发一批')
  stopTimer(service)
  await service.drain()
  assert.equal(service.summary().counts.done, 13)

  // Five complaints across three nicknames trigger one persistent issue card + top_negative_issue + cooldown.
  service.ingest({ ...batch, url: 'https://live.douyin.com/67890', comments: Array.from({ length: 5 }, (_, i) => ({ id: `negative-${i}`, user: `昵称${i % 3}`, text: '太贵了' })) }); stopTimer(service)
  service.analyze = async comments => comments.map(c => ({ id: c.id, sentiment: 'negative', purchase_intent: 'medium', tags: ['price_objection'], reason: '明确表达价格异议' }))
  await service.drain()
  const activeAlerts = service.alerts()
  assert.equal(activeAlerts.length, 1)
  assert.equal(activeAlerts[0].tag, 'price_objection')
  assert.ok(activeAlerts[0].percent > 0 && activeAlerts[0].total_5m >= 5)
  assert.equal(service.summary().top_negative_issue?.tag, 'price_objection')
  assert.equal(service.summary().top_negative_issue?.count, 5)

  // Acknowledging alert puts it into 5-minute cooldown, preventing repeated noise.
  service.acknowledgeAlert('price_objection')
  assert.equal(service.alerts().length, 0, '确认冷却后 5 分钟内不再重复提醒同类负面')

  // Alert ratio guard: 5 complaints out of >100 done comments in 5m (<5%) should NOT trigger.
  service.ingest({ ...batch, url: 'https://live.douyin.com/99999', comments: [
    ...Array.from({ length: 5 }, (_, i) => ({ id: `ratio-neg-${i}`, user: `负面${i}`, text: '太贵' })),
    ...Array.from({ length: 110 }, (_, i) => ({ id: `ratio-ok-${i}`, user: `观众${i}`, text: '什么时候发货' })),
  ] }); stopTimer(service)
  service.analyze = async comments => comments.map(c => c.id.startsWith('ratio-neg-')
    ? { id: c.id, sentiment: 'negative', purchase_intent: 'none', tags: ['price_objection'], reason: '价格异议' }
    : { id: c.id, ...classification })
  while (service.summary().counts.pending > 0) await service.drain()
  assert.equal(service.alerts().length, 0, '占比低于 5% 的极低比例噪音不误触发集中负面提醒')

  const savedSession = service.session.id
  now += 300001
  assert.equal(service.summary({ window: '5m' }).counts.total, 0)
  assert.equal(service.alerts().length, 0)
  await service.close(); service = null

  restored = await new CommentAnalysis(join(directory, 'unit'), { ...options, config: () => ({ ...config, enabled: true }) }).initialize()
  assert.equal(restored.session.id, savedSession)
  assert.equal(restored.summary().counts.total, 115, '重启后恢复原评论及分析结果')
  assert.equal(restored.list({ session_id: originalSession }).comments.find(c => c.id === pending.id).manual, true)
  // Stale session restored from disk should NOT accumulate disconnect gaps before connecting.
  restored.markGap('启动前未连接不应计入历史场次缺口')
  assert.equal(restored.summary().session.gaps, 0)

  // Strict JSON & malformed payload checks.
  await assert.rejects(analyzeComments([{ id: 'x', text: '测试' }], { key: 'test', model: DEFAULT_ANALYSIS_MODEL, request: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '{"results":[]}' } }] }) }), /数量不匹配/)
  await assert.rejects(analyzeComments([{ id: 'x', text: '测试' }], { key: 'test', model: DEFAULT_ANALYSIS_MODEL, request: async () => ({ choices: [{ finish_reason: 'stop', message: { content: '   ' } }] }) }), /JSON/)
  await assert.rejects(analyzeComments([{ id: 'x', text: '测试' }], { key: 'test', model: DEFAULT_ANALYSIS_MODEL, request: async () => ({ choices: [{ finish_reason: 'stop', message: { content: 'null' } }] }) }), /数量不匹配/)
  await assert.rejects(analyzeComments([{ id: 'x', text: '测试' }], { key: 'test', model: DEFAULT_ANALYSIS_MODEL, request: async () => ({ choices: [{ finish_reason: 'stop', message: { content: null } }] }) }), /未完整返回/)

  // End-to-end: real DOM reader + actual HTTP/SSE + browser UI + encrypted key storage.
  // DeepSeek traffic is redirected to this local fixture; no credentials or comments leave the machine.
  const requests = []
  modelServer = createServer(async (req, res) => {
    const parts = []; for await (const part of req) parts.push(part)
    const payload = JSON.parse(Buffer.concat(parts)); requests.push({ payload, authorization: req.headers.authorization })
    const comments = JSON.parse(payload.messages[1].content).comments
    const results = comments.map(c => {
      if (c.text.includes('贵')) return { id: c.id, sentiment: 'negative', purchase_intent: 'medium', tags: ['price_objection', 'discount'], reason: '嫌价格高，优惠后愿意购买' }
      if (c.text.includes('两件')) return { id: c.id, sentiment: 'neutral', purchase_intent: 'high', tags: ['link', 'wants_buy'], reason: '明确要求购买两件' }
      if (c.text.includes('一天就坏')) return { id: c.id, sentiment: 'negative', purchase_intent: 'none', tags: ['quality'], reason: '反讽质量差，买来一天就坏' }
      if (c.text.includes('物流太慢')) return { id: c.id, sentiment: 'mixed', purchase_intent: 'none', tags: ['product_praise', 'shipping'], reason: '认可商品但抱怨物流慢' }
      if (c.text.includes('什么时候发货')) return { id: c.id, sentiment: 'neutral', purchase_intent: 'medium', tags: ['shipping'], reason: '正常询问发货时间' }
      return { id: c.id, ...classification }
    })
    res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ results }) } }] }))
  })
  await new Promise(resolve => modelServer.listen(0, '127.0.0.1', resolve))
  globalThis.fetch = (url, options) => {
    if (String(url) === 'https://api.deepseek.com/chat/completions') return nativeFetch(`http://127.0.0.1:${modelServer.address().port}/chat/completions`, options)
    return nativeFetch(url, options)
  }
  browser = await chromium.launch({ headless: true })
  const fixture = await readFile(new URL('./fixtures/room.html', import.meta.url), 'utf8')
  const room = new RoomBrowser({ contextFactory: async () => {
    const context = await browser.newContext({ offline: true }); await context.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixture })); return context
  } })
  const controller = await new AssistantController(undefined, room).initialize({ hotkey: false })
  app = await createAssistantServer({ controller, port: 0 })
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } }), errors = []
  page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(15000)
  const root = new URL(app.url).origin
  const api = async (path, body = {}, adminToken = '') => {
    const response = await nativeFetch(root + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Assistant-Token': app.token, ...(adminToken ? { 'X-Admin-Token': adminToken } : {}) }, body: JSON.stringify(body) })
    return { response, data: await response.json() }
  }
  assert.equal((await api('/api/admin/comment-analysis/save', { model: DEFAULT_ANALYSIS_MODEL })).response.status, 401)
  await assert.rejects(controller.action('/api/comment-analysis/toggle', { enabled: true }), /API Key/)
  await page.goto(`${root}/admin?token=${app.token}`)
  await page.locator('#inpAdminPassword').fill('admin123'); await page.locator('#btnAdminLogin').click()
  await page.locator('#adminCommentAnalysisConfig').waitFor({ state: 'visible' })
  assert.ok(await page.locator('#adminAnalysisModelChips button').count() >= 2, 'Admin 提供常用 DeepSeek 模型快捷选项')
  const mainModel = controller.settings.model, mainKey = controller.key
  const testKey = 'sk-analysis-fixture-secret-9876'
  await page.locator('#adminAnalysisKey').fill(testKey)
  await page.locator('#adminAnalysisTest').click()
  await page.waitForFunction(() => document.getElementById('adminAnalysisStatus').textContent.includes('连接成功'))
  assert.equal(controller.analysisKey, '', '测试草稿不会保存密钥')
  await page.locator('#adminAnalysisSave').click()
  await page.waitForFunction(() => document.getElementById('adminAnalysisKeyBadge').textContent.includes('已加密保存'))
  assert.equal(controller.settings.model, mainModel); assert.equal(controller.key, mainKey)
  assert.equal(await page.locator('#adminAnalysisKey').inputValue(), '')
  const storedConfig = await readFile(join(process.env.LIVE_ASSISTANT_DATA, 'config.json'), 'utf8')
  assert.ok(!storedConfig.includes(testKey)); assert.ok(JSON.parse(storedConfig).settings.analysis_api_key_protected)
  assert.ok(!JSON.stringify(controller.state()).includes(testKey)); assert.ok(!('analysis_api_key_protected' in controller.state().settings))
  assert.ok(!JSON.stringify(controller.adminState()).includes(testKey))
  await page.screenshot({ path: join(directory, 'admin-analysis.png'), fullPage: true })
  await controller.action('/api/open-room', { room_url: 'https://live.douyin.com/12345' })
  await page.locator('#btnAdminBackToWorkspace').click()
  await controller.action('/api/start', { settings: { reply_audio: false, broadcast_enabled: false, comment_replies_enabled: false } })
  await page.waitForFunction(() => document.getElementById('tab-overview').dataset.stage === 'live')
  await page.locator('#analysisShowResults').click()
  assert.equal(await page.locator('#rawCommentsView').isVisible(), false)
  await page.locator('#chkCommentAnalysis').check()
  await waitUntil(() => controller.analysis.summary().counts.done >= 2)
  assert.equal(controller.settings.comment_replies_enabled, false)
  assert.equal(requests.every(r => r.payload.model === DEFAULT_ANALYSIS_MODEL && r.authorization === `Bearer ${testKey}`), true)
  assert.equal(requests.every(r => r.payload.response_format.type === 'json_object'), true)
  assert.equal(requests.every(r => JSON.parse(r.payload.messages[1].content).comments.every(c => !('user' in c))), true, '只发送正文和内部 ID，不发送昵称')

  await room.page.evaluate(() => {
    window.addComment('意向观众', '在哪下单？我要两件', 'buy-2')
    window.addComment('价格观众', '太贵了，便宜点我就买', 'price-1')
    window.addComment('反讽观众', '真厉害，买回来一天就坏了', 'sarcasm-1')
    window.addComment('混合观众', '东西不错，就是物流太慢', 'mixed-1')
    window.addComment('咨询观众', '什么时候发货', 'inquiry-1')
  })
  await room.inspect(); await waitUntil(() => controller.analysis.summary().counts.done === 7)
  const count = controller.analysis.summary().counts.total
  await room.inspect(); await room.inspect(); assert.equal(controller.analysis.summary().counts.total, count)

  // Verify tab badge shows unviewed high-intent count and overview displays top negative issue.
  await page.waitForFunction(() => document.getElementById('analysisTabBadge')?.textContent?.includes('1 高意向'))
  await page.waitForFunction(() => document.getElementById('analysisMetrics')?.textContent?.includes('最多负面问题'))
  await page.waitForFunction(() => document.getElementById('analysisComments').textContent.includes('高购买意向'))

  // Selecting negative reveals negative issue sub-filter chips (质量、物流、售后等).
  await page.locator('#analysisFilter').selectOption('negative')
  await page.waitForFunction(() => !document.getElementById('analysisSubFilters').hidden && document.getElementById('analysisSubFilters').textContent.includes('质量问题'))
  await page.waitForFunction(() => document.querySelectorAll('#analysisComments article').length === 2)
  await page.locator('#analysisSubFilters button[data-sub-tag="price_objection"]').click()
  await page.waitForFunction(() => document.querySelectorAll('#analysisComments article').length === 1)
  assert.match(await page.locator('#analysisComments').textContent(), /太贵了/)

  // Manual correction updates stats immediately.
  await page.locator('#analysisComments button').filter({ hasText: '纠正分析' }).click()
  await page.locator('#analysisEditSentiment').selectOption('mixed')
  await page.locator('#analysisEditReason').fill('人工核对属于正负混合')
  await page.locator('#analysisSaveCorrection').click()
  await page.waitForFunction(() => document.getElementById('analysisCorrection').hidden)
  assert.equal(controller.analysis.summary().counts.mixed, 2)

  // Clear filters and verify clicking a tag badge filters comments directly.
  await page.locator('#analysisClearFilters').click()
  await page.waitForFunction(() => document.getElementById('analysisComments').textContent.includes('人工纠正'))
  await page.locator('#analysisComments button.analysis-label').filter({ hasText: '质量问题' }).first().click()
  await page.waitForFunction(() => document.getElementById('analysisTag').value === 'quality' && document.querySelectorAll('#analysisComments article').length === 1)
  await page.locator('#analysisClearFilters').click()
  await page.waitForFunction(() => document.querySelectorAll('#analysisComments article').length === 7)

  // Verify expand/collapse full-panel mode works cleanly.
  await page.locator('#analysisExpandBtn').click()
  assert.equal(await page.locator('#analysisView').evaluate(el => el.classList.contains('is-expanded')), true)
  await page.locator('#analysisExpandBtn').click()
  assert.equal(await page.locator('#analysisView').evaluate(el => el.classList.contains('is-expanded')), false)

  // Verify layout scrolling & zero horizontal overflow.
  await page.locator('#analysisView').evaluate(el => el.scrollTop = 0)
  const layout = await page.locator('#analysisView').evaluate(el => ({ height: el.clientHeight, scrollHeight: el.scrollHeight, width: el.clientWidth, scrollWidth: el.scrollWidth }))
  assert.ok(layout.height > 100 && layout.scrollHeight > layout.height, '分析面板可滚动访问全部内容')
  assert.ok(layout.scrollWidth <= layout.width + 1, '分析面板没有横向溢出')
  const output = 'artifacts/comment-analysis'; await mkdir(output, { recursive: true })
  await page.screenshot({ path: `${output}/workbench.png` })
  await page.locator('#analysisView').evaluate(el => el.scrollTop = el.scrollHeight)
  await page.screenshot({ path: `${output}/results.png` })

  // Disabling the analysis service keeps collection/replies independent and retains history.
  await page.locator('#chkCommentAnalysis').uncheck()
  await waitUntil(() => !controller.settings.comment_analysis_enabled)
  await room.page.evaluate(() => window.addComment('暂停后观众', '暂不分析这条', 'disabled'))
  await room.inspect(); assert.equal(controller.analysis.summary().counts.total, count)
  const beforeSwitch = controller.analysis.session.id
  await controller.action('/api/comment-analysis/toggle', { enabled: true })
  await waitUntil(() => controller.analysis.summary().counts.done === count + 1)
  await controller.action('/api/comment-analysis/new-session')
  assert.notEqual(controller.analysis.session.id, beforeSwitch)
  assert.equal(controller.analysis.list({ session_id: beforeSwitch }).total, count + 1)
  await page.reload(); await page.waitForFunction(() => document.getElementById('inpProdPoints')?.value)
  assert.equal(controller.analysis.list({ session_id: beforeSwitch }).total, count + 1)
  assert.deepEqual(errors, [])

  const adminLogin = await api('/api/admin/login', { username: 'admin', password: 'admin123' })
  const cleared = await api('/api/admin/comment-analysis/save', { api_key_action: 'clear' }, adminLogin.data.admin_token)
  assert.equal(cleared.data.admin_state.comment_analysis.has_api_key, false)
  assert.equal(controller.settings.comment_analysis_enabled, false)
  assert.equal(controller.settings.model, mainModel)
  console.log('评论分析验证通过：去重、空队列停眠、满10条触发、账号晚绑定、断连缺口、占比与冷却提醒、严格 JSON 校验、重试、人工纠正、负面细分、点击标签筛选、展开视图、场次隔离与恢复。')
} finally {
  globalThis.fetch = nativeFetch
  await app?.close(); await browser?.close()
  await service?.close(); await restored?.close()
  if (modelServer) await new Promise(resolve => modelServer.close(resolve))
  await rm(directory, { recursive: true, force: true })
}
