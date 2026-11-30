import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { liveRoomUrl, desktopRoomUrl, sharedPageTarget, resolveSharedRoom } from '../src/room-links.js'
import { RoomBrowser } from '../src/room-browser.js'

const short = 'https://v.douyin.com/SZuVr4vAU5g/'
const mobile = 'https://webcast.amemv.com/douyin/webcast/reflow/7713868908020763442?sec_user_id=MS4wLjABAAAA_fixture_owner&share_user_id=123'
const profile = 'https://www.douyin.com/user/MS4wLjABAAAA_fixture_owner'
const desktop = 'https://live.douyin.com/743921776257?anchor_id=123'
const html = await readFile(new URL('./fixtures/room.html', import.meta.url), 'utf8')

test('完整抖音分享文案、转义冒号和移动分享落地页均可解析', () => {
  assert.equal(liveRoomUrl('0- #在抖音，记录美好生活#【YY_hjk】正在直播，复制 https\\://v.douyin.com/SZuVr4vAU5g/ 2@1.com :8pm'), short)
  assert.equal(liveRoomUrl(mobile), mobile)
  assert.equal(desktopRoomUrl(mobile), null)
  for (const value of ['https://webcast.amemv.com.evil.example/douyin/webcast/reflow/123', 'https://webcast.amemv.com/not-a-live/123', 'https://v.douyin.com@evil.example/a/', 'https://v.douyin.com:444/a/', 'https://live.douyin.com/user/123']) assert.throws(() => liveRoomUrl(value))
})

test('仅采纳明确的电脑端房间地址，绝不把 reflow 长 ID 当作房间号', () => {
  assert.equal(sharedPageTarget(mobile, []), null)
  assert.equal(sharedPageTarget(mobile + '&web_rid=456', []), 'https://live.douyin.com/456')
  assert.equal(sharedPageTarget(mobile, [{ href: 'https://evil.example/123', text: '观看直播' }]), null)
  assert.equal(sharedPageTarget(profile, [{ href: desktop, text: '' }], '123', true), desktop)
  assert.equal(sharedPageTarget(profile, [{ href: 'https://live.douyin.com/999', text: '推荐主播' }], '123', true), null)
  assert.equal(sharedPageTarget(profile, [{ href: 'https://live.douyin.com/999?anchor_id=999', text: '正在直播' }], '123', true), null)
  const sessionId = '7713868908020763442'
  const roomEntry = `https://live.douyin.com/743921776257?room_id=${sessionId}&enter_from_merge=web_others_homepage`
  assert.equal(sharedPageTarget(profile, [{ href: roomEntry, text: '直播中' }], '123', true, sessionId), roomEntry)
  assert.equal(sharedPageTarget(profile, [{ href: 'https://live.douyin.com/999?room_id=999', text: '直播中' }], '123', true, sessionId), null)
  assert.equal(sharedPageTarget(mobile, [{ href: 'https://live.douyin.com/999', text: '推荐主播' }]), null)
  assert.equal(sharedPageTarget(mobile, [{ href: desktop, text: '观看直播' }, { href: 'https://live.douyin.com/999', text: '观看直播' }]), null)
})

test('分享链接真实跳转形状：移动落地页 → 同一主播主页 → 电脑直播间，沿用登录会话', async () => {
  const browser = await chromium.launch({ headless: true })
  const visited = []
  const room = new RoomBrowser({ contextFactory: async () => {
    const context = await browser.newContext({ offline: true })
    await context.route('**/*', async route => {
      const url = route.request().url(); visited.push(url)
      if (url === short) return route.fulfill({ contentType: 'text/html', body: `<script>location.replace(${JSON.stringify(mobile)})</script>` })
      if (url === mobile) return route.fulfill({ contentType: 'text/html', body: '<p>暂时无法在该页面观看</p><p>打开抖音直播伴侣</p>' })
      if (url === profile) return route.fulfill({ contentType: 'text/html', body: '<h1>YY_hjk</h1><a href="https://live.douyin.com/743921776257?room_id=7713868908020763442">直播中</a><a href="https://live.douyin.com/999?room_id=999">推荐直播</a>' })
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
    })
    return context
  } })
  try {
    await room.login()
    const context = room.context
    const state = await room.connect(short)
    assert.equal(state.url, 'https://live.douyin.com/743921776257?room_id=7713868908020763442'); assert.equal(state.status, 'ready')
    assert.equal(room.context, context); assert.equal(state.account.nickname, '登录测试号')
    assert.ok(visited.includes(mobile)); assert.ok(visited.includes(profile))
    assert.ok(!visited.some(url => url.startsWith('https://live.douyin.com/7713868908020763442')))
    assert.equal(room.boundKey, 'room:743921776257')
    const expired = 'https://v.douyin.com/ExpiredFixture/'
    await room.context.route(expired, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<p>直播已结束</p>' }))
    await assert.rejects(room.connect(expired), /直播已结束/)
    assert.equal(room.state().connected, false); assert.equal(room.state().status, 'error')
    assert.equal(room.state().send_found, false); assert.deepEqual(room.state().comments, [])
  } finally { await room.close(); await browser.close() }
})

test('分享解析等待客户端跳转，失效、验证、外站和停止均不误报连接成功', async t => {
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({ offline: true })
  let body = ''
  await context.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body }))
  const page = await context.newPage()
  const navigate = url => page.goto(url, { waitUntil: 'domcontentloaded' })
  try {
    await t.test('客户端稍后跳转到电脑房间', async () => {
      body = `<script>setTimeout(()=>location.href=${JSON.stringify(desktop)},100)</script>`
      await navigate(short)
      assert.equal(await resolveSharedRoom(page, { navigate, timeout: 2000 }), desktop)
    })
    await t.test('移动页有明确电脑入口直接连接', async () => {
      body = `<a href="${desktop}">观看直播</a>`
      await navigate(mobile)
      assert.equal(await resolveSharedRoom(page, { navigate, timeout: 2000 }), desktop)
    })
    await t.test('没有电脑入口时不伪造房间地址', async () => {
      body = '<p>暂时无法在该页面观看</p>'
      await navigate(mobile)
      await assert.rejects(resolveSharedRoom(page, { navigate, timeout: 1000 }), /已识别分享中的主播.*未找到可用的电脑端直播入口/)
      assert.equal(page.url(), profile)
    })
    await t.test('下播提示和平台验证分别说明原因', async () => {
      body = '<p>直播已结束</p>'; await navigate(mobile)
      await assert.rejects(resolveSharedRoom(page, { navigate }), /直播已结束/)
      body = '<div id="captcha-panel">请验证</div>'; await navigate(mobile)
      await assert.rejects(resolveSharedRoom(page, { navigate }), /安全验证/)
    })
    await t.test('隐藏或透明的验证码组件不阻止正常跳转', async () => {
      for (const hidden of [
        '<div id="captcha-panel" hidden>请完成安全验证</div>',
        '<div style="display:none"><div id="captcha-panel">请完成安全验证</div></div>',
        '<iframe src="about:blank#captcha" style="width:0;height:0;border:0"></iframe>',
        '<div style="opacity:0"><div id="captcha-panel">备用组件</div></div>',
      ]) {
        body = hidden + `<script>setTimeout(()=>location.href=${JSON.stringify(desktop)},300)</script>`
        await navigate(short)
        assert.equal(await resolveSharedRoom(page, { navigate, timeout: 2000 }), desktop)
      }
    })
    await t.test('拒绝外部地址，取消后不会继续导航', async () => {
      body = ''; await navigate('https://evil.example/123')
      await assert.rejects(resolveSharedRoom(page, { navigate }), /非直播页面/)
      await navigate(mobile)
      const stop = new AbortController()
      const operation = resolveSharedRoom(page, { navigate, signal: stop.signal })
      setTimeout(() => stop.abort(), 50)
      await assert.rejects(operation, { name: 'AbortError' })
      assert.equal(page.url(), mobile)
    })
  } finally { await context.close(); await browser.close() }
})
