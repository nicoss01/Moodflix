import {access, constants, lstat, mkdir, stat, statfs} from 'node:fs/promises'
import path from 'node:path'
import {detectDrives,ensureDriveMounted} from './scanner.js'

import {db,getSetting} from './db.js'

export function containsPath(root:string, file:string) {
  const relative = path.relative(root,file)
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
}

export type ExternalTarget = {directory:string; mountpoint:string; device:number}
export async function externalTargets(mount:boolean):Promise<ExternalTarget[]> {
  const targets:ExternalTarget[] = []
  const system = await stat(path.parse(process.cwd()).root)
  const drives = await detectDrives().catch(()=>[])
  for (let drive of drives) {
    try {
      if (!drive.mountpoint && mount) drive = await ensureDriveMounted(drive.device)
      if (!drive.mountpoint || !path.isAbsolute(drive.mountpoint)) continue
      const device = (await stat(drive.mountpoint)).dev
      if (device === system.dev) continue
      targets.push({directory:path.join(drive.mountpoint,'Moodflix'),mountpoint:drive.mountpoint,device})
    } catch { /* Try the next disk if a drive disappears or mounting fails. */ }
  }
  return targets
}

export async function targetSpace(target:ExternalTarget) {
  if ((await stat(target.mountpoint)).dev !== target.device) return 0
  const info = await statfs(target.mountpoint)
  return info.bavail * info.bsize
}

export async function writableTarget(target:ExternalTarget, bytes:number) {
  try {
    if (await targetSpace(target) < Math.max(1,bytes)) return false
    // Do not recreate an unplugged mountpoint or follow a Moodflix symlink.
    await mkdir(target.directory).catch(error=>{if(error.code!=='EEXIST')throw error})
    const info = await lstat(target.directory)
    if (!info.isDirectory() || info.dev !== target.device) return false
    await access(target.directory,constants.W_OK)
    return true
  } catch {return false}
}

export async function internalDownloadDirectory() {
  const configured = path.resolve(getSetting('DOWNLOAD_DIR','/srv/media/downloads').trim() || '/srv/media/downloads')
  // A configured USB path can itself be the full (or unplugged) volume.
  const mounts = db.prepare('SELECT mountpoint FROM usb_mounts').all() as {mountpoint:string}[]
  if (mounts.some(row=>containsPath(row.mountpoint,configured))) {
    const standard='/srv/media/downloads'
    return mounts.some(row=>containsPath(row.mountpoint,standard))
      ? path.resolve(process.env.MOODFLIX_DATA || './data','downloads') : standard
  }
  return configured
}

export async function downloadDirectory(bytes:number) {
  const targets = await externalTargets(true)
  for (const target of targets) {
    db.prepare('INSERT OR IGNORE INTO usb_mounts(mountpoint) VALUES(?)').run(target.mountpoint)
    if (await writableTarget(target,bytes)) return target.directory
  }
  return internalDownloadDirectory()
}

async function volume(name:string, mountpoint:string, capacity:number, system=false) {
  const base = {name, mountpoint, system, total:capacity, free:null as number|null}
  if (!mountpoint) return base
  try {
    const stat = await statfs(mountpoint)
    if (stat.blocks > 0) return {...base, total:stat.blocks * stat.bsize, free:stat.bavail * stat.bsize}
  } catch { /* An unplugged volume can disappear between enumeration and statfs. */ }
  return base
}

export async function storageReport() {
  const root = path.parse(process.cwd()).root
  const drives = await detectDrives(true).then(items => ({items,error:''}), () => ({items:[],error:'Impossible d’énumérer les disques USB.'}))
  return {volumes:await Promise.all([
    volume(process.platform === 'linux' ? 'Système Raspberry Pi' : 'Disque système', root, 0, true),
    ...drives.items.filter(d => d.mountpoint !== root).map(d => volume(d.name, d.mountpoint, d.size)),
  ]), warning:drives.error}
}
