import { useState } from 'react'
import type { GsrStreamOptions } from '@shared/types'
import { buildGsrPreview } from '@shared/gsrArgs'
import type { BroadcastModel } from '../hooks/useBroadcast'
import { useI18n } from '../i18n'
import { Icon } from './Icon'
import { BroadcastControls } from './BroadcastControls'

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

export function GsrBroadcastSettings({
  broadcast
}: {
  broadcast: BroadcastModel
}): React.JSX.Element | null {
  const { t } = useI18n()
  const { state, gsrDraft, setGsrDraft, active, busy, localError, run } = broadcast
  const [authVisible, setAuthVisible] = useState(false)
  const [profileDialog, setProfileDialog] = useState(false)
  const [profileName, setProfileName] = useState('')
  const [confCollapsed, setConfCollapsed] = useState<Record<string, boolean>>({})
  const toggleConf = (id: string): void => {
    setConfCollapsed((current) => ({ ...current, [id]: !current[id] }))
  }
  if (!state) return null
  const profile = state.gsrProfiles.find((entry) => entry.name === state.activeGsrProfile)
  const currentUrl = gsrDraft?.url ?? state.whipUrl
  const currentOptions = gsrDraft?.options ?? state.gsrOptions
  const profileChanged = Boolean(
    profile &&
    (profile.url !== currentUrl ||
      JSON.stringify(profile.options) !== JSON.stringify(currentOptions))
  )
  const duplicateProfile = state.gsrProfiles.some((entry) => entry.name === profileName.trim())
  const canSave = /^https?:\/\/[^\s]+$/i.test(currentUrl.trim())
  const patchGsr = (patch: Partial<GsrStreamOptions>, url?: string): void => {
    setGsrDraft({
      url: url ?? gsrDraft?.url ?? state.whipUrl,
      options: { ...(gsrDraft?.options ?? state.gsrOptions), ...patch }
    })
  }
  return (
    <section className="broadcast-card">
      <h3>{t('broadcast.gsrTitle')}</h3>
      <p className="modal-hint">{t('broadcast.gsrHint')}</p>
      <div className="modal-actions">
        <BroadcastControls broadcast={broadcast} />
        <button
          type="button"
          className={
            gsrDraft || profileChanged ? 'secondary-button save-ready' : 'secondary-button'
          }
          disabled={active || busy || !canSave || (!gsrDraft && !profileChanged)}
          onClick={() =>
            void run(
              profile
                ? {
                    type: 'gsrProfileSave',
                    name: profile.name,
                    url: currentUrl,
                    options: currentOptions
                  }
                : { type: 'gsrConfig', url: currentUrl, options: currentOptions }
            )
          }
        >
          {t('broadcast.saveWhip')}
        </button>
      </div>
      <div className="broadcast-profile-row">
        <select
          className="broadcast-profile-select"
          value={state.activeGsrProfile ?? ''}
          disabled={active || busy}
          aria-label={t('broadcast.profilesPick')}
          onChange={(event) =>
            void run({ type: 'gsrProfileLoad', name: event.target.value || null })
          }
        >
          <option value="">{t('broadcast.profileNone')}</option>
          {state.gsrProfiles.map((entry) => (
            <option key={entry.name} value={entry.name}>
              {entry.name}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="secondary-button"
          disabled={active || busy || !canSave}
          onClick={() => {
            setProfileName('')
            setProfileDialog(true)
          }}
        >
          {t('broadcast.profileSaveAs')}
        </button>
        <button
          type="button"
          className="secondary-button danger"
          disabled={active || busy || !profile}
          onClick={() => profile && void run({ type: 'gsrProfileDelete', name: profile.name })}
        >
          {t('broadcast.profileDelete')}
        </button>
      </div>
      {profileDialog && (
        <div className="modal-backdrop" onClick={() => setProfileDialog(false)}>
          <form
            className="modal-panel modal-panel-narrow"
            role="dialog"
            aria-modal="true"
            aria-labelledby="gsr-profile-title"
            onClick={(event) => event.stopPropagation()}
            onSubmit={(event) => {
              event.preventDefault()
              if (!profileName.trim() || duplicateProfile || !canSave || active || busy) return
              void run({
                type: 'gsrProfileSave',
                name: profileName,
                url: currentUrl,
                options: currentOptions
              }).then((saved) => {
                if (saved) setProfileDialog(false)
              })
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setProfileDialog(false)
            }}
          >
            <header className="modal-header">
              <h3 id="gsr-profile-title">{t('broadcast.profileSaveAs')}</h3>
            </header>
            <section className="modal-section">
              <label className="modal-field">
                <span>{t('broadcast.profileName')}</span>
                <input
                  value={profileName}
                  autoFocus
                  onChange={(event) => setProfileName(event.target.value)}
                />
              </label>
              {duplicateProfile && <p className="form-error">{t('broadcast.profileExists')}</p>}
              {(localError || state.error) && (
                <p className="form-error" role="alert">
                  {localError || state.error}
                </p>
              )}
            </section>
            <div className="modal-footer">
              <button
                type="button"
                className="secondary-button"
                onClick={() => setProfileDialog(false)}
              >
                {t('form.cancel')}
              </button>
              <button
                type="submit"
                className="primary-button"
                disabled={!profileName.trim() || duplicateProfile || !canSave || active || busy}
              >
                {t('broadcast.profileSave')}
              </button>
            </div>
          </form>
        </div>
      )}
      <p className="broadcast-cmd">
        {buildGsrPreview(
          gsrDraft?.url ?? state.whipUrl,
          gsrDraft?.options ?? state.gsrOptions,
          state.selected || 'portal'
        )}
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
            {(gsrDraft?.options.rateControl ?? state.gsrOptions.rateControl) !== 'cbr' && (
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
                  checked={
                    gsrDraft?.options.fallbackCpuEncoding ?? state.gsrOptions.fallbackCpuEncoding
                  }
                  disabled={active || busy}
                  onChange={(event) => patchGsr({ fallbackCpuEncoding: event.target.checked })}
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
                  onChange={(event) => patchGsr({ cursor: event.target.checked })}
                />{' '}
                {t('broadcast.cursor')}
              </label>
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={gsrDraft?.options.lowPower ?? state.gsrOptions.lowPower}
                  disabled={active || busy}
                  onChange={(event) => patchGsr({ lowPower: event.target.checked })}
                />{' '}
                {t('broadcast.lowPower')}
              </label>
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={
                    gsrDraft?.options.writeFirstFrameTs ?? state.gsrOptions.writeFirstFrameTs
                  }
                  disabled={active || busy}
                  onChange={(event) => patchGsr({ writeFirstFrameTs: event.target.checked })}
                />{' '}
                {t('broadcast.firstFrameTs')}
              </label>
              <label>
                <input
                  type="checkbox"
                  role="switch"
                  checked={gsrDraft?.options.excludeMetadata ?? state.gsrOptions.excludeMetadata}
                  disabled={active || busy}
                  onChange={(event) => patchGsr({ excludeMetadata: event.target.checked })}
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
                  onChange={(event) => patchGsr({ restorePortalSession: event.target.checked })}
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
                  disabled={active || busy}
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
                  disabled={active || busy}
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
  )
}
