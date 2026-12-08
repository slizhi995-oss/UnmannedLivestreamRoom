import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const directory = await mkdtemp(join(tmpdir(), 'live-dev-smoke-'))
const child = spawn(process.execPath, ['scripts/dev.mjs'], { windowsHide: true, env: { ...process.env, LIVE_ASSISTANT_DATA: directory, LIVE_ASSISTANT_NO_OPEN: '1' }, stdio: ['pipe', 'pipe', 'pipe'] })
let output = '', url, browser
child.stdout.setEncoding('utf8').on('data', text => { output += text; url = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=[A-Za-z0-9_-]+/)?.[0] })
child.stderr.setEncoding('utf8').on('data', text => { output += text })
try {
  const deadline = Date.now() + 20000
  while (!url) { if (Date.now() > deadline || child.exitCode !== null) throw new Error('开发服务未就绪：' + output); await delay(100) }
  browser = await chromium.launch({ headless: true })
  const page = await browser.newPage(), errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(url); await page.waitForFunction(() => document.getElementById('inpProdName')?.value)
  await page.locator('#btnWelcomeSkip').click()
  await page.locator('.nav-item[data-tab="product"]').click()
  await page.locator('#inpProdPrice').fill('7元/包')
  await page.locator('#btnSaveProduct').click(); await page.waitForFunction(() => document.getElementById('unsavedBadge').hidden)
  await page.reload(); await page.waitForFunction(() => document.getElementById('inpProdPrice')?.value === '7元/包'); await page.locator('#btnWelcomeSkip').click()
  await page.locator('#btnProbe').click(); await page.waitForFunction(() => document.getElementById('selDetectedVoices')?.options.length > 0)
  // Verify the original Windows OCR pipeline against a known Chinese fixture image.
  const fixture = await browser.newPage({ viewport: { width: 600, height: 160 } })
  await fixture.setContent('<body style="margin:0;background:white;font:28px Microsoft YaHei;color:black"><div style="padding:24px">小明：多少钱一包</div></body>')
  const image = join(directory, 'ocr.png'); await fixture.screenshot({ path: image })
  const { WindowsBridge } = await import('../backend/src/windows.js')
  const ocr = await new WindowsBridge().call('ocr', { image, language: 'zh-Hans-CN' })
  if (!ocr.lines.join('').replace(/\s+/g, '').includes('多少钱一包')) throw new Error('Windows 中文 OCR 集成未识别测试文本')
  if (errors.length) throw new Error(errors.join('\n'))
  const stopped = new Promise(resolve => child.once('close', resolve))
  await page.locator('#btnShutdown').click()
  await Promise.race([stopped, delay(10000).then(() => { throw new Error('开发服务未随关闭操作退出') })])
  console.log(JSON.stringify({ devProxy: 'passed', refreshWithSessionToken: 'passed', systemProbe: 'passed', chineseOcr: 'passed', shutdown: 'passed', errors }, null, 2))
} finally {
  await browser?.close()
  if (child.exitCode === null) child.kill('SIGINT')
  await rm(directory, { recursive: true, force: true })
}
