import path from 'node:path'
import fs from 'node:fs/promises'
import Database from 'better-sqlite3'
import {once} from 'node:events'
import {readRelease, releaseDir, saveRelease, launchServer, waitHealthy} from './release-runtime.mjs'

const root = process.cwd()
const state = await readRelease(root)
const env = {MOODFLIX_INSTALL_ROOT:root, MOODFLIX_DATA:path.resolve(process.env.MOODFLIX_DATA || 'data')}
let child
let stopping = false
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => {stopping = true; child?.kill(signal)})

async function serve(name, pending) {
  const dir = releaseDir(root, name)
  const database = path.join(env.MOODFLIX_DATA,'moodflix.db')
  const snapshot = path.join(env.MOODFLIX_DATA,'.before-' + name + '.db')
  if (pending) {
    // Keep the pre-migration DB across a power loss during the first boot.
    try { await fs.access(snapshot) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      try {
        const source = new Database(database,{readonly:true,fileMustExist:true})
        try { await source.backup(snapshot + '.tmp') } finally {source.close()}
        await fs.rename(snapshot + '.tmp',snapshot)
      } catch (backupError) {
        console.error('Mise à jour différée : sauvegarde impossible',backupError)
        await fs.rm(snapshot + '.tmp',{force:true}).catch(() => {})
        await saveRelease(root,{current:state.previous,previous:state.previous,pending:false,rollback:true})
        return serve(state.previous,false)
      }
    }
  }
  child = launchServer(dir, env)
  const exited = once(child, 'exit')
  if (pending) {
    try { await waitHealthy(child) }
    catch (error) {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      await exited
      if (stopping) return 0
      console.error('Retour à la version précédente', error)
      const source = new Database(snapshot,{readonly:true,fileMustExist:true})
      try { await source.backup(database) } finally {source.close()}
      await saveRelease(root, {...state,current:state.previous,previous:state.previous,pending:false,rollback:true})
      await fs.rm(snapshot,{force:true}).catch(() => {})
      if (name !== 'base' && name !== state.previous) await fs.rm(dir,{recursive:true,force:true}).catch(() => {})
      return serve(state.previous, false)
    }
    await saveRelease(root, {...state,pending:false})
    await fs.rm(snapshot,{force:true}).catch(() => {})
  }
  const [code] = await exited
  return code ?? (stopping ? 0 : 1)
}
process.exitCode = await serve(state.current, state.pending)
