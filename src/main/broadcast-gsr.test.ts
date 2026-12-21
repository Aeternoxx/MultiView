import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_GSR_OPTIONS } from '../shared/gsrOptions'
import type { GsrExit } from './gsr'
import { GsrEngine } from './broadcast-gsr'

const mock = vi.hoisted(() => ({
  getPath: vi.fn(),
  start: vi.fn(),
  stop: vi.fn(),
  probe: vi.fn(),
  available: vi.fn(() => true)
}))

vi.mock('electron', () => ({ app: { getPath: mock.getPath } }))
vi.mock('../shared/whepProbe', () => ({ probeWhepSignaling: mock.probe }))
vi.mock('./gsr', () => ({
  gsrAvailable: mock.available,
  listCaptureOptions: async () => [{ label: 'Monitor', value: 'DP-1' }],
  listAudioDevices: async () => [{ label: 'Audio', value: 'default_output' }],
  GsrController: class {
    running = false
    start(options: unknown, onExit: (result: GsrExit) => void): void {
      this.running = true
      mock.start(options, (result: GsrExit) => {
        this.running = false
        onExit(result)
      })
    }
    async stop(): Promise<void> {
      this.running = false
      mock.stop()
    }
  }
}))

let root: string
let engine: GsrEngine
const url = 'https://example.com/room/whip'

beforeEach(() => {
  vi.stubEnv('XDG_SESSION_TYPE', 'wayland')
  root = mkdtempSync(join(tmpdir(), 'multiview-gsr-'))
  mock.getPath.mockReturnValue(root)
  mock.probe.mockResolvedValue(false)
  engine = new GsrEngine(vi.fn())
})

afterEach(async () => {
  await engine.shutdown()
  vi.clearAllMocks()
  mock.probe.mockReset()
  vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

async function configure(): Promise<void> {
  await engine.command({ type: 'refresh' })
  await engine.command({ type: 'gsrConfig', url, options: DEFAULT_GSR_OPTIONS })
}

describe('Linux broadcast engine', () => {
  it('initializes the portal, persists sanitized settings and restores the selected monitor', async () => {
    await configure()
    expect(await engine.command({ type: 'select', window: 'DP-1' })).toMatchObject({
      selected: 'DP-1'
    })
    const saved = JSON.parse(readFileSync(join(root, 'gsr', 'config.json'), 'utf8'))
    expect(saved).toMatchObject({ stream: { server: url }, source: 'DP-1' })
    expect(new GsrEngine(vi.fn()).getState()).toMatchObject({
      configured: true,
      selected: 'DP-1',
      whepUrl: 'https://example.com/room/whep'
    })
  })

  it('loads the Linux branch configuration from the former MiniOBS folder', () => {
    mkdirSync(join(root, 'miniobs'))
    writeFileSync(
      join(root, 'miniobs', 'config.json'),
      JSON.stringify({ stream: { server: url, fps: 30 } })
    )
    expect(new GsrEngine(vi.fn()).getState()).toMatchObject({
      configured: true,
      gsrOptions: { fps: 30 },
      selected: 'portal'
    })
  })

  it('saves, switches, updates and deletes named profiles while keeping the capture source', async () => {
    const first = { ...DEFAULT_GSR_OPTIONS, fps: 30, auth: 'test-key' }
    const secondUrl = 'https://example.com/another/whip'
    const second = { ...DEFAULT_GSR_OPTIONS, bitrate: 3000 }
    expect(
      await engine.command({ type: 'gsrProfileSave', name: ' First ', url, options: first })
    ).toMatchObject({
      configured: true,
      activeGsrProfile: 'First',
      gsrOptions: first,
      gsrProfiles: [{ name: 'First', url, options: first }]
    })
    await engine.command({ type: 'refresh' })
    await engine.command({ type: 'select', window: 'DP-1' })
    await engine.command({
      type: 'gsrProfileSave',
      name: 'Second',
      url: secondUrl,
      options: second
    })
    expect(await engine.command({ type: 'gsrProfileLoad', name: 'First' })).toMatchObject({
      whipUrl: url,
      whepUrl: 'https://example.com/room/whep',
      gsrOptions: first,
      selected: 'DP-1',
      activeGsrProfile: 'First'
    })
    const updated = { ...first, fps: 50 }
    await engine.command({ type: 'gsrProfileSave', name: 'First', url, options: updated })
    expect(new GsrEngine(vi.fn()).getState()).toMatchObject({
      gsrProfiles: [
        { name: 'First', options: updated },
        { name: 'Second', options: second }
      ],
      activeGsrProfile: 'First',
      selected: 'DP-1'
    })
    await engine.command({ type: 'gsrProfileDelete', name: 'First' })
    expect(new GsrEngine(vi.fn()).getState()).toMatchObject({
      gsrProfiles: [{ name: 'Second', url: secondUrl }],
      activeGsrProfile: null,
      whipUrl: url,
      selected: 'DP-1',
      gsrOptions: updated
    })
  })

  it('imports legacy profiles once and does not restore deleted profiles', async () => {
    await configure()
    // The 1.6.0 file did not contain a profiles property.
    writeFileSync(
      join(root, 'gsr', 'config.json'),
      JSON.stringify({ stream: { server: url }, source: 'DP-1' })
    )
    mkdirSync(join(root, 'miniobs'))
    writeFileSync(
      join(root, 'miniobs', 'config.json'),
      JSON.stringify({
        stream: { server: 'https://example.com/old/whip' },
        profiles: {
          Old: { url: 'https://example.com/old/whip', options: { fps: 25 } },
          Broken: { url: 'invalid' }
        }
      })
    )
    engine = new GsrEngine(vi.fn())
    expect(engine.getState()).toMatchObject({
      whipUrl: url,
      selected: 'DP-1',
      gsrProfiles: [{ name: 'Old', options: { fps: 25 } }]
    })
    await engine.command({ type: 'gsrProfileDelete', name: 'Old' })
    expect(new GsrEngine(vi.fn()).getState().gsrProfiles).toEqual([])
  })

  it('keeps named profiles on ordinary saves and rejects invalid or active profile changes', async () => {
    await engine.command({
      type: 'gsrProfileSave',
      name: 'Profile',
      url,
      options: DEFAULT_GSR_OPTIONS
    })
    await engine.command({ type: 'gsrConfig', url, options: { ...DEFAULT_GSR_OPTIONS, fps: 20 } })
    expect(engine.getState().gsrProfiles[0].options.fps).toBe(DEFAULT_GSR_OPTIONS.fps)
    expect(
      await engine.command({
        type: 'gsrProfileSave',
        name: 'Invalid',
        url: 'invalid',
        options: DEFAULT_GSR_OPTIONS
      })
    ).toMatchObject({ gsrProfiles: [{ name: 'Profile' }], whipUrl: url, error: 'Invalid WHIP URL' })
    await engine.command({ type: 'gsrProfileLoad', name: 'Profile' })
    mock.probe.mockResolvedValueOnce(true)
    await engine.command({ type: 'start' })
    expect(await engine.command({ type: 'gsrProfileDelete', name: 'Profile' })).toMatchObject({
      phase: 'connecting',
      gsrProfiles: [{ name: 'Profile' }]
    })
  })

  it('remains connecting until publication is confirmed and ignores late confirmation after stop', async () => {
    await configure()
    let confirm!: (value: boolean) => void
    mock.probe.mockResolvedValueOnce(false).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          confirm = resolve
        })
    )
    expect(await engine.command({ type: 'start' })).toMatchObject({ phase: 'connecting' })
    expect(await engine.command({ type: 'refresh' })).toMatchObject({ phase: 'connecting' })
    expect(await engine.command({ type: 'stop' })).toMatchObject({ phase: 'ready' })
    confirm(true)
    await Promise.resolve()
    expect(engine.getState().phase).toBe('ready')
  })

  it('becomes live only after a new stream is available', async () => {
    await configure()
    mock.probe.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    await engine.command({ type: 'start' })
    expect(engine.getState().phase).toBe('live')
    expect(mock.start).toHaveBeenCalledTimes(1)
  })

  it('does not attribute a pre-existing remote stream to GSR', async () => {
    await configure()
    mock.probe.mockResolvedValueOnce(true)
    expect(await engine.command({ type: 'start' })).toMatchObject({ phase: 'connecting' })
    expect(engine.getState().warning).toContain('already present')
    expect(mock.probe).toHaveBeenCalledTimes(1)
  })

  it('retries a stale portal session only once and surfaces the next failure', async () => {
    await configure()
    await engine.command({
      type: 'gsrConfig',
      url,
      options: { ...DEFAULT_GSR_OPTIONS, restorePortalSession: true }
    })
    mock.probe.mockResolvedValueOnce(true)
    await engine.command({ type: 'start' })
    const fail = { code: 1, portalFailure: true, error: 'portal error' }
    mock.start.mock.calls[0][1](fail)
    expect(mock.start.mock.calls[1][0].options.restorePortalSession).toBe(false)
    mock.start.mock.calls[1][1](fail)
    expect(engine.getState()).toMatchObject({ phase: 'error' })
    expect(mock.start).toHaveBeenCalledTimes(2)
  })

  it('keeps the existing configuration when a save is invalid and blocks changes while active', async () => {
    await configure()
    expect(
      await engine.command({ type: 'gsrConfig', url: 'bad', options: DEFAULT_GSR_OPTIONS })
    ).toMatchObject({ whipUrl: url })
    mock.probe.mockResolvedValueOnce(true)
    await engine.command({ type: 'start' })
    expect(
      await engine.command({
        type: 'gsrConfig',
        url: 'https://example.com/other/whip',
        options: DEFAULT_GSR_OPTIONS
      })
    ).toMatchObject({ whipUrl: url, phase: 'connecting' })
  })
})
