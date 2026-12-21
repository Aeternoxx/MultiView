import type { GsrStreamOptions } from './types'

/**
 * Single source of truth for the GSR command line: the main process spawns it
 * and the Diffusion card previews it, so what is shown is what runs.
 */
export function buildGsrArgs(
  whipUrl: string,
  options: GsrStreamOptions,
  source: string
): string[] {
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
    options.rateControl === 'qp' || options.rateControl === 'vbr'
      ? options.quality
      : String(options.bitrate),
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
    yes(options.restorePortalSession),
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
  // -s scales the output; 0x0 would be wrong, so it is only sent when both
  // dimensions are set. The publish key stays out of the command line when
  // empty to keep it out of ps.
  if (options.width > 0 && options.height > 0)
    args.push('-s', `${options.width}x${options.height}`)
  if (options.auth) args.push('-auth', options.auth)
  if (options.ffmpegOpts) args.push('-ffmpeg-opts', options.ffmpegOpts)
  if (options.ffmpegVideoOpts) args.push('-ffmpeg-video-opts', options.ffmpegVideoOpts)
  if (options.ffmpegAudioOpts) args.push('-ffmpeg-audio-opts', options.ffmpegAudioOpts)
  return args
}