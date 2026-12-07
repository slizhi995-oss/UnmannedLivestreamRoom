import { localAnswer } from './core.js'
import { planReplySpeech } from './speech-tags.js'

function replyResult(value, source, sources, question) {
  const { answer, speechText } = planReplySpeech(value, question)
  return { answer, source: answer ? source : 'none', sources, ...(speechText !== answer ? { speechText } : {}) }
}

// Retrieve first; selected documents are the sole source of product facts.
export async function answerQuestion({ product, question, knowledge, model, signal, forceModel = false, knowledgeDocIds }) {
  signal?.throwIfAborted()
  const scoped = Array.isArray(knowledgeDocIds) && (knowledgeDocIds.length > 0 || !forceModel)
  if (scoped && knowledgeDocIds.length > 1) return { answer: '', source: 'none', sources: [] }
  const sources = knowledge?.search(question, 5, knowledgeDocIds) || []
  if (scoped) {
    if (!sources.length || !model) return { answer: '', source: 'none', sources }
    // A selected document is authoritative; old product fields and FAQs must not leak.
    const answer = await model.reply({}, question, signal, sources, { knowledgeOnly: true })
    signal?.throwIfAborted()
    return replyResult(answer, 'knowledge', sources, question)
  }
  const local = forceModel ? '' : localAnswer(product, question)
  if (local && (local === product.price || /你是真人|你是ai|人工智能|机器人吗/i.test(question))) return replyResult(local, 'local', sources, question)
  if (model && (forceModel || sources.length || !local)) {
    const answer = await model.reply(product, question, signal, sources)
    signal?.throwIfAborted()
    if (answer) return replyResult(answer, sources.length ? 'knowledge' : 'model', sources, question)
  }
  return replyResult(local, 'local', sources, question)
}
