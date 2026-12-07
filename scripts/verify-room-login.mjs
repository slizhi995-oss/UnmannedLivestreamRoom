import assert from 'node:assert/strict'
import { readFile, mkdtemp, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { RoomBrowser } from '../backend/src/room-browser.js'
import { AssistantController } from '../backend/src/controller.js'
import { createAssistantServer } from '../backend/src/server.js'
import { wait } from '../backend/src/windows.js'

const directory = await mkdtemp(join(tmpdir(), 'live-room-login-'))
process.env.LIVE_ASSISTANT_DATA = directory
const fixture = await readFile(new URL('./fixtures/room.html', import.meta.url), 'utf8')
const browser = await chromium.launch({ headless: true })
const room = new RoomBrowser({ contextFactory: async () => {
  const context = await browser.newContext({ offline: true })
  await context.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }))
  return context
} })
const controller = await new AssistantController({ protect: async () => '' }, room).initialize({ hotkey: false })
controller.product.points = '本地登录恢复验证话术'
controller.engine.speakerFactory = () => ({ prepare: async () => ({ play: signal => wait(60000, signal) }), speak: async () => {} })
const app = await createAssistantServer({ controller, port: 0 })
try {
  await room.login()
  await room.connect('https://live.douyin.com/12345')
  const livePage = room.page
  const count = room.context.pages().length
  // Login must reuse the current live page even before its prompt is detected.
  room.info.status = 'waiting'
  await room.login()
  assert.equal(room.context.pages().length, count)
  assert.equal(room.page, livePage)
  assert.equal(room.viewPage('login'), livePage)
  assert.equal(room.state().status, 'ready')

  let shows = 0
  const originalShow = room.show.bind(room)
  room.show = async () => { shows++; return originalShow() }
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } })
  page.setDefaultTimeout(10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(app.url)
  await page.locator('#btnWelcomeLogin').click()
  await page.locator('#btnStart').click()
  await page.waitForFunction(() => document.querySelector('#liveRoomPreview img')?.naturalWidth > 0)
  await page.getByRole('button', { name: '打开外部直播窗口', exact: true }).click()
  assert.equal(shows, 1)
  assert.equal(room.context.pages().length, count)

  // Reproduce a recognized account with a logged-out live composer.
  await livePage.evaluate(() => {
    document.getElementById('messages').replaceChildren()
    const composer = document.getElementById('composer')
    window.savedComposer = composer.innerHTML
    composer.innerHTML = '<div>需先登录，才能开始聊天</div>'
  })
  await room.inspect()
  assert.equal(room.account.logged_in, true)
  assert.equal(room.state().status, 'login_required')
  await page.getByRole('button', { name: '停止并登录当前直播页', exact: true }).click()
  await page.locator('dialog[open]').waitFor()
  await page.waitForFunction(() => !document.querySelector('#loginPageText').disabled)
  assert.equal(controller.engine.running, false)
  assert.equal(room.viewPage('login'), livePage)
  await page.getByRole('button', { name: '完成登录，检测账号', exact: true }).click()
  await page.getByText('当前直播页仍需登录，请在直播页完成登录后再检测。', { exact: true }).waitFor()
  assert.equal(await page.locator('dialog[open]').count(), 1, '已识别账号不能提前关闭仍需登录的直播页')
  assert.equal(room.context.pages().length, count)

  // Completing login restores collection on the same page and closes the dialog.
  await livePage.evaluate(() => {
    document.getElementById('composer').innerHTML = window.savedComposer
    window.addComment('恢复后的观众', '怎么选笔', 'recovered-comment')
  })
  await room.inspectAccount()
  await page.locator('dialog[open]').waitFor({ state: 'hidden' })
  assert.equal(room.state().status, 'ready')
  await page.locator('#btnStart').click()
  await page.waitForFunction(() => document.querySelector('#liveRoomPreview img')?.naturalWidth > 0)
  await page.locator('#screenParsedComments').getByText('恢复后的观众：', { exact: true }).waitFor()
  assert.equal(await livePage.evaluate(() => window.submissions), 0)
  assert.deepEqual(errors, [])
  await mkdir('artifacts/room-login', { recursive: true })
  await page.screenshot({ path: 'artifacts/room-login/recovered.png', animations: 'disabled' })
  console.log('PASS: 同页登录、外部窗口复用、停止后登录、未登录时保留窗口、登录后恢复评论；未访问外网或发送评论。')
} finally {
  await app.close()
  await browser.close()
  await rm(directory, { recursive: true, force: true })
}
