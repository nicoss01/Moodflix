import {reportLibraryProgress,endLibraryProgress} from './library-progress.js'
import fs from 'node:fs/promises'
import {constants} from 'node:fs'
import path from 'node:path'
import {db,getSetting} from './db.js'
import {containsPath,externalTargets,writableTarget} from './storage.js'
import {deleteTorrent,listTorrents,relocateTorrent,torrentFiles,torrentPath} from './torrents.js'
import {parseMediaName} from './media-identity.js'
import {isVideoCandidate,withLibraryFiles} from './scanner.js'
import {adoptMovedFile,recordMove,type MediaMove} from './media-moves.js'

type FileRow = {id:number;path:string}
type Torrent = {hash:string;name:string;save_path:string;content_path?:string;progress:number;total_size:number;size:number;state:string;members?:Set<string>}

async function libraryTorrents(files:FileRow[]):Promise<Torrent[]> {
  let jobs:Torrent[]
  try {jobs = await listTorrents(true)}
  catch {
    const imports = db.prepare('SELECT content_path FROM torrent_imports').all() as {content_path:string}[]
    const mounts = db.prepare('SELECT mountpoint FROM usb_mounts').all() as {mountpoint:string}[]
    const roots = [getSetting('DOWNLOAD_DIR','/srv/media/downloads'),...imports.map(row=>row.content_path),
      ...mounts.map(row=>path.join(row.mountpoint,'Moodflix'))]
    if (files.some(file=>roots.some(root=>containsPath(root,file.path))))
      throw new Error('qBittorrent est indisponible. Reconnectez-le pour gérer les fichiers téléchargés.')
    return []
  }
  return Promise.all(jobs.map(async job=>{
    if (job.save_path && (!job.content_path || path.resolve(job.content_path)===path.resolve(job.save_path)) &&
        files.some(file=>containsPath(job.save_path,file.path))) {
      // Flat multi-file torrents can share one save directory with unrelated downloads.
      return {...job,members:await torrentFiles(job.hash,job.save_path)}
    }
    return job
  }))
}

function ownsFile(job:Torrent,file:string) {
  if (job.members) return job.members.has(path.resolve(file))
  const root=torrentPath(job)
  return Boolean(root && containsPath(root,file))
}

export function changeMediaKind(id:number,kind:'movie'|'series') {
  const item = db.prepare('SELECT * FROM media WHERE id=? AND path IS NOT NULL').get(id) as
    {path:string;title:string;series_title:string|null;season:number|null;episode:number|null}|undefined
  if (!item) return
  const parsed = parseMediaName(item.path)
  const series = kind==='series'
  db.prepare('UPDATE media SET kind=?,kind_override=?,series_title=?,season=?,episode=? WHERE id=?').run(
    kind,kind,series ? item.series_title || parsed.seriesTitle || item.title : null,
    series ? item.season ?? parsed.season ?? 1 : null,series ? item.episode ?? parsed.episode ?? 1 : null,id)
  return db.prepare('SELECT * FROM media WHERE id=?').get(id)
}

export async function removeLibraryFiles(items:FileRow[]) {
  return withLibraryFiles(async()=>{
    for (const item of items) {
      const move = db.prepare('SELECT * FROM media_moves WHERE media_id=?').get(item.id) as MediaMove|undefined
      if (move?.torrent_hash) throw new Error('Un déplacement de ce média est en cours.')
      if (move) await rollbackLocalCopy(move)
      const stat = await fs.lstat(item.path).catch(error=>{if(error.code!=='ENOENT')throw error})
      if (!stat?.isFile()) throw new Error('Fichier indisponible. Vérifiez le disque.')
    }
    const jobs = await libraryTorrents(items)
    for (const job of jobs) {
      if (!items.some(file=>ownsFile(job,file.path))) continue
      await deleteTorrent(job.hash)
      db.prepare('DELETE FROM torrent_imports WHERE hash=?').run(job.hash)
    }
    for (const file of items) {
      await fs.unlink(file.path)
      db.transaction(()=>{
        db.prepare('DELETE FROM file_probes WHERE path=?').run(file.path)
        db.prepare('DELETE FROM ratings WHERE media_id=?').run(file.id)
        db.prepare('DELETE FROM progress WHERE media_id=?').run(file.id)
        db.prepare('DELETE FROM media WHERE id=? AND path=?').run(file.id,file.path)
      })()
    }
  })
}

async function exists(file:string) {
  try {await fs.lstat(file); return true}
  catch (error:any) {if (error.code==='ENOENT') return false; throw error}
}

async function rollbackLocalCopy(move:MediaMove) {
  // A published move with its source already gone is finalized by the catalogue.
  if (!await exists(move.source)) throw new Error('Le déplacement doit être finalisé avant de continuer.')
  await fs.access(path.dirname(move.destination))
  await fs.rm(move.destination+'.moodflix-part',{force:true})
  await fs.rm(move.destination,{force:true})
  db.prepare('DELETE FROM media_moves WHERE media_id=?').run(move.media_id)
}

async function transferLocal(row:FileRow,size:number,base:string) {
  const parent = path.dirname(row.path)
  // Keep the original folder name for metadata lookup and isolate identical filenames.
  const bucket = await fs.mkdtemp(path.join(base,'media-'+row.id+'-'))
  const directory = path.join(bucket,path.basename(parent))
  if (directory !== bucket) await fs.mkdir(directory)
  const filename = path.basename(row.path)
  const stem = path.parse(filename).name
  const entries = await fs.readdir(parent,{withFileTypes:true})
  const sharedSubtitles = entries.some(entry=>entry.name!==filename && isVideoCandidate(entry.name) && path.parse(entry.name).name===stem)
  const siblings = entries.filter(entry=>entry.isFile() &&
    entry.name.startsWith(stem+'.') && entry.name.toLowerCase().endsWith('.srt')).map(entry=>entry.name)
  const destination = path.join(directory,filename)
  const staging = destination+'.moodflix-part'
  const copied:string[]=[]
  recordMove({media_id:row.id,source:row.path,destination,size,torrent_hash:null,torrent_root:null})
  try {
    for (const name of siblings) {
      const output=path.join(directory,name)
      await fs.copyFile(path.join(parent,name),output,constants.COPYFILE_EXCL)
      copied.push(output)
    }
    const source = await fs.stat(row.path)
    await fs.copyFile(row.path,staging,constants.COPYFILE_EXCL)
    const copy = await fs.open(staging,'r+')
    try {await copy.sync()} finally {await copy.close()}
    const after = await fs.stat(row.path)
    if ((await fs.stat(staging)).size !== size || source.mtimeMs !== after.mtimeMs || source.ino !== after.ino)
      throw new Error('Le fichier a changé pendant sa copie.')
    await fs.rename(staging,destination)
    copied.push(destination)
    await fs.unlink(row.path)
  } catch (error) {
    for (const output of [...copied,staging]) await fs.rm(output,{force:true})
    db.prepare('DELETE FROM media_moves WHERE media_id=?').run(row.id)
    throw error
  }
  if (!adoptMovedFile(destination)) throw new Error('Mise à jour de la fiche en attente.')
  if (!sharedSubtitles) for (const name of siblings) await fs.unlink(path.join(parent,name))
}

export async function optimizeStorage() {
  return withLibraryFiles(async()=>{
    reportLibraryProgress('Optimisation du stockage','Recherche des disques et des médias…')
    try {return await moveLocalMedia()} finally {endLibraryProgress()}
  })
}

async function moveLocalMedia() {
    const disks = await externalTargets(true)
    if (!disks.length) throw new Error('Branchez un disque externe accessible pour optimiser le stockage.')
    const rows = db.prepare('SELECT id,path FROM media WHERE available=1 AND path IS NOT NULL ORDER BY file_size DESC').all() as FileRow[]
    const system = (await fs.stat(path.parse(process.cwd()).root)).dev
    const local:FileRow[]=[]
    for (const row of rows) {
      const stat = await fs.lstat(row.path).catch(()=>null)
      if (stat?.isFile() && stat.dev===system) local.push(row)
    }
    const jobs = await libraryTorrents(local)
    const handled = new Set<number>()
    let moved=0, pending=0, skipped=0
    const errors:string[]=[]
    const reserved = new Map<number,number>()
    for (const row of local) {
      if (handled.has(row.id)) continue
      const previous = db.prepare('SELECT * FROM media_moves WHERE media_id=?').get(row.id) as MediaMove|undefined
      const job = jobs.find(t=>t.hash===previous?.torrent_hash || ownsFile(t,row.path))
      const root = job && torrentPath(job)
      const group = job && ownsFile(job,row.path) ? local.filter(file=>ownsFile(job,file.path)) : [row]
      reportLibraryProgress('Optimisation du stockage',path.basename(row.path),handled.size,local.length)
      group.forEach(file=>handled.add(file.id))
      try {
        if (previous && !previous.torrent_hash) await rollbackLocalCopy(previous)
        if (previous?.torrent_hash && job && (job.state==='moving' || containsPath(job.save_path,previous.destination))) {
          pending+=group.length
          continue
        }
        if (job && jobs.some(other=>other.hash!==job.hash && group.some(file=>ownsFile(other,file.path)))) {skipped+=group.length; continue}
        if (job && (job.progress<1 || job.state==='moving' || !containsPath(job.save_path,row.path))) { skipped+=group.length; continue }
        const bytes = job ? job.total_size || job.size : (await fs.stat(row.path)).size
        let target
        for (const disk of disks) {
          if (await writableTarget(disk,bytes+(reserved.get(disk.device)||0))) {target=disk; break}
        }
        if (!target) {skipped+=group.length; continue}
        if (job && root) {
          // A separate save directory prevents overwriting another torrent with the same name.
          const base = await fs.mkdtemp(path.join(target.directory,'torrent-'))
          const newRoot = path.join(base,path.relative(job.save_path,root))
          if (!containsPath(base,newRoot)) throw new Error('Chemin du torrent incohérent.')
          const moves:MediaMove[]=[]
          for (const file of group) moves.push({media_id:file.id,source:file.path,
            destination:path.join(base,path.relative(job.save_path,file.path)),size:(await fs.stat(file.path)).size,
            torrent_hash:job.hash,torrent_root:newRoot})
          db.transaction(()=>moves.forEach(move=>recordMove(move)))()
          try {await relocateTorrent(job.hash,base)}
          catch (error) {
            // HTTP rejection leaves qBittorrent at its original location.
            if (String(error).includes('HTTP')) db.prepare('DELETE FROM media_moves WHERE torrent_root=?').run(newRoot)
            throw error
          }
          reserved.set(target.device,(reserved.get(target.device)||0)+bytes)
          for (const move of moves) {
            if (await exists(move.destination) && adoptMovedFile(move.destination)) moved++
            else pending++
          }
        } else {
          await transferLocal(row,bytes,target.directory)
          moved++
        }
      } catch (error:any) {
        skipped+=group.length
        errors.push(path.basename(row.path)+' · '+error.message)
      }
    }
    return {moved,pending,skipped,errors}
}
