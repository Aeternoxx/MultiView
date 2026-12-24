import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { app } from 'electron'

/**
 * KWin ignores Electron's setAlwaysOnTop on native Wayland, so the floating
 * windows' keep-above state (the one Alt+F3 toggles) is enforced by a tiny KWin
 * scripting hook loaded over DBus. On other WMs the app's setAlwaysOnTop
 * already works (X11) or nothing can be done (GNOME Wayland), and the DBus
 * check below simply skips the whole thing.
 */

/**
 * The keep-above script. `captions` null pins every MultiView window; a list
 * pins exactly those captions and clears keep-above on the others, so the pin
 * button (and its inverse) drives the KWin state.
 */
function buildPinScript(captions: string[] | null): string {
  return `(function(){
  var PINNED=${captions ? JSON.stringify(captions) : 'null'};
  function apply(){
    var l=workspace.windowList();
    for(var i=0;i<l.length;i++){
      var w=l[i];
      if(w.caption=='MultiView')continue;
      if((w.resourceClass||'')!='MultiView')continue;
      var on=PINNED==null?true:PINNED.indexOf(w.caption)>=0;
      if(on){w.keepAbove=false;w.keepAbove=true;workspace.raiseWindow(w);}
      else if(w.keepAbove)w.keepAbove=false;
    }
  }
  function match(w){
    if(w.caption=='MultiView')return false;
    if((w.resourceClass||'')!='MultiView')return false;
    return true;
  }
  function report(w){
    if(match(w))console.warn('[mv-pin] '+w.caption+' keep='+w.keepAbove);
  }
  apply();
  workspace.windowAdded.connect(function(w){
    // The KDE window menu caches keep-above at creation; a false->true flip on
    // the new window refreshes the "keep above" checkbox.
    if(match(w)&&PINNED!=null&&PINNED.indexOf(w.caption)>=0){w.keepAbove=false;w.keepAbove=true;}
    report(w);
    apply();
  });
  workspace.windowActivated.connect(report);
})()
`
}

// Last state pushed to KWin; null means "pin everything".
let currentCaptions: string[] | null = null

function scriptFile(): string {
  return join(app.getPath('home'), '.local', 'share', 'multiview', 'kwin-pin.js')
}

/** Writes the KDE plugin copy (always installed, listed in KWin's script list). */
function writePlugin(): void {
  const dir = join(app.getPath('home'), '.local', 'share', 'kwin', 'scripts', 'multiview-pin')
  rmSync(dir, { recursive: true, force: true })
  const code = join(dir, 'contents', 'code')
  mkdirSync(code, { recursive: true })
  const icon =
    process.resourcesPath && existsSync(join(process.resourcesPath, 'icon.png'))
      ? join(process.resourcesPath, 'icon.png')
      : join(app.getAppPath(), 'resources', 'icon.png')
  const iconPath = join(dir, 'icon.png')
  if (existsSync(icon)) writeFileSync(iconPath, readFileSync(icon))
  writeFileSync(
    join(dir, 'metadata.json'),
    `{
    "KPackageStructure": "KWin/Script",
    "KPlugin": {
        "Authors": [
            {
                "Name": "MisterPomme"
            }
        ],
        "Name": "multiview-pin",
        "Version": "1.0",
        "Icon": "${existsSync(iconPath) ? iconPath : ''}"
    }
}
`
  )
  writeFileSync(join(code, 'main.js'), buildPinScript(currentCaptions))
}

/** Keeps the plugin enabled in kwinrc so KWin loads it at session start. */
function ensurePluginEnabled(): void {
  const child = spawn(
    'kwriteconfig6',
    ['--file', 'kwinrc', '--group', 'Plugins', '--key', 'multiview-pinEnabled', 'true'],
    { stdio: 'ignore' }
  )
  child.on('error', () => undefined)
}

/** True when a KWin session owns the org.kde.KWin name on the session bus. */
function kWinPresent(): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(
      'qdbus6',
      [
        '--session',
        'org.freedesktop.DBus',
        '/org/freedesktop/DBus',
        'org.freedesktop.DBus.NameHasOwner',
        'org.kde.KWin'
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] }
    )
    let out = ''
    child.stdout.on('data', (chunk) => {
      out += String(chunk)
    })
    child.on('error', () => resolve(false))
    child.on('close', () => resolve(out.trim() === 'true'))
  })
}

function callScripting(args: string[]): void {
  const run = (tool: string): void => {
    const child = spawn(tool, ['org.kde.KWin', '/Scripting', ...args], { stdio: 'ignore' })
    child.on('error', () => {
      if (tool === 'qdbus6') run('qdbus')
    })
  }
  run('qdbus6')
}

function load(): void {
  const file = scriptFile()
  callScripting(['org.kde.kwin.Scripting.unloadScript', file])
  callScripting(['org.kde.kwin.Scripting.loadScript', file])
  callScripting(['org.kde.kwin.Scripting.start'])
}

/**
 * Pushes the pinned-caption list to KWin (live reload) and to the plugin copy
 * (next session). Called by the window manager on pin/unpin and window open.
 */
export function syncKwinPin(captions: string[] | null): void {
  if (process.platform !== 'linux') return
  currentCaptions = captions
  writeFileSync(scriptFile(), buildPinScript(captions))
  load()
}

/** Hook file present on disk (the only piece kept; no KDE plugin). */
export function kwinPinStatus(): { installed: boolean; active: boolean } {
  const installed = existsSync(scriptFile())
  return { installed, active: installed }
}

/** One-shot probe logging the current keep-above of every MultiView window. */
const PROBE_SCRIPT = `(function(){
  var l=workspace.windowList();
  for(var i=0;i<l.length;i++){
    var w=l[i];
    if(w.caption=='MultiView')continue;
    if((w.resourceClass||'')!='MultiView')continue;
    console.warn('[mv-pin] '+w.caption+' keep='+w.keepAbove);
  }
})()
`

/**
 * Relogs the keep-above state every 2 s so the app's pin state and the KWin
 * checkbox stay aligned even when no window event fires.
 */
export function startKwinPinProbe(): void {
  if (process.platform !== 'linux') return
  const file = join(app.getPath('temp'), 'multiview-kwin-probe.js')
  writeFileSync(file, PROBE_SCRIPT)
  setInterval(() => {
    callScripting(['org.kde.kwin.Scripting.unloadScript', file])
    callScripting(['org.kde.kwin.Scripting.loadScript', file])
    callScripting(['org.kde.kwin.Scripting.start'])
  }, 2000)
}

/**
 * Follows the journal for the script's '[mv-pin] <caption> keep=<bool>' lines
 * so a keep-above change made from the KDE menu (Alt+F3) can flow back into
 * the app's pin state.
 */
export function startKwinPinWatcher(onState: (caption: string, keep: boolean) => void): void {
  if (process.platform !== 'linux') return
  const child = spawn('journalctl', ['--user', '-f', '-n', '0', '-o', 'cat'], {
    stdio: ['ignore', 'pipe', 'ignore']
  })
  let buffer = ''
  child.stdout.on('data', (chunk) => {
    buffer += String(chunk)
    const lines = buffer.split('\n')
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const m = /\[mv-pin\] (.+) keep=(true|false)$/.exec(line.trim())
      if (m) onState(m[1], m[2] === 'true')
    }
  })
  child.on('error', () => undefined)
}

/** Manual re-register: rewrite the plugin, enable it, reload the live hook. */
export async function registerKwinPin(): Promise<boolean> {
  if (process.platform !== 'linux') return false
  if (!(await kWinPresent())) return false
  writePlugin()
  ensurePluginEnabled()
  writeFileSync(scriptFile(), buildPinScript(currentCaptions))
  load()
  return true
}

/**
 * At every start: the plugin is (re)written and enabled so KWin loads it at
 * session start, and the DBus hook is (re)loaded for the live session.
 */
export async function initKwinPin(): Promise<void> {
  if (process.platform !== 'linux') return
  if (!(await kWinPresent())) return
  writePlugin()
  ensurePluginEnabled()
  writeFileSync(scriptFile(), buildPinScript(currentCaptions))
  load()
}