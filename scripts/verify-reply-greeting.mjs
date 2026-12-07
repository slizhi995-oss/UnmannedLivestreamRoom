import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { LiveEngine } from '../backend/src/engine.js'
import { DEFAULT_PRODUCT, DEFAULT_SETTINGS } from '../backend/src/core.js'
import { FakeRoom } from './fixtures/fake-room.mjs'
import { wait } from '../backend/src/windows.js'

const answer = '铅笔售价12元。'
async function scenario(cancel) {
  const settings = { ...structuredClone(DEFAULT_SETTINGS), comment_replies_enabled: true, reply_mention: false, knowledge_doc_ids: ['pencil'], base_url: 'http://local.test', model: 'fake', poll_seconds: 2 }
  const room = new FakeRoom([{ id: 'first', user: '小明', text: '多少钱' }])
  const prepared = [], played = [], events = []
  let greetingEnd, answerStart, pauseDone, replyDone, disabledDone
  const paused = new Promise(resolve => { pauseDone = resolve })
  const replied = new Promise(resolve => { replyDone = resolve })
  const disabled = new Promise(resolve => { disabledDone = resolve })
  const engine = new LiveEngine({}, (kind, text) => {
    events.push({ kind, text })
    if (kind === 'comment_state' && text.includes('等待 0.3 秒')) pauseDone()
    if (kind === 'comment_state' && text.includes('语音回复已关闭')) disabledDone()
    if (kind === 'spoken_reply') { replyDone(); if (!cancel) engine.stop() }
  }, {
    room,
    modelFactory: () => ({ reply: async (product, question, signal) => { await wait(1700, signal); return answer } }),
    speakerFactory: () => ({ prepare: async (text, signal) => {
      // Include synthesis time; the answer must be ready before the greeting.
      await wait(50, signal)
      prepared.push(text)
      return { play: async signal => {
        signal.throwIfAborted()
        if (text === '小明宝贝') {
          assert.deepEqual(prepared, ['小明宝贝', answer])
          played.push(text)
          await wait(60, signal)
          greetingEnd = performance.now()
        } else {
          answerStart = performance.now()
          played.push(text)
        }
      } }
    } }),
  })
  engine.knowledge = { search: () => [{ filename: '铅笔.md', text: answer }] }
  const bounded = promise => {
    let timer
    return Promise.race([promise, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('验证超时')), 8000) })]).finally(() => clearTimeout(timer))
  }
  try {
    await engine.start(structuredClone(DEFAULT_PRODUCT), settings)
    await bounded(paused)
    assert.equal(engine.commentPriority, true, '短暂停顿期间仍保留答评优先级')
    if (cancel === 'stop') engine.stop()
    else if (cancel === 'disable') {
      await engine.configureRun({ ...settings, comment_replies_enabled: false })
      await bounded(disabled)
      assert.equal(engine.running, true, '关闭回复后仍保持评论监测')
      engine.stop()
    } else {
      room.comments.push({ id: 'second', user: '小红', text: '还有吗' })
      await bounded(replied)
      assert.ok(answerStart - greetingEnd >= 280 && answerStart - greetingEnd < 900, '称呼播放完成后约0.3秒开始回答，不能保留原来的一秒停顿')
      assert.ok(events.some(event => event.kind === 'comment' && event.text.startsWith('小红')), '停顿期间继续采集评论')
    }
    await bounded(engine.completion)
    assert.deepEqual(played, cancel ? ['小明宝贝'] : ['小明宝贝', answer])
    assert.equal(events.filter(event => event.kind === 'spoken_reply').length, cancel ? 0 : 1)
    assert.equal(events.some(event => event.kind === 'error'), false)
  } finally {
    engine.stop()
    await engine.completion
  }
}
await scenario()
await scenario('stop')
await scenario('disable')
console.log('PASS: 昵称宝贝 → 播放结束后等待0.3秒 → 回答；等待期间继续采集，停止和关闭回复均取消后续回答。')
