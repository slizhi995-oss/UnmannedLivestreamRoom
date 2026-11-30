import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { textMatches, replyOccurrences } from './core.js'

export class DraftNotVerified extends Error {}
export class CaptureObscured extends Error {}
export const cancelled = error => ['AbortError', 'TimeoutError'].includes(error?.name)
export const wait = (ms, signal) => delay(ms, undefined, { signal })

export class WindowsBridge {
  async call(mode, payload = {}, signal, timeout = 30000) {
    if (process.platform !== 'win32') throw new Error('读屏、语音和桌面定位需要 Windows 10/11。')
    signal?.throwIfAborted()
    const directory = await mkdtemp(join(tmpdir(), 'live-assistant-'))
    const requestPath = join(directory, 'request.json')
    const sensitive = ['protect', 'unprotect'].includes(mode)
    try {
      // DPAPI keys travel over a private pipe, never through a plaintext temp file.
      if (!sensitive) await writeFile(requestPath, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 })
      const script = ['probe', 'ocr', 'speak'].includes(mode) ? 'ocr.ps1' : 'desktop.ps1'
      const combined = AbortSignal.any([AbortSignal.timeout(timeout), ...(signal ? [signal] : [])])
      const output = await new Promise((resolve, reject) => {
        const child = spawn('powershell.exe', ['-NoProfile', '-STA', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL(`../native/${script}`, import.meta.url)), '-Mode', mode, ...(sensitive ? [] : ['-RequestPath', requestPath])], { windowsHide: true, signal: combined, stdio: [sensitive ? 'pipe' : 'ignore', 'pipe', 'pipe'] })
        if (sensitive) child.stdin.on('error', () => {}).end(JSON.stringify(payload))
        let stdout = '', stderr = ''
        child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
        child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
        child.once('error', reject)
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
    } finally { await rm(directory, { recursive: true, force: true }) }
  }
  async protect(text, decrypt = false) { return text ? (await this.call(decrypt ? 'unprotect' : 'protect', { text })).value : '' }
  async ocr(region, language = 'zh-Hans-CN', signal) { return (await this.call('ocr', { region, language }, signal)).lines || [] }
  speak(text, voice, rate, signal) { return this.call('speak', { text, voice, rate }, signal, 600000) }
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
