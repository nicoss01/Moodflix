import {execFile} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {promisify} from 'node:util'
import {db} from './db.js'
import {playbackMode, type Track} from './video-stream.js'

const run = promisify(execFile)
type Probe = {version: number; tracks: Track[]; duration: number; title:string}
const pending = new Map<string, Promise<Probe>>()

export async function inspectFile(file: string, force=false): Promise<Probe> {
  const {size, mtimeMs} = await fs.stat(file)
  const row = db.prepare('SELECT payload FROM file_probes WHERE path=? AND size=? AND mtime=?').get(file, size, mtimeMs) as {payload: string} | undefined
  if (row && !force) {
    const cached: Probe = JSON.parse(row.payload)
    if (cached.version === 3) return cached
  }
  const key = JSON.stringify([file, size, mtimeMs])
  const existing = pending.get(key)
  if (existing) return existing
  const task = run('ffprobe', ['-v', 'error', '-show_entries',
    'format=duration:format_tags=title:stream=index,codec_type,codec_name,pix_fmt,width,height,channels,channel_layout:stream_disposition=attached_pic:stream_tags=language,title',
    '-of', 'json', file], {timeout: 15000}).then(({stdout}) => {
    const data = JSON.parse(stdout)
    const info: Probe = {version: 3, title: String(data.format?.tags?.title || '').trim(), tracks: data.streams || [], duration: Math.round(Number(data.format?.duration) || 0)}
    db.prepare('INSERT OR REPLACE INTO file_probes(path,size,mtime,payload) VALUES(?,?,?,?)').run(file, size, mtimeMs, JSON.stringify(info))
    return info
  }).finally(() => pending.delete(key))
  pending.set(key, task)
  return task
}

const textCodecs = new Set(['subrip', 'ass', 'ssa', 'mov_text', 'webvtt', 'text'])
function language(code = '') {
  const aliases: Record<string,string> = {fra:'fr', fre:'fr', eng:'en', deu:'de', ger:'de', spa:'es', ita:'it', jpn:'ja', por:'pt'}
  return aliases[code.toLowerCase()] || code.toLowerCase() || 'und'
}

export async function mediaTracks(file: string) {
  const {tracks, duration} = await inspectFile(file).catch(() => ({tracks:[] as Track[], duration:0}))
  const video = tracks.find(t => t.codec_type === 'video' && !t.disposition?.attached_pic)
  const option = (track: Track, index: number) => ({
    id: String(index), language: language(track.tags?.language), title: track.tags?.title || '',
  })
  const audio = tracks.filter(t => t.codec_type === 'audio').map((t, i) => ({
    ...option(t, i), codec:t.codec_name, channels:t.channels, layout:t.channel_layout,
  }))
  const subtitles = tracks.filter(t => t.codec_type === 'subtitle' && textCodecs.has(t.codec_name || ''))
    .map(t => ({...option(t, t.index!), id: 'embedded-' + t.index}))
  const stem = path.parse(file).name
  const entries = await fs.readdir(path.dirname(file), {withFileTypes: true})
  for (const entry of entries) {
    const name = entry.name
    if (!entry.isFile() || !name.toLowerCase().endsWith('.srt')) continue
    const base = name.slice(0, -4)
    if (base !== stem && !base.startsWith(stem + '.')) continue
    const label = base.slice(stem.length + 1)
    subtitles.push({id: 'file-' + name, language: language(label.split('.')[0]), title: label || 'SRT'})
  }
  return {audio, subtitles, duration, video:video && {width:video.width, height:video.height, codec:video.codec_name}, mode:playbackMode(file,tracks)}
}

export async function subtitlesVtt(file: string, id: string) {
  const {subtitles} = await mediaTracks(file)
  if (!subtitles.some(track => track.id === id)) throw new Error('Sous-titres indisponibles.')
  const source = id.startsWith('file-') ? ['-i', path.join(path.dirname(file), id.slice(5))] :
    ['-i', file, '-map', '0:' + id.slice('embedded-'.length)]
  const {stdout} = await run('ffmpeg', ['-nostdin', '-v', 'error', ...source, '-f', 'webvtt', 'pipe:1'], {maxBuffer: 8 * 1024 * 1024, timeout: 90000})
  return stdout
}
