// Open-source CosyVoice markup is an internal delivery plan, never comment text.
// The Bailian HTTP API documents natural-language instructions for cloned voices,
// rather than these native tokenizer tokens. Compile the plan before synthesis.
// Preserve ordinary product notation such as [USB-C] and [A4].
const TOKEN = /\[(?:breath|quick_breath|laughter|sigh|cough|lipsmack|noise|clucking|accent|hissing|vocalized-noise|mn|gasp|laughing|sighing|giggles|clears throat|sad|happy|excited|angry|crying|whispers|serious)\]|<[^>]*>|<\/?(?:strong|laughter|escape)\s*$/giu
const SERIOUS = /投诉|退款|退货|赔偿|过敏|受伤|故障|坏了|质量问题|不舒服|生气|骗人|差评|售后|安全|保修|维修/u
const LIGHTHEARTED = /哈哈|嘿嘿|嘻嘻|笑死|好笑|逗乐|有趣|开心/u
const FACTUAL = /价格|售价|多少钱|几元|几块|运费|发货|物流|规格|尺寸|材质|参数|库存|折扣|优惠|\d+(?:\.\d+)?元/u
const tidy = text => text.replace(/\s+/gu, ' ').trim()

export const plainSpeechText = value => tidy(String(value ?? '').replace(TOKEN, ''))

function readMarkup(value) {
  const text = tidy(String(value ?? ''))
  let plain = '', cursor = 0, open = null, invalid = false
  const events = []
  for (const match of text.matchAll(TOKEN)) {
    plain += text.slice(cursor, match.index)
    cursor = match.index + match[0].length
    const token = match[0].toLowerCase()
    if (token === '<escape>' || token === '</escape>') continue
    if (token === '<strong>' || token === '<laughter>') {
      if (open) invalid = true
      else open = { kind: token.slice(1, -1), start: plain.length }
    } else if (token === '</strong>' || token === '</laughter>') {
      if (!open || token !== `</${open.kind}>`) invalid = true
      else { events.push({ ...open, end: plain.length, wrapped: true }); open = null }
    } else if (/^\[(breath|quick_breath|laughter)\]$/u.test(token)) {
      if (open) invalid = true
      events.push({ kind: token.slice(1, -1), start: plain.length, end: plain.length })
    } else {
      // Unknown markup, coughs, sighs and mouth noises never become speech commands.
      invalid = true
    }
  }
  plain += text.slice(cursor)
  return { plain, events: invalid || open ? [] : events.sort((a, b) => a.start - b.start) }
}

export function planReplySpeech(value, question = '', { allowLaughter = false } = {}) {
  const { plain, events } = readMarkup(value), answer = tidy(plain)
  const result = { answer, speechText: answer }
  if (!answer || SERIOUS.test(question + answer)) return result
  const event = events.find(event => {
    const target = plain.slice(event.start, event.end)
    if (event.wrapped && (![...target.trim()].length || [...target].length > 12 || /[。！？；，,!?;\n]/u.test(target) || target.trim() === answer)) return false
    if (event.kind === 'strong') return true
    if (event.kind === 'laughter') return (allowLaughter || LIGHTHEARTED.test(question)) && !FACTUAL.test(question + answer) && !/哈哈|嘿嘿|嘻嘻/u.test(answer) && (event.wrapped || /[，。！？；,!?;]$/u.test(plain.slice(0, event.start).trimEnd())) && !!plain.slice(event.end).trim()
    return [...answer].length >= 60 && [...plain.slice(0, event.start)].length >= 24 && [...plain.slice(event.end)].length >= 12 && /[，。！？；,!?;]$/u.test(plain.slice(0, event.start).trimEnd())
  })
  if (event) {
    const mark = event.wrapped ? `<${event.kind}>${plain.slice(event.start, event.end)}</${event.kind}>` : `[${event.kind}]`
    result.speechText = tidy(plain.slice(0, event.start) + mark + plain.slice(event.end))
  }
  return result
}

export function supportsSpeechExpressions(settings) {
  return settings.speech_provider === 'cosyvoice' && supportsInstruction(settings.voice_model) && settings.voice_profiles.some(p => p.voice_id === settings.clone_voice_id)
}
const supportsInstruction = model => ['cosyvoice-v3-flash', 'cosyvoice-v3.5-flash', 'cosyvoice-v3.5-plus'].includes(model)

export function compileSpeechDelivery(value, model, preset = null) {
  const plan = planReplySpeech(value, '', { allowLaughter: true })
  const output = { text: plan.answer }
  if (preset || !supportsInstruction(model) || plan.speechText === plan.answer) return output
  const { plain, events } = readMarkup(plan.speechText), event = events[0]
  const target = plain.slice(event.start, event.end).trim()
  const before = plain.slice(0, event.start).trim().slice(-16)
  const delivery = event.kind === 'strong'
    ? `只将正文中的“${target}”轻微重读一次，其他部分正常说话，不提高整体音量。`
    : event.kind === 'laughter'
      ? event.wrapped ? `只在说“${target}”时带一点自然笑意，其他部分正常说话，不连续发笑。` : `只在说完“${before}”之后轻笑一次，然后继续说下句，不连续发笑。`
      : `只在说完“${before}”之后${event.kind === 'quick_breath' ? '轻轻快速换气' : '自然轻轻换气'}一次，不夸张吸气，其他部分保持连贯。`
  return { ...output, instruction: delivery + '不要读出表情、动作或标签名称。' }
}

export const REPLY_SPEECH_RULE = '语音表现标记可选，大多数回答应完全不加；只有语境确实需要时，整条回答最多使用一处。价格或核心特点可用<strong>短词</strong>轻微重读，不能整句包裹；只有观众明确在轻松开玩笑或表达开心时，才可在句间用[laughter]轻笑，或用<laughter>短语</laughter>带笑意说话。长回答确有换气需要时，才在完整分句边界用[breath]或[quick_breath]，短回答不加换气。价格问答、售后、投诉、退款、安全等严肃内容不加笑声；禁止自动添加[sigh]、[cough]、[lipsmack]及其他标签，不加<escape>，不为了像真人而硬加动作，不改变事实，不输出标签说明。'
