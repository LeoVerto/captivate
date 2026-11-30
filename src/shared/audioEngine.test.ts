import { describe, expect, it } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import {
  AUDIO_BPM_RANGE_MAX,
  AUDIO_BPM_RANGE_MIN,
  AUDIO_BPM_RANGE_PRESET_OPTIONS,
  AUDIO_MAX_BAND_HZ,
  AUDIO_MAX_BEAT_INTERVAL_MS,
  AUDIO_MAX_BPM_SMOOTHING,
  AUDIO_MAX_ENERGY_SMOOTHING,
  AUDIO_MAX_GAIN,
  AUDIO_MIN_BAND_HZ,
  AUDIO_MIN_BEAT_INTERVAL_MS,
  AUDIO_MIN_BPM_SMOOTHING,
  AUDIO_MIN_ENERGY_SMOOTHING,
  audioBpmRangeWidestButtonLabel,
  bpmToEnergyContribution,
  clampBpmToAudioRange,
  computeMusicLoudnessCore,
  computeMusicalEnergyEstimate,
  computeRhythmicDrive,
  computeSpectralFullness,
  expandAudioMagnitude,
  formatAudioBpmRangeLabel,
  getAudioBandCutoffSliderBounds,
  getAudioBandLevel,
  getAudioBandLoudness,
  initAdaptiveEnergyNormalizerState,
  initAudioBandConfig,
  initAudioEngineMetrics,
  initAudioInputSettings,
  initStableEnergyLevelState,
  normalizeAudioBandConfig,
  normalizeAudioBpmRangeCustomBounds,
  normalizeAudioBpmRangePresetId,
  normalizeAudioEngineMetrics,
  normalizeAudioInputSettings,
  pickTempoBpmWithRangeLock,
  resolveAudioBpmRangeLock,
  resolveEnergyTempoBpm,
  stepAdaptiveEnergyNormalizer,
  stepStableEnergyLevel,
  type AudioEngineMetrics,
  type PerceivedEnergyInput,
} from './audioEngine'

const GARBAGE: unknown[] = [NaN, Infinity, -Infinity, -1, 1e9, 'abc', '', null, undefined, {}, [], true]

function metricsWith(spectrum: number[], over: Partial<AudioEngineMetrics> = {}): AudioEngineMetrics {
  return { ...initAudioEngineMetrics(), enabled: true, spectrum, ...over }
}

describe('BPM range presets', () => {
  it('normalizes preset ids', () => {
    for (const option of AUDIO_BPM_RANGE_PRESET_OPTIONS) {
      expect(normalizeAudioBpmRangePresetId(option.id)).toBe(option.id)
    }
    expect(normalizeAudioBpmRangePresetId('  house ')).toBe('house')
    for (const bad of [...GARBAGE, 'techno2']) {
      expect(normalizeAudioBpmRangePresetId(bad)).toBe('off')
    }
  })

  it('custom bounds are clamped, ordered and at least 4 BPM apart', () => {
    expect(normalizeAudioBpmRangeCustomBounds(100, 140)).toEqual({ min: 100, max: 140 })
    expect(normalizeAudioBpmRangeCustomBounds(140, 100)).toEqual({ min: 100, max: 140 })
    expect(normalizeAudioBpmRangeCustomBounds(10, 999)).toEqual({ min: AUDIO_BPM_RANGE_MIN, max: AUDIO_BPM_RANGE_MAX })
    expect(normalizeAudioBpmRangeCustomBounds(120, 121)).toEqual({ min: 120, max: 124 })
    expect(normalizeAudioBpmRangeCustomBounds(NaN, NaN)).toEqual({ min: 120, max: 130 })
    expect(normalizeAudioBpmRangeCustomBounds(200, 200)).toEqual({ min: 200, max: 200 })
  })

  it('custom bounds always satisfy the invariants for any input (property)', () => {
    const rng = mulberry32(8)
    for (let i = 0; i < 500; i++) {
      const a = rng() < 0.1 ? NaN : (rng() - 0.2) * 400
      const b = rng() < 0.1 ? undefined : (rng() - 0.2) * 400
      const { min, max } = normalizeAudioBpmRangeCustomBounds(a, b)
      expect(min).toBeGreaterThanOrEqual(AUDIO_BPM_RANGE_MIN)
      expect(max).toBeLessThanOrEqual(AUDIO_BPM_RANGE_MAX)
      expect(max).toBeGreaterThanOrEqual(min)
    }
  })

  it('resolves the lock for off, named presets and custom', () => {
    const base = { audioBpmRangeCustomMin: 90, audioBpmRangeCustomMax: 110 }
    expect(resolveAudioBpmRangeLock({ ...base, audioBpmRangePreset: 'off' })).toBeNull()
    expect(resolveAudioBpmRangeLock({ ...base, audioBpmRangePreset: 'house' })).toEqual({ min: 118, max: 132 })
    expect(resolveAudioBpmRangeLock({ ...base, audioBpmRangePreset: 'custom' })).toEqual({ min: 90, max: 110 })
    expect(resolveAudioBpmRangeLock({ ...base, audioBpmRangePreset: 'bogus' as never })).toBeNull()
  })

  it('formats labels', () => {
    const base = { audioBpmRangeCustomMin: 90.4, audioBpmRangeCustomMax: 110.6 }
    expect(formatAudioBpmRangeLabel({ ...base, audioBpmRangePreset: 'off' })).toBe('All')
    expect(formatAudioBpmRangeLabel({ ...base, audioBpmRangePreset: 'custom' })).toBe('90–111')
    expect(formatAudioBpmRangeLabel({ ...base, audioBpmRangePreset: 'dnb' })).toBe('168–178')
    expect(audioBpmRangeWidestButtonLabel().length).toBeGreaterThan(0)
  })

  it('clampBpmToAudioRange', () => {
    expect(clampBpmToAudioRange(50, { min: 80, max: 100 })).toBe(80)
    expect(clampBpmToAudioRange(150, { min: 80, max: 100 })).toBe(100)
    expect(clampBpmToAudioRange(90, { min: 80, max: 100 })).toBe(90)
  })
})

describe('pickTempoBpmWithRangeLock', () => {
  it('returns null for unusable input', () => {
    for (const raw of [0, -5, NaN, Infinity, 10, 5000]) {
      expect(pickTempoBpmWithRangeLock(raw, null)).toBeNull()
    }
  })

  it('without a range prefers the candidate closest to 120 (half/double-time repair)', () => {
    expect(pickTempoBpmWithRangeLock(120, null)).toBe(120)
    expect(pickTempoBpmWithRangeLock(240, null)).toBe(120) // double time
    expect(pickTempoBpmWithRangeLock(60, null)).toBe(120)
    expect(pickTempoBpmWithRangeLock(90, null)).toBe(90)
  })

  it('uses a hint as the reference when it is sane', () => {
    expect(pickTempoBpmWithRangeLock(70, null, 70)).toBe(70)
    expect(pickTempoBpmWithRangeLock(70, null, 140)).toBe(140)
    // An unusable hint falls back to the 120 BPM reference: 140 beats 70.
    expect(pickTempoBpmWithRangeLock(70, null, NaN)).toBe(140)
    expect(pickTempoBpmWithRangeLock(70, null, 9999)).toBe(140)
  })

  it('chooses the harmonic that falls inside the locked range', () => {
    const house = { min: 118, max: 132 }
    expect(pickTempoBpmWithRangeLock(63, house)).toBe(126)
    expect(pickTempoBpmWithRangeLock(252, house)).toBe(126)
    expect(pickTempoBpmWithRangeLock(125, house)).toBe(125)
  })

  it('clamps into the range when no harmonic fits', () => {
    const dnb = { min: 168, max: 178 }
    const out = pickTempoBpmWithRangeLock(100, dnb)
    expect(out).not.toBeNull()
    expect(out!).toBeGreaterThanOrEqual(168)
    expect(out!).toBeLessThanOrEqual(178)
  })

  it('result is always inside the lock, or inside 45..220 when unlocked (property)', () => {
    const rng = mulberry32(31)
    for (let i = 0; i < 1000; i++) {
      const raw = 20 + rng() * 400
      const lock = normalizeAudioBpmRangeCustomBounds(60 + rng() * 140, 60 + rng() * 140)
      const locked = pickTempoBpmWithRangeLock(raw, lock, rng() < 0.5 ? 40 + rng() * 200 : null)
      if (locked !== null) {
        expect(locked).toBeGreaterThanOrEqual(lock.min - 1e-9)
        expect(locked).toBeLessThanOrEqual(lock.max + 1e-9)
      }
      const free = pickTempoBpmWithRangeLock(raw, null)
      if (free !== null) {
        expect(free).toBeGreaterThanOrEqual(45)
        expect(free).toBeLessThanOrEqual(220)
      }
    }
  })
})

describe('energy shaping helpers', () => {
  it('bpmToEnergyContribution is monotone and bounded, clamping at 55..200', () => {
    let last = -1
    for (let bpm = 0; bpm <= 300; bpm += 5) {
      const value = bpmToEnergyContribution(bpm)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
      expect(value).toBeGreaterThanOrEqual(last - 1e-12)
      last = value
    }
    expect(bpmToEnergyContribution(10)).toBe(bpmToEnergyContribution(55))
    expect(bpmToEnergyContribution(999)).toBe(bpmToEnergyContribution(200))
    expect(bpmToEnergyContribution(70)).toBeLessThan(bpmToEnergyContribution(120))
    expect(bpmToEnergyContribution(120)).toBeLessThan(bpmToEnergyContribution(150))
  })

  it('expandAudioMagnitude maps 0 to 0, is monotone and stays in [0, 1]', () => {
    expect(expandAudioMagnitude(0)).toBe(0)
    expect(expandAudioMagnitude(-1)).toBe(0)
    expect(expandAudioMagnitude(NaN)).toBe(0)
    let last = 0
    for (let v = 0; v <= 1.0001; v += 0.05) {
      const out = expandAudioMagnitude(v)
      expect(out).toBeGreaterThanOrEqual(last)
      expect(out).toBeLessThanOrEqual(1)
      last = out
    }
    expect(expandAudioMagnitude(0.1)).toBeGreaterThan(0.1) // small magnitudes are expanded
  })

  it('computeMusicLoudnessCore is bounded and 0 in silence', () => {
    expect(computeMusicLoudnessCore({ inputLevel: 0, broad: 0, mid: 0, low: 0, high: 0 })).toBe(0)
    expect(computeMusicLoudnessCore({ inputLevel: 1, broad: 1, mid: 1, low: 1, high: 1, flux: 1 })).toBeLessThanOrEqual(1)
    const rng = mulberry32(2)
    for (let i = 0; i < 300; i++) {
      const value = computeMusicLoudnessCore({
        inputLevel: rng() * 2 - 0.5,
        broad: rng(),
        mid: rng(),
        low: rng(),
        high: rng(),
        flux: rng() < 0.5 ? undefined : rng(),
      })
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
  })

  const baseSpectral = {
    lowLoudness: 0.5,
    midLoudness: 0.4,
    highLoudness: 0.3,
    lowBaseline: 0.4,
    highBaseline: 0.3,
    rhythmShare: 0.4,
  }

  it('spectral fullness is 0 in silence and penalises hat-only material', () => {
    expect(
      computeSpectralFullness({ lowLoudness: 0, midLoudness: 0, highLoudness: 0, lowBaseline: 0, highBaseline: 0, rhythmShare: 0 })
    ).toBe(0)
    const full = computeSpectralFullness(baseSpectral)
    const hatsOnly = computeSpectralFullness({
      lowLoudness: 0.05,
      midLoudness: 0.1,
      highLoudness: 0.6,
      lowBaseline: 0.4,
      highBaseline: 0.5,
      rhythmShare: 0.9,
    })
    expect(hatsOnly).toBeLessThan(full)
  })

  it('rhythmic drive is 0 without onsets and damped for hat-only material', () => {
    expect(
      computeRhythmicDrive({ lowOnset: 0, beatOnset: 0, rhythmShare: 0.5, lowLoudness: 0.5, lowBaseline: 0.5 })
    ).toBe(0)
    const kick = computeRhythmicDrive({ lowOnset: 0.3, beatOnset: 0.3, rhythmShare: 0.3, lowLoudness: 0.6, lowBaseline: 0.5 })
    const hats = computeRhythmicDrive({ lowOnset: 0.05, beatOnset: 0.3, rhythmShare: 0.9, lowLoudness: 0.1, lowBaseline: 0.5 })
    expect(kick).toBeGreaterThan(hats)
  })

  it('spectral fullness and rhythm drive survive zero baselines and garbage', () => {
    for (const bad of [0, NaN, -1, Infinity]) {
      const f = computeSpectralFullness({ ...baseSpectral, lowBaseline: bad, highBaseline: bad })
      const d = computeRhythmicDrive({ lowOnset: 0.4, beatOnset: 0.4, rhythmShare: 0.4, lowLoudness: 0.4, lowBaseline: bad })
      for (const value of [f, d]) {
        expect(Number.isFinite(value)).toBe(true)
        expect(value).toBeGreaterThanOrEqual(0)
        expect(value).toBeLessThanOrEqual(1)
      }
    }
  })

  const energyInput = (over: Partial<PerceivedEnergyInput> = {}): PerceivedEnergyInput => ({
    normalizedLoudness: 0.6,
    loudnessInstant: 0.6,
    loudnessShort: 0.6,
    loudnessLong: 0.6,
    lowLoudness: 0.5,
    midLoudness: 0.4,
    highLoudness: 0.3,
    lowBaseline: 0.4,
    highBaseline: 0.3,
    lowOnset: 0.1,
    beatOnset: 0.1,
    bpm: 128,
    bpmConfidence: 0.8,
    bpmDropRatio: 1,
    rhythmShare: 0.4,
    beatPulse: 0.2,
    ...over,
  })

  it('musical energy is 0 in silence and grows with loudness', () => {
    const silent = energyInput({
      normalizedLoudness: 0, loudnessInstant: 0, loudnessShort: 0, loudnessLong: 0,
      lowLoudness: 0, midLoudness: 0, highLoudness: 0, lowOnset: 0, beatOnset: 0, beatPulse: 0, bpm: null, bpmConfidence: 0,
    })
    expect(computeMusicalEnergyEstimate(silent)).toBe(0)
    const quiet = computeMusicalEnergyEstimate(energyInput({ normalizedLoudness: 0.2 }))
    const loud = computeMusicalEnergyEstimate(energyInput({ normalizedLoudness: 0.9 }))
    expect(loud).toBeGreaterThan(quiet)
  })

  it('a fast breakdown lowers the estimate', () => {
    const normal = computeMusicalEnergyEstimate(energyInput())
    const breakdown = computeMusicalEnergyEstimate(energyInput({ fastBreakdown: true }))
    expect(breakdown).toBeLessThan(normal)
  })

  it('rhythm emphasis changes the weighting but stays bounded', () => {
    for (const rhythmEmphasis of [0, 0.5, 1, NaN, 9]) {
      const value = computeMusicalEnergyEstimate(energyInput({ rhythmEmphasis }))
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
  })

  it('is finite and within [0, 1] for random and garbage inputs (property)', () => {
    const rng = mulberry32(90)
    const pick = (): number => {
      const roll = rng()
      if (roll < 0.05) return NaN
      if (roll < 0.1) return -rng()
      if (roll < 0.15) return 1 + rng() * 5
      return rng()
    }
    for (let i = 0; i < 2000; i++) {
      const value = computeMusicalEnergyEstimate({
        normalizedLoudness: pick(),
        loudnessInstant: pick(),
        loudnessShort: pick(),
        loudnessLong: pick(),
        lowLoudness: pick(),
        midLoudness: pick(),
        highLoudness: pick(),
        lowBaseline: pick(),
        highBaseline: pick(),
        lowOnset: pick(),
        beatOnset: pick(),
        bpm: rng() < 0.2 ? null : rng() * 300 - 20,
        bpmConfidence: pick(),
        bpmDropRatio: pick(),
        rhythmShare: pick(),
        beatPulse: pick(),
        fastBreakdown: rng() < 0.2,
        rhythmEmphasis: rng() < 0.3 ? undefined : pick(),
      })
      expect(Number.isFinite(value)).toBe(true)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
  })
})

describe('stepAdaptiveEnergyNormalizer', () => {
  const step = (state = initAdaptiveEnergyNormalizerState(), composite = 0.5, over = {}) =>
    stepAdaptiveEnergyNormalizer(state, {
      compositeEnergy: composite,
      floorAlpha: 0.02,
      peakReleaseAlpha: 0.01,
      energyDynamics: 0.5,
      fastBreakdown: false,
      ...over,
    })

  it('silence gives 0 without NaN or division by zero', () => {
    let state = initAdaptiveEnergyNormalizerState()
    for (let i = 0; i < 500; i++) {
      const out = step(state, 0)
      state = out.state
      expect(out.normalizedEnergy).toBe(0)
      expect(Number.isFinite(state.floorEma)).toBe(true)
      expect(Number.isFinite(state.peakHold)).toBe(true)
    }
  })

  it('a loud section after a quiet one reads near the top of the meter, and drops again afterwards', () => {
    let state = initAdaptiveEnergyNormalizerState()
    let out = step(state, 0.1)
    for (let i = 0; i < 200; i++) {
      out = step(out.state, 0.1)
    }
    expect(out.normalizedEnergy).toBeLessThan(0.7)
    out = step(out.state, 0.8)
    expect(out.normalizedEnergy).toBeGreaterThan(0.95)
    for (let i = 0; i < 400; i++) out = step(out.state, 0.1)
    expect(out.normalizedEnergy).toBeLessThan(0.7)
  })

  it('output is bounded for garbage and random inputs (property)', () => {
    const rng = mulberry32(17)
    let state = initAdaptiveEnergyNormalizerState()
    for (let i = 0; i < 3000; i++) {
      const composite = rng() < 0.05 ? NaN : rng() * 3 - 1
      const out = stepAdaptiveEnergyNormalizer(state, {
        compositeEnergy: composite,
        floorAlpha: rng() * 0.1,
        peakReleaseAlpha: rng() * 0.1,
        energyDynamics: rng() < 0.1 ? 5 : rng(),
        fastBreakdown: rng() < 0.2,
      })
      state = out.state
      expect(out.normalizedEnergy).toBeGreaterThanOrEqual(0)
      expect(out.normalizedEnergy).toBeLessThanOrEqual(1)
      expect(Number.isFinite(state.floorEma)).toBe(true)
      expect(Number.isFinite(state.peakHold)).toBe(true)
    }
  })

  it('fast breakdown releases the peak faster', () => {
    const start = { floorEma: 0.3, peakHold: 0.9 }
    const slow = step(start, 0.2, { peakReleaseAlpha: 0.02 })
    const fast = step(start, 0.2, { peakReleaseAlpha: 0.02, fastBreakdown: true })
    expect(fast.state.peakHold).toBeLessThan(slow.state.peakHold)
  })
})

describe('stepStableEnergyLevel', () => {
  const step = (state = initStableEnergyLevelState(), target = 0.5, over = {}) =>
    stepStableEnergyLevel(state, {
      musicalEstimate: target,
      dtSec: 1 / 90,
      barSec: 2,
      energySmoothing: 0.5,
      fastBreakdown: false,
      ...over,
    })

  it('stays at exactly 0 for silence', () => {
    const out = step(initStableEnergyLevelState(), 0)
    expect(out.energyLevel).toBe(0)
    expect(out.state).toEqual({ output: 0, sectionTarget: 0 })
  })

  it('jumps to the first non-zero target', () => {
    expect(step(initStableEnergyLevelState(), 0.4).energyLevel).toBe(0.4)
  })

  it('converges to a constant target', () => {
    let out = step(initStableEnergyLevelState(), 0.2)
    for (let i = 0; i < 3000; i++) out = step(out.state, 0.8)
    expect(out.energyLevel).toBeCloseTo(0.8, 2)
  })

  it('reacts faster to a sudden drop than to a gradual change', () => {
    const settled = { output: 0.8, sectionTarget: 0.8 }
    const drop = step(settled, 0.1)
    const gradual = step(settled, 0.7)
    expect(0.8 - drop.energyLevel).toBeGreaterThan(0.8 - gradual.energyLevel)
  })

  it('a breakdown flag forces a faster fall', () => {
    const settled = { output: 0.8, sectionTarget: 0.8 }
    const normal = step(settled, 0.75) // small dip: not a sudden drop on its own
    const breakdown = step(settled, 0.75, { fastBreakdown: true })
    expect(breakdown.energyLevel).toBeLessThan(normal.energyLevel)
  })

  it('a zero dt freezes the output; output stays in [0, 1] (property)', () => {
    const settled = { output: 0.5, sectionTarget: 0.5 }
    expect(step(settled, 1, { dtSec: 0 }).energyLevel).toBe(0.5)
    const rng = mulberry32(5)
    let state = initStableEnergyLevelState()
    for (let i = 0; i < 3000; i++) {
      const out = stepStableEnergyLevel(state, {
        musicalEstimate: rng() < 0.05 ? NaN : rng() * 2 - 0.5,
        dtSec: rng() * 0.1,
        barSec: rng() * 5,
        energySmoothing: rng() * 1.5 - 0.2,
        fastBreakdown: rng() < 0.1,
      })
      state = out.state
      expect(out.energyLevel).toBeGreaterThanOrEqual(0)
      expect(out.energyLevel).toBeLessThanOrEqual(1)
    }
  })
})

describe('resolveEnergyTempoBpm', () => {
  it('prefers a confident detection, clamped to 55..200', () => {
    expect(resolveEnergyTempoBpm(128, 0.9, 100, true)).toBe(128)
    expect(resolveEnergyTempoBpm(210, 0.9, 100, true)).toBe(200)
    expect(resolveEnergyTempoBpm(47, 0.9, null, false)).toBe(55)
  })

  it('falls back to Link when detection is weak and Link is enabled', () => {
    expect(resolveEnergyTempoBpm(128, 0.1, 100, true)).toBe(100)
  })

  it('then to the weak detection, then to Link even if disabled, then to 120', () => {
    expect(resolveEnergyTempoBpm(128, 0.1, 100, false)).toBe(128)
    expect(resolveEnergyTempoBpm(null, 0, 100, false)).toBe(100)
    expect(resolveEnergyTempoBpm(null, 0, null, true)).toBe(120)
    expect(resolveEnergyTempoBpm(30, 0.9, 30, true)).toBe(120)
    expect(resolveEnergyTempoBpm(NaN, NaN, NaN, true)).toBe(120)
  })
})

describe('normalizeAudioInputSettings', () => {
  it('returns the defaults for undefined or empty input', () => {
    const defaults = initAudioInputSettings()
    expect(normalizeAudioInputSettings(undefined)).toEqual(defaults)
    expect(normalizeAudioInputSettings({})).toEqual(defaults)
  })

  it('is idempotent on its own output', () => {
    const once = normalizeAudioInputSettings({ inputGain: 2.5, deviceId: ' abc ', enabled: true, audioBpmRangePreset: 'custom' })
    expect(normalizeAudioInputSettings(once)).toEqual(once)
  })

  it('clamps numerics into their documented ranges', () => {
    const out = normalizeAudioInputSettings({
      inputGain: 99,
      beatSensitivity: 5,
      beatMinIntervalMs: 5,
      bpmSmoothing: 5,
      energySmoothing: -5,
      energyDynamics: 7,
      energyRhythmBias: -3,
    })
    expect(out.inputGain).toBe(AUDIO_MAX_GAIN)
    expect(out.beatSensitivity).toBe(1)
    expect(out.beatMinIntervalMs).toBe(AUDIO_MIN_BEAT_INTERVAL_MS)
    expect(out.bpmSmoothing).toBe(AUDIO_MAX_BPM_SMOOTHING)
    expect(out.energySmoothing).toBe(AUDIO_MIN_ENERGY_SMOOTHING)
    expect(out.energyDynamics).toBe(1)
    expect(out.energyRhythmBias).toBe(0)
    expect(normalizeAudioInputSettings({ beatMinIntervalMs: 99999 }).beatMinIntervalMs).toBe(AUDIO_MAX_BEAT_INTERVAL_MS)
    expect(normalizeAudioInputSettings({ bpmSmoothing: 0 }).bpmSmoothing).toBe(AUDIO_MIN_BPM_SMOOTHING)
    expect(normalizeAudioInputSettings({ energySmoothing: 9 }).energySmoothing).toBe(AUDIO_MAX_ENERGY_SMOOTHING)
    expect(normalizeAudioInputSettings({ beatMinIntervalMs: 333.7 }).beatMinIntervalMs).toBe(334)
  })

  it('treats only literal true as enabled', () => {
    for (const bad of [1, 'true', {}, null]) {
      const out = normalizeAudioInputSettings({
        enabled: bad as never,
        autoGainControl: bad as never,
        useBeatClock: bad as never,
      })
      expect(out.enabled).toBe(false)
      expect(out.autoGainControl).toBe(false)
      expect(out.useBeatClock).toBe(false)
    }
    expect(normalizeAudioInputSettings({ enabled: true }).enabled).toBe(true)
  })

  it('validates the tap hint', () => {
    expect(normalizeAudioInputSettings({ beatTapHintBpm: 128, beatTapHintAtMs: 1700000000000 })).toMatchObject({
      beatTapHintBpm: 128,
      beatTapHintAtMs: 1700000000000,
    })
    for (const bad of [10, 500, NaN, null, 'x' as never]) {
      expect(normalizeAudioInputSettings({ beatTapHintBpm: bad as never }).beatTapHintBpm).toBeNull()
    }
    for (const bad of [-5, 0, NaN, 'x' as never]) {
      expect(normalizeAudioInputSettings({ beatTapHintAtMs: bad as never }).beatTapHintAtMs).toBe(0)
    }
  })

  it('survives garbage in every field and always lands inside the ranges (property)', () => {
    const rng = mulberry32(77)
    const garbage = () => GARBAGE[Math.floor(rng() * GARBAGE.length)]
    const fields = [
      'enabled', 'deviceId', 'inputGain', 'autoGainControl', 'useBeatClock', 'audioBpmRangePreset',
      'audioBpmRangeCustomMin', 'audioBpmRangeCustomMax', 'beatSensitivity', 'beatMinIntervalMs',
      'bpmSmoothing', 'energySmoothing', 'energyDynamics', 'energyRhythmBias', 'beatTapHintBpm', 'beatTapHintAtMs',
    ]
    for (let i = 0; i < 500; i++) {
      const raw: Record<string, unknown> = {}
      for (const field of fields) if (rng() < 0.8) raw[field] = garbage()
      const out = normalizeAudioInputSettings(raw as never)
      expect(out.inputGain).toBeGreaterThanOrEqual(0)
      expect(out.inputGain).toBeLessThanOrEqual(AUDIO_MAX_GAIN)
      expect(out.beatMinIntervalMs).toBeGreaterThanOrEqual(AUDIO_MIN_BEAT_INTERVAL_MS)
      expect(out.beatMinIntervalMs).toBeLessThanOrEqual(AUDIO_MAX_BEAT_INTERVAL_MS)
      expect(out.bpmSmoothing).toBeGreaterThanOrEqual(AUDIO_MIN_BPM_SMOOTHING)
      expect(out.bpmSmoothing).toBeLessThanOrEqual(AUDIO_MAX_BPM_SMOOTHING)
      expect(out.audioBpmRangeCustomMax).toBeGreaterThanOrEqual(out.audioBpmRangeCustomMin)
      expect(typeof out.deviceId).toBe('string')
      expect(typeof out.enabled).toBe('boolean')
      for (const key of ['beatSensitivity', 'energyDynamics', 'energyRhythmBias'] as const) {
        expect(out[key]).toBeGreaterThanOrEqual(0)
        expect(out[key]).toBeLessThanOrEqual(1)
      }
      expect(Number.isFinite(out.beatTapHintAtMs)).toBe(true)
    }
  })
})

describe('normalizeAudioEngineMetrics', () => {
  it('defaults enabled false and clamps levels into 0..1', () => {
    const out = normalizeAudioEngineMetrics({ inputLevel: 4, energyLevel: -2, beatPulse: NaN, detectedBpmConfidence: 3 })
    expect(out.enabled).toBe(false)
    expect(out.inputLevel).toBe(1)
    expect(out.energyLevel).toBe(0)
    expect(out.beatPulse).toBe(0)
    expect(out.detectedBpmConfidence).toBe(1)
  })

  it('keeps only positive finite BPMs', () => {
    expect(normalizeAudioEngineMetrics({ detectedBpm: 128 }).detectedBpm).toBe(128)
    for (const bad of [0, -1, NaN, null, undefined]) {
      expect(normalizeAudioEngineMetrics({ detectedBpm: bad as never }).detectedBpm).toBeNull()
    }
  })

  it('sanitises and truncates the spectrum', () => {
    const out = normalizeAudioEngineMetrics({ spectrum: [0.5, 2, -1, NaN, 'x' as never] })
    expect(out.spectrum).toEqual([0.5, 1, 0, 0, 0])
    expect(normalizeAudioEngineMetrics({ spectrum: new Array(5000).fill(0.2) }).spectrum).toHaveLength(1024)
    expect(normalizeAudioEngineMetrics({ spectrum: 'nope' as never }).spectrum).toEqual([])
  })

  it('beatDetected is true only for literal true; updatedAtMs defaults to 0', () => {
    expect(normalizeAudioEngineMetrics({ beatDetected: 1 as never }).beatDetected).toBe(false)
    expect(normalizeAudioEngineMetrics({ beatDetected: true }).beatDetected).toBe(true)
    expect(normalizeAudioEngineMetrics({ updatedAtMs: NaN }).updatedAtMs).toBe(0)
    expect(normalizeAudioEngineMetrics(undefined).updatedAtMs).toBe(0)
  })

  it('keeps realistic Nyquist frequencies (a 44.1 / 48 kHz device)', () => {
    expect(normalizeAudioEngineMetrics({ nyquistHz: 12000 }).nyquistHz).toBe(12000)
  })

  it('band reads are correct when the normaliser is bypassed (reference for the BUG-U4-12 test)', () => {
    // Spectrum value = true frequency / Nyquist, i.e. a ramp from 0 to 1 over 0..24 kHz.
    const spectrum = Array.from({ length: 1025 }, (_, i) => i / 1024)
    const raw = { ...initAudioEngineMetrics(), enabled: true, spectrum, nyquistHz: 24000 }
    const level = getAudioBandLevel(raw, { lowHz: 1000, highHz: 2000, gain: 1 })
    expect(level).toBeCloseTo(1500 / 24000, 2)
  })

  it.fails('BUG-U4-12: a 48 kHz device (Nyquist 24000) is read through the engine without a ~20 % band-energy error', () => {
    // AudioInputEngine passes context.sampleRate / 2 through normalizeAudioEngineMetrics,
    // which clamps Nyquist to AUDIO_MAX_BAND_HZ (20000). measureAudioBand then maps
    // Hz to bins with the wrong bin width, so the 1-2 kHz band reads the bins of
    // 1.2-2.4 kHz: about 20 % too much energy on this rising spectrum.
    const spectrum = Array.from({ length: 1025 }, (_, i) => i / 1024)
    const normalized = normalizeAudioEngineMetrics({ enabled: true, spectrum, nyquistHz: 24000 })
    const level = getAudioBandLevel(normalized, { lowHz: 1000, highHz: 2000, gain: 1 })
    const expected = 1500 / 24000
    expect(Math.abs(level - expected) / expected).toBeLessThan(0.03)
  })

  it.fails('BUG-U4-12: normaliser keeps a 44.1 kHz Nyquist (22050) instead of clamping to 20000', () => {
    expect(normalizeAudioEngineMetrics({ nyquistHz: 22050 }).nyquistHz).toBe(22050)
  })

  it.fails('BUG-U4-13: a missing Nyquist normalises to the 24000 Hz default, not the 1000 Hz minimum', () => {
    expect(normalizeAudioEngineMetrics({}).nyquistHz).toBe(initAudioEngineMetrics().nyquistHz)
  })

  it.fails('BUG-U4-12: normalising the initial metrics is the identity', () => {
    expect(normalizeAudioEngineMetrics(initAudioEngineMetrics())).toEqual(initAudioEngineMetrics())
  })
})

describe('audio bands', () => {
  it('init and normalize band config', () => {
    expect(initAudioBandConfig()).toEqual({ lowHz: 120, highHz: 2000, gain: 1 })
    expect(normalizeAudioBandConfig(undefined)).toEqual(initAudioBandConfig())
    expect(normalizeAudioBandConfig({ lowHz: 5000, highHz: 100 })).toMatchObject({ lowHz: 100, highHz: 5000 })
    expect(normalizeAudioBandConfig({ lowHz: -5, highHz: 1e9, gain: 50 })).toEqual({
      lowHz: AUDIO_MIN_BAND_HZ,
      highHz: AUDIO_MAX_BAND_HZ,
      gain: AUDIO_MAX_GAIN,
    })
    expect(normalizeAudioBandConfig({ lowHz: NaN, highHz: NaN, gain: NaN })).toEqual(initAudioBandConfig())
  })

  it('slider bounds follow the Nyquist', () => {
    const wide = getAudioBandCutoffSliderBounds(24000)
    expect(wide).toEqual({ lowCutMinHz: 20, lowCutMaxHz: 12000, highCutMinHz: 40, highCutMaxHz: 20000 })
    const narrow = getAudioBandCutoffSliderBounds(4000)
    expect(narrow.highCutMaxHz).toBe(4000)
    expect(narrow.lowCutMaxHz).toBe(3980)
    const tiny = getAudioBandCutoffSliderBounds(10)
    expect(tiny.highCutMaxHz).toBe(60)
    expect(tiny.lowCutMaxHz).toBeGreaterThan(tiny.lowCutMinHz)
    expect(getAudioBandCutoffSliderBounds(NaN).highCutMaxHz).toBe(AUDIO_MAX_BAND_HZ)
  })

  it('band level is the average of the bins inside the band, times gain', () => {
    // 11 bins across 0..10000 Hz: 1000 Hz per bin.
    const spectrum = [0, 0, 0.2, 0.4, 0.6, 0, 0, 0, 0, 0, 0]
    const audio = metricsWith(spectrum, { nyquistHz: 10000 })
    expect(getAudioBandLevel(audio, { lowHz: 2000, highHz: 4000, gain: 1 })).toBeCloseTo((0.2 + 0.4 + 0.6) / 3, 12)
    expect(getAudioBandLevel(audio, { lowHz: 2000, highHz: 4000, gain: 2 })).toBeCloseTo(((0.2 + 0.4 + 0.6) / 3) * 2, 12)
    expect(getAudioBandLevel(audio, { lowHz: 2000, highHz: 4000, gain: 100 })).toBe(1)
  })

  it('band level is 0 when audio is off, the spectrum is empty or nyquist is 0', () => {
    const band = { lowHz: 100, highHz: 2000, gain: 1 }
    expect(getAudioBandLevel({ ...metricsWith([0.5, 0.5]), enabled: false }, band)).toBe(0)
    expect(getAudioBandLevel(metricsWith([]), band)).toBe(0)
    expect(getAudioBandLevel(metricsWith([0.5, 0.5], { nyquistHz: 0 }), band)).toBe(0)
    expect(getAudioBandLoudness(metricsWith([]), band)).toBe(0)
  })

  it('a band above the last bin collapses to that bin instead of reading out of range', () => {
    const audio = metricsWith([0.1, 0.9], { nyquistHz: 1000 })
    const level = getAudioBandLevel(audio, { lowHz: 5000, highHz: 9000, gain: 1 })
    expect(level).toBeCloseTo(0.9, 12)
  })

  it('a single-bin spectrum does not divide by zero', () => {
    const level = getAudioBandLevel(metricsWith([0.4]), { lowHz: 100, highHz: 500, gain: 1 })
    expect(Number.isFinite(level)).toBe(true)
    expect(level).toBeCloseTo(0.4, 12)
  })

  it('band loudness blends peak and average and stays in 0..1', () => {
    const audio = metricsWith(Array.from({ length: 64 }, (_, i) => (i === 10 ? 1 : 0.05)), { nyquistHz: 24000 })
    const band = { lowHz: 20, highHz: 20000, gain: 1 }
    const loudness = getAudioBandLoudness(audio, band)
    expect(loudness).toBeGreaterThan(getAudioBandLevel(audio, band))
    expect(loudness).toBeLessThanOrEqual(1)
  })

  it('level stays in [0, 1] for random spectra and bands (property)', () => {
    const rng = mulberry32(6)
    for (let i = 0; i < 500; i++) {
      const spectrum = Array.from({ length: 1 + Math.floor(rng() * 200) }, () => rng() * 1.5)
      const audio = metricsWith(spectrum, { nyquistHz: 1000 + rng() * 23000 })
      const band = { lowHz: rng() * 30000, highHz: rng() * 30000, gain: rng() * 6 }
      for (const value of [getAudioBandLevel(audio, band), getAudioBandLoudness(audio, band)]) {
        expect(Number.isFinite(value)).toBe(true)
        expect(value).toBeGreaterThanOrEqual(0)
        expect(value).toBeLessThanOrEqual(1)
      }
    }
  })
})
