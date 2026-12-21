import type { BroadcastModel } from '../hooks/useBroadcast'
import { useI18n } from '../i18n'
import { BroadcastPreview } from './BroadcastPreview'
import { GsrBroadcastSettings } from './GsrBroadcastSettings'
import { MiniObsBroadcastSettings } from './MiniObsBroadcastSettings'

export function BroadcastPage({
  visible,
  iceServers,
  broadcast
}: {
  visible: boolean
  iceServers: RTCIceServer[]
  broadcast: BroadcastModel
}): React.JSX.Element {
  const { t } = useI18n()
  const { state, localError } = broadcast

  return (
    <section className="workspace broadcast-workspace" hidden={!visible}>
      <div className="section-heading">
        <div>
          <h2>{t('broadcast.title')}</h2>
          <p>{t('broadcast.subtitle')}</p>
        </div>
      </div>
      {state && !state.supported && (
        <p className="modal-notice">
          {t(state.engine === 'gsr' ? 'broadcast.gsrUnsupported' : 'broadcast.unsupported')}
        </p>
      )}
      {!state && <p className="modal-hint">{localError || t('broadcast.busy')}</p>}
      {state?.supported && (
        <div className="broadcast-content">
          <div className="broadcast-settings-column">
            {state.engine === 'gsr' ? (
              <GsrBroadcastSettings broadcast={broadcast} />
            ) : (
              <MiniObsBroadcastSettings broadcast={broadcast} />
            )}
          </div>
          <div className="broadcast-preview-column">
            <BroadcastPreview state={state} visible={visible} iceServers={iceServers} />
          </div>
        </div>
      )}
    </section>
  )
}
