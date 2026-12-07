import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { planReplySpeech, plainSpeechText, compileSpeechDelivery } from '../backend/src/speech-tags.js'
import { answerQuestion } from '../backend/src/answer.js'
import { ModelClient } from '../backend/src/model.js'
import { CosyVoiceClient, SpeechService, wavInfo } from '../backend/src/speech.js'
import { LiveEngine } from '../backend/src/engine.js'
import { DEFAULT_PRODUCT, DEFAULT_SETTINGS } from '../backend/src/core.js'
import { findPresetVoice } from '../backend/src/cosyvoice-voices.js'
import { FakeRoom } from './fixtures/fake-room.mjs'

const price = '售价<strong>12元</strong>。'
assert.deepEqual(planReplySpeech(price, '多少钱'), { answer: '售价12元。', speechText: price })
assert.equal(planReplySpeech('售价<strong>12元</strong>，材质<strong>木杆</strong>。').speechText, '售价<strong>12元</strong>，材质木杆。')
for (const text of ['售价<strong>12元。', '售价<strong><laughter>12元</laughter></strong>。', '售价<strong>12元</laughter>。', '[cough][sigh][lipsmack]售价12元。', '售价12元。<strong']) {
  assert.equal(planReplySpeech(text).speechText, '售价12元。', '破损、嵌套或禁用标签降级为正文')
}
assert.equal(planReplySpeech('适合<strong>日常书写</strong>。', '质量问题怎么退款').speechText, '适合日常书写。')
assert.equal(planReplySpeech('这是[USB-C]接口，适配[A4]纸。').answer, '这是[USB-C]接口，适配[A4]纸。')
const smile = '适合<laughter>开心写字</laughter>。'
assert.equal(planReplySpeech(smile, '哈哈写字真开心').speechText, smile)
assert.equal(planReplySpeech(smile, '多少钱').speechText, '适合开心写字。')
assert.equal(planReplySpeech(smile, '哈哈多少钱').speechText, '适合开心写字。')
assert.equal(planReplySpeech(smile, '哈哈但东西坏了').speechText, '适合开心写字。')
assert.equal(planReplySpeech('哈哈，[laughter]适合写字。', '哈哈').speechText, '哈哈，适合写字。')
assert.equal(planReplySpeech('售价12元，[breath]适合书写。').speechText, '售价12元，适合书写。')
const longReply = '这款铅笔适合平时在家里练字或者在学校课堂上做笔记，'.repeat(2) + '[quick_breath]木杆握起来比较方便，也适合日常书写的时候使用。'
assert.equal(planReplySpeech(longReply).speechText, longReply)
assert.equal(planReplySpeech(longReply.replace('，[quick_breath]', '[quick_breath]，')).speechText.includes('[quick_breath]'), false)
assert.equal(compileSpeechDelivery(price, 'cosyvoice-v3-flash').text, '售价12元。')
assert.match(compileSpeechDelivery(price, 'cosyvoice-v3-flash').instruction, /12元.*轻微重读/u)
assert.match(compileSpeechDelivery(longReply, 'cosyvoice-v3.5-plus').instruction, /快速换气/u)
assert.match(compileSpeechDelivery(smile, 'cosyvoice-v3-flash').instruction, /开心写字.*笑意/u)
assert.deepEqual(compileSpeechDelivery(price, 'cosyvoice-v3-plus'), { text: '售价12元。' })
assert.deepEqual(compileSpeechDelivery(price, 'cosyvoice-v3-flash', findPresetVoice('longanxuan_v3')), { text: '售价12元。' })

// Exercise the actual model HTTP payload and its fact/length checks.
let modelAnswer = price, request
const server = createServer(async (req, res) => {
  const parts = []; for await (const part of req) parts.push(part)
  request = JSON.parse(Buffer.concat(parts))
  res.end(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ answer: modelAnswer }) } }] }))
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
try {
  const model = new ModelClient(`http://127.0.0.1:${server.address().port}/v1`, 'test', '')
  const product = { ...DEFAULT_PRODUCT, price: '12元' }
  assert.equal(await model.reply(product, '多少钱'), price)
  assert.match(request.messages[0].content, /大多数回答应完全不加/u)
  assert.match(request.messages[0].content, /整条回答最多使用一处/u)
  const result = await answerQuestion({ product, question: '售价多少', model, forceModel: true })
  assert.equal(result.answer, '售价12元。')
  assert.equal(result.speechText, price)
  const knowledge = { search: () => [{ filename: '铅笔.md', text: '售价12元。' }] }
  assert.equal((await answerQuestion({ product, question: '售价多少', model, knowledge, knowledgeDocIds: ['pencil'] })).speechText, price)
  assert.match(request.messages[0].content, /唯一的商品事实依据/u)
  modelAnswer = '售价<strong>999元</strong>。'
  assert.equal(await model.reply(product, '多少钱'), '', '标记不能绕过数字校验')
  modelAnswer = '适合<strong>日常书写</strong>。' + '好'.repeat(192)
  assert.equal([...plainSpeechText(modelAnswer)].length, 199)
  assert.equal(await model.reply(product, '用途是什么'), modelAnswer, '长度限制只计算正文')
} finally { await new Promise(resolve => server.close(resolve)) }

// Inspect the real synthesis payload without calling a paid speech service.
const originalFetch = globalThis.fetch
const payloads = []
globalThis.fetch = async () => new Response(Buffer.alloc(4800))
try {
  for (const [model, preset] of [['cosyvoice-v3-flash', null], ['cosyvoice-v3.5-plus', null], ['cosyvoice-v3-plus', null], ['cosyvoice-v3-flash', findPresetVoice('longanxuan_v3')]]) {
    const client = new CosyVoiceClient(DEFAULT_SETTINGS.voice_api_base, model, 'fake-key')
    client.post = async (path, payload) => { payloads.push(payload); return { output: { finish_reason: 'stop', audio: { url: 'https://test.aliyuncs.com/mock.pcm' } } } }
    assert.equal(wavInfo(await client.synthesize(price, 'fake-voice', 1, undefined, preset)).sample_rate, 24000)
  }
} finally { globalThis.fetch = originalFetch }
for (const payload of payloads) {
  assert.equal(payload.input.text, '售价12元。', '云端不得收到开源版原始标签')
  assert.equal('enable_ssml' in payload.input, false)
}
assert.match(payloads[0].input.instruction, /12元.*轻微重读/u)
assert.match(payloads[1].input.instruction, /轻微重读/u)
assert.equal(payloads[2].input.instruction, undefined)
assert.equal(payloads[3].input.instruction, undefined)
let systemText
await new SpeechService(structuredClone(DEFAULT_SETTINGS), { speak: async text => { systemText = text } }).speak(price)
assert.equal(systemText, '售价12元。', '系统语音只朗读正文')

// Live integration: separate nickname greeting, clean UI text, delivery cooldown,
// and plain fallback when the existing length guard replaces an answer.
const replies = [price, '外观是<strong>蓝色</strong>。', '适合<strong>书写</strong>。', '包装是<strong>纸盒</strong>。', '适合<strong>日常书写</strong>。' + '好'.repeat(100)]
const room = new FakeRoom(replies.map((_, i) => ({ id: String(i), user: `观众${i}`, text: ['多少钱', '什么颜色', '什么用途', '什么包装', '能详细介绍吗'][i] })))
const settings = { ...structuredClone(DEFAULT_SETTINGS), speech_provider: 'cosyvoice', clone_voice_id: 'test-clone', voice_profiles: [{ voice_id: 'test-clone', model: 'cosyvoice-v3-flash', api_base: DEFAULT_SETTINGS.voice_api_base, status: 'OK' }], comment_replies_enabled: true, knowledge_doc_ids: ['pencil'], base_url: 'http://local.test', model: 'test', poll_seconds: 2 }
const prepared = [], events = []
let replyIndex = 0, completed = 0, resolveDone
const done = new Promise(resolve => { resolveDone = resolve })
const engine = new LiveEngine({}, (kind, text) => {
  events.push({ kind, text })
  if (kind === 'spoken_reply' && ++completed === replies.length) { engine.stop(); resolveDone() }
}, {
  room,
  modelFactory: () => ({ reply: async () => replies[replyIndex++] }),
  speakerFactory: () => ({ prepare: async text => { prepared.push(text); return { play: async signal => signal.throwIfAborted() } } }),
})
engine.knowledge = { search: () => [{ filename: '铅笔.md', text: '商品资料' }] }
let timer
try {
  await engine.start(structuredClone(DEFAULT_PRODUCT), settings)
  await Promise.race([done, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('答评验证超时')), 12000) })])
  await engine.completion
  assert.deepEqual(prepared.filter((_, i) => i % 2 === 1), [replies[0], plainSpeechText(replies[1]), plainSpeechText(replies[2]), replies[3], '这项说明较长，请查看商品详情或联系店铺客服确认。'])
  assert.deepEqual(prepared.filter((_, i) => i % 2 === 0), replies.map((_, i) => `观众${i}宝贝`))
  assert.equal(events.some(e => e.kind === 'error'), false)
  assert.equal(events.filter(e => e.kind === 'spoken_reply').some(e => /<strong>|\[breath\]/u.test(e.text)), false)
} finally { clearTimeout(timer); engine.stop(); await engine.completion }
console.log('PASS: 语境筛选、单条标签上限、两条冷却、正文分离、事实与长度校验、云端指令转换、音色兼容和系统语音降级。未调用付费模型或语音服务。')
