import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import {
  __resetModulationStateForTest,
  activeInterModParamKeys,
  activeSplitModulationEntries,
  effectiveLfosAtSplit,
  getModulatorLfoValue,
  getOutputParams,
  initModulator,
  interModPropsForShape,
  intermodIncomingSources,
  intermodOutgoingTargets,
  intermodPropsIncoming,
  intermodSourceAccentColor,
  isAudioLfoShape,
  isInterModPropValidForShape,
  modOutgoingIntermod,
  modulatorIsUsedInScene,
  normSplitShapingForStore,
  pruneUnusedModulators,
  remapModulatorInterModAfterRemoval,
  SPLIT_MOD_MAX_STAIR_STEPS,
  type ModManualAnchor,
  type Modulator,
  type SplitModShaping,
} from './modulation'
import { GetSin, LfoShape, type Lfo } from './oscillator'
import { initAudioEngineMetrics, type AudioEngineMetrics } from './audioEngine'
import type { Modulation } from './params'

interface TestScene {
  splitScenes: Array<{
    baseParams: Modulation
    modManualAnchors?: Partial<Record<string, ModManualAnchor>>
    splitModShaping?: SplitModShaping
  }>
  modulators: Modulator[]
}

function lfoOf(shape: LfoShape, overrides: Partial<Lfo> = {}): Lfo {
  return { ...GetSin(), shape, ...overrides }
}

/** Square LFO (50% duty, period 4): 1 at beats [0,2), 0 at [2,4). */
function squareLfo(overrides: Partial<Lfo> = {}): Lfo {
  return lfoOf(LfoShape.Square, overrides)
}

function modulatorOf(
  lfo: Lfo,
  splitModulations: Modulation[],
  lfoInterModulation?: Modulation
): Modulator {
  return {
    lfo,
    splitModulations,
    ...(lfoInterModulation ? { lfoInterModulation } : {}),
  }
}

function sceneOf(
  base: Modulation,
  modulators: Modulator[],
  extra: Partial<TestScene['splitScenes'][number]> = {}
): TestScene {
  return { splitScenes: [{ baseParams: base, ...extra }], modulators }
}

function audioOn(level: number, extra: Partial<AudioEngineMetrics> = {}): AudioEngineMetrics {
  return {
    ...initAudioEngineMetrics(),
    enabled: true,
    energyLevel: level,
    inputLevel: level,
    spectrum: Array.from({ length: 64 }, () => level),
    ...extra,
  }
}

beforeEach(() => {
  __resetModulationStateForTest()
})

afterEach(() => {
  __resetModulationStateForTest()
})

describe('getOutputParams: matrix math', () => {
  it('with no modulators it returns the defaults overlaid with the base params', () => {
    const out = getOutputParams(1, sceneOf({ hue: 0.9, x: 0.3 }, []), 0, ['hue', 'x', 'saturation'])
    expect(out.hue).toBe(0.9)
    expect(out.x).toBe(0.3)
    expect(out.saturation).toBe(0.5) // default output param
  })

  it('amount 0.5 (neutral) and a missing amount leave params unchanged', () => {
    for (const modulation of [{ hue: 0.5 }, {}]) {
      const scene = sceneOf({ hue: 0.3 }, [modulatorOf(squareLfo(), [modulation])])
      expect(getOutputParams(0, scene, 0, ['hue']).hue).toBeCloseTo(0.3, 12)
      expect(getOutputParams(3, scene, 0, ['hue']).hue).toBeCloseTo(0.3, 12)
    }
  })

  it('amount 1 pushes the param with the LFO, amount 0 inverts it (center anchor)', () => {
    const up = sceneOf({ hue: 0.5 }, [modulatorOf(squareLfo(), [{ hue: 1 }])])
    expect(getOutputParams(0, up, 0, ['hue']).hue).toBeCloseTo(1, 12) // LFO high
    expect(getOutputParams(3, up, 0, ['hue']).hue).toBeCloseTo(0, 12) // LFO low

    const down = sceneOf({ hue: 0.5 }, [modulatorOf(squareLfo(), [{ hue: 0 }])])
    expect(getOutputParams(0, down, 0, ['hue']).hue).toBeCloseTo(0, 12)
    expect(getOutputParams(3, down, 0, ['hue']).hue).toBeCloseTo(1, 12)
  })

  it("'bottom' anchor: the manual value is the floor", () => {
    const scene = sceneOf(
      { hue: 0.4 },
      [modulatorOf(squareLfo(), [{ hue: 1 }])],
      { modManualAnchors: { hue: 'bottom' } }
    )
    expect(getOutputParams(3, scene, 0, ['hue']).hue).toBeCloseTo(0.4, 12) // LFO 0 -> base
    expect(getOutputParams(0, scene, 0, ['hue']).hue).toBeCloseTo(1, 12) // LFO 1 -> top
  })

  it("'top' anchor: the manual value is the ceiling", () => {
    const scene = sceneOf(
      { hue: 0.7 },
      [modulatorOf(squareLfo(), [{ hue: 1 }])],
      { modManualAnchors: { hue: 'top' } }
    )
    expect(getOutputParams(3, scene, 0, ['hue']).hue).toBeCloseTo(0.7, 12) // LFO 0 -> base
    expect(getOutputParams(0, scene, 0, ['hue']).hue).toBeCloseTo(0, 12) // LFO 1 -> pulled to 0
  })

  it('anchors with negative amounts mirror the positive behaviour', () => {
    const bottom = sceneOf(
      { hue: 0.4 },
      [modulatorOf(squareLfo(), [{ hue: 0 }])],
      { modManualAnchors: { hue: 'bottom' } }
    )
    expect(getOutputParams(0, bottom, 0, ['hue']).hue).toBeCloseTo(0.4, 12)
    expect(getOutputParams(3, bottom, 0, ['hue']).hue).toBeCloseTo(0, 12)

    const top = sceneOf(
      { hue: 0.7 },
      [modulatorOf(squareLfo(), [{ hue: 0 }])],
      { modManualAnchors: { hue: 'top' } }
    )
    expect(getOutputParams(0, top, 0, ['hue']).hue).toBeCloseTo(0.7, 12)
    expect(getOutputParams(3, top, 0, ['hue']).hue).toBeCloseTo(1, 12)
  })

  it('sums several modulators and clamps to 0..1', () => {
    const scene = sceneOf({ hue: 0.8 }, [
      modulatorOf(squareLfo(), [{ hue: 1 }]),
      modulatorOf(squareLfo(), [{ hue: 1 }]),
    ])
    expect(getOutputParams(0, scene, 0, ['hue']).hue).toBe(1)
    expect(getOutputParams(3, scene, 0, ['hue']).hue).toBe(0)
  })

  it('leaves params with no base and no default untouched (still absent)', () => {
    const scene = sceneOf({}, [modulatorOf(squareLfo(), [{ x: 1 }])])
    expect('x' in getOutputParams(0, scene, 0, ['x'])).toBe(false)
  })

  it('moverMode is clamped to 0..2, not 0..1', () => {
    const scene = sceneOf({ moverMode: 2 }, [modulatorOf(squareLfo(), [{ moverMode: 1 }])])
    expect(getOutputParams(3, scene, 0, ['moverMode']).moverMode).toBe(1.5)
    const high = sceneOf({ moverMode: 2.5 }, [])
    // Without modulation the base passes through the 0..2 clamp.
    expect(getOutputParams(0, high, 0, ['moverMode']).moverMode).toBe(2)
  })

  it('only modulates the requested param keys', () => {
    const scene = sceneOf({ hue: 0.5, saturation: 0.5 }, [
      modulatorOf(squareLfo(), [{ hue: 1, saturation: 1 }]),
    ])
    const out = getOutputParams(0, scene, 0, ['hue'])
    expect(out.hue).toBeCloseTo(1, 12)
    expect(out.saturation).toBe(0.5)
  })

  it('splits are independent: each uses its own modulation row', () => {
    const scene: TestScene = {
      splitScenes: [{ baseParams: { hue: 0.5 } }, { baseParams: { hue: 0.5 } }],
      modulators: [modulatorOf(squareLfo(), [{ hue: 1 }, {}])],
    }
    expect(getOutputParams(0, scene, 0, ['hue']).hue).toBeCloseTo(1, 12)
    expect(getOutputParams(0, scene, 1, ['hue']).hue).toBeCloseTo(0.5, 12)
  })

  it('invertModulation mirrors the LFO driver', () => {
    const scene = sceneOf(
      { hue: 0.5 },
      [modulatorOf(squareLfo(), [{ hue: 1 }])],
      { splitModShaping: { invertModulation: true } }
    )
    expect(getOutputParams(0, scene, 0, ['hue']).hue).toBeCloseTo(0, 12)
    expect(getOutputParams(3, scene, 0, ['hue']).hue).toBeCloseTo(1, 12)
  })

  it('modulationStairSteps quantises the LFO into N levels', () => {
    const lfo = lfoOf(LfoShape.Ramp, { period: 4 })
    const scene = sceneOf(
      { hue: 0.5 },
      [modulatorOf(lfo, [{ hue: 1 }])],
      { splitModShaping: { modulationStairSteps: 3 } }
    )
    // Driver levels are 0, .5, 1 -> hue = 0.5 + (L*2-1)/2 = 0, .5, 1.
    const seen = new Set<number>()
    for (let beats = 0; beats < 4; beats += 0.05) {
      seen.add(Number((getOutputParams(beats, scene, 0, ['hue']).hue as number).toFixed(9)))
    }
    expect([...seen].sort()).toEqual([0, 0.5, 1])
  })

  it('phaseOffsetBeats shifts the whole split clock', () => {
    const lfo = lfoOf(LfoShape.Ramp, { period: 4 })
    const mods = [modulatorOf(lfo, [{ hue: 1 }])]
    const shifted = sceneOf({ hue: 0.5 }, mods, { splitModShaping: { phaseOffsetBeats: 1 } })
    const plain = sceneOf({ hue: 0.5 }, mods)
    expect(getOutputParams(1, shifted, 0, ['hue']).hue).toBeCloseTo(
      getOutputParams(2, plain, 0, ['hue']).hue as number,
      12
    )
  })

  it('does not mutate the scene', () => {
    const scene = sceneOf({ hue: 0.5 }, [
      modulatorOf(squareLfo(), [{ hue: 1 }], { 'intermod:lfo:1:period': 1 }),
      modulatorOf(squareLfo(), [{}]),
    ])
    const before = JSON.stringify(scene)
    getOutputParams(1, scene, 0, ['hue'])
    expect(JSON.stringify(scene)).toBe(before)
  })

  it('outputs stay finite and within range for random scenes (property)', () => {
    const rng = mulberry32(77)
    const shapes = [LfoShape.Sin, LfoShape.Ramp, LfoShape.Square, LfoShape.Saw, LfoShape.Noise]
    const anchors: ModManualAnchor[] = ['center', 'bottom', 'top']
    const params = ['hue', 'saturation', 'brightness', 'intensity', 'strobe']
    for (let i = 0; i < 1500; i++) {
      const modulators = Array.from({ length: 1 + Math.floor(rng() * 3) }, () => {
        const lfo = lfoOf(shapes[Math.floor(rng() * shapes.length)], {
          skew: rng(),
          flip: rng(),
          period: 0.25 + rng() * 16,
          phaseShift: rng(),
          sinePeakWidth: rng(),
          rampCurve: rng(),
          squareDuty: rng(),
          sawFlatten: rng(),
          noiseSeed: rng(),
          noiseSmoothing: rng(),
        })
        const row: Modulation = {}
        for (const param of params) {
          if (rng() < 0.7) row[param] = rng()
        }
        return modulatorOf(lfo, [row])
      })
      const base: Modulation = {}
      const modManualAnchors: Partial<Record<string, ModManualAnchor>> = {}
      for (const param of params) {
        base[param] = rng()
        modManualAnchors[param] = anchors[Math.floor(rng() * 3)]
      }
      const scene = sceneOf(base, modulators, {
        modManualAnchors,
        splitModShaping: {
          invertModulation: rng() < 0.3,
          modulationStairSteps: rng() < 0.3 ? 2 + Math.floor(rng() * 40) : undefined,
          phaseOffsetBeats: rng() < 0.3 ? rng() * 8 - 4 : undefined,
        },
      })
      const out = getOutputParams(rng() * 64, scene, 0, params)
      for (const param of params) {
        const value = out[param] as number
        expect(Number.isFinite(value)).toBe(true)
        expect(value).toBeGreaterThanOrEqual(0)
        expect(value).toBeLessThanOrEqual(1)
      }
    }
  })

  it.fails('BUG-U4-02: a modulator missing its row for this split must not throw', () => {
    // fixState/normalizeOneShots pad splitModulations, but getOutputParams runs
    // in the 90 Hz loop and dereferences the row unguarded.
    const scene: TestScene = {
      splitScenes: [{ baseParams: { hue: 0.5 } }],
      modulators: [modulatorOf(squareLfo(), [])],
    }
    expect(() => getOutputParams(0, scene, 0, ['hue'])).not.toThrow()
  })
})

describe('inter-modulation (LFO -> LFO)', () => {
  function twoLfoScene(imKey: string, amount: number, target: Lfo = lfoOf(LfoShape.Ramp)): TestScene {
    return sceneOf({ hue: 0.5 }, [
      modulatorOf(squareLfo(), [{}], { [imKey]: amount }),
      modulatorOf(target, [{ hue: 1 }]),
    ])
  }

  it('period is scaled by 2^(2*delta): source high doubles it, source low halves it', () => {
    const scene = twoLfoScene('intermod:lfo:1:period', 1, lfoOf(LfoShape.Ramp, { period: 4 }))
    const high = effectiveLfosAtSplit(scene, 0, 0, initAudioEngineMetrics())
    const low = effectiveLfosAtSplit(scene, 0, 3, initAudioEngineMetrics())
    expect(high[1].period).toBeCloseTo(8, 9)
    expect(low[1].period).toBeCloseTo(2, 9)
    expect(high[0].period).toBe(4) // the source is not a target
  })

  it('neutral amount (0.5) changes nothing', () => {
    const scene = twoLfoScene('intermod:lfo:1:period', 0.5)
    expect(effectiveLfosAtSplit(scene, 0, 0, initAudioEngineMetrics())[1].period).toBe(4)
  })

  it('period is clamped to 0.125..64', () => {
    const slow = twoLfoScene('intermod:lfo:1:period', 1, lfoOf(LfoShape.Ramp, { period: 60 }))
    expect(effectiveLfosAtSplit(slow, 0, 0, initAudioEngineMetrics())[1].period).toBe(64)
    const fast = twoLfoScene('intermod:lfo:1:period', 1, lfoOf(LfoShape.Ramp, { period: 0.13 }))
    expect(effectiveLfosAtSplit(fast, 0, 3, initAudioEngineMetrics())[1].period).toBeGreaterThanOrEqual(0.125)
  })

  it('a period of 0 on the target is repaired to a positive value before scaling', () => {
    const scene = twoLfoScene('intermod:lfo:1:period', 1, lfoOf(LfoShape.Ramp, { period: 0 }))
    const period = effectiveLfosAtSplit(scene, 0, 0, initAudioEngineMetrics())[1].period
    expect(period).toBeGreaterThan(0)
  })

  it('plain props (skew, rampCurve) are offset and clamped to 0..1', () => {
    const scene = twoLfoScene('intermod:lfo:1:rampCurve', 1, lfoOf(LfoShape.Ramp, { rampCurve: 0.8 }))
    expect(effectiveLfosAtSplit(scene, 0, 0, initAudioEngineMetrics())[1].rampCurve).toBe(1)
    expect(effectiveLfosAtSplit(scene, 0, 3, initAudioEngineMetrics())[1].rampCurve).toBeCloseTo(0.3, 12)
  })

  it('ignores self-targets, unknown indexes, unknown props and props invalid for the shape', () => {
    const base = lfoOf(LfoShape.Sin)
    const scene = sceneOf({ hue: 0.5 }, [
      modulatorOf(squareLfo(), [{}], {
        'intermod:lfo:0:skew': 1, // self
        'intermod:lfo:9:skew': 1, // no such target
        'intermod:lfo:1:bogus': 1, // unknown prop
        'intermod:lfo:1:rampCurve': 1, // not valid for a Sin target
        'intermod:lfo:x:skew': 1, // malformed
        'not-intermod': 1,
      }),
      modulatorOf(base, [{}]),
    ])
    const effective = effectiveLfosAtSplit(scene, 0, 0, initAudioEngineMetrics())
    expect(effective[0]).toEqual(scene.modulators[0].lfo)
    expect(effective[1]).toEqual(base)
  })

  it('does not mutate the source LFO definitions', () => {
    const scene = twoLfoScene('intermod:lfo:1:period', 1)
    const before = JSON.stringify(scene.modulators.map((m) => m.lfo))
    effectiveLfosAtSplit(scene, 0, 0, initAudioEngineMetrics())
    expect(JSON.stringify(scene.modulators.map((m) => m.lfo))).toBe(before)
  })

  it('routes through getOutputParams (a faster target changes the output)', () => {
    const scene = twoLfoScene('intermod:lfo:1:period', 1, lfoOf(LfoShape.Ramp, { period: 4 }))
    const plain = twoLfoScene('intermod:lfo:1:period', 0.5, lfoOf(LfoShape.Ramp, { period: 4 }))
    // Source high at beats 1 -> target period 8 -> ramp phase 1/8 instead of 1/4.
    expect(getOutputParams(1, scene, 0, ['hue']).hue).toBeCloseTo(0.5 + (0.125 * 2 - 1) / 2, 6)
    expect(getOutputParams(1, plain, 0, ['hue']).hue).toBeCloseTo(0.5 + (0.25 * 2 - 1) / 2, 6)
  })

  it('audioMax stays above the threshold and under the shape ceiling', () => {
    const target = lfoOf(LfoShape.AudioBand, { audioMax: 0.6, audioThreshold: 0.3 })
    const scene = twoLfoScene('intermod:lfo:1:audioMax', 1, target)
    const low = effectiveLfosAtSplit(scene, 0, 3, initAudioEngineMetrics())[1]
    expect(low.audioMax).toBeGreaterThanOrEqual(low.audioThreshold + 0.01 - 1e-12)
    const high = effectiveLfosAtSplit(scene, 0, 0, initAudioEngineMetrics())[1]
    expect(high.audioMax).toBeLessThanOrEqual(0.65) // AUDIO_BAND_MAX_LEVEL_UI
  })

  it('audio band cutoffs stay inside slider bounds and keep a minimum gap', () => {
    const target = lfoOf(LfoShape.AudioBand, { audioBandLowHz: 100, audioBandHighHz: 110 })
    const scene = sceneOf({}, [
      modulatorOf(squareLfo(), [{}], {
        'intermod:lfo:1:audioBandLowHz': 1,
        'intermod:lfo:1:audioBandHighHz': 0,
      }),
      modulatorOf(target, [{}]),
    ])
    const audio = audioOn(0.5)
    for (const beats of [0, 3]) {
      const lfo = effectiveLfosAtSplit(scene, 0, beats, audio)[1]
      expect(lfo.audioBandHighHz - lfo.audioBandLowHz).toBeGreaterThanOrEqual(20 - 1e-9)
      expect(lfo.audioBandLowHz).toBeGreaterThanOrEqual(20)
      expect(lfo.audioBandHighHz).toBeLessThanOrEqual(audio.nyquistHz)
    }
  })

  it('band props repair non-finite cutoff values', () => {
    const target = lfoOf(LfoShape.AudioBand, { audioBandLowHz: NaN, audioBandHighHz: NaN })
    const scene = sceneOf({}, [
      modulatorOf(squareLfo(), [{}], {
        'intermod:lfo:1:audioBandLowHz': 1,
        'intermod:lfo:1:audioBandHighHz': 1,
      }),
      modulatorOf(target, [{}]),
    ])
    const lfo = effectiveLfosAtSplit(scene, 0, 0, audioOn(0.5))[1]
    expect(Number.isFinite(lfo.audioBandLowHz)).toBe(true)
    expect(Number.isFinite(lfo.audioBandHighHz)).toBe(true)
  })

  it('per-split phase offsets feed the source LFO clock', () => {
    const scene: TestScene = {
      splitScenes: [
        { baseParams: {} },
        { baseParams: {}, splitModShaping: { phaseOffsetBeats: 3 } },
      ],
      modulators: [
        modulatorOf(squareLfo(), [{}, {}], { 'intermod:lfo:1:period': 1 }),
        modulatorOf(lfoOf(LfoShape.Ramp, { period: 4 }), [{}, {}]),
      ],
    }
    // Split 0 at beat 0: source high -> period 8. Split 1 at beat 0+3: source low -> 2.
    expect(effectiveLfosAtSplit(scene, 0, 0, initAudioEngineMetrics())[1].period).toBeCloseTo(8, 9)
    expect(effectiveLfosAtSplit(scene, 1, 0, initAudioEngineMetrics())[1].period).toBeCloseTo(2, 9)
  })
})

describe('audio LFOs', () => {
  const bandLfo = (over: Partial<Lfo> = {}) =>
    lfoOf(LfoShape.AudioBand, {
      audioThreshold: 0,
      audioMax: 1,
      audioAttack: 0.35,
      audioDecay: 0.55,
      audioBandSmoothing: 0,
      ...over,
    })
  const energyLfo = (over: Partial<Lfo> = {}) =>
    lfoOf(LfoShape.AudioEnergy, { audioThreshold: 0, audioMax: 1, ...over })

  it('isAudioLfoShape identifies the audio shapes', () => {
    expect(isAudioLfoShape(LfoShape.AudioBand)).toBe(true)
    expect(isAudioLfoShape(LfoShape.AudioEnergy)).toBe(true)
    expect(isAudioLfoShape(LfoShape.Sin)).toBe(false)
  })

  it('outputs 0 whenever audio capture is off', () => {
    for (const lfo of [bandLfo(), energyLfo()]) {
      expect(getModulatorLfoValue(lfo, 0, initAudioEngineMetrics(), 0)).toBe(0)
      expect(getModulatorLfoValue(lfo, 1, initAudioEngineMetrics(), 0, { advance: false })).toBe(0)
    }
  })

  it('first sample after audio turns on is the thresholded raw level', () => {
    const lfo = bandLfo({ audioThreshold: 0.02, audioMax: 0.6 })
    const value = getModulatorLfoValue(lfo, 0, audioOn(0.5), 0)
    expect(value).toBeCloseTo((0.5 - 0.02) / (0.6 - 0.02), 9)
  })

  it('applies the threshold: below it the output is 0, above max it saturates at 1', () => {
    const lfo = bandLfo({ audioThreshold: 0.3, audioMax: 0.6 })
    expect(getModulatorLfoValue(lfo, 0, audioOn(0.2), 0, { scope: 'a' })).toBe(0)
    __resetModulationStateForTest()
    expect(getModulatorLfoValue(lfo, 0, audioOn(0.9), 0)).toBe(1)
  })

  it('band envelope decays with the closed-form time constant', () => {
    const lfo = bandLfo({ audioDecay: 0.55 })
    getModulatorLfoValue(lfo, 0, audioOn(0.5), 0)
    const value = getModulatorLfoValue(lfo, 0.5, audioOn(0), 0)
    const tau = 0.12 + 0.55 * 1.8
    expect(value).toBeCloseTo(0.5 * Math.exp(-0.5 / tau), 9)
  })

  it('band envelope attacks faster than it decays', () => {
    const lfo = bandLfo()
    getModulatorLfoValue(lfo, 0, audioOn(0), 0)
    const attacked = getModulatorLfoValue(lfo, 0.5, audioOn(1), 0)
    expect(attacked).toBeCloseTo(1 - Math.exp(-0.5 / (0.08 + 0.35)), 9)
    __resetModulationStateForTest()
    getModulatorLfoValue(lfo, 0, audioOn(1), 0)
    const decayed = getModulatorLfoValue(lfo, 0.5, audioOn(0), 0)
    expect(1 - decayed).toBeLessThan(attacked)
  })

  it('post-smoothing slows the band output further', () => {
    const smooth = bandLfo({ audioBandSmoothing: 1 })
    const plain = bandLfo()
    // Distinct modulator indexes keep the two envelopes apart.
    getModulatorLfoValue(smooth, 0, audioOn(0), 1)
    const smoothed = getModulatorLfoValue(smooth, 0.2, audioOn(1), 1)
    getModulatorLfoValue(plain, 0, audioOn(0), 2)
    const unsmoothed = getModulatorLfoValue(plain, 0.2, audioOn(1), 2)
    expect(smoothed).toBeLessThan(unsmoothed)
    expect(smoothed).toBeGreaterThanOrEqual(0)
  })

  it('advance:false peeks without moving the envelope', () => {
    const lfo = bandLfo()
    getModulatorLfoValue(lfo, 0, audioOn(0.5), 0)
    const peek1 = getModulatorLfoValue(lfo, 10, audioOn(0), 0, { advance: false })
    const peek2 = getModulatorLfoValue(lfo, 20, audioOn(1), 0, { advance: false })
    expect(peek1).toBeCloseTo(0.5, 9)
    expect(peek2).toBeCloseTo(0.5, 9)
  })

  it('a backwards time jump re-initialises the envelope to the current raw level', () => {
    const lfo = bandLfo()
    getModulatorLfoValue(lfo, 100, audioOn(1), 0)
    // Link beat counter reset: beats go back to 0.
    expect(getModulatorLfoValue(lfo, 0, audioOn(0.25), 0)).toBeCloseTo(0.25, 9)
  })

  it('time gaps are capped at 4 beats and non-finite beats do not poison the state', () => {
    const lfo = bandLfo({ audioDecay: 0 })
    getModulatorLfoValue(lfo, 0, audioOn(1), 0)
    const gap = getModulatorLfoValue(lfo, 1000, audioOn(0), 0)
    expect(gap).toBeCloseTo(Math.exp(-4 / 0.12), 6)
    const nan = getModulatorLfoValue(lfo, NaN, audioOn(0.3), 0)
    expect(Number.isFinite(nan)).toBe(true)
  })

  it('energy LFO follows energyLevel, ignores the spectrum, and stays within 0..1', () => {
    const lfo = energyLfo()
    expect(getModulatorLfoValue(lfo, 0, audioOn(0.4, { spectrum: [] }), 0)).toBeCloseTo(0.4, 9)
    let last = 0.4
    for (let beats = 0.1; beats < 8; beats += 0.1) {
      const value = getModulatorLfoValue(lfo, beats, audioOn(1), 0)
      expect(value).toBeGreaterThanOrEqual(last - 1e-9)
      expect(value).toBeLessThanOrEqual(1)
      last = value
    }
    expect(last).toBeGreaterThan(0.5)
  })

  it('energy LFO drops faster than it rises (drop boost)', () => {
    const lfo = energyLfo({ audioEnergySmoothing: 0.5 })
    getModulatorLfoValue(lfo, 0, audioOn(0), 0)
    const rise = getModulatorLfoValue(lfo, 1, audioOn(0.6), 0)
    __resetModulationStateForTest()
    getModulatorLfoValue(lfo, 0, audioOn(0.6), 0)
    const fall = 0.6 - getModulatorLfoValue(lfo, 1, audioOn(0), 0)
    expect(fall).toBeGreaterThan(rise)
  })

  it('energy LFO peek returns the thresholded raw value before initialisation', () => {
    const lfo = energyLfo({ audioThreshold: 0.1, audioMax: 0.5 })
    expect(getModulatorLfoValue(lfo, 0, audioOn(0.3), 0, { advance: false })).toBeCloseTo(0.5, 9)
  })

  it('no modulator index: state is tracked per LFO object', () => {
    const a = bandLfo()
    const b = bandLfo()
    getModulatorLfoValue(a, 0, audioOn(1), undefined)
    getModulatorLfoValue(b, 0, audioOn(0), undefined)
    expect(getModulatorLfoValue(a, 1, audioOn(1), undefined)).toBeGreaterThan(0.9)
    expect(getModulatorLfoValue(b, 1, audioOn(0), undefined)).toBe(0)
  })

  it('threshold/max are repaired when max <= threshold', () => {
    const lfo = bandLfo({ audioThreshold: 0.5, audioMax: 0.2 })
    const value = getModulatorLfoValue(lfo, 0, audioOn(1), 0)
    expect(value).toBe(1)
    __resetModulationStateForTest()
    const edge = bandLfo({ audioThreshold: 5, audioMax: 5 })
    const out = getModulatorLfoValue(edge, 0, audioOn(1), 0)
    expect(Number.isFinite(out)).toBe(true)
    expect(out).toBeGreaterThanOrEqual(0)
    expect(out).toBeLessThanOrEqual(1)
  })

  it('getOutputParams twice at the same beat is stable (peeks do not double-advance)', () => {
    const scene = sceneOf({ hue: 0.5 }, [
      modulatorOf(bandLfo(), [{ hue: 1 }], { 'intermod:lfo:1:skew': 1 }),
      modulatorOf(lfoOf(LfoShape.Sin), [{}]),
    ])
    const audio = audioOn(0.7)
    const first = getOutputParams(0, scene, 0, ['hue'], audio)
    getOutputParams(0.5, scene, 0, ['hue'], audio)
    const again = getOutputParams(0.5, scene, 0, ['hue'], audio)
    const once = getOutputParams(0.5, scene, 0, ['hue'], audio)
    expect(again.hue).toBeCloseTo(once.hue as number, 12)
    expect(Number.isFinite(first.hue)).toBe(true)
  })

  it('per-split envelopes are independent', () => {
    const scene: TestScene = {
      splitScenes: [{ baseParams: { hue: 0.5 } }, { baseParams: { hue: 0.5 } }],
      modulators: [modulatorOf(bandLfo(), [{ hue: 1 }, { hue: 1 }])],
    }
    getOutputParams(0, scene, 0, ['hue'], audioOn(1))
    getOutputParams(0, scene, 1, ['hue'], audioOn(0))
    const split0 = getOutputParams(0.5, scene, 0, ['hue'], audioOn(1)).hue as number
    const split1 = getOutputParams(0.5, scene, 1, ['hue'], audioOn(0)).hue as number
    expect(split0).toBeGreaterThan(split1)
  })
})

describe('audio envelope state isolation between scenes and one-shots', () => {
  const lfo = lfoOf(LfoShape.AudioBand, {
    audioThreshold: 0,
    audioMax: 1,
    audioBandLowHz: 20,
    audioBandHighHz: 20000,
  })

  it('a scope isolates envelopes while audio is OFF (the disabled path honours scope)', () => {
    // Scene envelope (no scope) is tracking a loud signal at modulator 0.
    getModulatorLfoValue(lfo, 0, audioOn(1), 0)
    // A one-shot with the same modulator index runs while audio is off. The
    // disabled path resets its state on advance; with a scope that must hit the
    // scoped slot only.
    getModulatorLfoValue(lfo, 1, initAudioEngineMetrics(), 0, { scope: 'oneshot:a' })
    // Peeking the scene envelope (audio on, silent input) still reads its old
    // level: the state was not reset. If the scope were ignored the state would
    // be re-initialised and the peek would return the silent raw level 0.
    expect(getModulatorLfoValue(lfo, 2, audioOn(0), 0, { advance: false })).toBeCloseTo(1, 9)
  })

  it.fails('BUG-U4-01: a one-shot scope does not share the scene envelope when audio is ON', () => {
    // Scene (no scope) is tracking a loud signal at modulator 0...
    getModulatorLfoValue(lfo, 0, audioOn(1), 0)
    // ...a one-shot starting on the same modulator index with silence must
    // get its own envelope and read 0, not inherit the scene's level.
    const shot = getModulatorLfoValue(lfo, 0, audioOn(0), 0, { scope: 'oneshot:a' })
    expect(shot).toBe(0)
  })

  it.fails('BUG-U4-01: the scene envelope is not disturbed by a one-shot using the same index', () => {
    getModulatorLfoValue(lfo, 0, audioOn(1), 0)
    getModulatorLfoValue(lfo, 4, audioOn(0), 0, { scope: 'oneshot:a' }) // one-shot drags it down
    // Scene peeks its own envelope: it should still be 1 (nothing advanced it).
    expect(getModulatorLfoValue(lfo, 4, audioOn(1), 0, { advance: false })).toBeCloseTo(1, 9)
  })

  it.fails('BUG-U4-01: two different scopes do not share an envelope when audio is ON', () => {
    getModulatorLfoValue(lfo, 0, audioOn(1), 0, { scope: 'oneshot:a' })
    expect(getModulatorLfoValue(lfo, 0, audioOn(0), 0, { scope: 'oneshot:b' })).toBe(0)
  })

  it.fails('BUG-U4-01: the AudioEnergy path drops the scope too', () => {
    const energy = lfoOf(LfoShape.AudioEnergy, { audioThreshold: 0, audioMax: 1 })
    getModulatorLfoValue(energy, 0, audioOn(0.8), 0)
    expect(getModulatorLfoValue(energy, 0, audioOn(0), 0, { scope: 'oneshot:a' })).toBe(0)
  })
})

describe('structure helpers', () => {
  function sceneWithRoutes(): TestScene {
    return {
      splitScenes: [{ baseParams: {} }, { baseParams: {} }],
      modulators: [
        modulatorOf(squareLfo(), [{ hue: 1 }, {}], {
          'intermod:lfo:1:period': 0.8,
          'intermod:lfo:2:skew': 0.2,
        }),
        modulatorOf(lfoOf(LfoShape.Sin), [{}, {}]),
        modulatorOf(lfoOf(LfoShape.Ramp), [{}, { saturation: 0.3 }]),
      ],
    }
  }

  it('initModulator builds a ramp modulator with one empty modulation per split', () => {
    const modulator = initModulator(3)
    expect(modulator.lfo.shape).toBe(LfoShape.Ramp)
    expect(modulator.splitModulations).toEqual([{}, {}, {}])
    expect(modulator.lfoInterModulation).toEqual({})
    expect(initModulator(0).splitModulations).toEqual([])
  })

  it('normSplitShapingForStore keeps only meaningful keys', () => {
    expect(normSplitShapingForStore(undefined)).toBeUndefined()
    expect(normSplitShapingForStore({})).toBeUndefined()
    expect(
      normSplitShapingForStore({ invertModulation: false, phaseOffsetBeats: 0, modulationStairSteps: 1 })
    ).toBeUndefined()
    expect(
      normSplitShapingForStore({ invertModulation: true, phaseOffsetBeats: -0.5, modulationStairSteps: 5.4 })
    ).toEqual({ invertModulation: true, phaseOffsetBeats: -0.5, modulationStairSteps: 5 })
    expect(normSplitShapingForStore({ modulationStairSteps: 999 })).toEqual({
      modulationStairSteps: SPLIT_MOD_MAX_STAIR_STEPS,
    })
    expect(normSplitShapingForStore({ phaseOffsetBeats: NaN, modulationStairSteps: NaN })).toBeUndefined()
  })

  it('interModPropsForShape lists valid props per shape', () => {
    expect(interModPropsForShape(LfoShape.Sin)).toContain('sinePeakWidth')
    expect(interModPropsForShape(LfoShape.Ramp)).toContain('rampCurve')
    expect(interModPropsForShape(LfoShape.Square)).toContain('squareDuty')
    expect(interModPropsForShape(LfoShape.Saw)).toContain('sawFlatten')
    expect(interModPropsForShape(LfoShape.Noise)).toEqual(
      expect.arrayContaining(['noiseSeed', 'noiseSmoothing'])
    )
    expect(interModPropsForShape(LfoShape.AudioBand)).toContain('audioBandLowHz')
    expect(interModPropsForShape(LfoShape.AudioEnergy)).toContain('audioEnergySmoothing')
    expect(interModPropsForShape(99 as LfoShape)).toEqual(['period', 'phaseShift', 'flip', 'skew'])
    expect(isInterModPropValidForShape(LfoShape.Sin, 'sinePeakWidth')).toBe(true)
    expect(isInterModPropValidForShape(LfoShape.Sin, 'rampCurve')).toBe(false)
  })

  it('reports inter-mod routes', () => {
    const scene = sceneWithRoutes()
    expect(intermodPropsIncoming(scene).get(1)).toEqual(new Set(['period']))
    expect(intermodPropsIncoming(scene).get(2)).toEqual(new Set(['skew']))
    expect(modOutgoingIntermod(scene, 0)).toBe(true)
    expect(modOutgoingIntermod(scene, 1)).toBe(false)
    expect(modOutgoingIntermod(scene, 7)).toBe(false)
    expect(intermodOutgoingTargets(scene, 0)).toEqual([1, 2])
    expect(intermodOutgoingTargets(scene, 1)).toEqual([])
    expect(intermodIncomingSources(scene, 2)).toEqual([0])
    expect(intermodIncomingSources(scene, 9)).toEqual([])
    expect(activeInterModParamKeys(scene.modulators[0].lfoInterModulation)).toEqual([
      'intermod:lfo:1:period',
      'intermod:lfo:2:skew',
    ])
    expect(activeInterModParamKeys(undefined)).toEqual([])
    expect(activeInterModParamKeys(null)).toEqual([])
  })

  it('lists active split modulation entries sorted, skipping inter-mod keys and junk', () => {
    const modulator = modulatorOf(squareLfo(), [
      { saturation: 0.2, hue: 1, 'intermod:lfo:1:skew': 0.5, bad: NaN },
      {},
      { z: 0.1 },
    ])
    expect(activeSplitModulationEntries(modulator, 3)).toEqual([
      { splitIndex: 0, param: 'hue' },
      { splitIndex: 0, param: 'saturation' },
      { splitIndex: 2, param: 'z' },
    ])
    expect(
      activeSplitModulationEntries(modulator, 3, { shouldIncludeSplit: (i) => i !== 0 })
    ).toEqual([{ splitIndex: 2, param: 'z' }])
    expect(activeSplitModulationEntries(undefined, 3)).toEqual([])
    expect(activeSplitModulationEntries(modulator, 0)).toEqual([])
    expect(activeSplitModulationEntries(modulator, 5)).toHaveLength(3)
  })

  it('modulatorIsUsedInScene covers split use, outgoing and incoming routes', () => {
    const scene = sceneWithRoutes()
    expect(modulatorIsUsedInScene(scene, 0)).toBe(true) // split mod + routes
    expect(modulatorIsUsedInScene(scene, 1)).toBe(true) // incoming route only
    expect(modulatorIsUsedInScene(scene, 2)).toBe(true)
    expect(modulatorIsUsedInScene(scene, 5)).toBe(false)
    const lonely = sceneOf({}, [modulatorOf(squareLfo(), [{}])])
    expect(modulatorIsUsedInScene(lonely, 0)).toBe(false)
    const routeOnly = sceneOf({}, [
      modulatorOf(squareLfo(), [{}], { 'intermod:lfo:1:skew': 0.7 }),
      modulatorOf(squareLfo(), [{}]),
    ])
    expect(modulatorIsUsedInScene(routeOnly, 0)).toBe(true)
  })

  it('remapModulatorInterModAfterRemoval re-indexes routes and drops those to the removed LFO', () => {
    const modulators: Modulator[] = [
      modulatorOf(
        squareLfo(),
        [{ hue: 1, 'intermod:lfo:1:skew': 0.4, 'intermod:lfo:2:period': 0.6, 'intermod:lfo:0:flip': 0.1, 'intermod:lfo:x': 0.1 }, undefined as unknown as Modulation],
        {
          'intermod:lfo:1:skew': 0.9,
          'intermod:lfo:2:period': 0.8,
          'intermod:lfo:3:flip': 0.7,
          'intermod:lfo:2': 0.5, // no prop: dropped
          'other': 0.3, // not an inter-mod key: dropped
          'intermod:lfo:2:skew': NaN, // non-finite: dropped
        }
      ),
      modulatorOf(squareLfo(), [{}, {}]),
      modulatorOf(squareLfo(), [{}, {}], { 'intermod:lfo:0:period': 1 }),
    ]
    remapModulatorInterModAfterRemoval(modulators, 1)
    expect(modulators[0].splitModulations[0]).toEqual({
      hue: 1,
      'intermod:lfo:1:period': 0.6, // 2 -> 1
      'intermod:lfo:0:flip': 0.1,
      'intermod:lfo:x': 0.1,
    })
    expect(modulators[0].splitModulations[1]).toEqual({})
    expect(modulators[0].lfoInterModulation).toEqual({
      'intermod:lfo:1:period': 0.8,
      'intermod:lfo:2:flip': 0.7,
    })
    expect(modulators[2].lfoInterModulation).toEqual({ 'intermod:lfo:0:period': 1 })
    expect(modulators[1].lfoInterModulation).toBeUndefined()
  })

  it('remap deletes lfoInterModulation when nothing remains', () => {
    const modulators = [
      modulatorOf(squareLfo(), [{}], { 'intermod:lfo:1:skew': 0.9 }),
      modulatorOf(squareLfo(), [{}]),
    ]
    remapModulatorInterModAfterRemoval(modulators, 1)
    expect('lfoInterModulation' in modulators[0]).toBe(false)
  })

  it('pruneUnusedModulators removes modulators that drive nothing, cascading', () => {
    const scene: TestScene = {
      splitScenes: [{ baseParams: {} }],
      modulators: [
        modulatorOf(squareLfo(), [{ hue: 1 }]), // used
        modulatorOf(squareLfo(), [{}], { 'intermod:lfo:2:skew': 0.8 }), // routes to unused 2... used while 2 exists
        modulatorOf(squareLfo(), [{}]), // only an incoming route
        modulatorOf(squareLfo(), [{}]), // unused
      ],
    }
    pruneUnusedModulators(scene)
    // 3 goes first; 1 and 2 keep each other alive through the route.
    expect(scene.modulators).toHaveLength(3)
    expect(scene.modulators[1].lfoInterModulation).toEqual({ 'intermod:lfo:2:skew': 0.8 })
  })

  it('intermodSourceAccentColor is deterministic and varies by index', () => {
    expect(intermodSourceAccentColor(0)).toBe(intermodSourceAccentColor(0))
    expect(intermodSourceAccentColor(0)).not.toBe(intermodSourceAccentColor(1))
    expect(intermodSourceAccentColor(5)).toMatch(/^hsla\(\d+, \d+%, \d+%, 0\.9\)$/)
  })
})

describe('one-shot parameter ownership vs modulation depth semantics', () => {
  it.fails('BUG-U4-03: a modulation amount of 0 (full-depth inverted) counts as owned by a one-shot', async () => {
    // In getOutputParams an amount of 0 means full-depth *inverted* modulation
    // (Mm = amount*2 - 1 = -1); only 0.5 is neutral. ownedParamKeys instead
    // treats |amount| <= 0.0001 as "does not drive", so a one-shot whose
    // modulator is at the extreme-negative end never applies its output.
    const { ownedParamKeys, initOneShot } = await import('./oneShots')
    const shot = initOneShot()
    shot.modulators = [modulatorOf(squareLfo(), [{ hue: 0 }])]
    const out = getOutputParams(0, shot, 0, ['hue']).hue as number
    expect(out).not.toBeCloseTo(0.5, 6) // the modulation really does something
    expect(ownedParamKeys(shot, 0)).toContain('hue')
  })
})
