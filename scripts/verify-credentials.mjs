import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { protectLocalCredential } from '../backend/src/local-credentials.js'
import { WindowsBridge } from '../backend/src/windows.js'
import { AssistantController } from '../backend/src/controller.js'
import { FakeRoom } from './fixtures/fake-room.mjs'

const directory = await mkdtemp(join(tmpdir(), 'live-credentials-'))
process.env.LIVE_ASSISTANT_DATA = directory
const keyPath = join(directory, 'credentials.key')
let controller
try {
  // Independent processes creating the first credential must share one key.
  const moduleUrl = new URL('../backend/src/local-credentials.js', import.meta.url).href
  const encrypted = await Promise.all(Array.from({ length: 4 }, (_, index) =>
    promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
      import { protectLocalCredential } from ${JSON.stringify(moduleUrl)};
      process.stdout.write(await protectLocalCredential('test-concurrent-${index}'));
    `], { env: process.env }).then(result => result.stdout)))
  for (let i = 0; i < encrypted.length; i++) assert.equal(await protectLocalCredential(encrypted[i], true), `test-concurrent-${i}`)
  assert.equal((await stat(keyPath)).size, 32)
  if (process.platform !== 'win32') assert.equal((await stat(keyPath)).mode & 0o777, 0o600)
  assert.notEqual(await protectLocalCredential('same-value'), await protectLocalCredential('same-value'), '每次加密使用独立随机 IV')
  const damaged = Buffer.from(encrypted[0].split(':').at(-1), 'base64')
  damaged[28] ^= 1
  await assert.rejects(protectLocalCredential('local-aes-gcm:v1:' + damaged.toString('base64'), true), /无法解密/)
  await assert.rejects(protectLocalCredential('legacy-windows-dpapi', true), /Windows DPAPI/)
  await assert.rejects(protectLocalCredential('local-aes-gcm:v1:invalid', true), /无法解密/)
  assert.equal(await protectLocalCredential(''), '')

  // Exercise actual platform protection, not a mocked bridge, for model and voice saves.
  controller = await new AssistantController(undefined, new FakeRoom()).initialize({ hotkey: false })
  await controller.adminAction('/api/admin/model/save', {
    provider: 'qwen', base_url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus',
    api_key_action: 'set', api_key: 'test-model-secret-1234',
  })
  await controller.adminAction('/api/admin/voice/save', { use_qwen_key: true })
  await controller.adminAction('/api/admin/model/save', {
    provider: 'deepseek', base_url: 'https://api.deepseek.com', model: 'deepseek-chat',
    api_key_action: 'set', api_key: 'test-other-secret-5678', activate: false,
  })
  const config = await readFile(join(directory, 'config.json'), 'utf8')
  assert.ok(!config.includes('test-model-secret') && !config.includes('test-other-secret'), '配置不得保存明文 API Key')
  const publicState = JSON.stringify({ state: controller.state(), admin: controller.adminState() })
  assert.ok(!publicState.includes('test-model-secret') && !publicState.includes('test-other-secret'))
  await controller.close(); controller = null

  // A fresh Node process must recover all saved provider keys and the voice key.
  const controllerUrl = new URL('../backend/src/controller.js', import.meta.url).href
  const fixtureUrl = new URL('./fixtures/fake-room.mjs', import.meta.url).href
  await promisify(execFile)(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { AssistantController } from ${JSON.stringify(controllerUrl)};
    import { FakeRoom } from ${JSON.stringify(fixtureUrl)};
    const controller = await new AssistantController(undefined, new FakeRoom()).initialize({ hotkey: false });
    try {
      assert.equal(controller.key, 'test-model-secret-1234');
      assert.equal(controller.voiceKey, controller.key);
      assert.equal(controller.providerKeys.deepseek, 'test-other-secret-5678');
      assert.equal(controller.logs.some(log => log.kind === 'error'), false);
    } finally { await controller.close(); }
  `], { env: process.env })
  if (process.platform !== 'win32') {
    assert.deepEqual(await new WindowsBridge().call('probe'), { ok: true, languages: [], voices: [] })
    await assert.rejects(new WindowsBridge().call('speak'), /尚未适配Windows 系统语音/)
  }

  // A missing or replaced local key must fail closed without creating a new one.
  const originalKey = await readFile(keyPath)
  await unlink(keyPath)
  await assert.rejects(protectLocalCredential(encrypted[0], true), /无法解密/)
  await assert.rejects(stat(keyPath), { code: 'ENOENT' })
  await writeFile(keyPath, Buffer.alloc(32), { mode: 0o600 })
  await assert.rejects(protectLocalCredential(encrypted[0], true), /无法解密/)
  await writeFile(keyPath, originalKey)
  assert.equal(await protectLocalCredential(encrypted[0], true), 'test-concurrent-0')
  console.log(`PASS (${process.platform}): 真实平台模型及语音密钥加密保存、跨进程重启恢复、多提供商、并发首次创建、文件权限、篡改与密钥丢失检查；未调用真实模型或语音服务。`)
} finally {
  await controller?.close()
  await rm(directory, { recursive: true, force: true })
}
