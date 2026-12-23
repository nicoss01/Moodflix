import {fork} from 'node:child_process'
import {once} from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'

export function releaseDir(root, name) {
  if (name === 'base') return root
  if (!/^[a-f0-9]{40,64}-[A-Za-z0-9]+$/.test(name)) throw new Error('Version installée invalide.')
  return path.join(root, '.moodflix-releases', name)
}

export async function readRelease(root) {
  try { return JSON.parse(await fs.readFile(path.join(root,'.moodflix-releases','active.json'),'utf8')) }
  catch (error) {
    if (error.code === 'ENOENT') return {current:'base', previous:'base', pending:false}
    throw error
  }
}

export async function saveRelease(root, state) {
  const file = path.join(root,'.moodflix-releases','active.json')
  const temporary = file + '.' + process.pid
  await fs.writeFile(temporary, JSON.stringify(state))
  await fs.rename(temporary, file)
}

export function launchServer(dir, env) {
  return fork(path.join(dir,'server/index.ts'), [], {
    cwd:dir, env:{...process.env,...env}, execArgv:['--import','tsx'], stdio:['ignore','inherit','inherit','ipc'],
  })
}

export async function waitHealthy(child) {
  const abort = new AbortController()
  const timeout = setTimeout(() => abort.abort(), 45000)
  try {
    const message = once(child, 'message', {signal:abort.signal}).then(async ([ready]) => {
      if (!Number.isInteger(ready?.port)) throw new Error('Démarrage incomplet.')
      const base = 'http://127.0.0.1:' + ready.port
      const response = await fetch(base + '/api/health', {signal:abort.signal})
      if (!response.ok || !(await response.json()).ok) throw new Error('API indisponible.')
      const page = await fetch(base, {signal:abort.signal})
      if (!page.ok || !(await page.text()).includes('id="root"')) throw new Error('Interface indisponible.')
    })
    await Promise.race([message, once(child,'exit',{signal:abort.signal}).then(() => {throw new Error('Le serveur a quitté au démarrage.')})])
  } finally { clearTimeout(timeout); abort.abort() }
}
