import type { GsrStreamOptions } from './types'

/**
 * Single source of truth for the GSR command line: the main process spawns it
 * and the Diffusion card previews it, so what is shown is what runs.
 */
export function buildGsrArgs(whipUrl: string, options: GsrStreamOptions, source: string): string[] {
  const yes = (value: boolean): string => (value ? 'yes' : 'no')
  const args = [
    'gpu-screen-recorder',
    '-w',
    source || 'portal',
    '-k',
    options.codec,
    '-bm',
    options.rateControl,
    // -q takes a bitrate in CBR and a quality preset in QP/VBR.
    '-q',
    options.rateControl === 'cbr' ? String(options.bitrate) : options.quality,
    '-fm',
    options.frameMode,
    '-f',
    String(options.fps),
    '-cr',
    options.colorRange,
    '-pixfmt',
    options.pixelFormat,
    '-tune',
    options.tune,
    '-encoder',
    options.encoder,
    '-fallback-cpu-encoding',
    yes(options.fallbackCpuEncoding),
    '-cursor',
    yes(options.cursor),
    '-low-power',
    yes(options.lowPower),
    '-write-first-frame-ts',
    yes(options.writeFirstFrameTs),
    '-exclude-metadata',
    yes(options.excludeMetadata),
    '-restore-portal-session',
    yes((source || 'portal') === 'portal' && options.restorePortalSession),
    '-keyint',
    String(options.keyintSeconds),
    '-a',
    options.audioInput,
    '-ac',
    options.audioCodec,
    '-ab',
    String(options.audioBitrate),
    '-c',
    'whip',
    '-o',
    whipUrl
  ]
  // -s sets the maximum output dimensions only when both are specified.
  if (options.width > 0 && options.height > 0) args.push('-s', `${options.width}x${options.height}`)
  if (options.ffmpegOpts) args.push('-ffmpeg-opts', options.ffmpegOpts)
  if (options.ffmpegVideoOpts) args.push('-ffmpeg-video-opts', options.ffmpegVideoOpts)
  if (options.ffmpegAudioOpts) args.push('-ffmpeg-audio-opts', options.ffmpegAudioOpts)
  return args
}
/** A display-only command, with the sensitive fields masked even when edited. */
export function buildGsrPreview(
  whipUrl: string,
  options: GsrStreamOptions,
  source: string
): string {
  let displayUrl: string
  try {
    const url = new URL(whipUrl)
    if (url.username) url.username = 'redacted'
    if (url.password) url.password = 'redacted'
    for (const key of url.searchParams.keys()) url.searchParams.set(key, 'redacted')
    url.hash = ''
    displayUrl = url.toString()
  } catch {
    displayUrl = '[WHIP URL]'
  }
  const command = buildGsrArgs(
    displayUrl,
    {
      ...options,
      ffmpegOpts: options.ffmpegOpts ? '[redacted]' : '',
      ffmpegVideoOpts: options.ffmpegVideoOpts ? '[redacted]' : '',
      ffmpegAudioOpts: options.ffmpegAudioOpts ? '[redacted]' : ''
    },
    source
  )
    .map((arg) => (/\s/.test(arg) ? JSON.stringify(arg) : arg))
    .join(' ')
  return options.auth ? `GSR_AUTH=[redacted] ${command}` : command
}
