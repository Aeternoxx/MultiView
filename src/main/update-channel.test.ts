import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'

const mocks = vi.hoisted(() => ({
  readChannel: vi.fn(),
  writeChannel: vi.fn(),
  check: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
  setFeedURL: vi.fn(),
  fetch: vi.fn()
}))

vi.mock('electron', () => ({
  app: { isPackaged: true },
  net: { fetch: mocks.fetch },
  shell: { openExternal: vi.fn() }
}))

vi.mock('./update-preferences', () => ({
  readUpdateChannel: mocks.readChannel,
  writeUpdateChannel: mocks.writeChannel
}))

vi.mock('electron-updater', () => ({
  autoUpdater: Object.assign(new EventEmitter(), {
    currentVersion: { prerelease: [] as string[] },
    checkForUpdates: mocks.check,
    downloadUpdate: mocks.download,
    quitAndInstall: mocks.install,
    setFeedURL: mocks.setFeedURL,
    channel: null,
    allowPrerelease: false,
    allowDowngrade: false
  })
}))

type OfferedUpdate = {
  isUpdateAvailable: boolean
  updateInfo: { version: string }
  cancellationToken: { cancel: ReturnType<typeof vi.fn> }
}

function offer(version: string): OfferedUpdate {
  return {
    isUpdateAvailable: true,
    updateInfo: { version },
    cancellationToken: { cancel: vi.fn() }
  }
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

let updater: typeof import('./updater')
let autoUpdater: typeof import('electron-updater').autoUpdater

beforeEach(async () => {
  vi.resetModules()
  vi.resetAllMocks()
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'win32' } }))
  mocks.readChannel.mockReturnValue('stable')
  mocks.check.mockResolvedValue({ isUpdateAvailable: false })
  mocks.download.mockResolvedValue(['installer.exe'])
  mocks.fetch.mockRejectedValue(new Error('REST API unavailable in this test'))
  updater = await import('./updater')
  autoUpdater = (await import('electron-updater')).autoUpdater
  autoUpdater.currentVersion.prerelease.length = 0
})

afterEach(() => {
  updater.stopAutoUpdater()
  autoUpdater.removeAllListeners()
  vi.unstubAllGlobals()
})

describe('update channels', () => {
  it('uses the stable feed by default and rejects even a beta manifest offered by the feed', async () => {
    mocks.check.mockResolvedValue(offer('1.4.0-beta.1'))
    updater.initAutoUpdater(vi.fn())
    await updater.checkForUpdate()

    expect(autoUpdater.channel).toBe('latest')
    expect(autoUpdater.allowPrerelease).toBe(false)
    expect(autoUpdater.allowDowngrade).toBe(false)
    expect(autoUpdater.autoDownload).toBe(false)
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false)
    expect(mocks.download).not.toHaveBeenCalled()
    expect(updater.getUpdateState()).toMatchObject({ channel: 'stable', phase: 'idle' })
  })

  it('persists beta opt-in, downloads a beta and installs only from the ready state', async () => {
    updater.initAutoUpdater(vi.fn())
    await updater.checkForUpdate()
    mocks.check.mockResolvedValue(offer('1.4.0-beta.1'))

    const state = await updater.setUpdateChannel('beta')

    expect(mocks.writeChannel).toHaveBeenCalledWith('beta')
    expect(autoUpdater.channel).toBe('beta')
    expect(autoUpdater.allowPrerelease).toBe(true)
    expect(autoUpdater.allowDowngrade).toBe(false)
    expect(state).toMatchObject({ channel: 'beta', phase: 'ready', version: '1.4.0-beta.1' })
    expect(mocks.install).not.toHaveBeenCalled()
    updater.installUpdate()
    expect(mocks.install).toHaveBeenCalledWith(true, true)
  })

  it('accepts a stable release on the beta channel', async () => {
    mocks.readChannel.mockReturnValue('beta')
    mocks.check.mockResolvedValue(offer('1.4.0'))
    updater.initAutoUpdater(vi.fn())
    expect(await updater.checkForUpdate()).toMatchObject({ channel: 'beta', phase: 'ready' })
  })

  it('cancels the old download when changing channel and prevents a late beta install', async () => {
    mocks.readChannel.mockReturnValue('beta')
    const beta = offer('1.4.0-beta.1')
    const download = deferred<string[]>()
    mocks.check.mockResolvedValueOnce(beta).mockResolvedValueOnce({ isUpdateAvailable: false })
    mocks.download.mockReturnValueOnce(download.promise)
    updater.initAutoUpdater(vi.fn())
    await vi.waitFor(() => expect(mocks.download).toHaveBeenCalled())

    const switched = updater.setUpdateChannel('stable')
    expect(beta.cancellationToken.cancel).toHaveBeenCalledOnce()
    expect(updater.getUpdateState()).toMatchObject({ channel: 'stable', phase: 'idle' })
    updater.installUpdate()
    expect(mocks.install).not.toHaveBeenCalled()

    // Simulate a late completion even after the cancel request.
    download.resolve(['beta.exe'])
    expect(await switched).toMatchObject({ channel: 'stable', phase: 'idle' })
    updater.installUpdate()
    expect(mocks.install).not.toHaveBeenCalled()
  })

  it('does not download the result of a check started on the previous channel', async () => {
    mocks.readChannel.mockReturnValue('beta')
    const check = deferred<ReturnType<typeof offer>>()
    mocks.check
      .mockReturnValueOnce(check.promise)
      .mockResolvedValueOnce({ isUpdateAvailable: false })
    updater.initAutoUpdater(vi.fn())
    await vi.waitFor(() => expect(mocks.check).toHaveBeenCalledOnce())
    const switched = updater.setUpdateChannel('stable')
    check.resolve(offer('1.4.0-beta.1'))
    await switched
    expect(mocks.download).not.toHaveBeenCalled()
    expect(autoUpdater.channel).toBe('latest')
  })

  it('invalidates a ready beta before looking for a stable update', async () => {
    mocks.readChannel.mockReturnValue('beta')
    mocks.check.mockResolvedValueOnce(offer('1.4.0-beta.1')).mockResolvedValueOnce({
      isUpdateAvailable: false
    })
    updater.initAutoUpdater(vi.fn())
    await updater.checkForUpdate()
    const change = updater.setUpdateChannel('stable')
    updater.installUpdate()
    expect(mocks.install).not.toHaveBeenCalled()
    await change
    expect(updater.getUpdateState()).toMatchObject({ channel: 'stable', phase: 'idle' })
  })

  it('can discover a newer release even when an installer is already ready', async () => {
    mocks.check.mockResolvedValueOnce(offer('1.4.0')).mockResolvedValueOnce(offer('1.4.1'))
    updater.initAutoUpdater(vi.fn())
    await updater.checkForUpdate()
    expect(updater.getUpdateState()?.version).toBe('1.4.0')

    await updater.checkForUpdate()
    expect(updater.getUpdateState()).toMatchObject({ phase: 'ready', version: '1.4.1' })
    expect(mocks.download).toHaveBeenCalledTimes(2)
  })

  it('can retry a failed beta download without changing the selected channel', async () => {
    mocks.readChannel.mockReturnValue('beta')
    mocks.check.mockResolvedValue(offer('1.4.0-beta.1'))
    mocks.download.mockRejectedValueOnce(new Error('interrupted'))
    updater.initAutoUpdater(vi.fn())
    expect(await updater.checkForUpdate()).toMatchObject({
      channel: 'beta',
      phase: 'error',
      error: 'interrupted'
    })
    expect(await updater.checkForUpdate()).toMatchObject({
      channel: 'beta',
      phase: 'ready',
      error: null
    })
  })

  it('allows a downgrade only from an installed prerelease to stable', async () => {
    autoUpdater.currentVersion.prerelease.push('beta', 1)
    mocks.readChannel.mockReturnValue('beta')
    updater.initAutoUpdater(vi.fn())
    await updater.checkForUpdate()
    expect(autoUpdater.allowDowngrade).toBe(false)

    mocks.check.mockResolvedValue(offer('1.3.4'))
    await updater.setUpdateChannel('stable')
    expect(autoUpdater.allowDowngrade).toBe(true)
    expect(updater.getUpdateState()).toMatchObject({ phase: 'ready', version: '1.3.4' })
  })

  it('does not change channel when saving the preference fails', async () => {
    updater.initAutoUpdater(vi.fn())
    await updater.checkForUpdate()
    mocks.writeChannel.mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    await expect(updater.setUpdateChannel('beta')).rejects.toThrow('disk full')
    expect(updater.getUpdateState()?.channel).toBe('stable')
  })

  it('rejects alpha and unrelated prereleases for both channels', () => {
    expect(updater.acceptsUpdateVersion('stable', '1.4.0-beta.1')).toBe(false)
    expect(updater.acceptsUpdateVersion('beta', '1.4.0-alpha.1')).toBe(false)
    expect(updater.acceptsUpdateVersion('beta', '1.4.0-rc.1')).toBe(false)
    expect(updater.acceptsUpdateVersion('beta', '1.4.0-beta.2')).toBe(true)
    expect(updater.acceptsUpdateVersion('stable', '1.4.0')).toBe(true)
  })

  it('uses the highest compatible stable manifest for a beta user even when newer Linux-only releases exist', async () => {
    mocks.readChannel.mockReturnValue('beta')
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => [
        {
          tag_name: 'v1.6.3',
          draft: false,
          prerelease: false,
          assets: [
            { name: 'latest-linux.yml' },
            { name: 'multiview-1.6.3.AppImage' },
            { name: 'multiview_1.6.3_amd64.deb' }
          ]
        },
        {
          tag_name: 'v1.6.2',
          draft: false,
          prerelease: false,
          assets: [{ name: 'latest.yml' }, { name: 'MultiView-1.6.2-setup.exe' }]
        },
        {
          tag_name: 'v1.6.1-beta.3',
          draft: false,
          prerelease: true,
          assets: [{ name: 'beta.yml' }, { name: 'MultiView-1.6.1-beta.3-setup.exe' }]
        }
      ]
    })
    mocks.check.mockResolvedValue(offer('1.6.2'))
    updater.initAutoUpdater(vi.fn())
    expect(await updater.checkForUpdate()).toMatchObject({
      channel: 'beta',
      phase: 'ready',
      version: '1.6.2',
      releaseUrl: 'https://github.com/Aeternoxx/MultiView/releases/tag/v1.6.2'
    })
    expect(mocks.setFeedURL).toHaveBeenLastCalledWith({
      provider: 'generic',
      url: 'https://github.com/Aeternoxx/MultiView/releases/download/v1.6.2/',
      useMultipleRangeRequest: false
    })
    expect(autoUpdater.channel).toBe('latest')
    expect(autoUpdater.allowDowngrade).toBe(false)
    expect(mocks.download).toHaveBeenCalledOnce()
  })

  it('never downloads a manifest belonging to a different release', async () => {
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => [
        {
          tag_name: 'v1.6.2',
          draft: false,
          prerelease: false,
          assets: [{ name: 'latest.yml' }, { name: 'MultiView-1.6.2-setup.exe' }]
        }
      ]
    })
    mocks.check.mockResolvedValue(offer('1.6.3'))
    updater.initAutoUpdater(vi.fn())
    expect(await updater.checkForUpdate()).toMatchObject({
      phase: 'idle',
      error: 'Update manifest version does not match the selected release'
    })
    expect(mocks.download).not.toHaveBeenCalled()
  })
})
