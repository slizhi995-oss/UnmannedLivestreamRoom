import test from 'node:test'
import assert from 'node:assert/strict'
import { WindowsBridge, PlaybackControl, wait } from '../src/windows.js'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pcmToWav } from '../src/speech.js'
const windows = process.platform === 'win32'
test('Windows 原生适配器编译及环境 OCR/SAPI 探测', { skip: !windows }, async () => {
  const bridge = new WindowsBridge()
  assert.equal((await bridge.call('capture-check', {})).ok, true)
  const result = await bridge.call('probe')
  assert.ok(Array.isArray(result.languages)); assert.ok(Array.isArray(result.voices))
})
test('Windows DPAPI 密钥加密兼容并可由当前账户还原', { skip: !windows }, async () => {
  const bridge = new WindowsBridge(), plain = '仅测试的密钥-test-1234'
  const encrypted = await bridge.protect(plain)
  assert.notEqual(encrypted, plain); assert.equal(await bridge.protect(encrypted, true), plain)
})

test('Windows WAV 播放器确认暂停、重复暂停和原位置继续，系统语音可在初始暂停时停止', { skip: !windows, timeout: 30000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'live-pause-test-'))
  const bridge = new WindowsBridge(), control = new PlaybackControl(), abort = new AbortController()
  let operation
  try {
    const pcm = Buffer.alloc(24000 * 2 * 2)
    // Near-silent signal exercises the real player without a spoken test announcement.
    for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(i % 4 ? -1 : 1, i)
    const path = join(directory, 'quiet.wav'); await writeFile(path, pcmToWav(pcm))
    await control.setPaused(true)
    let completed = false
    operation = bridge.call('play', { path }, abort.signal, 10000, control).finally(() => { completed = true })
    await control.setPaused(true)
    await wait(200)
    assert.equal(completed, false, '初始暂停不会播放')
    await control.setPaused(false)
    await wait(600)
    await control.setPaused(true)
    await control.setPaused(true)
    await wait(400)
    assert.equal(completed, false)
    const resumedAt = Date.now()
    await control.setPaused(false)
    assert.equal((await operation).played, true)
    const remaining = Date.now() - resumedAt
    assert.ok(remaining >= 900 && remaining < 1900, `应继续剩余音频，实际耗时 ${remaining}ms`)

    const speechControl = new PlaybackControl(), stopSpeech = new AbortController()
    await speechControl.setPaused(true)
    operation = bridge.call('speak', { text: '语音暂停测试', voice: '', rate: 0 }, stopSpeech.signal, 10000, speechControl)
    const stopped = assert.rejects(operation, { name: 'AbortError' })
    try { await speechControl.setPaused(true) } finally { stopSpeech.abort() }
    await stopped
  } finally {
    abort.abort(); await operation?.catch(() => {})
    await rm(directory, { recursive: true, force: true })
  }
})
