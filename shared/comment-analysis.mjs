export const DEFAULT_ANALYSIS_MODEL = 'deepseek-flash'
export const ANALYSIS_MODEL_PRESETS = ['deepseek-flash', 'deepseek-chat']
export const DEEPSEEK_ANALYSIS_BASE = 'https://api.deepseek.com'
export const ANALYSIS_INTERVAL_MS = 20 * 60 * 1000

export function validateAnalysisResult(value) {
  if (!value || typeof value.has_purchase_intent !== 'boolean') throw new Error('评论分析未返回有效的购买意向判断。')
  return { has_purchase_intent: value.has_purchase_intent }
}
