import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs/promises'

const mount = vi.hoisted(()=>({drives:vi.fn(),space:vi.fn()}))
vi.mock('./scanner.js',()=>({detectDrives:mount.drives,ensureDriveMounted:vi.fn()}))
vi.mock('node:fs/promises',async original=>{
  const actual=await original<typeof import('node:fs/promises')>()
  return {...actual,default:actual,statfs:mount.space,
    stat:async(file:string)=>file===path.parse(process.cwd()).root ? {dev:-1} : actual.stat(file)}
})

let dir:string,usb:string,internal:string
let db:typeof import('./db.js')
beforeEach(async()=>{
  vi.resetModules()
  dir=await fs.mkdtemp(path.join(os.tmpdir(),'moodflix-route-'))
  usb=path.join(dir,'USB')
  internal=path.join(dir,'Pi')
  await fs.mkdir(usb)
  vi.stubEnv('MOODFLIX_DATA',dir)
  vi.stubEnv('DOWNLOAD_DIR',internal)
  db=await import('./db.js')
  mount.drives.mockResolvedValue([{mountpoint:usb}])
  mount.space.mockResolvedValue({bavail:100,bsize:1})
})
afterEach(async()=>{
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  db.db.close()
  await fs.rm(dir,{recursive:true,force:true})
})

it('crée Moodflix sur le disque USB et choisit le Pi si le téléchargement ne tient pas',async()=>{
  const {downloadDirectory}=await import('./storage.js')
  expect(await downloadDirectory(100)).toBe(path.join(usb,'Moodflix'))
  expect((await fs.stat(path.join(usb,'Moodflix'))).isDirectory()).toBe(true)
  expect(await downloadDirectory(101)).toBe(internal)
  mount.space.mockResolvedValue({bavail:0,bsize:1})
  expect(await downloadDirectory(0)).toBe(internal)
  mount.drives.mockResolvedValue([])
  expect(await downloadDirectory(1)).toBe(internal)
})

it('réoriente le téléchargement devenu trop volumineux une fois les métadonnées reçues',async()=>{
  const {relocateOverflow}=await import('./torrents.js')
  const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response())
  const job={hash:'first',category:'moodflix',progress:0.1,save_path:path.join(usb,'Moodflix'),amount_left:80}
  await relocateOverflow([job,{...job,hash:'second',amount_left:50},{...job,hash:'finished',progress:1}])
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0][0]).toContain('/torrents/setLocation')
  expect(Object.fromEntries(fetch.mock.calls[0][1]!.body as URLSearchParams)).toEqual({hashes:'second',location:internal})
})
