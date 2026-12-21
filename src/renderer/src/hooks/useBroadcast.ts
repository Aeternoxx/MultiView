import { isAutomaticCaptureMode } from '@shared/types'
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  BroadcastCommand,
  BroadcastPaths,
  BroadcastState,
  GsrStreamOptions,
  ObsChoice,
  ObsCollection
} from '@shared/types'
import { useI18n } from '../i18n'
import { STORAGE_KEYS } from '../lib/storage'
import { usePersistentState } from './usePersistentState'

type GsrDraft = { url: string; options: GsrStreamOptions }

export type BroadcastModel = {
  gsrDraft: GsrDraft | null
  setGsrDraft: (value: GsrDraft | null) => void
  state: BroadcastState | null
  paths: BroadcastPaths | undefined
  active: boolean
  busy: boolean
  pathsChanged: boolean
  canStart: boolean
  localError: string
  profile: string
  collection: string
  scenes: ObsChoice[]
  scene: string
  autoImport: boolean
  run: (command: BroadcastCommand) => Promise<boolean>
  changeSelection: (kind: 'profile' | 'collection' | 'scene', value: string) => void
  chooseFolder: (kind: keyof BroadcastPaths) => Promise<void>
  setDraft: (value: BroadcastPaths | null) => void
  setAutoImport: (value: boolean) => void
}

function defaultScene(collection: ObsCollection | undefined): string {
  return (
    collection?.scenes.find((scene) => scene.id === collection.activeScene)?.id ??
    collection?.scenes[0]?.id ??
    ''
  )
}

export function useBroadcast(): BroadcastModel {
  const { t } = useI18n()
  const [state, setState] = useState<BroadcastState | null>(null)
  const [gsrDraft, setGsrDraft] = useState<GsrDraft | null>(null)
  const [draft, setDraft] = useState<BroadcastPaths | null>(null)
  const [pending, setPending] = useState(false)
  const [localError, setLocalError] = useState('')
  const [profileChoice, setProfileChoice] = useState<string | null>(null)
  const [collectionChoice, setCollectionChoice] = useState<string | null>(null)
  const [sceneChoice, setSceneChoice] = useState<{ collection: string; id: string } | null>(null)
  const [autoImport, setAutoImport] = usePersistentState(
    STORAGE_KEYS.broadcastAutoImport,
    (raw) => raw === 'true',
    false
  )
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

  const refresh = useCallback(() => {
    void window.api
      .broadcastCommand({ type: 'refresh' })
      .then((next) => {
        setState(next)
        setLocalError('')
      })
      .catch(() => {
        setLocalError(t('broadcast.status.error'))
      })
  }, [t])

  // Load the imported configuration at startup so the toolbar can control
  // broadcasting even when the Broadcast page has never been opened.
  useEffect(() => {
    if (initialized.current || !state?.supported) return
    initialized.current = true
    refresh()
  }, [state?.supported, refresh])

  const paths = draft ?? state?.paths
  const active =
    state !== null &&
    ['connecting', 'waiting-capture', 'live', 'reconnecting', 'stopping'].includes(state.phase)
  const busy = pending || state?.busy === true

  // A game may have opened or closed while MultiView was in the background.
  useEffect(() => {
    if (!state?.supported || !state.configured || active || busy) return
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [state?.supported, state?.configured, active, busy, refresh])
  const pathsChanged = Boolean(
    paths &&
    state &&
    (paths.obsConfig !== state.paths.obsConfig || paths.obsInstall !== state.paths.obsInstall)
  )
  const canStart =
    state?.engine === 'gsr'
      ? /^https?:\/\/[^\s]+$/i.test((gsrDraft?.url ?? state.whipUrl).trim())
      : Boolean(
          state?.configured &&
          (isAutomaticCaptureMode(state.captureMode) ||
            (state.captureMode &&
              state.selected &&
              state.windows.some((candidate) => candidate.value === state.selected)))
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
  const selectedCollection = state?.collections.find((item) => item.id === collection)
  const scenes = selectedCollection?.scenes ?? []
  const scene =
    [
      sceneChoice?.collection === collection ? sceneChoice.id : null,
      state?.collection === collection ? state.scene : null
    ].find((id) => scenes.some((item) => item.id === id)) ?? defaultScene(selectedCollection)

  const run = async (command: BroadcastCommand): Promise<boolean> => {
    if (busy) return false
    setPending(true)
    setLocalError('')
    try {
      if (command.type === 'import' && pathsChanged && paths) {
        const saved = await window.api.broadcastCommand({ type: 'paths', paths })
        setState(saved)
        if (saved.error) {
          setLocalError(saved.error)
          return false
        }
        setDraft(null)
        setProfileChoice(null)
        setCollectionChoice(null)
        setSceneChoice(null)
        command = { type: 'import' }
      }
      if (command.type === 'start' && state?.engine === 'gsr' && gsrDraft) {
        const saved = await window.api.broadcastCommand({ type: 'gsrConfig', ...gsrDraft })
        setState(saved)
        if (saved.error) {
          setLocalError(saved.error)
          return false
        }
        setGsrDraft(null)
      }
      const next = await window.api.broadcastCommand(command)
      if (!next) {
        setLocalError(t('broadcast.status.error'))
        return false
      }
      setState(next)
      if (
        !next.error &&
        (command.type === 'gsrConfig' ||
          command.type === 'gsrProfileSave' ||
          (command.type === 'gsrProfileLoad' && command.name !== null))
      )
        setGsrDraft(null)
      if (command.type === 'paths') {
        setDraft(null)
        setProfileChoice(null)
        setCollectionChoice(null)
        setSceneChoice(null)
      }
      return !next.error
    } catch {
      setLocalError(t('broadcast.status.error'))
      return false
    } finally {
      setPending(false)
    }
  }

  const changeSelection = (kind: 'profile' | 'collection' | 'scene', value: string): void => {
    const nextProfile = kind === 'profile' ? value : profile
    const nextCollection = kind === 'collection' ? value : collection
    let nextScene = scene
    if (kind === 'profile') {
      setProfileChoice(value)
    } else if (kind === 'collection') {
      setCollectionChoice(value)
      nextScene = defaultScene(state?.collections.find((item) => item.id === value))
      setSceneChoice({ collection: value, id: nextScene })
    } else {
      nextScene = value
      setSceneChoice({ collection, id: value })
    }

    if (autoImport && nextProfile && nextCollection && nextScene) {
      void run({
        type: 'import',
        profile: nextProfile,
        collection: nextCollection,
        scene: nextScene
      })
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

  return {
    gsrDraft,
    setGsrDraft,
    state,
    paths,
    active,
    busy,
    pathsChanged,
    canStart,
    localError,
    profile,
    collection,
    scenes,
    scene,
    autoImport,
    run,
    changeSelection,
    chooseFolder,
    setDraft,
    setAutoImport
  }
}
