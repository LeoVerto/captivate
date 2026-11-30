import { describe, expect, it, vi } from 'vitest'
import {
  effectDisplayNames,
  effectTypeFromDisplayName,
  effectTypes,
  initEffectConfig,
  initEffectsConfig,
  type EffectType,
} from './effectConfigs'

const ALL_TYPES = Object.keys(effectDisplayNames) as EffectType[]

describe('effect configs', () => {
  it.each(ALL_TYPES)('initEffectConfig(%s) builds a config of that type', (type) => {
    expect(initEffectConfig(type).type).toBe(type)
  })

  it('returns fresh objects each call (no shared mutable defaults)', () => {
    const a = initEffectConfig('UnrealBloom')
    const b = initEffectConfig('UnrealBloom')
    expect(a).toEqual(b)
    expect(a).not.toBe(b)
    if (a.type === 'UnrealBloom') a.strength = 99
    expect(b.type === 'UnrealBloom' && b.strength).toBe(0.5)
  })

  it('falls back to Pixel and logs for an unknown type (e.g. from a newer save)', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(initEffectConfig('Hologram' as EffectType).type).toBe('Pixel')
    expect(spy).toHaveBeenCalled()
  })

  it('Pixel default size is inside its documented 1..64 range', () => {
    const cfg = initEffectConfig('Pixel')
    expect(cfg.type === 'Pixel' && cfg.pixelSize).toBeGreaterThanOrEqual(1)
    expect(cfg.type === 'Pixel' && cfg.pixelSize).toBeLessThanOrEqual(64)
  })

  it('every selectable effect has a display name, and names are unique', () => {
    for (const type of effectTypes) expect(effectDisplayNames[type]).toBeTruthy()
    const names = ALL_TYPES.map((t) => effectDisplayNames[t])
    expect(new Set(names).size).toBe(names.length)
  })

  it('display names round-trip to types', () => {
    for (const type of ALL_TYPES) {
      expect(effectTypeFromDisplayName(effectDisplayNames[type])).toBe(type)
    }
  })

  it('an unknown display name falls back to Pixel', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    expect(effectTypeFromDisplayName('nope')).toBe('Pixel')
  })

  it('a new layer starts with no effects', () => {
    expect(initEffectsConfig()).toEqual([])
  })

  it('RenderLayer nests a full builtin layer config', () => {
    const cfg = initEffectConfig('RenderLayer')
    expect(cfg.type === 'RenderLayer' && cfg.layerConfig.container).toBe('builtin')
  })
})
