import { spawnSync } from 'node:child_process'

// The receiver remains available on other platforms. MiniOBS itself uses
// the Windows x64 OBS installation and must be compiled for that platform.
if (process.platform === 'win32' && process.arch === 'x64') {
  const result = spawnSync(
    'cargo',
    [
      'build',
      '--manifest-path',
      'native/miniobs/Cargo.toml',
      '--release',
      '--locked',
      '--bin',
      'miniobs-worker'
    ],
    { stdio: 'inherit' }
  )
  if (result.error) {
    console.error('Unable to build MiniOBS:', result.error.message)
    process.exitCode = 1
  } else {
    process.exitCode = result.status ?? 1
  }
}
