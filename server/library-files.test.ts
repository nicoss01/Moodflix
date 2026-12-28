import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const client = vi.hoisted(()=>({listTorrents:vi.fn(),deleteTorrent:vi.fn(),relocateTorrent:vi.fn(),torrentFiles:vi.fn()}))
vi.mock('./torrents.js',async original=>({...await original<typeof import('./torrents.js')>(),...client}))
const storage = vi.hoisted(()=>({externalTargets:vi.fn(),writableTarget:vi.fn()}))
vi.mock('./storage.js',async original=>({...await original<typeof import('./storage.js')>(),...storage}))

let dir:string,external:string
let database:typeof import('./db.js')
let files:typeof import('./library-files.js')

beforeEach(async()=>{
  vi.resetModules()
  vi.resetAllMocks()
  dir=await fs.mkdtemp(path.join(os.tmpdir(),'moodflix-moves-'))
  external=path.join(dir,'USB','Moodflix')
  await fs.mkdir(external,{recursive:true})
  vi.stubEnv('MOODFLIX_DATA',dir)
  database=await import('./db.js')
  files=await import('./library-files.js')
  client.listTorrents.mockResolvedValue([])
  storage.externalTargets.mockResolvedValue([{directory:external,device:2}])
  storage.writableTarget.mockResolvedValue(true)
})
afterEach(async()=>{
  database.db.close()
  vi.unstubAllEnvs()
  await fs.rm(dir,{recursive:true,force:true})
})

async function media(name:string) {
  const file=path.join(dir,'downloads','Une série',name)
  await fs.mkdir(path.dirname(file),{recursive:true})
  await fs.writeFile(file,'video')
  const {lastInsertRowid}=database.db.prepare("INSERT INTO media(path,title,kind) VALUES(?,'Épisode','series')").run(file)
  return {id:Number(lastInsertRowid),path:file}
}

it('retire le torrent avant d’effacer un épisode et conserve les autres fichiers du lot',async()=>{
  const first=await media('S01E01.mkv'),second=await media('S01E02.mkv')
  client.listTorrents.mockResolvedValue([{hash:'pack',content_path:path.dirname(first.path)}])
  client.deleteTorrent.mockImplementation(async()=>expect(await fs.readFile(first.path,'utf8')).toBe('video'))
  await files.removeLibraryFiles([first])
  expect(client.deleteTorrent).toHaveBeenCalledWith('pack')
  await expect(fs.stat(first.path)).rejects.toMatchObject({code:'ENOENT'})
  expect(await fs.readFile(second.path,'utf8')).toBe('video')
  expect(database.db.prepare('SELECT id FROM media').all()).toEqual([{id:second.id}])
})

it('conserve le fichier et la fiche si qBittorrent refuse la suppression',async()=>{
  const first=await media('S01E01.mkv')
  client.listTorrents.mockResolvedValue([{hash:'pack',content_path:first.path}])
  client.deleteTorrent.mockRejectedValue(new Error('Refus'))
  await expect(files.removeLibraryFiles([first])).rejects.toThrow('Refus')
  expect(await fs.readFile(first.path,'utf8')).toBe('video')
  expect(database.db.prepare('SELECT path FROM media').get()).toEqual({path:first.path})
})

it('déplace la vidéo et ses sous-titres en conservant la progression et le nom du dossier',async()=>{
  const first=await media('S01E01.mkv')
  await fs.writeFile(first.path.replace('.mkv','.fr.srt'),'texte')
  database.db.prepare('INSERT INTO progress(profile_id,media_id,position) VALUES(1,?,24)').run(first.id)
  expect(await files.optimizeStorage()).toMatchObject({moved:1,skipped:0,errors:[]})
  const {path:destination,position}=database.db.prepare('SELECT path,position FROM media JOIN progress ON media.id=progress.media_id WHERE media.id=?').get(first.id) as {path:string;position:number}
  expect(position).toBe(24)
  expect(destination.startsWith(external+path.sep)).toBe(true)
  expect(path.basename(path.dirname(destination))).toBe('Une série')
  await expect(fs.stat(first.path)).rejects.toMatchObject({code:'ENOENT'})
  expect(await fs.readFile(destination,'utf8')).toBe('video')
  expect(await fs.readFile(destination.replace('.mkv','.fr.srt'),'utf8')).toBe('texte')
})

it('suit un déplacement asynchrone de qBittorrent sans recréer les épisodes',async()=>{
  const first=await media('S01E01.mkv'),second=await media('S01E02.mkv')
  const root=path.dirname(first.path),save_path=path.dirname(root)
  client.listTorrents.mockResolvedValue([{hash:'pack',save_path,content_path:root,progress:1,size:10}])
  database.db.prepare('INSERT INTO torrent_imports(hash,content_path) VALUES(?,?)').run('pack',root)
  expect(await files.optimizeStorage()).toMatchObject({pending:2,errors:[]})
  expect(client.relocateTorrent).toHaveBeenCalledTimes(1)
  const destination=path.join(client.relocateTorrent.mock.calls[0][1],path.basename(root))
  await fs.rename(root,destination)
  const {finishPendingMoves}=await import('./media-moves.js')
  finishPendingMoves()
  expect(database.db.prepare('SELECT id,path FROM media ORDER BY id').all()).toEqual([first,second].map(file=>({...file,path:path.join(destination,path.basename(file.path))})))
  expect(database.db.prepare('SELECT content_path FROM torrent_imports').get()).toEqual({content_path:destination})
})

it('laisse le fichier sur le Pi quand aucun disque ne peut le recevoir',async()=>{
  const first=await media('S01E01.mkv')
  storage.writableTarget.mockResolvedValue(false)
  expect(await files.optimizeStorage()).toMatchObject({moved:0,skipped:1})
  expect(await fs.readFile(first.path,'utf8')).toBe('video')
})

it('conserve le classement manuel après une réindexation et retrouve les numéros de l’épisode',async()=>{
  const first=await media('S02E04.mkv')
  files.changeMediaKind(first.id,'movie')
  const {scanMountedDrive}=await import('./scanner.js')
  await scanMountedDrive(path.dirname(first.path))
  expect(database.db.prepare('SELECT kind,series_title,season,episode FROM media WHERE id=?').get(first.id))
    .toEqual({kind:'movie',series_title:null,season:null,episode:null})
  expect(files.changeMediaKind(first.id,'series')).toMatchObject({kind:'series',series_title:'Une série',season:2,episode:4})
})

it('distingue deux torrents dont les fichiers partagent le même dossier',async()=>{
  const first=await media('A.mkv'),second=await media('B.mkv')
  const root=path.dirname(first.path)
  client.listTorrents.mockResolvedValue(['a','b'].map(hash=>({hash,save_path:root,content_path:root})))
  client.torrentFiles.mockImplementation(async hash=>new Set([hash==='a'?first.path:second.path]))
  await files.removeLibraryFiles([first])
  expect(client.deleteTorrent.mock.calls).toEqual([['a']])
  expect(await fs.readFile(second.path,'utf8')).toBe('video')
})
