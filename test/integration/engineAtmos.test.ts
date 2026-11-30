/**
 * U9: atmospherics in the real engine's output pipeline, read back from the
 * Art-Net wire.
 *
 * Intended behaviour (SAFETY-SPEC, "General output invariants" and SAFE-4):
 *   - blackout forces every byte of every universe to 0, after all
 *     post-processing, atmospherics channels included;
 *   - the atmospherics interlocks (E-STOP, armed) are enforced on every frame,
 *     whatever the transport is doing. A stopped transport freezes the light
 *     scene; it does not suspend the safety logic. In particular E-STOP
 *     unlatches a latched trigger, and a trigger the manager did not act on is
 *     never queued to fire later.
 *
 * The demo fog machine is patched at channel 100 (trigger, off 0 / on 255) and
 * 101 (volume) of universe 1.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { keepFakesAcrossTests } from 'test/fakes'
import {
  mark,
  sleep,
  startEngineHarness,
  waitForEngineDmx,
  withStaticScenes,
  type EngineHarness,
  type WireFrame,
} from 'test/helpers/engineHarness'
import { waitUntil } from 'test/helpers/timing'
import { DEMO_FIXTURE_IDS } from 'test/fixtures/buildDemoProject'
import { normAtmosSettings, type AtmosSettings } from 'shared/atmospherics'
import type { CleanReduxState } from 'renderer/redux/store'

keepFakesAcrossTests()

const FOG = DEMO_FIXTURE_IDS.fog
const FOG_TRIGGER = 100

let h: EngineHarness
let base: CleanReduxState
/** Manual-trigger nonce; only ever increases, so every bump is a new trigger. */
let nonce = 0

beforeAll(async () => {
  h = await startEngineHarness()
  base = withStaticScenes(h.demoState())
  h.push(base)
  await waitForEngineDmx(h)
})

afterEach(async () => {
  // Back to playing and disarmed: a blocked frame resets every trigger runtime.
  h.userCommand({ type: 'SetIsPlaying', isPlaying: true })
  h.push(withAtmos(base, { enabled: true, armed: false }))
  await waitUntil(() => h.latestRealtime()?.time.isPlaying === true, { label: 'transport playing' })
  await sleep(100)
  h.push(base)
})

afterAll(async () => {
  expect(await h.dispose()).toEqual([])
})

/**
 * `state` with atmospherics settings applied. The fog's trigger channel is
 * driven only by manual triggers: it is `action` (latching or momentary), and
 * its own threshold of 1 is never reached by the split source.
 */
function withAtmos(
  state: CleanReduxState,
  atmos: Partial<Omit<AtmosSettings, 'fixtures'>>,
  action: 'latching' | 'momentary' = 'latching'
): CleanReduxState {
  const s = structuredClone(state)
  s.control.device.connectionSettings.atmos = {
    ...normAtmosSettings({
      fixtures: {
        [FOG]: {
          fixtureId: FOG,
          enabled: true,
          threshold: 0,
          triggerChannels: {
            [FOG_TRIGGER]: {
              channelNumber: FOG_TRIGGER,
              useGroupThreshold: false,
              threshold: 1,
              triggerAction: action,
              delayMs: 0,
              intervalMs: 500,
              pulseMs: 150,
              manualDelayMs: 0,
              manualIntervalMs: 500,
            },
          },
        },
      },
    }),
    ...atmos,
  }
  s.gui.atmosManualTriggerNonceByFixtureId = { [FOG]: nonce }
  return s
}

function withManualTrigger(state: CleanReduxState): CleanReduxState {
  const s = structuredClone(state)
  nonce += 1
  s.gui.atmosManualTriggerNonceByFixtureId = { [FOG]: nonce }
  return s
}

const trigger = (f: WireFrame) => f.data[FOG_TRIGGER - 1]!

/** Universe-1 frames that arrive within `ms` from now. */
async function framesFor(ms: number): Promise<WireFrame[]> {
  const from = mark(h.capture)
  await sleep(ms)
  return h.frames(0).filter((f) => f.index > from)
}

async function setPlaying(isPlaying: boolean) {
  h.userCommand({ type: 'SetIsPlaying', isPlaying })
  await waitUntil(() => h.latestRealtime()?.time.isPlaying === isPlaying, {
    label: `transport ${isPlaying ? 'playing' : 'stopped'}`,
  })
}

/** Armed and playing, latch the fog on with a manual trigger; resolves once it is on the wire. */
async function latchFogOn(): Promise<CleanReduxState> {
  const armed = withAtmos(base, { enabled: true, armed: true })
  h.push(armed)
  // Sanity: armed alone does not fire the trigger.
  const idle = await framesFor(100)
  expect(idle.length).toBeGreaterThan(0)
  expect(idle.map(trigger).filter((v) => v !== 0)).toEqual([])
  const latched = withManualTrigger(armed)
  h.push(latched)
  await h.waitForFrame((f) => trigger(f) === 255, { portAddress: 0, afterIndex: mark(h.capture) })
  return latched
}

describe('blackout covers atmospherics', () => {
  it('with a valid active scene, blackout zeroes the armed fog channels (split branch)', async () => {
    const s = withAtmos(base, { enabled: true, armed: true })
    s.gui.blackout = true
    h.push(s)
    await sleep(100)
    const frames = await framesFor(150)
    expect(frames.length).toBeGreaterThan(0)
    for (const f of frames) expect(f.data.some((v) => v !== 0)).toBe(false)
  })

  // In both no-splitScenes branches of getNextRealtimeState (reachable when
  // the active scene id points at nothing, BUG-C3) finalizeDmxUniverses runs
  // before the atmospherics manager, which then writes the fog channels on
  // top of the zeroed frame.
  it.fails('BUG-U9-02: with the active scene id pointing at nothing, blackout still zeroes every byte (armed fog included)', async () => {
    const s = withAtmos(base, { enabled: true, armed: true })
    s.gui.blackout = true
    s.control.light.active = 'u9-no-such-scene'
    h.push(s)
    await sleep(100)
    const frames = await framesFor(150)
    expect(frames.length).toBeGreaterThan(0)
    const lit = frames.flatMap((f) =>
      [...f.data].flatMap((v, i) => (v !== 0 ? [{ ch: i + 1, v }] : []))
    )
    expect(lit).toEqual([])
  })
})

describe('atmospherics interlocks while the transport is stopped', () => {
  // recomputeFrozenTransportDmx (engine.ts) never calls the atmospherics
  // manager: while stopped, its trigger runtimes and its published status
  // stand still.
  it.fails('BUG-U9-03: E-STOP engaged while stopped is reflected in the published atmospherics status', async () => {
    const latched = await latchFogOn()
    await setPlaying(false)
    h.push({
      ...latched,
      control: {
        ...latched.control,
        device: {
          ...latched.control.device,
          connectionSettings: {
            ...latched.control.device.connectionSettings,
            atmos: { ...latched.control.device.connectionSettings.atmos, emergencyStop: true },
          },
        },
      },
    })
    await sleep(150)
    const status = h.latestRealtime()!.atmos
    expect(status.emergencyStop).toBe(true)
    expect(status.active).toBe(false)
  })

  it.fails('BUG-U9-03: E-STOP engaged and cleared while stopped unlatches the fog: it stays off when play resumes', async () => {
    const latched = await latchFogOn()
    await setPlaying(false)
    const estop = structuredClone(latched)
    estop.control.device.connectionSettings.atmos.emergencyStop = true
    h.push(estop)
    await sleep(150)
    h.push(latched) // E-STOP cleared, still armed, no new trigger
    await sleep(150)
    await setPlaying(true)
    const frames = await framesFor(300)
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.map(trigger).filter((v) => v !== 0)).toEqual([])
  })

  it.fails('BUG-U9-03: a manual trigger pressed while stopped is not queued to fire when play resumes', async () => {
    const armed = withAtmos(base, { enabled: true, armed: true }, 'momentary')
    h.push(armed)
    await sleep(100)
    await setPlaying(false)
    h.push(withManualTrigger(armed))
    // Whether the manager fires the 150 ms pulse now or ignores the press,
    // it is over well before play resumes.
    await sleep(400)
    await setPlaying(true)
    const frames = await framesFor(300)
    expect(frames.length).toBeGreaterThan(0)
    expect(frames.map(trigger).filter((v) => v !== 0)).toEqual([])
  })
})
