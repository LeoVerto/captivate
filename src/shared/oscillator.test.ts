import { describe, expect, it } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import {
  GetPhase,
  GetRamp,
  GetSin,
  GetValue,
  GetValueFromPhase,
  LfoShape,
  normalizeLfoShape,
  type Lfo,
} from './oscillator'

const WAVE_SHAPES = [
  LfoShape.Sin,
  LfoShape.Ramp,
  LfoShape.Square,
  LfoShape.Saw,
  LfoShape.Noise,
] as const

const PERIODS = [0.125, 0.25, 0.5, 1, 2, 3.3, 4, 8, 16, 32, 64]
const EPS = 1e-9

function lfoOf(shape: LfoShape, overrides: Partial<Lfo> = {}): Lfo {
  return { ...GetSin(), shape, ...overrides }
}

/** Fully random but valid (all knobs 0..1) LFO. */
function randomLfo(rng: () => number, shape: LfoShape): Lfo {
  return lfoOf(shape, {
    skew: rng(),
    symmetricSkew: rng(),
    phaseShift: rng(),
    flip: rng(),
    period: PERIODS[Math.floor(rng() * PERIODS.length)],
    sinePeakWidth: rng(),
    rampCurve: rng(),
    squareDuty: rng(),
    sawFlatten: rng(),
    noiseSeed: rng(),
    noiseSmoothing: rng(),
  })
}

describe('normalizeLfoShape', () => {
  it('passes valid enum values through', () => {
    for (let shape = LfoShape.Sin; shape <= LfoShape.AudioEnergy; shape++) {
      expect(normalizeLfoShape(shape)).toBe(shape)
    }
  })

  it('accepts numeric strings and enum names', () => {
    expect(normalizeLfoShape('3')).toBe(LfoShape.Saw)
    expect(normalizeLfoShape('Square')).toBe(LfoShape.Square)
    expect(normalizeLfoShape('AudioEnergy')).toBe(LfoShape.AudioEnergy)
  })

  it('falls back to Sin for garbage', () => {
    for (const bad of [-1, 7, 1.5, NaN, Infinity, 'nope', '', null, undefined, {}, [], true]) {
      expect(normalizeLfoShape(bad)).toBe(LfoShape.Sin)
    }
    // Reverse-mapped enum keys ("0".."6") resolve to numbers, not names; a
    // plain string name that is not a shape (e.g. 'toString') must not leak.
    expect(normalizeLfoShape('toString')).toBe(LfoShape.Sin)
  })
})

describe('GetPhase', () => {
  it('wraps positive beats into [0, 1)', () => {
    const lfo = lfoOf(LfoShape.Sin, { period: 4 })
    expect(GetPhase(lfo, 0)).toBe(0)
    expect(GetPhase(lfo, 1)).toBeCloseTo(0.25, 12)
    expect(GetPhase(lfo, 4)).toBe(0)
    expect(GetPhase(lfo, 5)).toBeCloseTo(0.25, 12)
  })

  it.fails('BUG-W7: negative beats wrap into [0, 1)', () => {
    const lfo = lfoOf(LfoShape.Sin, { period: 4 })
    for (const beats of [-0.001, -1, -3.9, -4.5, -100.25]) {
      const phase = GetPhase(lfo, beats)
      expect(phase).toBeGreaterThanOrEqual(0)
      expect(phase).toBeLessThan(1)
    }
  })

  it.fails('BUG-W7: period 0 yields a finite phase, not NaN', () => {
    expect(Number.isFinite(GetPhase(lfoOf(LfoShape.Sin, { period: 0 }), 1.3))).toBe(true)
  })

  it.fails('BUG-W7: negative period yields a phase in [0, 1)', () => {
    const phase = GetPhase(lfoOf(LfoShape.Sin, { period: -4 }), 1.3)
    expect(phase).toBeGreaterThanOrEqual(0)
    expect(phase).toBeLessThan(1)
  })
})

describe('GetValue range (valid knobs, positive beats)', () => {
  for (const shape of WAVE_SHAPES) {
    it(`${LfoShape[shape]} is finite and within [0, 1] for any phase`, () => {
      const rng = mulberry32(100 + shape)
      for (let i = 0; i < 4000; i++) {
        const lfo = randomLfo(rng, shape)
        const beats = rng() * 300
        const value = GetValue(lfo, beats)
        expect(Number.isFinite(value)).toBe(true)
        expect(value).toBeGreaterThanOrEqual(-EPS)
        expect(value).toBeLessThanOrEqual(1 + EPS)
      }
    })

    it(`${LfoShape[shape]} is periodic in beats`, () => {
      const rng = mulberry32(200 + shape)
      for (let i = 0; i < 500; i++) {
        const lfo = randomLfo(rng, shape)
        const beats = rng() * 50
        const a = GetValue(lfo, beats)
        const b = GetValue(lfo, beats + 3 * lfo.period)
        expect(Math.abs(a - b)).toBeLessThan(1e-6)
      }
    })
  }

  it('audio shapes contribute 0 through the plain oscillator (modulation drives them)', () => {
    for (const shape of [LfoShape.AudioBand, LfoShape.AudioEnergy]) {
      expect(GetValue(lfoOf(shape), 1.7)).toBe(0)
      expect(GetValue(lfoOf(shape, { flip: 1 }), 1.7)).toBe(1)
    }
  })

  it('GetRamp returns a Ramp with Sin defaults', () => {
    const ramp = GetRamp()
    expect(ramp.shape).toBe(LfoShape.Ramp)
    expect(ramp.period).toBe(4)
  })
})

describe('shape specifics', () => {
  it('Sin starts at 0.5, peaks at a quarter period and troughs at three quarters', () => {
    const lfo = lfoOf(LfoShape.Sin, { period: 4 })
    expect(GetValue(lfo, 0)).toBeCloseTo(0.5, 6)
    expect(GetValue(lfo, 1)).toBeCloseTo(1, 6)
    expect(GetValue(lfo, 3)).toBeCloseTo(0, 6)
  })

  it('Ramp rises monotonically over one period and resets', () => {
    const lfo = lfoOf(LfoShape.Ramp, { period: 4 })
    let last = -1
    for (let beats = 0; beats < 3.99; beats += 0.05) {
      const value = GetValue(lfo, beats)
      expect(value).toBeGreaterThanOrEqual(last - EPS)
      last = value
    }
    expect(GetValue(lfo, 0)).toBeCloseTo(0, 6)
    expect(GetValue(lfo, 4)).toBeCloseTo(0, 6)
    expect(GetValue(lfo, 3.99)).toBeGreaterThan(0.9)
  })

  it('Ramp stays monotonic and in range for every curve setting', () => {
    for (let curve = 0; curve <= 1; curve += 0.125) {
      const lfo = lfoOf(LfoShape.Ramp, { rampCurve: curve })
      let last = -1
      for (let p = 0; p < 1; p += 0.01) {
        const value = GetValueFromPhase(lfo, p)
        expect(value).toBeGreaterThanOrEqual(0)
        expect(value).toBeLessThanOrEqual(1)
        expect(value).toBeGreaterThanOrEqual(last - EPS)
        last = value
      }
    }
  })

  it('Square is high for the duty fraction of the period', () => {
    for (const duty of [0, 0.25, 0.5, 0.75, 1]) {
      const lfo = lfoOf(LfoShape.Square, { squareDuty: duty })
      let high = 0
      const samples = 1000
      for (let i = 0; i < samples; i++) {
        const value = GetValueFromPhase(lfo, i / samples)
        expect(value === 0 || value === 1).toBe(true)
        high += value
      }
      const expected = 0.02 + duty * 0.96
      expect(high / samples).toBeCloseTo(expected, 2)
    }
  })

  it('Saw is a triangle: rises to the middle of the period then falls', () => {
    const lfo = lfoOf(LfoShape.Saw)
    expect(GetValueFromPhase(lfo, 0.25)).toBeCloseTo(1, 6)
    expect(GetValueFromPhase(lfo, 0.75)).toBeCloseTo(0, 6)
    expect(GetValueFromPhase(lfo, 0)).toBeCloseTo(0.5, 6)
  })

  it('Saw flatten clips the tips without leaving [0, 1]', () => {
    const flat = lfoOf(LfoShape.Saw, { sawFlatten: 1 })
    for (let p = 0; p < 1; p += 0.01) {
      const value = GetValueFromPhase(flat, p)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
    // Fully flattened is essentially a square wave: the tips plateau.
    expect(GetValueFromPhase(flat, 0.2)).toBeCloseTo(GetValueFromPhase(flat, 0.3), 6)
  })

  it('flip=1 mirrors the output around 0.5', () => {
    for (const shape of [LfoShape.Sin, LfoShape.Ramp, LfoShape.Saw]) {
      const normal = lfoOf(shape, { flip: 0 })
      const flipped = lfoOf(shape, { flip: 1 })
      for (let p = 0; p < 1; p += 0.07) {
        expect(GetValueFromPhase(normal, p) + GetValueFromPhase(flipped, p)).toBeCloseTo(1, 9)
      }
    }
  })

  it('phaseShift advances the waveform by that fraction of a period', () => {
    const base = lfoOf(LfoShape.Ramp, { period: 4 })
    const shifted = lfoOf(LfoShape.Ramp, { period: 4, phaseShift: 0.25 })
    expect(GetValue(shifted, 0)).toBeCloseTo(GetValue(base, 1), 9)
    expect(GetValue(shifted, 2.5)).toBeCloseTo(GetValue(base, 3.5), 9)
  })

  it('ShiftPhase wraps shifts that push the phase past 1', () => {
    const shifted = lfoOf(LfoShape.Ramp, { period: 4, phaseShift: 0.75 })
    const base = lfoOf(LfoShape.Ramp, { period: 4 })
    // beats=2 -> phase .5 + .75 = 1.25 -> wraps to .25 (beat 1)
    expect(GetValue(shifted, 2)).toBeCloseTo(GetValue(base, 1), 9)
  })

  it('GetValueFromPhase folds phases above 1 back into the cycle', () => {
    const lfo = lfoOf(LfoShape.Ramp)
    expect(GetValueFromPhase(lfo, 1.25)).toBeCloseTo(GetValueFromPhase(lfo, 0.25), 9)
  })

  it.fails('BUG-W7: ShiftPhase wraps a negative shift instead of going negative', () => {
    const negative = lfoOf(LfoShape.Ramp, { phaseShift: -0.25 })
    const positive = lfoOf(LfoShape.Ramp, { phaseShift: 0.75 })
    for (const p of [0.1, 0.3, 0.6, 0.9]) {
      expect(GetValueFromPhase(negative, p)).toBeCloseTo(GetValueFromPhase(positive, p), 9)
    }
  })
})

describe('negative beats (split phase offsets before the first period)', () => {
  // The intended behaviour is that the waveform is periodic over all real
  // beats, so beats and beats + k*period agree. Only Sin currently does.
  it('Sin is periodic for negative beats', () => {
    const lfo = lfoOf(LfoShape.Sin, { period: 4 })
    for (const beats of [-0.3, -1, -3.7, -9.1]) {
      expect(GetValue(lfo, beats)).toBeCloseTo(GetValue(lfo, beats + 12), 9)
    }
  })

  const failing: Array<[LfoShape, string]> = [
    [LfoShape.Ramp, 'Ramp goes below 0 (negative output)'],
    [LfoShape.Square, 'Square is stuck high'],
    [LfoShape.Saw, 'Saw clips to a constant'],
    [LfoShape.Noise, 'Noise sticks on step 0'],
  ]
  for (const [shape, label] of failing) {
    it.fails(`BUG-W7: ${LfoShape[shape]} is periodic for negative beats (${label})`, () => {
      const lfo = lfoOf(shape, { period: 4, noiseSmoothing: 0 })
      // Several sample points so one lucky coincidence cannot pass.
      for (const beats of [-0.3, -1.1, -2.2, -3.1, -5.9]) {
        expect(GetValue(lfo, beats)).toBeCloseTo(GetValue(lfo, beats + 8), 9)
      }
    })
  }

  it.fails('BUG-W7: Ramp output stays within [0, 1] for negative beats', () => {
    const lfo = lfoOf(LfoShape.Ramp)
    for (const beats of [-0.3, -1, -5.3]) {
      const value = GetValue(lfo, beats)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
  })
})

describe('period <= 0 / non-finite (suspected W7)', () => {
  for (const shape of [LfoShape.Sin, LfoShape.Ramp, LfoShape.Saw]) {
    it.fails(`BUG-W7: ${LfoShape[shape]} with period 0 is finite (not NaN)`, () => {
      expect(Number.isFinite(GetValue(lfoOf(shape, { period: 0 }), 1.3))).toBe(true)
    })
  }

  it.fails('BUG-W7: NaN period gives a finite output', () => {
    expect(Number.isFinite(GetValue(lfoOf(LfoShape.Sin, { period: NaN }), 1.3))).toBe(true)
  })

  it.fails('BUG-W7: negative period gives an output within [0, 1]', () => {
    const value = GetValue(lfoOf(LfoShape.Ramp, { period: -4 }), 1.3)
    expect(value).toBeGreaterThanOrEqual(0)
    expect(value).toBeLessThanOrEqual(1)
  })

  it('Square and Noise survive period 0 (they do not produce NaN)', () => {
    expect(Number.isFinite(GetValue(lfoOf(LfoShape.Square, { period: 0 }), 1.3))).toBe(true)
    expect(Number.isFinite(GetValue(lfoOf(LfoShape.Noise, { period: 0 }), 1.3))).toBe(true)
  })
})

describe('Noise', () => {
  it('is deterministic for a given seed and differs between seeds', () => {
    const a = lfoOf(LfoShape.Noise, { noiseSeed: 0.2 })
    const b = lfoOf(LfoShape.Noise, { noiseSeed: 0.9 })
    const samplesA = Array.from({ length: 16 }, (_, i) => GetValueFromPhase(a, i / 16))
    const samplesA2 = Array.from({ length: 16 }, (_, i) => GetValueFromPhase(a, i / 16))
    const samplesB = Array.from({ length: 16 }, (_, i) => GetValueFromPhase(b, i / 16))
    expect(samplesA).toEqual(samplesA2)
    expect(samplesA).not.toEqual(samplesB)
  })

  it('holds stepped values: 32 steps per cycle with no smoothing', () => {
    const lfo = lfoOf(LfoShape.Noise, { noiseSmoothing: 0 })
    const inStep = GetValueFromPhase(lfo, 5 / 32 + 0.001)
    expect(GetValueFromPhase(lfo, 5 / 32 + 0.02)).toBe(inStep)
    const distinct = new Set(
      Array.from({ length: 32 }, (_, i) => GetValueFromPhase(lfo, (i + 0.5) / 32))
    )
    expect(distinct.size).toBeGreaterThan(20)
  })

  it('smoothing rounds the steps: adjacent samples differ less than stepped noise', () => {
    const stepped = lfoOf(LfoShape.Noise, { noiseSmoothing: 0, noiseSeed: 0.4 })
    const smooth = lfoOf(LfoShape.Noise, { noiseSmoothing: 1, noiseSeed: 0.4 })
    const maxJump = (lfo: Lfo) => {
      let worst = 0
      let last = GetValueFromPhase(lfo, 0)
      for (let i = 1; i <= 1000; i++) {
        const value = GetValueFromPhase(lfo, (i / 1000) % 1)
        worst = Math.max(worst, Math.abs(value - last))
        last = value
      }
      return worst
    }
    expect(maxJump(smooth)).toBeLessThan(maxJump(stepped))
    expect(maxJump(smooth)).toBeLessThan(0.1)
  })

  it('stays in [0, 1] across seeds and smoothing, including cache eviction', () => {
    const rng = mulberry32(55)
    // > NOISE_CYCLE_CACHE_MAX distinct seed/smoothing pairs exercises eviction.
    for (let i = 0; i < 200; i++) {
      const lfo = lfoOf(LfoShape.Noise, {
        noiseSeed: rng(),
        noiseSmoothing: rng(),
      })
      for (let j = 0; j < 8; j++) {
        const value = GetValueFromPhase(lfo, rng())
        expect(Number.isFinite(value)).toBe(true)
        expect(value).toBeGreaterThanOrEqual(0)
        expect(value).toBeLessThanOrEqual(1)
      }
    }
  })

  it('re-reading a cached cycle gives identical values', () => {
    const lfo = lfoOf(LfoShape.Noise, { noiseSeed: 0.31, noiseSmoothing: 0.6 })
    const first = GetValueFromPhase(lfo, 0.37)
    for (let i = 0; i < 60; i++) {
      GetValueFromPhase(lfoOf(LfoShape.Noise, { noiseSeed: i / 61, noiseSmoothing: 0.5 }), 0.1)
    }
    expect(GetValueFromPhase(lfo, 0.37)).toBe(first)
  })

  it('treats non-finite smoothing and seed as 0', () => {
    const clean = lfoOf(LfoShape.Noise, { noiseSeed: 0, noiseSmoothing: 0 })
    const dirty = lfoOf(LfoShape.Noise, { noiseSeed: NaN, noiseSmoothing: NaN })
    for (let i = 0; i < 10; i++) {
      expect(GetValueFromPhase(dirty, i / 10)).toBe(GetValueFromPhase(clean, i / 10))
    }
  })
})

describe('out-of-range knobs', () => {
  it('Sin/Ramp/Square/Saw tolerate out-of-range shape knobs that are clamped internally', () => {
    const rng = mulberry32(9)
    for (const shape of [LfoShape.Sin, LfoShape.Ramp, LfoShape.Square, LfoShape.Saw]) {
      for (let i = 0; i < 200; i++) {
        const lfo = lfoOf(shape, {
          sinePeakWidth: rng() * 6 - 3,
          rampCurve: rng() * 6 - 3,
          squareDuty: rng() * 6 - 3,
          sawFlatten: rng() * 6 - 3,
        })
        const value = GetValueFromPhase(lfo, rng())
        expect(Number.isFinite(value)).toBe(true)
        expect(value).toBeGreaterThanOrEqual(-EPS)
        expect(value).toBeLessThanOrEqual(1 + EPS)
      }
    }
  })

  it('NaN skew or flip propagate NaN from the oscillator (callers clamp downstream)', () => {
    // Documented as a refuted-with-caveat finding in docs/testing/findings/U4.md:
    // modulation.ts clamps every LFO value with clampNormalized, so NaN never
    // reaches a DMX channel.
    expect(Number.isNaN(GetValue(lfoOf(LfoShape.Sin, { skew: NaN }), 1))).toBe(true)
    expect(Number.isNaN(GetValue(lfoOf(LfoShape.Sin, { flip: NaN }), 1))).toBe(true)
  })
})
