import {describe, expect, it} from 'vitest'
import {streamArguments} from './video-stream.js'

const h264 = {codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 1920, height: 1080}
const aac = {codec_type: 'audio', codec_name: 'aac'}

describe('lecture vidéo', () => {
  it('respecte la piste demandée même si le navigateur choisirait une autre piste par défaut', () => {
    const tracks = [h264, aac, {...aac,codec_name:'ac3'}]
    expect(streamArguments('film.mp4',0,tracks,0)).toContain('0:a:0?')
    const second = streamArguments('film.mp4',0,tracks,1)!
    expect(second).toContain('0:a:1?')
    expect(second[second.indexOf('-c:a')+1]).toBe('aac')
  })
  it('sert un MP4 compatible directement et remuxe les mêmes pistes dans un MKV', () => {
    expect(streamArguments('film.mp4', 0, [h264, aac])).toBeNull()
    const args = streamArguments('film.MKV', 0, [h264, aac])!
    expect(args[args.indexOf('-c:v') + 1]).toBe('copy')
    expect(args[args.indexOf('-c:a') + 1]).toBe('copy')
  })

  it.each([0, 120])('convertit la vidéo HEVC même quand le son est déjà compatible, à %i s', start => {
    const cover = {...h264, disposition: {attached_pic: 1}}
    const args = streamArguments('film.mkv', start, [cover, {...h264, codec_name: 'hevc'}, aac])!
    expect(args).toContain('libx264')
    expect(args).toContain('0:V:0')
    expect(args.includes('-ss')).toBe(start > 0)
    expect(args[args.indexOf('-c:a') + 1]).toBe(start > 0 ? 'aac' : 'copy')
  })

  it('convertit le H.264 10 bits, accepte une vidéo muette et prévoit un repli si la sonde échoue', () => {
    expect(streamArguments('film.mkv', 0, [{...h264, pix_fmt: 'yuv420p10le'}])).toContain('libx264')
    expect(streamArguments('film.mkv', 0, [h264])).toContain('0:a:0?')
    expect(streamArguments('film.mkv', 0, [])).toContain('libx264')
  })
})
