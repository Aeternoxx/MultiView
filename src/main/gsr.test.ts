import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_GSR_OPTIONS } from '../shared/gsrOptions'
import { GsrController } from './gsr'

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawn, execFile: vi.fn(), execFileSync: vi.fn() }))

class FakeChild extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  exitCode: number | null = null
  signalCode: string | null = null
  kill = vi.fn(() => {
    this.signalCode = 'SIGINT'
    this.stderr.end()
    this.stdout.end()
    this.emit('close', null)
    return true
  })
}

const settings = {
  whipUrl: 'https://example.com/room/whip',
  options: { ...DEFAULT_GSR_OPTIONS, auth: 'publish-secret' },
  source: 'portal'
}

describe('GSR process lifecycle', () => {
  it('refuses concurrent children and waits for stop before a new start', async () => {
    const child = new FakeChild()
    spawn.mockReturnValueOnce(child).mockReturnValueOnce(new FakeChild())
    const controller = new GsrController()
    const exit = vi.fn()
    controller.start(settings, exit)
    expect(spawn.mock.calls.at(-1)?.[1]).not.toContain('publish-secret')
    expect(spawn.mock.calls.at(-1)?.[2].env.GSR_AUTH).toBe('publish-secret')
    expect(() => controller.start(settings, exit)).toThrow('already running')
    await controller.stop()
    expect(child.kill).toHaveBeenCalledWith('SIGINT')
    expect(exit).toHaveBeenCalledTimes(1)
    expect(controller.running).toBe(false)
    controller.start(settings, exit)
    await controller.stop()
  })

  it('redacts credentials and emits one failure on close even after a spawn error', () => {
    const child = new FakeChild()
    spawn.mockReturnValueOnce(child)
    const controller = new GsrController()
    const exit = vi.fn()
    controller.start(settings, exit)
    child.stderr.write('portal error publish-secret https://example.com/room/whip\n')
    child.emit('error', new Error('spawn failure'))
    child.stderr.end()
    child.emit('close', 1)
    expect(exit).toHaveBeenCalledTimes(1)
    expect(exit.mock.calls[0][0]).toMatchObject({ portalFailure: true, code: 1 })
    expect(exit.mock.calls[0][0].error).not.toContain('publish-secret')
    expect(exit.mock.calls[0][0].error).not.toContain('https://example.com')
    expect(controller.running).toBe(false)
  })
})
