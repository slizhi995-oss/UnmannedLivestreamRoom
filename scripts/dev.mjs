import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { randomBytes } from 'node:crypto'
const availablePort = async preferred => {
  for (let port = preferred; port < preferred + 100; port++) {
    const probe = createServer()
    const free = await new Promise(resolve => {
      probe.once('error', () => resolve(false))
      probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
    })
    if (free) return port
  }
  throw new Error(`无法在 ${preferred} 附近找到空闲的本机端口。`)
}
const backendPort = await availablePort(Number(process.env.PORT || 8765))
const frontendPort = await availablePort(Number(process.env.FRONTEND_PORT || 5173))
// Both development servers must use the same token, including direct /admin visits.
const assistantToken = randomBytes(24).toString('base64url')
const children = []
let stopping = false
const stop = () => {
  if (stopping) return
  stopping = true
  if (children[0]?.connected) children[0].send({ type: 'shutdown' })
  else children[0]?.kill()
  children[1]?.kill()
}
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
const observe = child => { child.on('exit', stop); child.on('error', error => { console.error(error.message); stop() }); return child }
children[1] = observe(spawn(process.execPath, [fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url)), '--host', '127.0.0.1'], { cwd: 'frontend', windowsHide: true, stdio: 'inherit', env: { ...process.env, FRONTEND_PORT: String(frontendPort), VITE_API_TARGET: `http://127.0.0.1:${backendPort}`, LIVE_ASSISTANT_DEV_TOKEN: assistantToken } }))
try {
  const deadline = Date.now() + 15000
  for (;;) {
    if (stopping || Date.now() > deadline) throw new Error('前端开发服务启动失败。')
    try { if ((await fetch(`http://127.0.0.1:${frontendPort}`, { signal: AbortSignal.timeout(500) })).ok) break } catch {}
    await delay(100)
  }
  children[0] = observe(spawn(process.execPath, ['backend/src/server.js'], { windowsHide: true, stdio: ['inherit', 'inherit', 'inherit', 'ipc'], env: { ...process.env, PORT: String(backendPort), FRONTEND_ORIGIN: `http://127.0.0.1:${frontendPort}`, LIVE_ASSISTANT_DEV_TOKEN: assistantToken } }))
} catch (error) { console.error(error.message); stop(); process.exitCode = 1 }
