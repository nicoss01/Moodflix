import {afterAll,beforeAll,expect,it,vi} from 'vitest'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'

const probe = vi.hoisted(() => vi.fn((command:string,_args:string[],_options:unknown,done:Function) => {
  if (command === 'lsblk') return done(new Error('Montages simulés'))
  done(null,{stdout:JSON.stringify({streams:[{codec_type:'video',codec_name:'h264'}],format:{duration:'90'}})})
}))
vi.mock('node:child_process', () => ({execFile:probe}))

let dir:string
let database:typeof import('./db.js')
let scanner:typeof import('./scanner.js')
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(),'moodflix-library-'))
  vi.stubEnv('MOODFLIX_DATA',dir)
  database = await import('./db.js')
  scanner = await import('./scanner.js')
})
afterAll(async () => {
  database.db.close()
  vi.unstubAllEnvs()
  await fs.rm(dir,{recursive:true,force:true})
})

it('partage la sonde entre requêtes, et invalide les pistes après modification',async () => {
  const {inspectFile} = await import('./media-tracks.js')
  const movie = path.join(dir,'sample.mkv')
  await fs.writeFile(movie,'1')
  await Promise.all([inspectFile(movie),inspectFile(movie)])
  await inspectFile(movie)
  expect(probe).toHaveBeenCalledTimes(1)
  await fs.appendFile(movie,'2')
  expect((await inspectFile(movie)).duration).toBe(90)
  expect(probe).toHaveBeenCalledTimes(2)
})

it('conserve la fiche et la progression au débranchement et retrouve le même épisode au retour',async () => {
  const mountpoint = path.join(dir,'usb')
  await fs.mkdir(mountpoint)
  const movie = path.join(mountpoint,'Film.mkv')
  await fs.writeFile(movie,'movie')
  const drive = {id:'usb',device:'/dev/sda1',name:'Films',label:'Films',model:'',size:1000,fileSystem:'ext4',mounted:true,mountpoint}
  scanner.updateUsbPresence([drive])
  await scanner.scanMountedDrive(mountpoint)
  const row = () => database.db.prepare('SELECT id,available,disk_offline FROM media WHERE path=?').get(movie) as {id:number;available:number;disk_offline:number}
  const {id} = row()
  database.db.prepare('INSERT INTO progress(profile_id,media_id,position) VALUES(1,?,25)').run(id)
  scanner.updateUsbPresence([])
  expect(row()).toEqual({id,available:0,disk_offline:1})
  scanner.updateUsbPresence([drive])
  await scanner.scanMountedDrive(mountpoint)
  expect(row()).toEqual({id,available:1,disk_offline:0})
  expect(database.db.prepare('SELECT position FROM progress WHERE media_id=?').get(id)).toEqual({position:25})
})
