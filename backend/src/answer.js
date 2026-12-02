import { localAnswer } from './core.js'

// Every answer path retrieves first; a matching document can enrich a local FAQ.
export async function answerQuestion({ product, question, knowledge, model, signal, forceModel = false }) {
  signal?.throwIfAborted()
  const sources = knowledge?.search(question) || []
  const local = forceModel ? '' : localAnswer(product, question)
  if (local && (local === product.price || /你是真人|你是ai|人工智能|机器人吗/i.test(question))) return { answer: local, source: 'local', sources }
  if (model && (forceModel || sources.length || !local)) {
    const answer = await model.reply(product, question, signal, sources)
    signal?.throwIfAborted()
    if (answer) return { answer, source: sources.length ? 'knowledge' : 'model', sources }
  }
  return { answer: local, source: local ? 'local' : 'none', sources }
}
