import { useEffect, useRef, useState } from 'react'
import type {
  BroadcastCommand,
  BroadcastPaths,
  BroadcastState,
  GsrStreamOptions
} from '@shared/types'
import { BroadcastPreview } from './BroadcastPreview'
import { useI18n } from '../i18n'
import { Icon } from './Icon'
import { buildGsrArgs } from '@shared/gsrArgs'

type ConfSectionProps = {
  title: string
  collapsed: boolean
  onToggle: () => void
  children: React.ReactNode
}

/** A configuration group whose header collapses its content. */
function ConfSection({
  title,
  collapsed,
  onToggle,
  children
}: ConfSectionProps): React.JSX.Element {
  return (
    <div className="broadcast-section">
      <button
        type="button"
        className="broadcast-group broadcast-toggle"
        aria-expanded={!collapsed}
        onClick={onToggle}
      >
        <span className={`broadcast-caret${collapsed ? ' is-collapsed' : ''}`}>▾</span>
        {title}
      </button>
      {!collapsed && children}
    </div>
  )
}

export function BroadcastPage({
  visible,
  iceServers
}: {
  visible: boolean
  iceServers: RTCIceServer[]
}): React.JSX.Element {
  const { t } = useI18n()
  const [state, setState] = useState<BroadcastState | null>(null)
  const [draft, setDraft] = useState<BroadcastPaths | null>(null)
  const [gsrDraft, setGsrDraft] = useState<{ url: string; options: GsrStreamOptions } | null>(
    null
  )
  const [authVisible, setAuthVisible] = useState(false)
  const [confCollapsed, setConfCollapsed] = useState<Record<string, boolean>>({})
  const toggleConf = (id: string): void =>
    setConfCollapsed((current) => ({ ...current, [id]: !current[id] }))
  const [pending, setPending] = useState(false)
  const [localError, setLocalError] = useState('')
  const [profileChoice, setProfileChoice] = useState<string | null>(null)
  const [collectionChoice, setCollectionChoice] = useState<string | null>(null)
  const initialized = useRef(false)

  useEffect(() => {
    let active = true
    let received = false
    const unsubscribe = window.api.onBroadcastState((next) => {
      received = true
      if (active) setState(next)
    })
    void window.api
      .getBroadcastState()
      .then((next) => {
        if (active && !received) setState(next)
      })
      .catch(() => {
        if (active) setLocalError(t('broadcast.status.error'))
      })
    return () => {
      active = false
      unsubscribe()
    }
  }, [t])

  useEffect(() => {
    if (!visible || initialized.current || !state?.supported) return
    initialized.current = true
    void window.api
      .broadcastCommand({ type: 'refresh' })
      .then(setState)
      .catch(() => {
        setLocalError(t('broadcast.status.error'))
      })
  }, [visible, state?.supported, t])

  const paths = draft ?? state?.paths
  const active =
    state !== null &&
    ['connecting', 'waiting-capture', 'live', 'reconnecting', 'stopping'].includes(state.phase)
  const busy = pending || state?.busy === true
  const pathsChanged =
    paths &&
    state &&
    (paths.obsConfig !== state.paths.obsConfig || paths.obsInstall !== state.paths.obsInstall)
  const canStart =
    state?.engine === 'gsr'
      ? state.configured
      : Boolean(
          state?.configured &&
            state.selected &&
            state.windows.some((candidate) => candidate.value === state.selected)
        )
  const profile =
    [profileChoice, state?.profile, state?.activeProfile].find((id) =>
      state?.profiles.some((item) => item.id === id)
    ) ??
    state?.profiles[0]?.id ??
    ''
  const collection =
    [collectionChoice, state?.collection, state?.activeCollection].find((id) =>
      state?.collections.some((item) => item.id === id)
    ) ??
    state?.collections[0]?.id ??
    ''

  const run = async (command: BroadcastCommand): Promise<void> => {
    setPending(true)
    setLocalError('')
    try {
      if (command.type === 'import' && pathsChanged && paths) {
        const saved = await window.api.broadcastCommand({ type: 'paths', paths })
        setState(saved)
        if (saved.error) {
          setLocalError(saved.error || t('broadcast.status.error'))
          return
        }
        setDraft(null)
        setProfileChoice(null)
        setCollectionChoice(null)
        command = { type: 'import' }
      }
      const next = await window.api.broadcastCommand(command)
      // The main handler answers null when it rejects a command; keep the
      // last known state instead of blanking the page.
      if (next) {
        setState(next)
        if (command.type === 'gsrConfig') setGsrDraft(null)
      } else setLocalError(t('broadcast.status.error'))
      if (command.type === 'paths') {
        setDraft(null)
        setProfileChoice(null)
        setCollectionChoice(null)
      }
    } catch {
      setLocalError(t('broadcast.status.error'))
    } finally {
      setPending(false)
    }
  }

  const chooseFolder = async (kind: keyof BroadcastPaths): Promise<void> => {
    if (!paths) return
    try {
      const chosen = await window.api.chooseBroadcastFolder(kind)
      if (chosen) setDraft({ ...paths, [kind]: chosen })
    } catch {
      setLocalError(t('broadcast.status.error'))
    }
  }

  /** Merges a change into the pending GSR configuration draft. */
  const patchGsr = (patch: Partial<GsrStreamOptions>, url?: string): void => {
    if (!state) return
    setGsrDraft({
      url: url ?? gsrDraft?.url ?? state.whipUrl,
      options: { ...(gsrDraft?.options ?? state.gsrOptions), ...patch }
    })
  }

  /** Switches apply at once: patch the draft and save in the same action. */
  const applyGsr = (patch: Partial<GsrStreamOptions>): void => {
    if (!state) return
    const url = gsrDraft?.url ?? state.whipUrl
    const options = { ...(gsrDraft?.options ?? state.gsrOptions), ...patch }
    setGsrDraft({ url, options })
    void run({ type: 'gsrConfig', url, options })
  }

  return (
    <section className="workspace broadcast-workspace" hidden={!visible}>
      <div className="section-heading">
        <div>
          <h2>{t('broadcast.title')}</h2>
          <p>{t('broadcast.subtitle')}</p>
        </div>
      </div>

      {state && !state.supported && <p className="modal-notice">{t('broadcast.unsupported')}</p>}
      {!state && <p className="modal-hint">{localError || t('broadcast.busy')}</p>}
      {state?.supported && state.engine === 'gsr' && (
        <div className="broadcast-content broadcast-content-wide">
          <section className="broadcast-card">
            <h3>{t('broadcast.gsrTitle')}</h3>
            <p className="modal-hint">{t('broadcast.gsrHint')}</p>
            <div className="modal-actions">
              <button
                type="button"
                className={active ? 'secondary-button danger' : 'primary-button'}
                disabled={busy || state.phase === 'stopping' || (!active && !canStart)}
                onClick={() => {
                  void (async () => {
                    if (active) {
                      await run({ type: 'stop' })
                      return
                    }
                    // Pending field edits are part of this broadcast: save
                    // them first so GSR runs with what is on screen.
                    if (gsrDraft !== null) {
                      await run({
                        type: 'gsrConfig',
                        url: gsrDraft.url,
                        options: gsrDraft.options
                      })
                    }
                    await run({ type: 'start' })
                  })()
                }}
              >
                <Icon name={active ? 'stop' : 'play'} size={15} />
                {t(active ? 'broadcast.stop' : 'broadcast.start')}
              </button>
              <button
                type="button"
                className={
                  gsrDraft === null ? 'secondary-button' : 'secondary-button save-ready'
                }
                disabled={active || busy || gsrDraft === null}
                onClick={() =>
                  gsrDraft &&
                  void run({ type: 'gsrConfig', url: gsrDraft.url, options: gsrDraft.options })
                }
              >
                {t('broadcast.saveWhip')}
              </button>
            </div>
            <p className="broadcast-cmd">
              {buildGsrArgs(
                state.whipUrl,
                gsrDraft?.options ?? state.gsrOptions,
                state.selected || 'portal'
              ).join(' ')}
            </p>
            <div className="broadcast-cols">
              <div className="broadcast-col">
                <ConfSection
                  title={t('broadcast.groupConn')}
                  collapsed={confCollapsed.conn === true}
                  onToggle={() => toggleConf('conn')}
                >
            <div className="modal-field">
              <label htmlFor="broadcast-whip">
                <span>{t('broadcast.whipUrl')}</span>
              </label>
              <input
                id="broadcast-whip"
                value={gsrDraft?.url ?? state.whipUrl}
                disabled={active || busy}
                placeholder="https://serveur/stream/whip"
                onChange={(event) => patchGsr({}, event.target.value)}
              />
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-auth">
                <span>{t('broadcast.publishKey')}</span>
              </label>
              <div className="broadcast-path">
                <input
                  id="broadcast-auth"
                  type={authVisible ? 'text' : 'password'}
                  value={gsrDraft?.options.auth ?? state.gsrOptions.auth}
                  disabled={active || busy}
                  onChange={(event) => patchGsr({ auth: event.target.value })}
                />
                <button
                  type="button"
                  className="secondary-button"
                  disabled={active || busy}
                  onClick={() => setAuthVisible((visible) => !visible)}
                >
                  {t(authVisible ? 'broadcast.hideKey' : 'broadcast.showKey')}
                </button>
              </div>
            </div>
            </ConfSection>
            <ConfSection
              title={t('broadcast.groupVideo')}
              collapsed={confCollapsed.video === true}
              onToggle={() => toggleConf('video')}
            >
            <div className="modal-field">
              <label htmlFor="broadcast-fps">
                <span>{t('broadcast.fps')}</span>
              </label>
              <input
                id="broadcast-fps"
                type="number"
                min={1}
                max={240}
                value={gsrDraft?.options.fps ?? state.gsrOptions.fps}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({ fps: Math.max(1, Math.min(240, Number(event.target.value) || 1)) })
                }
              />
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-width">
                <span>{t('broadcast.resolution')}</span>
              </label>
              <div className="broadcast-path">
                <input
                  id="broadcast-width"
                  type="number"
                  min={0}
                  aria-label={t('broadcast.width')}
                  value={gsrDraft?.options.width ?? state.gsrOptions.width}
                  disabled={active || busy}
                  onChange={(event) =>
                    patchGsr({ width: Math.max(0, Number(event.target.value) || 0) })
                  }
                />
                <span className="broadcast-times">×</span>
                <input
                  id="broadcast-height"
                  type="number"
                  min={0}
                  aria-label={t('broadcast.height')}
                  value={gsrDraft?.options.height ?? state.gsrOptions.height}
                  disabled={active || busy}
                  onChange={(event) =>
                    patchGsr({ height: Math.max(0, Number(event.target.value) || 0) })
                  }
                />
              </div>
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-codec">
                <span>{t('broadcast.codec')}</span>
              </label>
              <select
                id="broadcast-codec"
                value={gsrDraft?.options.codec ?? state.gsrOptions.codec}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({ codec: event.target.value as GsrStreamOptions['codec'] })
                }
              >
                <option value="h264">H264</option>
                <option value="hevc">HEVC</option>
                <option value="av1">AV1</option>
                <option value="vp8">VP8</option>
                <option value="vp9">VP9</option>
                <option value="hevc_hdr">HEVC HDR</option>
                <option value="av1_hdr">AV1 HDR</option>
                <option value="hevc_10bit">HEVC 10 bits</option>
                <option value="av1_10bit">AV1 10 bits</option>
              </select>
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-bitrate">
                <span>{t('broadcast.bitrate')}</span>
              </label>
              <input
                id="broadcast-bitrate"
                type="number"
                min={0}
                value={gsrDraft?.options.bitrate ?? state.gsrOptions.bitrate}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({ bitrate: Math.max(0, Number(event.target.value) || 0) })
                }
              />
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-rate-control">
                <span>{t('broadcast.rateControl')}</span>
              </label>
              <select
                id="broadcast-rate-control"
                value={gsrDraft?.options.rateControl ?? state.gsrOptions.rateControl}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({
                    rateControl: event.target.value as GsrStreamOptions['rateControl']
                  })
                }
              >
                <option value="auto">auto</option>
                <option value="qp">QP</option>
                <option value="vbr">VBR</option>
                <option value="cbr">CBR</option>
              </select>
            </div>
            {(gsrDraft?.options.rateControl ?? state.gsrOptions.rateControl) !== 'cbr' &&
              (gsrDraft?.options.rateControl ?? state.gsrOptions.rateControl) !== 'auto' && (
                <div className="modal-field">
                  <label htmlFor="broadcast-quality">
                    <span>{t('broadcast.quality')}</span>
                  </label>
                  <select
                    id="broadcast-quality"
                    value={gsrDraft?.options.quality ?? state.gsrOptions.quality}
                    disabled={active || busy}
                    onChange={(event) =>
                      patchGsr({ quality: event.target.value as GsrStreamOptions['quality'] })
                    }
                  >
                    <option value="medium">medium</option>
                    <option value="high">high</option>
                    <option value="very_high">very_high</option>
                    <option value="ultra">ultra</option>
                  </select>
                </div>
              )}
            <div className="modal-field">
              <label htmlFor="broadcast-frame-mode">
                <span>{t('broadcast.frameMode')}</span>
              </label>
              <select
                id="broadcast-frame-mode"
                value={gsrDraft?.options.frameMode ?? state.gsrOptions.frameMode}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({ frameMode: event.target.value as GsrStreamOptions['frameMode'] })
                }
              >
                <option value="cfr">CFR</option>
                <option value="vfr">VFR</option>
                <option value="content">content</option>
              </select>
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-keyint">
                <span>{t('broadcast.keyint')}</span>
              </label>
              <input
                id="broadcast-keyint"
                type="number"
                min={0.1}
                step={0.1}
                value={gsrDraft?.options.keyintSeconds ?? state.gsrOptions.keyintSeconds}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({
                    keyintSeconds: Math.max(0.1, Number(event.target.value) || 0.1)
                  })
                }
              />
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-tune">
                <span>{t('broadcast.tune')}</span>
              </label>
              <select
                id="broadcast-tune"
                value={gsrDraft?.options.tune ?? state.gsrOptions.tune}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({ tune: event.target.value as GsrStreamOptions['tune'] })
                }
              >
                <option value="performance">performance</option>
                <option value="quality">quality</option>
              </select>
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-encoder">
                <span>{t('broadcast.encoder')}</span>
              </label>
              <select
                id="broadcast-encoder"
                value={gsrDraft?.options.encoder ?? state.gsrOptions.encoder}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({ encoder: event.target.value as GsrStreamOptions['encoder'] })
                }
              >
                <option value="gpu">GPU</option>
                <option value="cpu">CPU (H264)</option>
              </select>
            </div>
            <div className="modal-field">
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={gsrDraft?.options.fallbackCpuEncoding ?? state.gsrOptions.fallbackCpuEncoding}
                  disabled={active || busy}
                  onChange={(event) => applyGsr({ fallbackCpuEncoding: event.target.checked })}
                />{' '}
                {t('broadcast.fallbackCpu')}
              </label>
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-color-range">
                <span>{t('broadcast.colorRange')}</span>
              </label>
              <select
                id="broadcast-color-range"
                value={gsrDraft?.options.colorRange ?? state.gsrOptions.colorRange}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({ colorRange: event.target.value as GsrStreamOptions['colorRange'] })
                }
              >
                <option value="limited">limited</option>
                <option value="full">full</option>
              </select>
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-pixel-format">
                <span>{t('broadcast.pixelFormat')}</span>
              </label>
              <select
                id="broadcast-pixel-format"
                value={gsrDraft?.options.pixelFormat ?? state.gsrOptions.pixelFormat}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({
                    pixelFormat: event.target.value as GsrStreamOptions['pixelFormat']
                  })
                }
              >
                <option value="yuv420">yuv420</option>
                <option value="yuv444">yuv444</option>
              </select>
            </div>
            </ConfSection>
              </div>
              <div className="broadcast-col">
                <ConfSection
                  title={t('broadcast.groupAudio')}
                  collapsed={confCollapsed.audio === true}
                  onToggle={() => toggleConf('audio')}
                >
            <div className="modal-field">
              <label htmlFor="broadcast-audio-input">
                <span>{t('broadcast.audioInput')}</span>
              </label>
              <select
                id="broadcast-audio-input"
                value={gsrDraft?.options.audioInput ?? state.gsrOptions.audioInput}
                disabled={active || busy}
                onChange={(event) => patchGsr({ audioInput: event.target.value })}
              >
                <option value="default_output">{t('broadcast.audioDefault')}</option>
                {state.audioDevices.map((device) => (
                  <option key={device.value} value={device.value}>
                    {device.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-audio-codec">
                <span>{t('broadcast.audioCodec')}</span>
              </label>
              <select
                id="broadcast-audio-codec"
                value={gsrDraft?.options.audioCodec ?? state.gsrOptions.audioCodec}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({ audioCodec: event.target.value as GsrStreamOptions['audioCodec'] })
                }
              >
                <option value="opus">opus</option>
                <option value="aac">aac</option>
                <option value="flac">flac</option>
                <option value="mp3">mp3</option>
              </select>
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-audio-bitrate">
                <span>{t('broadcast.audioBitrate')}</span>
              </label>
              <input
                id="broadcast-audio-bitrate"
                type="number"
                min={0}
                value={gsrDraft?.options.audioBitrate ?? state.gsrOptions.audioBitrate}
                disabled={active || busy}
                onChange={(event) =>
                  patchGsr({ audioBitrate: Math.max(0, Number(event.target.value) || 0) })
                }
              />
            </div>
            </ConfSection>
            <ConfSection
              title={t('broadcast.groupAdvanced')}
              collapsed={confCollapsed.advanced === true}
              onToggle={() => toggleConf('advanced')}
            >
            <div className="preview-switches">
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={gsrDraft?.options.cursor ?? state.gsrOptions.cursor}
                  disabled={active || busy}
                  onChange={(event) => applyGsr({ cursor: event.target.checked })}
                />{' '}
                {t('broadcast.cursor')}
              </label>
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={gsrDraft?.options.lowPower ?? state.gsrOptions.lowPower}
                  disabled={active || busy}
                  onChange={(event) => applyGsr({ lowPower: event.target.checked })}
                />{' '}
                {t('broadcast.lowPower')}
              </label>
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={gsrDraft?.options.writeFirstFrameTs ?? state.gsrOptions.writeFirstFrameTs}
                  disabled={active || busy}
                  onChange={(event) => applyGsr({ writeFirstFrameTs: event.target.checked })}
                />{' '}
                {t('broadcast.firstFrameTs')}
              </label>
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={gsrDraft?.options.excludeMetadata ?? state.gsrOptions.excludeMetadata}
                  disabled={active || busy}
                  onChange={(event) => applyGsr({ excludeMetadata: event.target.checked })}
                />{' '}
                {t('broadcast.excludeMetadata')}
              </label>
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={
                    gsrDraft?.options.restorePortalSession ?? state.gsrOptions.restorePortalSession
                  }
                  disabled={active || busy}
                  onChange={(event) => applyGsr({ restorePortalSession: event.target.checked })}
                />{' '}
                {t('broadcast.restorePortal')}
              </label>
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-ffmpeg-opts">
                <span>{t('broadcast.ffmpegOpts')}</span>
              </label>
              <input
                id="broadcast-ffmpeg-opts"
                value={gsrDraft?.options.ffmpegOpts ?? state.gsrOptions.ffmpegOpts}
                disabled={active || busy}
                onChange={(event) => patchGsr({ ffmpegOpts: event.target.value })}
              />
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-ffmpeg-video-opts">
                <span>{t('broadcast.ffmpegVideoOpts')}</span>
              </label>
              <input
                id="broadcast-ffmpeg-video-opts"
                value={gsrDraft?.options.ffmpegVideoOpts ?? state.gsrOptions.ffmpegVideoOpts}
                disabled={active || busy}
                onChange={(event) => patchGsr({ ffmpegVideoOpts: event.target.value })}
              />
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-ffmpeg-audio-opts">
                <span>{t('broadcast.ffmpegAudioOpts')}</span>
              </label>
              <input
                id="broadcast-ffmpeg-audio-opts"
                value={gsrDraft?.options.ffmpegAudioOpts ?? state.gsrOptions.ffmpegAudioOpts}
                disabled={active || busy}
                onChange={(event) => patchGsr({ ffmpegAudioOpts: event.target.value })}
              />
            </div>
            </ConfSection>
            <ConfSection
              title={t('broadcast.groupSource')}
              collapsed={confCollapsed.source === true}
              onToggle={() => toggleConf('source')}
            >
            <div className="modal-field">
              <label htmlFor="broadcast-window">
                <span>{t('broadcast.window')}</span>
              </label>
              <div className="broadcast-path">
                <select
                  id="broadcast-window"
                  value={state.selected || ''}
                  disabled={busy}
                  onChange={(event) => void run({ type: 'select', window: event.target.value })}
                >
                  <option value="" disabled>
                    {t('broadcast.chooseWindow')}
                  </option>
                  {state.windows.map((capture) => (
                    <option key={capture.value} value={capture.value}>
                      {capture.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={busy}
                  onClick={() => void run({ type: 'refresh' })}
                >
                  <Icon name="refresh" size={15} />
                  {t('broadcast.refresh')}
                </button>
              </div>
            </div>
            </ConfSection>
              </div>
            </div>
            {(localError || state.error) && (
              <p className="form-error" role="alert">
                {localError || state.error}
              </p>
            )}
            {state.warning && <p className="modal-hint">{state.warning}</p>}
          </section>
          <BroadcastPreview state={state} visible={visible} iceServers={iceServers} />
        </div>
      )}
      {state?.supported && state.engine !== 'gsr' && paths && (
        <div className="broadcast-content">
          <section className="broadcast-card">
            <h3>{t('broadcast.configuration')}</h3>
            <div className="modal-field">
              <label htmlFor="broadcast-obs-config">
                <span>{t('broadcast.obsConfig')}</span>
              </label>
              <div className="broadcast-path">
                <input
                  id="broadcast-obs-config"
                  value={paths.obsConfig}
                  disabled={active || busy}
                  onChange={(event) => setDraft({ ...paths, obsConfig: event.target.value })}
                />
                <button
                  type="button"
                  className="secondary-button"
                  disabled={active || busy}
                  onClick={() => void chooseFolder('obsConfig')}
                >
                  {t('broadcast.browse')}
                </button>
              </div>
            </div>
            <div className="modal-field">
              <label htmlFor="broadcast-obs-install">
                <span>{t('broadcast.obsInstall')}</span>
              </label>
              <div className="broadcast-path">
                <input
                  id="broadcast-obs-install"
                  value={paths.obsInstall}
                  disabled={active || busy}
                  onChange={(event) => setDraft({ ...paths, obsInstall: event.target.value })}
                />
                <button
                  type="button"
                  className="secondary-button"
                  disabled={active || busy}
                  onClick={() => void chooseFolder('obsInstall')}
                >
                  {t('broadcast.browse')}
                </button>
              </div>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={!pathsChanged || active || busy}
                onClick={() => void run({ type: 'paths', paths })}
              >
                {t('broadcast.savePaths')}
              </button>
            </div>
            <div className="modal-field">
              <span>{t('broadcast.profileSelect')}</span>
              <select
                aria-label={t('broadcast.profileSelect')}
                value={profile}
                disabled={busy || !!pathsChanged || !state.profiles.length}
                onChange={(event) => setProfileChoice(event.target.value)}
              >
                <option value="" disabled>
                  {t('broadcast.chooseProfile')}
                </option>
                {state.profiles.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="modal-field">
              <span>{t('broadcast.collectionSelect')}</span>
              <select
                aria-label={t('broadcast.collectionSelect')}
                value={collection}
                disabled={busy || !!pathsChanged || !state.collections.length}
                onChange={(event) => setCollectionChoice(event.target.value)}
              >
                <option value="" disabled>
                  {t('broadcast.chooseCollection')}
                </option>
                {state.collections.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="modal-actions">
              <button
                type="button"
                className="secondary-button"
                disabled={busy || state.phase === 'stopping'}
                onClick={() =>
                  void run({
                    type: 'import',
                    profile: profile || undefined,
                    collection: collection || undefined
                  })
                }
              >
                <Icon name="refresh" size={15} />
                {t('broadcast.import')}
              </button>
            </div>
            {state.profile && (
              <p className="modal-hint">
                {t('broadcast.profile', {
                  profile:
                    state.profiles.find((item) => item.id === state.profile)?.label ||
                    state.profile,
                  collection:
                    state.collections.find((item) => item.id === state.collection)?.label ||
                    state.collection ||
                    ''
                })}
              </p>
            )}
          </section>

          <section className="broadcast-card">
            <h3>{t('broadcast.capture')}</h3>
            <div className="modal-field">
              <label htmlFor="broadcast-window">
                <span>{t('broadcast.window')}</span>
              </label>
              <div className="broadcast-path">
                <select
                  id="broadcast-window"
                  value={state.selected || ''}
                  disabled={
                    active || busy || !state.configured || !state.windows.length || !!pathsChanged
                  }
                  onChange={(event) => void run({ type: 'select', window: event.target.value })}
                >
                  <option value="" disabled>
                    {t('broadcast.chooseWindow')}
                  </option>
                  {state.windows.map((capture) => (
                    <option key={capture.value} value={capture.value}>
                      {capture.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="secondary-button"
                  disabled={active || busy || !!pathsChanged}
                  onClick={() => void run({ type: 'refresh' })}
                >
                  <Icon name="refresh" size={15} />
                  {t('broadcast.refresh')}
                </button>
              </div>
            </div>
            <button
              type="button"
              className={active ? 'secondary-button danger' : 'primary-button'}
              disabled={
                busy || state.phase === 'stopping' || (!active && (!canStart || !!pathsChanged))
              }
              onClick={() => void run({ type: active ? 'stop' : 'start' })}
            >
              <Icon name={active ? 'stop' : 'play'} size={15} />
              {t(active ? 'broadcast.stop' : 'broadcast.start')}
            </button>
            {(localError || state.error) && (
              <p className="form-error" role="alert">
                {localError || state.error}
              </p>
            )}
            {state.warning && <p className="modal-hint">{state.warning}</p>}
            {state.obsVersion && <p className="modal-hint">OBS {state.obsVersion}</p>}
          </section>
          <BroadcastPreview state={state} visible={visible} iceServers={iceServers} />
        </div>
      )}
    </section>
  )
}
