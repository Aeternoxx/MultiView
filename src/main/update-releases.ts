import type { UpdateChannel } from '../shared/types'

export const GITHUB_OWNER = 'Aeternoxx'
export const GITHUB_REPO = 'MultiView'
export const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=30`
const RELEASES_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`

type ReleaseVersion = { version: string; beta: boolean; order: number[] }

function parseVersion(tag: unknown): ReleaseVersion | null {
  if (typeof tag !== 'string') return null
  const parts = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/.exec(tag)
  if (!parts) return null
  const order = parts.slice(1, 4).map(Number)
  const beta = parts[4] !== undefined
  if (beta) order.push(Number(parts[4]))
  if (!order.every(Number.isSafeInteger)) return null
  if (!beta) order.push(Infinity)
  return { version: tag.replace(/^v/, ''), beta, order }
}

export function acceptsUpdateVersion(channel: UpdateChannel, version: string): boolean {
  const parsed = parseVersion(version)
  return Boolean(parsed && (!parsed.beta || channel === 'beta'))
}

export type UpdateRelease = {
  version: string
  manifestChannel: 'beta' | 'latest'
  downloadUrl: string
  releaseUrl: string
}

function newer(left: ReleaseVersion, right: ReleaseVersion): boolean {
  for (let index = 0; index < left.order.length; index++) {
    if (left.order[index] !== right.order[index]) return left.order[index] > right.order[index]
  }
  return false
}

/** A release must have the manifest and installers for the current platform. */
export function selectUpdateRelease(
  releases: unknown,
  channel: UpdateChannel,
  platform: NodeJS.Platform
): UpdateRelease | null {
  if (!Array.isArray(releases)) throw new Error('Invalid GitHub releases response')
  if (platform !== 'win32' && platform !== 'linux') return null

  let best: { parsed: ReleaseVersion; release: UpdateRelease } | null = null
  for (const item of releases) {
    if (!item || typeof item !== 'object') continue
    const entry = item as Record<string, unknown>
    if (entry.draft !== false || typeof entry.tag_name !== 'string') continue
    const parsed = parseVersion(entry.tag_name)
    if (!parsed || entry.prerelease !== parsed.beta || (parsed.beta && channel !== 'beta')) continue
    if (!Array.isArray(entry.assets)) continue

    const names = new Set(entry.assets.map((asset) => asset?.name))
    const manifestChannel = parsed.beta ? 'beta' : 'latest'
    const required =
      platform === 'win32'
        ? [`${manifestChannel}.yml`, `MultiView-${parsed.version}-setup.exe`]
        : [
            `${manifestChannel}-linux.yml`,
            `multiview-${parsed.version}.AppImage`,
            `multiview_${parsed.version}_amd64.deb`
          ]
    if (!required.every((name) => names.has(name))) continue
    if (best && !newer(parsed, best.parsed)) continue

    const tag = encodeURIComponent(entry.tag_name)
    best = {
      parsed,
      release: {
        version: parsed.version,
        manifestChannel,
        downloadUrl: `${RELEASES_URL}/download/${tag}/`,
        releaseUrl: `${RELEASES_URL}/tag/${tag}`
      }
    }
  }
  return best?.release ?? null
}
