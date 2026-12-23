import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {once} from 'node:events'
import {db} from './db.js'
import {readRelease, saveRelease, releaseDir, launchServer, waitHealthy} from '../scripts/release-runtime.mjs'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const appDir = process.env.MOODFLIX_INSTALL_ROOT || process.cwd()
const branch = process.env.MOODFLIX_BRANCH || 'main'
const gitEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0' }

export type UpdateCommit = {
  hash: string
  shortHash: string
  author: string
  date: string
  subject: string
}

export type UpdateStatus = {
  available: boolean
  branch: string
  localCommit: string
  remoteCommit: string
  commits: UpdateCommit[]
  checkedAt: string
}

let updateRunning = false

async function run(command: string, args: string[], timeout = 60000, cwd = appDir) {
  const { stdout } = await execFileAsync(command, args, {
    cwd,
    env: gitEnv,
    timeout,
    maxBuffer: 10 * 1024 * 1024
  })
  return stdout.trim()
}

async function git(args: string[], timeout?: number) {
  return run('git', args, timeout)
}

export function parseCommitLog(output: string): UpdateCommit[] {
  return output.split('\x1e').map(record => record.trim()).filter(Boolean).map(record => {
    const [hash, shortHash, author, date, ...subject] = record.split('\x1f')
    return { hash, shortHash, author, date, subject: subject.join('\x1f') }
  })
}

export async function checkForUpdate(): Promise<UpdateStatus> {
  await git(['fetch', '--quiet', '--prune', 'origin', branch], 90000)
  const localCommit = await run('git',['rev-parse','HEAD'],60000,process.cwd())
  const remoteCommit = await git(['rev-parse', `origin/${branch}`])
  const ahead = await git(['rev-list','--count',localCommit+'..'+remoteCommit])
  const available = Number(ahead) > 0
  const log = available
    ? await git(['log', '--max-count=20', '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1e', `${localCommit}..${remoteCommit}`])
    : ''
  return { available, branch, localCommit, remoteCommit, commits: parseCommitLog(log), checkedAt: new Date().toISOString() }
}

export async function applyUpdate(): Promise<UpdateStatus> {
  if (updateRunning) throw new Error('Une mise à jour est déjà en cours')
  updateRunning = true
  try {
    const dirty = await git(['status', '--porcelain', '--untracked-files=no'])
    if (dirty) throw new Error('Des modifications locales empêchent la mise à jour automatique')
    const status = await checkForUpdate()
    if (!status.available) return status
    try {
      await git(['merge-base', '--is-ancestor', status.localCommit, status.remoteCommit])
    } catch {
      throw new Error('La branche distante ne permet pas une mise à jour en avance rapide')
    }
    const root = path.join(appDir,'.moodflix-releases')
    await fs.mkdir(root, {recursive:true})
    const state = await readRelease(appDir)
    if (state.pending) throw new Error('Une version attend déjà son redémarrage.')
    if (await run('git',['status','--porcelain','--untracked-files=no'],60000,process.cwd())) throw new Error('La version active contient des modifications locales.')
    const stage = await fs.mkdtemp(path.join(root,status.remoteCommit + '-'))
    try {
      await run('git',['clone','--quiet','--no-checkout','--local',appDir,stage],90000)
      await run('git',['checkout','--detach',status.remoteCommit],90000,stage)
      const npmCli = process.env.npm_execpath || (process.platform === 'win32' ? path.join(path.dirname(process.execPath),'node_modules/npm/bin/npm-cli.js') : '')
      const npm = (args:string[]) => run(npmCli ? process.execPath : 'npm',npmCli ? [npmCli,...args] : args,600000,stage)
      await npm(['ci','--include=dev'])
      await npm(['run','build'])
      const temp = await fs.mkdtemp(path.join(os.tmpdir(),'moodflix-update-'))
      try {
        await db.backup(path.join(temp,'moodflix.db'))
        const probe = launchServer(stage,{MOODFLIX_DATA:temp,MOODFLIX_PROBE:'1',ENABLE_CEC:'false',PORT:'0'})
        const exited = once(probe,'exit')
        try { await waitHealthy(probe) }
        finally { if (probe.exitCode === null && probe.signalCode === null) probe.kill(); await exited }
      } finally { await fs.rm(temp,{recursive:true,force:true}) }
      await saveRelease(appDir,{current:path.basename(stage),previous:state.current,pending:true})
    } catch (error) {
      await fs.rm(stage,{recursive:true,force:true})
      throw error
    }
    // Only staged releases owned by this updater may be retired.
    if (state.previous !== 'base' && state.previous !== state.current)
      await fs.rm(releaseDir(appDir,state.previous),{recursive:true,force:true}).catch(() => {})
    return { ...status, localCommit: status.remoteCommit, available: false }
  } finally {
    updateRunning = false
  }
}

export function isUpdateRunning() { return updateRunning }
