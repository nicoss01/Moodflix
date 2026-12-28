import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {applyBandwidthLimits,deleteTorrent,setTorrentPaused} from './torrents.js'

describe('gestion des téléchargements',()=>{
  it.each([[true,'stop','pause'],[false,'start','resume']] as const)('commande de pause=%s',async(paused,current,legacy)=>{
    const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(new Response(null,{status:404})).mockResolvedValueOnce(new Response())
    await setTorrentPaused('abc',paused)
    expect(fetch.mock.calls.map(([url])=>String(url).split('/').pop())).toEqual([current,legacy])
    for (const [,init] of fetch.mock.calls) expect(String(init?.body)).toBe('hashes=abc')
  })
  it.each([true,false])('transmet le choix de suppression des fichiers (%s)',async remove=>{
    const fetch=vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response())
    await deleteTorrent('abc',remove)
    expect(String(fetch.mock.calls[0][1]?.body)).toBe('hashes=abc&deleteFiles='+remove)
  })
})
import { assertQbitAddResponse, buildQbitHeaders, buildTorznabUrl, extractTorrentLink, resolveQbitBase, testQbit, torrentContentExists, uploadTorrentFile } from './torrents.js'

afterEach(()=>vi.restoreAllMocks())

describe('limites globales qBittorrent', () => {
  it.each([false, true])('applique et relit le profil alternatif=%s', async alternative => {
    const prefix = alternative ? 'alt_' : ''
    const prefs = {[prefix+'dl_limit']:524288, [prefix+'up_limit']:0}
    const fetch = vi.spyOn(globalThis,'fetch')
      .mockResolvedValueOnce(new Response(''))
      .mockResolvedValueOnce(new Response(alternative ? '1' : '0'))
      .mockResolvedValueOnce(Response.json(prefs))
    await expect(applyBandwidthLimits(512,0,alternative)).resolves.toEqual({download:512,upload:0,alternative})
    const [url, init] = fetch.mock.calls[0]
    expect(String(url)).toMatch(/\/app\/setPreferences$/)
    expect(JSON.parse((init!.body as URLSearchParams).get('json')!)).toEqual(prefs)
  })
  it('signale un plafond ignoré par le client', async () => {
    vi.spyOn(globalThis,'fetch').mockResolvedValueOnce(new Response(''))
      .mockResolvedValueOnce(new Response('0')).mockResolvedValueOnce(Response.json({dl_limit:0,up_limit:0}))
    await expect(applyBandwidthLimits(512,0,false)).rejects.toThrow('limites actives')
  })
})

describe('import depuis un téléphone', () => {
  const bytes = Buffer.concat([Buffer.from('d4:infod6:lengthi1e4:name1:x12:piece lengthi16384e6:pieces20:'),Buffer.alloc(20,0xff),Buffer.from('ee')])
  it('envoie le fichier binaire à qBittorrent avec la catégorie et le dossier configurés', async () => {
    const fetch = vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('Ok.'))
    await expect(uploadTorrentFile(bytes)).resolves.toEqual({ok:true})
    const [url,init] = fetch.mock.calls[0]
    expect(String(url)).toMatch(/\/api\/v2\/torrents\/add$/)
    const form = init!.body as FormData
    expect(form.get('category')).toBe('moodflix')
    expect(form.get('savepath')).toBeTruthy()
    expect(Buffer.from(await (form.get('torrents') as Blob).arrayBuffer())).toEqual(bytes)
  })
  it('signale un fichier incorrect et un refus du client',async () => {
    const fetch = vi.spyOn(globalThis,'fetch').mockResolvedValue(new Response('Fails.'))
    await expect(uploadTorrentFile(Buffer.from('document'))).rejects.toThrow('valides')
    expect(fetch).not.toHaveBeenCalled()
    await expect(uploadTorrentFile(bytes)).rejects.toThrow('refusé')
  })
})

describe('buildTorznabUrl', () => {
  it('conserve les paramètres de l’indexeur et ajoute la clé Torznab', () => {
    const url = buildTorznabUrl('https://indexer.test/api?extended=1', 'secret', { t: 'search', q: 'film test' })
    expect(url.searchParams.get('extended')).toBe('1')
    expect(url.searchParams.get('apikey')).toBe('secret')
    expect(url.searchParams.get('t')).toBe('search')
    expect(url.searchParams.get('q')).toBe('film test')
  })

  it('ne remplace pas une clé déjà incluse dans l’URL', () => {
    const url = buildTorznabUrl('https://indexer.test/api?apikey=dans-url', 'autre', { t: 'caps' })
    expect(url.searchParams.get('apikey')).toBe('dans-url')
  })
})

describe('resolveQbitBase',()=>{
  it('utilise le client local lorsque le réglage est vide',()=>{
    expect(resolveQbitBase('')).toBe('http://127.0.0.1:8080')
  })
  it('normalise une adresse configurée sans produire de chemin relatif',()=>{
    expect(resolveQbitBase(' http://192.168.1.20:8080/ ')).toBe('http://192.168.1.20:8080')
  })
  it('ajoute le Referer exact requis par la protection CSRF qBittorrent',()=>{
    const headers=buildQbitHeaders('http://127.0.0.1:8080','SID=abc')
    expect(headers.get('Referer')).toBe('http://127.0.0.1:8080/')
    expect(headers.get('Cookie')).toBe('SID=abc')
  })
  it('teste réellement les identifiants avant de lire la version',async()=>{
    const fetchMock=vi.spyOn(globalThis,'fetch')
      .mockResolvedValueOnce(new Response('Ok.',{status:200,headers:{'set-cookie':'SID=session; HttpOnly'}}))
      .mockResolvedValueOnce(new Response('5.1.2',{status:200}))
    await expect(testQbit('http://127.0.0.1:8080','admin','secret')).resolves.toEqual({ok:true,version:'5.1.2'})
    const login=fetchMock.mock.calls[0]
    expect(login[0]).toBe('http://127.0.0.1:8080/api/v2/auth/login')
    expect(String(login[1]?.body)).toContain('password=secret')
    expect(new Headers(fetchMock.mock.calls[1][1]?.headers).get('Cookie')).toBe('SID=session')
  })
})

describe('assertQbitAddResponse',()=>{
  it('accepte la confirmation qBittorrent',()=>{
    expect(()=>assertQbitAddResponse('Ok.')).not.toThrow()
  })
  it('refuse le faux succès HTTP 200 de qBittorrent',()=>{
    expect(()=>assertQbitAddResponse('Fails.')).toThrow(/refusé le torrent/)
  })
})

describe('torrentContentExists',()=>{
  it('distingue un contenu vidéo local présent d’un chemin supprimé',()=>{
    const directory=fs.mkdtempSync(path.join(os.tmpdir(),'moodflix-torrent-'))
    try{
      const video=path.join(directory,'Film.mkv')
      fs.writeFileSync(video,'video')
      expect(torrentContentExists(directory)).toBe(true)
      fs.unlinkSync(video)
      expect(torrentContentExists(directory)).toBe(false)
      expect(torrentContentExists(path.join(directory,'absent.mkv'))).toBe(false)
    }finally{fs.rmSync(directory,{recursive:true,force:true})}
  })
})

describe('extractTorrentLink',()=>{
  it('préfère le lien magnet Torznab à la page web du résultat',()=>{
    expect(extractTorrentLink({title:'Film',link:'https://indexeur.test/details/42','torznab:attr':[
      {$:{name:'seeders',value:'10'}},{$:{name:'magneturl',value:'magnet:?xt=urn:btih:ABC123'}}
    ]})).toBe('magnet:?xt=urn:btih:ABC123')
  })
  it('préfère enclosure à la page de détails',()=>{
    expect(extractTorrentLink({link:'https://indexeur.test/details/42',enclosure:{$:{url:'https://indexeur.test/download/42.torrent'}}})).toBe('https://indexeur.test/download/42.torrent')
  })
  it('reconstruit un magnet depuis infohash avant de reprendre link',()=>{
    expect(extractTorrentLink({title:'Ma série',link:'https://indexeur.test/details/42','torznab:attr':{$:{name:'infohash',value:'0123456789ABCDEF'}}})).toContain('magnet:?xt=urn:btih:0123456789ABCDEF')
  })
})
