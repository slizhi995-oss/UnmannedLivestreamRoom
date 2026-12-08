import { spawn } from 'node:child_process'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdir, chmod } from 'node:fs/promises'
import { textMatches, replyOccurrences } from './core.js'
import { dataDir } from './storage.js'

// 部署适配（Linux 等非 Windows 环境）：Windows DPAPI 不可用时，改用本机
// AES-256-GCM + 数据目录内 32 字节密钥文件（权限 0600）加解密。字段语义不变
// （api_key_protected 仍是不可逆读的不透明密文），旧 Windows 密文无法解密时会
// 明确提示重新填写，不会静默降级为明文落盘。
const PORTABLE_PREFIX = 'portable-v1:'
let portableKeyCache = null
async function portableKey() {
  if (portableKeyCache) return portableKeyCache
  const dir = dataDir(); await mkdir(dir, { recursive: true })
  const file = join(dir, 'secret.key')
  try {
    const raw = await readFile(file)
    if (raw.length === 32) { portableKeyCache = raw; return raw }
  } catch {}
  const key = randomBytes(32)
  await writeFile(file, key, { mode: 0o600 })
  await chmod(file, 0o600).catch(() => {})
  portableKeyCache = key
  return key
}
async function portableProtect(text, decrypt) {
  const key = await portableKey()
  if (!decrypt) {
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv)
    const payload = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()])
    return `${PORTABLE_PREFIX}${Buffer.concat([iv, cipher.getAuthTag(), payload]).toString('base64')}`
  }
  const value = String(text)
  if (!value.startsWith(PORTABLE_PREFIX)) throw new Error('该密钥由 Windows DPAPI 加密，当前环境无法解密，请重新填写。')
  const raw = Buffer.from(value.slice(PORTABLE_PREFIX.length), 'base64')
  if (raw.length < 29) throw new Error('本机保存的密钥格式不正确，请重新填写。')
  const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}

export class DraftNotVerified extends Error {}
export class CaptureObscured extends Error {}
export const cancelled = error => ['AbortError', 'TimeoutError'].includes(error?.name)
export const wait = (ms, signal) => delay(ms, undefined, { signal })

// One control belongs to the script audio; comment audio has its own player.
export class PlaybackControl {
  paused = false
  synchronize = null
  async setPaused(paused) {
    this.paused = paused
    await this.synchronize?.()
  }
  async waitUntilPlaying(signal) {
    signal.throwIfAborted()
    while (this.paused) await wait(50, signal)
  }
}

// 解析 WAV 时长（毫秒），用于浏览器播放时的等待计时。
function wavDurationMs(buffer) {
  try {
    if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF') return 0
    let offset = 12, byteRate = 0, dataSize = 0
    while (offset + 8 <= buffer.length) {
      const id = buffer.toString('ascii', offset, offset + 4)
      const size = buffer.readUInt32LE(offset + 4)
      if (id === 'fmt ') byteRate = buffer.readUInt32LE(offset + 16)
      else if (id === 'data') { dataSize = size; break }
      offset += 8 + size + (size % 2)
    }
    return byteRate ? Math.round((dataSize / byteRate) * 1000) : 0
  } catch { return 0 }
}

export class WindowsBridge {
  async call(mode, payload = {}, signal, timeout = 30000, control = null) {
    if (process.platform !== 'win32' && mode === 'play') return this.playInBrowser(payload.path, signal, control)
    if (process.platform !== 'win32' && mode === 'speak') {
      throw new Error('系统语音需要 Windows；请改用 CosyVoice 音色，音频会在浏览器中播放。')
    }
    if (process.platform !== 'win32') throw new Error('读屏、语音和桌面定位需要 Windows 10/11。')
    signal?.throwIfAborted()
    const sensitive = ['protect', 'unprotect'].includes(mode)
    let directory, synchronize, controlQueue = Promise.resolve(), playbackEnded = false, controlVersion = 0, ready
    const initialized = new Promise(resolve => { ready = resolve })
    const startingSync = async () => { await initialized; if (control.synchronize !== startingSync) await control.synchronize?.() }
    // Register before the first await, so a reply cannot race player startup.
    if (control) control.synchronize = startingSync
    try {
      directory = await mkdtemp(join(tmpdir(), 'live-assistant-'))
      const requestPath = join(directory, 'request.json')
      if (control) {
        const controlPath = join(directory, 'playback.txt'), ackPath = join(directory, 'paused.txt')
        payload = { ...payload, control_path: controlPath, ack_path: ackPath }
        await writeFile(controlPath, control.paused ? 'paused' : 'playing')
        synchronize = () => {
          const paused = control.paused
          const operation = controlQueue.catch(() => {}).then(async () => {
            if (playbackEnded) return
            const command = `${paused ? 'paused' : 'playing'}:${++controlVersion}`
            await writeFile(controlPath, command)
            // Replies may start only after the native player confirms it is silent.
            if (paused) while (!playbackEnded) {
              signal?.throwIfAborted()
              if (await readFile(ackPath, 'utf8').catch(() => '') === command) break
              await wait(25, signal)
            }
          })
          controlQueue = operation
          return operation
        }
        control.synchronize = synchronize
      }
      ready()
      // DPAPI keys travel over a private pipe, never through a plaintext temp file.
      if (!sensitive) await writeFile(requestPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 })
      const script = ['probe', 'ocr', 'speak'].includes(mode) ? 'ocr.ps1' : 'desktop.ps1'
      const combined = AbortSignal.any([...(control ? [] : [AbortSignal.timeout(timeout)]), ...(signal ? [signal] : [])])
      const output = await new Promise((resolve, reject) => {
        const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL(`../native/${script}`, import.meta.url)), '-Mode', mode, ...(sensitive ? [] : ['-RequestPath', requestPath])], { windowsHide: true, signal: combined, stdio: [sensitive ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
        if (sensitive) child.stdin.on('error', () => {}).end(JSON.stringify(payload))
        let stdout = '', stderr = ''
        child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
        child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
        child.once('error', error => { if (!combined.aborted) reject(error) })
        child.once('close', () => {
          if (combined.aborted) return reject(combined.reason)
          try {
            const line = stdout.trim().split(/\r?\n/).findLast(x => x.startsWith('{'))
            const result = JSON.parse(line || '{}')
            if (!result.ok) throw new Error(result.error || stderr || 'Windows 系统操作失败。')
            resolve(result)
          } catch (error) { reject(error) }
        })
      })
      signal?.throwIfAborted()
      return output
    } finally {
      playbackEnded = true
      if (control && [startingSync, synchronize].includes(control.synchronize)) control.synchronize = null
      ready()
      await controlQueue.catch(() => {})
      if (directory) await rm(directory, { recursive: true, force: true })
    }
  }
  // 非 Windows 部署：不做本机播放，把音频地址推给浏览器控制台，由页面播放。
  // 计时按 WAV 实际时长走，暂停时停表，保证播报节奏与真实播放一致。
  async playInBrowser(path, signal, control) {
    let duration = 0
    try { duration = wavDurationMs(await readFile(path)) } catch {}
    const url = `/api/audio?file=${encodeURIComponent(basename(path))}`
    this.onPlay?.({ action: 'play', url, duration })
    let remaining = duration
    let lastPaused = false
    while (remaining > 0) {
      signal?.throwIfAborted()
      const paused = !!control?.paused
      if (paused !== lastPaused) {
        lastPaused = paused
        this.onPlay?.({ action: paused ? 'pause' : 'resume', url })
      }
      if (paused) { await wait(80, signal); continue }
      const step = Math.min(remaining, 200)
      await wait(step, signal)
      remaining -= step
    }
    this.onPlay?.({ action: 'ended', url })
  }
  async protect(text, decrypt = false) {
    if (!text) return ''
    if (process.platform !== 'win32') return portableProtect(text, decrypt)
    return (await this.call(decrypt ? 'unprotect' : 'protect', { text })).value
  }
  async ocr(region, language = 'zh-Hans-CN', signal) { return (await this.call('ocr', { region, language }, signal)).lines || [] }
  speak(text, voice, rate, signal, control) { return this.call('speak', { text, voice, rate }, signal, 600000, control) }
  validateTarget(target, signal, focus = false) { return this.call('validate', { target, focus }, signal) }
  async checkCaptureRegion(region, target, signal) {
    try { await this.call('capture-check', { region, target }, signal) }
    catch (e) { if (signal?.aborted) throw e; throw new CaptureObscured(e.message) }
  }
  async sendText(target, text, signal) {
    const before = await this.ocr(target.comment_region, target.language, signal)
    const previous = replyOccurrences(before, text, target.own_names)
    await this.call('fill', { target, text }, signal)
    const [left, top, right, bottom] = target.rect
    const bandTop = Math.max(top, target.y - 26)
    const draft = await this.ocr([left + 4, bandTop, right - left - 8, Math.max(20, Math.min(52, bottom - bandTop))], target.language, signal)
    await this.validateTarget(target, signal, true)
    if (!textMatches(text, draft.join(''))) throw new DraftNotVerified(`文字未能在评论输入框中核实，未按发送（输入框识别到：${draft.join('') || '空'}）。请重新记录评论输入框位置；若回车无效，请记录发送按钮。`)
    await this.call('submit', { target }, signal)
    for (let i = 0; i < 3; i++) {
      await wait(500, signal)
      await this.validateTarget(target, signal)
      const after = await this.ocr(target.comment_region, target.language, signal)
      if (replyOccurrences(after, text, target.own_names) > previous) return true
    }
    return false
  }
  watchHotkey(onStop, onError) {
    if (process.platform !== 'win32') return { kill() {} }
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('../native/desktop.ps1', import.meta.url)), '-Mode', 'hotkey'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    let pending = ''
    child.stdout.setEncoding('utf8').on('data', chunk => {
      pending += chunk
      const lines = pending.split(/\r?\n/); pending = lines.pop()
      for (const line of lines) {
        try { const event = JSON.parse(line); if (event.event === 'stop') onStop(); else if (event.ok === false) onError?.(new Error(event.error)) } catch {}
      }
    })
    child.on('error', onError || (() => {}))
    return child
  }
}
