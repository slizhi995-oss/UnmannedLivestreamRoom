import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_PRODUCT, DEFAULT_SETTINGS } from '../src/core.js'
import { LiveEngine } from '../src/engine.js'
import { WindowsBridge, DraftNotVerified, wait } from '../src/windows.js'
import { FakeRoom } from './fixtures/fake-room.js'

const settings = overrides => ({ ...structuredClone(DEFAULT_SETTINGS), region: [0, 0, 400, 200], own_names: '主播', text_replies_enabled: false, ...overrides })
const until = async (predicate, timeout = 4000) => { const deadline = Date.now() + timeout; while (!predicate()) { if (Date.now() > deadline) throw new Error('等待事件超时'); await wait(10) } }
test('仅预览不发文字，停止后不继续处理迟到的网页评论', async () => {
  const events = [], bridge = { checkCaptureRegion: async () => {}, ocr: async () => ['小明:多少钱'], sendText: () => assert.fail('预览不能发送') }
  const room = new FakeRoom([{ user: '小明', text: '多少钱' }])
  room.sendText = () => assert.fail('预览不能发送')
  const engine = new LiveEngine(bridge, (...event) => events.push(event), { room })
  await engine.start(DEFAULT_PRODUCT, settings(), '', '')
  await until(() => events.some(([kind]) => kind === 'preview'))
  engine.stop(); await engine.completion
  assert.equal(events.filter(([kind]) => kind === 'preview').length, 1)
  room.read = async () => { engine.stop(); return { ready: true, comments: [{ user: '观众乙', text: '多少钱' }], message: '' } }
  events.length = 0; await engine.start(DEFAULT_PRODUCT, settings(), '', ''); await engine.completion
  assert.equal(events.some(([kind]) => ['preview', 'submitted'].includes(kind)), false)
})
test('独立文字回复不中断整轮播报，循环播报期间不插播回复语音', async () => {
  const events = [], spoken = [], signals = []; let finishSegment, finishSend, speakers = 0
  const room = new FakeRoom([{ user: '小明', text: '多少钱' }])
  room.sendText = async () => {
    assert.equal(spoken.length, 1)
    assert.equal(signals[0].aborted, false)
    return new Promise(resolve => { finishSend = resolve })
  }
  const engine = new LiveEngine({}, (...event) => events.push(event), { room, speakerFactory: () => {
    speakers++
    return { speak: async (text, signal) => {
      spoken.push(text); signals.push(signal)
      await Promise.race([new Promise(resolve => { finishSegment = resolve }), wait(10000, signal)])
    } }
  } })
  try {
    await engine.start({ ...DEFAULT_PRODUCT, points: '第一段\n第二段' }, settings({ broadcast_enabled: true, text_replies_enabled: true, reply_audio: true }), '', '')
    await until(() => finishSend)
    assert.deepEqual(spoken, ['第一段\n第二段'])
    assert.equal(signals[0].aborted, false)
    finishSend(true)
    await until(() => events.some(([kind]) => kind === 'delivered'))
    assert.equal(spoken.length, 1)
    assert.equal(speakers, 1)
    assert.equal(events.some(([kind]) => kind === 'spoken_reply'), false)
    assert.equal(events.some(([kind, text]) => kind === 'broadcast_state' && text.includes('暂停')), false)
    finishSegment()
    await until(() => events.some(([kind, text]) => kind === 'broadcast_state' && text.includes('等待 5 秒')))
    assert.equal(spoken.length, 1)
  } finally { engine.stop(); finishSend?.(true); await engine.completion }
})

test('完整话术一次播放，结束后才计时 5 秒，下一轮复用预备音频且等待可立即停止', async () => {
  const events = [], plays = []; let prepared = 0, finishFirst, endedAt
  const engine = new LiveEngine({}, (...event) => events.push(event), { room: new FakeRoom(), speakerFactory: () => ({
    prepare: async (text, signal) => {
      prepared++; assert.equal(text, '第一段\n第二段'); signal.throwIfAborted()
      return { play: async signal => {
        plays.push(Date.now())
        if (plays.length === 1) { await new Promise(resolve => { finishFirst = resolve }); endedAt = Date.now() }
        else engine.stop()
      } }
    },
    speak: () => assert.fail('已准备的整轮音频不应逐段重新合成'),
  }) })
  try {
    await engine.start({ ...DEFAULT_PRODUCT, points: '第一段\n第二段' }, settings({ broadcast_enabled: true }), '', '')
    await until(() => finishFirst)
    await wait(100)
    assert.equal(events.some(([kind, text]) => kind === 'broadcast_state' && text.includes('轮播完')), false)
    finishFirst()
    await until(() => plays.length === 2, 6500)
    await engine.completion
    assert.ok(plays[1] - endedAt >= 4990, `轮间只等待了 ${plays[1] - endedAt}ms`)
    assert.equal(prepared, 1)
  } finally { engine.stop(); finishFirst?.(); await engine.completion }

  const stopping = new LiveEngine({}, (...event) => events.push(event), { room: new FakeRoom(), speakerFactory: () => ({ speak: async () => {} }) })
  try {
    events.length = 0
    await stopping.start(DEFAULT_PRODUCT, settings({ broadcast_enabled: true }), '', '')
    await until(() => events.some(([kind, text]) => kind === 'broadcast_state' && text.includes('等待 5 秒')))
    const stoppedAt = Date.now(); stopping.stop(); await stopping.completion
    assert.ok(Date.now() - stoppedAt < 1000)
    assert.equal(events.filter(([kind]) => kind === 'speech').length, 1)
  } finally { stopping.stop(); await stopping.completion }
})

test('回复 Agent 等待模型时仍采集新评论，停止后不发送迟到答案', async () => {
  const events = []; let finishModel, asked = false
  const room = new FakeRoom([{ id: 'question-a', user: '观众甲', text: '能介绍一下吗' }])
  room.sendText = () => assert.fail('停止后不能发送')
  const engine = new LiveEngine({}, (...event) => events.push(event), { room, modelFactory: () => ({ reply: async () => {
    asked = true
    return new Promise(resolve => { finishModel = resolve })
  } }) })
  try {
    await engine.start(DEFAULT_PRODUCT, settings({ text_replies_enabled: true, base_url: 'https://example.com/v1', model: 'test', poll_seconds: 2 }), '', '')
    await until(() => asked)
    room.comments = [{ id: 'question-b', user: '观众乙', text: '多少钱' }]
    await until(() => events.some(([kind, text]) => kind === 'comment' && text.includes('观众乙')))
    engine.stop(); finishModel('测试答案')
    await engine.completion
    assert.equal(events.some(([kind]) => kind === 'submitted'), false)
  } finally { engine.stop(); finishModel?.('测试答案'); await engine.completion }
})

test('发送无法确认时只暂停发送，继续采集评论和独立播报', async () => {
  const events = []
  const bridge = { validateTarget: async () => {}, checkCaptureRegion: async () => {}, ocr: async () => ['小明:多少钱'], sendText: async () => false }
  const room = new FakeRoom([{ user: '小明', text: '多少钱' }]); room.sendText = async () => false
  const engine = new LiveEngine(bridge, (...event) => events.push(event), { room, speakerFactory: () => ({ speak: (text, signal) => wait(10000, signal) }) })
  try {
    await engine.start(DEFAULT_PRODUCT, settings({ broadcast_enabled: true, text_replies_enabled: true, target: {} }), '', '')
    await until(() => events.some(([kind, text]) => kind === 'error' && text.includes('未在评论列表确认')))
    assert.equal(engine.running, true); assert.equal(engine.stopController.signal.aborted, false)
    assert.equal(events.some(([kind]) => kind === 'delivered'), false)
    room.comments = [{ id:'new-after-unconfirmed', user:'新观众', text:'多少钱' }]
    await until(() => events.some(([kind, text]) => kind === 'comment' && text.includes('新观众')), 5000)
    assert.equal(events.filter(([kind]) => kind === 'submitted').length, 1)
  } finally { engine.stop(); await engine.completion }
})

test('单条评论草稿核验失败后，后续评论照常回复且不中断正在播放的音频', async () => {
  const events = [], room = new FakeRoom([{ id:'first', user:'观众甲', text:'多少钱' }])
  let attempts = 0, playing = false
  room.sendText = async () => { attempts++; assert.equal(playing, true); if (attempts === 1) throw new DraftNotVerified('评论框重建'); return true }
  const engine = new LiveEngine({}, (...event) => events.push(event), { room, speakerFactory: () => ({ speak: async (text, signal) => { playing = true; try { await wait(20000, signal) } finally { playing = false } } }) })
  try {
    await engine.start(DEFAULT_PRODUCT, settings({ broadcast_enabled:true, text_replies_enabled:true, poll_seconds:2, reply_seconds:5 }), '', '')
    await until(() => attempts === 1)
    room.comments = [{ id:'second', user:'观众乙', text:'多少钱' }]
    await until(() => events.some(([kind]) => kind === 'delivered'), 8000)
    assert.equal(attempts, 2); assert.equal(playing, true)
    assert.equal(events.some(([kind]) => kind === 'run_done'), false)
  } finally { engine.stop(); await engine.completion }
})
test('资料不足的评论不会中断播报', async () => {
  const events = []; let engine
  const bridge = { checkCaptureRegion: async () => {}, ocr: async () => ['小明:今天天气怎么样'] }
  engine = new LiveEngine(bridge, (...event) => events.push(event), { room: new FakeRoom([{ user: '小明', text: '今天天气怎么样' }]), speakerFactory: () => ({ speak: (text, signal) => wait(10000, signal) }) })
  try {
    await engine.start(DEFAULT_PRODUCT, settings({ broadcast_enabled: true }), '', '')
    await until(() => events.some(([kind, text]) => kind === 'log' && text.includes('跳过未能')))
    assert.equal(engine.stopController.signal.aborted, false)
    assert.equal(events.some(([kind, text]) => kind === 'broadcast_state' && text.includes('暂停')), false)
  } finally { engine.stop(); await engine.completion }
})

test('输入框暂时消失仍采集评论，恢复后回复缓冲的问题', async () => {
  const events = [], room = new FakeRoom([{ id:'waiting-input', user:'等待中的观众', text:'多少钱' }])
  room.info.input_found = false
  let sends = 0
  room.sendText = async () => { sends++; return true }
  const engine = new LiveEngine({}, (...event) => events.push(event), { room })
  try {
    await engine.start(DEFAULT_PRODUCT, settings({ text_replies_enabled:true }), '', '')
    await until(() => events.some(([kind]) => kind === 'comment'))
    assert.equal(sends, 0)
    room.comments = []; room.info.input_found = true
    await until(() => events.some(([kind]) => kind === 'delivered'))
    assert.equal(sends, 1)
  } finally { engine.stop(); await engine.completion }
})
test('草稿不匹配时不执行提交；已有相同回复不能确认新发送', async () => {
  const bridge = new WindowsBridge(), calls = [], target = { x: 120, y: 180, rect: [0, 0, 400, 220], comment_region: [0, 0, 400, 150], own_names: '主播' }
  bridge.call = async mode => { calls.push(mode); return { ok: true } }
  let frames = [[], ['说点什么']]
  bridge.ocr = async () => frames.shift() || []
  await assert.rejects(bridge.sendText(target, '售价5元一包', new AbortController().signal), DraftNotVerified)
  assert.equal(calls.includes('submit'), false)
  const old = ['主播:售价5元一包']
  frames = [old, ['售价5元一包'], old, old, old]; calls.length = 0
  assert.equal(await bridge.sendText(target, '售价5元一包', new AbortController().signal), false)
  assert.equal(calls.includes('submit'), true)
})
