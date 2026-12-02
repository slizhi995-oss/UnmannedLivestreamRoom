import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { RoomBrowser } from '../src/room-browser.js'
import { liveRoomUrl, CommentTracker } from '../src/core.js'

const html = await readFile(new URL('./fixtures/room.html', import.meta.url), 'utf8')
export async function createTestRoom(browser) {
  let created = 0
  const room = new RoomBrowser({ contextFactory: async () => {
    created++
    const context = await browser.newContext()
    await context.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }))
    return context
  } })
  return { room, created: () => created }
}

test('抖音链接兼容关注页、分享文字和数字房间号，拒绝非直播页面', () => {
  assert.equal(liveRoomUrl('https://www.douyin.com/follow/live/743921776257?anchor_id=123'), 'https://live.douyin.com/743921776257?anchor_id=123')
  assert.equal(liveRoomUrl('12345'), 'https://live.douyin.com/12345')
  assert.throws(() => liveRoomUrl('https://www.douyin.com/user/someone'))
  assert.throws(() => liveRoomUrl('https://live.douyin.com.evil.example/123'))
})

test('房间浏览器：同账号登录、自动读评、变更监听、发言核验和状态恢复', async t => {
  const browser = await chromium.launch({ headless: true })
  const { room, created } = await createTestRoom(browser)
  try {
    await t.test('登录、解析房间均复用同一会话，登录账号与主播区分', async () => {
      await room.login()
      assert.equal(room.account.nickname, '登录测试号')
      assert.equal(room.account.logged_in, true)
      await room.connect('https://live.douyin.com/12345')
      assert.equal(created(), 1)
      assert.equal(room.state().chat_found, true); assert.equal(room.state().input_found, true)
      assert.equal(room.account.nickname, '登录测试号'); assert.notEqual(room.account.nickname, '主播号')
    })
    await t.test('无需坐标提取昵称和正文；系统礼物不作为评论', async () => {
      room.resetReading()
      const first = await room.read()
      assert.deepEqual(first.comments.map(c => [c.user, c.text]), [['观众甲', '多少钱'], ['观众乙', '多少抽']])
      assert.equal((await room.read()).comments.length, 0)
      await room.page.evaluate(() => { window.addComment('观众丙', '包邮吗', 'm3'); window.addComment('观众丁', '什么时候发货', 'm4').remove() })
      const batch = await room.read()
      assert.ok(batch.comments.some(c => c.id === 'm3'))
      assert.ok(batch.comments.some(c => c.id === 'm4'))
    })
    await t.test('内置画面复用登录和直播页面，支持中文输入且不触发提交', async () => {
      const frame = await room.viewFrame('room')
      assert.equal(frame[0], 0xff); assert.equal(frame[1], 0xd8)
      assert.ok((await room.viewFrame('login')).length > 100)
      const box = await room.page.locator('textarea').boundingBox(), viewport = room.page.viewportSize()
      const position = { x: (box.x + box.width / 2) / viewport.width, y: (box.y + box.height / 2) / viewport.height }
      await room.viewInput({ type: 'click', ...position })
      await room.viewInput({ type: 'text', text: '中文测试' })
      assert.equal(await room.page.locator('textarea').inputValue(), '中文测试')
      await room.viewInput({ type: 'key', key: 'ControlOrMeta+A' }); await room.viewInput({ type: 'key', key: 'Backspace' })
      assert.equal(await room.page.evaluate(() => window.submissions), 0)
      await assert.rejects(room.viewInput({ type: 'click', x: -1, y: 0 }), /坐标/)
      await assert.rejects(room.viewInput({ type: 'key', key: 'F12' }), /按键/)
    })
    await t.test('原生回复选中原评论，发送内容不手工拼接 @，目标不匹配或无入口不发送', async () => {
      const comment = { id: 'm1', user: '观众甲', text: '多少钱' }
      await room.page.locator('textarea').fill('人工未发送草稿')
      await assert.rejects(room.sendText('4元/支', '', undefined, comment), /已有未发送内容/)
      assert.equal(await room.page.locator('textarea').inputValue(), '人工未发送草稿')
      await room.page.locator('textarea').fill('')
      assert.equal(await room.sendText('4元/支', '', new AbortController().signal, comment), true)
      assert.deepEqual(await room.page.evaluate(() => window.replySubmissions.at(-1)), { id: 'm1', user: '观众甲', text: '4元/支' })
      await room.page.evaluate(() => { window.noNativeReply = true })
      await assert.rejects(room.sendText('禁止退回普通评论', '', undefined, comment), /原生.*回复/)
      await room.page.evaluate(() => { window.noNativeReply = false; window.wrongReplyTarget = '另一观众' })
      await assert.rejects(room.sendText('禁止回复错人', '', undefined, comment), /回复对象/)
      assert.equal(await room.page.evaluate(() => window.submissions), 1)
      await room.page.reload(); await room.inspect()
    })
    await t.test('打开直播窗口定位直播标签，保留验证页面与登录状态', async () => {
      const original = room.page.bringToFront.bind(room.page)
      const url = room.page.url()
      let shown = 0
      room.page.bringToFront = async () => { shown++; return original() }
      try {
        await room.accountPage.bringToFront()
        await room.show()
        assert.equal(shown, 1)
        assert.equal(room.page.url(), url)
        assert.equal(room.account.logged_in, true)
      } finally { room.page.bringToFront = original }
    })
    await t.test('直播页要求登录时，登录按钮直接显示同一直播标签，保留二维码和页面状态', async () => {
      const original = room.page.bringToFront.bind(room.page), accountPage = room.accountPage, liveUrl = room.page.url()
      let shown = 0
      room.page.bringToFront = async () => { shown++; return original() }
      try {
        await room.page.evaluate(() => { const tip=document.createElement('div');tip.setAttribute('role','dialog');tip.textContent='请扫码登录';document.body.append(tip) })
        await room.inspect()
        assert.equal(room.state().status, 'login_required')
        await room.login()
        assert.equal(shown, 1)
        assert.equal(room.accountPage, accountPage)
        assert.equal(room.page.url(), liveUrl)
        assert.equal(await room.page.getByRole('dialog').count(), 1)
        assert.match(room.account.message, /外部抖音窗口/)
      } finally { room.page.bringToFront = original; await room.page.reload(); await room.inspect() }
    })
    await t.test('原生 @ 用户实体保留用户 ID，不被 fill 替换为普通文本', async () => {
      await room.page.evaluate(() => {
        window.useNativeMention = true
        const editor = document.createElement('div'); editor.contentEditable = 'true'; editor.dataset.placeholder = '与大家互动一下...'; editor.style.cssText = 'width:400px;min-height:60px'
        document.querySelector('textarea').replaceWith(editor)
      })
      await room.inspect()
      assert.equal(await room.sendText('4元/支', '', undefined, { id: 'm1', user: '观众甲', text: '多少钱' }), true)
      assert.deepEqual(await room.page.evaluate(() => window.replySubmissions.at(-1)), { id: 'm1', user: '观众甲', text: '4元/支', nativeUserId: 'target-user-id' })
      await room.page.reload(); await room.inspect()
    })
    await t.test('不同消息 ID 的相同问题仍作为新消息，重复更新同 ID 去重', () => {
      const tracker = new CommentTracker({ replyExisting: true })
      const one = { user: '观众甲', text: '多少钱', id: 'a' }, two = { ...one, id: 'b' }
      assert.equal(tracker.observe([one]).length, 1); assert.equal(tracker.observe([one]).length, 0); assert.equal(tracker.observe([two]).length, 1)
    })
    await t.test('真实 Slate 输入后重建且移除占位符，仍定位输入框并保留原生回复实体', async () => {
      await room.page.evaluate(() => {
        window.useNativeMention = true
        const composer = document.getElementById('composer'); composer.className = 'webcast-chatroom___input-container'
        const editor = document.createElement('div'); editor.contentEditable = 'true'; editor.dataset.placeholder = '与大家互动一下...'; editor.style.cssText = 'width:400px;min-height:60px'
        document.querySelector('textarea').replaceWith(editor)
        editor.addEventListener('input', () => {
          const rebuilt = editor.cloneNode(true)
          rebuilt.removeAttribute('data-placeholder'); rebuilt.removeAttribute('data-live-assistant-input')
          editor.replaceWith(rebuilt)
        }, { once: true })
      })
      await room.inspect()
      assert.equal(await room.sendText('重建后仍可回复4元/支', '', undefined, { id: 'm1', user: '观众甲', text: '多少钱' }), true)
      assert.equal(room.state().input_found, true)
      assert.deepEqual(await room.page.evaluate(() => window.replySubmissions.at(-1)), { id:'m1', user:'观众甲', text:'重建后仍可回复4元/支', nativeUserId:'target-user-id' })
      await room.page.reload(); await room.inspect()
    })
    await t.test('提交前页面暂时不可用时清理自动草稿，下一条评论仍可回复', async () => {
      const original = room.snapshot.bind(room)
      room.snapshot = async (...args) => {
        const snapshot = await original(...args)
        if (await room.page.locator('textarea').inputValue() === '临时失败') return { ...snapshot, status: 'waiting' }
        return snapshot
      }
      try {
        await assert.rejects(room.sendText('临时失败', '', undefined, { id:'m1', user:'观众甲', text:'多少钱' }), /本条未发送/)
        assert.equal(await room.page.locator('textarea').inputValue(), '')
        assert.equal(await room.page.evaluate(() => window.submissions), 0)
        assert.equal(await room.sendText('恢复后4元/支', '', undefined, { id:'m1', user:'观众甲', text:'多少钱' }), true)
      } finally { room.snapshot = original }
      await room.page.reload(); await room.inspect()
    })
    await t.test('富文本输入后 SVG 发送按钮延迟启用，应等待按钮再点击，不能用回车换行代替发送', async () => {
      try {
        await room.page.evaluate(() => {
          const composer = document.getElementById('composer'); composer.className = 'webcast-chatroom___input-container'
          const editor = document.createElement('div'); editor.contentEditable = 'true'; editor.dataset.placeholder = '与大家互动一下...'; editor.style.cssText = 'width:400px;min-height:60px'
          document.querySelector('textarea').replaceWith(editor)
          const old = document.getElementById('send'), send = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
          send.id = 'send'; send.setAttribute('class','webcast-chatroom___send-btn btn-icon disable'); send.setAttribute('disabled',''); send.setAttribute('width','36'); send.setAttribute('height','36')
          send.addEventListener('click', event => { if (!send.hasAttribute('disabled')) old.onclick(event) })
          old.replaceWith(send)
          editor.addEventListener('keydown', event => { if (event.key === 'Enter') window.richEditorEnters = (window.richEditorEnters || 0) + 1 })
          editor.addEventListener('input', () => setTimeout(() => { send.removeAttribute('disabled'); send.classList.remove('disable') }, 450), { once:true })
        })
        await room.inspect()
        assert.equal(await room.sendText('按钮启用后自动发送', ''), true)
        assert.equal(await room.page.evaluate(() => window.richEditorEnters || 0), 0)
        assert.equal(await room.page.evaluate(() => window.submissions), 1)
      } finally { await room.page.reload(); await room.inspect() }
    })
    await t.test('发送按钮一直禁用时不按回车、不误报已提交，并清理自动草稿', async () => {
      try {
        await room.page.evaluate(() => {
          const editor = document.createElement('div'); editor.contentEditable = 'true'; editor.dataset.placeholder = '与大家互动一下...'; editor.style.cssText = 'width:400px;min-height:60px'
          document.querySelector('textarea').replaceWith(editor)
          document.getElementById('send').disabled = true
          editor.addEventListener('keydown', event => { if (event.key === 'Enter') window.richEditorEnters = 1 })
        })
        await room.inspect()
        await assert.rejects(room.sendText('按钮不可用', ''), /发送按钮未就绪/)
        assert.equal(await room.page.evaluate(() => window.submissions), 0)
        assert.equal(await room.page.evaluate(() => window.richEditorEnters || 0), 0)
        assert.equal((await room.page.locator('[contenteditable="true"]').innerText()).trim(), '')
      } finally { await room.page.reload(); await room.inspect() }
    })
    await t.test('等待发送按钮期间停止，不得在按钮稍后启用时补发', async () => {
      try {
        await room.page.evaluate(() => { document.getElementById('send').disabled = true })
        await room.inspect()
        const stopped = new AbortController()
        const sending = room.sendText('停止后不要发送', '', stopped.signal)
        const rejected = assert.rejects(sending, { name:'AbortError' })
        await room.page.waitForFunction(() => document.querySelector('textarea').value === '停止后不要发送')
        stopped.abort()
        await room.page.evaluate(() => { document.getElementById('send').disabled = false })
        await rejected
        assert.equal(await room.page.evaluate(() => window.submissions), 0)
      } finally { await room.page.reload(); await room.inspect() }
    })
    await t.test('自动填草稿并提交，只接受登录账号新增的匹配回复', async () => {
      assert.equal(await room.sendText('@观众甲 本场售价5元/包', '', new AbortController().signal), true)
      assert.equal(await room.page.evaluate(() => window.submissions), 1)
      assert.ok(room.state().account.logged_in)
    })
    await t.test('停止时不触发提交；输入框重建后自动重新定位', async () => {
      const stopped = new AbortController(); stopped.abort()
      await assert.rejects(room.sendText('取消', '', stopped.signal), { name: 'AbortError' })
      assert.equal(await room.page.evaluate(() => window.submissions), 1)
      await room.page.evaluate(() => { const old=document.querySelector('textarea'); const next=old.cloneNode(); old.replaceWith(next) })
      await room.inspect()
      assert.equal(room.state().input_found, true)
      assert.equal(await room.sendText('更换输入框后的消息', '', new AbortController().signal), true)
    })
    await t.test('房间被切换后禁止发言，重新连接可恢复', async () => {
      await room.page.goto('https://live.douyin.com/999')
      await assert.rejects(room.sendText('不能发到另一房间', ''), /其他页面/)
      await room.connect('https://live.douyin.com/12345')
      assert.equal(room.state().status, 'ready')
    })
    await t.test('账号在其他标签看播时不误报可读，重连只保留一个直播标签', async () => {
      const duplicate = await room.context.newPage()
      await duplicate.goto('https://live.douyin.com/12345')
      await room.page.evaluate(() => { const overlay=document.createElement('div');overlay.textContent='账号已在其他地方进入直播间';document.body.append(overlay) })
      const lost = await room.inspect()
      assert.equal(lost.status, 'session_conflict')
      assert.equal(lost.connected, false)
      assert.equal(lost.chat_found, false)
      assert.equal(lost.input_found, false)
      assert.deepEqual(lost.comments, [])
      assert.equal((await room.read()).ready, false)
      await room.connect('https://live.douyin.com/12345')
      assert.equal(duplicate.isClosed(), true)
      assert.equal(room.accountPage.isClosed(), false)
      assert.equal(room.state().connected, true)
      assert.equal(room.state().input_found, true)
    })
    await t.test('哈希样式页面自动从发言框和昵称结构查找评论列', async () => {
      await room.page.evaluate(() => {
        document.body.innerHTML = '<main><section><div class="x7Lz"><div><div><span>结构测试观众：</span><span>这个多少钱</span></div></div><footer><div contenteditable="true" data-placeholder="与大家互动一下...">与大家互动一下...</div><button>发送</button></footer></div></section></main>'
      })
      const snapshot = await room.inspect()
      assert.equal(snapshot.chat_found, true); assert.equal(snapshot.input_found, true)
      assert.ok(snapshot.comments.some(c => c.user === '结构测试观众' && c.text === '这个多少钱'))
      await room.page.reload(); await room.inspect()
    })
    await t.test('真实抖音容器结构：输入容器和列表同名前缀时仍提取观众评论', async () => {
      await room.page.evaluate(() => {
        document.body.innerHTML = '<div class="webcast-chatroom U2qEGdDQ"><div class="webcast-chatroom___list"><div data-index="0"><div class="webcast-chatroom___item"><div class="webcast-chatroom___item-wrapper"><div><span class="v8LY0gZF">kkk2019 </span><span class="cL385mHb">来了</span></div></div></div></div><div data-index="1"><div class="webcast-chatroom___item"><div class="webcast-chatroom___item-wrapper"><div><span class="v8LY0gZF">古顾谷：</span><span class="cL385mHb"><span class="webcast-chatroom___content-with-emoji-text">多少钱</span></span></div></div></div></div></div><div class="webcast-chatroom___input-container" id="chatInput"><div data-e2e="live-chatting"><div contenteditable="true" data-placeholder="与大家互动一下..."></div></div><svg class="webcast-chatroom___send-btn" width="36" height="36"></svg></div></div>'
      })
      const state = await room.inspect()
      assert.equal(state.connected, true)
      assert.equal(state.input_found, true)
      assert.equal(state.send_found, true)
      assert.deepEqual(state.comments, [{ user: '古顾谷', text: '多少钱' }])
      await room.page.reload(); await room.inspect()
    })
    await t.test('加载未完成不报已连接，空评论区也能自动识别，主播暂离显示真实原因', async () => {
      const pageUrl = room.page.url()
      const delayedUrl = 'https://live.douyin.com/555'
      await room.context.route(delayedUrl, route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<p>正在加载</p><script>setTimeout(() => { document.body.innerHTML = '<p>主播离开一会，请耐心等待</p><div data-e2e="chat-room"><div data-e2e="chat-list"></div><textarea placeholder="与大家互动一下..."></textarea></div>' }, 500)</script>` }))
      let sawWaiting = false
      const observe = state => { if (state.status === 'waiting') { sawWaiting = true; assert.equal(state.connected, false) } }
      room.on('state', observe)
      try {
        const state = await room.connect(delayedUrl)
        assert.equal(sawWaiting, true)
        assert.equal(state.connected, true)
        assert.equal(state.status, 'ready')
        assert.equal(state.input_found, true)
        assert.deepEqual(state.comments, [])
        assert.match(state.message, /主播暂时离开/)
        assert.match(state.message, /等待观众发言/)
      } finally { room.off('state', observe) }
      await room.connect(pageUrl)
    })
    await t.test('抖音直播首页不能当成已经进入目标直播间', async () => {
      await assert.rejects(room.connect('https://live.douyin.com/'), /没有进入目标直播间/)
      assert.equal(room.state().connected, false)
      await room.connect('https://live.douyin.com/12345')
    })
    await t.test('登录提示、验证和下播状态明确展示', async () => {
      await room.page.evaluate(() => {
        document.querySelector('textarea').hidden = true
        const tip = document.createElement('div'); tip.id = 'login-composer'; tip.textContent = '需先登录，才能开始聊天'
        document.querySelector('[data-e2e="chat-room"]').append(tip)
      })
      assert.equal((await room.inspect()).status, 'login_required')
      await room.page.evaluate(() => { document.querySelector('textarea').hidden = false; document.querySelector('#login-composer').remove() })
      await room.page.evaluate(() => { const el=document.createElement('div');el.setAttribute('role','dialog');el.textContent='请扫码登录';document.body.append(el) })
      assert.equal((await room.inspect()).status, 'login_required')
      await room.page.evaluate(() => { document.querySelector('[role=dialog]').remove(); const el=document.createElement('div');el.id='captcha-panel';el.textContent='请验证';document.body.append(el) })
      assert.equal((await room.inspect()).status, 'verification')
      await room.page.evaluate(() => { document.querySelector('#captcha-panel').remove();const el=document.createElement('p');el.textContent='直播已结束';document.body.append(el) })
      assert.equal((await room.inspect()).status, 'ended')
      assert.equal((await room.read()).ready, false)
      await room.page.evaluate(() => {
        [...document.querySelectorAll('p')].find(el => el.textContent === '直播已结束').remove()
        window.addComment('恢复后的观众', '多少钱', 'after-ended')
      })
      const recovered = await room.read()
      assert.equal(recovered.ready, true)
      assert.ok(recovered.comments.some(c => c.id === 'after-ended'))
    })
    await t.test('切换账号触发身份变更，关闭窗口清空运行中的连接状态', async () => {
      let changed = 0; room.on('account-changed', () => changed++)
      await room.accountPage.evaluate(() => { document.querySelector('[data-e2e="user-nickname"]').textContent='新登录账号';document.querySelector('[data-e2e="user-self"] a').href='/user/new-account' })
      await room.inspectAccount(); assert.equal(changed, 1); assert.equal(room.account.nickname, '新登录账号')
      await room.close(); assert.equal(room.state().connected, false); assert.equal(room.account.logged_in, false)
    })
  } finally { await room.close(); await browser.close() }
})
