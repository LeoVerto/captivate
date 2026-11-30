import { describe, expect, it } from 'vitest'
import { mulberry32 } from 'test/helpers/determinism'
import {
  DEFAULT_AUDIO_AGC_CONFIG,
  combineManualAndAgcGain,
  initAudioAgcState,
  processAudioAgc,
} from './audioAgc'

const BLOCK = 1024
const DT = BLOCK / 48000

function sine(amplitude: number, offset = 0): Float32Array {
  const out = new Float32Array(BLOCK)
  for (let i = 0; i < BLOCK; i++) out[i] = amplitude * Math.sin(((i + offset) / 48) * 2 * Math.PI)
  return out
}

/** Run the AGC for `seconds` of a constant-level sine; returns the final gain. */
function settle(amplitude: number, seconds: number, state = initAudioAgcState()): number {
  let gain = state.gainLinear
  const steps = Math.ceil(seconds / DT)
  for (let i = 0; i < steps; i++) {
    gain = processAudioAgc(state, sine(amplitude, i * 7), DT)
  }
  return gain
}

const { minGain, maxGain, targetRms } = DEFAULT_AUDIO_AGC_CONFIG

describe('processAudioAgc', () => {
  it('starts at unity gain', () => {
    expect(initAudioAgcState()).toEqual({ envelopeRms: 0, envelopePeak: 0, gainLinear: 1, logGain: 0 })
  })

  it('boosts a quiet signal towards the target RMS', () => {
    const amplitude = 0.05 // rms 0.0354 -> desired gain ~3.4
    const gain = settle(amplitude, 30)
    expect(gain).toBeGreaterThan(2.5)
    expect(gain).toBeLessThanOrEqual(maxGain)
    expect((amplitude / Math.SQRT2) * gain).toBeGreaterThan(targetRms * 0.7)
    expect((amplitude / Math.SQRT2) * gain).toBeLessThan(targetRms * 1.15)
  })

  it('cuts a loud signal, never below minGain', () => {
    expect(settle(0.9, 10)).toBeLessThan(0.5)
    expect(settle(1, 30)).toBeGreaterThanOrEqual(minGain)
  })

  it('a hot signal is held under the peak ceiling when the gain range allows it', () => {
    const amplitude = 0.7
    const gain = settle(amplitude, 20)
    expect(amplitude * gain).toBeLessThan(0.42 * 1.35)
  })

  it('converges to a steady gain for a constant input', () => {
    const state = initAudioAgcState()
    settle(0.1, 30, state)
    const a = state.gainLinear
    settle(0.1, 5, state)
    expect(Math.abs(state.gainLinear - a) / a).toBeLessThan(0.01)
  })

  it('silence never divides by zero and never runs the gain away', () => {
    const state = initAudioAgcState()
    const silence = new Float32Array(BLOCK)
    let gain = 1
    for (let i = 0; i < 4000; i++) {
      gain = processAudioAgc(state, silence, DT)
      expect(Number.isFinite(gain)).toBe(true)
      expect(Number.isFinite(state.logGain)).toBe(true)
    }
    // Below the noise floor the boost is capped (1.35x), well under maxGain.
    expect(gain).toBeGreaterThanOrEqual(1)
    expect(gain).toBeLessThanOrEqual(1.36)
  })

  it('empty blocks and zero/invalid dt are safe and leave the state untouched or finite', () => {
    const state = initAudioAgcState()
    for (const dt of [0, -1, NaN, Infinity]) {
      const gain = processAudioAgc(state, sine(0.2), dt)
      expect(Number.isFinite(gain)).toBe(true)
    }
    expect(processAudioAgc(state, new Float32Array(0), DT)).toBeGreaterThan(0)
    // dt 0 means no envelope movement at all
    const fresh = initAudioAgcState()
    processAudioAgc(fresh, sine(0.5), 0)
    expect(fresh.envelopeRms).toBe(0)
    expect(fresh.gainLinear).toBe(1)
  })

  it('ignores non-finite samples', () => {
    const state = initAudioAgcState()
    const block = sine(0.2)
    block[3] = NaN
    block[9] = Infinity
    block[10] = -Infinity
    const gain = processAudioAgc(state, block, DT)
    expect(Number.isFinite(gain)).toBe(true)
    expect(Number.isFinite(state.envelopeRms)).toBe(true)
    expect(Number.isFinite(state.envelopePeak)).toBe(true)
  })

  it('reduces gain faster than it recovers (attack vs release)', () => {
    const quiet = initAudioAgcState()
    settle(0.05, 20, quiet)
    const boosted = quiet.gainLinear
    // 0.5 s of loud audio.
    settle(0.9, 0.5, quiet)
    const afterLoud = quiet.gainLinear
    expect(afterLoud).toBeLessThan(boosted * 0.7)
    // 0.5 s of quiet audio again recovers only part of the way.
    settle(0.05, 0.5, quiet)
    expect(quiet.gainLinear).toBeLessThan(boosted)
    expect(quiet.gainLinear).toBeGreaterThan(afterLoud)
    expect(quiet.gainLinear - afterLoud).toBeLessThan(boosted - afterLoud)
  })

  it('honours custom configs', () => {
    const config = { ...DEFAULT_AUDIO_AGC_CONFIG, minGain: 0.5, maxGain: 1.5 }
    const state = initAudioAgcState()
    for (let i = 0; i < 4000; i++) processAudioAgc(state, sine(0.01), DT, config)
    expect(state.gainLinear).toBeLessThanOrEqual(1.5)
    const loud = initAudioAgcState()
    for (let i = 0; i < 4000; i++) processAudioAgc(loud, sine(1), DT, config)
    expect(loud.gainLinear).toBeGreaterThanOrEqual(0.5)
  })

  it('gain is always finite and within [minGain, maxGain] for random audio (property)', () => {
    const rng = mulberry32(14)
    for (let run = 0; run < 30; run++) {
      const state = initAudioAgcState()
      for (let i = 0; i < 300; i++) {
        const level = rng() < 0.2 ? 0 : rng() ** 3 * 2
        const block = new Float32Array(256)
        for (let s = 0; s < block.length; s++) block[s] = (rng() * 2 - 1) * level
        const dt = rng() * 0.05
        const gain = processAudioAgc(state, block, dt)
        expect(Number.isFinite(gain)).toBe(true)
        expect(gain).toBeGreaterThanOrEqual(minGain - 1e-12)
        expect(gain).toBeLessThanOrEqual(maxGain + 1e-12)
        expect(state.envelopeRms).toBeGreaterThanOrEqual(0)
        expect(state.envelopePeak).toBeGreaterThanOrEqual(0)
      }
    }
  })
})

describe('combineManualAndAgcGain', () => {
  it('multiplies and clamps', () => {
    expect(combineManualAndAgcGain(1.5, 2, 0, 4)).toBe(3)
    expect(combineManualAndAgcGain(3, 3, 0, 4)).toBe(4)
    expect(combineManualAndAgcGain(0.1, 0.1, 0.05, 4)).toBe(0.05)
  })

  it('maps non-finite products to the minimum', () => {
    expect(combineManualAndAgcGain(NaN, 2, 0.5, 4)).toBe(0.5)
    expect(combineManualAndAgcGain(Infinity, 2, 0.5, 4)).toBe(0.5)
  })
})
