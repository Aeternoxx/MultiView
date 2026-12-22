import { app, net, shell } from 'electron'
import { autoUpdater, type CancellationToken } from 'electron-updater'
import type { UpdateChannel, UpdateState } from '../shared/types'
import { readUpdateChannel, writeUpdateChannel } from './update-preferences'
import {
  IDLE_UPDATE_STATE,
  RELEASE_PAGE_URL,
  idleUpdateState,
  nextUpdateState,
  type UpdaterEvent
} from './update-state'

import {
  acceptsUpdateVersion,
  GITHUB_OWNER,
  GITHUB_REPO,
  RELEASES_API_URL,
  selectUpdateRelease,
  type UpdateRelease
} from './update-releases'

export { acceptsUpdateVersion }
/** GitHub allows 60 anonymous requests per hour: a slow poll is plenty. */
const RECHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

/**
 * Packaged builds can update themselves: the NSIS installer on Windows and
 * the AppImage on Linux, which electron-updater replaces in place.
 */
export function isAutoUpdateSupported(): boolean {
  return app.isPackaged && (process.platform === 'win32' || process.platform === 'linux')
}

let state: UpdateState = { ...IDLE_UPDATE_STATE }
let recheckTimer: NodeJS.Timeout | null = null
let broadcast: (state: UpdateState) => void = () => undefined
let stopped = true

type UpdateOperation = {
  cancelled: boolean
  releaseCheck: AbortController
  token?: CancellationToken
  promise: Promise<void>
}

let operation: UpdateOperation | null = null

function setState(next: UpdateState): void {
  if (next === state) return
  state = next
  broadcast(state)
}

function publish(event: UpdaterEvent): void {
  setState(nextUpdateState(state, event))
}

function configureChannel(
  channel: UpdateChannel,
  manifestChannel = channel === 'beta' ? 'beta' : 'latest'
): void {
  autoUpdater.channel = manifestChannel
  autoUpdater.allowPrerelease = channel === 'beta'
  // Setting channel enables downgrades in electron-updater. Only allow one
  // when deliberately returning from an installed prerelease to stable.
  autoUpdater.allowDowngrade =
    channel === 'stable' && autoUpdater.currentVersion.prerelease.length > 0
}

export function getUpdateState(): UpdateState | null {
  return isAutoUpdateSupported() && !stopped ? { ...state } : null
}

function cancelOperation(): void {
  if (!operation) return
  operation.cancelled = true
  operation.releaseCheck.abort()
  operation.token?.cancel()
}

/**
 * Downloads start automatically after checking the selected channel.
 * Installation still requires an explicit click on the footer.
 */
export function initAutoUpdater(onState: (state: UpdateState) => void): void {
  if (!isAutoUpdateSupported()) return

  stopped = false
  broadcast = onState
  state = idleUpdateState(readUpdateChannel())
  autoUpdater.setFeedURL({ provider: 'github', owner: GITHUB_OWNER, repo: GITHUB_REPO })
  // Download explicitly so a wrong-channel manifest cannot start a download
  // and a channel change can cancel an in-flight installer.
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.disableWebInstaller = true

  autoUpdater.on('download-progress', (info) => {
    if (operation && !operation.cancelled && state.version) {
      publish({ type: 'progress', percent: info.percent })
    }
  })
  // The check/download promises handle failures, including cancellation.
  // A listener is still required for electron-updater's error events.
  autoUpdater.on('error', (error) => console.error('[MultiView] Updater:', error.message))

  void checkForUpdate()

  if (!recheckTimer) recheckTimer = setInterval(() => void checkForUpdate(), RECHECK_INTERVAL_MS)
}

export function stopAutoUpdater(): void {
  stopped = true
  cancelOperation()
  if (recheckTimer) clearInterval(recheckTimer)
  recheckTimer = null
}

async function runCheck(current: UpdateOperation): Promise<void> {
  const channel = state.channel
  setState({ ...state, checking: true, error: null })
  try {
    configureChannel(channel)
    let release: UpdateRelease | null | undefined
    try {
      const response = await net.fetch(RELEASES_API_URL, {
        headers: { Accept: 'application/vnd.github+json' },
        cache: 'no-store',
        signal: AbortSignal.any([current.releaseCheck.signal, AbortSignal.timeout(10_000)])
      })
      if (!response.ok) throw new Error(`GitHub releases request failed (${response.status})`)
      release = selectUpdateRelease(await response.json(), channel, process.platform)
    } catch (error) {
      if (current.cancelled) return
      // The Atom-based GitHub provider remains usable if the REST API is unavailable.
      console.warn(
        '[MultiView] Update release lookup:',
        error instanceof Error ? error.message : String(error)
      )
    }
    if (current.cancelled) return
    if (release === null) {
      setState(state.phase === 'ready' ? { ...state, checking: false } : idleUpdateState(channel))
      return
    }
    if (release) {
      // A beta-channel user may receive a stable release, whose manifest is latest.yml.
      autoUpdater.setFeedURL({
        provider: 'generic',
        url: release.downloadUrl,
        useMultipleRangeRequest: false
      })
      configureChannel(channel, release.manifestChannel)
    } else {
      autoUpdater.setFeedURL({ provider: 'github', owner: GITHUB_OWNER, repo: GITHUB_REPO })
    }
    const result = await autoUpdater.checkForUpdates()
    if (current.cancelled) return

    if (!result?.isUpdateAvailable || !acceptsUpdateVersion(channel, result.updateInfo.version)) {
      setState(state.phase === 'ready' ? { ...state, checking: false } : idleUpdateState(channel))
      return
    }

    if (release && result.updateInfo.version.replace(/^v/, '') !== release.version)
      throw new Error('Update manifest version does not match the selected release')

    if (state.phase === 'ready' && state.version === result.updateInfo.version) {
      setState({ ...state, checking: false })
      return
    }

    current.token = result.cancellationToken
    if (!current.token) throw new Error('Missing update cancellation token')

    setState({
      ...nextUpdateState(state, { type: 'available', version: result.updateInfo.version }),
      releaseUrl: release?.releaseUrl ?? state.releaseUrl,
      checking: false
    })
    await autoUpdater.downloadUpdate(current.token)
    if (!current.cancelled) publish({ type: 'downloaded', version: result.updateInfo.version })
  } catch (error) {
    if (current.cancelled) return
    const message = error instanceof Error ? error.message : String(error)
    if (state.phase === 'ready') {
      setState({ ...state, checking: false })
      return
    }
    setState({
      ...nextUpdateState(state, { type: 'error', message }),
      checking: false,
      error: message
    })
  }
}

/** Coalesce checks, and drain cancelled downloads before changing the feed. */
export async function checkForUpdate(): Promise<UpdateState | null> {
  if (!isAutoUpdateSupported() || stopped) return null

  if (operation) {
    const previous = operation
    await previous.promise
    if (previous.cancelled) return checkForUpdate()
    return { ...state }
  }

  const current: UpdateOperation = {
    cancelled: false,
    releaseCheck: new AbortController(),
    promise: Promise.resolve()
  }
  operation = current
  current.promise = runCheck(current).finally(() => {
    if (operation === current) operation = null
  })
  await current.promise
  return { ...state }
}

export async function setUpdateChannel(channel: UpdateChannel): Promise<UpdateState | null> {
  if (!isAutoUpdateSupported() || stopped) return null
  if (state.channel === channel) return { ...state }

  writeUpdateChannel(channel)
  cancelOperation()
  setState({ ...idleUpdateState(channel), checking: true })
  return checkForUpdate()
}

/** Previously downloaded installers are only eligible while their channel is selected. */
export function installUpdate(): void {
  if (
    stopped ||
    state.checking ||
    state.phase !== 'ready' ||
    !acceptsUpdateVersion(state.channel, state.version)
  )
    return
  autoUpdater.quitAndInstall(true, true)
}

/** Opens the release page: the fallback whenever the updater is not the answer. */
export async function openReleasePage(): Promise<void> {
  try {
    const { protocol } = new URL(state.releaseUrl || RELEASE_PAGE_URL)
    if (protocol === 'https:') await shell.openExternal(state.releaseUrl || RELEASE_PAGE_URL)
  } catch {
    // Ignore malformed URLs instead of handing them to the OS.
  }
}
