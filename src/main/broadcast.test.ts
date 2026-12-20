import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import { PassThrough, Writable } from 'node:stream'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BroadcastController } from './broadcast'

const mock = vi.hoisted(() => ({
  getPath: vi.fn(),
  getAppPath: vi.fn(),
  spawn: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: mock.getPath,
    getAppPath: mock.getAppPath,
    getVersion: () => '1.4.2-beta.1',
    isPackaged: false
  }
}))
vi.mock('node:child_process', () => ({ spawn: mock.spawn }))

let root: string
let controller: BroadcastController
let configured: boolean
let rejectImport: boolean
let commands: string[]

class FakeWorker extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  phase = configured ? 'ready' : 'unconfigured'
  stdin = new Writable({
    write: (chunk, _encoding, done) => {
      const request = JSON.parse(String(chunk))
      commands.push(request.command)
      let error: string | null = null
      if (request.command === 'import') {
        if (rejectImport) error = 'Invalid OBS configuration'
        else configured = true
      }
      if (request.command === 'start') this.phase = 'live'
      if (request.command === 'stop') this.phase = 'ready'
      const state = {
        configured,
        phase: this.phase,
        windows: configured ? [{ label: 'Game', value: 'Game:Class:game.exe' }] : [],
        selected: configured ? 'Game:Class:game.exe' : null,
        error,
        warning: null,
        obsVersion: '33.0.1',
        profile: configured ? 'Test' : null,
        collection: configured ? 'Game' : null
      }
      this.stdout.write(
        'MINIOBS_JSON ' +
          JSON.stringify({
            type: 'response',
            id: request.id,
            error,
            state
          }) +
          '\n'
      )
      if (request.command === 'shutdown') setImmediate(() => this.kill())
      done()
    }
  })

  kill(): boolean {
    if (this.exitCode !== null) return true
    this.exitCode = 0
    this.stdout.end()
    this.stderr.end()
    this.emit('close', 0)
    return true
  }
}

beforeEach(() => {
  vi.stubGlobal(
    'process',
    Object.create(process, {
      platform: { value: 'win32' },
      arch: { value: 'x64' }
    })
  )
  configured = false
  rejectImport = false
  commands = []
  root = mkdtempSync(join(tmpdir(), 'multiview-broadcast-'))
  const native = join(root, 'native', 'miniobs', 'target', 'release')
  mkdirSync(native, { recursive: true })
  writeFileSync(join(native, 'miniobs-worker.exe'), '')
  mock.getAppPath.mockReturnValue(root)
  mock.getPath.mockImplementation((name: string) => join(root, name))
  mock.spawn.mockImplementation(() => new FakeWorker())
  controller = new BroadcastController(vi.fn())
})

afterEach(async () => {
  await controller.shutdown()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  if (root.startsWith(join(tmpdir(), 'multiview-broadcast-')))
    rmSync(root, { recursive: true, force: true })
})

describe('broadcast controller', () => {
  it('persists custom OBS folders without starting the native worker', async () => {
    const paths = { obsConfig: join(root, 'profiles'), obsInstall: join(root, 'obs') }
    expect(await controller.command({ type: 'paths', paths })).toMatchObject({ paths })
    expect(new BroadcastController(vi.fn()).getState().paths).toEqual(paths)
    expect(mock.spawn).not.toHaveBeenCalled()
  })

  it('imports then restarts the worker, with playback stopped', async () => {
    const result = await controller.command({ type: 'import' })
    expect(result).toMatchObject({ configured: true, phase: 'ready' })
    expect(commands).toEqual(['import', 'shutdown', 'refresh'])
  })

  it('resumes a running broadcast after a successful import and worker restart', async () => {
    configured = true
    await controller.command({ type: 'start' })
    expect(await controller.command({ type: 'import' })).toMatchObject({ phase: 'live' })
    expect(commands).toEqual(['start', 'import', 'shutdown', 'refresh', 'start'])
  })

  it('keeps the existing broadcast running when the import is rejected', async () => {
    configured = true
    await controller.command({ type: 'start' })
    rejectImport = true
    expect(await controller.command({ type: 'import' })).toMatchObject({
      phase: 'live',
      error: 'Invalid OBS configuration'
    })
    expect(commands).toEqual(['start', 'import'])
  })
})
