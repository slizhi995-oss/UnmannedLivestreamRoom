export const AI_PROVIDERS = [
  {
    id: 'qwen',
    name: '通义千问 (Qwen)',
    shortName: '千问',
    badge: '阿里云百炼',
    description: '阿里云通义千问大模型，OpenAI 兼容接口，中文商品讲解与问答自然流畅。',
    base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    default_model: 'qwen-plus',
    models: ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen3-max', 'qwen-flash'],
    requires_key: true,
    key_placeholder: '输入阿里云百炼 DashScope API Key (sk-...)',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    shortName: 'DeepSeek',
    badge: '深度求索',
    description: 'DeepSeek 官方对话与推理模型，高性价比、结构化 JSON 输出稳定。',
    base_url: 'https://api.deepseek.com',
    default_model: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    requires_key: true,
    key_placeholder: '输入 DeepSeek API Key (sk-...)',
  },
  {
    id: 'kimi',
    name: 'Kimi (Moonshot)',
    shortName: 'Kimi',
    badge: '月之暗面',
    description: 'Moonshot AI Kimi 大模型，长上下文商品理解与细腻中文口播表达。',
    base_url: 'https://api.moonshot.cn/v1',
    default_model: 'moonshot-v1-8k',
    models: ['moonshot-v1-8k', 'kimi-k2-0711-preview', 'kimi-k2-turbo-preview', 'moonshot-v1-32k'],
    requires_key: true,
    key_placeholder: '输入 Moonshot / Kimi API Key (sk-...)',
  },
  {
    id: 'custom',
    name: '本机 / 自定义接口',
    shortName: '自定义',
    badge: 'OpenAI 兼容',
    description: '连接本机 Ollama / LM Studio (localhost:1234/v1) 或其他兼容 Chat Completions 的 HTTPS 服务。',
    base_url: 'http://localhost:1234/v1',
    default_model: 'local-model',
    models: ['local-model', 'qwen2.5:7b', 'deepseek-r1:7b'],
    requires_key: false,
    key_placeholder: '若接口无需鉴权可留空',
  },
]

export function getProviderMeta(id) {
  return AI_PROVIDERS.find(p => p.id === id) || null
}

export function inferProvider(baseUrl) {
  const raw = String(baseUrl || '').trim()
  if (!raw) return ''
  try {
    const host = new URL(raw).hostname.toLowerCase()
    if (host === 'dashscope.aliyuncs.com') return 'qwen'
    if (host === 'api.deepseek.com') return 'deepseek'
    if (host === 'api.moonshot.cn' || host === 'api.moonshot.ai') return 'kimi'
  } catch {}
  return 'custom'
}

export function providerLabel(id, baseUrl = '') {
  const resolved = id || inferProvider(baseUrl)
  return getProviderMeta(resolved)?.shortName || (baseUrl ? '自定义模型' : '')
}
