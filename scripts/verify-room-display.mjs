import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { PNG } from 'pngjs'
import { AssistantController } from '../backend/src/controller.js'
import { RoomBrowser } from '../backend/src/room-browser.js'
import { createAssistantServer } from '../backend/src/server.js'

const data = await mkdtemp(join(tmpdir(), 'room-display-'))
process.env.LIVE_ASSISTANT_DATA = data
const browser = await chromium.launch({ headless: true })
const fixture = await readFile(new URL('./fixtures/room.html', import.meta.url), 'utf8')
const room = new RoomBrowser({ contextFactory: async () => {
  const context = await browser.newContext({ offline: true })
  await context.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }))
  return context
} })
const controller = await new AssistantController({ protect: async () => '' }, room).initialize({ hotkey: false })
controller.settings.work_mode = 'desktop'
const app = await createAssistantServer({ controller, port: 0 })
const output = 'artifacts/room-display'
await mkdir(output, { recursive: true })
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 930 } })
  const errors = [], measurements = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.url)
  await page.waitForFunction(() => document.getElementById('inpProdPoints')?.value)
  await page.locator('#btnWelcomeLogin').click()
  await page.locator('#inpRoomUrl').fill('https://live.douyin.com/12345')
  const connected = page.waitForResponse(response => response.url().endsWith('/api/open-room') && response.ok())
  await page.locator('#btnOpenRoom').click()
  await connected
  await room.page.waitForURL('https://live.douyin.com/12345')
  // A desktop page with comments at the far right and a marker at the bottom.
  // The screenshots must show both markers, without letterboxing or scrolling.
  await room.page.addStyleTag({ content: `
    html,body{margin:0;min-width:1280px;height:100%;overflow:hidden;background:rgb(24,40,64);color:white}
    main>h1{padding:40px}.chatroom{box-sizing:border-box;position:fixed;right:0;top:0;bottom:0;width:320px;border:0;background:rgb(48,96,144)}
    textarea{box-sizing:border-box;max-width:100%}
    #bottom-edge{position:fixed;right:0;bottom:0;width:100px;height:60px;background:rgb(32,192,128)}
  ` })
  await room.page.evaluate(() => { const marker = document.createElement('div'); marker.id = 'bottom-edge'; document.body.append(marker) })
  await page.locator('#btnStart').click()
  await page.waitForFunction(() => document.getElementById('tab-overview').dataset.stage === 'live')
  const preview = page.locator('#liveRoomPreview')
  const checkDisplay = async label => {
    await page.evaluate(async () => {
      await Promise.all(document.getAnimations().map(a => a.finished.catch(() => {})))
    })
    await page.waitForFunction(() => {
      const screen = document.querySelector('.live-preview-screen'), img = screen?.querySelector('img')
      return img?.naturalWidth > 0 && Math.abs(img.naturalWidth / img.naturalHeight - screen.clientWidth / screen.clientHeight) < 0.004
    })
    const m = await preview.locator('.live-preview-screen').evaluate(el => {
      const img = el.querySelector('img')
      return { fit: getComputedStyle(img).objectFit, width: el.clientWidth, height: el.clientHeight, naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight,
        overflowX: el.firstElementChild.scrollWidth - el.firstElementChild.clientWidth,
        overflowY: el.firstElementChild.scrollHeight - el.firstElementChild.clientHeight }
    })
    assert.equal(m.fit, 'contain', `${label}: preserve image proportions`)
    assert.equal(m.overflowX, 0, `${label}: no horizontal scrolling`)
    assert.equal(m.overflowY, 0, `${label}: no vertical scrolling`)
    assert.ok(m.naturalWidth >= 1280, `${label}: preserve desktop layout`)
    const png = PNG.sync.read(await preview.locator('.live-preview-screen').screenshot({ path: `${output}/${label}.png` }))
    const pixel = (x, y) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 3)]
    const close = (actual, expected) => actual.every((value, i) => Math.abs(value - expected[i]) < 25)
    assert.ok(close(pixel(png.width - 15, Math.floor(png.height / 2)), [48, 96, 144]), `${label}: entire right comment panel must be visible`)
    assert.ok(close(pixel(png.width - 15, png.height - 15), [32, 192, 128]), `${label}: bottom-right page edge must be visible`)
    assert.ok(close(pixel(20, Math.floor(png.height / 2)), [24, 40, 64]), `${label}: page fills left edge without blank bars`)
    if (!await page.evaluate(() => document.fullscreenElement?.id === 'liveRoomPreview')) {
      const layout = await page.evaluate(() => {
        const left = document.getElementById('liveRoomPreview').getBoundingClientRect()
        const right = document.getElementById('liveScriptPanel').getBoundingClientRect()
        const workspace = document.getElementById('liveRoomCard').getBoundingClientRect()
        const main = document.querySelector('.main-content')
        return { ratio: left.width / right.width, inside: workspace.top >= 0 && workspace.bottom <= innerHeight,
          scrollX: main.scrollWidth - main.clientWidth, scrollY: main.scrollHeight - main.clientHeight }
      })
      assert.ok(Math.abs(layout.ratio - 2) < 0.02, `${label}: live view occupies two thirds`)
      assert.ok(layout.inside && layout.scrollX <= 1 && layout.scrollY <= 1, `${label}: workspace must fit without page scrolling`)
    }
    measurements.push({ label, ...m })
  }
  assert.equal(await preview.getByRole('button', { name: /^(完整显示|铺满画面)$/ }).count(), 0)
  assert.ok(!(await preview.innerText()).includes('预览'))
  await checkDisplay('1920x930')
  await page.setViewportSize({ width: 1366, height: 768 })
  await checkDisplay('1366x768')
  await page.setViewportSize({ width: 1500, height: 1100 })
  await checkDisplay('1500x1100')
  await preview.getByRole('button', { name: '全屏', exact: true }).click()
  await page.waitForFunction(() => document.fullscreenElement?.id === 'liveRoomPreview')
  await checkDisplay('fullscreen')
  await preview.getByRole('button', { name: '全屏', exact: true }).click()
  await page.waitForFunction(() => !document.fullscreenElement)
  await checkDisplay('exit-fullscreen')
  await page.reload()
  await checkDisplay('reload')
  // Simultaneous requests with different sizes must receive their own dimensions.
  const headers = { 'X-Assistant-Token': app.token }
  const sizes = [{ width: 1600, height: 900 }, { width: 1280, height: 1200 }]
  const frames = await Promise.all(sizes.map(async size => {
    const response = await fetch(new URL(`/api/room/view/frame?target=room&width=${size.width}&height=${size.height}`, app.url), { headers })
    assert.equal(response.status, 200)
    return Buffer.from(await response.arrayBuffer()).toString('base64')
  }))
  const dimensions = await page.evaluate(async frames => Promise.all(frames.map(async frame => {
    const image = new Image(); image.src = `data:image/jpeg;base64,${frame}`; await image.decode()
    return { width: image.naturalWidth, height: image.naturalHeight }
  })), frames)
  assert.deepEqual(dimensions, sizes)
  for (const size of [{ width: 0, height: 900 }, { width: 5000, height: 900 }, { width: 1280.5, height: 900 }]) {
    await assert.rejects(room.viewFrame('room', size), /无效的直播画面尺寸/)
  }
  await assert.rejects(room.viewFrame('login', sizes[0]), /无效的直播画面尺寸/)
  // A stale backend must produce an actionable error and retain the last good
  // frame, rather than silently letterboxing or stretching a portrait capture.
  await checkDisplay('before-stale-backend')
  const lastGoodHeight = await preview.locator('img').evaluate(img => img.naturalHeight)
  const originalFrame = room.viewFrame.bind(room)
  try {
    room.viewFrame = target => originalFrame(target)
    await room.page.setViewportSize({ width: 1280, height: 1500 })
    await preview.getByRole('status').filter({ hasText: '直播画面尺寸未同步' }).waitFor()
    assert.notEqual(await preview.locator('img').evaluate(img => img.naturalHeight), 1500)
    assert.equal(await preview.locator('img').evaluate(img => img.naturalHeight), lastGoodHeight)
    assert.equal(await preview.locator('img').evaluate(img => getComputedStyle(img).objectFit), 'contain')
  } finally { room.viewFrame = originalFrame }
  await preview.getByRole('status').filter({ hasText: '直播画面尺寸未同步' }).waitFor({ state: 'hidden' })
  await checkDisplay('dimensions-recovered')
  assert.deepEqual(errors, [])
  const report = { measurements, concurrentCaptures: 'passed', invalidDimensions: 'passed', errors }
  await writeFile(`${output}/report.json`, JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  controller.stop()
  await browser.close()
  await app.close()
  await rm(data, { recursive: true, force: true })
}
