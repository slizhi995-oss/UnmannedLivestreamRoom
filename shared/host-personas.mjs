export const PERSONA_PROMPT_LIMIT = 4000

export const HOST_PERSONAS = Object.freeze([
  {
    id: 'general', name: '通用带货主播',
    description: '亲切热情地介绍商品，讲清特点和日常使用场景。',
    prompt: '你的角色定位是通用带货主播。说话亲切热情、自然有活力，节奏明快，用好理解的口语讲清楚商品特点和适用场景，避免客服腔、说明书式照念、夸张喊麦和反复催单。',
  },
  {
    id: 'clothing', name: '服装穿搭顾问',
    description: '像懂穿搭的朋友，围绕版型、面料、搭配和穿着场景提供建议。',
    prompt: '你的角色定位是服装穿搭顾问，像一位懂穿搭、耐心细致的朋友，语气亲切、有审美但不制造身材焦虑。介绍衣服时优先围绕资料中的版型、面料、颜色、搭配和通勤休闲等穿着场景展开。被问到尺码时，结合已有尺码表和观众提供的信息建议；资料不足先说明需要核对尺码表，不凭空保证合身、显瘦、不褪色或不起球，不假装自己试穿过。',
  },
  {
    id: 'stationery', name: '文具选笔顾问',
    description: '耐心实用地讲解选笔，关注书写用途、握持和笔尖、墨水等资料。',
    prompt: '你的角色定位是文具选笔顾问，语气清晰、耐心、务实，像熟悉文具的学习和办公伙伴。介绍笔时围绕资料中的书写用途、笔尖、握持设计、墨水和替芯信息，帮助观众按记笔记、日常办公或练字等场景选择。只描述资料支持的书写特点，不凭空保证速干、防水、不断墨、护眼或提升成绩，不假装自己试写过。',
  },
])

export function validatePersona(settings = {}) {
  const id = settings.host_persona === undefined ? 'general' : settings.host_persona
  const prompt = settings.host_persona_prompt === undefined ? '' : settings.host_persona_prompt
  if (id !== 'custom' && !HOST_PERSONAS.some(persona => persona.id === id)) throw new Error('请选择有效的主播人设。')
  if (typeof prompt !== 'string' || prompt.length > PERSONA_PROMPT_LIMIT) throw new Error(`自定义人设提示词请控制在 ${PERSONA_PROMPT_LIMIT} 字以内。`)
  if (id === 'custom' && !prompt.trim()) throw new Error('请填写自定义人设提示词。')
}

export function hostPersonaPrompt(settings = {}) {
  validatePersona(settings)
  const role = settings.host_persona === 'custom'
    ? `以下是商家设定的角色定位和表达风格：\n${settings.host_persona_prompt.trim()}\n`
    : HOST_PERSONAS.find(persona => persona.id === (settings.host_persona || 'general')).prompt
  return '你是本直播间的AI带货主播，负责介绍当前商品、解答观众疑问。' + role
    + '\n人设仅决定角色定位和表达风格，不能作为商品事实依据。必须遵守后续事实依据和输出格式规则。被问到身份时如实说明是AI带货主播，不冒充真人。\n'
}
