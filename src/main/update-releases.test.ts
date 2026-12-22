import { describe, expect, it } from 'vitest'
import { selectUpdateRelease } from './update-releases'

function release(
  version: string,
  platforms: ('win32' | 'linux')[] = ['win32', 'linux']
): { tag_name: string; prerelease: boolean; draft: boolean; assets: { name: string }[] } {
  const prerelease = version.includes('-beta.')
  const channel = prerelease ? 'beta' : 'latest'
  const names: string[] = []
  if (platforms.includes('win32')) names.push(`${channel}.yml`, `MultiView-${version}-setup.exe`)
  if (platforms.includes('linux'))
    names.push(
      `${channel}-linux.yml`,
      `multiview-${version}.AppImage`,
      `multiview_${version}_amd64.deb`
    )
  return {
    tag_name: `v${version}`,
    prerelease,
    draft: false,
    assets: names.map((name) => ({ name }))
  }
}

describe('platform-specific update releases', () => {
  it('skips Linux-only publications on Windows and keeps them available on Linux', () => {
    const releases = [release('1.6.1', ['linux']), release('1.6.0')]
    expect(selectUpdateRelease(releases, 'beta', 'win32')?.version).toBe('1.6.0')
    expect(selectUpdateRelease(releases, 'beta', 'linux')?.version).toBe('1.6.1')
  })

  it('orders versions numerically, respects release channels and excludes testing builds', () => {
    const releases = [
      release('1.6.2-beta.2'),
      release('1.6.1'),
      release('1.6.2-beta.10'),
      release('1.6.2-beta.11-testing')
    ]
    expect(selectUpdateRelease(releases, 'beta', 'win32')).toMatchObject({
      version: '1.6.2-beta.10',
      manifestChannel: 'beta'
    })
    expect(selectUpdateRelease(releases, 'stable', 'win32')?.version).toBe('1.6.1')
    expect(selectUpdateRelease([...releases, release('1.6.2')], 'beta', 'win32')).toMatchObject({
      version: '1.6.2',
      manifestChannel: 'latest'
    })
  })

  it('ignores drafts, incorrectly labelled releases and missing installers', () => {
    const releases = [
      { ...release('1.7.0'), draft: true },
      { ...release('1.6.3'), prerelease: true },
      { ...release('1.6.2'), assets: [{ name: 'latest.yml' }] }
    ]
    expect(selectUpdateRelease(releases, 'stable', 'win32')).toBeNull()
  })
})
