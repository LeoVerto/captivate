import { describe, expect, it } from 'vitest'
import {
  activeOneShotPlays,
  clampOneShotBeats,
  initOneShot,
  initOneShotSplit,
  initOneShotsState,
  newOneShotId,
  normalizeOneShots,
  ownedParamKeys,
  type OneShot_t,
  type OneShotsState,
} from './oneShots'

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const child of Object.values(value as object)) deepFreeze(child)
  }
  return value
}

function bank(shots: Record<string, Partial<OneShot_t>>): OneShotsState {
  const byId: OneShotsState['byId'] = {}
  for (const [id, partial] of Object.entries(shots)) {
    byId[id] = { ...initOneShot(), ...partial }
  }
  return { ids: Object.keys(shots), byId, editingId: null, playing: [] }
}

describe('clampOneShotBeats', () => {
  it('clamps to 0.25..64 and defaults non-finite to 4', () => {
    expect(clampOneShotBeats(0)).toBe(0.25)
    expect(clampOneShotBeats(-9)).toBe(0.25)
    expect(clampOneShotBeats(8)).toBe(8)
    expect(clampOneShotBeats(1000)).toBe(64)
    expect(clampOneShotBeats(NaN)).toBe(4)
    expect(clampOneShotBeats(Infinity)).toBe(4)
  })
})

describe('initializers', () => {
  it('initOneShot is a single-split, 4-beat program with no base params', () => {
    const shot = initOneShot()
    expect(shot.beats).toBe(4)
    expect(shot.splitScenes).toHaveLength(1)
    expect(shot.splitScenes[0].baseParams).toEqual({})
    expect(shot.modulators).toHaveLength(1)
    expect(shot.epicness).toBe(0)
    expect(shot.autoEnabled).toBe(false)
  })

  it('initOneShotSplit and initOneShotsState return fresh objects', () => {
    expect(initOneShotSplit()).not.toBe(initOneShotSplit())
    expect(initOneShotsState()).toEqual({ ids: [], byId: {}, editingId: null, playing: [] })
    expect(initOneShotsState()).not.toBe(initOneShotsState())
  })

  it('newOneShotId gives distinct ids', () => {
    expect(newOneShotId()).not.toBe(newOneShotId())
  })
})

describe('ownedParamKeys', () => {
  it('is empty for a missing split', () => {
    expect(ownedParamKeys(initOneShot(), 3)).toEqual([])
  })

  it('counts defined finite base params and non-neutral modulator amounts', () => {
    const shot = initOneShot()
    shot.splitScenes[0].baseParams = { hue: 0.2, saturation: undefined, brightness: NaN }
    shot.modulators[0].splitModulations[0] = { intensity: 0.9, strobe: 0.00001, white: NaN }
    expect(ownedParamKeys(shot, 0).sort()).toEqual(['hue', 'intensity'])
  })

  it('deduplicates a param that is both base and modulated', () => {
    const shot = initOneShot()
    shot.splitScenes[0].baseParams = { hue: 0.2 }
    shot.modulators[0].splitModulations[0] = { hue: 1 }
    expect(ownedParamKeys(shot, 0)).toEqual(['hue'])
  })

  it('tolerates missing modulation rows and modulator lists', () => {
    const shot = initOneShot()
    shot.modulators[0].splitModulations = []
    expect(ownedParamKeys(shot, 0)).toEqual([])
    ;(shot as { modulators: unknown }).modulators = undefined
    expect(ownedParamKeys(shot, 0)).toEqual([])
  })
})

describe('activeOneShotPlays', () => {
  const state = (): OneShotsState => ({
    ...bank({ a: { beats: 4 }, b: { beats: 2 } }),
    playing: [
      { id: 'b', startBeat: 10 },
      { id: 'a', startBeat: 8 },
      { id: 'ghost', startBeat: 0 },
    ],
  })

  it('returns plays whose window contains now, earliest first', () => {
    expect(activeOneShotPlays(state(), 10.5).map((p) => p.id)).toEqual(['a', 'b'])
  })

  it('the window is [start, start + beats): inclusive start, exclusive end', () => {
    expect(activeOneShotPlays(state(), 8).map((p) => p.id)).toEqual(['a'])
    expect(activeOneShotPlays(state(), 12).map((p) => p.id)).toEqual([])
    expect(activeOneShotPlays(state(), 11.999).map((p) => p.id)).toEqual(['a', 'b'])
    expect(activeOneShotPlays(state(), 7.999)).toEqual([])
  })

  it('drops unknown shots and invalid inputs', () => {
    expect(activeOneShotPlays(state(), 0)).toEqual([]) // ghost has no definition
    expect(activeOneShotPlays(undefined, 1)).toEqual([])
    expect(activeOneShotPlays(state(), NaN)).toEqual([])
    const bad = state()
    bad.playing.push({ id: 'a', startBeat: NaN })
    expect(activeOneShotPlays(bad, 9)).toHaveLength(1)
  })

  it('uses the clamped length for corrupt beats values', () => {
    const odd: OneShotsState = {
      ...bank({ z: { beats: NaN } }),
      playing: [{ id: 'z', startBeat: 0 }],
    }
    expect(activeOneShotPlays(odd, 3.9)).toHaveLength(1)
    expect(activeOneShotPlays(odd, 4)).toHaveLength(0)
  })

  it('does not reorder the stored array', () => {
    const s = state()
    const before = s.playing.map((p) => p.id)
    activeOneShotPlays(s, 10.5)
    expect(s.playing.map((p) => p.id)).toEqual(before)
  })
})

describe('normalizeOneShots', () => {
  it('rejects non-objects and malformed banks with an empty state', () => {
    for (const bad of [null, undefined, 5, 'x', {}, { byId: 4 }]) {
      expect(normalizeOneShots(bad)).toEqual(initOneShotsState())
    }
  })

  it('drops ids without definitions, repairs editingId and clears plays', () => {
    const state = normalizeOneShots({
      ids: ['a', 'missing', 7],
      byId: { a: initOneShot() },
      editingId: 'gone',
      playing: [{ id: 'a', startBeat: 1 }],
    })
    expect(state.ids).toEqual(['a'])
    expect(state.editingId).toBe('a')
    expect(state.playing).toEqual([])
  })

  it('has a null editingId when there are no shots', () => {
    expect(normalizeOneShots({ ids: [], byId: {}, editingId: 'x', playing: [] }).editingId).toBeNull()
  })

  it('keeps a valid editingId', () => {
    const state = normalizeOneShots({
      ids: ['a', 'b'],
      byId: { a: initOneShot(), b: initOneShot() },
      editingId: 'b',
    })
    expect(state.editingId).toBe('b')
  })

  it('repairs each shot: name, beats, flags, splits, modulators', () => {
    const broken = {
      ids: ['a'],
      byId: {
        a: {
          name: '   ',
          beats: 9999,
          epicness: 0.8,
          autoEnabled: true,
          performanceRoutes: 3,
          splitScenes: [{}],
          modulators: [{ lfo: { shape: 0 }, splitModulations: [null, {}, {}] }, null],
        },
      },
    }
    const shot = normalizeOneShots(broken).byId.a
    expect(shot.name).toBe('One-shot')
    expect(shot.beats).toBe(64)
    expect(shot.epicness).toBe(0)
    expect(shot.autoEnabled).toBe(false)
    expect(shot.performanceRoutes).toEqual({})
    expect(shot.splitScenes[0].baseParams).toEqual({})
    expect(shot.splitScenes[0].groups).toEqual({ All: true })
    expect(shot.splitScenes[0].randomizer).toBeTruthy()
    expect(shot.splitScenes[0].chase).toBeTruthy()
    // modulator rows are padded/trimmed to the split count and the null modulator is rebuilt
    expect(shot.modulators).toHaveLength(2)
    expect(shot.modulators[0].splitModulations).toEqual([{}])
    expect(shot.modulators[1].splitModulations).toEqual([{}])
  })

  it('creates default splits and modulators when missing', () => {
    const shot = normalizeOneShots({ ids: ['a'], byId: { a: { name: 'x', beats: 2 } } }).byId.a
    expect(shot.splitScenes).toHaveLength(1)
    expect(shot.modulators).toHaveLength(1)
    expect(shot.beats).toBe(2)
  })

  it('pads modulator rows to the number of splits', () => {
    const base = initOneShot()
    base.splitScenes = [initOneShotSplit(), initOneShotSplit(), initOneShotSplit()]
    base.modulators[0].splitModulations = [{}]
    const shot = normalizeOneShots({ ids: ['a'], byId: { a: base } }).byId.a
    expect(shot.modulators[0].splitModulations).toHaveLength(3)
  })

  it('is idempotent', () => {
    const once = normalizeOneShots({ ids: ['a'], byId: { a: { beats: 0.01 } } })
    const twice = normalizeOneShots(JSON.parse(JSON.stringify(once)))
    expect(twice).toEqual(once)
  })

  it.fails('BUG-D5: does not mutate frozen (Immer) input', () => {
    // Redux state is frozen by Immer; normalizeOneShots writes into its argument
    // (src.ids = ..., shot.beats = ...), so loading a save after any control
    // action throws "Cannot assign to read only property".
    const frozen = deepFreeze({
      ids: ['a'],
      byId: { a: initOneShot() },
      editingId: 'a',
      playing: [],
    })
    expect(() => normalizeOneShots(frozen)).not.toThrow()
  })
})
