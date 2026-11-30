# Testing Captivate 2

Captivate drives real lighting rigs during live shows. The test suite exists to
prove what goes out on the wire (DMX, Art-Net, WLED, MIDI/OSC), that show files
load and save intact, that safety interlocks (blackout, E-STOP, atmospherics)
hold, and that the app keeps running when inputs misbehave.

Stack: **Vitest 4** (unit + headless integration), **jsdom** + **Testing
Library** for renderer components, **v8** coverage. **Playwright `_electron`**
for end-to-end tests of the built app (`test/e2e/`, under xvfb on Linux).

Related documents:

- [SAFETY-SPEC.md](SAFETY-SPEC.md): show-safety behaviour that tests must enforce.
- [KNOWN-ISSUES.md](KNOWN-ISSUES.md): bugs found or suspected, with their status.
- [E2E.md](E2E.md): the Electron end-to-end harness (fixtures, isolation, debugging).
- [STATUS.md](STATUS.md): per-workstream test counts, coverage highlights, how to run everything.
- [findings/](findings/): per-workstream bug write-ups (the detail behind KNOWN-ISSUES).

---

## Running tests

| Command | What it runs |
| --- | --- |
| `npm test` | Every non-E2E project (`unit`, `unit-dom`, `integration`) |
| `npm run test:unit` | `unit` + `unit-dom` |
| `npm run test:integration` | `integration` |
| `npm run test:watch` | Watch mode, all projects |
| `npm run test:coverage` | All projects with v8 coverage: `coverage/index.html`, text table, `coverage/coverage-summary.json` |
| `npm run typecheck:test` | Typecheck tests, fakes, helpers, `test/e2e` and `playwright.config.ts` (`tsconfig.test.json`), and `vitest.config.mts` (part of `typecheck:all`) |
| `npm run test:e2e` | Electron E2E (Playwright): builds if the bundles are missing or stale, then `playwright test`. See [E2E.md](E2E.md) |
| `npm run test:e2e:headless` | Same, inside `xvfb-run` on Linux |
| `npm run test:e2e:pr` | E2E fast tier only (`--grep @pr`, ~4 min): what CI runs on pull requests |
| `npm run test:e2e:nightly` | E2E, every tier (`@pr` + `@nightly`: the 15 s autosave-tick variants, long live-resilience tests; the soak runs only with `CAPTIVATE_SOAK_MINUTES` set) |
| `npm run test:e2e:bugs-plain` | Known-bug E2E tests (`--grep BUG-`) in plain mode (`CAPTIVATE_E2E_BUGS_AS_PLAIN=1`): shows how each one fails today |

Useful one-offs:

```bash
npx vitest run --project unit                 # one project
npx vitest run src/shared/moverMath.test.ts   # one file
npx vitest run -t "blackout"                  # tests whose name matches
npx vitest run --project unit-dom --reporter=verbose --silent=false   # show console output
```

CI (`.github/workflows/build.yml`, job `test`) runs `typecheck:all` and then the
suite once, via `npm run test:coverage`, on ubuntu-latest, and uploads `coverage/`
as an artifact (also when tests fail). Job `e2e-linux` builds the app and runs
the E2E suite under xvfb: `--grep @pr` on pull requests, every test except the
soak on pushes; it uploads traces and logs when it fails. The nightly workflow
`.github/workflows/e2e-nightly.yml` runs every tier plus a 30-minute soak,
uploads that run's results, and then runs the known-bug tests in plain mode
(informational). Tiers, the `knownBug` helper and the
`CAPTIVATE_TEST_AUTOSAVE_INTERVAL_MS` seam are described in
[E2E.md](E2E.md); the scenarios and their results in
[findings/E1.md](findings/E1.md). Run only one Playwright suite at a time per
machine.

### Projects

| Project | Environment | Includes | Notes |
| --- | --- | --- | --- |
| `unit` | node | `src/shared/**`, `src/main/**`, `src/math/**` `*.test.ts`; `test/harness/**/*.node.test.ts` | native + Electron fakes active, no `localStorage` |
| `unit-dom` | jsdom | `src/renderer/**`, `src/remote/**`, `src/visualizer/**` `*.test.ts(x)`; `test/harness/**/*.dom.test.ts(x)` | jest-dom matchers, preload-bridge fake, jsdom storage |
| `integration` | node | `test/integration/**/*.test.ts` | files run one at a time; 30 s test/hook timeout, no `localStorage` |

Every project runs with `--no-experimental-webstorage`. Node 25 otherwise
defines a global `localStorage` without working methods, which breaks
`typeof localStorage === 'undefined'` guards. Electron 41's main process
(Node 24) has no `localStorage`, so the node projects match it, and `unit-dom`
gets jsdom's storage. `test/harness/` holds self-tests for the harness that
must run in a specific project.

---

## Layout and naming

```
src/**/foo.test.ts(x)     unit tests, next to the module they test
test/
  integration/            multi-module / wire-level tests (*.test.ts)
  e2e/                    Playwright Electron tests (*.spec.ts), see E2E.md
  fakes/                  stand-ins for Electron and native modules
  helpers/                reusable test utilities
  fixtures/               project/fixture factories and golden-file paths
  setup/                  Vitest setup files (wired in vitest.config.mts)
  harness/                harness self-tests (*.node.test.ts -> unit, *.dom.test.ts -> unit-dom)
```

- Name test files `<module>.test.ts` (`.test.tsx` for components) and put them next
  to the module. Do **not** use `*.selftest.ts` in `src/shared/`, because `.gitignore`
  ignores that pattern.
- Name `describe` blocks after the unit under test and `it` names after the
  behaviour: `it('keeps unpatched channels at zero')`.
- Import test APIs explicitly: `import { describe, it, expect, vi } from 'vitest'`.
  Globals are off.
- Import paths match the app: bare `shared/…`, `renderer/…`, `main/…`, `math/…`,
  `visualizer/…` resolve from `src/` (like tsconfig `baseUrl` and webpack), and
  `test/…` resolves to `test/`.

### What the config replicates from webpack

`vitest.config.mts` mirrors `.erb/configs/webpack.config.base.ts` and the renderer
prod config:

- bare `shared/ renderer/ main/ math/ visualizer/ remote/ types/ images/` imports
  resolve from `src/`;
- `.frag/.vert/.db/.txt` import as raw strings (raw-loader); the 4 MB
  `assets/captivate_fixtures.db` loads as a string;
- `.css/.scss/.sass/.less` import as an identity proxy (`styles.foo === 'foo'`);
- images and fonts import as their repo-relative path string;
- `three` resolves to the single `node_modules/three/build/three.module.js`
  instance, and extensionless `three/examples/jsm/...` imports work;
- JSON imports work natively.

The raw/style/asset loaders exist only in the renderer, visualizer and remote
webpack configs. `webpack.config.main` has none, so an import of one of those
files from `src/main/**` is a resolve error under Vitest too, and
`test/harness/mainProcessImports.node.test.ts` scans `src/main` for them.

---

## Fakes

The node projects (`unit`, `integration`) alias `electron`, `node-link`,
`midi`/`@julusian/midi`, `serialport`, `multicast-dns`, `usb` and `koffi` to
these fakes, so production imports such as `import { app } from 'electron'` get
the fake. A `Module._load` hook (`test/setup/nativeModules.ts`) also covers lazy
CommonJS `require('koffi')` / `require('usb')`. **No native addon is ever loaded
under Vitest.** (`release/app` natives are built for Electron's ABI anyway.)

In **`unit-dom`** those modules are **not** faked: importing one (or a subpath
such as `electron/renderer`) throws `renderer code must not import '<name>'; use
window.electron / ipc`. The sandboxed renderer and the web remote cannot load
them either, so a renderer test that hits this has found a real bug. Type-only
imports (`import type`, or a namespace used only in types, like
`src/renderer/ipcHandler.ts` does with `main/engine/midiConnection`) are erased
and are fine. Renderer code talks to main through the `window.electron` bridge
fake (see "Preload bridge" below). `nanoid` is faked in every project.

In node-project tests, import a fake's control surface from `test/fakes` (or
`test/fakes/<name>`), not from `'electron'`, `'midi'` and so on. At runtime they
are the same module instance, but TypeScript only sees the fake-only helpers
through the `test/fakes` path.

```ts
import { app, ipcMain, FakeWebContents, linkClock, midiFake, serialFake } from 'test/fakes'
```

### Lifecycle

- **Before each test** (node projects), `resetAllFakes()` runs: it creates a fresh
  `app.getPath()` temp dir, destroys fake windows and webContents, resets every
  fake `vi.fn()` (`dialog.*`, `app.*`, `shell.*`, `ipcMain.handle`, ...) to its
  default, and resets the Link session, MIDI ports, serial devices, USB devices
  and mDNS recordings. Resetting a fake mock drops queued `mock*Once` values,
  `mockReturnValue`/`mockImplementation` overrides and call history, so a
  scripted dialog answer never leaks into the next test. (Vitest 4's
  `restoreMocks` only restores `vi.spyOn` spies.) Mocks a test creates itself
  are not touched. Script fake answers inside the test or its `beforeEach`,
  not in `beforeAll` (unless the file uses `keepFakesAcrossTests()`).
  `ipcMain` and `app` listeners **are kept**, because production modules register
  them once per file behind module-level flags.
- **After the file**, everything is torn down, including listeners and temp dirs.
- Files that build long-lived fixtures in `beforeAll` (for example an integration
  test that starts the engine once) must call **`keepFakesAcrossTests()`** at top
  level. Otherwise the per-test reset destroys their fake renderer and
  ports.
- Module state of the **code under test** persists across the tests in a file,
  because Vitest isolates per file. If a test needs a fresh copy of a stateful
  module, call `vi.resetModules()` and then use a dynamic `await import(...)`.
- A module that caches `app.getPath()` at import keeps the directory from the
  first call. That directory survives until the file ends.

### electron (`test/fakes/electron.ts`)

- `app.getPath(name)` returns `<repo>/.tmp-test/electron-XXXX/<name>`, which is
  created on demand, fresh for each test and gitignored. Override the location
  with `app.setPath` or the `CAPTIVATE_TEST_TMPDIR` env var. `app.getVersion()`
  returns `0.0.0-test`, and `app.isPackaged` is `false`.
- `ipcMain` is an EventEmitter with a `handle()` registry. Like Electron, it
  **throws on a second `handle()` for the same channel**.
  - `await ipcMain.invoke(channel, ...args)` simulates `ipcRenderer.invoke` and
    rejects when no handler is registered.
  - `ipcMain.emitFrom(webContents, channel, ...args)` simulates
    `ipcRenderer.send` (`event.sender`, `event.reply`).
  - `ipcMain.handledChannels()` and `hasHandler()` report what is registered.
- `new FakeWebContents()` and `new BrowserWindow()` record every `send()` in
  `wc.sent`. Read them back with `wc.sentOn(channel)`. Windows emit
  `close`/`closed`; `close()` honours `preventDefault()`. `destroy()` makes later
  `send()` calls throw, like Electron.
- `dialog.*` resolves as cancelled by default. Script answers with, for example,
  `dialog.showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [p] })`.
- `shell`, `clipboard` (in-memory), `screen` (one 1920x1080 display),
  `powerSaveBlocker`, `desktopCapturer`, `utilityProcess.fork` (returns a
  `FakeUtilityProcess` that records `postMessage`), `Menu`, `nativeImage` and
  `session` are all stubs built from `vi.fn()`.

### node-link (`linkClock`)

All `NodeLink` instances share one session.

- The default `'realtime'` mode advances beats with `performance.now()` at the
  current tempo, **whether or not the session is playing**, as real Link does
  (`beatAtTime` is a timeline query; `isPlaying` only reports start/stop state). Under `vi.useFakeTimers()` this is deterministic:
  at 120 bpm, `vi.advanceTimersByTime(500)` adds one beat.
- `linkClock.setMode('manual')` sets manual mode, where beats only move when the
  test moves them.
- To script the clock, use `linkClock.set({ bpm, beats, numPeers, isPlaying })`,
  `advanceBeats(n)` and `advanceMs(ms)`. `setPhase(p)` overrides the phase, which
  is otherwise `beats % quantum` with a quantum of 4.
- The app's calls are recorded in `linkClock.calls` and `linkClock.callsTo('setTempo')`.

### midi (`midiFake`)

- `midiFake.setInputPorts([...])` and `midiFake.setOutputPorts([...])` set the
  port lists. Removing a port simulates an unplug: inputs open on it close.
- `midiFake.emit(port, [0x90, 60, 127], deltaTime)` delivers to open inputs on
  that port. `midiFake.emitClock(port, n)` sends n clock bytes (0xF8). Both
  return how many inputs received the message.
- RtMidi semantics are kept: **inputs ignore sysex, timing (0xF8/0xF1) and
  active sensing by default**. Code must call `input.ignoreTypes(..., false, ...)`
  to receive clock (see BUG-W6).
- `midiFake.sentTo(port)` returns the messages that `Output.sendMessage` sent.
- Like @julusian/midi, `openPortByName(unknown)` opens nothing and returns
  `undefined`, and `sendMessage` on a closed Output is dropped without throwing
  (RtMidi only warns). Dropped messages land in `midiFake.dropped`.
  `openPort(badIndex)` still throws.

### serialport (`serialFake`)

This fake is built on `@serialport/binding-mock` and `@serialport/stream`, and it
is exported as `SerialPort`.

- `serialFake.createPort(path, { vendorId, productId, manufacturer, serialNumber })`
  adds a device that `SerialPort.list()` reports.
- Ports record their writes. Read them back with `port.mockPort.lastWrite` or
  `port.mockPort.recording`. Use `port.mockPort.emitData(buf)` to make the device
  send bytes to the app.
- `serialFake.unplug(path)` removes the device and disconnects open ports on
  that path the way a real driver does (the stream's `_disconnected()` path):
  `isOpen` turns false at once, and `'close'` follows with a `DisconnectedError`
  (`err.disconnected === true`). There is no `'error'` event, as on real hardware.
- `serialFake.openPorts()` and `findOpen(path)` list the ports the app opened.

### multicast-dns (`mdnsFake`)

The fake never binds UDP 5353. `mdnsFake.queries` lists the queries made, and
`mdnsFake.respond({ answers })` emits `response` on every instance.
`mdnsFake.onQuery(q => packet)` answers queries automatically.

### usb (`usbFake`)

There are no devices by default. To script hardware, call
`usbFake.attach(usbFake.device({ idVendor, idProduct }))` and `detach(device)`.
Devices record their transfers in `device.transfers`. To simulate a libusb
failure, use `usbFake.setInitError(code)`.

### koffi

koffi is **absent**: importing or requiring it throws, so `tryGetKoffi()` returns
`null` and koffi-backed features take their "unavailable" path. A test that needs
a working koffi surface should provide its own with
`vi.mock('main/engine/koffiNative', ...)`.

### nanoid

nanoid is deterministic in every project. It returns `t00000000000000000001`,
`t00000000000000000002`, and so on. `customAlphabet` is deterministic too and
shares the counter.

The counter starts at 1 when a test file loads and is **never reset**, so ids
are unique for the whole file: ids minted at import time or in `beforeAll` (store
initial state, `buildDemoProject()`) are never re-issued inside a test. Ids are
reproducible for a given file and test filter, but a test's ids depend on what
ran before it. **Do not hardcode literal ids** in assertions; read them from the
state or the return value instead. (`nanoidFake.count` reports how many ids were
minted so far.)

### Preload bridge (jsdom: `test/fakes/preloadBridge.ts`)

`window.electron.ipcRenderer` is installed before any renderer module loads. This
matters because `src/renderer/ipcHandler.ts` captures it at import time.

- `preloadBridge.sentOn(channel)` returns what the renderer sent.
- `preloadBridge.emit(channel, ...args)` pushes a message from main to the
  renderer.
- `preloadBridge.handle(channel, fn)` answers `invoke()`.

Recordings are cleared before each test, and listeners are kept.

---

## Helpers

| Helper | Use |
| --- | --- |
| `test/helpers/renderWithProviders.tsx` | `renderWithProviders(<C/>, { preloadedState?, realtimeState? })` renders inside the UI store, the realtime store (custom context) and `AppThemeShell`, with **fresh stores per call**. Returns `{ store, realtimeStore, user, ...rtl }`. |
| `test/helpers/projectState.ts` | `storeFromProjectSave(save)` / `cleanStateFromProjectSave(save)` run a project through the real reducers (boot `resetState(defaultState())`, then `applySave`). `parseProjectSaveOrThrow(raw)` parses like a file load. |
| `test/helpers/udpCapture.ts` | `await startUdpCapture({ port, host })` gives `packets`, `waitForCount(n, { match })`, `waitFor(pred)`, `clear()` and `close()`. `decodeArtDmx(buf)` returns opcode, sequence, `portAddress`, `length` and `data`. `artDmxForUniverse(packets, portAddress)` filters by universe. `uniqueLoopbackHost()` returns a random `127.x.y.z` on Linux, so port 6454 never collides between parallel runs. |
| `test/helpers/trackHandles.ts` | `trackHandles()` records timers and UDP sockets created after the call. `disposeAll()` clears and closes them and returns what was still open. `activeResourcesAddedSince(before)` is a leak assertion based on `process.getActiveResourcesInfo()`. |
| `test/helpers/determinism.ts` | `seedRandom(seed)` routes `math/util` random and `Math.random` through `mulberry32(seed)`. `useFakeClock(iso?)` applies the fake-timer convention. |
| `test/helpers/processErrors.ts` | **The** uncaught-error capture (see below). `captureProcessErrors()`, `assertNoProcessErrors(proc, ctx)`, `guardProcessErrors()`. |
| `test/helpers/timing.ts` | **The** timing helpers (see below): `sleep`, `realDelay`, `waitUntil`, `withinMs`, `flushIo`, `realSetTimeout`/`realClearTimeout`. |
| `test/helpers/dmxCoreFactories.ts` | Small factories for fixtures, types and split states used by the DMX-core unit tests (U1). |
| `test/helpers/atmosState.ts`, `inputHarness.ts` | Atmospherics state builders and MIDI/OSC input harness for the control/safety tests (U5). |
| `test/helpers/engineHarness.ts` | `startEngineHarness()` runs the real main-process engine with a UDP capture; wire-frame helpers (`framesOf`, `expectedWire`, `waitForEngineDmx`), `blockEventLoop`, `spyDiagnostics` (I1). |
| `test/helpers/serialDevices.ts`, `proDjLinkPackets.ts` | Byte-level Enttec Pro / Open DMX emulation on the serialport fake; hand-built CDJ packets (I2). |
| `test/helpers/remoteControlHarness.ts` | Remote-control server harness: static layout with a sibling-prefix dir, `startRemoteServer()`, `RecordingClient`, raw frames/upgrades, `freePort(s)` (I3). |

### Uncaught errors in tests

In Electron's main process an uncaught exception does not exit: the default
handler shows a modal error box, during which the Art-Net interval and the
realtime loop most likely cannot run. Tests therefore treat an uncaught error
as a failure, through one module, `test/helpers/processErrors.ts`:

```ts
import { guardProcessErrors } from 'test/helpers/processErrors'

const proc = guardProcessErrors()   // top level, before other afterEach hooks

it('survives a malformed frame', async () => { … })        // fails if anything escapes
it('characterises the known leak', async () => {
  …
  expect(proc.current.uncaught).toHaveLength(1)
  proc.current.allow()                                      // expected: do not fail
})
it.fails('BUG-…: …', async () => { … })                    // exempt: may prove the leak
```

- `captureProcessErrors()` detaches Vitest's listeners and records every
  `uncaughtException` / `unhandledRejection` as `{ kind, error }` in `errors`;
  `uncaught` and `rejections` are per-kind views, `messages()` gives readable
  diffs, `restore()` (idempotent) puts Vitest's listeners back.
- `assertNoProcessErrors(proc, ctx)` in an `afterEach` restores and fails a
  normal test that left errors behind; `it.fails` tests and tests that called
  `allow()` are exempt.
- `guardProcessErrors()` installs both hooks for the file; the failure message
  includes the first error's stack.
- Older names still work and are thin wrappers: `guardUncaught()` /
  `captureUncaught()` (`remoteControlHarness.ts`, `errors` as one flat list)
  and `captureProcessErrors` re-exported from `engineHarness.ts`.

### Timing

`test/helpers/timing.ts` (re-exported from `engineHarness.ts` and
`remoteControlHarness.ts` under the old names):

| Helper | Clock | Use |
| --- | --- | --- |
| `sleep(ms)` | current (`vi.useFakeTimers()` applies) | real-time integration tests only, when no condition can be awaited |
| `realDelay(ms)` | real, captured at import | a pause that must ignore fake timers |
| `waitUntil(pred, { timeoutMs, label })` | real, polls every 5 ms | wait for a condition; throws `timed out waiting for <label>` |
| `withinMs(promise, ms)` | real | `{ timedOut }` race, for "this must (not) settle within N ms" |
| `flushIo()` | event loop | two `setImmediate` turns: pending I/O callbacks, nextTicks, microtasks |

Prefer a condition (`waitUntil`, `vi.waitFor`, `capture.waitForCount`) over a
fixed sleep (determinism rule 3).

### Component tests: fake timers and user-event

`test/setup/dom.ts` installs a minimal global `jest` whose `advanceTimersByTime`
forwards to Vitest. RTL's `asyncWrapper` (behind every `await user.click()`)
drains the microtask queue with `setTimeout(0)` and only advances the clock when
it sees a global `jest` with fake timers on; without the shim those awaits hang
under `vi.useFakeTimers()`. `renderWithProviders` also gives its `user` an
`advanceTimers` hook, so `await user.click(...)` works with fake timers
(`test/harness/userEventFakeTimers.dom.test.tsx`). Do not create your own
`userEvent.setup()` for fake-timer tests; use the `user` it returns.

`createReduxStore()` builds its own undoable reducers, so every call is a fresh,
independent store (redux-undo caches the first state it sees per `undoable()`
instance; see `test/harness/createReduxStore.dom.test.ts`).

jsdom does no layout, so `getBoundingClientRect()` is all zeros and slider drags
divide by zero. `test/helpers/rendererDom.ts` has `mockElementRect`, no-op
`ResizeObserver` / `matchMedia` / pointer-capture stubs, and pointer-event
helpers; `test/helpers/fakeWebSocket.ts` is a scriptable `WebSocket` for the
remote client.

## Fixtures

| Fixture | Use |
| --- | --- |
| `test/fixtures/buildDemoProject.ts` | `buildDemoProject()` returns `{ projectSave, fixtureLibrary, fixtureLibraryText, channels }`. The demo patches 9 fixtures (washes, LED bar, cyc, 3 movers, a fog machine) and 1 WLED string, with the default scenes. It is pure and deterministic, and writes no files. `npm run screenshots:demo-project` uses it too. Fixture ids are in `DEMO_FIXTURE_IDS`. |
| `test/fixtures/golden.ts` | Current-format goldens: `GOLDEN_DEMO_CAP` and `GOLDEN_DEMO_CFX` (`tools/screenshots/fixtures/demo.cap/.cfx`), read with `readGoldenDemo()`. Legacy Captivate 1 saves, which the app must **reject**: `legacySavePaths()` (`saves/*.captivate`). Treat these as read-only and copy them to a temp dir before mutating. |

---

## Determinism rules

1. **No real randomness.** nanoid is already deterministic. Call `seedRandom(n)`
   in any test that touches randomizers, scene generation or Art-Net reply delay.
   Call it **in the test or in `beforeEach`, not in `beforeAll`**: the seed is
   undone after every test, so a `beforeAll` seed only covers the first test.
2. **No wall-clock dependence.** Call `vi.useFakeTimers()` or `useFakeClock()`
   for anything that schedules work or reads `Date.now()`/`performance.now()`.
   Real timers are restored after every test automatically. When promises are
   involved, prefer `await vi.advanceTimersByTimeAsync(ms)`.
3. **Integration tests that need real time** (real sockets, the engine's 90 Hz
   loop) wait on conditions with timeouts (`capture.waitForCount`), never a fixed
   `sleep`.
4. **No shared mutable fixtures.** Factories return new objects. Do not mutate
   the golden files or the objects returned by `readGoldenDemo()`.
5. **No real network or hardware.** Bind only loopback (`uniqueLoopbackHost()`).
   Never broadcast. Natives are always faked.
6. **Clean up.** Close sockets, stop engines and dispose `trackHandles()`. Vitest
   must exit on its own; a hanging run is a failing run.
7. **Order independence.** Every test must pass alone (`-t`) and in any order.

---

## Bug policy

Tests encode **intended** behaviour, which includes [SAFETY-SPEC.md](SAFETY-SPEC.md).
When a test proves a bug:

1. Commit the test as an expected failure, with the ID in the name:
   ```ts
   it.fails('BUG-S2: loading a project never restores atmospherics armed', () => { … })
   ```
   (`test.fails` works too.) `it.fails` passes while the bug exists and fails
   once the bug is fixed, which reminds whoever fixed it to flip the test to a
   normal `it`. **E2E (Playwright):** title the test `BUG-<ID>: …` and call
   `knownBug('BUG-<ID>', why, /signature/)` at its start; the test then counts
   as an expected failure only if it fails with that signature, so an
   unrelated breakage is reported as a real failure. To flip it after a fix,
   remove the `knownBug` call. `npm run test:e2e:bugs-plain` runs them as
   plain tests. See [E2E.md](E2E.md).
2. Add an entry to or update [KNOWN-ISSUES.md](KNOWN-ISSUES.md): the ID, a
   one-line description, the status `confirmed-by-test`, file refs and the test
   location.
3. **Do not fix production code in the same change as the test.** Fixes land
   separately after triage. A fix commit flips the test to a normal `it` and
   sets the status to `fixed`.
4. New bugs get the next free ID in their category: `S` safety, `D` data loss,
   `W` wrong output, `C` crash/hang, `E` environment/build. Workstreams may
   file `BUG-<WS>-NN` instead (for example `BUG-E1-02`).

Keep an `it.fails` test narrow. It must fail **only** because of the bug. A typo
in the test would also make an `it.fails` test "pass", so first run it once as a
plain `it` and confirm that it fails for the reason you expect.

## Production code changes for testability

Only make these when a test cannot otherwise be written. Keep them minimal,
behaviour-preserving and in their own commit. Examples so far:
`createReduxStore()` and `createRealtimeStore()` factories next to the app
singletons. Typical seams are injecting a clock, RNG, socket or port; extracting
a pure function from a side-effectful module; and turning an import-time side
effect into a lazy one.

## Sharing an install across checkouts

Native modules in `release/app` are rebuilt for Electron on `npm install`. That
step is slow and needs the Electron headers. Another checkout on the same commit
range can reuse an existing install instead of reinstalling. See the note at the
end of [KNOWN-ISSUES.md](KNOWN-ISSUES.md#environment-notes).
