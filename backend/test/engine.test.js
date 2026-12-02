import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_PRODUCT, DEFAULT_SETTINGS } from '../src/core.js'
import { LiveEngine } from '../src/engine.js'
import { WindowsBridge, DraftNotVerified, wait } from '../src/windows.js'
import { FakeRoom } from './fixtures/fake-room.js'

const settings = overrides => ({ ...structuredClone(DEFAULT_SETTINGS), region: [0, 0, 400, 200], own_names: '主播', text_replies_enabled: false, reply_audio: false, comment_replies_enabled: true, ...overrides })
const until = async (predicate, timeout = 4000) => { const deadline = Date.now() + timeout; while (!predicate()) { if (Date.now() > deadline) throw new Error('等待事件超时'); await wait(10) } }

test('直播中应用话术不打断当前轮，下一轮使用最新稿并复用新音频', async () => {
  const prepared = [], plays = [], events = []; let finishRound
  const engine = new LiveEngine({}, (...event) => events.push(event), { room: new FakeRoom(), speakerFactory: () => ({
    prepare: async text => {
      prepared.push(text)
      return { play: async signal => {
        plays.push({ text, signal })
        if (plays.length === 1) await new Promise(resolve => { finishRound = resolve })
        else await wait(20000, signal)
      } }
    },
  }) })
  try {
    await engine.start({ ...DEFAULT_PRODUCT, points: '原始完整话术' }, settings({ broadcast_enabled: true, speech_seconds: 0 }), '', '')
    await until(() => plays.length === 1)
    engine.updateBroadcastScript('中途修订稿')
    engine.updateBroadcastScript('最新第一段\n最新第二段')
    assert.equal(plays[0].signal.aborted, false)
    assert.equal(engine.running, true)
    assert.deepEqual(prepared, ['原始完整话术'])
    finishRound()
    await until(() => plays.length === 2)
    assert.equal(plays[1].text, '最新第一段\n最新第二段')
    assert.deepEqual(prepared, ['原始完整话术', '最新第一段\n最新第二段'])
    await engine.pauseBroadcast(true)
    await engine.pauseBroadcast(false)
    await until(() => plays.length === 3)
    assert.equal(plays[2].text, plays[1].text)
    assert.equal(prepared.length, 2)
    assert.equal(events.some(([kind]) => kind === 'error'), false)
  } finally { finishRound?.(); engine.stop(); await engine.completion }
})

test('手动暂停取消当前播放器，等待清理后再次播放完整话术且复用已准备音频', async () => {
  const events = [], plays = []; let prepared = 0, cleaned = false
  const engine = new LiveEngine({}, (...event) => events.push(event), { room: new FakeRoom(), speakerFactory: () => ({
    prepare: async text => {
      prepared++
      return { play: async signal => {
        plays.push({ text, signal })
        try { await wait(20000, signal) } finally { await wait(50); cleaned = true }
      } }
    },
  }) })
  try {
    await engine.start({ ...DEFAULT_PRODUCT, points: '从第一句开始。\n一直播到最后一句。' }, settings({ broadcast_enabled: true }), '', '')
    await until(() => plays.length === 1)
    await engine.pauseBroadcast(true)
    assert.equal(plays[0].signal.aborted, true)
    assert.equal(cleaned, true, '暂停响应应等旧播放器退出')
    assert.equal(engine.running, true)
    await wait(100); assert.equal(plays.length, 1)
    await engine.pauseBroadcast(false)
    await until(() => plays.length === 2)
    assert.equal(plays[1].text, '从第一句开始。\n一直播到最后一句。')
    assert.notEqual(plays[0].signal, plays[1].signal)
    assert.equal(plays[1].signal.aborted, false)
    assert.equal(prepared, 1)
    assert.equal(events.some(([kind]) => kind === 'error'), false)
  } finally { engine.stop(); await engine.completion }
})

test('整轮间隔期间手动暂停后，点击播放立即从头播放而不继续旧倒计时', async () => {
  const events = []; let plays = 0
  const engine = new LiveEngine({}, (...event) => events.push(event), { room: new FakeRoom(), speakerFactory: () => ({
    prepare: async () => ({ play: async signal => { plays++; if (plays > 1) await wait(20000, signal) } }),
  }) })
  try {
    await engine.start(DEFAULT_PRODUCT, settings({ broadcast_enabled: true, speech_seconds: 600 }), '', '')
    await until(() => events.some(([kind, text]) => kind === 'broadcast_state' && text.includes('等待 600 秒')))
    await engine.pauseBroadcast(true)
    const began = Date.now()
    await engine.pauseBroadcast(false)
    await until(() => plays === 2)
    assert.ok(Date.now() - began < 1000)
  } finally { engine.stop(); await engine.completion }
})

test('评论自动暂停确认期间手动取消本轮，不会导致评论任务异常退出', async () => {
  const events = [], room = new FakeRoom(); let pausing = false
  const engine = new LiveEngine({}, (...event) => events.push(event), { room, speakerFactory: () => ({
    prepare: async () => ({ play: async (signal, control) => {
      control.synchronize = async () => { pausing = true; await wait(20000, signal) }
      try { await wait(20000, signal) } finally { control.synchronize = null }
    } }),
    speak: async () => {},
  }) })
  try {
    await engine.start(DEFAULT_PRODUCT, settings({ broadcast_enabled: true, reply_audio: true, poll_seconds: 2 }), '', '')
    room.comments = [{ id: 'during-pause', user: '观众甲', text: '多少钱' }]
    await until(() => pausing)
    await engine.pauseBroadcast(true)
    await until(() => events.some(([kind]) => kind === 'spoken_reply'))
    assert.equal(engine.manualPaused, true)
    assert.equal(engine.broadcastControl.paused, true)
    assert.equal(events.some(([kind]) => kind === 'error'), false)
    assert.equal(engine.running, true)
  } finally { engine.stop(); await engine.completion }
})

test('运行中关闭答评取消正在合成的回复并清队列，重新开启只回答新评论', async () => {
  const events = [], room = new FakeRoom(), spoken = []
  let replySignal, plays = 0
  const engine = new LiveEngine({}, (...event) => events.push(event), { room, speakerFactory: () => ({
    prepare: async () => ({ play: signal => { plays++; return wait(20000, signal) } }),
    speak: async (text, signal) => {
      spoken.push(text)
      if (spoken.length === 1) { replySignal = signal; await wait(20000, signal) }
    },
  }) })
  try {
    const config = settings({ broadcast_enabled: true, reply_audio: true, comment_replies_enabled: false, poll_seconds: 2 })
    await engine.start(DEFAULT_PRODUCT, config, '', '')
    room.comments = [{ id: 'off-1', user: '关闭期间', text: '多少钱' }]
    await until(() => events.some(([kind, text]) => kind === 'comment' && text.includes('关闭期间')))
    assert.equal(spoken.length, 0); assert.equal(engine.broadcastControl.paused, false)
    await engine.configureRun({ ...config, comment_replies_enabled: true })
    room.comments = ['甲', '乙'].map((user, i) => ({ id: `queued-${i}`, user, text: '多少钱' }))
    await until(() => replySignal)
    await engine.configureRun({ ...config, comment_replies_enabled: false })
    assert.equal(replySignal.aborted, true)
    await until(() => !engine.commentPriority)
    assert.equal(engine.broadcastControl.paused, false)
    assert.equal(plays, 1, '切换回复开关不重启话术')
    await engine.configureRun({ ...config, comment_replies_enabled: true })
    room.comments = [{ id: 'new-after-enable', user: '新评论', text: '多少钱' }]
    await until(() => events.some(([kind]) => kind === 'spoken_reply'))
    assert.equal(spoken.length, 2)
    assert.match(spoken[1], /新评论/)
    assert.equal(events.some(([kind]) => kind === 'error'), false)
  } finally { engine.stop(); await engine.completion }
})

test('运行中修改整轮间隔会调整当前等待，设置为 0 立即进入下一轮并复用音频', async () => {
  const events = []; let prepared = 0, plays = 0
  const engine = new LiveEngine({}, (...event) => events.push(event), { room: new FakeRoom(), speakerFactory: () => ({
    prepare: async () => { prepared++; return { play: async () => { plays++; if (plays === 2) engine.stop() } } },
  }) })
  try {
    const config = settings({ broadcast_enabled: true, speech_seconds: 600 })
    await engine.start(DEFAULT_PRODUCT, config, '', '')
    await until(() => events.some(([kind, text]) => kind === 'broadcast_state' && text.includes('等待 600 秒')))
    const changedAt = Date.now()
    await engine.configureRun({ ...config, speech_seconds: 0 })
    await until(() => plays === 2)
    assert.ok(Date.now() - changedAt < 1000)
    assert.equal(prepared, 1)
  } finally { engine.stop(); await engine.completion }
})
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
test('新评论先等播放器确认暂停再语音回复，旧文字开关不发文字，回复后原播放器继续', async () => {
  const events = [], room = new FakeRoom(), spoken = []
  let playing = false, physicallyPaused = false, plays = 0, releaseReply
  room.sendText = () => assert.fail('语音回复不能自动发送文字')
  room.account = { logged_in: false }; room.info.input_found = false
  const engine = new LiveEngine({}, (...event) => events.push(event), { room, speakerFactory: () => ({
    prepare: async () => ({ play: async (signal, control) => {
      plays++; playing = true
      control.synchronize = async () => { await wait(30, signal); physicallyPaused = control.paused }
      try { await wait(20000, signal) } finally { playing = false; control.synchronize = null }
    } }),
    speak: async (text, signal) => {
      assert.equal(playing, true); assert.equal(physicallyPaused, true)
      spoken.push(text)
      await Promise.race([new Promise(resolve => { releaseReply = resolve }), wait(20000, signal)])
    },
  }) })
  try {
    await engine.start(DEFAULT_PRODUCT, settings({ broadcast_enabled: true, text_replies_enabled: true, reply_audio: true, poll_seconds: 2 }), '', '')
    await until(() => playing)
    room.comments = [{ id: 'voice-new', user: '小明', text: '多少钱' }]
    await until(() => releaseReply)
    assert.match(spoken[0], /小明.*5元/)
    assert.equal(engine.broadcastControl.paused, true)
    releaseReply()
    await until(() => !engine.broadcastControl.paused && !physicallyPaused)
    assert.equal(plays, 1, '继续原播放器，不能从头重播')
    assert.equal(events.filter(([kind]) => kind === 'spoken_reply').length, 1)
    assert.equal(events.some(([kind]) => ['submitted', 'delivered', 'preview'].includes(kind)), false)
  } finally { engine.stop(); releaseReply?.(); await engine.completion }
})

test('评论积压持续暂停话术并顺序答评，失败跳过，手动暂停不会被自动恢复覆盖', async () => {
  const events = [], room = new FakeRoom(), replies = []
  let active = 0, maxActive = 0, releaseFirst
  room.sendText = () => assert.fail('不能发文字')
  const engine = new LiveEngine({}, (...event) => events.push(event), { room, speakerFactory: () => ({
    prepare: async () => ({ play: signal => wait(20000, signal) }),
    speak: async (text, signal) => {
      assert.equal(engine.broadcastControl.paused, true)
      active++; maxActive = Math.max(maxActive, active); replies.push(text)
      try {
        if (replies.length === 1) await Promise.race([new Promise(resolve => { releaseFirst = resolve }), wait(20000, signal)])
        if (replies.length === 2) throw new Error('测试合成失败')
      } finally { active-- }
    },
  }) })
  try {
    await engine.start(DEFAULT_PRODUCT, settings({ broadcast_enabled: true, reply_audio: true, poll_seconds: 2 }), '', '')
    room.comments = ['甲', '乙', '丙'].map((user, i) => ({ id: `busy-${i}`, user, text: '多少钱' }))
    await until(() => releaseFirst)
    assert.ok(events.some(([kind, text]) => kind === 'broadcast_state' && text.includes('评论较多')))
    await engine.pauseBroadcast(true)
    await engine.pauseBroadcast(false)
    assert.equal(engine.broadcastControl.paused, true, '答评期间点击播放仍需优先完成评论')
    await engine.pauseBroadcast(true)
    releaseFirst()
    await until(() => replies.length === 3 && !engine.commentPriority)
    assert.equal(maxActive, 1)
    assert.equal(engine.broadcastControl.paused, true, '手动暂停需手动播放')
    assert.equal(events.filter(([kind]) => kind === 'spoken_reply').length, 2)
    assert.ok(events.some(([kind, text]) => kind === 'error' && text.includes('测试合成失败')))
    await engine.pauseBroadcast(false)
    assert.equal(engine.broadcastControl.paused, false)
    await engine.pauseBroadcast(true)
    const stoppedAt = Date.now(); engine.stop(); await engine.completion
    assert.ok(Date.now() - stoppedAt < 1000, '暂停状态也能立即停止')
  } finally { engine.stop(); releaseFirst?.(); await engine.completion }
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

test('短暂下播和页面读取异常不会结束监测，恢复后继续回复且播报不中断', async () => {
  const events = [], room = new FakeRoom()
  let phase = 'ended', playing = false, sends = 0
  room.read = async () => {
    if (phase === 'error') throw new Error('Execution context was destroyed')
    return { ready: phase === 'ready', comments: phase === 'ready' ? [{ id: 'recovered', user: '恢复后的观众', text: '多少钱' }] : [], message: '直播已结束或尚未开播，请检查房间链接。' }
  }
  room.sendText = async () => { assert.equal(phase, 'ready'); sends++; return true }
  const engine = new LiveEngine({}, (...event) => events.push(event), { room, speakerFactory: () => ({
    speak: async (text, signal) => { playing = true; try { await wait(20000, signal) } finally { playing = false } },
  }) })
  try {
    await engine.start(DEFAULT_PRODUCT, settings({ broadcast_enabled: true, text_replies_enabled: true, poll_seconds: 2 }), '', '')
    await until(() => events.some(([kind, text]) => kind === 'comment_state' && text.includes('页面恢复后')))
    assert.equal(sends, 0); assert.equal(playing, true)
    phase = 'error'
    await until(() => events.some(([kind, text]) => kind === 'error' && text.includes('持续检测')))
    // Repeated failures report the same error once, without ending either task.
    await wait(1100)
    assert.equal(events.filter(([kind]) => kind === 'error').length, 1)
    phase = 'ready'
    await until(() => events.some(([kind]) => kind === 'delivered'))
    assert.equal(sends, 1); assert.equal(playing, true); assert.equal(engine.running, true)
    assert.ok(events.some(([kind, text]) => kind === 'log' && text.includes('自动继续采集')))
    assert.equal(events.some(([kind]) => kind === 'run_done'), false)
    phase = 'error'
    await until(() => events.filter(([kind]) => kind === 'error').length === 2)
    const stoppedAt = Date.now()
    engine.stop(); await engine.completion
    assert.ok(Date.now() - stoppedAt < 1000)
    assert.equal(playing, false)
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
