/**
 * The atmospherics manager inside the engine's DMX pipeline, in the order the
 * engine runs it: calculateDmx -> AtmosphericsOutputManager.apply ->
 * finalizeDmxUniverses (engine.ts, split branch).
 *
 * calculateDmx has already written every channel's default into the buffer
 * the manager writes to (a trigger's `off`, a level's `default`). The
 * manager's output must be what its channel config says, whatever value the
 * buffer held before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import AtmosphericsOutputManager from './AtmosphericsOutputManager'
import { calculateDmx, finalizeDmxUniverses } from './dmxEngine'
import { useFakeClock } from 'test/helpers/determinism'
import { makeAtmosState } from 'test/helpers/atmosState'
import { initRandomizerState } from '../../shared/randomizer'
import { initChaseState } from '../../shared/chase'
import type { CleanReduxState } from '../../renderer/redux/store'
import type { SplitState } from '../../renderer/redux/realtimeStore'
import type { TimeState } from '../../shared/TimeState'
import type { AudioEngineMetrics } from '../../shared/audioEngine'

const TIME: TimeState = {
  bpm: 120,
  beats: 0,
  phase: 0,
  numPeers: 0,
  isEnabled: false,
  isPlaying: true,
  isStartStopSyncEnabled: false,
  quantum: 4,
  dt: 1000 / 44,
}
const AUDIO = {} as AudioEngineMetrics
const ON = { enabled: true, armed: true } as const

/** One engine frame for `state` with the Atmosphere split at `live`; returns universe 1. */
function pipeline(state: CleanReduxState) {
  const mgr = new AtmosphericsOutputManager()
  return (live: { [k: string]: number }) => {
    const splits: SplitState[] = [
      { outputParams: live, randomizer: initRandomizerState(), chase: initChaseState(), modulatorValues: [] },
    ]
    const out = calculateDmx(state, splits, TIME)
    mgr.apply(state, splits, TIME, AUDIO, out)
    finalizeDmxUniverses(state, out)
    return out[0]!
  }
}

describe('AtmosphericsOutputManager in the engine pipeline', () => {
  beforeEach(() => {
    useFakeClock()
  })

  it('a normal trigger (off 0, on 255) fires on a crossing (control)', () => {
    const frame = pipeline(makeAtmosState({ atmos: ON }))
    expect(frame({ atmosFxtrOnOff: 0, atmosFxtrLevel: 1 })[0]).toBe(0)
    expect(frame({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })[0]).toBe(255)
    vi.advanceTimersByTime(200)
    expect(frame({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })[0]).toBe(0)
  })

  // writeChannelMax merges with Math.max into a buffer that already holds the
  // channel's `off` value (calculateDmx default), so max(off, on) = off when
  // on < off.
  it.fails('BUG-U9-04: an inverted trigger (off 255, on 0) fires: the channel goes to 0 on a crossing', () => {
    const frame = pipeline(
      makeAtmosState({
        atmos: ON,
        fixtures: [
          {
            id: 'fog1',
            name: 'Fog',
            channels: [
              { type: 'fxtrTrigger', name: 'Trigger', off: 255, on: 0 },
              { type: 'fxtrLevel', name: 'Level', default: 10, min: 0, max: 200 },
            ],
          },
        ],
      })
    )
    expect(frame({ atmosFxtrOnOff: 0, atmosFxtrLevel: 1 })[0]).toBe(255) // idle = off
    expect(frame({ atmosFxtrOnOff: 1, atmosFxtrLevel: 1 })[0]).toBe(0) // fired = on
  })

  it.fails('BUG-U9-04: an inverted level channel (min 200, max 0) follows the level: full level gives 0', () => {
    const frame = pipeline(
      makeAtmosState({
        atmos: ON,
        fixtures: [
          {
            id: 'fog1',
            name: 'Fog',
            channels: [
              { type: 'fxtrTrigger', name: 'Trigger', off: 0, on: 255 },
              { type: 'fxtrLevel', name: 'Level', default: 200, min: 200, max: 0 },
            ],
          },
        ],
      })
    )
    expect(frame({ atmosFxtrOnOff: 0, atmosFxtrLevel: 1 })[1]).toBe(0)
  })

  it.fails('BUG-U9-04: a level channel goes below its default: level 0 gives the channel min', () => {
    // Default level channel: default 10, min 0, max 200.
    const frame = pipeline(makeAtmosState({ atmos: ON }))
    expect(frame({ atmosFxtrOnOff: 0, atmosFxtrLevel: 1 })[1]).toBe(200)
    expect(frame({ atmosFxtrOnOff: 0, atmosFxtrLevel: 0 })[1]).toBe(0)
  })
})
