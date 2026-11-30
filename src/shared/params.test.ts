import { describe, expect, it } from 'vitest'
import {
  MOVER_PHASE_MAX_DEG,
  defaultOutputParams,
  defaultParamsList,
  getMoverPhaseParams,
  getParam,
  initBaseParams,
  initModulation,
  initParams,
  moverPhaseParamToDegrees,
  paramDisplayName,
  visualSliderParams,
} from './params'

describe('getParam', () => {
  it('returns the stored value, including 0', () => {
    expect(getParam({ hue: 0.9 }, 'hue')).toBe(0.9)
    expect(getParam({ intensity: 0 }, 'intensity')).toBe(0)
  })

  it('falls back to the documented default when the key is missing or undefined', () => {
    expect(getParam({}, 'hue')).toBe(0.5)
    expect(getParam({ hue: undefined }, 'hue')).toBe(0.5)
    expect(getParam({}, 'intensity')).toBe(1)
    expect(getParam({}, 'width')).toBe(1)
    expect(getParam({}, 'strobe')).toBe(0)
    expect(getParam({}, 'moverMode')).toBe(0)
    expect(getParam({}, 'atmosFxtrLevel')).toBe(1)
  })

  it('an absent randomize/chase is OFF (0) while a freshly added param starts ON (1)', () => {
    expect(getParam({}, 'randomize')).toBe(0)
    expect(getParam({}, 'chase')).toBe(0)
    expect(initParams().randomize).toBe(1)
    expect(initParams().chase).toBe(1)
  })

  it('every DefaultParam has a fallback so getParam never returns undefined', () => {
    const everyParam = Object.keys(initParams()) as Array<keyof ReturnType<typeof initParams>>
    for (const param of everyParam) {
      expect(typeof getParam({}, param)).toBe('number')
    }
  })

  it('agrees with initParams for every param except randomize/chase', () => {
    const params = initParams()
    for (const [key, value] of Object.entries(params)) {
      if (key === 'randomize' || key === 'chase') continue
      expect(getParam({}, key as never)).toBe(value)
    }
  })
})

describe('defaults', () => {
  it('initParams and defaultParamsList only use known params', () => {
    const known = new Set(Object.keys(initParams()))
    for (const param of defaultParamsList) {
      expect(known.has(param)).toBe(true)
    }
    expect(new Set(defaultParamsList).size).toBe(defaultParamsList.length)
  })

  it('every default value is within 0..1', () => {
    for (const value of Object.values(initParams())) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
    for (const value of Object.values(initBaseParams())) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
    for (const value of Object.values(defaultOutputParams())) {
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThanOrEqual(1)
    }
  })

  it('factories return fresh objects', () => {
    expect(initParams()).not.toBe(initParams())
    expect(initBaseParams()).not.toBe(initBaseParams())
    expect(defaultOutputParams()).not.toBe(defaultOutputParams())
    expect(initModulation()).toEqual({})
    expect(initModulation()).not.toBe(initModulation())
  })

  it('output defaults are a subset of base defaults (no stray keys)', () => {
    const base = initBaseParams()
    for (const [key, value] of Object.entries(defaultOutputParams())) {
      expect(base[key]).toBe(value)
    }
  })

  it('lists the eight visualizer sliders', () => {
    expect(visualSliderParams).toHaveLength(8)
    for (const param of visualSliderParams) {
      expect(getParam({}, param)).toBe(0.5)
    }
  })
})

describe('getMoverPhaseParams', () => {
  it('is zero when nothing is set', () => {
    expect(getMoverPhaseParams({})).toEqual({ phasePan: 0, phaseTilt: 0 })
  })

  it('reads the split pan/tilt params independently', () => {
    expect(getMoverPhaseParams({ moverPhasePan: 0.4, moverPhaseTilt: 0.8 })).toEqual({ phasePan: 0.4, phaseTilt: 0.8 })
    expect(getMoverPhaseParams({ moverPhasePan: 0.4 })).toEqual({ phasePan: 0.4, phaseTilt: 0 })
    expect(getMoverPhaseParams({ moverPhaseTilt: 0.4 })).toEqual({ phasePan: 0, phaseTilt: 0.4 })
  })

  it('legacy moverPhase drives both axes when the split params are absent', () => {
    expect(getMoverPhaseParams({ moverPhase: 0.6 })).toEqual({ phasePan: 0.6, phaseTilt: 0.6 })
  })

  it('split params win over legacy per axis', () => {
    expect(getMoverPhaseParams({ moverPhase: 0.6, moverPhasePan: 0.1 })).toEqual({ phasePan: 0.1, phaseTilt: 0.6 })
    expect(getMoverPhaseParams({ moverPhase: 0.6, moverPhasePan: 0, moverPhaseTilt: 0 })).toEqual({
      phasePan: 0,
      phaseTilt: 0,
    })
  })

  it('clamps to 0..1 and repairs non-finite values', () => {
    expect(getMoverPhaseParams({ moverPhasePan: 4, moverPhaseTilt: -2 })).toEqual({ phasePan: 1, phaseTilt: 0 })
    expect(getMoverPhaseParams({ moverPhasePan: NaN, moverPhaseTilt: Infinity })).toEqual({ phasePan: 0, phaseTilt: 0 })
    expect(getMoverPhaseParams({ moverPhase: NaN })).toEqual({ phasePan: 0, phaseTilt: 0 })
  })
})

describe('moverPhaseParamToDegrees', () => {
  it('maps 0..1 onto 0..45 degrees', () => {
    expect(MOVER_PHASE_MAX_DEG).toBe(45)
    expect(moverPhaseParamToDegrees(0)).toBe(0)
    expect(moverPhaseParamToDegrees(0.5)).toBe(22.5)
    expect(moverPhaseParamToDegrees(1)).toBe(45)
  })

  it('never exceeds 45 degrees and is 0 for garbage', () => {
    expect(moverPhaseParamToDegrees(9)).toBe(45)
    expect(moverPhaseParamToDegrees(-9)).toBe(0)
    expect(moverPhaseParamToDegrees(NaN)).toBe(0)
  })
})

describe('paramDisplayName', () => {
  it('uses friendly names where defined and echoes unknown keys', () => {
    expect(paramDisplayName('xAxis')).toBe('Pan')
    expect(paramDisplayName('yAxis')).toBe('Tilt')
    expect(paramDisplayName('moverSpread')).toBe('Tandem Spread')
    expect(paramDisplayName('custom-thing')).toBe('custom-thing')
    expect(paramDisplayName('hue')).toBe('hue')
  })

  it.fails('BUG-U4-16: does not leak Object.prototype members as display names', () => {
    // paramDisplayNames is a plain object literal, so 'constructor' / 'toString'
    // resolve to functions (a UI label would render a function).
    expect(typeof paramDisplayName('constructor')).toBe('string')
    expect(typeof paramDisplayName('toString')).toBe('string')
  })
})
