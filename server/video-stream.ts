import path from 'node:path'

export type Track = {
  index?: number
  codec_type?: string
  codec_name?: string
  pix_fmt?: string
  width?: number
  height?: number
  channels?: number
  channel_layout?: string
  disposition?: {attached_pic?: number}
  tags?: {language?: string; title?: string}
}

export function playbackMode(file:string, tracks:Track[]) {
  const video = tracks.find(track => track.codec_type === 'video' && !track.disposition?.attached_pic)
  const audioTracks = tracks.filter(track => track.codec_type === 'audio')
  const audio = audioTracks[0]
  const h264 = video?.codec_name === 'h264' && ['yuv420p', 'yuvj420p'].includes(video.pix_fmt || '') &&
    (video.width ?? Infinity) <= 1920 && (video.height ?? Infinity) <= 1088
  const mp4Audio = !audio || audio.codec_name === 'aac' || audio.codec_name === 'mp3'
  const extension = path.extname(file).toLowerCase()
  if (audioTracks.length <= 1) {
    if (['.mp4', '.m4v'].includes(extension) && h264 && mp4Audio) return 'direct'
    if (extension === '.webm' && ['vp8', 'vp9', 'av1'].includes(video?.codec_name || '') &&
        (!audio || ['opus', 'vorbis'].includes(audio.codec_name || ''))) return 'direct'
  }
  return h264 ? 'remux' : 'transcode'
}

// A null plan serves the original file with byte-range support.
export function streamArguments(file: string, start: number, tracks: Track[], audioIndex = 0, compact=false): string[] | null {
  const mode = playbackMode(file,tracks)
  if (mode === 'direct' && start === 0 && audioIndex === 0) return null
  const video = tracks.find(track => track.codec_type === 'video' && !track.disposition?.attached_pic)
  const h264 = mode === 'remux' || (mode === 'direct' && video?.codec_name === 'h264')
  const audio = tracks.filter(track => track.codec_type === 'audio')[audioIndex]
  const width = compact ? 854 : 1280, height = compact ? 480 : 720
  const videoArgs = h264 ? ['-c:v', 'copy'] : [
    '-c:v', 'libx264', '-preset', 'ultrafast', '-tune', 'zerolatency', '-pix_fmt', 'yuv420p',
    '-vf', `scale=w='min(${width},iw)':h='min(${height},ih)':force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=ceil(iw/2)*2:ceil(ih/2)*2`,
    '-crf', compact ? '26' : '23', '-maxrate', compact ? '2M' : '5M', '-bufsize', compact ? '4M' : '10M', '-g', '30',
  ]
  // When copying video, keep audio from the same keyframe. When encoding video,
  // trim both tracks at the requested time so a copied audio preroll cannot delay the picture.
  const seekArgs = start > 0 ? [...(h264 ? ['-noaccurate_seek'] : []), '-ss', String(start)] : []
  const copyAudio = audio?.codec_name === 'aac' && (start === 0 || h264)
  return [
    '-hide_banner', '-loglevel', 'error', ...seekArgs, '-i', file,
    '-map', '0:V:0', '-map', `0:a:${audioIndex}?`, '-sn', '-dn', ...videoArgs,
    ...(copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-ac', '2', '-b:a', '192k']),
    '-avoid_negative_ts', 'make_zero', '-movflags', 'frag_keyframe+empty_moov+default_base_moof',
    '-frag_duration', '1000000', '-f', 'mp4', 'pipe:1',
  ]
}
