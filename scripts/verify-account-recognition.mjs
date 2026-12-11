import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { RoomBrowser } from '../backend/src/room-browser.js'

const browser = await chromium.launch({ headless: true, channel: process.env.TEST_BROWSER_CHANNEL || 'chrome', chromiumSandbox: true })
let html = '', requests = 0
const room = new RoomBrowser({ headless: true, contextFactory: async () => {
  const context = await browser.newContext()
  await context.route('**/*', route => { requests++; return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html }) })
  return context
} })
const account = { uid: '123456789', secUid: 'current-account-sec-id', nickname: '当前登录测试号', uniqueId: 'fixture123', avatarUrl: 'https://example.invalid/self.png' }
const state = info => ({ app: { user: { isLogin: true, statusCode: 0, info } } })
const data = value => `<script id="RENDER_DATA" type="application/json">${encodeURIComponent(JSON.stringify(value))}</script>`
const avatar = href => `<a href="${href}"><span data-e2e="live-avatar" style="display:inline-block;width:40px;height:40px"><img alt="" src="https://example.invalid/self.png"></span></a>`
const menu = (id, name) => `<div hidden><div class="userMenuPanelShadowAnimation"><div>
  <div>${avatar(`/user/${id}?from=menu`)}<div><a href="/user/${id}?from=name">${name}</a><p>关注18 粉丝6</p></div></div>
  <div><a href="/user/${id}?tab=like">我的喜欢366</a><a href="/user/${id}?tab=history">观看历史30天内</a></div>
  <div><a href="/user/recommended-account">推荐作者</a><span>退出登录</span></div>
</div></div></div>`
const header = (id = 'self', name = account.nickname) => `<div id="douyin-header-menuCt"><div>${avatar(`/user/${id}`)}${menu(id, name)}</div></div>`
const paceData = info => `<script>self.__pace_f=self.__pace_f||[];self.__pace_f.push([1,${JSON.stringify(`0:{"pathname":"/","defaultHeaderUserInfo":${JSON.stringify(info)}}`)}])</script>`
const check = async body => {
  html = '<!doctype html><meta charset="utf-8">' + body
  room.account = { logged_in: false, nickname: '', user_id: '', platform_id: '', avatar_url: '', message: '' }
  room.observedAccounts = new WeakMap()
  await room.accountPage.goto('https://live.douyin.com/')
  await room.inspectAccount()
  return room.account
}
try {
  await room.ensureContext()
  room.accountPage = await room.context.newPage()
  // Exact structure observed on the real website: empty avatar alt, /user/self,
  // hidden menu, URI-encoded app.user.info with camelCase identity fields.
  let result = await check(header() + data(state(account)))
  assert.equal(result.logged_in, true)
  assert.equal(result.nickname, account.nickname)
  assert.equal(result.user_id, account.secUid)
  assert.equal(result.platform_id, account.uniqueId)
  assert.notEqual(result.user_id, 'self')

  result = await check(`<div id="douyin-header-menuCt">${avatar('/user/self')}</div>` + data(state(account)))
  assert.equal(result.logged_in, true, 'server-rendered current user works before the menu is ever opened')
  result = await check(`<div id="douyin-header-menuCt">${avatar('//www.douyin.com/user/self')}</div>` + paceData({ isLogin: true, info: { ...account, shortId: '$undefined' } }))
  assert.equal(result.logged_in, true, 'live.douyin.com Pace defaultHeaderUserInfo recognizes the signed-in user')
  assert.equal(result.user_id, account.secUid)
  assert.equal(result.platform_id, account.uniqueId)
  result = await check(`<div id="douyin-header-menuCt">${avatar('//www.douyin.com/user/self')}</div>` + paceData({ isLogin: false, info: { uid: '$undefined', secUid: '$undefined', nickname: '$undefined' } }))
  assert.equal(result.logged_in, false, 'live.douyin.com guest Pace data must not become a login')
  result = await check(header(account.secUid))
  assert.equal(result.logged_in, true, 'a concrete current-user link and its own hidden menu work without a profile response')
  assert.equal(result.user_id, account.secUid)

  result = await check(header() + data({ app: { user: { isLogin: false, statusCode: 0, info: account } } }))
  assert.equal(result.logged_in, false, 'guest bootstrap data must not become a login')
  result = await check(header() + data(state({ nickname: account.nickname })))
  assert.equal(result.logged_in, false, '/user/self is not a real account identifier')
  result = await check(header('self', '另一个账号') + data(state(account)))
  assert.equal(result.logged_in, false, 'stale bootstrap and current-menu nickname must agree for the self alias')
  result = await check(`<main>${avatar('/user/host-account')}<a href="/user/host-account">主播昵称</a></main>` + data(state(account)))
  assert.equal(result.logged_in, false, 'feed and host avatars cannot identify the signed-in user')
  result = await check(`<div id="douyin-header-menuCt">${avatar('/user/other-account')}</div>` + data(state(account)))
  assert.equal(result.logged_in, false, 'a different navigation ID cannot borrow the bootstrap identity')
  result = await check(`<div id="douyin-header-menuCt">${avatar('https://example.invalid/user/self')}</div>` + data(state(account)))
  assert.equal(result.logged_in, false, 'external-domain profile links are not login evidence')

  await check(header() + data(state(account)))
  html = '<div id="douyin-header-menuCt"><button>登录</button><div hidden>' + avatar('/user/self') + '</div></div>' + data(state(account))
  await room.accountPage.reload()
  await room.inspectAccount()
  assert.equal(room.account.logged_in, false, 'visible guest entry invalidates an old account even if hidden data remains')

  result = await check(header() + data(state(account)) + '<div role="dialog">登录抖音，扫码登录</div>')
  assert.equal(result.logged_in, false, 'an explicit login prompt still overrides identity data')
  await check(header() + data(state(account)))
  await room.accountPage.evaluate(() => { delete window.__liveAssistantRoom })
  await room.inspectAccount()
  assert.equal(await room.accountPage.evaluate(() => !!window.__liveAssistantRoom), true, 'an existing document gets its missing reader installed')
  assert.equal(room.account.logged_in, true)
  assert.ok(requests > 0)
  console.log('PASS: real Jingxuan layout, self alias, hidden menu, bootstrap identity, guest invalidation, stale/mismatched identity rejection, no host impersonation, missing-reader recovery; all requests intercepted locally.')
} finally { await room.close(); await browser.close() }
