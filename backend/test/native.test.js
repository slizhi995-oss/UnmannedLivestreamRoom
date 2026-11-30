import test from 'node:test'
import assert from 'node:assert/strict'
import { WindowsBridge } from '../src/windows.js'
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
