/**
 * I1 scenario 6: state churn. The renderer may publish `new_control_state`
 * many times per second (every action, autosave, MIDI CC sweeps). Under a
 * burst of random scene and master changes (seeded) the wire must stay
 * well-formed, show only frames that belong to one of the pushed states (no
 * torn frames), end on the last state, and memory must not grow per update.
 */
import v8 from 'node:v8'
import vm from 'node:vm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { keepFakesAcrossTests } from 'test/fakes'
import { mulberry32 } from 'test/helpers/determinism'
import {
  expectedStaticWire,
  expectedWire,
  PLAYING_TIME,
  staticSplitStates,
  mark,
  sameBytes,
  sleep,
  startEngineHarness,
  waitForEngineDmx,
  withStaticScenes,
  type EngineHarness,
} from 'test/helpers/engineHarness'
import type { CleanReduxState } from 'renderer/redux/store'

keepFakesAcrossTests()

const UPDATES = 200

let h: EngineHarness
let base: CleanReduxState

beforeAll(async () => {
  h = await startEngineHarness()
  base = withStaticScenes(h.demoState())
  h.push(base)
  await waitForEngineDmx(h)
})

// Each test starts from the base frame (the others leave a random state on the wire).
beforeEach(async () => {
  h.push(base)
  await h.waitForFrame((f) => sameBytes(f.data, expectedStaticWire(base)[0]), {
    portAddress: 0,
    afterIndex: mark(h.capture),
  })
})

afterAll(async () => {
  expect(await h.dispose()).toEqual([])
})

/**
 * Scenes whose static frame does not depend on time: no strobe, randomizer or
 * chase gating (those flicker by design, so "the" expected frame of such a
 * state is not unique).
 */
function timeInvariantSceneIds(state: CleanReduxState): string[] {
  return state.control.light.ids.filter((id) => {
    const s = structuredClone(state)
    s.control.light.active = id
    const splits = staticSplitStates(s)
    if (splits.some((sp) => (sp.outputParams.randomize ?? 0) > 0 || (sp.outputParams.chase ?? 0) > 0)) return false
    const frame = (beats: number) =>
      Buffer.from(expectedWire(s, splits, { ...PLAYING_TIME, beats, phase: beats % 4 })[0]).toString('hex')
    const f0 = frame(0)
    return [0.13, 0.5, 1.37, 2.71, 3.9].every((b) => frame(b) === f0)
  })
}

let sceneIds: string[] = []

function randomStates(seed: number, n: number): CleanReduxState[] {
  const rng = mulberry32(seed)
  if (sceneIds.length === 0) sceneIds = timeInvariantSceneIds(base)
  const ids = sceneIds
  const out: CleanReduxState[] = []
  for (let i = 0; i < n; i++) {
    const s = structuredClone(base)
    s.control.light.active = ids[Math.floor(rng() * ids.length)]
    s.control.master = Math.round(rng() * 100) / 100
    out.push(s)
  }
  return out
}

/** Push `states` a few per event-loop turn, so the engine's loop interleaves with the burst. */
async function churn(states: CleanReduxState[]) {
  for (let i = 0; i < states.length; i++) {
    h.push(states[i])
    if (i % 4 === 3) await sleep(1)
  }
}

function getGc(): () => void {
  v8.setFlagsFromString('--expose-gc')
  return vm.runInNewContext('gc') as () => void
}

describe('new_control_state churn', () => {
  it(`${UPDATES} random scene/master updates: well-formed, never torn, last state wins`, async () => {
    const states = randomStates(1234, UPDATES)
    expect(sceneIds.length).toBeGreaterThan(5) // enough distinct scenes to churn through
    const allowed = new Set(
      [base, ...states].map((s) => Buffer.from(expectedStaticWire(s)[0]).toString('hex'))
    )
    const from = mark(h.capture)
    const t0 = performance.now()
    await churn(states)
    const churnMs = performance.now() - t0
    const last = expectedStaticWire(states.at(-1)!)[0]
    const settled = await h.waitForFrame((f) => sameBytes(f.data, last), {
      portAddress: 0,
      afterIndex: from,
    })
    await sleep(250)

    const frames = h.frames(0).filter((f) => f.index > from)
    console.info('[I1 churn]', JSON.stringify({ updates: UPDATES, churnMs: Math.round(churnMs), framesDuringAndAfter: frames.length }))
    for (const f of frames) {
      expect(f.length).toBe(512)
      expect(f.data).toHaveLength(512)
    }
    // Sequence keeps incrementing through the burst.
    const seqs = frames.map((f) => f.sequence)
    const breaks = seqs.slice(1).filter((s, i) => s !== (seqs[i] >= 255 ? 1 : seqs[i] + 1))
    expect(breaks).toEqual([])
    // Every frame is the complete frame of one pushed state.
    const torn = frames.filter((f) => !allowed.has(Buffer.from(f.data).toString('hex')))
    expect(torn.map((f) => f.index)).toEqual([])
    // Last state wins, and stays.
    const after = frames.filter((f) => f.index > settled.index)
    expect(after.length).toBeGreaterThan(5)
    expect(after.filter((f) => !sameBytes(f.data, last)).map((f) => f.index)).toEqual([])
    expect(h.latestRealtime()!.time.isPlaying).toBe(true)
  })

  it('heap does not grow with the number of updates', async () => {
    const gc = getGc()
    const sample = async (seed: number) => {
      await churn(randomStates(seed, UPDATES))
      await sleep(100)
      // The fake renderer records every send (and its vi.fn every call); drop those.
      h.renderer.clearSent()
      h.renderer.send.mockClear()
      h.capture.clear()
      gc()
      gc()
      return process.memoryUsage().heapUsed
    }
    const heaps: number[] = []
    for (let round = 0; round < 5; round++) heaps.push(await sample(100 + round))
    const mb = heaps.map((b) => +(b / 1024 / 1024).toFixed(1))
    console.info('[I1 heap MB after each 200-update round]', JSON.stringify(mb))
    // Warm-up in round 0; after that a leak of even ~10 KB per update would
    // add ~2 MB per round.
    expect(heaps[4] - heaps[1]).toBeLessThan(8 * 1024 * 1024)
  })

  it.fails('BUG-I1-02: repeated new_control_state does not pile up listeners on the renderer', () => {
    // ipcHandler addRenderer(): `sender.once('destroyed', ...)` on every
    // new_control_state / dispatch_to_main, never removed while the window lives.
    const before = h.renderer.listenerCount('destroyed')
    for (const s of randomStates(7, 50)) h.push(s)
    const added = h.renderer.listenerCount('destroyed') - before
    console.info('[I1 listeners]', JSON.stringify({ destroyedListenersAddedBy50Pushes: added, total: h.renderer.listenerCount('destroyed') }))
    expect(added).toBe(0)
  })
})
