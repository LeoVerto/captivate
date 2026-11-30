/**
 * Work done by calculateDmx per frame, counted (not timed): how often the rig
 * is flattened and how often a fixture's randomizer/chase slot is searched.
 *
 * flatten_fixtures (emitter centroids, window transforms, channel families)
 * is a pure function of the patch, and a fixture's slot in a split depends
 * only on the fixture and the split. Intended: one frame flattens the rig at
 * most once, whatever the universe count, and looks a fixture's slot up at
 * most once per split (not once per channel).
 *
 * The counts come from spies on the module exports (cross-module calls), so
 * they are deterministic; there is no wall-clock measurement.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as dmxUtil from 'shared/dmxUtil'
import * as splitRandomizer from 'shared/splitRandomizer'
import { calculateDmx } from './dmxEngine'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { cleanStateFromProjectSave } from 'test/helpers/projectState'
import { PLAYING_TIME, staticSplitStates, withStaticScenes } from 'test/helpers/engineHarness'
import type { CleanReduxState } from 'renderer/redux/store'

vi.mock('shared/dmxUtil', async (importOriginal) => {
  const mod = await importOriginal<typeof import('shared/dmxUtil')>()
  return { ...mod, flatten_fixtures: vi.fn(mod.flatten_fixtures) }
})

vi.mock('shared/splitRandomizer', async (importOriginal) => {
  const mod = await importOriginal<typeof import('shared/splitRandomizer')>()
  return {
    ...mod,
    dmxRandomizerSlotIndex: vi.fn(mod.dmxRandomizerSlotIndex),
    dmxChaseSlotIndex: vi.fn(mod.dmxChaseSlotIndex),
  }
})

const flatten = vi.mocked(dmxUtil.flatten_fixtures)
const randomizerSlot = vi.mocked(splitRandomizer.dmxRandomizerSlotIndex)
const chaseSlot = vi.mocked(splitRandomizer.dmxChaseSlotIndex)

const demo = withStaticScenes(cleanStateFromProjectSave(buildDemoProject().projectSave))

function withUniverses(n: number): CleanReduxState {
  const s = structuredClone(demo)
  s.control.device.connectionSettings.universeCount = n
  return s
}

/** Calls of `spy` during one calculateDmx frame for `state`. */
function callsInOneFrame(spy: { mockClear(): void; mock: { calls: unknown[] } }, state: CleanReduxState) {
  const splits = staticSplitStates(state)
  spy.mockClear()
  calculateDmx(state, splits, PLAYING_TIME)
  return spy.mock.calls.length
}

beforeEach(() => {
  flatten.mockClear()
  randomizerSlot.mockClear()
  chaseSlot.mockClear()
})

describe('calculateDmx work per frame', () => {
  it('computes one output buffer per universe (control)', () => {
    expect(calculateDmx(withUniverses(8), staticSplitStates(demo), PLAYING_TIME)).toHaveLength(8)
  })

  // calculateDmxForUniverse flattens the universe's fixtures and then the
  // whole rig again (allUniverseFixtures), for every universe.
  it.fails('BUG-U9-06: flattens the rig at most once per frame, whatever the universe count', () => {
    const one = callsInOneFrame(flatten, withUniverses(1))
    const eight = callsInOneFrame(flatten, withUniverses(8))
    // Today: 2 per universe (2 with one universe, 16 with eight).
    expect({ one: one <= 1, eight: eight <= 1 }, `flattens: ${one} (1 universe), ${eight} (8 universes)`).toEqual({
      one: true,
      eight: true,
    })
  })

  // The slot search (findIndex over the split's mapped fixtures, building a
  // string key per entry) runs for every channel of every fixture in a
  // split, and twice (randomizer, then chase over the same list).
  it.fails('BUG-U9-06: looks a fixture slot up at most once per fixture and split, not once per channel', () => {
    const state = withUniverses(1)
    const splitCount = staticSplitStates(state).length
    const fixtureCount = state.dmx.universe.length
    const searches = callsInOneFrame(randomizerSlot, state) + callsInOneFrame(chaseSlot, state)
    expect(searches).toBeLessThanOrEqual(fixtureCount * splitCount)
  })
})
