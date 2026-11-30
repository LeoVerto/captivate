import { beforeEach, describe, expect, it } from 'vitest'
import { mulberry32, seedRandom } from 'test/helpers/determinism'
import {
  __getAutoSceneTrackerForTest,
  __resetAutoSceneTrackersForTest,
  getAutoSceneTargetEnergy,
  handleAutoScene,
  pickSceneByClosestEnergy,
  resolveLightAutoSceneCueId,
} from './autoScene'
import { initAudioEngineMetrics, type AudioEngineMetrics } from './audioEngine'
import { initTimeState, type TimeState } from './TimeState'
import type { AutoScene_t, LightScenes_t } from './Scenes'

// Array.prototype.at is es2022; tsconfig.json (npm run typecheck) targets es2021.
const lastOf = <T,>(xs: readonly T[]): T | undefined => xs[xs.length - 1]

function autoOf(overrides: Partial<AutoScene_t> = {}): AutoScene_t {
  return {
    enabled: true,
    epicness: 0.5,
    period: 1,
    energyMatchEnabled: false,
    matchAudioEnergy: false,
    ...overrides,
  }
}

function time(beats: number, quantum = 4): TimeState {
  return { ...initTimeState(), beats, quantum, isPlaying: true }
}

interface Rig {
  light: { active: string; ids: string[]; byId: Record<string, { autoEnabled: boolean; epicness: number }>; auto: AutoScene_t }
  visual: { active: string; ids: string[]; byId: Record<string, { autoEnabled: boolean }>; auto: AutoScene_t }
  lightCalls: string[]
  visualCalls: string[]
  audio: AudioEngineMetrics
  beats: number
  tick: (to: number, quantum?: number) => void
}

function makeRig(): Rig {
  const rig: Rig = {
    light: {
      active: 'a',
      ids: ['a', 'b', 'c'],
      byId: {
        a: { autoEnabled: true, epicness: 0.1 },
        b: { autoEnabled: true, epicness: 0.5 },
        c: { autoEnabled: true, epicness: 0.9 },
      },
      auto: autoOf(),
    },
    visual: {
      active: 'x',
      ids: ['x', 'y'],
      byId: { x: { autoEnabled: true }, y: { autoEnabled: true } },
      auto: autoOf({ enabled: false }),
    },
    lightCalls: [],
    visualCalls: [],
    audio: initAudioEngineMetrics(),
    beats: 0,
    tick(to, quantum = 4) {
      const last = rig.beats
      handleAutoScene(
        { time: time(last, quantum), audio: rig.audio } as never,
        time(to, quantum),
        { control: { light: rig.light, visual: rig.visual } } as never,
        (id) => rig.lightCalls.push(id),
        (id) => rig.visualCalls.push(id)
      )
      rig.beats = to
    },
  }
  return rig
}

/** Walk the clock in small steps; mimics a scene change landing in redux one tick later. */
function advance(rig: Rig, to: number, step = 0.05, reflect = true) {
  while (rig.beats < to - 1e-9) {
    const before = rig.lightCalls.length
    rig.tick(Math.min(to, rig.beats + step))
    if (reflect && rig.lightCalls.length > before) {
      rig.light.active = rig.lightCalls[rig.lightCalls.length - 1]
    }
  }
}

beforeEach(() => {
  __resetAutoSceneTrackersForTest()
  seedRandom(11)
})

describe('pickSceneByClosestEnergy', () => {
  const epic = (map: Record<string, number | undefined>) => (id: string) => map[id]

  it('picks the closest epicness', () => {
    const pick = pickSceneByClosestEnergy(['a', 'b', 'c'], 'x', 0.8, epic({ a: 0.1, b: 0.5, c: 0.9 }))
    expect(pick).toBe('c')
    expect(pickSceneByClosestEnergy(['a', 'b', 'c'], 'x', 0.05, epic({ a: 0.1, b: 0.5, c: 0.9 }))).toBe('a')
  })

  it('breaks ties randomly but only among the tied scenes, preferring a change', () => {
    const picks = new Set<string>()
    for (let i = 0; i < 60; i++) {
      picks.add(pickSceneByClosestEnergy(['a', 'b', 'c'], 'a', 0.5, epic({ a: 0.5, b: 0.5, c: 0.9 })))
    }
    expect(picks).toEqual(new Set(['b'])) // current 'a' is excluded from the tie
  })

  it('may return the current scene when it is the only tie', () => {
    expect(pickSceneByClosestEnergy(['a', 'b'], 'a', 0.1, epic({ a: 0.1, b: 0.9 }))).toBe('a')
  })

  it('skips scenes with missing or non-finite epicness', () => {
    expect(pickSceneByClosestEnergy(['a', 'b'], 'x', 0.5, epic({ a: undefined, b: NaN }))).toBe('x')
    expect(pickSceneByClosestEnergy(['a', 'b'], 'x', 0.5, epic({ a: undefined, b: 0.2 }))).toBe('b')
  })

  it('returns the current scene for an empty candidate list', () => {
    expect(pickSceneByClosestEnergy([], 'cur', 0.5, () => 0.5)).toBe('cur')
  })

  it('clamps the target and the epicness values into 0..1', () => {
    expect(pickSceneByClosestEnergy(['a', 'b'], 'x', 5, epic({ a: 2, b: 0.4 }))).toBe('a')
    expect(pickSceneByClosestEnergy(['a', 'b'], 'x', NaN, epic({ a: 0.05, b: 0.4 }))).toBe('a')
  })

  it('result is always one of the candidates or the current id (property)', () => {
    const rng = mulberry32(5)
    for (let i = 0; i < 300; i++) {
      const ids = Array.from({ length: Math.floor(rng() * 6) }, (_, n) => `s${n}`)
      const epicness = Object.fromEntries(ids.map((id) => [id, rng() < 0.1 ? undefined : rng()]))
      const pick = pickSceneByClosestEnergy(ids, 's0', rng() * 1.4 - 0.2, (id) => epicness[id])
      expect([...ids, 's0']).toContain(pick)
    }
  })
})

describe('getAutoSceneTargetEnergy', () => {
  const audio = (energyLevel: number, enabled = true): AudioEngineMetrics => ({
    ...initAudioEngineMetrics(),
    enabled,
    energyLevel,
  })

  it('uses live audio energy only when matching audio and audio is on', () => {
    expect(getAutoSceneTargetEnergy(autoOf({ matchAudioEnergy: true, epicness: 0.2 }), audio(0.8))).toBe(0.8)
    expect(getAutoSceneTargetEnergy(autoOf({ matchAudioEnergy: true, epicness: 0.2 }), audio(0.8, false))).toBe(0.2)
    expect(getAutoSceneTargetEnergy(autoOf({ matchAudioEnergy: false, epicness: 0.2 }), audio(0.8))).toBe(0.2)
  })

  it('clamps and repairs non-finite values', () => {
    expect(getAutoSceneTargetEnergy(autoOf({ epicness: 4 }), audio(0))).toBe(1)
    expect(getAutoSceneTargetEnergy(autoOf({ epicness: NaN }), audio(0))).toBe(0)
    expect(getAutoSceneTargetEnergy(autoOf({ matchAudioEnergy: true }), audio(NaN))).toBe(0)
  })
})

describe('resolveLightAutoSceneCueId', () => {
  const light = (over: Partial<AutoScene_t> = {}, active = 'a'): LightScenes_t =>
    ({
      active,
      ids: ['a', 'b', 'c'],
      byId: {
        a: { autoEnabled: true, epicness: 0.1 },
        b: { autoEnabled: false, epicness: 0.5 },
        c: { autoEnabled: true, epicness: 0.9 },
      },
      auto: autoOf({ energyMatchEnabled: true, ...over }),
    }) as never

  it('is null unless auto and energy matching are both on', () => {
    expect(resolveLightAutoSceneCueId(light({ enabled: false }), 0.9)).toBeNull()
    expect(resolveLightAutoSceneCueId(light({ energyMatchEnabled: false }), 0.9)).toBeNull()
  })

  it('names the best auto-enabled scene, or null when that is the active one', () => {
    expect(resolveLightAutoSceneCueId(light(), 0.95)).toBe('c')
    expect(resolveLightAutoSceneCueId(light(), 0.05)).toBeNull() // already on 'a'
    expect(resolveLightAutoSceneCueId(light({}, 'c'), 0.5)).toBe('a') // scene b is not auto-enabled
  })

  it('is null with no auto-enabled scenes', () => {
    const scenes = light()
    for (const id of scenes.ids) scenes.byId[id].autoEnabled = false
    expect(resolveLightAutoSceneCueId(scenes, 0.5)).toBeNull()
  })
})

describe('handleAutoScene: stepping', () => {
  it('does nothing while disabled', () => {
    const rig = makeRig()
    rig.light.auto.enabled = false
    advance(rig, 64)
    expect(rig.lightCalls).toEqual([])
  })

  it('does not switch on the first boundary after a manual pick (needs a full period since the pick)', () => {
    const rig = makeRig()
    rig.light.auto = autoOf({ period: 2 }) // 8 beats per scene at quantum 4
    advance(rig, 0.5) // tracker adopts the active scene at ~0.05
    advance(rig, 7.99)
    expect(rig.lightCalls).toEqual([])
  })

  it('switches on quantum*period boundaries, to a different scene each time', () => {
    const rig = makeRig()
    rig.light.auto = autoOf({ period: 1 }) // every 4 beats
    advance(rig, 0.1)
    const switchBeats: number[] = []
    let seen = 0
    while (rig.beats < 80) {
      rig.tick(rig.beats + 0.05)
      if (rig.lightCalls.length > seen) {
        seen = rig.lightCalls.length
        switchBeats.push(rig.beats)
        rig.light.active = rig.lightCalls[seen - 1]
      }
    }
    // Dwell is 1 or 2 periods (see BUG-U4-14), so 80 beats gives 10..20 switches.
    // TODO(BUG-U4-14): once fixed, tighten this to >= 18 (the it.fails companion below
    // asserts the tight bound and will start failing as a reminder).
    expect(rig.lightCalls.length).toBeGreaterThanOrEqual(9)
    let previous = 'a'
    for (const id of rig.lightCalls) {
      expect(id).not.toBe(previous)
      expect(['a', 'b', 'c']).toContain(id)
      previous = id
    }
    // Every switch is issued on a tick that has just crossed a 4-beat boundary.
    for (const beat of switchBeats) {
      expect(beat % 4).toBeLessThan(0.06)
    }
  })

  it.fails('BUG-U4-14: 80 beats at a 4-beat auto period give about 19 switches (tight bound)', () => {
    const rig = makeRig()
    rig.light.auto = autoOf({ period: 1 })
    advance(rig, 0.1)
    advance(rig, 80)
    expect(rig.lightCalls.length).toBeGreaterThanOrEqual(18)
  })

  it.fails('BUG-U4-14: switch spacing is one period (4 beats here), not randomly 1 or 2 periods', () => {
    // Real cadence: 90 Hz ticks at a non-round tempo. tracker.beats records the
    // tick that handled the previous switch (boundary + up to one tick), so the
    // `beats - tracker.beats >= beatsPerScene` test at the next boundary fails
    // whenever that tick lands earlier in its frame; the switch slips a whole period.
    const light = {
      active: 'a',
      ids: ['a', 'b'],
      byId: { a: { autoEnabled: true, epicness: 0 }, b: { autoEnabled: true, epicness: 0 } },
      auto: autoOf({ period: 1 }),
    }
    const visual = { active: 'x', ids: ['x'], byId: { x: { autoEnabled: true } }, auto: autoOf({ enabled: false }) }
    const stepBeats = 127.3 / 60 / 90
    const switches: number[] = []
    let beats = 0
    for (let i = 0; i < 90 * 90; i++) {
      const next = beats + stepBeats
      handleAutoScene(
        { time: time(beats), audio: initAudioEngineMetrics() } as never,
        time(next),
        { control: { light, visual } } as never,
        (id) => {
          switches.push(next)
          light.active = id
        },
        () => undefined
      )
      beats = next
    }
    const gaps = switches.slice(1).map((beat, i) => beat - switches[i])
    expect(gaps.length).toBeGreaterThan(5)
    for (const gap of gaps) {
      expect(gap).toBeGreaterThan(3.9)
      expect(gap).toBeLessThan(4.1)
    }
  })

  it('the period scales with the quantum', () => {
    const slow = makeRig()
    slow.light.auto = autoOf({ period: 1 })
    slow.tick(0.1, 8)
    while (slow.beats < 40) {
      const before = slow.lightCalls.length
      slow.tick(slow.beats + 0.05, 8)
      if (slow.lightCalls.length > before) slow.light.active = lastOf(slow.lightCalls)!
    }
    // quantum 8 x period 1 = 8 beats per scene; dwell is 1-2 periods (BUG-U4-14).
    expect(slow.lightCalls.length).toBeGreaterThanOrEqual(2)
    expect(slow.lightCalls.length).toBeLessThanOrEqual(5)
  })

  it('waits for the previous auto switch to land in redux before choosing again', () => {
    const rig = makeRig()
    advance(rig, 0.1)
    advance(rig, 30, 0.05, false) // switches are dispatched but never reflected in `active`
    expect(rig.lightCalls).toHaveLength(1)
    expect(__getAutoSceneTrackerForTest('light').pendingAutoScene).toBe(rig.lightCalls[0])
  })

  it('once the dispatched scene becomes active the tracker resumes', () => {
    const rig = makeRig()
    advance(rig, 0.1)
    advance(rig, 8.5, 0.05, false)
    expect(rig.lightCalls).toHaveLength(1)
    rig.light.active = rig.lightCalls[0]
    rig.tick(rig.beats + 0.05)
    expect(__getAutoSceneTrackerForTest('light').pendingAutoScene).toBeNull()
    advance(rig, 16)
    expect(rig.lightCalls.length).toBeGreaterThan(1)
  })

  it('a manual scene change restarts the timer', () => {
    const rig = makeRig()
    advance(rig, 0.1)
    advance(rig, 6) // one auto switch around beat 4
    const before = rig.lightCalls.length
    rig.light.active = 'c' // operator picks a scene
    rig.tick(rig.beats + 0.05)
    expect(__getAutoSceneTrackerForTest('light').scene).toBe('c')
    advance(rig, 7.9) // < 4 beats later: boundary at 8 is too soon after the pick at ~6
    expect(rig.lightCalls.length).toBe(before)
    advance(rig, 12.1)
    expect(rig.lightCalls.length).toBe(before + 1)
  })

  it('with a single auto-enabled scene that is already active nothing is dispatched', () => {
    const rig = makeRig()
    rig.light.byId.b.autoEnabled = false
    rig.light.byId.c.autoEnabled = false
    advance(rig, 0.1)
    advance(rig, 40)
    expect(rig.lightCalls).toEqual([])
  })

  it('with no auto-enabled scenes nothing is dispatched', () => {
    const rig = makeRig()
    for (const id of rig.light.ids) rig.light.byId[id].autoEnabled = false
    advance(rig, 0.1)
    advance(rig, 40)
    expect(rig.lightCalls).toEqual([])
  })

  it('energy matching picks the scene closest to the target energy', () => {
    const rig = makeRig()
    rig.light.auto = autoOf({ energyMatchEnabled: true, epicness: 0.95 })
    advance(rig, 0.1)
    advance(rig, 8.5)
    expect(rig.lightCalls[0]).toBe('c')
  })

  it('energy matching follows live audio energy when asked', () => {
    const rig = makeRig()
    rig.light.auto = autoOf({ energyMatchEnabled: true, matchAudioEnergy: true, epicness: 0.95 })
    rig.audio = { ...initAudioEngineMetrics(), enabled: true, energyLevel: 0.05 }
    advance(rig, 0.1)
    rig.light.active = 'b'
    advance(rig, 12.5)
    expect(rig.lightCalls[0]).toBe('a')
  })

  it('drives visual scenes independently with random picks', () => {
    const rig = makeRig()
    rig.visual.auto = autoOf({ enabled: true })
    const seen: string[] = []
    const run = () => {
      const last = rig.beats
      const next = last + 0.05
      handleAutoScene(
        { time: time(last), audio: rig.audio } as never,
        time(next),
        { control: { light: rig.light, visual: rig.visual } } as never,
        () => undefined,
        (id) => {
          seen.push(id)
          rig.visual.active = id
        }
      )
      rig.beats = next
    }
    run()
    while (rig.beats < 20) run()
    expect(seen.length).toBeGreaterThanOrEqual(3)
    for (let i = 1; i < seen.length; i++) expect(seen[i]).not.toBe(seen[i - 1])
  })

  it('does not fire for a stalled clock', () => {
    const rig = makeRig()
    advance(rig, 8.05)
    const calls = rig.lightCalls.length
    for (let i = 0; i < 50; i++) rig.tick(8.05)
    expect(rig.lightCalls.length).toBe(calls)
  })

  it('reset helper gives fresh trackers', () => {
    const rig = makeRig()
    advance(rig, 6)
    __resetAutoSceneTrackersForTest()
    expect(__getAutoSceneTrackerForTest('light')).toEqual({ beats: 0, scene: '', pendingAutoScene: null })
    expect(__getAutoSceneTrackerForTest('visual')).toEqual({ beats: 0, scene: '', pendingAutoScene: null })
  })

  it.fails('BUG-U4-15: auto scenes keep advancing after the beat clock rewinds', () => {
    // Link beats can jump backwards (session restart / peer re-align). The
    // tracker keeps the old, larger `beats` timestamp, so
    // `beats - tracker.beats >= beatsPerScene` stays false until the clock has
    // climbed back past where it was: auto scenes stall for the whole gap.
    const rig = makeRig()
    rig.light.auto = autoOf({ period: 1 })
    rig.tick(1000.05)
    rig.beats = 1000.05
    advance(rig, 1010) // scenes are changing at beat ~1000
    expect(rig.lightCalls.length).toBeGreaterThan(0)
    const before = rig.lightCalls.length
    rig.beats = 0 // clock rewinds to 0
    rig.tick(0.05)
    advance(rig, 24)
    expect(rig.lightCalls.length).toBeGreaterThan(before)
  })
})
