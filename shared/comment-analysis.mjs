export const ANALYSIS_SENTIMENTS = { positive: '正面', negative: '负面', neutral: '中性', mixed: '正负混合', unknown: '无法判断' }
export const ANALYSIS_INTENTS = { high: '高购买意向', medium: '中购买意向', low: '低购买意向', none: '未识别到购买意向' }
export const ANALYSIS_TAGS = {
  product_praise: '商品认可', price_praise: '价格认可', host_praise: '主播认可', repeat_purchase: '复购推荐',
  wants_buy: '明确想买', link: '求链接', price: '询价', specification: '规格咨询', stock: '库存咨询',
  discount: '优惠诉求', price_objection: '价格异议', quality: '质量问题', shipping: '物流问题',
  aftersales: '售后问题', authenticity: '真实性质疑', service: '服务不满',
}
export const POSITIVE_TAGS = ['product_praise', 'price_praise', 'host_praise', 'repeat_purchase']
export const OPPORTUNITY_TAGS = ['wants_buy', 'link', 'price', 'specification', 'stock', 'discount']
export const NEGATIVE_TAGS = ['price_objection', 'quality', 'shipping', 'aftersales', 'authenticity', 'service']
export const ANALYSIS_TAG_GROUPS = [
  { id: 'positive', label: '正面信号', tags: POSITIVE_TAGS },
  { id: 'opportunity', label: '购买机会', tags: OPPORTUNITY_TAGS },
  { id: 'negative', label: '负面问题', tags: NEGATIVE_TAGS },
]
export const DEFAULT_ANALYSIS_MODEL = 'deepseek-flash'
export const ANALYSIS_MODEL_PRESETS = ['deepseek-flash', 'deepseek-chat']
export const DEEPSEEK_ANALYSIS_BASE = 'https://api.deepseek.com'
export const ALERT_WINDOW_MS = 300000
export const ALERT_MIN_COUNT = 5
export const ALERT_MIN_NICKNAMES = 3
export const ALERT_MIN_RATIO = 0.05
export const ALERT_COOLDOWN_MS = 300000

export function validateAnalysisResult(value) {
  if (!value || !Object.hasOwn(ANALYSIS_SENTIMENTS, value.sentiment) || !Object.hasOwn(ANALYSIS_INTENTS, value.purchase_intent)
    || !Array.isArray(value.tags) || value.tags.length > 8 || value.tags.some(tag => !Object.hasOwn(ANALYSIS_TAGS, tag))
    || typeof value.reason !== 'string' || !value.reason.trim() || value.reason.length > 200) throw new Error('评论分析返回的分类、标签或判断依据无效。')
  return { sentiment: value.sentiment, purchase_intent: value.purchase_intent, tags: [...new Set(value.tags)], reason: value.reason.trim() }
}
