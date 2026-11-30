/**
 * I1 scenario 1: wire correctness of the real engine.
 *
 * The engine (src/main/engine/engine.ts) runs its real 90 Hz loop and Art-Net
 * interval; the project arrives over `new_control_state` like the renderer
 * sends it, and the ArtDmx frames are read back from a loopback capture.
 *
 * Expected bytes come from `calculateDmx` + `finalizeDmxUniverses` for the same
 * state. Scenes are made static (`withStaticScenes`: no LFOs) so the expected
 * frame does not depend on when it is sampled; one test also covers the
 * modulated demo by matching the engine's own published frames.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { keepFakesAcrossTests } from 'test/fakes'
import {
  diffChannels,
  expectedStaticWire,
  expectedWire,
  mark,
  sameBytes,
  sleep,
  startEngineHarness,
  toWire,
  waitForEngineDmx,
  withStaticScenes,
  type EngineHarness,
  type WireFrame,
} from 'test/helpers/engineHarness'
import { DEMO_FIXTURE_IDS } from 'test/fixtures/buildDemoProject'
import type { CleanReduxState } from 'renderer/redux/store'

keepFakesAcrossTests()

/** Art-Net frames a live action may take to reach the wire (after the push). */
const LIVE_ACTION_FRAME_BUDGET = 2
/** Loose wall-clock cap for the same, so a stuck engine fails fast. */
const LIVE_ACTION_MS_BUDGET = 250

const latencies: { action: string; frames: number; ms: number }[] = []

let h: EngineHarness
let base: CleanReduxState

beforeAll(async () => {
  h = await startEngineHarness({ extraCaptures: 1 })
  base = withStaticScenes(h.demoState())
  h.push(base)
  await waitForEngineDmx(h)
})

// Every test starts from the same place: transport playing, static demo on the wire.
afterEach(async () => {
  h.userCommand({ type: 'SetIsPlaying', isPlaying: true })
  h.push(base)
  await h.waitForFrame((f) => sameBytes(f.data, expectedStaticWire(base)[0]), {
    portAddress: 0,
    afterIndex: mark(h.capture),
  })
})

afterAll(async () => {
  // Measured numbers for the I1 report (visible with --silent=false).
  console.info('[I1 latency]', JSON.stringify(latencies))
  // The WLED handles that engine.stop() leaves open are BUG-C9 (engineArtNet.test.ts);
  // dispose() closes them, so nothing else may remain.
  expect(await h.dispose()).toEqual([])
})

/**
 * Push `state`, then wait for the first universe-`portAddress` frame equal to
 * `expected`. Returns that frame and how many frames of that universe arrived
 * after the push up to and including it.
 */
async function pushAndMeasure(
  action: string,
  state: CleanReduxState,
  expected: number[],
  portAddress = 0,
  timeoutMs = 3000
): Promise<{ frame: WireFrame; frames: number; ms: number }> {
  const from = mark(h.capture)
  const pushedAt = h.push(state)
  const frame = await h.waitForFrame((f) => sameBytes(f.data, expected), {
    portAddress,
    afterIndex: from,
    timeoutMs,
  })
  const frames = h.frames(portAddress).filter((f) => f.index > from && f.index <= frame.index).length
  const ms = frame.atMs - pushedAt
  latencies.push({ action, frames, ms: Math.round(ms * 10) / 10 })
  return { frame, frames, ms }
}

/** The next `n` frames of a universe after `afterIndex`. */
async function nextFrames(n: number, afterIndex: number, portAddress = 0): Promise<WireFrame[]> {
  await h.capture.waitForCount(n, {
    match: (p) => {
      const i = h.capture.packets.indexOf(p)
      return i > afterIndex && h.frames(portAddress).some((f) => f.index === i)
    },
    timeoutMs: 3000,
  })
  return h.frames(portAddress).filter((f) => f.index > afterIndex).slice(0, n)
}

describe('engine wire output = calculateDmx + finalizeDmxUniverses', () => {
  it('sends exactly the computed universe for the demo project, frame after frame', async () => {
    const expected = expectedStaticWire(base)[0]
    // Precondition: the demo lights something, so equality is not vacuous.
    expect(expected.filter((v) => v > 0).length).toBeGreaterThan(10)

    const first = await h.waitForFrame((f) => sameBytes(f.data, expected), { portAddress: 0, afterIndex: mark(h.capture) })
    const later = await nextFrames(10, first.index)
    for (const f of later) {
      expect(diffChannels(f.data, expected)).toEqual([])
      expect(f.length).toBe(512)
    }
  })

  it('mirrors the engine’s published DMX frame for frame with the modulated demo scenes', async () => {
    const modulated = h.demoState() // LFOs on: output changes every frame
    const from = mark(h.capture)
    h.push(modulated)
    await sleep(400)
    const frames = h.frames(0).filter((f) => f.index > from).slice(3)
    expect(frames.length).toBeGreaterThan(8)
    // Frames really change (otherwise this is the static test again).
    const distinct = new Set(frames.map((f) => Buffer.from(f.data).toString('hex')))
    expect(distinct.size).toBeGreaterThan(3)
    // Every frame on the wire is one the engine computed (and published). A
    // DMX result is published with the *next* 90 Hz tick, so the newest wire
    // frame may not be published yet: let a few ticks pass first.
    await sleep(40)
    const published = new Set(
      h.realtimeStates().map((rt) => Buffer.from(toWire(rt.dmxOutByUniverse[0] ?? [])).toString('hex'))
    )
    const unknown = frames.filter((f) => !published.has(Buffer.from(f.data).toString('hex')))
    expect(unknown.map((f) => f.index)).toEqual([])
  })
})

describe('live actions reach the wire within the frame budget', () => {
  it('active scene change', async () => {
    const next = structuredClone(base)
    next.control.light.active = 'ex_beat_pulse'
    const expected = expectedStaticWire(next)[0]
    expect(sameBytes(expected, expectedStaticWire(base)[0])).toBe(false)
    const r = await pushAndMeasure('scene', next, expected)
    expect(r.frames).toBeLessThanOrEqual(LIVE_ACTION_FRAME_BUDGET)
    expect(r.ms).toBeLessThan(LIVE_ACTION_MS_BUDGET)
  })

  it('master 1 -> 0.4 -> 1', async () => {
    const dim = structuredClone(base)
    dim.control.master = 0.4
    const expectedDim = expectedStaticWire(dim)[0]
    expect(sameBytes(expectedDim, expectedStaticWire(base)[0])).toBe(false)
    const r1 = await pushAndMeasure('master 0.4', dim, expectedDim)
    expect(r1.frames).toBeLessThanOrEqual(LIVE_ACTION_FRAME_BUDGET)
    expect(r1.ms).toBeLessThan(LIVE_ACTION_MS_BUDGET)

    const r2 = await pushAndMeasure('master 1', base, expectedStaticWire(base)[0])
    expect(r2.frames).toBeLessThanOrEqual(LIVE_ACTION_FRAME_BUDGET)
  })

  it('mixer overwrite on a patched channel', async () => {
    const next = structuredClone(base)
    const overwrites: number[] = []
    overwrites[0] = 1 // ch 1: Wash L red, full
    overwrites[9] = 0.5 // ch 10: Front Wash dimmer, half
    next.mixer.overwritesByUniverse = { 1: overwrites }
    const expected = expectedStaticWire(next)[0]
    expect(expected[0]).toBe(255)
    expect(expected[9]).toBe(128)
    const r = await pushAndMeasure('mixer overwrite', next, expected)
    expect(r.frames).toBeLessThanOrEqual(LIVE_ACTION_FRAME_BUDGET)
    expect(r.ms).toBeLessThan(LIVE_ACTION_MS_BUDGET)

    const r2 = await pushAndMeasure('mixer release', base, expectedStaticWire(base)[0])
    expect(r2.frames).toBeLessThanOrEqual(LIVE_ACTION_FRAME_BUDGET)
  })

  it('blackout on (all zero, stays zero) and off (scene restored)', async () => {
    const on = structuredClone(base)
    on.gui.blackout = true
    const zero = new Array(512).fill(0)
    const r1 = await pushAndMeasure('blackout on', on, zero)
    expect(r1.frames).toBeLessThanOrEqual(LIVE_ACTION_FRAME_BUDGET)
    expect(r1.ms).toBeLessThan(LIVE_ACTION_MS_BUDGET)
    const held = await nextFrames(8, r1.frame.index)
    expect(held.filter((f) => f.data.some((v) => v !== 0)).map((f) => f.index)).toEqual([])

    const r2 = await pushAndMeasure('blackout off', base, expectedStaticWire(base)[0])
    expect(r2.frames).toBeLessThanOrEqual(LIVE_ACTION_FRAME_BUDGET)
    expect(r2.ms).toBeLessThan(LIVE_ACTION_MS_BUDGET)
  })
})

describe('universe addressing', () => {
  it('sends universes 1..3 with Port-Address 0..2 and honours artNetIpByUniverse', async () => {
    const routed = h.extraCaptures[0]
    const multi = structuredClone(base)
    for (const f of multi.dmx.universe) {
      if (f.id === DEMO_FIXTURE_IDS.bar || f.id === DEMO_FIXTURE_IDS.cyc) f.universe = 2
      if (f.id === DEMO_FIXTURE_IDS.fog) f.universe = 3
    }
    multi.control.device.connectionSettings.universeCount = 3
    multi.control.device.connectionSettings.artNetIpByUniverse = { 2: routed.host }
    const expected = expectedStaticWire(multi)
    expect(expected).toHaveLength(3)
    // Each universe lights something distinct, so a mix-up cannot pass.
    expect(expected[1].some((v) => v > 0)).toBe(true)
    expect(sameBytes(expected[0], expected[1])).toBe(false)

    const fromMain = mark(h.capture)
    const fromRouted = mark(routed)
    h.push(multi)
    const u1 = await h.waitForFrame((f) => sameBytes(f.data, expected[0]), { portAddress: 0, afterIndex: fromMain })
    const u3 = await h.waitForFrame((f) => sameBytes(f.data, expected[2]), { portAddress: 2, afterIndex: fromMain })
    const u2 = await h.waitForFrame((f) => sameBytes(f.data, expected[1]), {
      portAddress: 1,
      afterIndex: fromRouted,
      cap: routed,
    })
    for (const f of [u1, u2, u3]) {
      expect(f.net).toBe(0)
      expect(f.subUni).toBe(f.portAddress)
    }
    await sleep(150)
    // Universe 2 goes only to its route; the route gets nothing else.
    expect(h.frames(1).filter((f) => f.index > fromMain)).toEqual([])
    const routedPorts = new Set(h.frames(undefined, routed).filter((f) => f.index > fromRouted).map((f) => f.portAddress))
    expect([...routedPorts]).toEqual([1])
    // All universes of one Art-Net tick share the sequence number.
    const seqs = (pa: number) => new Set(h.frames(pa).filter((f) => f.index > fromMain).map((f) => f.sequence))
    const common = [...seqs(0)].filter((s) => seqs(2).has(s))
    expect(common.length).toBeGreaterThan(3)
  })

  it('maps universe 16 to Port-Address 15 (Net 0, Sub-Net 0, Universe 15)', async () => {
    const wide = structuredClone(base)
    for (const f of wide.dmx.universe) if (f.id === DEMO_FIXTURE_IDS.cyc) f.universe = 16
    wide.control.device.connectionSettings.universeCount = 16
    wide.control.device.connectionSettings.artNetIpByUniverse = {}
    const expected = expectedStaticWire(wide)
    expect(expected).toHaveLength(16)
    const from = mark(h.capture)
    h.push(wide)
    const u16 = await h.waitForFrame((f) => sameBytes(f.data, expected[15]), { portAddress: 15, afterIndex: from })
    expect(u16.subUni).toBe(0x0f)
    expect(u16.net).toBe(0)
    expect(expected[15].some((v) => v > 0)).toBe(true)
    // Every universe 1..16 is on the wire.
    await sleep(100)
    const ports = new Set(h.frames().filter((f) => f.index > from).map((f) => f.portAddress))
    expect([...ports].sort((a, b) => a - b)).toEqual([...Array(16).keys()])
  })
})

describe('transport stopped (frozen time)', () => {
  /** Push the modulated demo and stop the transport; returns the state. */
  async function stopOnModulatedDemo() {
    const modulated = h.demoState()
    h.push(modulated)
    await sleep(50)
    h.userCommand({ type: 'SetIsPlaying', isPlaying: false })
    await sleep(150)
    return modulated
  }

  /**
   * Static scenes, so "the new scene" has one well-defined output. Run with
   * the transport playing first, then stop: the frozen frame is the static
   * scene's frame (verified by the test below).
   */
  async function stopOnStaticBase() {
    await pushAndMeasure('static base (playing)', base, expectedStaticWire(base)[0])
    h.userCommand({ type: 'SetIsPlaying', isPlaying: false })
    await sleep(100)
  }

  it('sends calculateDmx + finalizeDmxUniverses for the frozen time and split states', async () => {
    const modulated = await stopOnModulatedDemo()
    const rt = h.latestRealtime()!
    expect(rt.time.isPlaying).toBe(false)
    const expected = expectedWire(modulated, rt.splitStates, { ...rt.time, dt: 0 })[0]
    const frames = await nextFrames(6, mark(h.capture))
    for (const f of frames) expect(diffChannels(f.data, expected)).toEqual([])
  })

  it('reflects master and blackout while stopped', async () => {
    await stopOnModulatedDemo()
    const rt = h.latestRealtime()!
    expect(rt.time.isPlaying).toBe(false)
    const dim = h.demoState()
    dim.control.master = 0.3
    const expectedDim = expectedWire(dim, rt.splitStates, { ...rt.time, dt: 0 })[0]
    const r = await pushAndMeasure('master 0.3 (stopped)', dim, expectedDim)
    expect(r.frames).toBeLessThanOrEqual(LIVE_ACTION_FRAME_BUDGET)
    const black = structuredClone(dim)
    black.gui.blackout = true
    const r2 = await pushAndMeasure('blackout (stopped)', black, new Array(512).fill(0))
    expect(r2.frames).toBeLessThanOrEqual(LIVE_ACTION_FRAME_BUDGET)
  })

  it('freezes a static scene on its playing frame when the transport stops', async () => {
    await stopOnStaticBase()
    expect(h.latestRealtime()!.time.isPlaying).toBe(false)
    const stillThere = await nextFrames(3, mark(h.capture))
    for (const f of stillThere) expect(diffChannels(f.data, expectedStaticWire(base)[0])).toEqual([])
  })

  it.fails('BUG-I1-01: a scene change while the transport is stopped outputs the new scene', async () => {
    await stopOnStaticBase()
    const next = structuredClone(base)
    next.control.light.active = 'ex_beat_pulse'
    const expected = expectedStaticWire(next)[0]
    // Today the engine keeps the previous scene's split states (outputParams)
    // while stopped, so the new scene's groups get the old scene's colours
    // and the expected frame never arrives.
    const r = await pushAndMeasure('scene (stopped)', next, expected, 0, 1000)
    expect(r.frames).toBeLessThanOrEqual(LIVE_ACTION_FRAME_BUDGET)
  })
})
