/**
 * E1 / A: data safety. Losing a show file is fatal, so every path that can
 * write the open project file is driven through the real app here: startup
 * fallbacks (BUG-D1), the error screen (BUG-D2), failed and selective loads
 * (BUG-U2-13, BUG-U2-12), save/load round-trips and the quit flush.
 *
 * The file autosave ticks every 15 s (FILE_AUTOSAVE_INTERVAL_MS) and skips
 * the write when the state has not changed since its last write. Tests that
 * need "the file must not change" first make the app write the file itself
 * (File > Save Project), so the baseline is the app's own serialisation and
 * the autosave fingerprint is current, then wait for the next tick.
 *
 * Findings: docs/testing/findings/E1.md.
 */
import fs from 'node:fs'
import path from 'node:path'
import type { ElectronApplication, Page } from 'playwright/test'
import { test, expect, knownBug, type TelemetryRecord } from './fixtures'
import { REPO_ROOT } from './support/paths'
import {
  capContent,
  cfxContent,
  clickAppMenu,
  dispatchViaMain,
  installControlStateTap,
  lastFullControlState,
  makeStaticScenes,
  snapshotFile,
  type FileSnapshot,
  stubOpenDialog,
  stubSaveDialog,
  summarizeCap,
  waitForStableFrame,
  sameBytes,
} from './support/live'
import { lightSceneRows } from './support/ui'

/** Margin after one file-autosave interval (CI machines are slow). */
const TICK_MARGIN_MS = 8_000

const isFileWrite = (file: string) => (r: TelemetryRecord) =>
  r.kind === 'diagnostic' &&
  (r.event === 'autosave_write' || r.event === 'autosave_write_failed' || r.event === 'quit_save_complete') &&
  r.data?.filePath === file

/** Resolves with the first write of `file` since `since`, or null when none came by `deadline`. */
async function fileWriteBy(
  waitForTelemetry: (m: (r: TelemetryRecord) => boolean, o: { timeoutMs: number; since: number }) => Promise<TelemetryRecord>,
  file: string,
  since: number,
  deadline: number
): Promise<TelemetryRecord | null> {
  return waitForTelemetry(isFileWrite(file), { since, timeoutMs: Math.max(0, deadline - Date.now()) }).catch(
    () => null
  )
}

/**
 * Poll `file` until it differs from `baseline` (resolves with how long after
 * `since` that was seen) or `deadline` passes (resolves null). Polls the
 * file itself: telemetry lines arrive asynchronously and can trail the write.
 */
async function fileChangeBy(file: string, baseline: FileSnapshot, since: number, deadline: number): Promise<number | null> {
  for (;;) {
    const now = snapshotFile(file)
    if (now.sha256 !== baseline.sha256 || now.mtimeMs !== baseline.mtimeMs) return Date.now() - since
    if (Date.now() > deadline) return null
    await new Promise((r) => setTimeout(r, 200))
  }
}

/** Wait until `file` has not changed for `quietMs`. */
async function settleFile(file: string, quietMs = 800): Promise<void> {
  let last = snapshotFile(file)
  let quietSince = Date.now()
  while (Date.now() - quietSince < quietMs) {
    await new Promise((r) => setTimeout(r, 100))
    const now = snapshotFile(file)
    if (now.sha256 !== last.sha256 || now.mtimeMs !== last.mtimeMs) {
      last = now
      quietSince = Date.now()
    }
  }
}

/** File > Save Project, then wait until the file autosave flush that follows it has written `cap`. */
async function saveViaMenu(
  app: ElectronApplication,
  waitForTelemetry: (m: (r: TelemetryRecord) => boolean, o: { timeoutMs: number; since: number }) => Promise<TelemetryRecord>,
  cap: string
): Promise<number> {
  const since = Date.now()
  await clickAppMenu(app, 'File', 'Save Project')
  await waitForTelemetry((r) => r.event === 'project_save_complete' && r.data?.filePath === cap, {
    since,
    timeoutMs: 10_000,
  })
  await waitForTelemetry(isFileWrite(cap), { since, timeoutMs: 10_000 })
  await settleFile(cap)
  return since
}

/** True once `marker` is in Chromium's on-disk localStorage (LevelDB log/table files). */
function localStorageOnDiskContains(userDataDir: string, marker: string): boolean {
  const dir = path.join(userDataDir, 'Local Storage', 'leveldb')
  if (!fs.existsSync(dir)) return false
  return fs
    .readdirSync(dir)
    .filter((f) => /\.(log|ldb)$/.test(f))
    .some((f) => fs.readFileSync(path.join(dir, f)).includes(Buffer.from(marker, 'latin1')))
}

/** A checkbox in the in-app "Load Project" section dialog (AppModal; no dialog role). */
function loadDialogSection(page: Page, label: string) {
  return page.locator('div').filter({ hasText: new RegExp(`^${label}$`) }).locator('input[type="checkbox"]')
}

function loadDialogButton(page: Page) {
  return page.getByRole('button', { name: 'Load', exact: true })
}

/**
 * Force the main UI's error boundary with bad state from outside the UI:
 * a `reset-state` (applied by the primary window's `on_dispatch`, the path
 * MIDI/OSC/remote/detached windows use) whose non-active light scene has an
 * object for a name. React throws "Objects are not valid as a React child"
 * while rendering the scene list. (A bad active-scene id, BUG-C3, no longer
 * crashes the UI.)
 */
async function breakMainUi(app: ElectronApplication, page: Page): Promise<void> {
  await expect.poll(async () => (await lastFullControlState(app)) !== null).toBe(true)
  const state = structuredClone(await lastFullControlState(app))
  const light = state.control.light
  const victim = light.ids.find((id: string) => id !== light.active)
  light.byId[victim].name = { e2eBadName: true }
  await dispatchViaMain(page, { type: 'reset-state', payload: state })
}

/**
 * The data-loss tests run twice: with the test-only 1.5 s file-autosave tick
 * (CAPTIVATE_TEST_AUTOSAVE_INTERVAL_MS, tagged @pr) and with the real 15 s
 * tick (@nightly).
 */
const TICK_MODES = [
  { label: 'fast autosave tick', tag: '@pr', tickMs: 1_500, env: { CAPTIVATE_TEST_AUTOSAVE_INTERVAL_MS: '1500' } as Record<string, string> },
  { label: '15 s autosave tick', tag: '@nightly', tickMs: 15_000, env: {} as Record<string, string> },
]

/** The signature of "the project file was replaced": the content diff shows the patched fixtures gone. */
const FILE_REPLACED = /project content on disk[\s\S]*\+\s+"fixtures": 0/

test.describe('A. data safety', () => {
  test.describe.configure({ retries: 0 })

  for (const mode of TICK_MODES) {
    test.describe(`file autosave writes (${mode.label})`, { tag: mode.tag }, () => {
      test.use({ launchEnv: mode.env })
      const deadlineFrom = (t: number) => t + mode.tickMs + TICK_MARGIN_MS

      // -----------------------------------------------------------------------
      // 1. BUG-D1
      // -----------------------------------------------------------------------
      for (const variant of ['missing', 'corrupt'] as const) {
        test(`BUG-D1: startup with a ${variant} session autosave leaves the last project file untouched`, async ({
          launchApp,
          generateDemoProject,
          sandbox,
          readTelemetry,
        }) => {
          knownBug('BUG-D1', 'the defaults are written over lastProjectFilePath on the first autosave tick', FILE_REPLACED)
          const cap = await generateDemoProject({ name: 'show.cap', mutate: (s) => makeStaticScenes(s) })
          const cfx = cap.replace(/\.cap$/, '.cfx')

          if (variant === 'corrupt') {
            // Run 1 leaves a corrupt session autosave behind. A project is loaded
            // first so file autosave owns persistence and the 5 s localStorage
            // writer is paused (it would otherwise overwrite slot 0), then slot 0
            // gets truncated JSON, and the app is killed so no quit flush fixes it.
            const dummy = await generateDemoProject({ name: 'dummy.cap' })
            const run1 = await launchApp()
            await run1.loadProject(dummy)
            const marker = `e2e-corrupt-${Date.now()}`
            await run1.mainWindow.evaluate(
              (m) =>
                localStorage.setItem(
                  'state-cache-0',
                  `{"dateStamp":${Date.now()},"data":{"schema":"captivate.autosave","version":4,"state":{"${m}":`
                ),
              marker
            )
            await expect
              .poll(() => localStorageOnDiskContains(sandbox.userDataDir, marker), { timeout: 20_000 })
              .toBe(true)
            await run1.kill()
          }

          // Content, not bytes: both documented fixes must pass. "Block project
          // writes after a fallback start" leaves the file alone; "load the last
          // project at startup" rewrites both files with the same content (its
          // load flush: new bytes, size and mtime).
          const before = snapshotFile(cap) // only to detect and time a rewrite
          const beforeContent = summarizeCap(cap)
          const beforeShow = capContent(cap)
          const beforeLibrary = cfxContent(cfx)

          const run = await launchApp({
            appSettings: { autosaveEnabled: true, lastProjectFilePath: cap, lastFixtureLibraryFilePath: cfx },
          })
          const readyAt = Date.now()
          // Precondition: the session restore really took the fallback path.
          const restore = readTelemetry().find(
            (r) =>
              r.kind === 'diagnostic' &&
              r.receivedAtMs >= run.launchedAtMs &&
              /^autosave_restore_(complete|failed)$/.test(r.event ?? '')
          )
          expect(restore?.data?.restoreStatus).toBe(variant === 'missing' ? 'empty' : 'incompatible')

          // Wait for the first file-autosave tick (or its absence), counted from window-ready.
          const changedAfter = await fileChangeBy(cap, before, readyAt, deadlineFrom(readyAt))
          await settleFile(cap)
          test.info().annotations.push({
            type: 'D1',
            description:
              changedAfter !== null
                ? `${path.basename(cap)} rewritten ${changedAfter} ms after window-ready: ${JSON.stringify(summarizeCap(cap))}`
                : 'project file unchanged',
          })

          expect(summarizeCap(cap), 'project content on disk').toEqual(beforeContent)
          expect(capContent(cap), 'project show content (scenes, patch, fixture types)').toEqual(beforeShow)
          expect(cfxContent(cfx), 'sibling .cfx fixture types').toEqual(beforeLibrary)
        })
      }

      test('BUG-D1: a crash after a file-autosave write does not let the stale session overwrite the newer file (stale slot)', async ({
        launchApp,
        generateDemoProject,
        waitForTelemetry,
      }) => {
        knownBug(
          'BUG-D1',
          'the session autosave is only written on a clean quit; after a crash the stale session is restored and written over the newer project file',
          /scene added before the crash is still in the file/
        )
        const cap = await generateDemoProject({ name: 'show.cap', mutate: (s) => makeStaticScenes(s) })
        // Run 1: open the show and quit cleanly (session = 3 scenes).
        const run1 = await launchApp({ appSettings: { autosaveEnabled: true } })
        await run1.loadProject(cap)
        expect((await run1.quitViaUi()).exited).toBe(true)
        expect(summarizeCap(cap).lightScenes).toHaveLength(3)

        // Run 2: add a scene; the file autosave writes it (4 scenes); then a crash.
        const run2 = await launchApp()
        await run2.setPage('Modulation')
        await expect(lightSceneRows(run2.mainWindow)).toHaveCount(3)
        const addAt = Date.now()
        await run2.mainWindow.getByTitle('Add a new blank light scene').click()
        await expect(lightSceneRows(run2.mainWindow)).toHaveCount(4)
        await waitForTelemetry(isFileWrite(cap), { since: addAt, timeoutMs: mode.tickMs + TICK_MARGIN_MS })
        await settleFile(cap)
        const fourScenes = summarizeCap(cap)
        expect(fourScenes.lightScenes, 'the file autosave wrote the new scene').toHaveLength(4)
        const before = snapshotFile(cap)
        await run2.kill()

        // Run 3: restart after the crash.
        await launchApp()
        const readyAt = Date.now()
        const changedAfter = await fileChangeBy(cap, before, readyAt, deadlineFrom(readyAt))
        await settleFile(cap)
        test.info().annotations.push({
          type: 'D1-stale',
          description:
            changedAfter !== null
              ? `project rewritten ${changedAfter} ms after window-ready: ${JSON.stringify(summarizeCap(cap).lightScenes)}`
              : 'project file unchanged',
        })
        expect(summarizeCap(cap).lightScenes, 'scene added before the crash is still in the file').toEqual(fourScenes.lightScenes)
      })

      // -----------------------------------------------------------------------
      // 2. BUG-D2
      // -----------------------------------------------------------------------
      test('BUG-D2: "Restart from defaults" on the error screen leaves the open project file untouched', async ({
        app,
        mainWindow,
        generateDemoProject,
        loadProject,
        waitForTelemetry,
      }) => {
        knownBug('BUG-D2', 'the restarted file autosave writes the defaults over the open project', FILE_REPLACED)
        const cap = await generateDemoProject({ name: 'show.cap', mutate: (s) => makeStaticScenes(s) })
        await installControlStateTap(app)
        await loadProject(cap)
        await saveViaMenu(app, waitForTelemetry, cap)
        const before = snapshotFile(cap)
        const beforeContent = summarizeCap(cap)

        await breakMainUi(app, mainWindow)
        const restart = mainWindow.getByRole('button', { name: 'Restart from defaults' })
        await expect(restart).toBeVisible()
        await expect(mainWindow.getByText('An Error Occurred')).toBeVisible()

        const clickedAt = Date.now()
        await restart.click()
        await expect(restart).toBeHidden()

        // The fallback stops autosave while shown and restarts it (a fresh
        // interval) when it unmounts.
        const changedAfter = await fileChangeBy(cap, before, clickedAt, deadlineFrom(clickedAt))
        await settleFile(cap)
        test.info().annotations.push({
          type: 'D2',
          description:
            changedAfter !== null
              ? `project rewritten ${changedAfter} ms after the click: ${JSON.stringify(summarizeCap(cap))}`
              : 'project file unchanged',
        })
        expect(summarizeCap(cap), 'project content on disk').toEqual(beforeContent)
        expect(snapshotFile(cap), 'project file bytes and mtime').toEqual(before)
      })

      // -----------------------------------------------------------------------
      // 3. BUG-U2-13
      // -----------------------------------------------------------------------
      test('BUG-U2-13: a rejected legacy .captivate load leaves the open project file untouched', async ({
        launchApp,
        generateDemoProject,
        sandbox,
        waitForTelemetry,
      }) => {
        knownBug('BUG-U2-13', 'the rejected load resets to defaults and file autosave writes them over the open project', FILE_REPLACED)
        const cap = await generateDemoProject({ name: 'show.cap', mutate: (s) => makeStaticScenes(s) })
        // A normal day: the app starts from a restored session (run 1 leaves one
        // behind). On a fresh profile the reset itself throws instead (BUG-E1-01).
        const run1 = await launchApp()
        expect((await run1.quitViaUi()).exited).toBe(true)
        const run = await launchApp()
        expect(
          (await waitForTelemetry('autosave_restore_complete', { since: run.launchedAtMs, timeoutMs: 5_000 })).data?.restoreStatus
        ).toBe('restored')
        await run.loadProject(cap)
        await saveViaMenu(run.app, waitForTelemetry, cap)
        const before = snapshotFile(cap)
        const beforeContent = summarizeCap(cap)

        const legacy = path.join(sandbox.projectsDir, 'Starter.captivate')
        fs.copyFileSync(path.join(REPO_ROOT, 'saves', 'Starter.captivate'), legacy)
        await stubOpenDialog(run.app, legacy)
        const loadAt = Date.now()
        await clickAppMenu(run.app, 'File', 'Load Project…')
        // The app rejects it: "Load failed: Legacy save format detected ...".
        await expect(run.mainWindow.getByText(/Load failed: .*Legacy save format/)).toBeVisible()

        const changedAfter = await fileChangeBy(cap, before, loadAt, deadlineFrom(loadAt))
        await settleFile(cap)
        test.info().annotations.push({
          type: 'U2-13',
          description:
            changedAfter !== null
              ? `project rewritten ${changedAfter} ms after the rejected load: ${JSON.stringify(summarizeCap(cap))}`
              : 'project file unchanged',
        })
        expect(summarizeCap(cap), 'project content on disk').toEqual(beforeContent)
        expect(snapshotFile(cap), 'project file bytes and mtime').toEqual(before)
      })
    })
  }

  test('BUG-E1-01: a second reset to the default state in one session works (rejected legacy load after a fresh start)', { tag: '@pr' }, async ({
    app,
    mainWindow,
    sandbox,
    consoleErrors,
    waitForTelemetry,
  }) => {
    knownBug(
      'BUG-E1-01',
      'defaultState() hands out the shared defaultSave.json objects; once Redux froze them, fixState() throws',
      /Cannot assign to read only property 'randomizer'/
    )
    // Fresh profile: startup restore is "empty", so startup used defaultState() once already.
    const legacy = path.join(sandbox.projectsDir, 'Starter.captivate')
    fs.copyFileSync(path.join(REPO_ROOT, 'saves', 'Starter.captivate'), legacy)
    await stubOpenDialog(app, legacy)
    const loadAt = Date.now()
    await clickAppMenu(app, 'File', 'Load Project…')
    // reportProjectLoadError → resetState(defaultState()) → alert. Today the
    // reset throws "Cannot assign to read only property 'randomizer'" first,
    // so neither the reset nor the alert happens.
    await waitForTelemetry((r) => r.event === 'project_load_apply_failed', { since: loadAt, timeoutMs: 10_000 })
    await mainWindow.waitForTimeout(500)
    expect(consoleErrors.uncaughtErrors().map((e) => e.text.split('\n')[0]), 'uncaught renderer errors').toEqual([])
    await expect(mainWindow.getByText(/Load failed: .*Legacy save format/)).toBeVisible({ timeout: 4_000 })
  })

  // -------------------------------------------------------------------------
  // 4. BUG-U2-12
  // -------------------------------------------------------------------------
  test('BUG-U2-12: a selective load with Light Scenes unticked does not rewrite the loaded file with the previous scenes', { tag: '@pr' }, async ({
    app,
    mainWindow,
    generateDemoProject,
    loadProject,
    waitForTelemetry,
  }) => {
    knownBug(
      'BUG-U2-12',
      "the load's autosave flush writes the previous session's light scenes into the loaded file",
      /b\.cap's own light scenes[\s\S]*E2E Red/
    )
    // A: the open show (3 static scenes). B: another show with its own 37 scenes.
    const a = await generateDemoProject({ name: 'a.cap', mutate: (s) => makeStaticScenes(s) })
    const b = await generateDemoProject({ name: 'b.cap' })
    await loadProject(a)
    await saveViaMenu(app, waitForTelemetry, a)
    const bBefore = summarizeCap(b)
    expect(bBefore.lightScenes.length).toBeGreaterThan(10)

    // File > Load Project… → the in-app section dialog → untick Light Scenes → Load.
    await stubOpenDialog(app, b)
    const loadAt = Date.now()
    await clickAppMenu(app, 'File', 'Load Project…')
    const lightBox = loadDialogSection(mainWindow, 'Light Scenes')
    await expect(lightBox).toBeChecked()
    await lightBox.uncheck()
    await loadDialogButton(mainWindow).click()
    await waitForTelemetry(
      (r) => r.event === 'project_load_apply_complete' && r.data?.filePath === b,
      { since: loadAt, timeoutMs: 10_000 }
    )
    // The load ends in flushAutoSave(), which writes the workspace (now b.cap) at once.
    const write = await fileWriteBy(waitForTelemetry, b, loadAt, Date.now() + 5_000)
    test.info().annotations.push({
      type: 'U2-12',
      description: write ? `b.cap written ${write.receivedAtMs - loadAt} ms after Load` : 'b.cap not written',
    })
    expect(summarizeCap(b).lightScenes, "b.cap's own light scenes").toEqual(bBefore.lightScenes)
  })

  // -------------------------------------------------------------------------
  // 5. Save / quit / relaunch / reopen round-trip
  // -------------------------------------------------------------------------
  test('save, quit, relaunch and reopen gives identical scenes, fixtures, patch and output', { tag: '@pr' }, async ({
    launchApp,
    generateDemoProject,
    sandbox,
    artNet,
    waitForTelemetry,
    consoleErrors,
  }) => {
    const source = await generateDemoProject({
      name: 'source.cap',
      artNetHost: artNet.host,
      mutate: (s) => makeStaticScenes(s, 1),
    })
    const saved = path.join(sandbox.projectsDir, 'saved', 'show.cap')
    fs.mkdirSync(path.dirname(saved), { recursive: true })

    // Run 1: load, change something, File > Save Project As… to a new path, quit.
    const run1 = await launchApp()
    await installControlStateTap(run1.app)
    await run1.loadProject(source)
    await run1.setPage('Modulation')
    await run1.mainWindow.getByTitle('Add a new blank light scene').click()
    await expect(lightSceneRows(run1.mainWindow)).toHaveCount(4)
    // The new scene becomes the active one; its output reaches the wire ~100 ms
    // after main has it, so only frames from then on count.
    await expect
      .poll(async () => {
        const s = await lastFullControlState(run1.app)
        return s?.control?.light?.ids?.length === 4 && s.control.light.active === s.control.light.ids[3]
      })
      .toBe(true)
    const frameBefore = await waitForStableFrame(artNet.capture, { timeoutMs: 15_000, sinceMs: performance.now() + 100 })

    await stubSaveDialog(run1.app, saved)
    const saveAt = Date.now()
    await clickAppMenu(run1.app, 'File', 'Save Project As…')
    const saveRecord = await waitForTelemetry(
      (r) => r.event === 'project_save_complete' && r.data?.filePath === saved,
      { since: saveAt, timeoutMs: 10_000 }
    )
    expect(saveRecord.level).toBe('info')
    expect(fs.existsSync(saved.replace(/\.cap$/, '.cfx')), 'sibling .cfx written').toBe(true)
    const stateBefore = await lastFullControlState(run1.app)
    expect(summarizeCap(saved).lightScenes).toHaveLength(4)
    expect((await run1.quitViaUi()).exited).toBe(true)

    // Run 2: same user data, File > Load Project… the saved file, all sections ticked.
    artNet.clear()
    const run2 = await launchApp()
    await installControlStateTap(run2.app)
    await stubOpenDialog(run2.app, saved)
    const loadAt = Date.now()
    await clickAppMenu(run2.app, 'File', 'Load Project…')
    await expect(loadDialogSection(run2.mainWindow, 'Light Scenes')).toBeChecked()
    await loadDialogButton(run2.mainWindow).click()
    await waitForTelemetry((r) => r.event === 'project_load_apply_complete' && r.data?.filePath === saved, {
      since: loadAt,
      timeoutMs: 10_000,
    })
    // Let the reopened state reach main before comparing.
    await expect
      .poll(async () => (await lastFullControlState(run2.app))?.control?.light?.ids?.length ?? 0)
      .toBe(4)
    const stateAfter = await lastFullControlState(run2.app)

    // Operator-level identity: scene list, names, order, active scene, split
    // and modulator structure; the patch and fixture types byte for byte.
    const scenes = (st: any) =>
      st.control.light.ids.map((id: string) => {
        const sc = st.control.light.byId[id]
        return {
          id,
          name: sc.name,
          splits: sc.splitScenes.map((sp: any) => ({ groups: sp.groups, baseParams: sp.baseParams })),
          modulators: sc.modulators.length,
        }
      })
    expect(scenes(stateAfter).map((s: any) => s.name)).toEqual(scenes(stateBefore).map((s: any) => s.name))
    expect(stateAfter.control.light.active).toEqual(stateBefore.control.light.active)
    expect(stateAfter.dmx.universe).toEqual(stateBefore.dmx.universe)
    expect(stateAfter.dmx.fixtureTypes).toEqual(stateBefore.dmx.fixtureTypes)
    expect(stateAfter.dmx.fixtureTypesByID).toEqual(stateBefore.dmx.fixtureTypesByID)
    // Normalisation drift is recorded, not failed: base params the load adds
    // with value 0 (amber/uv/warmWhite) and empty objects it drops.
    const dropZeroDefaults = (xs: any[]) =>
      JSON.parse(JSON.stringify(xs), (_k, v) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== 0 && !(x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length === 0)))
          : v
      )
    expect(dropZeroDefaults(scenes(stateAfter)), 'scene contents modulo zero-valued defaults').toEqual(dropZeroDefaults(scenes(stateBefore)))
    test.info().annotations.push({
      type: 'round-trip-drift',
      description: JSON.stringify(scenes(stateAfter)) === JSON.stringify(scenes(stateBefore)) ? 'none' : 'zero-valued base params added / empty objects dropped on reopen',
    })

    const frameAfter = await waitForStableFrame(artNet.capture, { timeoutMs: 15_000, sinceMs: performance.now() + 100 })
    expect(sameBytes(frameAfter, frameBefore), 'Art-Net universe 1 identical after the round-trip').toBe(true)
    consoleErrors.expectNone()
  })

  // -------------------------------------------------------------------------
  // 6. Quit flush
  // -------------------------------------------------------------------------
  test('quit within 1 s of a change: file autosave on, the change is in the project file', { tag: '@pr' }, async ({
    launchApp,
    generateDemoProject,
    waitForTelemetry,
  }) => {
    const cap = await generateDemoProject({ name: 'show.cap', mutate: (s) => makeStaticScenes(s) })
    const run = await launchApp({ appSettings: { autosaveEnabled: true } })
    await run.loadProject(cap)
    await run.setPage('Modulation')
    await saveViaMenu(run.app, waitForTelemetry, cap)
    expect(summarizeCap(cap).lightScenes).toHaveLength(3)

    const changedAt = Date.now()
    await run.mainWindow.getByTitle('Add a new blank light scene').click()
    await expect(lightSceneRows(run.mainWindow)).toHaveCount(4)
    const quit = await run.quitViaUi()
    const sinceChange = Date.now() - changedAt
    test.info().annotations.push({ type: 'quit-flush', description: `change→exit ${sinceChange} ms, quit ${quit.durationMs} ms` })
    expect(quit.exited).toBe(true)
    // Quit started within 1 s of the change and finished within the 4 s flush budget (+1 s for app.quit).
    expect(quit.durationMs).toBeLessThan(5_000)
    expect(summarizeCap(cap).lightScenes, 'light scenes in the file after quit').toHaveLength(4)
    await waitForTelemetry((r) => r.event === 'quit_save_complete' && r.data?.filePath === cap, {
      since: changedAt,
      timeoutMs: 2_000,
    })
  })

  test('quit within 1 s of a change: file autosave off, the change is restored from the session on relaunch', { tag: '@pr' }, async ({
    launchApp,
    generateDemoProject,
  }) => {
    const cap = await generateDemoProject({ name: 'show.cap', mutate: (s) => makeStaticScenes(s) })
    const run1 = await launchApp({ appSettings: { autosaveEnabled: false } })
    await run1.loadProject(cap)
    await run1.setPage('Modulation')
    await expect(lightSceneRows(run1.mainWindow)).toHaveCount(3)
    await run1.mainWindow.getByTitle('Add a new blank light scene').click()
    await expect(lightSceneRows(run1.mainWindow)).toHaveCount(4)
    const quit = await run1.quitViaUi()
    expect(quit.exited).toBe(true)
    expect(quit.durationMs).toBeLessThan(5_000)
    // Note: the quit flush writes the project file even with File > Autosave
    // off (flushAutoSaveForQuit ignores the setting; documented as a
    // "best-effort final workspace write"). Recorded, not asserted.
    test.info().annotations.push({
      type: 'quit-flush-autosave-off',
      description: `project file has ${summarizeCap(cap).lightScenes.length} light scenes after quit with autosave off`,
    })

    const run2 = await launchApp()
    await run2.setPage('Modulation')
    await expect(lightSceneRows(run2.mainWindow)).toHaveCount(4)
  })
})
