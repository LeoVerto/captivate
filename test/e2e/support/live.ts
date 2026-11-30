/**
 * Helpers for show-critical (E1) scenarios: deterministic projects, a tap on
 * the control state the renderer publishes to main, Art-Net timing and
 * IPC shortcuts. See docs/testing/E2E.md and docs/testing/findings/E1.md.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import type { ElectronApplication, Page } from 'playwright/test'
import { decodeArtDmx, type UdpCapture } from '../../helpers/udpCapture'

// ---------------------------------------------------------------------------
// Project shaping
// ---------------------------------------------------------------------------

/** Names of the scenes `makeStaticScenes` writes, in order. */
export const STATIC_SCENES = [
  { id: 'e2e_red', name: 'E2E Red', hue: 0, brightness: 1 },
  { id: 'e2e_blue', name: 'E2E Blue', hue: 0.66, brightness: 0.6 },
  { id: 'e2e_green', name: 'E2E Green', hue: 0.33, brightness: 0.3 },
] as const

/**
 * Replace the light scenes of a save with three static ones (no modulators,
 * no randomizer triggers, auto-scene off). Output then only changes when the
 * operator changes something, so frames can be compared byte for byte.
 */
export function makeStaticScenes(save: { state: Record<string, any> }, activeIndex = 0): void {
  const light = save.state.light
  if (!light?.ids?.length) throw new Error('makeStaticScenes: save has no light scenes to clone')
  const template = structuredClone(light.byId[light.ids[0]])
  const byId: Record<string, unknown> = {}
  for (const s of STATIC_SCENES) {
    const scene = structuredClone(template)
    scene.name = s.name
    scene.modulators = []
    scene.splitScenes = [scene.splitScenes[0]]
    const split = scene.splitScenes[0]
    split.baseParams = {
      ...split.baseParams,
      hue: s.hue,
      saturation: 1,
      brightness: s.brightness,
      x: 0.5,
      y: 0.5,
      width: 1,
      height: 1,
      // Movers: hold still.
      xAxis: 0.5,
      yAxis: 0.5,
      randomize: 0,
    }
    split.randomizer = { ...(split.randomizer ?? {}), triggerDensity: 0 }
    split.groups = {}
    byId[s.id] = scene
  }
  save.state.light = {
    ...light,
    ids: STATIC_SCENES.map((s) => s.id),
    byId,
    active: STATIC_SCENES[activeIndex].id,
    auto: { ...(light.auto ?? {}), enabled: false },
  }
}

/** Atmospherics settings in a save's device section (`connectionSettings.atmos`). */
export function atmosOf(save: { state: Record<string, any> }): Record<string, any> {
  const cs = save.state.device?.connectionSettings
  if (!cs) throw new Error('atmosOf: save has no device.connectionSettings')
  cs.atmos ??= {}
  return cs.atmos
}

/** Bind keyboard shortcuts in the save's device section (chord id = KeyboardEvent.code). */
export function bindKeys(save: { state: Record<string, any> }, bindings: Record<string, unknown>): void {
  const device = save.state.device
  if (!device) throw new Error('bindKeys: save has no device section')
  device.keyboardShortcuts = { ...(device.keyboardShortcuts ?? {}) }
  for (const [chord, action] of Object.entries(bindings)) {
    device.keyboardShortcuts[chord] = { action }
  }
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export interface FileSnapshot {
  path: string
  exists: boolean
  sha256: string | null
  size: number
  mtimeMs: number
}

export function snapshotFile(file: string): FileSnapshot {
  if (!fs.existsSync(file)) return { path: file, exists: false, sha256: null, size: 0, mtimeMs: 0 }
  const buf = fs.readFileSync(file)
  return {
    path: file,
    exists: true,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    size: buf.length,
    mtimeMs: fs.statSync(file).mtimeMs,
  }
}

/** Light scene names and patched fixture count of a `.cap`, for readable diffs. */
export function summarizeCap(file: string): { lightScenes: string[]; fixtures: number; activeLight: string } {
  const save = JSON.parse(fs.readFileSync(file, 'utf8'))
  const light = save.state?.light ?? { ids: [], byId: {} }
  const universe = save.state?.dmx?.universe
  const fixtures = Array.isArray(universe) ? universe.length : Object.keys(universe ?? {}).length
  return {
    lightScenes: (light.ids ?? []).map((id: string) => light.byId?.[id]?.name),
    fixtures,
    activeLight: light.byId?.[light.active]?.name,
  }
}

function fixtureTypeShape(ft: any) {
  return { id: ft?.id, name: ft?.name, channels: Array.isArray(ft?.channels) ? ft.channels.length : 0 }
}

/**
 * The show content of a `.cap` that loading it and writing it back must
 * preserve: light scenes (ids, names, order, active), the patch (fixture id,
 * type, address, universe) and the patched fixtures' types (id, name, channel
 * count). Leaves out what a load legitimately normalises (`savedAt`, zero
 * base params the load adds, empty sections it drops, key order).
 */
export function capContent(file: string) {
  const state = JSON.parse(fs.readFileSync(file, 'utf8')).state ?? {}
  const light = state.light ?? { ids: [], byId: {} }
  const dmx = state.dmx ?? {}
  const universe: any[] = Array.isArray(dmx.universe) ? dmx.universe : Object.values(dmx.universe ?? {})
  const patch = universe
    .map((f) => ({ id: f.id, type: f.type, ch: f.ch, universe: f.universe ?? null }))
    .sort((a, b) => String(a.id).localeCompare(String(b.id)))
  const usedTypes = [...new Set(patch.map((f) => f.type))].sort()
  return {
    light: {
      ids: light.ids ?? [],
      names: (light.ids ?? []).map((id: string) => light.byId?.[id]?.name),
      active: light.active,
    },
    patch,
    fixtureTypes: usedTypes.map((id) => fixtureTypeShape(dmx.fixtureTypesByID?.[id])),
  }
}

/** Fixture types in a `.cfx` library (id, name, channel count), sorted by id. */
export function cfxContent(file: string) {
  const lib = JSON.parse(fs.readFileSync(file, 'utf8'))
  return (lib.fixtures ?? []).map(fixtureTypeShape).sort((a: any, b: any) => String(a.id).localeCompare(String(b.id)))
}

// ---------------------------------------------------------------------------
// IPC from the renderer
// ---------------------------------------------------------------------------

export function ipcInvoke<T = any>(page: Page, channel: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(
    ([c, a]) => (window as any).electron.ipcRenderer.invoke(c, ...(a as unknown[])),
    [channel, args] as const
  )
}

/**
 * Dispatch a Redux action in the primary window the way a detached window,
 * MIDI or remote does it: `dispatch_to_main`, which main broadcasts back as
 * `dispatch` and the primary window applies (`on_dispatch`).
 */
export async function dispatchViaMain(page: Page, action: { type: string; payload?: unknown }): Promise<void> {
  await page.evaluate((a) => (window as any).electron.ipcRenderer.send('dispatch_to_main', a), action)
}

// ---------------------------------------------------------------------------
// Tap on the control state main receives
// ---------------------------------------------------------------------------

export interface LiveControl {
  atMs: number
  master: number
  activeLight: string
  activeLightName: string | undefined
  blackout: boolean
  atmos: { enabled: boolean; armed: boolean; emergencyStop: boolean; allowPyro: boolean }
}

/**
 * Adds a listener (test-only, in the running main process) to
 * `new_control_state`, the channel the primary renderer publishes its state
 * on, and records a compact history of what main's engine was given.
 */
export async function installControlStateTap(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    const g = globalThis as any
    if (g.__e2eControlTap) return
    g.__e2eControlTap = []
    ipcMain.on('new_control_state', (_e: unknown, s: any) => {
      try {
        g.__e2eLastFullState = s
        const c = s.control
        const atmos = c.device?.connectionSettings?.atmos ?? {}
        g.__e2eControlTap.push({
          atMs: Date.now(),
          master: c.master,
          activeLight: c.light.active,
          activeLightName: c.light.byId?.[c.light.active]?.name,
          blackout: s.gui?.blackout === true,
          atmos: {
            enabled: atmos.enabled === true,
            armed: atmos.armed === true,
            emergencyStop: atmos.emergencyStop === true,
            allowPyro: atmos.allowPyro === true,
          },
        })
        if (g.__e2eControlTap.length > 2000) g.__e2eControlTap.splice(0, 1000)
      } catch {
        // malformed state; the engine will complain on its own
      }
    })
  })
}

/**
 * Runs a side-effect-free `app.evaluate` and retries it when it fails with
 * "Execution context was destroyed" while the app is still running. The V8
 * inspector occasionally answers a main-process evaluate with "Promise was
 * collected", which Playwright reports under that message although nothing
 * was destroyed. The function has already run by then, so only reads may go
 * through here.
 */
export async function readMain<T>(app: ElectronApplication, read: () => Promise<T>, attempts = 3): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await read()
    } catch (err) {
      if (attempt >= attempts || !/Execution context was destroyed/.test(String(err)) || !appRunning(app)) throw err
      await new Promise((r) => setTimeout(r, 50))
    }
  }
}

function appRunning(app: ElectronApplication): boolean {
  try {
    const proc = app.process()
    return proc.exitCode === null && proc.signalCode === null
  } catch {
    return false // Playwright has already dropped the app
  }
}

export async function controlTapHistory(app: ElectronApplication): Promise<LiveControl[]> {
  return readMain(app, () => app.evaluate(() => ((globalThis as any).__e2eControlTap ?? []) as any[]))
}

export async function lastControlState(app: ElectronApplication): Promise<LiveControl | null> {
  const h = await controlTapHistory(app)
  return h.at(-1) ?? null
}

// ---------------------------------------------------------------------------
// Art-Net timing
// ---------------------------------------------------------------------------

export interface TimedFrame {
  /** performance.now() in the test process at receipt. */
  atMs: number
  data: Uint8Array
}

/** ArtDmx frames for one Port-Address with their receive times, oldest first. */
export function timedFrames(capture: UdpCapture, portAddress = 0, sinceMs = -Infinity): TimedFrame[] {
  const out: TimedFrame[] = []
  for (const p of capture.packets) {
    if (p.atMs < sinceMs) continue
    const f = decodeArtDmx(p.data)
    if (f && f.portAddress === portAddress) out.push({ atMs: p.atMs, data: f.data })
  }
  return out
}

export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

/** Channels (1-based) that differ between two frames. */
export function diffChannels(a: Uint8Array, b: Uint8Array): Array<{ ch: number; a: number; b: number }> {
  const out: Array<{ ch: number; a: number; b: number }> = []
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (a[i] !== b[i]) out.push({ ch: i + 1, a: a[i], b: b[i] })
  }
  return out
}

/** Largest gap between consecutive frames, and every gap above `thresholdMs`. */
export function frameGaps(frames: TimedFrame[], thresholdMs = 100) {
  let maxGapMs = 0
  const stalls: Array<{ atMs: number; gapMs: number }> = []
  const intervals: number[] = []
  for (let i = 1; i < frames.length; i++) {
    const gap = frames[i].atMs - frames[i - 1].atMs
    intervals.push(gap)
    if (gap > maxGapMs) maxGapMs = gap
    if (gap > thresholdMs) stalls.push({ atMs: frames[i - 1].atMs, gapMs: gap })
  }
  const mean = intervals.length ? intervals.reduce((a, b) => a + b, 0) / intervals.length : 0
  const sd = intervals.length
    ? Math.sqrt(intervals.reduce((a, b) => a + (b - mean) ** 2, 0) / intervals.length)
    : 0
  return { count: frames.length, maxGapMs, meanIntervalMs: mean, jitterSdMs: sd, stalls }
}

/**
 * Wait until `count` consecutive frames on `portAddress` are byte-identical
 * (output settled: fades and mover slews done) and return that frame.
 */
export async function waitForStableFrame(
  capture: UdpCapture,
  { portAddress = 0, count = 15, timeoutMs = 10_000, sinceMs = -Infinity } = {}
): Promise<Uint8Array> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    const frames = timedFrames(capture, portAddress, sinceMs)
    if (frames.length >= count) {
      const tail = frames.slice(-count)
      if (tail.every((f) => sameBytes(f.data, tail[0].data))) return tail[0].data
    }
    if (performance.now() > deadline) {
      const last = frames.at(-1)
      throw new Error(
        `waitForStableFrame: no ${count} identical frames within ${timeoutMs}ms (${frames.length} frames; last differs on ${
          last && frames.length > 1 ? diffChannels(frames.at(-2)!.data, last.data).length : '?'
        } channels)`
      )
    }
    await new Promise((r) => setTimeout(r, 25))
  }
}

/**
 * Time from `t0` (performance.now()) to the first frame after it that differs
 * from `baseline`. Resolves with the latency and the frame.
 */
export async function latencyToChange(
  capture: UdpCapture,
  t0: number,
  baseline: Uint8Array,
  { portAddress = 0, timeoutMs = 3_000, match }: { portAddress?: number; timeoutMs?: number; match?: (d: Uint8Array) => boolean } = {}
): Promise<{ latencyMs: number; frame: Uint8Array }> {
  const deadline = performance.now() + timeoutMs
  for (;;) {
    const hit = timedFrames(capture, portAddress, t0).find((f) =>
      match ? match(f.data) : !sameBytes(f.data, baseline)
    )
    if (hit) return { latencyMs: hit.atMs - t0, frame: hit.data }
    if (performance.now() > deadline) throw new Error(`latencyToChange: no changed frame within ${timeoutMs}ms`)
    await new Promise((r) => setTimeout(r, 5))
  }
}

export function median(values: number[]): number {
  if (values.length === 0) return NaN
  const s = [...values].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return NaN
  const s = [...values].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))]
}

// ---------------------------------------------------------------------------
// Native dialogs and the application menu (main process)
// ---------------------------------------------------------------------------

/**
 * `app.evaluate` occasionally fails with "Execution context was destroyed"
 * right after the renderer navigates or reloads (seen once after a
 * relaunch). The main-process code here is idempotent, so retry once.
 */
async function retryMainEval<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (!/Execution context was destroyed/.test(String(err))) throw err
    await new Promise((r) => setTimeout(r, 250))
    return run()
  }
}

/**
 * Make the next native Open dialogs return `filePath` (test-only patch of
 * `dialog.showOpenDialog` in the running main process). The app's own
 * `load_file` handler then reads the file as if the user had picked it.
 */
export async function stubOpenDialog(app: ElectronApplication, filePath: string | null): Promise<void> {
  await retryMainEval(() => app.evaluate(({ dialog }, p) => {
    ;(dialog as any).showOpenDialog = async () =>
      p === null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [p] }
  }, filePath))
}

/** Make the next native Save dialogs return `filePath`. */
export async function stubSaveDialog(app: ElectronApplication, filePath: string | null): Promise<void> {
  await retryMainEval(() => app.evaluate(({ dialog }, p) => {
    ;(dialog as any).showSaveDialog = async () =>
      p === null ? { canceled: true, filePath: undefined } : { canceled: false, filePath: p }
  }, filePath))
}

/**
 * Click an application-menu item, e.g. `clickAppMenu(app, 'File', 'Load Project…')`.
 * Labels are matched without `&` mnemonics. Runs the item's real click handler.
 */
export async function clickAppMenu(app: ElectronApplication, top: string, item: string): Promise<void> {
  const ok = await retryMainEval(() => app.evaluate(({ Menu, BrowserWindow }, [t, i]) => {
    const strip = (s: string) => s.replace(/&/g, '')
    const menu = Menu.getApplicationMenu()
    const topItem = menu?.items.find((m) => strip(m.label) === t)
    const target = topItem?.submenu?.items.find((m) => strip(m.label) === i)
    if (!target) return false
    const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('page='))
    ;(target as any).click(undefined, win, win?.webContents)
    return true
  }, [top, item] as const))
  if (!ok) throw new Error(`clickAppMenu: no menu item ${top} > ${item}`)
}

/** Send `main_command` to the primary window (what the macOS Edit > Undo/Redo menu does). */
export async function sendMainCommand(
  app: ElectronApplication,
  command: { type: string; [k: string]: unknown }
): Promise<void> {
  await app.evaluate(({ BrowserWindow }, c) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('page='))
    win?.webContents.send('main_command', c)
  }, command)
}

/** Run a script in the primary window from main (works after a renderer crash, when Playwright's Page is dead). */
export async function execInPrimary<T = unknown>(app: ElectronApplication, script: string): Promise<T> {
  return app.evaluate(({ BrowserWindow }, s) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('page='))
    if (!win) throw new Error('no primary window')
    return win.webContents.executeJavaScript(s, true)
  }, script) as Promise<T>
}

/**
 * Mark the primary window's current document, so `primaryRendererReady` can
 * tell a reloaded document from the one about to crash or reload.
 */
export async function markPrimaryDocument(app: ElectronApplication): Promise<void> {
  await execInPrimary(app, 'window.__e2eOldDocument = true; true')
}

/**
 * True once the primary window holds a new (unmarked) document whose
 * screenshot harness is installed (the end of the renderer's synchronous
 * startup) and whose React root has rendered. Never hangs on a crashed or
 * navigating renderer: answers false after 1 s.
 */
export async function primaryRendererReady(app: ElectronApplication): Promise<boolean> {
  return app
    .evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('page='))
      if (!win || win.webContents.isDestroyed() || win.webContents.isCrashed() || win.webContents.isLoading()) return false
      const probe = win.webContents
        .executeJavaScript(
          `window.__e2eOldDocument !== true && window.__captivateScreenshot?.ready === true &&
           (document.getElementById('root')?.childElementCount ?? 0) > 0`,
          true
        )
        .then((v) => v === true)
        .catch(() => false)
      return Promise.race([probe, new Promise<boolean>((r) => setTimeout(() => r(false), 1_000))])
    })
    .catch(() => false)
}

/** Full CleanReduxState main last received on `new_control_state` (needs `installControlStateTap`). */
export async function lastFullControlState(app: ElectronApplication): Promise<any> {
  return readMain(app, () => app.evaluate(() => (globalThis as any).__e2eLastFullState ?? null))
}
