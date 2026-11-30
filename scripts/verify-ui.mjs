import { chromium } from 'playwright'
import { PNG } from 'pngjs'
import { createServer, request as httpRequest } from 'node:http'
import { readFile, writeFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'

const directory = await mkdtemp(join(tmpdir(), 'live-ui-verify-'))
process.env.LIVE_ASSISTANT_DATA = directory
const controller = await new AssistantController({ protect: async () => '', call: async mode => mode === 'probe' ? { languages: ['zh-Hans-CN'], voices: ['测试音色'] } : { ok: true } }).initialize({ hotkey: false })
const app = await createAssistantServer({ controller, port: 0 })
const origin = new URL(app.url).origin
const legacy = createServer(async (req, res) => {
  if (req.url.startsWith('/api/')) {
    const headers = { ...req.headers, host: new URL(origin).host }
    if (headers.origin) headers.origin = origin
    const forward = httpRequest(origin + req.url, { method: req.method, headers }, response => { res.writeHead(response.statusCode, response.headers); response.pipe(res) })
    forward.on('error', () => res.destroy()); req.pipe(forward); req.on('close', () => { if (!req.complete) forward.destroy() }); return
  }
  try {
    let path = req.url.startsWith('/assets/') ? 'frontend/test/fixtures/legacy-ui/' + req.url.split('/').pop() : 'frontend/test/fixtures/legacy-ui/index.html'
    let data = await readFile(path)
    if (path.endsWith('index.html')) data = Buffer.from(data.toString().replace('<!--ASSISTANT_TOKEN-->', `<script>window.__ASSISTANT_TOKEN__=${JSON.stringify(app.token)}</script>`))
    res.writeHead(200, { 'Content-Type': path.endsWith('.css') ? 'text/css' : path.endsWith('.js') ? 'application/javascript' : 'text/html; charset=utf-8' }); res.end(data)
  } catch { res.writeHead(404); res.end() }
})
await new Promise(resolve => legacy.listen(0, '127.0.0.1', resolve))
const browser = await chromium.launch({ headless: true })
const output = 'artifacts/migration-ui'
await mkdir(output, { recursive: true })
const errors = [], results = []
try {
  const before = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 })
  const after = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 1 })
  after.on('pageerror', e => errors.push(e.message))
  await before.goto(`http://127.0.0.1:${legacy.address().port}/`)
  await after.goto(app.url)
  await Promise.all([before.locator('#inpProdName').inputValue().then(v => { if (!v) throw new Error('旧版未载入配置') }), after.waitForFunction(() => document.getElementById('inpProdName')?.value)])
  await after.locator('#btnWelcomeSkip').click()
  for (const tab of ['overview', 'product', 'screen', 'voice', 'ai', 'logs']) {
    await before.locator(`.nav-item[data-tab="${tab}"]`).click()
    await after.locator(`.nav-item[data-tab="${tab}"]`).click()
    await Promise.all([before.evaluate(() => document.fonts.ready), after.evaluate(() => document.fonts.ready)])
    await before.screenshot({ path: `${output}/before-${tab}.png`, animations: 'disabled' })
    await after.screenshot({ path: `${output}/after-${tab}.png`, animations: 'disabled' })
    const a = PNG.sync.read(await readFile(`${output}/before-${tab}.png`)), b = PNG.sync.read(await readFile(`${output}/after-${tab}.png`))
    let changed = 0
    for (let i = 0; i < a.data.length; i += 4) if (Math.max(...[0, 1, 2].map(j => Math.abs(a.data[i + j] - b.data[i + j]))) > 8) changed++
    const metrics = async page => page.evaluate(() => [...document.querySelectorAll('.tab-panel.active [id], .topbar [id]')].filter(el => el.getBoundingClientRect().width).map(el => {
      const r = el.getBoundingClientRect(), s = getComputedStyle(el)
      return { id: el.id, x: r.x, y: r.y, width: r.width, height: r.height, font: s.font, color: s.color, background: s.backgroundColor }
    }))
    const am = await metrics(before), bm = await metrics(after)
    const differences = am.filter(a => { const b = bm.find(x => x.id === a.id); return !b || JSON.stringify(a) !== JSON.stringify(b) })
    results.push({ tab, changedPixels: changed, ratio: changed / (a.width * a.height), differences: differences.map(a => ({ before: a, after: bm.find(b => b.id === a.id) })) })
  }
  // Exercise the migrated form, FAQ mode switch, preview, dirty state, navigation, logs and export.
  await after.locator('.nav-item[data-tab="product"]').click()
  await after.locator('#inpProdPrice').fill('8元/包')
  if (!(await after.locator('#unsavedBadge').isVisible())) throw new Error('修改后未显示待保存状态')
  await after.locator('#btnAddFaqRow').click()
  await after.locator('.faq-row').last().locator('.faq-kw').fill('测试关键词')
  await after.locator('.faq-row').last().locator('.faq-ans').fill('测试回复')
  await after.locator('#btnToggleFaqMode').click()
  if (!(await after.locator('#inpProdFaqRaw').inputValue()).includes('测试关键词|测试回复')) throw new Error('FAQ 模式切换丢失内容')
  await after.locator('#btnToggleFaqMode').click()
  await after.locator('#btnSaveProduct').click()
  await after.waitForFunction(() => document.getElementById('unsavedBadge').hidden)
  await after.locator('.nav-item[data-tab="ai"]').click()
  await after.locator('#inpLabQuestion').fill('多少钱')
  await after.locator('#btnPreviewQuestion').click()
  await after.waitForFunction(() => document.getElementById('labAnswerText').textContent.includes('8元/包'))
  await after.locator('.nav-item[data-tab="logs"]').click()
  await after.locator('#inpLogSearch').fill('配置')
  const downloadPromise = after.waitForEvent('download')
  await after.locator('#btnExportLogs').click(); const download = await downloadPromise
  if (!download.suggestedFilename().endsWith('.txt')) throw new Error('日志导出失败')
  // Cross-tab SSE keeps uncommitted form edits intact.
  await after.locator('.nav-item[data-tab="product"]').click()
  await after.locator('#inpProdName').fill('未保存的商品编辑')
  controller.record('log', '后台状态更新')
  await after.waitForFunction(() => document.getElementById('inpProdName').value === '未保存的商品编辑')
  if (errors.length) throw new Error(errors.join('\n'))
  await writeFile(`${output}/report.json`, JSON.stringify({ results, errors, interactions: 'passed' }, null, 2))
  console.log(JSON.stringify({ screenshots: output, results: results.map(({ tab, ratio, differences }) => ({ tab, ratio, metricDifferences: differences.length })), errors, interactions: 'passed' }, null, 2))
} finally {
  await browser.close(); legacy.closeAllConnections(); await new Promise(resolve => legacy.close(resolve)); await app.close(); await rm(directory, { recursive: true, force: true })
}
