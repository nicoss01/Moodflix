import {reportLibraryProgress,endLibraryProgress} from './library-progress.js'
import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {inspectFile} from './media-tracks.js'
import {isPlaybackActive} from './playback-state.js'
import { db, getSetting } from './db.js'
import {adoptMovedFile} from './media-moves.js'
import {lookupFileMetadata} from './enrichment.js'
import {parseMediaName} from './media-identity.js'
export {parseMediaName} from './media-identity.js'
import { cacheArtwork } from './omdb.js'

const execFileAsync = promisify(execFile)
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mkv', '.avi', '.mov', '.m4v', '.webm'])
const SKIPPED_DIRECTORIES = new Set(['node_modules','.git','$recycle.bin','system volume information','__macosx'])
const metadataAttempts = new Map<string, number>()
const METADATA_RETRY_MS = 6 * 60 * 60 * 1000
let scanRunning=false

export type DriveInfo={id:string;device:string;name:string;label:string;model:string;size:number;fileSystem:string;mountpoint:string;mounted:boolean}
export type ScanProgress={phase:'discovering'|'scanning'|'complete';current:number;total:number;percent:number;found:number;enriched:number;latest?:{title:string;kind:'movie'|'series';poster?:string}}

export function isVideoCandidate(filename:string){
  return VIDEO_EXTENSIONS.has(path.extname(filename).toLowerCase())
}

async function waitForPlayback() {
  while (isPlaybackActive()) await new Promise(resolve => setTimeout(resolve,2000))
}

async function walk(dir:string,files:string[]=[],onFound?:(count:number)=>void, unreadable:string[]=[],background=false):Promise<string[]>{
  if (background && isPlaybackActive()) await waitForPlayback()
  let entries:fs.Dirent[]
  try{entries=await fs.promises.readdir(dir,{withFileTypes:true})}catch{
    try{const stat=await fs.promises.stat(dir);if(stat.isFile()&&isVideoCandidate(dir)){files.push(dir);onFound?.(files.length)}else if(stat.isDirectory())unreadable.push(dir)}catch{unreadable.push(dir)}
    return files
  }
  for(const entry of entries){
    const full=path.join(dir,entry.name)
    if(entry.isDirectory()&&!SKIPPED_DIRECTORIES.has(entry.name.toLowerCase()))await walk(full,files,onFound,unreadable,background)
    else if(entry.isFile()&&isVideoCandidate(entry.name)){files.push(full);onFound?.(files.length)}
    if(files.length&&files.length%50===0)await new Promise<void>(resolve=>setImmediate(resolve))
  }
  return files
}

export function parseLsblk(payload:any,includeUnformatted=false):DriveInfo[]{
  const drives:DriveInfo[]=[]
  const visit=(node:any,parent:any={})=>{
    const transport=node.tran||parent.transport||'',removable=Number(node.rm||0)===1||Boolean(parent.removable),model=String(node.model||parent.model||'').trim(),size=Number(node.size||parent.size||0)
    const mountpoints=(Array.isArray(node.mountpoints)?node.mountpoints:[node.mountpoint]).filter((value:any)=>typeof value==='string'&&value)
    const device=String(node.path||node.name||'')
    const showEmpty = includeUnformatted && !node.children?.length && ['disk','part'].includes(node.type)
    if((node.fstype||showEmpty)&&device&&(transport==='usb'||removable)&&!['loop','rom'].includes(node.type)){
      const label=String(node.label||'').trim(),fallback=model||path.basename(device)
      drives.push({id:device,device,name:label||fallback,label,model,size:Number(node.size||size),fileSystem:String(node.fstype||''),mountpoint:mountpoints[0]||'',mounted:Boolean(mountpoints[0])})
    }
    for(const child of node.children||[])visit(child,{transport,removable,model,size})
  }
  const hasRoot = (node:any):boolean => [node.mountpoint,...(node.mountpoints || [])].includes('/') || Boolean(node.children?.some(hasRoot))
  for(const node of payload?.blockdevices||[])if(!hasRoot(node))visit(node)
  return drives.sort((a,b)=>a.name.localeCompare(b.name,'fr'))
}

export async function detectDrives(includeUnformatted=false):Promise<DriveInfo[]>{
  if(process.platform==='win32')return[]
  try{
    const {stdout}=await execFileAsync('lsblk',['--json','--bytes','--output','NAME,PATH,TYPE,FSTYPE,LABEL,SIZE,MOUNTPOINTS,RM,TRAN,MODEL'],{timeout:8000,maxBuffer:2*1024*1024})
    return parseLsblk(JSON.parse(stdout),includeUnformatted)
  }catch(error:any){throw new Error(`Impossible de détecter les disques USB : ${error?.message||'lsblk indisponible'}`)}
}

export async function ensureDriveMounted(device:string){
  let drive=(await detectDrives()).find(item=>item.device===device)
  if(!drive)throw new Error('Ce disque USB n’est plus connecté.')
  if(drive.mountpoint)return drive
  try{await execFileAsync('udisksctl',['mount','-b',device],{timeout:20000,maxBuffer:1024*1024})}
  catch(error:any){throw new Error(`Le disque est détecté mais ne peut pas être monté automatiquement : ${error?.stderr||error?.message||'autorisation refusée'}`)}
  drive=(await detectDrives()).find(item=>item.device===device)
  if(!drive?.mountpoint)throw new Error('Le disque a été monté, mais son point de montage reste introuvable.')
  return drive
}

async function probeVideo(file:string,force:boolean):Promise<number>{
  try { return (await inspectFile(file,force)).duration } catch { return 0 }
}

const canonicalPath=(value:string)=>{
  const resolved=path.resolve(value)
  return process.platform==='win32'?resolved.toLocaleLowerCase('en-US'):resolved
}

export function unavailableMediaIds(rows:{id:number;path:string}[],directories:string[],scannedFiles:string[],all:boolean){
  const roots=directories.map(canonicalPath),found=new Set(scannedFiles.map(canonicalPath))
  return rows.filter(row=>{
    const item=canonicalPath(row.path)
    const inScope=all||roots.some(root=>item===root||item.startsWith(root+path.sep))
    return inScope&&!found.has(item)
  }).map(row=>row.id)
}

let disconnectedMounts: string[] = []

function reconcileAvailability(directories:string[],scannedFiles:string[],unreadable:string[]){
  const rows=db.prepare('SELECT id,path FROM media WHERE path IS NOT NULL AND (available=1 OR disk_offline=1)').all() as {id:number;path:string}[]
  const excluded = [...unreadable,...disconnectedMounts]
  const readable = rows.filter(row => !excluded.some(dir => row.path === dir || row.path.startsWith(dir + path.sep)))
  const ids=unavailableMediaIds(readable,directories,scannedFiles,false),update=db.prepare('UPDATE media SET available=0,disk_offline=0 WHERE id=?')
  db.transaction(()=>{for(const id of ids)update.run(id)})()
}

async function scanDirectories(directories:string[],onProgress?:(progress:ScanProgress)=>void,lockAcquired=false,forceProbe=false,background=false){
  if(!lockAcquired){
    if(scanRunning)throw new Error('Une analyse de la médiathèque est déjà en cours.')
    scanRunning=true
  }
  try{
    const report = (progress:ScanProgress) => {
      const detail = progress.phase==='discovering' ? 'Recherche des fichiers · '+progress.found+' trouvé(s)' : 'Analyse des fichiers'
      reportLibraryProgress('Analyse de la médiathèque',detail,progress.current,progress.total)
      onProgress?.(progress)
    }
    let discovered=0
    report({phase:'discovering',current:0,total:0,percent:0,found:0,enriched:0})
    const files:string[]=[], unreadable:string[]=[]
    for(const directory of directories)await walk(directory,files,count=>{discovered=count;report({phase:'discovering',current:count,total:0,percent:0,found:count,enriched:0})},unreadable,background)
    const upsert=db.prepare(`INSERT INTO media(path,title,kind,series_title,season,episode,year,duration,genres,overview,available,file_size,file_mtime)
      VALUES(@path,@title,@kind,@seriesTitle,@season,@episode,@year,@duration,'[]','',1,@fileSize,@fileMtime)
      ON CONFLICT(path) DO UPDATE SET available=1,disk_offline=0,title=CASE WHEN media.overview='' THEN excluded.title ELSE media.title END,kind=COALESCE(media.kind_override,excluded.kind),series_title=CASE WHEN media.kind_override IS NULL THEN COALESCE(media.series_title,excluded.series_title) ELSE media.series_title END,season=CASE WHEN media.kind_override IS NULL THEN excluded.season ELSE media.season END,episode=CASE WHEN media.kind_override IS NULL THEN excluded.episode ELSE media.episode END,year=COALESCE(excluded.year,media.year),duration=excluded.duration,file_size=excluded.file_size,file_mtime=excluded.file_mtime`)
    const findMedia=db.prepare('SELECT overview,poster,duration,file_size,file_mtime,available,kind_override,series_title,season,episode FROM media WHERE path=?')
    const enrichEnabled = Boolean(getSetting('OMDB_API_KEY'))
    const enrich=db.prepare(`UPDATE media SET title=CASE WHEN overview='' THEN @title ELSE title END,series_title=COALESCE(@seriesTitle,series_title),year=COALESCE(@year,year),age_rating=@ageRating,genres=@genres,overview=CASE WHEN overview='' THEN @overview ELSE overview END,poster=CASE WHEN poster IS NULL OR poster='' THEN @poster ELSE poster END WHERE path=@path AND kind=@kind`)
    const updatePoster=db.prepare('UPDATE media SET poster=? WHERE path=?')
    let enriched=0,current=0,found=0
    for(const file of files){
      if (background && isPlaybackActive()) await waitForPlayback()
      const identity=parseMediaName(file)
      let latest:ScanProgress['latest']
      try{
        if (!adoptMovedFile(file)) continue
        const existing=findMedia.get(file) as {overview:string;poster:string|null;duration:number;file_size:number;file_mtime:number;available:number;kind_override:'series'|'movie'|null;series_title:string|null;season:number|null;episode:number|null}|undefined
        const stat=await fs.promises.stat(file)
        const unchanged=Boolean(!forceProbe&&existing&&existing.file_size===stat.size&&existing.file_mtime===Math.round(stat.mtimeMs)&&existing.duration>0)
        const mediaDuration=unchanged?existing!.duration:await probeVideo(file,forceProbe)
        found++
        if (!unchanged || !existing?.available) upsert.run({path:file,...identity,duration:mediaDuration,fileSize:stat.size,fileMtime:Math.round(stat.mtimeMs)})
        if(existing?.poster&&/^https?:\/\//i.test(existing.poster)){try{const cached=await cacheArtwork(existing.poster);if(cached!==existing.poster)updatePoster.run(cached,file)}catch{}}
        const lastAttempt=metadataAttempts.get(file)||0
        if(enrichEnabled&&(!existing?.overview||!existing?.poster)&&Date.now()-lastAttempt>=METADATA_RETRY_MS){
          metadataAttempts.set(file,Date.now())
          const selected = existing?.kind_override ? {...identity,kind:existing.kind_override,
            seriesTitle:existing.series_title,season:existing.season,episode:existing.episode} : identity
          try {
            const metadata=await lookupFileMetadata(file,selected)
            if (metadata) {enrich.run({path:file,kind:selected.kind,...metadata,genres:JSON.stringify(metadata.genres)}); enriched++}
          } catch {}
        }
        if (onProgress) {
          const saved=findMedia.get(file) as {poster:string|null}|undefined
          latest={title:identity.title,kind:identity.kind,poster:saved?.poster||undefined}
        }
      }finally{
        current++
        report({phase:'scanning',current,total:files.length,percent:files.length?Math.round(current/files.length*100):100,found,enriched,latest})
      }
    }
    // Ne retire les anciens médias qu'après une analyse complète. La bibliothèque
    // reste ainsi visible pendant le parcours d'un disque externe volumineux.
    if (background && isPlaybackActive()) await waitForPlayback()
    if (process.platform === 'linux') {
      // Recheck the mount table before marking files missing after a long USB scan.
      try { updateUsbPresence(await detectDrives()) }
      catch {
        const roots = db.prepare('SELECT mountpoint FROM usb_mounts').all() as {mountpoint:string}[]
        unreadable.push(...roots.map(row => row.mountpoint))
      }
    }
    reconcileAvailability(directories,files,unreadable)
    const result={directories,found,enriched}
    report({phase:'complete',current:files.length,total:files.length,percent:100,found,enriched})
    return result
  }finally{if(!lockAcquired){scanRunning=false;endLibraryProgress()}}
}

export async function withLibraryFiles<T>(work:()=>Promise<T>) {
  if (scanRunning) throw new Error('Une opération sur la médiathèque est en cours. Réessayez après sa fin.')
  scanRunning = true
  try { return await work() } finally { scanRunning = false }
}

export function isLibraryScanRunning(){return scanRunning}

export function uniqueScanDirectories(candidates:string[]){
  const unique=[...new Set(candidates.filter(Boolean).map(directory=>path.resolve(directory)))]
  return unique.filter(directory=>!unique.some(parent=>parent!==directory&&directory.startsWith(parent+path.sep)))
}

export async function scanLibraries(extraDirs:string[]=[],force=false,background=false){
  const configured=getSetting('MEDIA_DIRS','/srv/media,/media,/mnt').split(',').map(value=>value.trim()).filter(Boolean)
  const downloadDirectory=getSetting('DOWNLOAD_DIR','/srv/media/downloads').trim()
  const directories=uniqueScanDirectories([...configured,downloadDirectory,...extraDirs])
  return scanDirectories(directories,undefined,false,force,background)
}

export async function forceReindexLibraries(){
  const importedPaths=(db.prepare('SELECT content_path FROM torrent_imports').all() as {content_path:string}[]).map(item=>item.content_path)
  metadataAttempts.clear()
  return scanLibraries(importedPaths,true)
}

export async function scanDownloadedContent(contentPath:string){
  const resolved=path.resolve(contentPath)
  await fs.promises.access(resolved,fs.constants.R_OK)
  return scanDirectories([resolved],undefined,false,false,true)
}

export async function scanDrive(device:string,onProgress?:(progress:ScanProgress)=>void){
  if(scanRunning)throw new Error('Une analyse de la médiathèque est déjà en cours.')
  scanRunning=true
  try{
    reportLibraryProgress('Analyse du disque','Montage du disque…')
    const drive=await ensureDriveMounted(device)
    const downloadDirectory=getSetting('DOWNLOAD_DIR','/srv/media/downloads').trim()
    const directories=uniqueScanDirectories([drive.mountpoint,downloadDirectory])
    const result=await scanDirectories(directories,onProgress,true)
    return{...result,drive}
  }finally{scanRunning=false;endLibraryProgress()}
}

// Remember mountpoints across restarts so an unplugged disk keeps its catalogue.
export function updateUsbPresence(drives: DriveInfo[]) {
  const mounted = new Set(drives.map(d => d.mountpoint).filter(dir => dir && dir !== '/'))
  const remember = db.prepare('INSERT OR IGNORE INTO usb_mounts(mountpoint) VALUES(?)')
  const offline = db.prepare('UPDATE media SET available=0,disk_offline=1 WHERE available=1 AND substr(path,1,length(?))=?')
  db.transaction(() => {
    for (const dir of mounted) remember.run(dir)
    const remembered = db.prepare('SELECT mountpoint FROM usb_mounts').all() as {mountpoint:string}[]
    disconnectedMounts = remembered.map(row => row.mountpoint).filter(dir => !mounted.has(dir))
    for (const dir of disconnectedMounts) offline.run(dir + path.sep, dir + path.sep)
  })()
}

export async function scanMountedDrive(mountpoint:string) {
  return scanDirectories([mountpoint],undefined,false,false,true)
}
