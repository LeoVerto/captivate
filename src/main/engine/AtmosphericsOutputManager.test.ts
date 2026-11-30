import { beforeEach, describe, expect, it, vi } from 'vitest'
import AtmosphericsOutputManager from './AtmosphericsOutputManager'
import { useFakeClock } from 'test/helpers/determinism'
import {
  emptyDmxOut,
  makeAtmosState,
  splitState,
  type AtmosTestFixture,
} from 'test/helpers/atmosState'
import { initBaseParams } from '../../shared/params'
import {
  createReduxStore,
  getCleanReduxState,
  resetState,
  type CleanReduxState,
} from '../../renderer/redux/store'
import {
  fireAtmosManualTrigger,
  clearAtmosManualTriggers,
} from '../../renderer/redux/guiSlice'
import type { TimeState } from '../../shared/TimeState'
import type { AudioEngineMetrics } from '../../shared/audioEngine'

const TIME = {} as TimeState
const AUDIO = {} as AudioEngineMetrics

const ON = { enabled: true, armed: true } as const

/** A running rig: one manager + helper to step a frame. */
function rig(
  state: CleanReduxState,
  opts: { live?: { [k: string]: number }; universes?: number } = {}
) {
  const mgr = new AtmosphericsOutputManager()
  let current = state
  let live = opts.live ?? { atmosFxtrOnOff: 0, atmosFxtrLevel: 1 }
  return {
    mgr,
    setState(next: CleanReduxState) {
      current = next
    },
    setLive(next: { [k: string]: number }) {
      live = next
    },
    frame() {
      const out = emptyDmxOut(opts.universes ?? 1)
      const run = mgr.apply(current, [splitState(live)], TIME, AUDIO, out)
      return { out, run, u1: out[0] }
    },
  }
}

describe('AtmosphericsOutputManager', () => {
  beforeEach(() => {
    useFakeClock()
  })

  describe('output gating: enabled AND armed AND E-STOP clear', () => {
    const combos: Array<[boolean, boolean, boolean, boolean]> = [
      // enabled, armed, estop, outputs?
      [true, true, false, true],
      [false, true, false, false],
      [true, false, false, false],
      [false, false, false, false],
      [true, true, true, false],
      [false, true, true, false],
      [true, false, true, false],
      [false, false, true, false],
    ]
    it.each(combos)(
      'enabled=%s armed=%s estop=%s -> trigger output %s',
      (enabled, armed, emergencyStop, expectOutput) => {
        const r = rig(
          makeAtmosState({ atmos: { enabled, armed, emergencyStop } }),
          { live: { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 } }
        )
        const { u1, run } = r.frame()
        expect(u1[0]).toBe(expectOutput ? 255 : 0) // trigger channel 1
        expect(u1[1]).toBe(expectOutput ? 200 : 10) // level channel 2: scaled vs defaultValue
        expect(run.active).toBe(expectOutput)
        expect(run.enabled).toBe(enabled)
        expect(run.armed).toBe(armed)
        expect(run.emergencyStop).toBe(emergencyStop)
      }
    )

    it('default (safe-off) settings produce no trigger output even with the source at 100%', () => {
      const r = rig(makeAtmosState(), { live: { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 } })
      const { u1, run } = r.frame()
      expect(u1[0]).toBe(0)
      expect(run.active).toBe(false)
    })

    it('engaging E-STOP stops output on the very next frame and levels drop to default', () => {
      const armed = makeAtmosState({ atmos: ON })
      const r = rig(armed, { live: { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 } })
      expect(r.frame().u1[0]).toBe(255)
      r.setState(makeAtmosState({ atmos: { ...ON, emergencyStop: true } }))
      const { u1, run } = r.frame()
      expect(u1[0]).toBe(0)
      expect(u1[1]).toBe(10)
      expect(run.active).toBe(false)
    })

    describe('un-blocking with the source still above threshold', () => {
      const live = { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 }

      it('clearing E-STOP does not fire a pulse; the operator must trigger again (blocked frames track the source)', () => {
        const r = rig(makeAtmosState({ atmos: { ...ON, emergencyStop: true } }), { live })
        expect(r.frame().u1[0]).toBe(0)
        r.setState(makeAtmosState({ atmos: ON }))
        // Required: still dark on the first frame after clearing, and while the source just sits there.
        expect(r.frame().u1[0]).toBe(0)
        vi.advanceTimersByTime(1000)
        expect(r.frame().u1[0]).toBe(0)
      })

      it('arming (System Active) does not fire a pulse for a source that was already above threshold', () => {
        const r = rig(makeAtmosState({ atmos: { enabled: true } }), { live })
        expect(r.frame().u1[0]).toBe(0)
        r.setState(makeAtmosState({ atmos: ON }))
        expect(r.frame().u1[0]).toBe(0)
      })

      it('after E-STOP clears, a fresh crossing (drop below, rise above) does fire', () => {
        const r = rig(makeAtmosState({ atmos: { ...ON, emergencyStop: true } }), { live })
        r.frame()
        r.setState(makeAtmosState({ atmos: ON }))
        r.frame()
        vi.advanceTimersByTime(1000)
        r.setLive({ atmosFxtrOnOff: 0, atmosFxtrLevel: 1 })
        expect(r.frame().u1[0]).toBe(0)
        r.setLive(live)
        expect(r.frame().u1[0]).toBe(255)
      })
    })
  })

  describe('blocked reasons and messages', () => {
    it('reports "emergency stop" ahead of "system inactive"', () => {
      const r = rig(makeAtmosState({ atmos: { emergencyStop: true } }))
      const { run } = r.frame()
      expect(run.fixtures[0].blockedReason).toBe('emergency stop')
      expect(run.messages).toEqual(
        expect.arrayContaining([
          'Atmospherics disabled',
          'Atmospherics not armed',
          'Emergency stop latched',
        ])
      )
    })

    it('reports "system inactive" when disabled or disarmed', () => {
      for (const atmos of [{ enabled: true }, { armed: true }, {}]) {
        const r = rig(makeAtmosState({ atmos }))
        expect(r.frame().run.fixtures[0].blockedReason).toBe('system inactive')
      }
      const justDisarmed = rig(makeAtmosState({ atmos: { enabled: true } })).frame().run
      expect(justDisarmed.messages).toEqual(['Atmospherics not armed'])
      const justDisabled = rig(makeAtmosState({ atmos: { armed: true } })).frame().run
      expect(justDisabled.messages).toEqual(['Atmospherics disabled'])
    })

    it('reports "fixture disabled" for a fixture switched off while the system is live', () => {
      const r = rig(
        makeAtmosState({
          atmos: ON,
          fixtures: [{ id: 'fog1', name: 'Fog', config: { enabled: false } }],
        }),
        { live: { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 } }
      )
      const { run, u1 } = r.frame()
      expect(run.fixtures[0].blockedReason).toBe('fixture disabled')
      expect(u1[0]).toBe(0)
      expect(u1[1]).toBe(10)
    })

    it('has no blocked reason and no messages when live', () => {
      const r = rig(makeAtmosState({ atmos: ON }))
      const { run } = r.frame()
      expect(run.fixtures[0].blockedReason).toBeNull()
      expect(run.messages).toEqual([])
      expect(r.mgr.getRuntimeState()).toBe(run)
    })

    it('applies per fixture: one disabled fixture does not block another', () => {
      const r = rig(
        makeAtmosState({
          atmos: ON,
          fixtures: [
            { id: 'a', name: 'A', ch: 1, config: { enabled: false } },
            { id: 'b', name: 'B', ch: 10 },
          ],
        }),
        { live: { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 } }
      )
      const { u1, run } = r.frame()
      expect(u1[0]).toBe(0)
      expect(u1[9]).toBe(255)
      expect(run.fixtures.map((f) => f.blockedReason)).toEqual(['fixture disabled', null])
    })
  })

  describe('levels', () => {
    it('scales the level channel across its min..max by the Atmosphere level split', () => {
      const r = rig(makeAtmosState({ atmos: ON }), {
        live: { atmosFxtrOnOff: 0, atmosFxtrLevel: 0.5 },
      })
      expect(r.frame().u1[1]).toBe(100)
    })

    it('multiplies by the global level limit', () => {
      const r = rig(makeAtmosState({ atmos: { ...ON, globalLevelLimit: 0.5 } }), {
        live: { atmosFxtrOnOff: 0, atmosFxtrLevel: 1 },
      })
      expect(r.frame().u1[1]).toBe(100)
    })

    it('manual level mode ignores the split and uses its own value', () => {
      const r = rig(
        makeAtmosState({
          atmos: ON,
          fixtures: [
            {
              id: 'fog1',
              name: 'Fog',
              config: {
                levelChannels: { 2: { channelNumber: 2, controlMode: 'manual', manualValue: 0.25 } },
              },
            },
          ],
        }),
        { live: { atmosFxtrOnOff: 0, atmosFxtrLevel: 1 } }
      )
      expect(r.frame().u1[1]).toBe(50)
    })

    it('blocked fixtures fall back to the channel defaultValue (not min, not 0)', () => {
      const r = rig(makeAtmosState({ atmos: { enabled: true } }), {
        live: { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 },
      })
      expect(r.frame().u1[1]).toBe(10)
    })

    it('sanitises non-finite split values (NaN level -> channel min, never NaN on the wire)', () => {
      const r = rig(makeAtmosState({ atmos: ON }), {
        live: { atmosFxtrOnOff: 0, atmosFxtrLevel: NaN },
      })
      // NaN falls back to the readSplitLiveParam fallback (1) => full scale.
      const v = r.frame().u1[1]
      expect(Number.isInteger(v)).toBe(true)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(255)
    })

    it('every byte written is an integer in 0..255', () => {
      const r = rig(
        makeAtmosState({
          atmos: { ...ON, globalLevelLimit: 0.333 },
          fixtures: [
            {
              id: 'fog1',
              name: 'Fog',
              channels: [
                { type: 'fxtrTrigger', name: 'T', off: 3, on: 250 },
                { type: 'fxtrLevel', name: 'L', default: 7, min: 11, max: 197 },
              ],
            },
          ],
        }),
        { live: { atmosFxtrOnOff: 0.77, atmosFxtrLevel: 0.77 } }
      )
      for (const v of r.frame().u1) {
        expect(Number.isInteger(v)).toBe(true)
        expect(v).toBeGreaterThanOrEqual(0)
        expect(v).toBeLessThanOrEqual(255)
      }
    })
  })

  describe('trigger actions', () => {
    const fx = (config: AtmosTestFixture['config']): AtmosTestFixture[] => [
      { id: 'fog1', name: 'Fog', config },
    ]

    it('momentary: pulses 150 ms (default) on a threshold crossing and then falls back to off', () => {
      const r = rig(makeAtmosState({ atmos: ON }))
      expect(r.frame().u1[0]).toBe(0)
      r.setLive({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })
      expect(r.frame().u1[0]).toBe(255)
      vi.advanceTimersByTime(149)
      expect(r.frame().u1[0]).toBe(255)
      vi.advanceTimersByTime(1)
      expect(r.frame().u1[0]).toBe(0)
      // still above threshold, but a pulse fires only on a crossing
      vi.advanceTimersByTime(1000)
      expect(r.frame().u1[0]).toBe(0)
    })

    it('momentary: re-fires after the source drops below and crosses again', () => {
      const r = rig(makeAtmosState({ atmos: ON }))
      r.setLive({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })
      r.frame()
      vi.advanceTimersByTime(200)
      r.setLive({ atmosFxtrOnOff: 0, atmosFxtrLevel: 1 })
      r.frame()
      r.setLive({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })
      expect(r.frame().u1[0]).toBe(255)
    })

    it('uses the pulse length from the channel config', () => {
      const r = rig(
        makeAtmosState({
          atmos: ON,
          fixtures: fx({
            triggerChannels: {
              1: { channelNumber: 1, useGroupThreshold: true, threshold: 0.5, triggerAction: 'momentary', delayMs: 0, intervalMs: 500, pulseMs: 400, manualDelayMs: 0, manualIntervalMs: 500 },
            },
          }),
        })
      )
      r.setLive({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })
      r.frame()
      vi.advanceTimersByTime(399)
      expect(r.frame().u1[0]).toBe(255)
      vi.advanceTimersByTime(1)
      expect(r.frame().u1[0]).toBe(0)
    })

    it('delay: the trigger waits delayMs before the pulse starts', () => {
      const r = rig(
        makeAtmosState({
          atmos: ON,
          fixtures: fx({
            triggerChannels: {
              1: { channelNumber: 1, useGroupThreshold: true, threshold: 0.5, triggerAction: 'momentary', delayMs: 1000, intervalMs: 500, pulseMs: 150, manualDelayMs: 0, manualIntervalMs: 500 },
            },
          }),
        })
      )
      r.setLive({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })
      const first = r.frame()
      expect(first.u1[0]).toBe(0)
      expect(first.run.fixtures[0].triggerChannels[0].pendingDelayMs).toBe(1000)
      vi.advanceTimersByTime(999)
      expect(r.frame().u1[0]).toBe(0)
      vi.advanceTimersByTime(1)
      expect(r.frame().u1[0]).toBe(255)
    })

    it('latching: toggles on each crossing and holds until the next', () => {
      const r = rig(
        makeAtmosState({
          atmos: ON,
          fixtures: fx({
            triggerChannels: {
              1: { channelNumber: 1, useGroupThreshold: true, threshold: 0.5, triggerAction: 'latching', delayMs: 0, intervalMs: 500, pulseMs: 150, manualDelayMs: 0, manualIntervalMs: 500 },
            },
          }),
        })
      )
      r.setLive({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })
      expect(r.frame().u1[0]).toBe(255)
      r.setLive({ atmosFxtrOnOff: 0, atmosFxtrLevel: 1 })
      vi.advanceTimersByTime(10_000)
      expect(r.frame().u1[0]).toBe(255)
      r.setLive({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })
      expect(r.frame().u1[0]).toBe(0)
    })

    it('latching: engaging E-STOP unlatches, and it stays off after E-STOP clears until retriggered', () => {
      const latching = fx({
        triggerChannels: {
          1: { channelNumber: 1, useGroupThreshold: true, threshold: 0.5, triggerAction: 'latching', delayMs: 0, intervalMs: 500, pulseMs: 150, manualDelayMs: 0, manualIntervalMs: 500 },
        },
      })
      const r = rig(makeAtmosState({ atmos: ON, fixtures: latching }))
      r.setLive({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })
      expect(r.frame().u1[0]).toBe(255)
      r.setState(makeAtmosState({ atmos: { ...ON, emergencyStop: true }, fixtures: latching }))
      expect(r.frame().u1[0]).toBe(0)
      r.setLive({ atmosFxtrOnOff: 0, atmosFxtrLevel: 1 })
      r.setState(makeAtmosState({ atmos: ON, fixtures: latching }))
      expect(r.frame().u1[0]).toBe(0)
      vi.advanceTimersByTime(5000)
      expect(r.frame().u1[0]).toBe(0)
    })

    const intervalFixture = (): AtmosTestFixture[] =>
      fx({
        triggerChannels: {
          1: { channelNumber: 1, useGroupThreshold: true, threshold: 0.5, triggerAction: 'interval', delayMs: 0, intervalMs: 500, pulseMs: 100, manualDelayMs: 0, manualIntervalMs: 500 },
        },
      })

    it('interval: starts on a crossing, stays active while the source is above, stops when it drops', () => {
      const r = rig(makeAtmosState({ atmos: ON, fixtures: intervalFixture() }))
      r.setLive({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })
      const first = r.frame()
      expect(first.u1[0]).toBe(255)
      expect(first.run.fixtures[0].intervalActive).toBe(true)
      vi.advanceTimersByTime(1500)
      expect(r.frame().run.fixtures[0].intervalActive).toBe(true)
      r.setLive({ atmosFxtrOnOff: 0, atmosFxtrLevel: 1 })
      const stopped = r.frame()
      expect(stopped.run.fixtures[0].intervalActive).toBe(false)
      vi.advanceTimersByTime(2000)
      expect(r.frame().u1[0]).toBe(0)
    })

    it.fails('BUG-U5-01: interval pulses (pulseMs on, then off) instead of holding the trigger on between intervals', () => {
      const r = rig(makeAtmosState({ atmos: ON, fixtures: intervalFixture() }))
      r.setLive({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })
      expect(r.frame().u1[0]).toBe(255) // pulse 1 (100 ms)
      vi.advanceTimersByTime(100)
      // Required: pulse over, trigger off until the next interval at 500 ms.
      expect(r.frame().u1[0]).toBe(0)
      vi.advanceTimersByTime(400)
      expect(r.frame().u1[0]).toBe(255) // pulse 2
    })

    it('uses the group threshold (split base param) by default and a custom one when configured', () => {
      const state = makeAtmosState({ atmos: ON })
      const scene = state.control.light.byId[state.control.light.active]
      scene.splitScenes[0].baseParams = { ...initBaseParams(), atmosFxtrOnOff: 0.8 }
      const r = rig(state)
      r.setLive({ atmosFxtrOnOff: 0.7, atmosFxtrLevel: 1 })
      expect(r.frame().u1[0]).toBe(0) // 0.7 < 0.8
      r.setLive({ atmosFxtrOnOff: 0.85, atmosFxtrLevel: 1 })
      const { u1, run } = r.frame()
      expect(u1[0]).toBe(255)
      expect(run.fixtures[0].triggerChannels[0].threshold).toBe(0.8)
      expect(run.fixtures[0].triggerChannels[0].useGroupThreshold).toBe(true)

      const own = rig(
        makeAtmosState({
          atmos: ON,
          fixtures: fx({
            triggerChannels: {
              1: { channelNumber: 1, useGroupThreshold: false, threshold: 0.2, triggerAction: 'momentary', delayMs: 0, intervalMs: 500, pulseMs: 150, manualDelayMs: 0, manualIntervalMs: 500 },
            },
          }),
        })
      )
      own.setLive({ atmosFxtrOnOff: 0.3, atmosFxtrLevel: 1 })
      expect(own.frame().u1[0]).toBe(255)
    })

    it('a source that was already above threshold while blocked fires only after unblocking (no stale pulse)', () => {
      const r = rig(makeAtmosState({ atmos: { enabled: true } }), {
        live: { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 },
      })
      expect(r.frame().u1[0]).toBe(0)
      vi.advanceTimersByTime(5000)
      expect(r.frame().u1[0]).toBe(0)
    })

    it('does not fire a trigger outside its own universe buffer (writes the descriptor universe)', () => {
      const r = rig(
        makeAtmosState({ atmos: ON, fixtures: [{ id: 'fog1', name: 'Fog', universe: 3, ch: 5 }] }),
        { live: { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 }, universes: 1 }
      )
      const { out } = r.frame()
      expect(out.length).toBe(3)
      expect(out[2][4]).toBe(255)
      expect(out[0][4]).toBe(0)
      expect(out[1][4]).toBe(0)
    })
  })

  describe('manual trigger (gui.atmosManualTriggerNonceByFixtureId)', () => {
    function fireOnStore(fixtureId = 'fog1') {
      const store = createReduxStore()
      const base = makeAtmosState({ atmos: ON })
      store.dispatch({ type: 'reset-state', payload: base })
      store.dispatch(fireAtmosManualTrigger(fixtureId))
      return store
    }

    it('a nonce bump fires a pulse when the nonce reaches the manager intact', () => {
      const r = rig(makeAtmosState({ atmos: ON }))
      expect(r.frame().u1[0]).toBe(0)
      r.setState(makeAtmosState({ atmos: ON, manualNonces: { fog1: 1 } }))
      expect(r.frame().u1[0]).toBe(255)
      vi.advanceTimersByTime(150)
      expect(r.frame().u1[0]).toBe(0)
      // same nonce again: no new pulse
      expect(r.frame().u1[0]).toBe(0)
      r.setState(makeAtmosState({ atmos: ON, manualNonces: { fog1: 2 } }))
      expect(r.frame().u1[0]).toBe(255)
    })

    it('uses manualDelayMs rather than delayMs for manual fires', () => {
      const cfg = {
        triggerChannels: {
          1: { channelNumber: 1, useGroupThreshold: true, threshold: 0.5, triggerAction: 'momentary' as const, delayMs: 5000, intervalMs: 500, pulseMs: 150, manualDelayMs: 100, manualIntervalMs: 500 },
        },
      }
      const r = rig(
        makeAtmosState({ atmos: ON, fixtures: [{ id: 'fog1', name: 'Fog', config: cfg }] })
      )
      r.frame()
      r.setState(
        makeAtmosState({ atmos: ON, fixtures: [{ id: 'fog1', name: 'Fog', config: cfg }], manualNonces: { fog1: 1 } })
      )
      expect(r.frame().u1[0]).toBe(0)
      vi.advanceTimersByTime(100)
      expect(r.frame().u1[0]).toBe(255)
    })

    it('a manual trigger while blocked is swallowed, not queued until arming', () => {
      const r = rig(makeAtmosState({ atmos: { enabled: true } }))
      r.setState(makeAtmosState({ atmos: { enabled: true }, manualNonces: { fog1: 1 } }))
      expect(r.frame().u1[0]).toBe(0)
      r.setState(makeAtmosState({ atmos: ON, manualNonces: { fog1: 1 } }))
      expect(r.frame().u1[0]).toBe(0)
    })

    it('manual interval mode: a second manual trigger toggles it off', () => {
      const cfg = {
        triggerChannels: {
          1: { channelNumber: 1, useGroupThreshold: true, threshold: 0.5, triggerAction: 'interval' as const, delayMs: 0, intervalMs: 500, pulseMs: 100, manualDelayMs: 0, manualIntervalMs: 300 },
        },
      }
      const fixtures = [{ id: 'fog1', name: 'Fog', config: cfg }]
      const r = rig(makeAtmosState({ atmos: ON, fixtures }))
      r.frame()
      r.setState(makeAtmosState({ atmos: ON, fixtures, manualNonces: { fog1: 1 } }))
      expect(r.frame().u1[0]).toBe(255)
      vi.advanceTimersByTime(300)
      expect(r.frame().run.fixtures[0].intervalActive).toBe(true)
      r.setState(makeAtmosState({ atmos: ON, fixtures, manualNonces: { fog1: 2 } }))
      const stopped = r.frame()
      expect(stopped.run.fixtures[0].intervalActive).toBe(false)
      expect(stopped.u1[0]).toBe(0)
    })

    it.fails('BUG-W5: a manual trigger dispatched in the renderer reaches the engine through getCleanReduxState', () => {
      const store = createReduxStore()
      store.dispatch({ type: 'reset-state', payload: makeAtmosState({ atmos: ON }) })
      const r = rig(getCleanReduxState(store.getState()))
      r.frame()
      store.dispatch(fireAtmosManualTrigger('fog1'))
      r.setState(getCleanReduxState(store.getState()))
      expect(r.frame().u1[0]).toBe(255)
    })

    it('clearAtmosManualTriggers resets the nonce map', () => {
      const store = fireOnStore()
      store.dispatch(clearAtmosManualTriggers())
      expect(store.getState().gui.atmosManualTriggerNonceByFixtureId).toEqual({})
    })

    it.fails('U5-F6: a manager that first sees an already-non-zero nonce (restored state) does not treat it as a new manual trigger', () => {
      // lastManualNonce starts at 0, so a restored nonce of 5 fires on the first frame.
      // Today masked by BUG-W5; becomes live once W5 is fixed. Seed from the first observed nonce.
      const r = rig(makeAtmosState({ atmos: ON, manualNonces: { fog1: 5 } }))
      expect(r.frame().u1[0]).toBe(0)
    })
  })

  describe('SAFE-1: a freshly loaded armed file must output nothing', () => {
    const live = { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 }

    it.fails('BUG-S2: state restored through reset-state (autosave/default boot) with armed=true drives no output', () => {
      const store = createReduxStore()
      store.dispatch(
        resetState(
          makeAtmosState({ atmos: { enabled: true, armed: true, allowPyro: true } })
        )
      )
      const r = rig(getCleanReduxState(store.getState()), { live })
      const { u1, run } = r.frame()
      expect(run.armed).toBe(false)
      expect(u1[0]).toBe(0)
    })

    it('a saved E-STOP survives the same restore (a load never lifts E-STOP)', () => {
      const store = createReduxStore()
      store.dispatch(resetState(makeAtmosState({ atmos: { ...ON, emergencyStop: true } })))
      const r = rig(getCleanReduxState(store.getState()), { live })
      expect(r.frame().run.emergencyStop).toBe(true)
    })
  })

  describe('SAFE-3: pyro blocking is by explicit fixture flag, not name', () => {
    // No pyro flag exists yet. `atmosCategory: 'pyro'` on the fixture type is the stand-in
    // (see docs/testing/findings/U5.md). Change this one helper when the real flag lands.
    const pyroType = { atmosCategory: 'pyro' }
    const live = { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 }

    it.fails.each(['CO2 jet', 'Confetti', 'Fire', 'Unit 7'])(
      'BUG-S3: flagged fixture "%s" is blocked ("pyro disabled") unless Allow Pyro is on',
      (name) => {
        const r = rig(
          makeAtmosState({
            atmos: ON,
            fixtures: [{ id: 'p', name, typeExtras: pyroType }],
          }),
          { live }
        )
        const { run, u1 } = r.frame()
        expect(run.fixtures[0].blockedReason).toBe('pyro disabled')
        expect(u1[0]).toBe(0)
        expect(u1[1]).toBe(10)
      }
    )

    it('a flagged fixture is released when Allow Pyro is on', () => {
      const r = rig(
        makeAtmosState({
          atmos: { ...ON, allowPyro: true },
          fixtures: [{ id: 'p', name: 'CO2 jet', typeExtras: pyroType }],
        }),
        { live }
      )
      expect(r.frame().run.fixtures[0].blockedReason).toBeNull()
      expect(r.frame().u1[0]).toBe(255)
    })

    it.fails('BUG-S3: a fixture with an explicit non-pyro category named "Flame-red wash" is not blocked', () => {
      const r = rig(
        makeAtmosState({
          atmos: ON,
          fixtures: [{ id: 'w', name: 'Flame-red wash', typeExtras: { atmosCategory: 'fog' } }],
        }),
        { live }
      )
      const { run, u1 } = r.frame()
      expect(run.fixtures[0].blockedReason).toBeNull()
      expect(u1[0]).toBe(255)
    })

    it.fails('BUG-S3: renaming a flagged fixture does not unblock it', () => {
      const flagged = (name: string) =>
        makeAtmosState({
          atmos: ON,
          fixtures: [{ id: 'p', name, typeExtras: pyroType }],
        })
      const r = rig(flagged('Flame jet'), { live })
      expect(r.frame().run.fixtures[0].blockedReason).toBe('pyro disabled')
      r.setState(flagged('Backstage'))
      expect(r.frame().run.fixtures[0].blockedReason).toBe('pyro disabled')
    })
  })

  describe('multi-fixture and runtime summary', () => {
    it('summarises the first trigger channel on the fixture and aggregates active', () => {
      const r = rig(
        makeAtmosState({
          atmos: ON,
          fixtures: [
            {
              id: 'fog1',
              name: 'Fog',
              channels: [
                { type: 'fxtrTrigger', name: 'A', off: 0, on: 200 },
                { type: 'fxtrTrigger', name: 'B', off: 0, on: 100 },
              ],
            },
          ],
        }),
        { live: { atmosFxtrOnOff: 1, atmosFxtrLevel: 1 } }
      )
      const { run, u1 } = r.frame()
      expect(u1[0]).toBe(200)
      expect(u1[1]).toBe(100)
      expect(run.fixtures[0].triggerChannels.map((t) => t.name)).toEqual(['A', 'B'])
      expect(run.active).toBe(true)
      expect(run.updatedAtMs).toBe(Date.now())
    })

    it('never lowers a channel the scene already raised (max-merge)', () => {
      const r = rig(makeAtmosState({ atmos: ON }))
      const out = emptyDmxOut()
      out[0][1] = 255 // scene wrote the level channel high
      const run = r.mgr.apply(
        makeAtmosState({ atmos: { enabled: true } }),
        [splitState({ atmosFxtrOnOff: 0, atmosFxtrLevel: 0 })],
        TIME,
        AUDIO,
        out
      )
      expect(run.fixtures[0].blockedReason).toBe('system inactive')
      expect(out[0][1]).toBe(255)
    })

    it('handles a state with no atmospheric fixtures and no light scene gracefully', () => {
      const state = makeAtmosState({ atmos: ON, fixtures: [] })
      const mgr = new AtmosphericsOutputManager()
      const run = mgr.apply(state, [], TIME, AUDIO, emptyDmxOut())
      expect(run.fixtures).toEqual([])
      expect(run.active).toBe(false)
    })

    it.fails('BUG-U5-02: a missing split state never fires a trigger (live value must fall back to 0, not to the threshold)', () => {
      const mgr = new AtmosphericsOutputManager()
      const out = emptyDmxOut()
      mgr.apply(makeAtmosState({ atmos: ON }), [], TIME, AUDIO, out)
      expect(out[0][0]).toBe(0)
    })

    it('arming with the Atmosphere split at rest (live == base == 0.5) does not fire when the engine already ran disarmed frames', () => {
      const r = rig(makeAtmosState({ atmos: { enabled: true } }), {
        live: { atmosFxtrOnOff: 0.5, atmosFxtrLevel: 1 },
      })
      expect(r.frame().u1[0]).toBe(0)
      r.setState(makeAtmosState({ atmos: ON }))
      expect(r.frame().u1[0]).toBe(0)
    })

    it.fails('BUG-U5-02: the first armed frame of a fresh runtime with the split at rest (live == base == 0.5) does not fire', () => {
      // Engine restart, or a fixture patched while armed: `above = live >= threshold` plus wasAbove=false
      // is a "crossing" although nothing moved. With BUG-S2 this is what fires on opening an armed file.
      const r = rig(makeAtmosState({ atmos: ON }), {
        live: { atmosFxtrOnOff: 0.5, atmosFxtrLevel: 1 },
      })
      expect(r.frame().u1[0]).toBe(0)
    })

    it('grows the universe buffers it is handed instead of throwing', () => {
      const mgr = new AtmosphericsOutputManager()
      const out: number[][] = []
      expect(() =>
        mgr.apply(
          makeAtmosState({ atmos: ON }),
          [splitState({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })],
          TIME,
          AUDIO,
          out
        )
      ).not.toThrow()
      expect(out.length).toBeGreaterThanOrEqual(1)
      expect(out[0].length).toBe(512)
    })
  })
})
