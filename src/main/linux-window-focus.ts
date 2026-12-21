import { execFile, spawn } from 'node:child_process'
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'

const run = promisify(execFile)

/** Use one event-driven KWin script on KDE Wayland, where Electron can miss
 * minimize events. Other desktops use the normal Electron window events. */
export function watchKwinMinimized(onChange: (minimized: boolean) => void): () => void {
  if (
    process.platform !== 'linux' ||
    !/kde/i.test(process.env.XDG_CURRENT_DESKTOP || '') ||
    process.env.XDG_SESSION_TYPE !== 'wayland'
  )
    return () => undefined

  const name = `multiview-${process.pid}`
  const marker = `[${name}]`
  let stopped = false
  let cleanup: (() => Promise<void>) | undefined

  void (async () => {
    const directory = await mkdtemp(join(tmpdir(), 'multiview-kwin-'))
    const path = join(directory, 'watch.js')
    let tool = 'qdbus6'
    let loaded = false
    const method = (
      method: string,
      ...args: string[]
    ): Promise<{ stdout: string; stderr: string }> =>
      run(tool, ['org.kde.KWin', '/Scripting', `org.kde.kwin.Scripting.${method}`, ...args], {
        timeout: 3_000
      })
    const reader = spawn(
      'journalctl',
      ['--user', '-f', '-n', '0', '-o', 'cat', '-g', `\\[${name}\\]`],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    )
    const lines = createInterface({ input: reader.stdout! })
    lines.on('line', (line) => {
      const index = line.indexOf(marker)
      if (!stopped && index !== -1) onChange(line.slice(index + marker.length).trim() === 'true')
    })
    cleanup = async () => {
      lines.close()
      reader.kill()
      if (loaded) await method('unloadScript', name).catch(() => undefined)
      await unlink(path).catch(() => undefined)
      await rmdir(directory).catch(() => undefined)
    }
    const readerStopped = (): void => {
      if (stopped) return
      stopped = true
      void cleanup?.()
    }
    reader.once('error', readerStopped)
    reader.once('close', readerStopped)
    try {
      // Both KWin 5 and 6 expose a minimizedChanged signal on their windows.
      await writeFile(
        path,
        `
        function observe(window) {
          function report() {
            if (window.caption === 'MultiView') console.warn('${marker} ' + window.minimized);
          }
          if (window.minimizedChanged) window.minimizedChanged.connect(report);
          if (window.captionChanged) window.captionChanged.connect(report);
          report();
        }
        var windows = workspace.windowList ? workspace.windowList() : workspace.clientList();
        for (var i = 0; i < windows.length; i++) observe(windows[i]);
        var added = workspace.windowAdded || workspace.clientAdded;
        if (added) added.connect(observe);
      `,
        { mode: 0o600 }
      )
      if (stopped) return
      let result: Awaited<ReturnType<typeof method>>
      try {
        result = await method('loadScript', path, name)
      } catch {
        tool = 'qdbus'
        result = await method('loadScript', path, name)
      }
      if (!/^\d+$/.test(result.stdout.trim())) throw new Error('KWin script unavailable')
      loaded = true
      if (!stopped) await method('start')
    } catch {
      stopped = true
    } finally {
      if (stopped) await cleanup()
    }
  })().catch(() => undefined)

  return () => {
    if (stopped) return
    stopped = true
    void cleanup?.()
  }
}
