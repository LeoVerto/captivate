# Electron E2E tests

End-to-end tests drive the **built** Captivate app through Playwright's
`_electron` API: a real main process, the real engine and real UDP output,
with a renderer you can click. They live in `test/e2e/` (`*.spec.ts`) and
are separate from Vitest. Vitest never loads them, and Playwright never
loads Vitest files.

Use E2E for what only the whole app can show: boot and quit, project files
going through the real load path, UI → engine → wire (Art-Net), IPC
allow-lists, persistence across launches. Anything that a Vitest unit or
integration test can prove should be tested there instead, because those
tests are faster and deterministic.

## Running

```bash
npm run build                 # prerequisite: release/app/dist (≈35 s)
npm run test:e2e              # builds only if needed, then `playwright test`
npm run test:e2e:headless     # Linux: same inside xvfb-run (1920x1080x24)
npm run test:e2e:pr           # the @pr tier (fast; what CI runs on pull requests)
npm run test:e2e:nightly      # every tier (the soak still needs CAPTIVATE_SOAK_MINUTES)
npm run test:e2e:bugs-plain   # known-bug tests without the expected-failure mark

# Directly (no build check beyond the global-setup guard):
xvfb-run -a -s "-screen 0 1920x1080x24" npx playwright test
npx playwright test test/e2e/artnet.spec.ts      # one file
npx playwright test -g "blackout"                # by title
npx playwright show-report .tmp-e2e/report       # HTML report of the last run
```

- **Prerequisite check.** Global setup (`test/e2e/support/global-setup.ts`)
  fails fast when `release/app/dist/{main/main.js,main/preload.js,renderer/index.html,renderer/renderer.js}`
  are missing, or when any file in `src/{main,renderer,shared,math,visualizer}`
  is newer than the newest bundle (or than the stamp `npm run test:e2e` writes
  after building). Set `CAPTIVATE_E2E_SKIP_STALE_CHECK=1` to run an older
  bundle on purpose. A partial build (`npm run build:main` after a renderer
  edit) is not detected.
- **Workers.** 1 by default; set `CAPTIVATE_E2E_WORKERS=2` for two. Each test
  starts its own Electron, so keep this low on shared machines.
- **Retries.** 0 locally, 1 in CI (`CI` set), with `failOnFlakyTests`: a
  test that passes only on retry still fails the run. The E1 specs
  (`data-safety`, `live-resilience`, `safety`) and `windows-and-quit` set
  `retries: 0`.
- **Tiers.** Tag a test `@pr` (fast, deterministic, run on every pull request
  by the `e2e-linux` CI job) or `@nightly` (slow: real 15 s autosave interval,
  long resilience variants, soak; `.github/workflows/e2e-nightly.yml`). The
  data-loss tests run in both: at a 1.5 s autosave interval (`@pr`, via the
  test seam `CAPTIVATE_TEST_AUTOSAVE_INTERVAL_MS`, which only takes effect
  when set and logs `autosave_test_interval_override`) and at the shipped
  15 s (`@nightly`).
- **No browser download.** Electron is the browser. Install with
  `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`. `playwright` is already a
  devDependency, and specs import from `playwright/test`; there is no separate
  `@playwright/test`.
- **Linux libraries.** Electron needs nss, gbm, gtk and so on.
  `npx playwright install-deps chromium` installs them (CI does this), plus
  `xvfb` for headless runs.

CI: job `e2e-linux` in `.github/workflows/build.yml` (ubuntu-latest). It runs
`npm run build` and then `xvfb-run -a npx playwright test`: with `--grep @pr`
on pull requests, and every test except the soak (skipped without
`CAPTIVATE_SOAK_MINUTES`) on pushes. On failure it uploads
`.tmp-e2e/results` (traces, screenshots, attachments), `.tmp-e2e/report`
(HTML) and `.tmp-e2e/runs` (failed tests' sandboxes) as artifact
`e2e-results`. `release` does not depend on it. The nightly
(`.github/workflows/e2e-nightly.yml`) runs every tier plus a 30-minute soak,
uploads that run's results, report and sandboxes (`e2e-nightly-results`),
and then runs the known-bug tests in plain mode (informational,
`--retries 0`, list + JSON reporters, own output dir `.tmp-e2e/plain/`,
artifact `e2e-nightly-plain-mode`).

## How the fixtures work

`test/e2e/fixtures.ts` extends Playwright's `test`. Every test that uses
`app` (directly or through `mainWindow` and so on) gets:

1. **A sandbox**, `.tmp-e2e/runs/<test>-w<worker>-r<retry>-<rand>/`:
   - `user-data/` is passed as `--user-data-dir`. Electron maps it to
     `app.getPath('userData')`, `'logs'` and `'sessionData'`, so app
     settings, recent projects, window layout, fixture library, projectM data,
     Chromium storage (the localStorage autosave) and the telemetry log
     `user-data/logs/captivate-verbose.ndjson` are all private to the test.
   - `projects/` holds project copies made by `copyProject` /
     `generateDemoProject`.
   - `main-process.log` has the main process's stdout/stderr from the first
     line, plus Chromium's own log lines. Quits started by the harness
     (teardown steps, `quitViaUi`) add a `[harness]` line, so they are not
     mistaken for the app exiting on its own.
   - `renderer-console.log` has every renderer console message and uncaught
     error, for all windows.
2. **Seeded app settings** (`user-data/app-data/app-settings.json`):
   `firstRunTutorialCompleted: true` (no tour overlay) and, with the default
   `gpu: 'off'`, `gpuAccelerationMode: 'off'` (the app then calls
   `disableHardwareAcceleration()`), plus `--disable-gpu`. Override with
   `test.use({ appSettings: {...}, gpu: 'default' })`.
3. **The launch**: `node_modules/electron/dist/electron -r test/e2e/support/main-preload.cjs --no-sandbox --user-data-dir=… --disable-gpu .`
   with `NODE_ENV=production` and `CAPTIVATE_SCREENSHOT=1`, which installs
   `window.__captivateScreenshot` (`ready`, `setPage`, `setOverlay`,
   `closeOverlays`, `openPageWindow`, `loadProject`, `clickByTitle`;
   `src/renderer/index.tsx`). `main-preload.cjs` is test-only and never
   shipped. It tees main-process output to `main-process.log`, and when
   RtMidi cannot initialise (no ALSA sequencer, BUG-E0-01) it substitutes a
   portless MIDI stub. Where a sequencer exists the real RtMidi is used.
   Disable the stub with `test.use({ midiFallback: false })`. With
   `CAPTIVATE_E2E_FAULT=menu-build` it makes the app's first
   `Menu.buildFromTemplate` call throw, a startup fault part-way through
   window creation (BUG-U7-04); unset, nothing is patched.
4. **`mainWindow`**: the primary window (the one without `?page=`), returned
   once the harness is ready, React has rendered and the startup autosave
   restore has finished (`autosave_restore_complete|failed` in telemetry). A
   project loaded earlier could be overwritten by that restore. The window
   content size is set to 1440×900 (`windowSize` option; `null` keeps the
   app's choice).
5. **Teardown**, which leaves no zombie processes:
   1. If the test failed: screenshot of the main window, and the Electron
      trace is saved.
   2. Graceful: the renderer invokes `request_app_quit` (what "Stop!" ends in:
      saves the fixture library, persists window layout, stops the engine,
      `app.quit()`). Waits up to 10 s.
   3. `app.exit(0)` in main. Waits up to 3 s.
   4. `SIGKILL` of the whole process group (Playwright spawns Electron
      detached, so the group holds the zygote, GPU, utility and renderer
      processes).
   5. Scans `/proc` for anything still naming the sandbox's user-data dir and
      kills it. Removes Chromium's `/tmp/scoped_dir*` singleton-socket dir
      (left behind by a kill). `launchApp` instances share the user-data dir,
      so they are closed newest first, and the sweep is skipped while another
      instance is still running.
   6. Attaches `main-process.log` and `renderer-console.log`. The sandbox is
      **deleted if the test passed** (`status === expectedStatus`). Otherwise
      it is kept, the NDJSON is attached, and the path is recorded as a
      `sandbox` annotation. `CAPTIVATE_E2E_KEEP=1` or
      `test.use({ keepSandbox: true })` keeps it anyway.

   Global setup also kills processes left by an aborted earlier run (anything
   naming `.tmp-e2e/runs`) and clears old sandboxes.

### Fixture reference

| Fixture | What it gives you |
| --- | --- |
| `app` | `ElectronApplication`. `app.evaluate(({ app, BrowserWindow }) => …)` runs in main. It does not wait for a window, so use it alone to test startup failures. |
| `mainWindow` | `Page` for the primary window, ready (see above). |
| `sandbox` | Paths: `dir`, `userDataDir`, `logsDir`, `projectsDir`, `mainLogFile`, `consoleLogFile`. |
| `copyProject(src = demo.cap, opts)` | Copies a `.cap` (and its sibling `.cfx`) into `projects/`, applies options, returns the new path. The committed fixture is never modified. |
| `generateDemoProject(opts)` | Writes `buildDemoProject()` (9 patched fixtures on universe 1, default scenes, WLED string) as `.cap` + `.cfx`. **Use this when output must be non-zero**: the committed demo.cap patches no fixtures (BUG-E0-03). |
| `loadProject(path)` | Loads through the in-app harness (`loadFromPath` + `applyProjectLoad`, the same as File > Load with every section ticked). Resolves with the `project_load_apply_complete` telemetry record (`data.before/after/file` content counts) and rejects with the app's error. |
| `setPage(page)` | Switches page (`'Modulation'`, `'Universe'`, `'Mixer'`, …; `src/shared/pages.ts`). |
| `readTelemetry()` / `waitForTelemetry(nameOrPredicate, { timeoutMs, since })` | Parsed verbose-log records (`kind`, `event`/`metric`, `level`, `data`, `receivedAtMs`). A string matches `event`, `metric` or `data.phase`, e.g. `'project_save_complete'`, `'autosave_write'`. Lines are written asynchronously, so wait rather than read once. See [DEBUG_TELEMETRY.md](../DEBUG_TELEMETRY.md). |
| `quitViaUi()` | Closes the main window and clicks "Stop!" in the confirm dialog. Returns `{ exited, durationMs }`. |
| `consoleErrors` | `rendererErrors()`, `uncaughtErrors(mainLog)`, `unexpectedErrors({ allow })`, and `expectNone({ allow })`, which asserts no renderer console errors except known-bug ones (`KNOWN_CONSOLE_ERRORS` in `support/consoleErrors.ts`, each tied to a bug ID) and your `allow` patterns. |
| `artNet` | UDP capture on `<unique 127.x.y.z>:6454`. Exposes `host`, `capture` (`test/helpers/udpCapture.ts`), `frames(portAddress = 0)`, `latest()`, `waitForFrame(pred, { portAddress, timeoutMs })` and `clear()`. |
| `launchApp(opts)` | Launch Captivate yourself, as often as needed, on the test's sandbox (same user-data dir each time): restarts, relaunch after a `kill()`, files in place before the first start. `opts.appSettings` is **merged** into the existing settings file. Returns `{ app, mainWindow, launchedAtMs, loadProject, setPage, quitViaUi, kill, close }`; instances still running at the end are torn down like `app`. Don't combine with `app`/`mainWindow` in one test (single-instance lock). |

`knownBug('BUG-…', why, /signature/)` (from `fixtures.ts`) marks the running
test as an expected failure. The regex is the bug's failure signature: at
least one of the test's errors must match it, otherwise the auto fixture
`_knownBugSignature` reports the test as a real failure, so a broken selector
or an unrelated timeout cannot hide behind the mark. Run with
`CAPTIVATE_E2E_BUGS_AS_PLAIN=1` to drop the mark and see how each known bug
fails today (or to check a fix).

`support/live.ts` has the helpers the show-critical (E1) specs use:
`makeStaticScenes` (three modulator-free scenes, so frames only change when
the operator changes something), `installControlStateTap` /
`lastControlState` / `lastFullControlState` (a test-only `ipcMain` listener on
`new_control_state`: what main's engine was last given; the reads go
through `readMain`, which retries the inspector's occasional spurious
"Execution context was destroyed" while the app is still running), Art-Net timing
(`timedFrames`, `frameGaps`, `waitForStableFrame`, `latencyToChange`),
`dispatchViaMain` (a Redux action through `dispatch_to_main`, the path MIDI,
OSC, remote and detached windows use), `stubOpenDialog` / `stubSaveDialog`
(patch `dialog.showOpenDialog`/`showSaveDialog` in the running main process,
so File > Load/Save As go through the real code), `clickAppMenu(app, 'File',
'Load Project…')` and `sendMainCommand` (what the macOS Edit menu sends).

Options (`test.use({...})`): `appSettings`, `gpu`, `launchEnv`, `launchArgs`,
`midiFallback`, `windowSize`, `keepSandbox`.

### Art-Net capture wiring

`ArtNetManager` sends every universe to
`device.connectionSettings.artNetIpByUniverse[u]`, falling back to
`device.connectable.artNet[0]`, always on port 6454. Both live in the
project's `device` section ("Serial Device Settings"), which a project load
applies. `copyProject(src, { artNetHost: artNet.host })` and
`generateDemoProject({ artNetHost })` set both to the capture's address for
every universe. A save without a `device` section (such as
`buildDemoProject()` output) gets the committed demo's. On Linux
`uniqueLoopbackHost()` picks a random `127.x.y.z`, so parallel workers and
other checkouts never collide on 6454. On macOS it is `127.0.0.1`, so run
one worker there. The default app state has no Art-Net target, so nothing is
sent before a routed project is loaded. Universe *n* is Port-Address *n − 1*.

## Writing a scenario

```ts
import { test, expect } from './fixtures'
import { blackoutButton } from './support/ui'

test('blackout zeroes Art-Net', async ({ mainWindow, artNet, generateDemoProject, loadProject, consoleErrors }) => {
  await loadProject(await generateDemoProject({ artNetHost: artNet.host }))
  await artNet.waitForFrame((f) => f.data.some((v) => v > 0), { timeoutMs: 15_000 })

  await blackoutButton(mainWindow).click()
  artNet.clear()                                        // ignore frames already in flight
  await artNet.waitForFrame((f) => f.data.every((v) => v === 0))

  consoleErrors.expectNone()
})
```

Guidelines:

- **Locate by what the app already exposes**: `title`, `aria-label`,
  `data-tour`, roles and visible text. styled-components class names are
  hashed per build. Shared locators belong in `test/e2e/support/ui.ts`. If
  something has no stable handle, add a `title`/`aria-label` in its own small
  commit rather than reaching for CSS paths.
- **Wait on conditions, never sleeps**: `expect(locator).toHaveCount(n)`,
  `waitForTelemetry('autosave_write')`, `artNet.waitForFrame(...)`. Call
  `artNet.clear()` right after an action so you only see later frames.
- **Assert the wire and the log, not just the DOM.** Art-Net frames and
  telemetry records (`project_load_apply_complete`, `project_save_complete`,
  `autosave_write`, …) are stronger evidence than a label.
- **Project files**: always work on a copy (`copyProject` /
  `generateDemoProject`). Both add an empty `oneShots` section when one is
  missing (`bugD5Workaround`, default on), because loading such a save throws
  today (BUG-D5). Pass `{ bugD5Workaround: false }` to test the raw file.
- **Driving actions.** Prefer the real UI (clicks and keys). The harness
  helpers (`setPage`, `setOverlay`, `loadProject`) exist for setup steps
  whose UI path is a native dialog. Native file dialogs cannot be driven, so
  load and save through the harness or IPC.
- **Bugs**: when a scenario proves a bug, title the test
  `BUG-<ID>: <intended behaviour>` and call `knownBug('BUG-<ID>', why,
  /signature/)` at its start. First run it in plain mode
  (`CAPTIVATE_E2E_BUGS_AS_PLAIN=1`) and confirm that it fails for the stated
  reason (several times, if timing is involved). Assert the intended
  behaviour in a way every reasonable fix satisfies (file content rather than
  bytes or mtime; no dependence on log lines or publishes a fix may drop),
  and check that by simulating a fix where you can. Record it in `docs/testing/findings/<workstream>.md`.
  If the bug only logs a console error, also add it to
  `KNOWN_CONSOLE_ERRORS`, so that other tests' `expectNone()` stays
  meaningful.
- **Budget**: about 3 s of launch per test. Group related assertions into one
  test instead of relaunching for each, but keep tests independent. Use
  `test.describe.configure({ mode: 'serial' })` only for deliberate
  cross-launch checks (see `isolation.spec.ts`).

## Isolation guarantees

- Nothing a test does to user data (settings, recent projects, localStorage
  autosave, window layout, fixture library, logs) is visible to another
  test: each launch has its own `--user-data-dir`. `isolation.spec.ts`
  proves this for settings, recent projects, localStorage and the quit
  autosave.
- The single-instance lock is per user-data dir, so concurrent workers, and
  a developer's own running Captivate, do not block each other.
- Project files are copied into the sandbox, so committed fixtures stay
  untouched.
- Art-Net goes only to the test's unique loopback address, and only after a
  routed project is loaded. No broadcast. Other outputs stay idle with no
  hardware: no DMX USB devices, MIDI ports or WLED controllers are
  configured.
- **Not isolated**: the X display, the host's audio devices, network
  discovery (mDNS/WLED discovery may send multicast on the host network), and
  Chromium's singleton socket under the system temp dir (removed in
  teardown).

## Debugging

- **Traces.** On failure, `.tmp-e2e/results/<test>/electron-trace.zip` holds
  the Electron context's actions, DOM snapshots and screenshots:
  `npx playwright show-trace .tmp-e2e/results/<test>/electron-trace.zip`.
  `trace.zip` next to it is Playwright's runner-level trace (test steps only).
  Use `--trace on` to keep traces for passing tests.
- **Logs.** The test's attachments (and `.tmp-e2e/runs/<id>/` for failed
  tests) contain `main-process.log`, `renderer-console.log` and
  `captivate-verbose.ndjson`.
- **Headed.** Without xvfb on a desktop, the app window appears on your
  display (`DISPLAY=:0 npx playwright test -g "…"`). With `--debug` or
  `PWDEBUG=1` you step through with the Playwright inspector. Add
  `await mainWindow.pause()` to stop at a point.
- **Watch an xvfb run**: `xvfb-run -a -s "-screen 0 1920x1080x24" npx playwright test`
  shows nothing on screen. To see it, use the trace, or run headed.
- **Keep the sandbox**: `CAPTIVATE_E2E_KEEP=1 npx playwright test -g "…"`,
  then inspect `.tmp-e2e/runs/<id>/user-data`.
- **Stray processes** (scoped to your checkout):
  `pgrep -fa "$PWD/.tmp-e2e/runs"`. The next run's global setup kills them too.

## Known limitations

- **No video.** Electron's `recordVideo` stops the renderer from finishing
  its boot (the harness never becomes ready), so the fixtures never record
  video and `video` is `'off'` in the config. Traces include screenshots.
- **GPU off by default.** WebGL surfaces (Lighting 3D preview, visualizer,
  projectM) render with SwiftShader or not at all. With `gpu: 'default'`
  under xvfb you get Mesa llvmpipe: slow, and not representative of real
  GPUs. Do not assert pixels of WebGL canvases. Assert state, telemetry or
  wire output instead.
- **No MIDI, DMX USB or audio hardware.** RtMidi falls back to a portless stub
  without an ALSA sequencer. Serial device listing spawns `udevadm`, and
  where that is missing the DMX poll logs an error every second (harmless
  noise in `main-process.log`). Audio input is not exercised.
- **Native dialogs** (open/save file, message boxes) cannot be automated. Use
  the harness's `loadProject`, the IPC channels the renderer uses, or stub
  the dialog in main (`stubOpenDialog` / `stubSaveDialog`) and click the menu
  item (`clickAppMenu`).
- **After `forcefullyCrashRenderer()`** Playwright's `Page` for that window
  stays "crashed" even after the app reloads it. Use `execInPrimary` (runs
  `webContents.executeJavaScript` from main), telemetry and the control-state
  tap instead.
- **Soak.** `soak.spec.ts` is skipped unless `CAPTIVATE_SOAK_MINUTES` is set;
  it writes `soak-report.json` into the test's output dir. It launches with
  `--js-flags=--expose-gc` (forced GC in both processes before each sample;
  leak verdicts are least-squares slopes after a warm-up),
  `CAPTIVATE_E2E_STALL_PROBE=1` (main-preload records ArtDmx send times,
  event-loop delay, GC pauses, context switches and load average, so each
  wire gap over 100 ms is attributed), captures Art-Net on a worker thread,
  reads CDP `Performance.getMetrics` / `Memory.getDOMCounters` and the
  renderer's long tasks, drives master, BPM and scene buttons through OSC
  addresses bound in the project, and checks the autosaved `.cap` still
  parses at the end.
- **Detached windows** (`openPageWindow`) open as separate `Page`s. The
  screenshot harness is installed only in the primary window.
- **Quit confirmation.** `electronApp.close()` alone hangs on the in-app
  "Are you sure?" prompt. Use `quitViaUi()`, or leave it to teardown.
- **Linux only in CI.** The harness is written for Linux, macOS and Windows,
  but only Linux is exercised. On macOS, Art-Net capture uses `127.0.0.1`
  (one worker only). On Windows, the `/proc` straggler sweep is skipped and
  `taskkill /T` is used instead.
