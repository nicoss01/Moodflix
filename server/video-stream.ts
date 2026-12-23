import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import path from 'node:path'

const probe = promisify(execFile)

type Track = {
  codec_type?: string
  codec_name?: string
  pix_fmt?: string
  width?: number
  height?: number
  disposition?: {attached_pic?: number}
}

export async function inspectTracks(file: string): Promise<Track[]> {
  try {
    const {stdout} = await probe('ffprobe', [
      '-v', 'error', '-show_entries', 'stream=codec_type,codec_name,pix_fmt,width,height:stream_disposition=attached_pic', '-of', 'json', file,
    ], {timeout: 8000})
    return JSON.parse(stdout).streams || []
  } catch {
    return []
  }
}

// A null plan serves the original file with byte-range support.
export function streamArguments(file: string, start: number, tracks: Track[]): string[] | null {
  const video = tracks.find(track => track.codec_type === 'video' && !track.disposition?.attached_pic)
  const audio = tracks.find(track => track.codec_type === 'audio')
  const h264 = video?.codec_name === 'h264' && ['yuv420p', 'yuvj420p'].includes(video.pix_fmt || '') &&
    (video.width ?? Infinity) <= 1920 && (video.height ?? Infinity) <= 1088
  const mp4Audio = !audio || audio.codec_name === 'aac' || audio.codec_name === 'mp3'
  const extension = path.extname(file).toLowerCase()
  if (start === 0) {
    if (['.mp4', '.m4v'].includes(extension) && h264 && mp4Audio) return null
    if (extension === '.webm' && ['vp8', 'vp9', 'av1'].includes(video?.codec_name || '') &&
        (!audio || ['opus', 'vorbis'].includes(audio.codec_name || ''))) return null
  }

  const videoArgs = h264 ? ['-c:v', 'copy'] : [
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
    '-vf', "scale=w='min(1280,iw)':h='min(720,ih)':force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2", '-g', '30',
  ]
  // When copying video, keep audio from the same keyframe. When encoding video,
  // trim both tracks at the requested time so a copied audio preroll cannot delay the picture.
  const seekArgs = start > 0 ? [...(h264 ? ['-noaccurate_seek'] : []), '-ss', String(start)] : []
  const copyAudio = audio?.codec_name === 'aac' && (start === 0 || h264)
  return [
    '-hide_banner', '-loglevel', 'error', ...seekArgs, '-i', file,
    '-map', '0:V:0', '-map', '0:a:0?', '-sn', '-dn', ...videoArgs,
    ...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-ac', '2', '-b:a', '192k']),
    '-avoid_negative_ts', 'make_zero', '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-frag_duration', '1000000', '-f', 'mp4', 'pipe:1',
  ]
}
