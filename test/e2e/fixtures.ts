/**
 * Playwright fixtures for Captivate's Electron E2E tests. See docs/testing/E2E.md.
 *
 *   import { test, expect } from './fixtures'
 *
 *   test('loads the demo', async ({ mainWindow, copyProject, loadProject }) => {
 *     await loadProject(await copyProject())
 *     ...
 *   })
 *
 * Every test gets its own Electron process with a private user-data dir
 * (`--user-data-dir`, which Electron maps to app.getPath('userData'), 'logs'
 * and 'sessionData': settings, autosave localStorage, recent projects, window
 * layout and the telemetry NDJSON all live there).
 */
import type { ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  _electron as electron,
  expect,
  test as base,
  type ElectronApplication,
  type Page,
  type TestInfo,
} from 'playwright/test'
import type { AppSettings } from '../../src/shared/appSettings'
import type { Page as CaptivatePage } from '../../src/shared/pages'
import {
  ARTNET_PORT,
  artDmxForUniverse,
  decodeArtDmx,
  startUdpCapture,
  uniqueLoopbackHost,
  type ArtDmxPacket,
  type UdpCapture,
} from '../helpers/udpCapture'
import { buildDemoProject } from '../fixtures/buildDemoProject'
import { ConsoleCollector } from './support/consoleErrors'
import { DEMO_PROJECT, E2E_RUNS_DIR, MAIN_PRELOAD, REPO_ROOT, electronExecutable } from './support/paths'
import {
  hasExited,
  killProcessGroup,
  killStragglers,
  removeSingletonSocketDir,
  waitForExit,
} from './support/processes'
import {
  readTelemetryFrom,
  telemetryNamed,
  waitForTelemetryIn,
  type TelemetryPredicate,
  type TelemetryRecord,
} from './support/telemetry'

export { expect }

/**
 * Mark the running test as an expected failure for a known bug (call it
 * first thing in the body; the title should carry the ID too).
 *
 * `expectedError` is the bug's failure signature: at least one of the test's
 * errors must match it, otherwise the test is reported as an unexpected
 * failure (the `_knownBugSignature` fixture flips it). So a broken selector
 * or a timeout elsewhere cannot keep a known-bug test green.
 *
 * With `CAPTIVATE_E2E_BUGS_AS_PLAIN=1` the mark is dropped, so the run shows
 * how each bug fails today (use it to re-check a bug or after a fix).
 */
export function knownBug(id: string, description: string, expectedError: RegExp): void {
  const plain = process.env.CAPTIVATE_E2E_BUGS_AS_PLAIN === '1'
  test.info().annotations.push({ type: KNOWN_BUG_ANNOTATION, description: `${id}\u0000${expectedError.source}\u0000${expectedError.flags}` })
  test.fail(!plain, `${id}: ${description}`)
}

const KNOWN_BUG_ANNOTATION = 'known-bug'

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;]*m/g

/** Error texts of a test (message, stack, value), ANSI colours stripped. */
function errorTexts(testInfo: TestInfo): string[] {
  return testInfo.errors.map((e) => [e.message, e.stack, e.value].filter(Boolean).join('\n').replace(ANSI, ''))
}
export type { TelemetryRecord } from './support/telemetry'
export { KNOWN_CONSOLE_ERRORS } from './support/consoleErrors'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Paths private to one test. Deleted after the test unless it failed. */
export interface E2eSandbox {
  /** Root of this test's sandbox: `.tmp-e2e/runs/<id>/`. */
  dir: string
  /** Passed as `--user-data-dir`. */
  userDataDir: string
  /** `app.getPath('logs')`; holds `captivate-verbose.ndjson`. */
  logsDir: string
  /** Scratch dir for project copies (`copyProject`). */
  projectsDir: string
  /** Main-process stdout/stderr (JS, from first line) and Chromium stderr. */
  mainLogFile: string
  /** Renderer console messages and uncaught errors. */
  consoleLogFile: string
}

export interface QuitResult {
  /** The main process exited within the timeout. */
  exited: boolean
  /** Time from the quit request to process exit (or to the timeout). */
  durationMs: number
}

export interface ArtNetCapture {
  /** Loopback address the capture is bound to (port 6454). Unique per test on Linux. */
  host: string
  capture: UdpCapture
  /** Decoded ArtDmx packets for a Port-Address (universe 1 is 0), oldest first. */
  frames(portAddress?: number): ArtDmxPacket[]
  /** Newest ArtDmx frame for a Port-Address, or null. */
  latest(portAddress?: number): ArtDmxPacket | null
  /** Wait for an ArtDmx frame (already captured since the last `clear()`, or future) matching `predicate`. */
  waitForFrame(
    predicate: (frame: ArtDmxPacket) => boolean,
    options?: { portAddress?: number; timeoutMs?: number }
  ): Promise<ArtDmxPacket>
  /** Drop captured packets, so later waits only see newer frames. */
  clear(): void
}

export interface CopyProjectOptions {
  /** Route every universe's Art-Net output to this host (usually `artNet.host`). */
  artNetHost?: string
  /** Edit the parsed `.cap` JSON before it is written. */
  mutate?: (save: { state: Record<string, any>; [key: string]: unknown }) => void
  /** File name for the copy (default: source basename). */
  name?: string
  /**
   * BUG-D5 workaround (default true): add an empty `state.oneShots` section
   * when the save has none, because loading such a save throws today (the
   * committed demo.cap is one). Remove once BUG-D5 is fixed.
   */
  bugD5Workaround?: boolean
}

type GpuMode = 'off' | 'default'
type ArtifactMode = string | { mode: string }

interface E2eOptions {
  /** Seeded into `<userData>/app-data/app-settings.json` before launch. */
  appSettings: Partial<AppSettings>
  /**
   * `'off'` (default) seeds `gpuAccelerationMode: 'off'` and passes
   * `--disable-gpu`. `'default'` leaves Chromium's GPU choice alone (llvmpipe
   * under xvfb).
   */
  gpu: GpuMode
  /** Extra environment for the Electron process. */
  launchEnv: Record<string, string>
  /** Extra Electron/Chromium switches (inserted before the app path). */
  launchArgs: string[]
  /** Use the portless MIDI stub when RtMidi cannot initialise (see BUG-E0-01). */
  midiFallback: boolean
  /** Main window content size, or null to leave the app's choice. */
  windowSize: { width: number; height: number } | null
  /** Keep the sandbox dir even when the test passes. Also: CAPTIVATE_E2E_KEEP=1. */
  keepSandbox: boolean
}

interface E2eFixtures {
  /** Auto: checks a `knownBug` test failed with its bug's signature. */
  _knownBugSignature: void
  sandbox: E2eSandbox
  consoleErrors: ConsoleCollector
  /** The launched app. Torn down gracefully, then killed; never outlives the test. */
  app: ElectronApplication
  /** The primary window, after the screenshot harness is ready and autosave restore finished. */
  mainWindow: Page
  /** Copy a project (default: the committed demo.cap) and its `.cfx` into the sandbox; returns the `.cap` path. */
  copyProject: (source?: string, options?: CopyProjectOptions) => Promise<string>
  /**
   * Write `buildDemoProject()` (9 patched fixtures on universe 1, default
   * scenes; test/fixtures/buildDemoProject.ts) as `.cap` + `.cfx` into the
   * sandbox; returns the `.cap` path. Use this when output must be non-zero:
   * the committed demo.cap patches no fixtures (BUG-E0-03).
   */
  generateDemoProject: (options?: CopyProjectOptions) => Promise<string>
  /** Load a `.cap` through the in-app harness; resolves with the `project_load_apply_complete` record. */
  loadProject: (filePath: string) => Promise<TelemetryRecord>
  setPage: (page: CaptivatePage) => Promise<void>
  /** All verbose-log records written so far. */
  readTelemetry: () => TelemetryRecord[]
  /** Poll the verbose log for a record (by event/metric/phase name or predicate). */
  waitForTelemetry: (
    match: string | TelemetryPredicate,
    options?: { timeoutMs?: number; since?: number }
  ) => Promise<TelemetryRecord>
  /** Quit like a user: window close, then "Stop!" in the confirm dialog. */
  quitViaUi: (options?: { timeoutMs?: number }) => Promise<QuitResult>
  /** Art-Net capture on a unique loopback host. Route a project to it with `copyProject(src, { artNetHost })`. */
  artNet: ArtNetCapture
  /**
   * Launch Captivate yourself, as often as you like, on this test's sandbox
   * (same user-data dir every time), for scenarios that span app restarts or
   * need files in place before the first start. Instances still running at
   * the end of the test are torn down like `app`. Do not combine with the
   * `app` / `mainWindow` fixtures in one test: two instances on one user-data
   * dir trip Chromium's single-instance lock.
   */
  launchApp: (options?: LaunchOptions) => Promise<LaunchedApp>
}

export interface LaunchOptions {
  /**
   * Merged into `<userData>/app-data/app-settings.json` before the launch.
   * Unlike the `appSettings` option, the existing file is kept (a relaunch
   * sees what the previous run saved); these keys win.
   */
  appSettings?: Partial<AppSettings>
  /** Wait for the ready main window (default true). With false, `mainWindow` is null. */
  waitForWindow?: boolean
}

export interface LaunchedApp {
  app: ElectronApplication
  /** The ready primary window (see `mainWindow`), or null with `waitForWindow: false`. */
  mainWindow: Page
  /** `Date.now()` just before the launch; use as `since` for telemetry of this run. */
  launchedAtMs: number
  /** Load a `.cap` through the in-app harness (see the `loadProject` fixture). */
  loadProject: (filePath: string) => Promise<TelemetryRecord>
  setPage: (page: CaptivatePage) => Promise<void>
  /** Quit like a user: window close, then "Stop!". */
  quitViaUi: (options?: { timeoutMs?: number }) => Promise<QuitResult>
  /** SIGKILL the whole process tree: no quit handlers, no flush (a power cut / crash). */
  kill: () => Promise<void>
  /** Graceful teardown (request_app_quit, then app.exit, then SIGKILL). Idempotent. */
  close: () => Promise<void>
  exited: () => boolean
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const GRACEFUL_QUIT_MS = 10_000
const FORCED_EXIT_MS = 3_000

/**
 * Marks a harness-initiated quit in `main-process.log`. Without it a teardown
 * exit (code 0, no app logs) reads exactly like the app exiting on its own.
 */
function harnessLog(sandbox: E2eSandbox, message: string): void {
  try {
    fs.appendFileSync(sandbox.mainLogFile, `[harness] ${message}\n`)
  } catch {
    // sandbox gone
  }
}

/**
 * The Electron child process of each launched app, taken right after launch.
 * `app.process()` cannot be used later: once the process has exited
 * Playwright disposes the ElectronApplication, and `app.process()` then throws
 * (`Cannot read properties of undefined (reading '_object')`). Whether that
 * has happened yet when teardown runs after a test that quit the app itself
 * is a race.
 */
const appProcesses = new WeakMap<ElectronApplication, ChildProcess>()

function processOf(app: ElectronApplication): ChildProcess {
  const proc = appProcesses.get(app)
  if (!proc) throw new Error('E2E harness: app was not launched through launchElectron()')
  return proc
}

function modeOf(value: ArtifactMode | undefined): string {
  if (value === undefined) return 'off'
  return typeof value === 'string' ? value : value.mode
}

function shouldRecord(mode: string, testInfo: TestInfo): boolean {
  if (mode === 'off') return false
  if (mode === 'on-first-retry') return testInfo.retry === 1
  if (mode === 'on-all-retries') return testInfo.retry > 0
  return true
}

function failed(testInfo: TestInfo): boolean {
  return testInfo.status !== testInfo.expectedStatus
}

function shouldKeepArtifact(mode: string, testInfo: TestInfo): boolean {
  if (mode === 'on') return true
  return failed(testInfo)
}

function slug(text: string): string {
  return text.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).toLowerCase()
}

async function attachFile(testInfo: TestInfo, name: string, file: string, contentType: string) {
  if (fs.existsSync(file) && fs.statSync(file).size > 0) {
    await testInfo.attach(name, { path: file, contentType })
  }
}

/** The primary window is the one without a `page=` query (detached windows have one). */
function findPrimaryWindow(app: ElectronApplication): Page | undefined {
  let windows: Page[]
  try {
    windows = app.windows()
  } catch {
    return undefined // Playwright already dropped the app (e.g. after a test timeout)
  }
  return windows.find((w) => {
    try {
      return !w.isClosed() && !w.url().includes('page=')
    } catch {
      return false
    }
  })
}

/** Write a project save (+ optional sibling `.cfx`) with the CopyProjectOptions edits applied. */
function writeProject(
  dest: string,
  save: { state: Record<string, any>; [key: string]: unknown },
  cfxText: string | null,
  options: CopyProjectOptions
): string {
  if (options.artNetHost) {
    // Art-Net routing lives in the "Serial Device Settings" (`device`) section.
    // Saves without one (buildDemoProject() output) get the committed demo's,
    // which is a complete, current-format device state.
    if (save.state && save.state.device === undefined) {
      save.state.device = JSON.parse(fs.readFileSync(DEMO_PROJECT, 'utf8')).state.device
    }
    const device = save.state?.device
    if (!device?.connectionSettings) {
      throw new Error(`writeProject: ${dest} has no state.device.connectionSettings to route Art-Net`)
    }
    const count = Math.max(1, Number(device.connectionSettings.universeCount) || 1)
    const routes: Record<string, string> = {}
    for (let u = 1; u <= count; u++) routes[String(u)] = options.artNetHost
    device.connectionSettings.artNetIpByUniverse = routes
    device.connectable = { ...(device.connectable ?? {}), artNet: [options.artNetHost] }
  }
  if ((options.bugD5Workaround ?? true) && save.state && save.state.oneShots === undefined) {
    save.state.oneShots = { ids: [], byId: {}, editingId: null, playing: [] }
  }
  options.mutate?.(save)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, JSON.stringify(save))
  if (cfxText !== null) fs.writeFileSync(dest.replace(/\.cap$/i, '.cfx'), cfxText)
  return dest
}

interface LaunchParams {
  sandbox: E2eSandbox
  consoleErrors: ConsoleCollector
  /** Settings to seed. */
  appSettings: Partial<AppSettings>
  /** Merge the seed into the existing settings file instead of replacing it. */
  mergeSettings: boolean
  gpu: GpuMode
  launchEnv: Record<string, string>
  launchArgs: string[]
  midiFallback: boolean
  testInfo: TestInfo
}

/** Seed settings, spawn Electron on the sandbox and wire its logs to the sandbox. */
async function launchElectron(p: LaunchParams): Promise<ElectronApplication> {
  const { sandbox, consoleErrors, testInfo } = p
  // Seed app settings: GPU policy and no first-run tutorial unless asked.
  const settingsDir = path.join(sandbox.userDataDir, 'app-data')
  const settingsFile = path.join(settingsDir, 'app-settings.json')
  fs.mkdirSync(settingsDir, { recursive: true })
  let existing: Partial<AppSettings> = {}
  if (p.mergeSettings && fs.existsSync(settingsFile)) {
    try {
      existing = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
    } catch {
      existing = {}
    }
  }
  const seeded: Partial<AppSettings> = {
    firstRunTutorialCompleted: true,
    ...(p.gpu === 'off' ? { gpuAccelerationMode: 'off' as const } : {}),
    ...existing,
    ...p.appSettings,
  }
  fs.writeFileSync(settingsFile, JSON.stringify(seeded, null, 2))

  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v
  delete env.ELECTRON_RUN_AS_NODE
  Object.assign(env, {
    NODE_ENV: 'production',
    // Exposes window.__captivateScreenshot (src/renderer/index.tsx).
    CAPTIVATE_SCREENSHOT: '1',
    // Playwright workers set FORCE_COLOR; keep ANSI codes out of the logs.
    FORCE_COLOR: '0',
    CAPTIVATE_E2E_MAIN_LOG: sandbox.mainLogFile,
    ...(p.midiFallback ? {} : { CAPTIVATE_E2E_NO_MIDI_FALLBACK: '1' }),
    ...p.launchEnv,
  })

  const launchStarted = Date.now()
  const app = await electron.launch({
    executablePath: electronExecutable(),
    args: [
      '-r',
      MAIN_PRELOAD,
      '--no-sandbox',
      `--user-data-dir=${sandbox.userDataDir}`,
      ...(p.gpu === 'off' ? ['--disable-gpu'] : []),
      ...p.launchArgs,
      '.',
    ],
    cwd: REPO_ROOT,
    env,
    timeout: 60_000,
    // No recordVideo: with it the renderer never finishes booting (see docs/testing/E2E.md).
  })
  const proc = app.process()
  appProcesses.set(app, proc)
  // An unexpected exit (crash, external kill) otherwise leaves no trace in the logs.
  proc.once('exit', (code, signal) => {
    try {
      fs.appendFileSync(sandbox.mainLogFile, `[harness] electron pid ${proc.pid} exited: code=${code} signal=${signal}\n`)
    } catch {
      // sandbox gone
    }
  })
  testInfo.annotations.push({ type: 'launch-ms', description: String(Date.now() - launchStarted) })

  // Chromium's own log lines (`[pid:MMDD/HHMMSS.micros:LEVEL:file(line)] ...`).
  // JS output is already teed from the first line by main-preload.cjs, so
  // only native lines are taken from the stream. dbus noise is dropped.
  proc.stderr?.on('data', (chunk: Buffer) => {
    const lines = chunk
      .toString('utf8')
      .split('\n')
      .filter((l) => /^\[\d+:\d+\/\d+\.\d+:[A-Z]+:/.test(l) && !/dbus/.test(l))
    if (lines.length === 0) return
    try {
      fs.appendFileSync(sandbox.mainLogFile, lines.map((l) => `[native] ${l}\n`).join(''))
    } catch {
      // sandbox gone
    }
  })

  const watchWindow = (page: Page) => {
    const url = () => {
      try {
        return page.url().replace(/^.*\/dist\//, '')
      } catch {
        return '?'
      }
    }
    page.on('console', (msg) =>
      consoleErrors.add({ source: 'renderer', type: msg.type(), text: msg.text(), url: url() })
    )
    page.on('pageerror', (err) =>
      consoleErrors.add({
        source: 'renderer',
        type: 'pageerror',
        text: `${err.name}: ${err.message}\n${err.stack ?? ''}`,
        url: url(),
      })
    )
    page.on('crash', () =>
      consoleErrors.add({ source: 'renderer', type: 'pageerror', text: 'renderer crashed', url: url() })
    )
  }
  app.windows().forEach(watchWindow)
  app.on('window', watchWindow)
  return app
}

/**
 * Graceful quit, then app.exit, then SIGKILL of the process group, then a
 * /proc sweep for stragglers. Never leaves a process behind.
 *
 * The sweep matches the sandbox's user-data dir, which every launch of one
 * test shares: pass `sweepStragglers: false` while another launch of the same
 * sandbox may still be running, or the sweep SIGKILLs it.
 */
async function teardownElectron(
  app: ElectronApplication,
  sandbox: E2eSandbox,
  testInfo: TestInfo,
  options: { screenshotOnFailure: boolean; sweepStragglers?: boolean }
): Promise<void> {
  const proc = processOf(app)
  const pid = proc.pid
  if (options.screenshotOnFailure && failed(testInfo) && !hasExited(proc)) {
    const win = findPrimaryWindow(app)
    if (win) {
      await win
        .screenshot({ timeout: 5_000 })
        .then((body) => testInfo.attach('failure-screenshot', { body, contentType: 'image/png' }))
        .catch(() => {})
    }
  }
  // 1) Graceful: the app's own quit path (what "Stop!" ends in): saves the
  //    fixture library, persists window layout, stops the engine, app.quit().
  if (!hasExited(proc)) {
    const win = findPrimaryWindow(app)
    harnessLog(sandbox, `teardown: graceful quit requested (request_app_quit), pid ${pid}`)
    if (win) {
      void win
        .evaluate(() => {
          void (window as any).electron?.ipcRenderer?.invoke('request_app_quit')
        })
        .catch(() => {})
    }
    await waitForExit(proc, win ? GRACEFUL_QUIT_MS : 0)
  }
  // 2) Forced: app.exit() in main (no quit handlers).
  if (!hasExited(proc)) {
    testInfo.annotations.push({ type: 'teardown', description: 'graceful quit timed out; app.exit(0)' })
    harnessLog(sandbox, `teardown: graceful quit timed out; app.exit(0), pid ${pid}`)
    void app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => {})
    await waitForExit(proc, FORCED_EXIT_MS)
  }
  // 3) Kill the whole process group.
  if (!hasExited(proc)) {
    testInfo.annotations.push({ type: 'teardown', description: 'app.exit timed out; SIGKILL' })
    harnessLog(sandbox, `teardown: app.exit timed out; SIGKILL, pid ${pid}`)
    killProcessGroup(pid)
    await waitForExit(proc, FORCED_EXIT_MS)
  }
  // Let Playwright drop its connection; it resolves once the process is gone.
  await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 2_000))])

  // 4) Anything still holding our user-data dir (orphaned Chromium helpers).
  if (options.sweepStragglers === false) return
  const stragglers = killStragglers(sandbox.userDataDir)
  if (stragglers.length > 0) {
    testInfo.annotations.push({ type: 'teardown', description: `killed stragglers: ${stragglers.join(', ')}` })
  }
  removeSingletonSocketDir(sandbox.userDataDir)
}

/**
 * The primary window once the harness is ready, React rendered and the
 * startup autosave restore (of this launch: `sinceMs`) finished.
 */
async function readyMainWindow(
  app: ElectronApplication,
  sandbox: E2eSandbox,
  windowSize: { width: number; height: number } | null,
  sinceMs = 0
): Promise<Page> {
  const win = await app.firstWindow({ timeout: 60_000 })
  await win.waitForFunction(
    () => (window as any).__captivateScreenshot?.ready === true,
    null,
    { timeout: 60_000 }
  )
  await win.waitForFunction(
    () => (document.getElementById('root')?.childElementCount ?? 0) > 0,
    null,
    { timeout: 30_000 }
  )
  // Startup restores the localStorage autosave asynchronously; a project
  // loaded before that finishes could be overwritten by it.
  await waitForTelemetryIn(
    sandbox.logsDir,
    (r) => r.kind === 'diagnostic' && /^autosave_restore_(complete|failed)$/.test(r.event ?? ''),
    { timeoutMs: 30_000, since: sinceMs }
  )
  if (windowSize) {
    await app.evaluate(({ BrowserWindow }, size) => {
      const primary = BrowserWindow.getAllWindows().find(
        (w) => !w.webContents.getURL().includes('page=')
      )
      if (!primary) return
      if (primary.isMaximized()) primary.unmaximize()
      primary.setContentSize(size.width, size.height)
    }, windowSize)
  }
  return win
}

/** Load through `window.__captivateScreenshot.loadProject`; resolves with `project_load_apply_complete`. */
export async function harnessLoadProject(
  page: Page,
  logsDir: string,
  filePath: string
): Promise<TelemetryRecord> {
  const since = Date.now() - 1
  await page.evaluate(async (p) => {
    await (window as any).__captivateScreenshot.loadProject(p)
  }, filePath)
  return waitForTelemetryIn(
    logsDir,
    (r) => r.kind === 'diagnostic' && r.event === 'project_load_apply_complete',
    { since, timeoutMs: 15_000 }
  )
}

export async function harnessSetPage(page: Page, target: CaptivatePage): Promise<void> {
  await page.evaluate(async (p) => {
    await (window as any).__captivateScreenshot.setPage(p)
  }, target)
}

async function quitViaUiOf(
  app: ElectronApplication,
  page: Page,
  sandbox: E2eSandbox,
  timeoutMs = 15_000
): Promise<QuitResult> {
  const proc = processOf(app)
  const started = Date.now()
  harnessLog(sandbox, `quitViaUi: closing the main window and clicking "Stop!", pid ${proc.pid}`)
  await app.evaluate(({ BrowserWindow }) => {
    const primary = BrowserWindow.getAllWindows().find(
      (w) => !w.webContents.getURL().includes('page=')
    )
    primary?.close()
  })
  await page.getByRole('button', { name: 'Stop!' }).click({ timeout: timeoutMs })
  const exited = await waitForExit(proc, Math.max(0, timeoutMs - (Date.now() - started)))
  return { exited, durationMs: Date.now() - started }
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

export const test = base.extend<E2eFixtures & E2eOptions>({
  appSettings: [{}, { option: true }],
  gpu: ['off', { option: true }],
  launchEnv: [{}, { option: true }],
  launchArgs: [[], { option: true }],
  midiFallback: [true, { option: true }],
  windowSize: [{ width: 1440, height: 900 }, { option: true }],
  keepSandbox: [false, { option: true }],

  _knownBugSignature: [
    async ({}, use, testInfo) => {
      await use()
      const marks = testInfo.annotations.filter((a) => a.type === KNOWN_BUG_ANNOTATION)
      if (marks.length === 0 || testInfo.expectedStatus !== 'failed') return
      if (testInfo.status !== 'failed' && testInfo.status !== 'timedOut') return // "expected to fail, but passed"
      const texts = errorTexts(testInfo)
      const missing = marks
        .map((m) => {
          const [id, source, flags] = (m.description ?? '').split('\u0000')
          return { id, re: new RegExp(source, flags) }
        })
        .filter(({ re }) => !texts.some((t) => re.test(t)))
      if (missing.length === 0) return
      // It failed, but not the way the bug fails: report it as a real failure.
      testInfo.expectedStatus = 'passed'
      throw new Error(
        `known-bug test failed without its bug's signature (${missing.map((m) => `${m.id}: /${m.re.source}/`).join(', ')}). ` +
          `Errors were:\n${texts.map((t) => t.split('\n').slice(0, 3).join(' | ')).join('\n')}`
      )
    },
    { auto: true },
  ],

  sandbox: async ({ keepSandbox }, use, testInfo) => {
    const id = [
      slug(testInfo.titlePath.slice(1).join(' ')),
      `w${testInfo.workerIndex}`,
      `r${testInfo.retry}`,
      crypto.randomBytes(3).toString('hex'),
    ].join('-')
    const dir = path.join(E2E_RUNS_DIR, id)
    const sandbox: E2eSandbox = {
      dir,
      userDataDir: path.join(dir, 'user-data'),
      logsDir: path.join(dir, 'user-data', 'logs'),
      projectsDir: path.join(dir, 'projects'),
      mainLogFile: path.join(dir, 'main-process.log'),
      consoleLogFile: path.join(dir, 'renderer-console.log'),
    }
    fs.mkdirSync(sandbox.userDataDir, { recursive: true })
    fs.mkdirSync(sandbox.projectsDir, { recursive: true })

    await use(sandbox)

    // Runs after `app` is gone (app depends on sandbox).
    await attachFile(testInfo, 'main-process.log', sandbox.mainLogFile, 'text/plain')
    await attachFile(testInfo, 'renderer-console.log', sandbox.consoleLogFile, 'text/plain')
    const keep = keepSandbox || process.env.CAPTIVATE_E2E_KEEP === '1' || failed(testInfo)
    if (keep) {
      await attachFile(
        testInfo,
        'captivate-verbose.ndjson',
        path.join(sandbox.logsDir, 'captivate-verbose.ndjson'),
        'application/x-ndjson'
      )
      testInfo.annotations.push({ type: 'sandbox', description: dir })
    } else {
      // A Chromium helper killed a moment ago can still be releasing files:
      // rmSync retries EBUSY/ENOTEMPTY/EPERM with a linear backoff (100..500 ms).
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
  },

  consoleErrors: async ({ sandbox }, use) => {
    await use(new ConsoleCollector(sandbox.consoleLogFile))
  },

  app: async (
    { sandbox, consoleErrors, appSettings, gpu, launchEnv, launchArgs, midiFallback, trace },
    use,
    testInfo
  ) => {
    const app = await launchElectron({
      sandbox,
      consoleErrors,
      appSettings,
      mergeSettings: false,
      gpu,
      launchEnv,
      launchArgs,
      midiFallback,
      testInfo,
    })
    const proc = processOf(app)

    const traceMode = modeOf(trace as ArtifactMode)
    const tracing = shouldRecord(traceMode, testInfo)
    if (tracing) {
      await app.context().tracing.start({ screenshots: true, snapshots: true, title: testInfo.title })
    }

    await use(app)

    // ---- teardown -------------------------------------------------------
    if (failed(testInfo) && !hasExited(proc)) {
      const win = findPrimaryWindow(app)
      if (win) {
        await win
          .screenshot({ timeout: 5_000 })
          .then((body) => testInfo.attach('failure-screenshot', { body, contentType: 'image/png' }))
          .catch(() => {})
      }
    }
    if (tracing && !hasExited(proc)) {
      const keep = shouldKeepArtifact(traceMode, testInfo)
      const tracePath = testInfo.outputPath('electron-trace.zip')
      await app
        .context()
        .tracing.stop(keep ? { path: tracePath } : {})
        .then(() => (keep ? testInfo.attach('electron-trace', { path: tracePath, contentType: 'application/zip' }) : undefined))
        .catch(() => {})
    }
    await teardownElectron(app, sandbox, testInfo, { screenshotOnFailure: false })
  },

  mainWindow: async ({ app, sandbox, windowSize }, use) => {
    await use(await readyMainWindow(app, sandbox, windowSize))
  },

  launchApp: async (
    { sandbox, consoleErrors, appSettings, gpu, launchEnv, launchArgs, midiFallback, windowSize },
    use,
    testInfo
  ) => {
    const launched: LaunchedApp[] = []
    await use(async (options = {}) => {
      const running = launched.find((l) => !l.exited())
      if (running) throw new Error('launchApp: the previous instance is still running; close() or kill() it first')
      const launchedAtMs = Date.now()
      const app = await launchElectron({
        sandbox,
        consoleErrors,
        appSettings: { ...appSettings, ...(options.appSettings ?? {}) },
        mergeSettings: true,
        gpu,
        launchEnv,
        launchArgs,
        midiFallback,
        testInfo,
      })
      const proc = processOf(app)
      let closing: Promise<void> | null = null
      // The straggler sweep matches the shared user-data dir: skip it while
      // another launch is still running, or it would SIGKILL that one.
      const anotherRunning = () => launched.some((l) => l !== instance && !l.exited())
      const instance: LaunchedApp = {
        app,
        mainWindow: null as unknown as Page,
        launchedAtMs,
        loadProject: (filePath) => harnessLoadProject(instance.mainWindow, sandbox.logsDir, filePath),
        setPage: (target) => harnessSetPage(instance.mainWindow, target),
        quitViaUi: ({ timeoutMs } = {}) => quitViaUiOf(app, instance.mainWindow, sandbox, timeoutMs),
        exited: () => hasExited(proc),
        kill: async () => {
          // An exited pid may already belong to another process.
          if (!hasExited(proc)) killProcessGroup(proc.pid)
          await waitForExit(proc, FORCED_EXIT_MS)
          await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 2_000))])
          if (anotherRunning()) return
          killStragglers(sandbox.userDataDir)
          removeSingletonSocketDir(sandbox.userDataDir)
        },
        close: () => {
          closing ??= teardownElectron(app, sandbox, testInfo, {
            screenshotOnFailure: true,
            sweepStragglers: !anotherRunning(),
          })
          return closing
        },
      }
      launched.push(instance)
      if (options.waitForWindow !== false) {
        instance.mainWindow = await readyMainWindow(app, sandbox, windowSize, launchedAtMs)
      }
      return instance
    })
    // Newest first: only the latest launch can still be running, and it must
    // quit gracefully before an older instance's teardown sweeps the dir.
    for (const instance of [...launched].reverse()) await instance.close()
  },

  copyProject: async ({ sandbox }, use) => {
    await use(async (source = DEMO_PROJECT, options = {}) => {
      const dest = path.join(sandbox.projectsDir, options.name ?? path.basename(source))
      const siblingCfx = source.replace(/\.cap$/i, '.cfx')
      const cfxText =
        siblingCfx !== source && fs.existsSync(siblingCfx) ? fs.readFileSync(siblingCfx, 'utf8') : null
      return writeProject(dest, JSON.parse(fs.readFileSync(source, 'utf8')), cfxText, options)
    })
  },

  generateDemoProject: async ({ sandbox }, use) => {
    await use(async (options = {}) => {
      const demo = buildDemoProject()
      const dest = path.join(sandbox.projectsDir, options.name ?? 'generated-demo.cap')
      return writeProject(dest, structuredClone(demo.projectSave) as any, demo.fixtureLibraryText, options)
    })
  },

  readTelemetry: async ({ sandbox }, use) => {
    await use(() => readTelemetryFrom(sandbox.logsDir))
  },

  waitForTelemetry: async ({ sandbox }, use) => {
    await use((match, options) =>
      waitForTelemetryIn(sandbox.logsDir, typeof match === 'string' ? telemetryNamed(match) : match, options)
    )
  },

  loadProject: async ({ mainWindow, sandbox }, use) => {
    await use((filePath) => harnessLoadProject(mainWindow, sandbox.logsDir, filePath))
  },

  setPage: async ({ mainWindow }, use) => {
    await use((target) => harnessSetPage(mainWindow, target))
  },

  quitViaUi: async ({ app, mainWindow, sandbox }, use) => {
    await use(({ timeoutMs } = {}) => quitViaUiOf(app, mainWindow, sandbox, timeoutMs))
  },

  artNet: async ({}, use) => {
    const capture = await startUdpCapture({ port: ARTNET_PORT, host: uniqueLoopbackHost() })
    const api: ArtNetCapture = {
      host: capture.host,
      capture,
      frames: (portAddress = 0) => artDmxForUniverse(capture.packets, portAddress),
      latest: (portAddress = 0) => artDmxForUniverse(capture.packets, portAddress).at(-1) ?? null,
      async waitForFrame(predicate, { portAddress = 0, timeoutMs = 10_000 } = {}) {
        const hit = await capture.waitFor(
          (p) => {
            const frame = decodeArtDmx(p.data)
            return frame !== null && frame.portAddress === portAddress && predicate(frame)
          },
          { timeoutMs }
        )
        return decodeArtDmx(hit.data)!
      },
      clear: () => capture.clear(),
    }
    await use(api)
    await capture.close()
  },
})
