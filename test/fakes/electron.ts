/**
 * Fake `electron` module for node-environment tests.
 *
 * Wired as a resolve alias in the node projects (vitest.config.mts) and as a
 * CommonJS `require` override (test/setup/nativeModules.ts), so production code that does
 * `import { app, ipcMain } from 'electron'` gets this module under Vitest.
 *
 * State is reset before every test by test/setup/node.ts (`resetElectronFake`):
 *   - `app.getPath(name)` -> `<per-test tmpdir>/<name>` (created on demand)
 *   - every `vi.fn()` on the fake (dialog, shell, app, ipcMain, ...) is reset:
 *     queued `mock*Once` values, `mockReturnValue` / `mockImplementation`
 *     overrides and call history are dropped and the fake default comes back
 *   - all fake windows / webContents are destroyed
 *   - `ipcMain` listeners / `handle()` registrations and `app` listeners are
 *     KEPT (production modules register them once per file); they are only
 *     cleared by the end-of-file teardown or `resetElectronFake()` without
 *     `keepListeners`
 *
 * See docs/testing/README.md ("Fakes > electron") for usage examples.
 */
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'

/** Defaults restored by `resetElectronFake()`. */
const APP_DEFAULTS = {
  name: 'Captivate 2',
  version: '0.0.0-test',
  isPackaged: false,
} as const

// ---------------------------------------------------------------------------
// Per-test temp directory
// ---------------------------------------------------------------------------

const REPO_ROOT = path.resolve(__dirname, '..', '..')

/** Base directory for per-test temp dirs (gitignored `.tmp-*`). */
export const TEST_TMP_BASE =
  process.env.CAPTIVATE_TEST_TMPDIR ??
  (fs.existsSync(path.join(REPO_ROOT, 'package.json'))
    ? path.join(REPO_ROOT, '.tmp-test')
    : path.join(os.tmpdir(), 'captivate-test'))

let tmpRoot: string | null = null
const pathOverrides = new Map<string, string>()

function ensureTmpRoot(): string {
  if (tmpRoot === null) {
    fs.mkdirSync(TEST_TMP_BASE, { recursive: true })
    tmpRoot = fs.mkdtempSync(path.join(TEST_TMP_BASE, 'electron-'))
  }
  return tmpRoot
}

/** Root of the current test's fake Electron paths (created lazily). */
export function getFakeElectronTmpRoot(): string {
  return ensureTmpRoot()
}

// ---------------------------------------------------------------------------
// app
// ---------------------------------------------------------------------------

type AppPathName =
  | 'home'
  | 'appData'
  | 'userData'
  | 'sessionData'
  | 'temp'
  | 'exe'
  | 'module'
  | 'desktop'
  | 'documents'
  | 'downloads'
  | 'music'
  | 'pictures'
  | 'videos'
  | 'recent'
  | 'logs'
  | 'crashDumps'
  | (string & {})

class FakeApp extends EventEmitter {
  name: string = APP_DEFAULTS.name
  isPackaged: boolean = APP_DEFAULTS.isPackaged
  /** Electron sets this on Windows/macOS packaged builds; tests may toggle it. */
  commandLine = {
    appendSwitch: vi.fn(),
    appendArgument: vi.fn(),
    hasSwitch: vi.fn((_name: string) => false),
    getSwitchValue: vi.fn((_name: string) => ''),
    removeSwitch: vi.fn(),
  }
  private version: string = APP_DEFAULTS.version
  private ready = true

  getPath = vi.fn((name: AppPathName): string => {
    const override = pathOverrides.get(name)
    if (override !== undefined) return override
    const dir = path.join(ensureTmpRoot(), name)
    fs.mkdirSync(dir, { recursive: true })
    return dir
  })

  setPath = vi.fn((name: AppPathName, value: string) => {
    pathOverrides.set(name, value)
  })

  getAppPath = vi.fn(() => REPO_ROOT)
  getVersion = vi.fn(() => this.version)
  getName = vi.fn(() => this.name)
  getLocale = vi.fn(() => 'en-US')
  isReady = vi.fn(() => this.ready)
  whenReady = vi.fn(() => Promise.resolve())
  quit = vi.fn(() => {
    this.emit('before-quit')
    this.emit('will-quit')
    this.emit('quit')
  })
  exit = vi.fn()
  relaunch = vi.fn()
  focus = vi.fn()
  requestSingleInstanceLock = vi.fn(() => true)
  releaseSingleInstanceLock = vi.fn()
  disableHardwareAcceleration = vi.fn()
  setAppUserModelId = vi.fn()
  setAboutPanelOptions = vi.fn()
  getGPUFeatureStatus = vi.fn(() => ({}))
  getGPUInfo = vi.fn(() => Promise.resolve({}))
  dock = {
    setIcon: vi.fn(),
    show: vi.fn(() => Promise.resolve()),
    hide: vi.fn(),
  }

  /** Test helper: set the value returned by `app.getVersion()`. */
  __setVersion(version: string) {
    this.version = version
  }

  /** @internal Restore fields to their defaults (called by resetElectronFake). */
  __resetState() {
    this.name = APP_DEFAULTS.name
    this.isPackaged = APP_DEFAULTS.isPackaged
    this.version = APP_DEFAULTS.version
    this.ready = true
  }
}

export const app = new FakeApp()

// ---------------------------------------------------------------------------
// WebContents / BrowserWindow
// ---------------------------------------------------------------------------

export interface SentMessage {
  channel: string
  args: unknown[]
}

let nextWebContentsId = 1
const allWebContents = new Set<FakeWebContents>()

export class FakeWebContents extends EventEmitter {
  readonly id = nextWebContentsId++
  /** Every `send()` call, in order. */
  readonly sent: SentMessage[] = []
  private destroyed = false
  private url = 'about:blank'

  constructor() {
    super()
    allWebContents.add(this)
  }

  send = vi.fn((channel: string, ...args: unknown[]) => {
    if (this.destroyed) {
      throw new Error('Object has been destroyed')
    }
    this.sent.push({ channel, args })
  })

  /** Payloads (first arg) sent on `channel`. */
  sentOn<T = unknown>(channel: string): T[] {
    return this.sent
      .filter((m) => m.channel === channel)
      .map((m) => m.args[0] as T)
  }

  clearSent() {
    this.sent.length = 0
  }

  isDestroyed = vi.fn(() => this.destroyed)
  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    this.emit('destroyed')
    allWebContents.delete(this)
  }

  getURL = vi.fn(() => this.url)
  loadURL = vi.fn(async (url: string) => {
    this.url = url
    this.emit('did-finish-load')
  })
  loadFile = vi.fn(async (file: string) => {
    this.url = `file://${file}`
    this.emit('did-finish-load')
  })
  reload = vi.fn()
  reloadIgnoringCache = vi.fn()
  toggleDevTools = vi.fn()
  openDevTools = vi.fn()
  closeDevTools = vi.fn()
  inspectElement = vi.fn()
  setWindowOpenHandler = vi.fn()
  setFrameRate = vi.fn()
  getFrameRate = vi.fn(() => 60)
  setBackgroundThrottling = vi.fn()
  executeJavaScript = vi.fn(async (_code: string) => undefined)
  forcefullyCrashRenderer = vi.fn(() => {
    this.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 })
  })
  isLoading = vi.fn(() => false)
  isCrashed = vi.fn(() => false)
  capturePage = vi.fn(async () => nativeImage.createEmpty())
  session = sessionModule.defaultSession
}

let nextWindowId = 1
const allWindows = new Set<FakeBrowserWindow>()

export class FakeBrowserWindow extends EventEmitter {
  readonly id = nextWindowId++
  readonly webContents: FakeWebContents
  readonly options: Record<string, unknown>
  private destroyed = false
  private visible: boolean
  private bounds = { x: 0, y: 0, width: 800, height: 600 }

  constructor(options: Record<string, unknown> = {}) {
    super()
    this.options = options
    this.visible = options.show !== false
    this.webContents = new FakeWebContents()
    if (typeof options.width === 'number') this.bounds.width = options.width
    if (typeof options.height === 'number') this.bounds.height = options.height
    allWindows.add(this)
  }

  static getAllWindows = vi.fn(() =>
    [...allWindows].filter((w) => !w.isDestroyed())
  )
  static getFocusedWindow = vi.fn(
    () => [...allWindows].find((w) => !w.isDestroyed()) ?? null
  )
  static fromWebContents = vi.fn(
    (wc: FakeWebContents) =>
      [...allWindows].find((w) => w.webContents === wc) ?? null
  )
  static fromId = vi.fn(
    (id: number) => [...allWindows].find((w) => w.id === id) ?? null
  )

  loadURL = vi.fn((url: string) => this.webContents.loadURL(url))
  loadFile = vi.fn((file: string) => this.webContents.loadFile(file))
  show = vi.fn(() => {
    this.visible = true
    this.emit('show')
  })
  showInactive = vi.fn(() => {
    this.visible = true
  })
  hide = vi.fn(() => {
    this.visible = false
    this.emit('hide')
  })
  isVisible = vi.fn(() => this.visible)
  focus = vi.fn()
  blur = vi.fn()
  isFocused = vi.fn(() => true)
  minimize = vi.fn()
  maximize = vi.fn()
  unmaximize = vi.fn()
  isMaximized = vi.fn(() => false)
  isMinimized = vi.fn(() => false)
  restore = vi.fn()
  setFullScreen = vi.fn()
  isFullScreen = vi.fn(() => false)
  setTitle = vi.fn()
  setMenu = vi.fn()
  setMenuBarVisibility = vi.fn()
  setAutoHideMenuBar = vi.fn()
  setAlwaysOnTop = vi.fn()
  setBounds = vi.fn((b: Partial<typeof this.bounds>) => {
    this.bounds = { ...this.bounds, ...b }
  })
  getBounds = vi.fn(() => ({ ...this.bounds }))
  getContentBounds = vi.fn(() => ({ ...this.bounds }))
  setContentSize = vi.fn()
  getSize = vi.fn(() => [this.bounds.width, this.bounds.height])
  getPosition = vi.fn(() => [this.bounds.x, this.bounds.y])
  setPosition = vi.fn()
  setSize = vi.fn()
  center = vi.fn()
  isDestroyed = vi.fn(() => this.destroyed)
  close = vi.fn(() => {
    if (this.destroyed) return
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true
      },
    }
    this.emit('close', event)
    if (!event.defaultPrevented) this.destroy()
  })
  destroy = vi.fn(() => {
    if (this.destroyed) return
    this.destroyed = true
    this.webContents.destroy()
    this.emit('closed')
    allWindows.delete(this)
  })
}

export const BrowserWindow = FakeBrowserWindow
export type BrowserWindow = FakeBrowserWindow
export type WebContents = FakeWebContents

export const webContents = {
  getAllWebContents: vi.fn(() => [...allWebContents]),
  fromId: vi.fn(
    (id: number) => [...allWebContents].find((wc) => wc.id === id) ?? null
  ),
  getFocusedWebContents: vi.fn(() => [...allWebContents][0] ?? null),
}

// ---------------------------------------------------------------------------
// ipcMain
// ---------------------------------------------------------------------------

export interface FakeIpcMainEvent {
  sender: FakeWebContents
  senderFrame: { url: string }
  returnValue?: unknown
  reply: (channel: string, ...args: unknown[]) => void
}

type InvokeHandler = (event: FakeIpcMainEvent, ...args: any[]) => unknown

function makeEvent(sender: FakeWebContents): FakeIpcMainEvent {
  return {
    sender,
    senderFrame: { url: sender.getURL() },
    reply: (channel, ...args) => sender.send(channel, ...args),
  }
}

export class FakeIpcMain extends EventEmitter {
  private handlers = new Map<string, InvokeHandler>()
  /** Default sender used by `invoke` / `emitFrom` when none is given. */
  defaultSender: FakeWebContents | null = null

  constructor() {
    super()
    this.setMaxListeners(1000)
  }

  /** Mirrors Electron: registering a second handler for a channel throws. */
  handle = vi.fn((channel: string, handler: InvokeHandler) => {
    if (this.handlers.has(channel)) {
      throw new Error(
        `Attempted to register a second handler for '${channel}'`
      )
    }
    this.handlers.set(channel, handler)
  })

  handleOnce = vi.fn((channel: string, handler: InvokeHandler) => {
    this.handle(channel, (event, ...args) => {
      this.handlers.delete(channel)
      return handler(event, ...args)
    })
  })

  removeHandler = vi.fn((channel: string) => {
    this.handlers.delete(channel)
  })

  /** Channels that currently have an `ipcMain.handle` handler. */
  handledChannels(): string[] {
    return [...this.handlers.keys()]
  }

  hasHandler(channel: string): boolean {
    return this.handlers.has(channel)
  }

  private senderOrDefault(sender?: FakeWebContents): FakeWebContents {
    if (sender) return sender
    if (this.defaultSender === null || this.defaultSender.isDestroyed()) {
      this.defaultSender = new FakeWebContents()
    }
    return this.defaultSender
  }

  /**
   * Simulate `ipcRenderer.invoke(channel, ...args)` from a renderer.
   * Rejects like Electron when no handler is registered.
   */
  async invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
    return this.invokeFrom<T>(undefined, channel, ...args)
  }

  async invokeFrom<T = unknown>(
    sender: FakeWebContents | undefined,
    channel: string,
    ...args: unknown[]
  ): Promise<T> {
    const handler = this.handlers.get(channel)
    if (!handler) {
      throw new Error(`No handler registered for '${channel}'`)
    }
    return (await handler(makeEvent(this.senderOrDefault(sender)), ...args)) as T
  }

  /** Simulate `ipcRenderer.send(channel, ...args)` from a renderer. */
  emitFrom(
    sender: FakeWebContents | undefined,
    channel: string,
    ...args: unknown[]
  ): FakeIpcMainEvent {
    const event = makeEvent(this.senderOrDefault(sender))
    this.emit(channel, event, ...args)
    return event
  }

  /** Test helper: drop all listeners and handlers. */
  reset() {
    this.removeAllListeners()
    this.handlers.clear()
    this.defaultSender = null
  }
}

export const ipcMain = new FakeIpcMain()

/** Minimal renderer-side counterpart (for preload-style code under node). */
export const ipcRenderer = Object.assign(new EventEmitter(), {
  send: vi.fn((channel: string, ...args: unknown[]) => {
    ipcMain.emitFrom(undefined, channel, ...args)
  }),
  invoke: vi.fn((channel: string, ...args: unknown[]) =>
    ipcMain.invoke(channel, ...args)
  ),
  sendSync: vi.fn(),
})

export const contextBridge = {
  exposeInMainWorld: vi.fn((key: string, api: unknown) => {
    ;(globalThis as Record<string, unknown>)[key] = api
  }),
}

// ---------------------------------------------------------------------------
// dialog / shell / clipboard / screen / misc
// ---------------------------------------------------------------------------

/**
 * All dialog methods resolve as "cancelled" by default. Script responses with
 * e.g. `dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [p] })`.
 */
export const dialog = {
  showOpenDialog: vi.fn(async (..._args: unknown[]) => ({
    canceled: true,
    filePaths: [] as string[],
  })),
  showOpenDialogSync: vi.fn((..._args: unknown[]) => undefined as string[] | undefined),
  showSaveDialog: vi.fn(async (..._args: unknown[]) => ({
    canceled: true,
    filePath: undefined as string | undefined,
  })),
  showSaveDialogSync: vi.fn((..._args: unknown[]) => undefined as string | undefined),
  showMessageBox: vi.fn(async (..._args: unknown[]) => ({
    response: 0,
    checkboxChecked: false,
  })),
  showMessageBoxSync: vi.fn((..._args: unknown[]) => 0),
  showErrorBox: vi.fn((_title: string, _content: string) => {}),
}

export const shell = {
  openExternal: vi.fn(async (_url: string) => {}),
  openPath: vi.fn(async (_path: string) => ''),
  showItemInFolder: vi.fn((_path: string) => {}),
  trashItem: vi.fn(async (_path: string) => {}),
  beep: vi.fn(),
}

let clipboardText = ''
export const clipboard = {
  writeText: vi.fn((text: string) => {
    clipboardText = text
  }),
  readText: vi.fn(() => clipboardText),
  clear: vi.fn(() => {
    clipboardText = ''
  }),
}

const PRIMARY_DISPLAY = {
  id: 1,
  label: 'Fake Display',
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
  workArea: { x: 0, y: 0, width: 1920, height: 1040 },
  size: { width: 1920, height: 1080 },
  workAreaSize: { width: 1920, height: 1040 },
  scaleFactor: 1,
  rotation: 0,
  internal: true,
  touchSupport: 'unknown',
  monochrome: false,
  accelerometerSupport: 'unknown',
  colorDepth: 24,
  colorSpace: '',
  depthPerComponent: 8,
  displayFrequency: 60,
  detected: true,
}

export const screen = Object.assign(new EventEmitter(), {
  getAllDisplays: vi.fn(() => [PRIMARY_DISPLAY]),
  getPrimaryDisplay: vi.fn(() => PRIMARY_DISPLAY),
  getDisplayMatching: vi.fn((_rect: unknown) => PRIMARY_DISPLAY),
  getDisplayNearestPoint: vi.fn((_pt: unknown) => PRIMARY_DISPLAY),
  getCursorScreenPoint: vi.fn(() => ({ x: 0, y: 0 })),
})

let nextBlockerId = 1
const activeBlockers = new Set<number>()
export const powerSaveBlocker = {
  start: vi.fn((_type: string) => {
    const id = nextBlockerId++
    activeBlockers.add(id)
    return id
  }),
  stop: vi.fn((id: number) => {
    activeBlockers.delete(id)
  }),
  isStarted: vi.fn((id: number) => activeBlockers.has(id)),
}

export const desktopCapturer = {
  getSources: vi.fn(async (_opts: unknown) => [] as unknown[]),
}

export class FakeUtilityProcess extends EventEmitter {
  readonly modulePath: string
  readonly args: string[]
  readonly posted: unknown[] = []
  pid: number | undefined = 4242
  stdout = null
  stderr = null
  constructor(modulePath: string, args: string[] = []) {
    super()
    this.modulePath = modulePath
    this.args = args
  }
  postMessage = vi.fn((message: unknown) => {
    this.posted.push(message)
  })
  kill = vi.fn(() => {
    this.pid = undefined
    this.emit('exit', 0)
    return true
  })
}

export const utilityProcess = {
  fork: vi.fn(
    (modulePath: string, args?: string[], _options?: unknown) =>
      new FakeUtilityProcess(modulePath, args)
  ),
}
export type UtilityProcess = FakeUtilityProcess

class FakeMenu {
  items: unknown[]
  constructor(items: unknown[] = []) {
    this.items = items
  }
  popup = vi.fn()
  closePopup = vi.fn()
  append = vi.fn((item: unknown) => {
    this.items.push(item)
  })
  static buildFromTemplate = vi.fn((template: unknown[]) => new FakeMenu(template))
  static setApplicationMenu = vi.fn()
  static getApplicationMenu = vi.fn(() => null)
}
export const Menu = FakeMenu
export class MenuItem {
  constructor(public options: Record<string, unknown>) {}
}

class FakeNativeImage {
  isEmpty = () => true
  toPNG = () => Buffer.alloc(0)
  toJPEG = () => Buffer.alloc(0)
  toBitmap = () => Buffer.alloc(0)
  toDataURL = () => 'data:image/png;base64,'
  getSize = () => ({ width: 0, height: 0 })
  resize = () => this
}
export const nativeImage = {
  createEmpty: vi.fn(() => new FakeNativeImage()),
  createFromPath: vi.fn((_p: string) => new FakeNativeImage()),
  createFromBuffer: vi.fn((_b: Buffer) => new FakeNativeImage()),
  createFromDataURL: vi.fn((_d: string) => new FakeNativeImage()),
}
export type NativeImage = FakeNativeImage

const sessionModule = {
  defaultSession: {
    setPermissionRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setDisplayMediaRequestHandler: vi.fn(),
    clearCache: vi.fn(async () => {}),
    clearStorageData: vi.fn(async () => {}),
    webRequest: {
      onHeadersReceived: vi.fn(),
      onBeforeRequest: vi.fn(),
    },
  },
  fromPartition: vi.fn(() => sessionModule.defaultSession),
}
export const session = sessionModule

export const systemPreferences = {
  getMediaAccessStatus: vi.fn(() => 'granted'),
  askForMediaAccess: vi.fn(async () => true),
}

const NATIVE_THEME_DEFAULTS = { shouldUseDarkColors: true, themeSource: 'system' }
export const nativeTheme = Object.assign(new EventEmitter(), { ...NATIVE_THEME_DEFAULTS })

export const globalShortcut = {
  register: vi.fn(() => true),
  unregister: vi.fn(),
  unregisterAll: vi.fn(),
  isRegistered: vi.fn(() => false),
}

// ---------------------------------------------------------------------------
// Reset
// ---------------------------------------------------------------------------

export interface ResetElectronFakeOptions {
  /**
   * Keep `ipcMain` listeners/handlers and `app` listeners. The per-test setup
   * passes true: production modules register IPC handlers / app events once
   * (at import or first setup, guarded by a module-level flag) and the module
   * cache lives for the whole test file, so wiping them between tests would
   * silently disconnect them. To get a clean registry, call
   * `resetElectronFake()` (or `ipcMain.reset()`) together with
   * `vi.resetModules()` and re-import the module under test.
   */
  keepListeners?: boolean
}

/**
 * `mockReset()` every `vi.fn()` reachable from `root` through own properties
 * and nested plain objects (`app.commandLine`, `session.defaultSession.webRequest`,
 * class statics such as `BrowserWindow.getAllWindows`). For `vi.fn(impl)`,
 * Vitest 4's mockReset drops once-queues, overrides and call history and goes
 * back to `impl`, i.e. the fake's default behaviour.
 *
 * Only the fake's own mocks are touched: `vi.fn()`s that a test created (even
 * in `beforeAll`) keep their configuration. (`restoreMocks: true` in the
 * config only restores `vi.spyOn` spies in Vitest 4, so without this the
 * fake's mocks would leak state from test to test.)
 */
function resetMocksIn(root: object, seen = new Set<object>()): void {
  if (seen.has(root)) return
  seen.add(root)
  for (const key of Object.getOwnPropertyNames(root)) {
    const desc = Object.getOwnPropertyDescriptor(root, key)
    if (desc === undefined || !('value' in desc)) continue // skip getters
    const value: unknown = desc.value
    if (vi.isMockFunction(value)) {
      value.mockReset()
    } else if (
      value !== null &&
      typeof value === 'object' &&
      Object.getPrototypeOf(value) === Object.prototype
    ) {
      resetMocksIn(value, seen)
    }
  }
}

/** Every module-level object of this fake that carries `vi.fn()` members. */
function fakeMockRoots(): object[] {
  return [
    app,
    FakeBrowserWindow,
    webContents,
    ipcMain,
    ipcRenderer,
    contextBridge,
    dialog,
    shell,
    clipboard,
    screen,
    powerSaveBlocker,
    desktopCapturer,
    utilityProcess,
    FakeMenu,
    nativeImage,
    sessionModule,
    systemPreferences,
    globalShortcut,
  ]
}

/**
 * Reset fake Electron state. Called before each test by test/setup/node.ts
 * with `{ keepListeners: true }`. Destroys fake windows/webContents, resets
 * every fake `vi.fn()` to its default (cancelled dialogs, `getVersion()` ->
 * '0.0.0-test', `getPath()` -> the per-test tmpdir, ...), restores `app` /
 * `nativeTheme` fields, clears path overrides and deletes the previous test's
 * temp dir so `app.getPath()` returns fresh, empty directories.
 */
export function resetElectronFake(options: ResetElectronFakeOptions = {}): void {
  for (const w of [...allWindows]) w.destroy()
  for (const wc of [...allWebContents]) wc.destroy()
  allWindows.clear()
  allWebContents.clear()
  ipcMain.defaultSender = null
  if (options.keepListeners !== true) {
    ipcMain.reset()
    ipcRenderer.removeAllListeners()
    app.removeAllListeners()
  }
  const seen = new Set<object>()
  for (const root of fakeMockRoots()) resetMocksIn(root, seen)
  app.__resetState()
  Object.assign(nativeTheme, NATIVE_THEME_DEFAULTS)
  pathOverrides.clear()
  clipboardText = ''
  activeBlockers.clear()
  if (tmpRoot !== null) {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
    tmpRoot = null
  }
}

const electronFake = {
  app,
  BrowserWindow,
  webContents,
  ipcMain,
  ipcRenderer,
  contextBridge,
  dialog,
  shell,
  clipboard,
  screen,
  powerSaveBlocker,
  desktopCapturer,
  utilityProcess,
  Menu,
  MenuItem,
  nativeImage,
  session,
  systemPreferences,
  nativeTheme,
  globalShortcut,
}

export default electronFake
