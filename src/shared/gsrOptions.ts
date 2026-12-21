import type { GsrStreamOptions } from './types'

const GSR_BITRATE_KBPS = 6_000

export const DEFAULT_GSR_OPTIONS: GsrStreamOptions = {
  fps: 60,
  width: 0,
  height: 0,
  codec: 'h264',
  auth: '',
  bitrate: GSR_BITRATE_KBPS,
  rateControl: 'cbr',
  quality: 'very_high',
  frameMode: 'vfr',
  keyintSeconds: 2,
  tune: 'performance',
  encoder: 'gpu',
  fallbackCpuEncoding: false,
  colorRange: 'limited',
  pixelFormat: 'yuv420',
  cursor: true,
  audioInput: 'default_output',
  audioCodec: 'opus',
  audioBitrate: 128,
  lowPower: false,
  writeFirstFrameTs: false,
  excludeMetadata: false,
  // Wayland window capture goes through the portal, whose dialog is where the
  // window/app is picked. Restoring the session silences it but also locks the
  // previous capture, so asking again is the default; the switch in Advanced
  // re-silences it for users who always capture the same source.
  restorePortalSession: false,
  ffmpegOpts: '',
  ffmpegVideoOpts: '',
  ffmpegAudioOpts: ''
}

const CODECS: GsrStreamOptions['codec'][] = [
  'h264',
  'hevc',
  'av1',
  'vp8',
  'vp9',
  'hevc_hdr',
  'av1_hdr',
  'hevc_10bit',
  'av1_10bit'
]

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

function numberOr(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === 'number' ? value : Number.NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function stringOr(value: unknown, fallback: string): string {
  return typeof value === 'string' && !value.includes('\0') ? value : fallback
}

export function normalizeGsrOptions(value: unknown): GsrStreamOptions {
  const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const d = DEFAULT_GSR_OPTIONS
  return {
    fps: numberOr(raw.fps, d.fps, 1, 240),
    width: numberOr(raw.width, 0, 0, 16_384),
    height: numberOr(raw.height, 0, 0, 16_384),
    codec: pick(raw.codec, CODECS, d.codec),
    auth: stringOr(raw.auth, ''),
    bitrate: numberOr(raw.bitrate, d.bitrate, 0, 200_000),
    rateControl: pick(raw.rateControl, ['auto', 'qp', 'vbr', 'cbr'], d.rateControl),
    quality: pick(raw.quality, ['medium', 'high', 'very_high', 'ultra'], d.quality),
    frameMode: pick(raw.frameMode, ['cfr', 'vfr', 'content'], d.frameMode),
    keyintSeconds: numberOr(raw.keyintSeconds, d.keyintSeconds, 0.1, 60),
    tune: pick(raw.tune, ['performance', 'quality'], d.tune),
    encoder: pick(raw.encoder, ['gpu', 'cpu'], d.encoder),
    fallbackCpuEncoding: boolOr(raw.fallbackCpuEncoding, d.fallbackCpuEncoding),
    colorRange: pick(raw.colorRange, ['limited', 'full'], d.colorRange),
    pixelFormat: pick(raw.pixelFormat, ['yuv420', 'yuv444'], d.pixelFormat),
    cursor: boolOr(raw.cursor, d.cursor),
    audioInput: stringOr(raw.audioInput, d.audioInput),
    audioCodec: pick(raw.audioCodec, ['opus', 'aac', 'flac', 'mp3'], d.audioCodec),
    audioBitrate: numberOr(raw.audioBitrate, d.audioBitrate, 0, 1_000),
    lowPower: boolOr(raw.lowPower, d.lowPower),
    writeFirstFrameTs: boolOr(raw.writeFirstFrameTs, d.writeFirstFrameTs),
    excludeMetadata: boolOr(raw.excludeMetadata, d.excludeMetadata),
    restorePortalSession: boolOr(raw.restorePortalSession, d.restorePortalSession),
    ffmpegOpts: stringOr(raw.ffmpegOpts, ''),
    ffmpegVideoOpts: stringOr(raw.ffmpegVideoOpts, ''),
    ffmpegAudioOpts: stringOr(raw.ffmpegAudioOpts, '')
  }
}
