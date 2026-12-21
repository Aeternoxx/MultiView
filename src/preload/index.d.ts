import type { MultiviewApi } from '../shared/api'

declare global {
  interface Window {
    api: MultiviewApi
  }
}
