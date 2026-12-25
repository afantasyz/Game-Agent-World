import { createServer } from 'vite'
import { spawn } from 'node:child_process'
import electron from 'electron'
const vite = await createServer()
await vite.listen()
const url = vite.resolvedUrls.local[0]
console.log('Agent World:', url)
const env = { ...process.env, WORLD_DEV_URL: url }
delete env.ELECTRON_RUN_AS_NODE
const child = spawn(electron, ['.', ...process.argv.slice(2)], { stdio: 'inherit', env })
child.once('exit', async (code) => {
  await vite.close()
  process.exit(code ?? 1)
})
