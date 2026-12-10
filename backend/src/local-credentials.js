import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { link, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDir } from './storage.js'

const prefix = 'local-aes-gcm:v1:'
const associatedData = Buffer.from('LiveSalesAssistant.credentials.v1')

async function localKey(create) {
  const directory = dataDir(), path = join(directory, 'credentials.key')
  try { return await readKey(path) }
  catch (error) { if (error.code !== 'ENOENT' || !create) throw error }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const temporary = await mkdtemp(join(directory, '.credentials-'))
  try {
    const candidate = join(temporary, 'key')
    await writeFile(candidate, randomBytes(32), { mode: 0o600 })
    // Publish a complete key without replacing one created by another process.
    try { await link(candidate, path) } catch (error) { if (error.code !== 'EEXIST') throw error }
    return await readKey(path)
  } finally { await rm(temporary, { recursive: true, force: true }) }
}

async function readKey(path) {
  const key = await readFile(path)
  if (key.length !== 32) throw new Error('本机密钥文件无效，请恢复 credentials.key 或重新配置 API Key。')
  return key
}

export async function protectLocalCredential(text, decrypt = false) {
  if (!text) return ''
  if (decrypt) {
    if (!text.startsWith(prefix)) throw new Error('当前密钥由 Windows DPAPI 加密，请在 Linux 上重新填写 API Key。')
    try {
      const encoded = text.slice(prefix.length)
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('Invalid ciphertext')
      const data = Buffer.from(encoded, 'base64')
      if (data.length <= 28) throw new Error('Invalid ciphertext')
      const decipher = createDecipheriv('aes-256-gcm', await localKey(false), data.subarray(0, 12))
      decipher.setAAD(associatedData)
      decipher.setAuthTag(data.subarray(12, 28))
      return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8')
    } catch {
      throw new Error('无法解密本机保存的 API Key，请恢复与配置配套的 credentials.key，或重新填写密钥。')
    }
  }
  const key = await localKey(true), iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(associatedData)
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
  return prefix + Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')
}
