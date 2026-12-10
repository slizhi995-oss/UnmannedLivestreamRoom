import { spawn } from 'node:child_process'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { textMatches, replyOccurrences } from './core.js'
import { protectLocalCredential } from './local-credentials.js'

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

export class WindowsBridge {
  async call(mode, payload = {}, signal, timeout = 30000, control = null) {
    signal?.throwIfAborted()
    if (mode === 'play' && this.browserAudio) return this.browserAudio.play(payload.path, signal, control)
    if (mode === 'speak' && this.browserAudio && process.platform !== 'win32') throw new Error('网页播报请先选择并应用 CosyVoice 音色；系统语音仍需要 Windows。')
    if (process.platform !== 'win32') {
      if (['protect', 'unprotect'].includes(mode)) return { ok: true, value: await protectLocalCredential(payload.text, mode === 'unprotect') }
      if (mode === 'probe') return { ok: true, languages: [], voices: [] }
      const feature = { speak: 'Windows 系统语音', play: '本机音频播放', open: '自动打开本机窗口', pick: '系统文件选择', ocr: '桌面 OCR', validate: '桌面窗口定位', 'capture-check': '桌面截图检查', fill: '桌面键盘输入', submit: '桌面键盘提交' }[mode] || '此桌面操作'
      throw new Error(`当前系统尚未适配${feature}；模型配置、网页登录和网页评论读取可在 Linux 上使用。`)
    }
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
  async protect(text, decrypt = false) { return text ? (await this.call(decrypt ? 'unprotect' : 'protect', { text })).value : '' }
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
