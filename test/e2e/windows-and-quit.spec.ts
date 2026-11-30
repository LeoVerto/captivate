/**
 * Window lifecycle and quit: what only the whole app can show.
 *
 * - BUG-U7-02: detached windows run the file autosave too, and the Lighting 3D
 *   window's store is not kept in sync with scene edits.
 * - BUG-U7-13: File menu commands run in every window (`main_command` is
 *   broadcast), so File > Save saves once per window.
 * - BUG-U7-04: a failure part-way through `createWindow()` leaves a window
 *   whose main-process handlers were never registered.
 * - BUG-U7-05: nothing stops a window navigating away from the app.
 * - BUG-U7-10: quit replaces the global fixture library with the open
 *   project's fixture types.
 *
 * Findings: docs/testing/findings/U7.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { ElectronApplication, Page } from 'playwright/test'
import { test, expect, knownBug, type TelemetryRecord } from './fixtures'
import { buildDemoProject } from '../fixtures/buildDemoProject'
import { clickAppMenu, ipcInvoke, makeStaticScenes, sendMainCommand, summarizeCap } from './support/live'
import { lightSceneNames, lightSceneRows } from './support/ui'

test.describe.configure({ retries: 0 })

type WaitForTelemetry = (
  m: (r: TelemetryRecord) => boolean,
  o: { timeoutMs: number; since: number }
) => Promise<TelemetryRecord>

const fromPrimary = (r: TelemetryRecord) => r.source === 'renderer-main'

/**
 * Save Project in the primary window only (`main_command` sent to that
 * window, not the menu, which broadcasts to every window: BUG-U7-13), then
 * wait for the save and the autosave flush that follows it.
 */
async function saveInPrimary(app: ElectronApplication, waitForTelemetry: WaitForTelemetry, cap: string) {
  const since = Date.now()
  await sendMainCommand(app, { type: 'save' })
  await waitForTelemetry(
    (r) => fromPrimary(r) && r.kind === 'diagnostic' && r.event === 'project_save_complete' && r.data?.filePath === cap,
    { since, timeoutMs: 10_000 }
  )
  await waitForTelemetry(
    (r) => fromPrimary(r) && r.kind === 'diagnostic' && r.event === 'autosave_write' && r.data?.filePath === cap,
    { since, timeoutMs: 10_000 }
  )
}

/**
 * Open a detached page window and wait until it is fully loaded (main sends
 * it one state snapshot on `did-finish-load`) and its file autosave is armed
 * (the test-interval record it logs from `setFileAutosaveEnabled`).
 */
async function openDetached(
  app: ElectronApplication,
  mainWindow: Page,
  waitForTelemetry: WaitForTelemetry,
  page: 'Lighting3D'
): Promise<Page> {
  const since = Date.now()
  const opened = app.waitForEvent('window', { predicate: (p) => p.url().includes(`page=${page}`) })
  await mainWindow.evaluate((p) => (window as any).__captivateScreenshot.openPageWindow(p), page)
  const win = await opened
  await win.waitForLoadState('load')
  await waitForTelemetry(
    (r) => r.source === 'renderer-page' && r.kind === 'diagnostic' && r.event === 'autosave_test_interval_override',
    { since, timeoutMs: 15_000 }
  )
  return win
}

/**
 * The Lighting 3D renderer sometimes crashes in WebGL init under xvfb
 * (llvmpipe), about half a second after it armed autosave. Retry a few
 * times; returns the live window and a flag that turns true if it crashes
 * later.
 */
async function openLighting3d(
  app: ElectronApplication,
  mainWindow: Page,
  waitForTelemetry: WaitForTelemetry
): Promise<{ win: Page; crashed: () => boolean }> {
  for (let attempt = 1; attempt <= 4; attempt++) {
    const win = await openDetached(app, mainWindow, waitForTelemetry, 'Lighting3D')
    let crashed = false
    win.on('crash', () => (crashed = true))
    await new Promise((r) => setTimeout(r, 1_200))
    if (!crashed) return { win, crashed: () => crashed }
    test.info().annotations.push({ type: 'lighting3d-crash', description: `attempt ${attempt}` })
    await app.evaluate(({ BrowserWindow }) => {
      for (const w of BrowserWindow.getAllWindows()) {
        if (w.webContents.getURL().includes('page=Lighting3D')) w.destroy()
      }
    })
  }
  throw new Error('the Lighting 3D window crashed on every attempt (WebGL under xvfb)')
}

/** Light scene names in `cap`, or null while the file is mid-write (truncate, then write). */
function scenesNow(cap: string): string[] | null {
  try {
    return summarizeCap(cap).lightScenes
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// BUG-U7-02
// ---------------------------------------------------------------------------
test.describe('detached Lighting 3D window and the project file', () => {
  const TICK_MS = 6_000
  const RENAMED = 'U7 Renamed'
  test.use({
    appSettings: { autosaveEnabled: true },
    launchEnv: { CAPTIVATE_TEST_AUTOSAVE_INTERVAL_MS: String(TICK_MS) },
    // With the GPU off the Lighting 3D renderer crashes (WebGL) before its
    // timers run; llvmpipe keeps it alive. Nothing here reads pixels.
    gpu: 'default',
  })

  test('BUG-U7-02: an open Lighting 3D window never writes its stale scenes over the project file', { tag: '@nightly' }, async ({
    app,
    mainWindow,
    generateDemoProject,
    loadProject,
    setPage,
    waitForTelemetry,
  }) => {
    knownBug(
      'BUG-U7-02',
      'the Lighting 3D window runs file autosave from a store that misses scene edits',
      /light scenes in the file while Lighting 3D was open[\s\S]*\+\s+"E2E Red"/
    )
    test.setTimeout(90_000)
    const cap = await generateDemoProject({ name: 'show.cap', mutate: (s) => makeStaticScenes(s) })
    await loadProject(cap)
    await setPage('Modulation')
    await saveInPrimary(app, waitForTelemetry, cap)
    expect(summarizeCap(cap).lightScenes).toHaveLength(3)

    const l3d = await openLighting3d(app, mainWindow, waitForTelemetry)
    const armedAt = Date.now() - 1_200

    // A scene edit in the main window that main does not re-bootstrap the
    // Lighting 3D window for (its fingerprint covers fixtures, fixture types
    // and the active scene id, not names), saved at once: well inside that
    // window's first autosave tick, TICK_MS after it armed.
    const nameInput = lightSceneRows(mainWindow).locator('input').first()
    await nameInput.fill(RENAMED)
    await expect.poll(() => lightSceneNames(mainWindow)).toContain(RENAMED)
    await saveInPrimary(app, waitForTelemetry, cap)
    const saved = summarizeCap(cap).lightScenes
    expect(saved).toContain(RENAMED)
    const savedAfterMs = Date.now() - armedAt
    test.info().annotations.push({ type: 'U7-02', description: `edit saved ${savedAfterMs} ms after the window armed autosave` })
    // Precondition: the save beat that window's first tick, or the test proves nothing.
    expect(savedAfterMs, 'edit saved before the Lighting 3D window\'s first tick').toBeLessThan(TICK_MS - 1_000)

    // Watch the file past that window's first tick.
    const seen = new Set<string>()
    const until = armedAt + TICK_MS + 4_000
    while (Date.now() < until) {
      const now = scenesNow(cap)
      if (now !== null) seen.add(JSON.stringify(now))
      await new Promise((r) => setTimeout(r, 150))
    }
    expect(l3d.crashed(), 'Lighting 3D window still alive (precondition)').toBe(false)
    expect([...seen].map((s) => JSON.parse(s)), 'light scenes in the file while Lighting 3D was open').toEqual([saved])
  })

  // The File menu sends `main_command` through `send_main_command`, which
  // broadcasts to every renderer (engine/ipcHandler.ts `broadcast`), and
  // `on_main_command` in index.tsx is not gated on the primary window. So
  // File > Save runs `saveProject()` in each detached window too, each
  // writing its own store to the same .cap at the same moment (a Lighting 3D
  // window's is stale, BUG-U7-02); Save As / Load open one dialog per window
  // and Toggle Autosave flips the setting once per window. The Lighting 3D
  // window is used because its workspace comes only from app settings; other
  // detached pages take theirs from main's snapshot, which makes what they do
  // with the command timing-dependent (a save or a Save As dialog).
  test('BUG-U7-13: File > Save with a detached window open saves once, from the main window only', { tag: '@nightly' }, async ({
    app,
    mainWindow,
    generateDemoProject,
    loadProject,
    readTelemetry,
    waitForTelemetry,
  }) => {
    knownBug('BUG-U7-13', 'main_command is broadcast to every window', /project saves run by detached windows[\s\S]*Received: [1-9]/)
    const cap = await generateDemoProject({ name: 'show.cap', mutate: (s) => makeStaticScenes(s) })
    await loadProject(cap)
    const l3d = await openLighting3d(app, mainWindow, waitForTelemetry)
    const since = Date.now()
    await clickAppMenu(app, 'File', 'Save Project')
    const saves = () =>
      readTelemetry().filter(
        (r) => r.kind === 'diagnostic' && r.event === 'project_save_complete' && (r.receivedAtMs ?? 0) >= since
      )
    await expect.poll(() => saves().filter(fromPrimary).length, { timeout: 10_000 }).toBeGreaterThan(0)
    // Bounded: give a second window's save time to land.
    await new Promise((r) => setTimeout(r, 2_000))
    expect(l3d.crashed(), 'Lighting 3D window still alive (precondition)').toBe(false)
    const fromPages = saves().filter((r) => r.source === 'renderer-page').length
    expect(fromPages, 'project saves run by detached windows').toBe(0)
  })
})

// ---------------------------------------------------------------------------
// BUG-U7-04
// ---------------------------------------------------------------------------
test.describe('a failure part-way through window creation', () => {
  test.use({ launchEnv: { CAPTIVATE_E2E_FAULT: 'menu-build' } })

  // main.ts calls `createWindow()` (async) without awaiting it inside
  // `whenReady().then(...)`. When a step after the window exists throws (here
  // the application menu, see main-preload.cjs), the handlers registered at
  // the end of createWindow (app settings, recent projects) never exist, the
  // rejection is not handled, and the window stays up looking normal.
  // Intended: either the app reports the failure and exits, or it finishes
  // starting so the renderer can talk to main.
  test('BUG-U7-04: after a failure in createWindow the app either exits or answers the renderer (no half-initialised window)', { tag: '@pr' }, async ({
    app,
  }) => {
    knownBug('BUG-U7-04', 'createWindow() is not awaited; its later IPC handlers are never registered', /No handler registered for 'get_app_settings'/)
    const proc = app.process()
    const exited = new Promise<'exited'>((resolve) => {
      if (proc.exitCode !== null) resolve('exited')
      proc.once('exit', () => resolve('exited'))
    })
    const answered = (async () => {
      const win = await app.firstWindow({ timeout: 30_000 })
      await expect
        .poll(() => win.evaluate(() => typeof (window as any).electron?.ipcRenderer?.invoke), { timeout: 30_000 })
        .toBe('function')
      return ipcInvoke(win, 'get_app_settings').then(
        () => 'answered',
        (e: unknown) => `get_app_settings failed: ${e instanceof Error ? e.message : String(e)}`
      )
    })().catch((e: unknown) => `no window: ${e instanceof Error ? e.message : String(e)}`)
    let outcome = await Promise.race([exited, answered])
    if (outcome !== 'exited' && outcome !== 'answered') {
      // A fix that quits may close the window first; give the exit a moment.
      const late = await Promise.race([exited, new Promise<null>((r) => setTimeout(() => r(null), 3_000))])
      if (late === 'exited') outcome = 'exited'
    }
    expect(outcome).toMatch(/^(exited|answered)$/)
  })
})

// ---------------------------------------------------------------------------
// BUG-U7-05
// ---------------------------------------------------------------------------
// No `will-navigate` handler and no drop handling: dropping a file on a
// window makes Chromium navigate to it (a renderer-initiated navigation, the
// same event a page-side `location` change raises). The app UI is gone, the
// close button then only sends `app_close_prompt` to a page with no listener,
// and Windows/Linux have no Quit menu item.
test('BUG-U7-05: the main window does not navigate away from the app (e.g. to a dropped file)', { tag: '@pr' }, async ({
  mainWindow,
  sandbox,
}) => {
  knownBug('BUG-U7-05', 'no will-navigate guard', /window URL after a navigation attempt[\s\S]*dropped\.txt/)
  const file = path.join(sandbox.dir, 'dropped.txt')
  fs.writeFileSync(file, 'a file dropped on the window')
  const appUrl = mainWindow.url()
  await mainWindow.evaluate((url) => {
    window.location.href = url
  }, pathToFileURL(file).href)
  // Bounded: either the navigation commits (bug) or nothing happens.
  await mainWindow.waitForURL(/dropped\.txt/, { timeout: 4_000 }).catch(() => undefined)
  expect(mainWindow.url(), 'window URL after a navigation attempt').toBe(appUrl)
})

// ---------------------------------------------------------------------------
// BUG-U7-10
// ---------------------------------------------------------------------------
const LIBRARY_ONLY_NAME = 'E2E Library-Only Type'

/** A default fixture library with one type that no project uses. */
function seedDefaultLibrary(userDataDir: string): string {
  const lib = JSON.parse(buildDemoProject().fixtureLibraryText)
  const only = { ...lib.fixtures[0], id: 'e2e-u7-library-only', name: LIBRARY_ONLY_NAME }
  const file = path.join(userDataDir, 'fixture-library', 'captivate-fixtures.captivate-fixtures')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify({ ...lib, fixtures: [only] }, null, 2))
  return file
}

function libraryTypeNames(file: string): string[] {
  return (JSON.parse(fs.readFileSync(file, 'utf8')).fixtures ?? []).map((f: { name: string }) => f.name)
}

// main.ts `saveFixtureLibraryIfDirty` (run on every quit) writes
// `serializeFixtureLibrary(<fixture types of the current control state>)`
// over the default library. Startup merges that library into the session,
// but loading a project replaces the session's fixture types, so every type
// the open project does not use is dropped from the library on quit.
// Intended (conservative reading): quit may add types to the library, never
// silently remove ones the user did not delete.
test('BUG-U7-10: quitting with another project open keeps the default library\'s other fixture types', { tag: '@pr' }, async ({
  sandbox,
  launchApp,
  generateDemoProject,
}) => {
  knownBug(
    'BUG-U7-10',
    'quit overwrites the default fixture library with the open project\'s types',
    /fixture types in the default library after quit[\s\S]*E2E Library-Only Type/
  )
  const libraryFile = seedDefaultLibrary(sandbox.userDataDir)
  const cap = await generateDemoProject({ name: 'other.cap' })
  const run = await launchApp()
  await run.loadProject(cap)
  const quit = await run.quitViaUi()
  expect(quit.exited).toBe(true)
  expect(libraryTypeNames(libraryFile), 'fixture types in the default library after quit').toContain(LIBRARY_ONLY_NAME)
})
