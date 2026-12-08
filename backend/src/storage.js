import { mkdir, readFile, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { DEFAULT_PRODUCT, DEFAULT_SETTINGS } from './core.js'
export const dataDir = () => process.env.LIVE_ASSISTANT_DATA || join(process.env.LOCALAPPDATA || homedir(), 'LiveSalesAssistant')
export async function loadConfig() {
  let raw = {}
  try { raw = JSON.parse(await readFile(join(dataDir(), 'config.json'), 'utf8')) } catch (e) { if (e.code !== 'ENOENT') throw e }
  const product = structuredClone(DEFAULT_PRODUCT), settings = structuredClone(DEFAULT_SETTINGS)
  for (const key of Object.keys(product)) if (key in (raw.product || {})) product[key] = raw.product[key]
  for (const key of Object.keys(settings)) if (key in (raw.settings || {})) settings[key] = raw.settings[key]
  if (!settings.ai_providers || typeof settings.ai_providers !== 'object' || Array.isArray(settings.ai_providers)) settings.ai_providers = {}
  if (!raw.settings?.work_mode) settings.work_mode = 'tablet'
  settings.region = null; settings.target = null
  return { product, settings, admin: raw.admin || null }
}
export async function saveConfig(product, settings, admin = undefined) {
  await mkdir(dataDir(), { recursive: true })
  let storedAdmin = admin
  if (storedAdmin === undefined) {
    try { storedAdmin = JSON.parse(await readFile(join(dataDir(), 'config.json'), 'utf8')).admin } catch {}
  }
  const path = join(dataDir(), 'config.json'), temp = path + '.tmp'
  const data = { product, settings: { ...settings, target: null }, ...(storedAdmin ? { admin: storedAdmin } : {}) }
  await writeFile(temp, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 })
  await rename(temp, path)
}
