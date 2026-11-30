import { describe, expect, it } from 'vitest'
import {
  AUDIO_BAND_MAX_LEVEL_UI,
  LFO_SHAPE_SLIDER_THUMB_DIAMETER_REM,
  LFO_SHAPE_SLIDER_THUMB_RADIUS_REM,
  clampSliderValue,
  sliderValueToThumbNorm,
} from './lfoShapeSlider'
import {
  LFO_UI_PERIOD_OPTIONS,
  doubleLfoPeriod,
  halfLfoPeriod,
  quantizeBeatEighth,
  quantizePhaseShiftToBeatEighth,
  snapLfoPeriodToUi,
} from './lfoPeriod'

describe('lfoPeriod', () => {
  it('quantizeBeatEighth snaps to the 1/8-beat grid', () => {
    expect(quantizeBeatEighth(1)).toBe(1)
    expect(quantizeBeatEighth(1.06)).toBe(1)
    expect(quantizeBeatEighth(1.07)).toBe(1.125)
    expect(quantizeBeatEighth(-0.3)).toBe(-0.25)
  })

  it('quantizeBeatEighth falls back to a quarter beat for non-finite input', () => {
    expect(quantizeBeatEighth(NaN)).toBe(0.25)
    expect(quantizeBeatEighth(Infinity)).toBe(0.25)
  })

  it('quantizePhaseShiftToBeatEighth lands on 1/(period*8) steps within [0, 1]', () => {
    // period 4 -> step 1/32
    expect(quantizePhaseShiftToBeatEighth(0.5, 4)).toBeCloseTo(0.5, 12)
    expect(quantizePhaseShiftToBeatEighth(0.51, 4)).toBeCloseTo(16 / 32, 12)
    expect(quantizePhaseShiftToBeatEighth(0.52, 4)).toBeCloseTo(17 / 32, 12)
    for (const shift of [-1, 0, 0.3, 1, 7, NaN]) {
      for (const period of [0, 0.25, 1, 4, 32, NaN, -4]) {
        const out = quantizePhaseShiftToBeatEighth(shift, period)
        expect(Number.isFinite(out)).toBe(true)
        expect(out).toBeGreaterThanOrEqual(0)
        expect(out).toBeLessThanOrEqual(1)
      }
    }
  })

  it('snapLfoPeriodToUi picks the nearest UI option and clamps to the range', () => {
    expect(snapLfoPeriodToUi(0)).toBe(0.25)
    expect(snapLfoPeriodToUi(-5)).toBe(0.25)
    expect(snapLfoPeriodToUi(0.3)).toBe(0.25)
    expect(snapLfoPeriodToUi(3)).toBe(2) // equidistant: first (lower) option wins
    expect(snapLfoPeriodToUi(3.1)).toBe(4)
    expect(snapLfoPeriodToUi(100)).toBe(32)
    for (const option of LFO_UI_PERIOD_OPTIONS) {
      expect(snapLfoPeriodToUi(option)).toBe(option)
    }
  })

  it('snapLfoPeriodToUi never returns an invalid period for NaN input', () => {
    expect(LFO_UI_PERIOD_OPTIONS).toContain(snapLfoPeriodToUi(NaN))
  })

  it('half/double walk the option ladder and saturate at its ends', () => {
    expect(halfLfoPeriod(4)).toBe(2)
    expect(doubleLfoPeriod(4)).toBe(8)
    expect(halfLfoPeriod(0.25)).toBe(0.25)
    expect(doubleLfoPeriod(32)).toBe(32)
    let period: number = 0.25
    for (let i = 0; i < 7; i++) period = doubleLfoPeriod(period)
    expect(period).toBe(32)
  })
})

describe('lfoShapeSlider', () => {
  it('exposes consistent thumb geometry', () => {
    expect(LFO_SHAPE_SLIDER_THUMB_DIAMETER_REM).toBeCloseTo(LFO_SHAPE_SLIDER_THUMB_RADIUS_REM * 2, 12)
    expect(AUDIO_BAND_MAX_LEVEL_UI).toBeGreaterThan(0)
    expect(AUDIO_BAND_MAX_LEVEL_UI).toBeLessThanOrEqual(1)
  })

  it('clampSliderValue clamps and maps non-finite to min', () => {
    expect(clampSliderValue(5, 0, 1)).toBe(1)
    expect(clampSliderValue(-5, 0, 1)).toBe(0)
    expect(clampSliderValue(0.4, 0, 1)).toBe(0.4)
    expect(clampSliderValue(NaN, 2, 9)).toBe(2)
    expect(clampSliderValue(Infinity, 2, 9)).toBe(2)
  })

  it('sliderValueToThumbNorm normalises into [0, 1]', () => {
    expect(sliderValueToThumbNorm(5, 0, 10)).toBe(0.5)
    expect(sliderValueToThumbNorm(-3, 0, 10)).toBe(0)
    expect(sliderValueToThumbNorm(30, 0, 10)).toBe(1)
    expect(sliderValueToThumbNorm(NaN, 0, 10)).toBe(0)
  })

  it('sliderValueToThumbNorm centres a degenerate range', () => {
    expect(sliderValueToThumbNorm(1, 5, 5)).toBe(0.5)
    expect(sliderValueToThumbNorm(1, 9, 5)).toBe(0.5)
  })
})
