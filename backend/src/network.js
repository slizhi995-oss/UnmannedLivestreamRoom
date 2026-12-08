export async function readLimited(response, limit, signal) {
  const parts = []; let size = 0
  for await (const part of response.body) {
    signal?.throwIfAborted()
    size += part.length
    if (size > limit) throw new Error('服务返回内容过大。')
    parts.push(part)
  }
  return Buffer.concat(parts)
}
export async function fetchJson(url, payload, { key = '', signal, timeout = 25000, limit = 1000000 } = {}) {
  const combined = AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])])
  const response = await fetch(url, { method: 'POST', redirect: 'error', signal: combined,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(payload) })
  if (!response.ok) throw new Error(`接口返回 HTTP ${response.status}，请检查地址、密钥、模型权限和额度。`)
  return JSON.parse((await readLimited(response, limit, combined)).toString('utf8'))
}
