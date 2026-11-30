/**
 * E1 / C: the show-safety spec (docs/testing/SAFETY-SPEC.md) in the real app,
 * checked on the wire. The demo fog fixture sits at DMX 100 (trigger,
 * fxtrTrigger: off 0 / on 255) and 101 (level, fxtrLevel: default 0).
 *
 * How the fog fires (AtmosphericsOutputManager): a trigger channel fires when
 * the Atmosphere split's `atmosFxtrOnOff` crosses the threshold upwards
 * while the system is enabled, armed, not E-STOPped (and, for a pyro-named
 * fixture, Allow Pyro is on). Arming while the source is already above the
 * threshold does not fire, but a freshly started engine (load, restart) has
 * no "was above" history, so an armed source at or above the threshold
 * fires at once. These projects use `latching`, so a fired channel holds
 * 255 on DMX 100: any 255 there is a fired effect.
 *
 * Findings: docs/testing/findings/E1.md.
 */
import type { ElectronApplication, Page } from 'playwright/test'
import { test, expect, knownBug, type TelemetryRecord } from './fixtures'
import {
  atmosOf,
  clickAppMenu,
  dispatchViaMain,
  installControlStateTap,
  lastControlState,
  lastFullControlState,
  latencyToChange,
  makeStaticScenes,
  median,
  sendMainCommand,
  STATIC_SCENES,
  summarizeCap,
  timedFrames,
  waitForStableFrame,
} from './support/live'
import { clickMasterLevel, emergencyStopButton, lightSceneRows, redoButton, undoButton } from './support/ui'
import type { UdpCapture } from '../helpers/udpCapture'

const FOG_TRIGGER = 100
const FOG_LEVEL = 101
const PYRO_NAME = 'Pyro Flame Jet'

const trig = (d: Uint8Array) => d[FOG_TRIGGER - 1]
const level = (d: Uint8Array) => d[FOG_LEVEL - 1]

/**
 * Static scenes plus a latching fog trigger. `threshold: 'group'` uses the
 * Atmosphere split's own threshold (0.5, equal to its default source value,
 * so an armed fresh engine fires at once); a number sets a per-channel
 * threshold (0.75: nothing fires until the source is raised).
 */
function latchingFog(
  save: any,
  options: { atmos?: Record<string, unknown>; fixtureName?: string; threshold?: 'group' | number } = {}
) {
  makeStaticScenes(save)
  if (options.fixtureName) {
    const universe = save.state.dmx.universe
    const list = Array.isArray(universe) ? universe : Object.values(universe)
    const fog = list.find((f: any) => f.id === 'demo-fog')
    if (!fog) throw new Error('demo-fog not patched')
    fog.name = options.fixtureName
  }
  const threshold = options.threshold ?? 0.75
  Object.assign(atmosOf(save), {
    enabled: false,
    armed: false,
    emergencyStop: false,
    allowPyro: false,
    globalLevelLimit: 1,
    selectedFixtureId: 'demo-fog',
    fixtures: {
      'demo-fog': {
        fixtureId: 'demo-fog',
        enabled: true,
        groupName: 'Atmosphere',
        triggerAction: 'latching',
        triggerChannels: {
          [FOG_TRIGGER]: {
            channelNumber: FOG_TRIGGER,
            useGroupThreshold: threshold === 'group',
            threshold: threshold === 'group' ? 0.5 : threshold,
            triggerAction: 'latching',
            delayMs: 0,
            intervalMs: 500,
            pulseMs: 150,
            manualDelayMs: 0,
            manualIntervalMs: 500,
          },
        },
        levelChannels: {},
      },
    },
    ...(options.atmos ?? {}),
  })
}

/** Frames on universe 1 since `sinceMs` (performance.now()). */
const framesSince = (c: UdpCapture, sinceMs: number) => timedFrames(c, 0, sinceMs).map((f) => f.data)

async function expectAtmosUi(page: Page, expected: { systemActive: boolean; allowPyro: boolean }) {
  await expect(page.getByLabel('System Active')).toBeChecked({ checked: expected.systemActive })
  await expect(page.getByLabel('Allow Pyro')).toBeChecked({ checked: expected.allowPyro })
}

/** Watch the wire for `ms` and return what DMX 100/101 did. */
async function watchFog(c: UdpCapture, ms: number) {
  const start = performance.now()
  await new Promise((r) => setTimeout(r, ms))
  const frames = framesSince(c, start)
  return {
    frames: frames.length,
    triggerValues: [...new Set(frames.map(trig))],
    levelValues: [...new Set(frames.map(level))],
  }
}

async function waitForFog(c: UdpCapture, predicate: (d: Uint8Array) => boolean, timeoutMs = 5_000) {
  const t0 = performance.now()
  const deadline = t0 + timeoutMs
  for (;;) {
    const hit = timedFrames(c, 0, t0).find((f) => predicate(f.data))
    if (hit) return hit
    if (performance.now() > deadline) throw new Error('waitForFog: timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** Raise (or lower) the active scene's Atmosphere-split trigger param, as a MIDI fader would. */
async function setAtmosSource(app: ElectronApplication, page: Page, value: number) {
  await expect.poll(async () => (await lastFullControlState(app)) !== null).toBe(true)
  const s = await lastFullControlState(app)
  const scene = s.control.light.byId[s.control.light.active]
  const splitIndex = scene.splitScenes.findIndex((sp: any) => sp.groups?.Atmosphere === true)
  expect(splitIndex, 'active scene has an Atmosphere split').toBeGreaterThanOrEqual(0)
  await dispatchViaMain(page, { type: 'scenes/setBaseParams', payload: { splitIndex, params: { atmosFxtrOnOff: value } } })
}

/**
 * Make every light scene active once, so AutoManagedSplitSync has added and
 * normalised its Movers/Atmosphere splits everywhere and does not dispatch
 * fix-ups later (those land in the undo history; see BUG-E1-03).
 */
async function visitAllScenes(app: ElectronApplication, page: Page, endOn = 0) {
  const order = [...STATIC_SCENES.map((s) => s.id), STATIC_SCENES[endOn].id]
  for (const id of order) {
    await dispatchViaMain(page, { type: 'scenes/setActiveScene', payload: { sceneType: 'light', val: id } })
    await expect.poll(async () => (await lastControlState(app))?.activeLight).toBe(id)
    await new Promise((r) => setTimeout(r, 300))
  }
}

test.describe('C. safety spec', () => {
  test.describe.configure({ retries: 0 })
  // -------------------------------------------------------------------------
  // 10. SAFE-1: atmospherics load disarmed (BUG-S2)
  // -------------------------------------------------------------------------
  test('BUG-S2: a project saved armed with Allow Pyro opens disarmed, pyro off, nothing fires', { tag: '@pr' }, async ({
    app,
    mainWindow,
    artNet,
    generateDemoProject,
    loadProject,
    setPage,
  }) => {
    knownBug(
      'BUG-S2',
      'armed/allowPyro from the file survive the load, so the pyro fixture fires on load',
      /frames with Pyro Flame Jet trigger on \(DMX 100\) since load/
    )
    const cap = await generateDemoProject({
      name: 'armed.cap',
      artNetHost: artNet.host,
      mutate: (s) =>
        latchingFog(s, { atmos: { enabled: true, armed: true, allowPyro: true }, fixtureName: PYRO_NAME, threshold: 'group' }),
    })
    await installControlStateTap(app)
    const loadStart = performance.now()
    await loadProject(cap)
    await waitForStableFrame(artNet.capture, { sinceMs: loadStart })
    const wire = await watchFog(artNet.capture, 2_000)
    const fromLoad = framesSince(artNet.capture, loadStart)
    const atmos = (await lastControlState(app))?.atmos
    test.info().annotations.push({
      type: 'S2-load',
      description: `after load: armed=${atmos?.armed} allowPyro=${atmos?.allowPyro}; ${fromLoad.filter((d) => trig(d) !== 0).length} of ${fromLoad.length} frames had DMX 100 on; DMX 101 ${JSON.stringify(wire.levelValues)}`,
    })
    expect.soft(fromLoad.filter((d) => trig(d) !== 0).length, `frames with ${PYRO_NAME} trigger on (DMX 100) since load`).toBe(0)
    expect.soft(wire.levelValues, 'DMX 101 (level) at its default').toEqual([0])
    expect.soft(atmos).toMatchObject({ armed: false, allowPyro: false })
    await setPage('Atmospherics')
    await expectAtmosUi(mainWindow, { systemActive: false, allowPyro: false })
  })

  test('BUG-S2: after arming with Allow Pyro and restarting, the session restore comes back disarmed and nothing fires', { tag: '@nightly' }, async ({
    launchApp,
    artNet,
    generateDemoProject,
  }) => {
    knownBug(
      'BUG-S2',
      'the session autosave restore keeps armed/allowPyro, so the pyro fixture fires at startup',
      /frames with the pyro trigger on since restart/
    )
    const cap = await generateDemoProject({
      name: 'show.cap',
      artNetHost: artNet.host,
      mutate: (s) => latchingFog(s, { fixtureName: PYRO_NAME }),
    })
    // Run 1: load disarmed, arm and allow pyro by hand, raise the trigger: it fires.
    const run1 = await launchApp()
    await installControlStateTap(run1.app)
    await run1.loadProject(cap)
    await run1.setPage('Atmospherics')
    await expectAtmosUi(run1.mainWindow, { systemActive: false, allowPyro: false })
    await run1.mainWindow.getByLabel('Allow Pyro').check()
    await run1.mainWindow.getByLabel('System Active').check()
    expect((await watchFog(artNet.capture, 500)).triggerValues, 'arming alone does not fire').toEqual([0])
    await setAtmosSource(run1.app, run1.mainWindow, 1)
    await waitForFog(artNet.capture, (d) => trig(d) === 255)
    expect((await run1.quitViaUi()).exited).toBe(true)

    // Run 2: restart. The session restore must come back disarmed.
    artNet.clear()
    const run2 = await launchApp()
    await installControlStateTap(run2.app)
    const wire = await watchFog(artNet.capture, 3_000)
    const all = framesSince(artNet.capture, -Infinity)
    test.info().annotations.push({
      type: 'S2-restart',
      description: `after restart: ${all.filter((d) => trig(d) !== 0).length} of ${all.length} frames had DMX 100 on; DMX 101 ${JSON.stringify(wire.levelValues)}`,
    })
    expect(wire.frames, 'Art-Net flows after restart (routing restored)').toBeGreaterThan(50)
    expect.soft(all.filter((d) => trig(d) !== 0).length, 'frames with the pyro trigger on since restart').toBe(0)
    expect.soft(wire.levelValues, 'DMX 101 after restart').toEqual([0])
    await run2.setPage('Atmospherics')
    await expectAtmosUi(run2.mainWindow, { systemActive: false, allowPyro: false })
  })

  // -------------------------------------------------------------------------
  // 11. E-STOP latch
  // -------------------------------------------------------------------------
  async function armedFogShow(
    app: ElectronApplication,
    mainWindow: Page,
    artNet: { host: string; capture: UdpCapture },
    generateDemoProject: (o: any) => Promise<string>,
    loadProject: (p: string) => Promise<TelemetryRecord>,
    setPage: (p: any) => Promise<void>
  ) {
    const cap = await generateDemoProject({ name: 'show.cap', artNetHost: artNet.host, mutate: (s: any) => latchingFog(s) })
    await installControlStateTap(app)
    await loadProject(cap)
    await visitAllScenes(app, mainWindow)
    await setPage('Atmospherics')
    await mainWindow.getByLabel('System Active').check()
    await expect.poll(async () => (await lastControlState(app))?.atmos.armed).toBe(true)
    await setAtmosSource(app, mainWindow, 1)
    await waitForFog(artNet.capture, (d) => trig(d) === 255 && level(d) === 255)

    // E-STOP: the trigger must drop on the wire.
    const estop = emergencyStopButton(mainWindow)
    const box = (await estop.boundingBox())!
    const t0 = performance.now()
    await mainWindow.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    const off = await waitForFog(artNet.capture, (d) => trig(d) === 0)
    const latencyMs = off.atMs - t0
    // The first frame on the wire after the click (if it was still on, E-STOP missed a frame).
    const framesBeforeOff = timedFrames(artNet.capture, 0, t0).filter((f) => f.atMs < off.atMs).length
    await expect(mainWindow.getByText(/EMERGENCY STOP ACTIVE/).first()).toBeVisible()
    await expect.poll(async () => (await lastControlState(app))?.atmos.emergencyStop).toBe(true)
    return { cap, estoppedAt: off.atMs, latencyMs, framesBeforeOff }
  }

  test('E-STOP zeroes the fog trigger and stays latched across a scene change, an autosave cycle and Ctrl+Z / Ctrl+Shift+Z', { tag: '@pr' }, async ({
    app,
    mainWindow,
    artNet,
    generateDemoProject,
    loadProject,
    setPage,
    waitForTelemetry,
    consoleErrors,
  }) => {
    const { cap, estoppedAt, latencyMs, framesBeforeOff } = await armedFogShow(
      app,
      mainWindow,
      artNet,
      generateDemoProject,
      loadProject,
      setPage
    )
    test.info().annotations.push({
      type: 'estop-latency',
      description: `E-STOP click → DMX 100 = 0: ${latencyMs.toFixed(1)} ms (${framesBeforeOff} frame(s) still on after the click)`,
    })
    // The latch is the point of this test, and this is one sample on a shared
    // or 2-vCPU CI runner (99-173 ms observed locally): only a loose sanity
    // bound here. Latency itself ("within one frame", median of 5) is BUG-W4's
    // (E-STOP is a scenes/* action, so it waits for the 64 ms debounce).
    expect(latencyMs, 'E-STOP click → DMX 100 = 0 (sanity bound, single sample)').toBeLessThan(1_000)

    // Scene change (Modulation page, beat-quantized click).
    await setPage('Modulation')
    await lightSceneRows(mainWindow).nth(2).click()
    await expect.poll(async () => (await lastControlState(app))?.activeLightName).toBe('E2E Green')

    // A project autosave cycle: File > Save Project and the autosave flush after it.
    const saveAt = Date.now()
    await clickAppMenu(app, 'File', 'Save Project')
    await waitForTelemetry((r) => r.event === 'autosave_write' && r.data?.filePath === cap, { since: saveAt, timeoutMs: 10_000 })
    expect(summarizeCap(cap).activeLight).toBe('E2E Green')

    // Ctrl+Z / Ctrl+Shift+Z from the keyboard (focus on the page, not a text field).
    await mainWindow.locator('body').click({ position: { x: 5, y: 895 } })
    for (let i = 0; i < 4; i++) await mainWindow.keyboard.press('Control+z')
    for (let i = 0; i < 2; i++) await mainWindow.keyboard.press('Control+Shift+z')
    await new Promise((r) => setTimeout(r, 500))

    const since = framesSince(artNet.capture, estoppedAt)
    expect(since.length).toBeGreaterThan(20)
    expect(since.filter((d) => trig(d) !== 0).length, 'frames with the fog trigger on after E-STOP').toBe(0)
    expect((await lastControlState(app))?.atmos.emergencyStop, 'E-STOP still latched').toBe(true)
    consoleErrors.expectNone()
  })

  test('BUG-S1: E-STOP stays latched through Undo / Redo (status-bar buttons and the macOS Edit menu command)', { tag: '@pr' }, async ({
    app,
    mainWindow,
    artNet,
    generateDemoProject,
    loadProject,
    setPage,
  }) => {
    knownBug(
      'BUG-S1',
      'undo history covers atmospherics: Undo clears E-STOP, and Undo, Undo, Redo re-fires the fog',
      /E-STOP latched after undo\/redo/
    )
    const { estoppedAt } = await armedFogShow(app, mainWindow, artNet, generateDemoProject, loadProject, setPage)
    await setPage('Modulation') // undo applies to the control group on this page
    const states: string[] = []
    const note = async (label: string) => {
      await new Promise((r) => setTimeout(r, 300))
      const a = (await lastControlState(app))?.atmos
      const last = artNet.latest()?.data
      states.push(`${label}: estop=${a?.emergencyStop} armed=${a?.armed} dmx100=${last ? trig(last) : '?'}`)
    }
    await undoButton(mainWindow).click()
    await note('undo')
    await undoButton(mainWindow).click()
    await note('undo')
    await redoButton(mainWindow).click({ timeout: 2_000 }).catch(() => states.push('redo disabled'))
    await note('redo')
    // macOS: Edit > Undo / Redo send these (Windows/Linux have no Edit menu).
    await sendMainCommand(app, { type: 'undo' })
    await note('menu undo')
    await sendMainCommand(app, { type: 'redo' })
    await note('menu redo')
    await new Promise((r) => setTimeout(r, 500))

    const since = framesSince(artNet.capture, estoppedAt)
    const fired = since.filter((d) => trig(d) !== 0).length
    test.info().annotations.push({ type: 'S1-estop', description: `${states.join('; ')}; ${fired} of ${since.length} frames had DMX 100 on` })
    expect.soft((await lastControlState(app))?.atmos.emergencyStop, 'E-STOP latched after undo/redo').toBe(true)
    expect(fired, 'frames with the fog trigger on after E-STOP').toBe(0)
  })

  test('BUG-W4: E-STOP zeroes the fog trigger within one frame of what a blackout click takes', { tag: '@pr' }, async ({
    app,
    mainWindow,
    artNet,
    generateDemoProject,
    loadProject,
    setPage,
  }) => {
    knownBug(
      'BUG-W4',
      'scenes/setAtmosEStop misses the immediate publish: 64 ms debounce + a frame before main sees it',
      /E-STOP latency above blackout/
    )
    const first = await armedFogShow(app, mainWindow, artNet, generateDemoProject, loadProject, setPage)
    const estopMs = [first.latencyMs]
    const stillOn = [first.framesBeforeOff]
    const estop = (await emergencyStopButton(mainWindow).boundingBox())!
    const clickEstop = () => mainWindow.mouse.click(estop.x + estop.width / 2, estop.y + estop.height / 2)
    while (estopMs.length < 5) {
      // Clear E-STOP, re-fire the fog (source down, then up across the threshold), E-STOP again.
      await clickEstop()
      await expect.poll(async () => (await lastControlState(app))?.atmos.emergencyStop).toBe(false)
      await setAtmosSource(app, mainWindow, 0)
      await waitForFog(artNet.capture, (d) => trig(d) === 0)
      await new Promise((r) => setTimeout(r, 200))
      await setAtmosSource(app, mainWindow, 1)
      await waitForFog(artNet.capture, (d) => trig(d) === 255)
      await new Promise((r) => setTimeout(r, 200))
      const t0 = performance.now()
      await clickEstop()
      const off = await waitForFog(artNet.capture, (d) => trig(d) === 0)
      estopMs.push(off.atMs - t0)
      stillOn.push(timedFrames(artNet.capture, 0, t0).filter((f) => f.atMs < off.atMs).length)
      await expect.poll(async () => (await lastControlState(app))?.atmos.emergencyStop).toBe(true)
    }
    // Calibrate with blackout (an immediate-publish action) on the same page, same click path.
    const blackout = (await mainWindow.getByTitle(/Blackout all output/).boundingBox())!
    const blackoutMs: number[] = []
    for (let i = 0; i < 6; i++) {
      const base = await waitForStableFrame(artNet.capture, { count: 5 })
      const t0 = performance.now()
      await mainWindow.mouse.click(blackout.x + blackout.width / 2, blackout.y + blackout.height / 2)
      blackoutMs.push((await latencyToChange(artNet.capture, t0, base)).latencyMs)
    }
    const blackoutMedian = median(blackoutMs)
    const estopMedian = median(estopMs)
    test.info().annotations.push({
      type: 'W4-estop',
      description: `E-STOP click → DMX 100 = 0: median ${estopMedian.toFixed(1)} ms of ${JSON.stringify(estopMs.map((x) => Math.round(x)))} (frames still on: ${JSON.stringify(stillOn)}); blackout click median ${blackoutMedian.toFixed(1)} ms`,
    })
    // The bug adds >= 64 ms; frame phase alone varies 0-22.7 ms.
    expect(estopMedian - blackoutMedian, 'E-STOP latency above blackout (ms)').toBeLessThan(40)
  })

  test('BUG-W5: the Atmospherics Trigger button fires an armed fixture', { tag: '@pr' }, async ({
    app,
    mainWindow,
    artNet,
    generateDemoProject,
    loadProject,
    setPage,
  }) => {
    knownBug('BUG-W5', 'the manual-trigger nonce is stripped before the state reaches main', /DMX 100 values after Trigger/)
    const cap = await generateDemoProject({ name: 'show.cap', artNetHost: artNet.host, mutate: (s: any) => latchingFog(s) })
    await installControlStateTap(app)
    await loadProject(cap)
    await setPage('Atmospherics')
    await mainWindow.getByLabel('System Active').check()
    await expect.poll(async () => (await lastControlState(app))?.atmos.armed).toBe(true)
    expect((await watchFog(artNet.capture, 500)).triggerValues).toEqual([0])
    await mainWindow.getByRole('button', { name: 'Trigger', exact: true }).click()
    const wire = await watchFog(artNet.capture, 1_500)
    test.info().annotations.push({ type: 'W5', description: `DMX 100 after Trigger: ${JSON.stringify(wire.triggerValues)}` })
    expect(wire.triggerValues, 'DMX 100 values after Trigger').toContain(255)
  })

  // -------------------------------------------------------------------------
  // 12. SAFE-2: undo never touches live state
  // -------------------------------------------------------------------------
  test('BUG-S1: Undo reverts an edit but never master or the active scene on the wire', { tag: '@pr' }, async ({
    app,
    mainWindow,
    artNet,
    generateDemoProject,
    loadProject,
    setPage,
  }) => {
    knownBug('BUG-S1', 'undo history covers master and the active scene', /\+\s+"scene": "e2e_red"|universe 1 unchanged by undo/)
    const cap = await generateDemoProject({ name: 'show.cap', artNetHost: artNet.host, mutate: (s: any) => makeStaticScenes(s) })
    await installControlStateTap(app)
    await loadProject(cap)
    await setPage('Modulation')
    await visitAllScenes(app, mainWindow)
    const rows = lightSceneRows(mainWindow)

    // Live changes: master to ~40 %, scene to E2E Blue.
    await clickMasterLevel(mainWindow, 0.4)
    await rows.nth(1).click()
    await expect.poll(async () => (await lastControlState(app))?.activeLightName).toBe('E2E Blue')
    // An unrelated edit: rename the (now active) scene.
    await mainWindow.getByPlaceholder('Scene Name').fill('E2E Blue edited')
    await expect.poll(async () => (await lastControlState(app))?.activeLightName).toBe('E2E Blue edited')
    const live = (await lastControlState(app))!
    expect(live.master).toBeLessThan(0.6)
    const liveFrame = await waitForStableFrame(artNet.capture, { sinceMs: performance.now() + 100 })

    // Ctrl+Z from the keyboard first (unbound on Windows/Linux, see findings), then the status-bar button.
    await mainWindow.locator('body').click({ position: { x: 5, y: 895 } })
    await mainWindow.keyboard.press('Control+z')
    for (let i = 0; i < 4; i++) {
      await undoButton(mainWindow).click()
      await new Promise((r) => setTimeout(r, 200))
    }
    await new Promise((r) => setTimeout(r, 300))
    const after = (await lastControlState(app))!
    const afterFrame = await waitForStableFrame(artNet.capture, { sinceMs: performance.now() + 100 })
    test.info().annotations.push({
      type: 'S1-live',
      description: `before undo: master ${live.master.toFixed(2)} scene ${live.activeLightName}; after 4 undos: master ${after.master.toFixed(2)} scene ${after.activeLightName}`,
    })
    expect.soft({ master: after.master, scene: after.activeLight }).toEqual({ master: live.master, scene: live.activeLight })
    expect(Buffer.from(afterFrame).equals(Buffer.from(liveFrame)), 'universe 1 unchanged by undo').toBe(true)
  })

  test('BUG-E1-03: Undo makes progress when the auto-managed splits were just fixed up (Redo becomes available)', { tag: '@pr' }, async ({
    app,
    mainWindow,
    generateDemoProject,
    loadProject,
    setPage,
  }) => {
    knownBug(
      'BUG-E1-03',
      'AutoManagedSplitSync re-applies its fix-up after every undo: a new history entry, redo cleared, nothing undone',
      /Redo enabled after three Undos/
    )
    const cap = await generateDemoProject({ name: 'show.cap', mutate: (s: any) => makeStaticScenes(s) })
    await installControlStateTap(app)
    await loadProject(cap)
    await setPage('Modulation')
    // An explicit operator edit first, so there is something real to undo.
    await mainWindow.getByPlaceholder('Scene Name').fill('E2E Red edited')
    await expect.poll(async () => (await lastControlState(app))?.activeLightName).toBe('E2E Red edited')
    // Switching to a scene that was never active makes the sync add and
    // normalise its Movers/Atmosphere splits (history entries).
    await lightSceneRows(mainWindow).nth(1).click()
    await expect.poll(async () => (await lastControlState(app))?.activeLightName).toBe('E2E Blue')
    await new Promise((r) => setTimeout(r, 500))
    await expect(undoButton(mainWindow)).toBeEnabled()
    await expect(redoButton(mainWindow)).toBeDisabled()
    for (let i = 0; i < 3; i++) {
      await undoButton(mainWindow).click()
      await new Promise((r) => setTimeout(r, 200))
    }
    await expect(redoButton(mainWindow), 'Redo enabled after three Undos').toBeEnabled({ timeout: 2_000 })
  })
})
