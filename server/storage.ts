import {statfs} from 'node:fs/promises'
import path from 'node:path'
import {detectDrives} from './scanner.js'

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
