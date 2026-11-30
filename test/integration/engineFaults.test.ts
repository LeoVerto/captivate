/**
 * I1 scenario 3: fault injection into the running engine (BUG-C1 family).
 *
 * Show rule: a bad fixture, scene or value must not stop the output of
 * everything else. For each fault the test checks, with the real engine and
 * the real Art-Net socket:
 *   - the healthy fixtures keep their correct bytes on the wire and the wire
 *     still follows live changes (master) while the fault is present;
 *   - no uncaught exception / unhandled rejection escapes;
 *   - the realtime-loop-error diagnostic is throttled (BUG-C8).
 *
 * Every test restores the healthy state before it ends, so they are order
 * independent.
 */
import dgram from 'node:dgram'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { keepFakesAcrossTests } from 'test/fakes'
import {
  captureProcessErrors,
  diffChannels,
  expectedStaticWire,
  mark,
  sameBytes,
  sleep,
  spyDiagnostics,
  startEngineHarness,
  waitForEngineDmx,
  withStaticScenes,
  type EngineHarness,
  type WireFrame,
} from 'test/helpers/engineHarness'
import { DEMO_FIXTURE_IDS } from 'test/fixtures/buildDemoProject'
import type { CleanReduxState } from 'renderer/redux/store'
import type { FixtureType } from 'shared/dmxFixtures'

keepFakesAcrossTests()

let h: EngineHarness
let base: CleanReduxState

/** Channel (1-based) where the injected bad fixture is patched; unpatched in the demo. */
const BAD_CH = 200

beforeAll(async () => {
  h = await startEngineHarness({ extraCaptures: 1 })
  base = withStaticScenes(h.demoState())
  h.push(base)
  await waitForEngineDmx(h)
})

afterAll(async () => {
  expect(await h.dispose()).toEqual([])
})

let errors: ReturnType<typeof captureProcessErrors> | null = null
let diag: ReturnType<typeof spyDiagnostics> | null = null

function watch() {
  errors = captureProcessErrors()
  diag = spyDiagnostics()
  return { errors, diag }
}

afterEach(async () => {
  // Back to healthy output for the next test. Keep the error capture until a
  // healthy frame is on the wire: a fault can still throw from a timer that
  // fires between the healthy push and its first frame.
  h.userCommand({ type: 'SetIsPlaying', isPlaying: true })
  h.push(base)
  try {
    await h.waitForFrame((f) => sameBytes(f.data, expectedStaticWire(base)[0]), {
      portAddress: 0,
      afterIndex: mark(h.capture),
    })
    await h.waitForFrame(() => true, { portAddress: 0, afterIndex: mark(h.capture) })
  } finally {
    errors?.restore()
    diag?.restore()
    errors = null
    diag = null
    vi.restoreAllMocks()
  }
})

function withMaster(state: CleanReduxState, master: number) {
  const s = structuredClone(state)
  s.control.master = master
  return s
}

/** Wait for a universe-1 frame that equals `expected` on every channel not in `ignore` (1-based). */
function waitForHealthyFrame(
  expected: number[],
  ignore: ReadonlySet<number> = new Set(),
  timeoutMs = 1500
): Promise<WireFrame> {
  const from = mark(h.capture)
  return h.waitForFrame(
    (f) => diffChannels(f.data, expected).every((d) => ignore.has(d.ch)),
    { portAddress: 0, afterIndex: from, timeoutMs }
  )
}

/**
 * Push `faulty` (at two master levels) and require the healthy part of the
 * output to follow: the expected frame is the one `healthy` (the same state
 * without the fault) produces.
 */
async function expectOutputSurvives(
  faulty: CleanReduxState,
  healthy: CleanReduxState,
  ignore: ReadonlySet<number> = new Set()
) {
  for (const master of [0.7, 0.35]) {
    const expected = expectedStaticWire(withMaster(healthy, master))[0]
    // Not vacuous: the healthy frame at this master differs from the base frame.
    expect(sameBytes(expected, expectedStaticWire(base)[0])).toBe(false)
    h.push(withMaster(faulty, master))
    await waitForHealthyFrame(expected, ignore)
  }
}

function withExtraFixture(state: CleanReduxState, fixture: Record<string, unknown>) {
  const s = structuredClone(state)
  s.dmx.universe.push({
    id: 'i1-bad-fixture',
    name: 'Bad Fixture',
    ch: BAD_CH,
    universe: 1,
    window: { x: { pos: 0.5, width: 0 }, y: { pos: 0.5, width: 0 }, z: { pos: 0.5, width: 0 } },
    groups: ['Wash'],
    ...fixture,
  } as never)
  return s
}

/** A fixture type (cloned from the demo's Generic RGB) whose subfixture points at channel index 9 of 3. */
function withOutOfRangeSubFixture(state: CleanReduxState) {
  const s = structuredClone(state)
  const rgb = Object.values(s.dmx.fixtureTypesByID).find((t) => t.channels.length === 3)! as FixtureType
  const bad: FixtureType = {
    ...structuredClone(rgb),
    id: 'i1-bad-subfixture-type',
    name: 'Bad Subfixture RGB',
    subFixtures: [{ name: 'a', channels: [0, 1, 2, 9], groups: [] }] as never,
  }
  s.dmx.fixtureTypesByID[bad.id] = bad
  s.dmx.fixtureTypes.push(bad.id)
  return withExtraFixture(s, { type: bad.id })
}

const badFixtureChannels = new Set(Array.from({ length: 12 }, (_, i) => BAD_CH + i))

describe('bad fixture data', () => {
  it.fails('BUG-U1-06: a fixture whose type id is missing does not stop output for the other fixtures', async () => {
    watch()
    const faulty = withExtraFixture(base, { type: 'i1-type-does-not-exist' })
    await expectOutputSurvives(faulty, base, badFixtureChannels)
  })

  it.fails('BUG-U1-10: a subfixture channel index out of range does not stop output for the other fixtures', async () => {
    watch()
    await expectOutputSurvives(withOutOfRangeSubFixture(base), base, badFixtureChannels)
  })

  it.fails('BUG-C1: a missing fixture type while playing raises no uncaught exception', async () => {
    const { errors } = watch()
    h.push(withExtraFixture(base, { type: 'i1-type-does-not-exist' }))
    await sleep(300)
    // The loop tick catches it, but the live-output flush (setImmediate) and
    // the WLED manager interval call flatten_fixtures without a try/catch.
    expect(errors.uncaught).toEqual([])
    expect(errors.rejections).toEqual([])
  })

  it.fails('BUG-C1: a missing fixture type while the transport is stopped raises no uncaught exception', async () => {
    const { errors } = watch()
    h.userCommand({ type: 'SetIsPlaying', isPlaying: false })
    await sleep(50)
    h.push(withExtraFixture(base, { type: 'i1-type-does-not-exist' }))
    await sleep(300)
    // Frozen transport: the fast path skips flatten_fixtures, the deferred
    // DMX setImmediate calls calculateDmx with no try/catch.
    expect(errors.uncaught).toEqual([])
  })

  it.fails('BUG-C1: an out-of-range subfixture channel raises no uncaught exception', async () => {
    const { errors } = watch()
    h.push(withOutOfRangeSubFixture(base))
    await sleep(300)
    expect(errors.uncaught).toEqual([])
  })

  it.fails('BUG-C8: a persistent realtime-loop fault logs at most a few diagnostics per second', async () => {
    const { diag } = watch()
    h.push(withExtraFixture(base, { type: 'i1-type-does-not-exist' }))
    await sleep(1000)
    const perSecond = diag.count(/realtime-loop-error/)
    console.info('[I1 C8]', JSON.stringify({ realtimeLoopErrorsPerSecond: perSecond }))
    expect(perSecond).toBeGreaterThan(0) // the fault is reported...
    expect(perSecond).toBeLessThanOrEqual(5) // ...but throttled
  })
})

describe('bad scene data', () => {
  it.fails('BUG-I1-04: a throwing modulator does not freeze DMX for every fixture', async () => {
    watch()
    const faulty = structuredClone(base)
    const scene = faulty.control.light.byId[faulty.control.light.active]!
    scene.modulators = [{ lfo: null, splitModulations: [] } as never]
    await expectOutputSurvives(faulty, base)
  })

  it('NaN params in one split: output keeps running, bytes stay valid, other fixtures unaffected', async () => {
    const { errors } = watch()
    const faulty = structuredClone(base)
    const healthy = structuredClone(base)
    const scene = faulty.control.light.byId[faulty.control.light.active]!
    const healthyScene = healthy.control.light.byId[healthy.control.light.active]!
    // Split 1 drives the movers; poison its colour params.
    scene.splitScenes[1].baseParams.hue = Number.NaN
    scene.splitScenes[1].baseParams.brightness = Number.NaN
    delete healthyScene.splitScenes[1].baseParams.hue
    delete healthyScene.splitScenes[1].baseParams.brightness
    const moverChannels = new Set<number>()
    for (const f of faulty.dmx.universe) {
      if (f.id?.startsWith('demo-mover')) {
        const n = faulty.dmx.fixtureTypesByID[f.type]!.channels.length
        for (let i = 0; i < n; i++) moverChannels.add(f.ch + i)
      }
    }
    // Non-mover fixtures exactly as without the NaNs; the wire keeps following master.
    await expectOutputSurvives(faulty, healthy, moverChannels)
    expect(errors.uncaught).toEqual([])
  })

  it('NaN master: output keeps running and follows the next valid master', async () => {
    const { errors } = watch()
    h.push(withMaster(base, Number.NaN))
    await sleep(150)
    const recovered = expectedStaticWire(withMaster(base, 0.5))[0]
    h.push(withMaster(base, 0.5))
    await waitForHealthyFrame(recovered)
    expect(errors.uncaught).toEqual([])
  })

  /**
   * SAFETY-SPEC SAFE-4 (light channels hold): an invalid master pushed at
   * runtime is ignored and the wire keeps the last valid master (0.4 here). It
   * goes neither to full nor dark. Today effectiveMasterForFixture maps an
   * invalid master to 1: full output. The hold belongs where a master enters
   * state (the renderer's setMaster, the input handlers, and main receiving
   * the control state, tested below); effectiveMasterForFixture and
   * calculateDmx stay stateless.
   */
  async function expectWireHoldsMaster(invalid: CleanReduxState) {
    const held = expectedStaticWire(withMaster(base, 0.4))[0]
    // Not vacuous: the held frame differs from the full and the dark frame.
    expect(sameBytes(held, expectedStaticWire(withMaster(base, 1))[0])).toBe(false)
    expect(sameBytes(held, expectedStaticWire(withMaster(base, 0))[0])).toBe(false)
    h.push(withMaster(base, 0.4))
    await waitForHealthyFrame(held)
    h.push(invalid)
    // Give the invalid state time to reach the engine, then check what is sent.
    await sleep(150)
    const frame = await h.waitForFrame(() => true, { portAddress: 0, afterIndex: mark(h.capture) })
    expect(diffChannels(frame.data, held)).toEqual([])
  }

  it.fails('BUG-S5: a NaN master holds the last valid master on the wire', async () => {
    await expectWireHoldsMaster(withMaster(base, Number.NaN))
  })

  it.fails('BUG-S5: an undefined master holds the last valid master on the wire', async () => {
    const s = structuredClone(base)
    delete (s.control as { master?: number }).master
    await expectWireHoldsMaster(s)
  })

  // SAFETY-SPEC SAFE-4 at main's state entry: a control state that arrives over
  // IPC with an invalid master must not replace main's last valid master. Main
  // hands this state to the remote-control clients and the control bus, so the
  // held value must be in it, not only on the wire. Today main stores the
  // incoming state as is.
  it.fails('BUG-S5: main keeps the last valid master when a control state with an invalid master arrives', async () => {
    const missing = structuredClone(base)
    delete (missing.control as { master?: number }).master
    for (const invalid of [withMaster(base, Number.NaN), missing]) {
      h.push(withMaster(base, 0.4))
      expect(h.engine.getControlStateSnapshot()?.control.master).toBe(0.4)
      h.push(invalid)
      expect(h.engine.getControlStateSnapshot()?.control.master).toBe(0.4)
    }
  })
})

describe('Art-Net send errors', () => {
  /**
   * Make every UDP send to `host` report an error (like ENETUNREACH for an
   * unplugged node). The datagram still goes through the real send path, so
   * the callback fires exactly when a real error would.
   */
  function failSendsTo(host: string) {
    const original = dgram.Socket.prototype.send
    const failed = { count: 0 }
    vi.spyOn(dgram.Socket.prototype, 'send').mockImplementation(function (
      this: dgram.Socket,
      ...args: unknown[]
    ) {
      const address = args.find((a) => typeof a === 'string')
      const cb = args.at(-1)
      if (address === host && typeof cb === 'function') {
        const wrapped = (err: Error | null) => {
          failed.count++
          cb(err ?? Object.assign(new Error(`send ENETUNREACH ${host}:6454`), { code: 'ENETUNREACH' }))
        }
        return (original as (...a: unknown[]) => void).apply(this, [...args.slice(0, -1), wrapped])
      }
      return (original as (...a: unknown[]) => void).apply(this, args)
    } as never)
    return failed
  }

  function routedState(failingHost: string) {
    const s = structuredClone(base)
    for (const f of s.dmx.universe) if (f.id === DEMO_FIXTURE_IDS.cyc) f.universe = 2
    s.control.device.connectionSettings.universeCount = 2
    // Universe 1 goes to the dead node; universe 2 (healthy) to the capture.
    s.control.device.connectionSettings.artNetIpByUniverse = { 1: failingHost }
    return s
  }

  it('a failing target raises no uncaught exception and the healthy universe keeps its bytes', async () => {
    const { errors } = watch()
    const dead = h.extraCaptures[0].host
    failSendsTo(dead)
    const s = routedState(dead)
    const expected = expectedStaticWire(s)[1]
    const from = mark(h.capture)
    h.push(s)
    await h.waitForFrame((f) => sameBytes(f.data, expected), { portAddress: 1, afterIndex: from })
    await sleep(500)
    expect(errors.uncaught).toEqual([])
    const frames = h.frames(1).filter((f) => f.index > from)
    expect(frames.length).toBeGreaterThan(5)
    expect(frames.slice(-5).every((f) => sameBytes(f.data, expected))).toBe(true)
  })

  // Refuted suspicion (see findings, I1-R3): the error callback closes the
  // shared socket, but only after the healthy universe's send of the same
  // tick went out, even though the failing universe is sent first.
  it('a failing target (sent first in each tick) does not make the healthy universe drop frames', async () => {
    watch()
    const dead = h.extraCaptures[0].host
    const failed = failSendsTo(dead)
    h.push(routedState(dead))
    await sleep(200)
    const from = mark(h.capture)
    const t0 = performance.now()
    await sleep(1000)
    const hz = (h.frames(1).filter((f) => f.index > from).length / (performance.now() - t0)) * 1000
    console.info('[I1 send-error]', JSON.stringify({ healthyUniverseHz: +hz.toFixed(1), failedSends: failed.count }))
    expect(failed.count).toBeGreaterThan(10)
    expect(hz).toBeGreaterThan(44 * 0.85)
  })

  // Same mechanism as the broadcast case in engineBroadcast.test.ts, with an
  // ordinary per-node error (an unplugged node on a routed universe).
  it.fails('BUG-C6: a failing target does not recreate the Art-Net socket on every frame', async () => {
    watch()
    const dead = h.extraCaptures[0].host
    failSendsTo(dead)
    const created = vi.spyOn(dgram, 'createSocket')
    h.push(routedState(dead))
    await sleep(1000)
    console.info('[I1 send-error]', JSON.stringify({ socketsCreatedPerSecond: created.mock.calls.length }))
    expect(created.mock.calls.length).toBeLessThanOrEqual(2)
  })
})
