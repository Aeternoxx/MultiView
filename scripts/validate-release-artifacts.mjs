import { readFileSync, readdirSync, statSync, openSync, readSync, closeSync } from 'node:fs'
import { join } from 'node:path'

const [platform, channel, directory = 'dist'] = process.argv.slice(2)
if (!['windows', 'linux'].includes(platform) || !['latest', 'beta'].includes(channel)) {
  throw new Error('Usage: validate-release-artifacts.mjs <windows|linux> <latest|beta>')
}

const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
const suffix = platform === 'linux' ? '-linux' : ''
const manifestName = `${channel}${suffix}.yml`
const files = readdirSync(directory)
const otherChannel = channel === 'latest' ? 'beta' : 'latest'
if (files.includes(`${otherChannel}${suffix}.yml`))
  throw new Error('Unexpected manifest for the other update channel')

const manifest = readFileSync(join(directory, manifestName), 'utf8')
const manifestVersion = /^version:\s*['"]?([^'"\s]+)['"]?\s*$/m.exec(manifest)?.[1]
if (manifestVersion !== version) throw new Error(`Incorrect version in ${manifestName}`)

/** @returns {{path: string, size: number}} */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function artifact(name) {
  const path = join(directory, name)
  const size = statSync(path).size
  if (size === 0) throw new Error(`Empty artifact: ${name}`)
  return { path, size }
}

/** @returns {{path: string, size: number}} */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function describedArtifact(name) {
  const result = artifact(name)
  if (!manifest.includes(name)) throw new Error(`${manifestName} does not describe ${name}`)
  return result
}

if (platform === 'windows') {
  const installer = `MultiView-${version}-setup.exe`
  describedArtifact(installer)
  artifact(`${installer}.blockmap`)
} else {
  const appimage = describedArtifact(`multiview-${version}.AppImage`)
  const debs = files.filter((file) => file.endsWith('.deb'))
  if (debs.length !== 1) throw new Error('Expected exactly one Debian package')
  describedArtifact(debs[0])

  // Electron Builder appends the blockmap and its 4-byte length to AppImage.
  // The externally generated .blockmap file is only required by NSIS.
  const blockmapSize = Number(/^\s*blockMapSize:\s*(\d+)\s*$/m.exec(manifest)?.[1])
  const file = openSync(appimage.path, 'r')
  const footer = Buffer.alloc(4)
  try {
    readSync(file, footer, 0, footer.length, appimage.size - footer.length)
  } finally {
    closeSync(file)
  }
  const embeddedSize = footer.readUInt32BE()
  if (
    !Number.isSafeInteger(blockmapSize) ||
    blockmapSize <= 0 ||
    blockmapSize !== embeddedSize ||
    embeddedSize + 4 >= appimage.size
  ) {
    throw new Error('AppImage embedded blockmap is missing or invalid')
  }
}

console.log(`Validated ${platform} artifacts (${version}, ${channel})`)
