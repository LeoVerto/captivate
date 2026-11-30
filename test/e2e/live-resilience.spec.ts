/**
 * E1 / B: live-show resilience. DMX is computed and sent by the main process
 * (ArtNetManager, 44 Hz), so a dead or busy renderer must not interrupt the
 * wire, and a reloaded renderer must not change what the audience sees
 * (BUG-D4). Also measures operator-control latency, click → first changed
 * Art-Net frame (BUG-W4).
 *
 * Findings: docs/testing/findings/E1.md.
 */
import fs from 'node:fs'
import type { ElectronApplication, Page } from 'playwright/test'
import { test, expect, knownBug, type TelemetryRecord } from './fixtures'
import {
  bindKeys,
  controlTapHistory,
  dispatchViaMain,
  frameGaps,
  installControlStateTap,
  lastControlState,
  latencyToChange,
  makeStaticScenes,
  markPrimaryDocument,
  primaryRendererReady,
  median,
  percentile,
  sameBytes,
  diffChannels,
  summarizeCap,
  timedFrames,
  waitForStableFrame,
  type LiveControl,
} from './support/live'
import { blackoutButton, clickMasterLevel, lightSceneRows } from './support/ui'
import type { UdpCapture } from '../helpers/udpCapture'

/** Art-Net continuity: at most one gap over 100 ms, and none over 250 ms. */
const GAP_MS = 100
const HARD_GAP_MS = 250

function expectContinuity(gaps: { maxGapMs: number; stalls: Array<{ gapMs: number }> }, what: string) {
  expect(gaps.stalls.length, `${what}: gaps over ${GAP_MS} ms`).toBeLessThanOrEqual(1)
  expect(gaps.maxGapMs, `${what}: largest gap`).toBeLessThan(HARD_GAP_MS)
}

/** 1-based DMX addresses of every patched channel named "Focus" in a `.cap`. */
function focusChannels(cap: string): number[] {
  const save = JSON.parse(fs.readFileSync(cap, 'utf8'))
  const dmx = save.state.dmx
  const fixtures: any[] = Array.isArray(dmx.universe) ? dmx.universe : Object.values(dmx.universe)
  const out: number[] = []
  for (const f of fixtures) {
    const type = dmx.fixtureTypesByID[f.type]
    type?.channels?.forEach((c: any, i: number) => {
      if (/focus/i.test(`${c.name ?? ''} ${c.type}`)) out.push(f.ch + i)
    })
  }
  return out
}

async function crashRenderer(app: ElectronApplication): Promise<void> {
  await markPrimaryDocument(app)
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find((w) => !w.webContents.getURL().includes('page='))
    win?.webContents.forcefullyCrashRenderer()
  })
}

/** After the reloaded renderer is ready: time for its startup IPC (a state publish, if any) to reach main. */
const RELOAD_SETTLE_MS = 1_500

/**
 * Wait for the reloaded primary renderer to be ready: a new document whose
 * synchronous startup finished (screenshot harness installed, which happens
 * after today's restore + startup publish) and whose React root rendered,
 * then `RELOAD_SETTLE_MS` for its startup IPC to land in main.
 *
 * It deliberately does **not** require an `autosave_restore_*` record or a
 * new `new_control_state` publish: a correct BUG-D4 fix may adopt main's
 * snapshot without restoring the session or publishing (as detached windows
 * do, `index.tsx` `on_control_state`). Both are returned for diagnostics only.
 */
async function waitForRendererReload(
  app: ElectronApplication,
  waitForTelemetry: (m: (r: TelemetryRecord) => boolean, o: { timeoutMs: number; since: number }) => Promise<TelemetryRecord>,
  sinceWallMs: number
): Promise<{ restore: TelemetryRecord | null; firstPublish: LiveControl | null; readyAfterMs: number }> {
  await expect.poll(() => primaryRendererReady(app), { timeout: 30_000, intervals: [100] }).toBe(true)
  const readyAfterMs = Date.now() - sinceWallMs
  await new Promise((r) => setTimeout(r, RELOAD_SETTLE_MS))
  // Telemetry lines trail the renderer; a short grace, and absent is fine.
  const restore = await waitForTelemetry(
    (r) => r.kind === 'diagnostic' && r.source === 'renderer-main' && /^autosave_restore_(complete|failed)$/.test(r.event ?? ''),
    { since: sinceWallMs, timeoutMs: 2_000 }
  ).catch(() => null)
  const firstPublish = (await controlTapHistory(app)).find((s) => s.atMs >= sinceWallMs) ?? null
  return { restore, firstPublish, readyAfterMs }
}

/** Everything the reloaded renderer gave main since `sinceWallMs` (empty when it published nothing). */
async function publishesSince(app: ElectronApplication, sinceWallMs: number): Promise<LiveControl[]> {
  return (await controlTapHistory(app)).filter((s) => s.atMs >= sinceWallMs)
}

function liveSummary(s: LiveControl | null) {
  return s && { master: s.master, scene: s.activeLightName, blackout: s.blackout }
}

/** Load a static-scene project, then set scene 2 (Blue) and master 50 % through the UI. */
async function setUpLiveShow(
  mainWindow: Page,
  app: ElectronApplication,
  artNet: { host: string; capture: UdpCapture },
  generateDemoProject: (o: any) => Promise<string>,
  loadProject: (p: string) => Promise<TelemetryRecord>,
  setPage: (p: any) => Promise<void>
) {
  const cap = await generateDemoProject({ name: 'show.cap', artNetHost: artNet.host, mutate: (s: any) => makeStaticScenes(s) })
  await installControlStateTap(app)
  await loadProject(cap)
  await setPage('Modulation')
  await lightSceneRows(mainWindow).nth(1).click() // beat-quantized: lands on the next beat
  await clickMasterLevel(mainWindow, 0.5)
  await expect.poll(async () => liveSummary(await lastControlState(app)), { timeout: 5_000 }).toMatchObject({
    scene: 'E2E Blue',
    blackout: false,
  })
  await expect.poll(async () => (await lastControlState(app))!.master).toBeLessThan(0.7)
  const live = (await lastControlState(app))!
  expect(live.master).toBeGreaterThan(0.3)
  const frame = await waitForStableFrame(artNet.capture, { timeoutMs: 10_000, sinceMs: performance.now() + 100 })
  return { cap, live, frame }
}

test.describe('B. live-show resilience', () => {
  test.describe.configure({ retries: 0 })
  // -------------------------------------------------------------------------
  // 7. Renderer crash mid-show
  // -------------------------------------------------------------------------
  test.describe('renderer crash, session autosave current', () => {
    // File autosave off: the session (localStorage) autosave then writes every 5 s,
    // so it is current when the crash happens. This is the best case for a reload.
    test.use({ appSettings: { autosaveEnabled: false } })

    test('Art-Net keeps flowing through a renderer crash; it reloads with the same live state', { tag: '@nightly' }, async ({
      app,
      mainWindow,
      artNet,
      generateDemoProject,
      loadProject,
      setPage,
      waitForTelemetry,
      consoleErrors,
    }) => {
      const { cap, live, frame } = await setUpLiveShow(mainWindow, app, artNet, generateDemoProject, loadProject, setPage)
      // A session autosave written after the last change.
      const settledAt = Date.now()
      await waitForTelemetry((r) => r.event === 'autosave_write' && r.data?.filePath === undefined, {
        since: settledAt,
        timeoutMs: 10_000,
      })

      const t0 = performance.now()
      const crashWall = Date.now()
      await crashRenderer(app)
      const { restore, firstPublish, readyAfterMs } = await waitForRendererReload(app, waitForTelemetry, crashWall)
      // Two more seconds on the wire after the reload.
      await new Promise((r) => setTimeout(r, 2_000))
      const gaps = frameGaps(timedFrames(artNet.capture, 0, t0 - 200))
      // Restore status and the first publish are diagnostics: a D4 fix that adopts
      // main's state may skip the session restore and publish nothing.
      test.info().annotations.push({
        type: 'crash-gap',
        description: `max Art-Net gap ${gaps.maxGapMs.toFixed(1)} ms over ${gaps.count} frames; renderer ready ${readyAfterMs} ms after the crash; restore ${
          restore?.data?.restoreStatus ?? 'not logged'
        }; reload published ${firstPublish ? `${firstPublish.atMs - crashWall} ms after the crash` : 'nothing'}`,
      })
      expectContinuity(gaps, 'Art-Net around the crash')
      expect(liveSummary(await lastControlState(app))).toEqual(liveSummary(live))
      const after = await waitForStableFrame(artNet.capture, { timeoutMs: 10_000, sinceMs: performance.now() })
      // Mover focus channels change on any renderer reload (BUG-E1-02, tested below); ignore them here.
      const focus = focusChannels(cap)
      expect(
        diffChannels(frame, after).filter((d) => !focus.includes(d.ch)),
        'universe 1 after the crash vs before (focus channels excluded)'
      ).toEqual([])
      consoleErrors.expectNone({ allow: [/renderer crashed/] })
    })

    test('BUG-D4: a change made just before a renderer crash survives the reload', { tag: '@nightly' }, async ({
      app,
      mainWindow,
      artNet,
      generateDemoProject,
      loadProject,
      setPage,
      waitForTelemetry,
    }) => {
      knownBug(
        'BUG-D4',
        'the reloaded renderer publishes its last session autosave (up to 5 s old) over main',
        /state the reloaded renderer gave main[\s\S]*\+\s+"blackout": false/
      )
      await setUpLiveShow(mainWindow, app, artNet, generateDemoProject, loadProject, setPage)
      // Right after a session autosave write, change the live state, then crash
      // well inside the next 5 s autosave interval.
      const tick = Date.now()
      await waitForTelemetry((r) => r.event === 'autosave_write' && r.data?.filePath === undefined, {
        since: tick,
        timeoutMs: 10_000,
      })
      await blackoutButton(mainWindow).click()
      await clickMasterLevel(mainWindow, 0.2)
      await expect.poll(async () => liveSummary(await lastControlState(app))?.blackout).toBe(true)
      await expect.poll(async () => (await lastControlState(app))!.master).toBeLessThan(0.3)
      const live = (await lastControlState(app))!
      const frame = await waitForStableFrame(artNet.capture, { timeoutMs: 5_000, sinceMs: performance.now() + 100 })
      expect(frame.every((v) => v === 0)).toBe(true)

      const crashWall = Date.now()
      await crashRenderer(app)
      await waitForRendererReload(app, waitForTelemetry, crashWall)
      // Whatever the reloaded renderer published (possibly nothing, if it adopts
      // main's state) must be the pre-crash live state, and so must main's last state.
      const published = (await publishesSince(app, crashWall)).map(liveSummary)
      test.info().annotations.push({ type: 'D4', description: `published after reload: ${JSON.stringify(published)}` })
      expect(published, 'state the reloaded renderer gave main').toEqual(published.map(() => liveSummary(live)))
      expect(liveSummary(await lastControlState(app)), 'main live state after the reload').toEqual(liveSummary(live))
    })

    test('BUG-E1-02: a renderer reload (crash recovery, dev Ctrl+R) does not change DMX output', { tag: '@pr' }, async ({
      app,
      artNet,
      generateDemoProject,
      loadProject,
      waitForTelemetry,
    }) => {
      knownBug(
        'BUG-E1-02',
        'mover Focus channels output 0 after a project load and jump to 128 after a renderer reload',
        /"b": 128,[\s\S]*"ch": 48/
      )
      const cap = await generateDemoProject({ name: 'show.cap', artNetHost: artNet.host, mutate: (s: any) => makeStaticScenes(s) })
      await installControlStateTap(app)
      await loadProject(cap)
      const before = await waitForStableFrame(artNet.capture, { timeoutMs: 10_000, sinceMs: performance.now() })
      const tick = Date.now()
      await waitForTelemetry((r) => r.event === 'autosave_write' && r.data?.filePath === undefined, { since: tick, timeoutMs: 10_000 })
      await markPrimaryDocument(app)
      const reloadWall = Date.now()
      const t0 = performance.now()
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()
          .find((w) => !w.webContents.getURL().includes('page='))
          ?.webContents.reload()
      })
      await waitForRendererReload(app, waitForTelemetry, reloadWall)
      const after = await waitForStableFrame(artNet.capture, { timeoutMs: 10_000, sinceMs: t0 })
      const diff = diffChannels(before, after)
      test.info().annotations.push({
        type: 'E1-02',
        description: `changed channels after reload: ${JSON.stringify(diff)}; focus channels ${JSON.stringify(focusChannels(cap))}`,
      })
      expect(diff).toEqual([])
    })
  })

  test('BUG-D4: with file autosave on (the default), a renderer crash keeps the show running and the project file intact', { tag: '@nightly' }, async ({
    app,
    mainWindow,
    artNet,
    generateDemoProject,
    loadProject,
    setPage,
    waitForTelemetry,
  }) => {
    knownBug(
      'BUG-D4',
      'the session autosave is paused while file autosave runs, so the reload publishes the startup defaults (fresh profile): output stops, and one tick later the defaults are written over the project',
      /live state after the reload[\s\S]*\+\s+"scene": "Moonlight"/
    )
    const { cap, live, frame } = await setUpLiveShow(mainWindow, app, artNet, generateDemoProject, loadProject, setPage)
    // Baseline = the live state as the app itself autosaved it. Right after the
    // setup the file still holds the load-time state (scene Red, written by the
    // load's flush); a working app writes the operator's change on its next
    // tick, and a reloaded renderer that adopted the live state writes the same
    // content again. So compare content only: a fresh renderer rewrites the
    // file (new bytes and mtime) even when nothing changed.
    const readCap = () => {
      try {
        return summarizeCap(cap)
      } catch {
        return null // caught mid-write
      }
    }
    await expect
      .poll(() => readCap()?.activeLight, { timeout: 15_000 + 10_000, message: 'file autosave wrote the live scene before the crash' })
      .toBe(live.activeLightName)
    await new Promise((r) => setTimeout(r, 1_000)) // let that write's telemetry line land before `crashWall`
    const fileBefore = summarizeCap(cap)
    expect(fileBefore.fixtures, 'baseline: patched fixtures').toBe(9)
    expect(fileBefore.lightScenes, 'baseline: static scenes').toEqual(['E2E Red', 'E2E Blue', 'E2E Green'])

    const t0 = performance.now()
    const crashWall = Date.now()
    await crashRenderer(app)
    const { restore, firstPublish } = await waitForRendererReload(app, waitForTelemetry, crashWall)
    test.info().annotations.push({
      type: 'D4',
      description: `restore ${restore?.data?.restoreStatus ?? 'not logged'}; first publish after reload: ${JSON.stringify(liveSummary(firstPublish))}`,
    })
    expect.soft(liveSummary(await lastControlState(app)), 'live state after the reload').toEqual(liveSummary(live))
    await new Promise((r) => setTimeout(r, 1_500))
    const sinceReload = timedFrames(artNet.capture, 0, t0)
    const gaps = frameGaps([...sinceReload, { atMs: performance.now(), data: new Uint8Array() }])
    expect.soft(gaps.maxGapMs, 'Art-Net gap after the reload (an open gap counts up to now)').toBeLessThan(HARD_GAP_MS)
    const last = sinceReload.at(-1)
    // Mover focus channels change on any renderer reload (BUG-E1-02); ignore them here.
    const focus = focusChannels(cap)
    expect.soft(last ? diffChannels(frame, last.data).filter((d) => !focus.includes(d.ch)) : 'no frame since the reload', 'universe 1 unchanged (focus channels excluded)').toEqual([])

    // One file-autosave interval after the reload.
    const write = await waitForTelemetry((r) => r.event === 'autosave_write' && r.data?.filePath === cap, {
      since: crashWall,
      timeoutMs: 30_000,
    }).catch(() => null)
    test.info().annotations.push({
      type: 'D4-file',
      description: write ? `project file written ${write.receivedAtMs - crashWall} ms after the crash: ${JSON.stringify(summarizeCap(cap))}` : 'project file not written',
    })
    expect(summarizeCap(cap), 'project file content').toEqual({
      lightScenes: fileBefore.lightScenes,
      fixtures: 9,
      activeLight: live.activeLightName,
    })
  })

  // -------------------------------------------------------------------------
  // 8. Renderer hang
  // -------------------------------------------------------------------------
  test('Art-Net keeps flowing while the renderer is blocked for 4 s', { tag: '@pr' }, async ({
    app,
    mainWindow,
    artNet,
    generateDemoProject,
    loadProject,
    setPage,
    consoleErrors,
  }) => {
    const { live, frame } = await setUpLiveShow(mainWindow, app, artNet, generateDemoProject, loadProject, setPage)
    const t0 = performance.now()
    const hang = mainWindow.evaluate(() => {
      const end = Date.now() + 4_000
      while (Date.now() < end) {
        // busy: no event loop, no rAF, no IPC
      }
    })
    await hang
    const hangMs = performance.now() - t0
    await new Promise((r) => setTimeout(r, 500))
    const frames = timedFrames(artNet.capture, 0, t0)
    const gaps = frameGaps(frames)
    test.info().annotations.push({
      type: 'hang',
      description: `renderer blocked ${hangMs.toFixed(0)} ms; ${gaps.count} frames, max gap ${gaps.maxGapMs.toFixed(1)} ms, jitter sd ${gaps.jitterSdMs.toFixed(1)} ms`,
    })
    expect(hangMs).toBeGreaterThan(3_900)
    expectContinuity(gaps, 'Art-Net while the renderer is blocked')
    expect(frames.every((f) => sameBytes(f.data, frame)), 'output unchanged while the renderer is blocked').toBe(true)
    expect(liveSummary(await lastControlState(app))).toEqual(liveSummary(live))
    consoleErrors.expectNone()
  })

  // -------------------------------------------------------------------------
  // 9. Blackout / master / scene latency
  // -------------------------------------------------------------------------
  const SAMPLES = 8

  async function center(locator: ReturnType<Page['locator']>) {
    const box = await locator.boundingBox()
    if (!box) throw new Error('not visible')
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, box }
  }

  test('operator latency: blackout, master and scene, click → first changed Art-Net frame', { tag: '@nightly' }, async ({
    app,
    mainWindow,
    artNet,
    generateDemoProject,
    loadProject,
    setPage,
  }) => {
    const cap = await generateDemoProject({
      name: 'show.cap',
      artNetHost: artNet.host,
      mutate: (s: any) => {
        makeStaticScenes(s)
        bindKeys(s, { KeyB: { type: 'toggleBlackout' } })
      },
    })
    await installControlStateTap(app)
    await loadProject(cap)
    await setPage('Modulation')
    const cap1 = artNet.capture
    const results: Record<string, number[]> = { blackoutClick: [], blackoutKey: [], masterClick: [], sceneClick: [] }

    const bo = await center(blackoutButton(mainWindow))
    for (let i = 0; i < SAMPLES; i++) {
      const base = await waitForStableFrame(cap1, { count: 5 })
      const t0 = performance.now()
      await mainWindow.mouse.click(bo.x, bo.y)
      results.blackoutClick.push((await latencyToChange(cap1, t0, base)).latencyMs)
    }
    for (let i = 0; i < SAMPLES; i++) {
      const base = await waitForStableFrame(cap1, { count: 5 })
      const t0 = performance.now()
      await mainWindow.keyboard.press('b')
      results.blackoutKey.push((await latencyToChange(cap1, t0, base)).latencyMs)
    }
    // Leave blackout off (an even number of toggles each).
    expect((await lastControlState(app))?.blackout).toBe(false)

    const master = mainWindow.getByTitle('Master output intensity', { exact: true })
    const mbox = (await master.boundingBox())!
    for (let i = 0; i < SAMPLES; i++) {
      const base = await waitForStableFrame(cap1, { count: 5 })
      const level = i % 2 === 0 ? 0.3 : 0.8
      const t0 = performance.now()
      await mainWindow.mouse.click(mbox.x + mbox.width / 2, mbox.y + mbox.height * (1 - level))
      results.masterClick.push((await latencyToChange(cap1, t0, base)).latencyMs)
    }

    const rows = lightSceneRows(mainWindow)
    for (let i = 0; i < SAMPLES; i++) {
      const base = await waitForStableFrame(cap1, { count: 5 })
      const target = await center(rows.nth(i % 2 === 0 ? 1 : 2))
      const t0 = performance.now()
      await mainWindow.mouse.click(target.x, target.y)
      results.sceneClick.push((await latencyToChange(cap1, t0, base, { timeoutMs: 3_000 })).latencyMs)
    }

    const summary = Object.fromEntries(
      Object.entries(results).map(([k, v]) => [k, { median: median(v), p90: percentile(v, 90), min: Math.min(...v), max: Math.max(...v) }])
    )
    await test.info().attach('latency-ui.json', { body: JSON.stringify({ samples: results, summary }, null, 2), contentType: 'application/json' })
    for (const [k, v] of Object.entries(summary)) {
      test.info().annotations.push({ type: `latency-${k}`, description: `median ${v.median.toFixed(1)} ms, p90 ${v.p90.toFixed(1)} ms` })
    }
    // Sanity budgets (scene clicks are quantized to the next beat by design: ≤ 500 ms at 120 BPM).
    expect(summary.blackoutClick.median).toBeLessThan(100)
    expect(summary.blackoutKey.median).toBeLessThan(100)
    expect(summary.masterClick.median).toBeLessThan(250)
    expect(summary.sceneClick.p90).toBeLessThan(1_000)
  })

  test('BUG-W4: master and scene changes reach the wire as fast as blackout', { tag: '@pr' }, async ({
    app,
    mainWindow,
    artNet,
    generateDemoProject,
    loadProject,
  }) => {
    knownBug(
      'BUG-W4',
      "scenes/* actions miss the immediate publish ('control/' prefix): +64 ms debounce and a frame",
      /(master|scene) latency above blackout/
    )
    // Same entry point for all three: a Redux action dispatched from outside
    // the UI (as MIDI, OSC, remote and detached windows do), no beat quantizing.
    const cap = await generateDemoProject({ name: 'show.cap', artNetHost: artNet.host, mutate: (s: any) => makeStaticScenes(s) })
    await installControlStateTap(app)
    await loadProject(cap)
    const c = artNet.capture
    const results: Record<string, number[]> = { blackout: [], master: [], scene: [] }
    const run = async (key: string, action: (i: number) => { type: string; payload: unknown }) => {
      for (let i = 0; i < SAMPLES; i++) {
        const base = await waitForStableFrame(c, { count: 5 })
        const t0 = performance.now()
        await dispatchViaMain(mainWindow, action(i))
        results[key].push((await latencyToChange(c, t0, base)).latencyMs)
      }
    }
    await run('blackout', (i) => ({ type: 'gui/setBlackout', payload: i % 2 === 0 }))
    await run('master', (i) => ({ type: 'scenes/setMaster', payload: i % 2 === 0 ? 0.3 : 0.8 }))
    await run('scene', (i) => ({
      type: 'scenes/setActiveScene',
      payload: { sceneType: 'light', val: i % 2 === 0 ? 'e2e_blue' : 'e2e_green' },
    }))
    const med = Object.fromEntries(Object.entries(results).map(([k, v]) => [k, median(v)]))
    await test.info().attach('latency-dispatch.json', { body: JSON.stringify({ samples: results, median: med }, null, 2), contentType: 'application/json' })
    test.info().annotations.push({
      type: 'W4',
      description: `median dispatch → wire: blackout ${med.blackout.toFixed(1)} ms, master ${med.master.toFixed(1)} ms, scene ${med.scene.toFixed(1)} ms`,
    })
    // The bug adds >= 64 ms; frame phase alone varies 0-22.7 ms.
    expect.soft(med.master - med.blackout, 'master latency above blackout (ms)').toBeLessThan(40)
    expect.soft(med.scene - med.blackout, 'scene latency above blackout (ms)').toBeLessThan(40)
  })
})
