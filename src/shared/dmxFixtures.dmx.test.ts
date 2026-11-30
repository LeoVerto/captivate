import { describe, expect, it } from 'vitest'
import {
  DMX_MAX_UNIVERSES,
  DMX_MAX_VALUE,
  DMX_MIN_VALUE,
  DMX_NUM_CHANNELS,
  LEGACY_SUB_FIXTURE_LABEL_REMAP,
  axisDirName,
  buildLegacySubFixtureLabelRemap,
  fixtureChannelLeafChannels,
  fixtureDmxFootprintChannelCount,
  fixtureTypeHasFocusChannel,
  fixtureTypeHasPrismChannel,
  inferFixtureModelKind,
  initChannelAxis,
  initChannelColor,
  initChannelCustom,
  initChannelFxtrLevel,
  initChannelFxtrTrigger,
  initChannelMaster,
  initChannelSplit,
  initChannelSplitFromChannel,
  initChannelStrobe,
  initFixtureChannel,
  initFixtureType,
  initSplitChannelRange,
  isMoverFixtureType,
  legacySubFixtureLabel,
  migrateLegacyFixtureChannelDiscriminators,
  migrateLegacyFixturePersistedJson,
  migrateLegacySubFixtureGroupLabelsOnFixtureType,
  normalizeDmxUniverseChannels,
  remapLegacySubFixtureGroupNames,
  remapLegacySubFixtureGroupRecord,
  subFixtureLabel,
  universeHasMovers,
  zeroUnpatchedDmxChannels,
  channelTypes,
  nonSplitChannelTypes,
  type FixtureChannel,
} from './dmxFixtures'
import { mulberry32 } from 'test/helpers/determinism'
import {
  axisChannel,
  customChannel,
  fixtureType,
  fxtrLevel,
  fxtrTrigger,
  masterChannel,
  patched,
  rgbChannels,
  subFixture,
} from 'test/helpers/dmxCoreFactories'

describe('DMX constants', () => {
  it('match the DMX512 / app limits', () => {
    expect(DMX_NUM_CHANNELS).toBe(512)
    expect(DMX_MAX_UNIVERSES).toBe(16)
    expect(DMX_MIN_VALUE).toBe(0)
    expect(DMX_MAX_VALUE).toBe(255)
  })
})

describe('fixtureDmxFootprintChannelCount', () => {
  it('is the number of channels for a plain fixture', () => {
    expect(fixtureDmxFootprintChannelCount(fixtureType(rgbChannels()))).toBe(3)
    expect(fixtureDmxFootprintChannelCount(fixtureType([]))).toBe(0)
  })

  it('grows to cover the highest subfixture channel index', () => {
    const type = fixtureType(rgbChannels(), { subFixtures: [subFixture([0, 7])] })
    expect(fixtureDmxFootprintChannelCount(type)).toBe(8)
  })

  it('ignores negative, non-finite subfixture indexes and floors fractions', () => {
    const type = fixtureType(rgbChannels(), {
      subFixtures: [subFixture([-3, Number.NaN, Infinity]), subFixture([4.9])],
    })
    expect(fixtureDmxFootprintChannelCount(type)).toBe(5)
  })

  it('never shrinks below the channel count', () => {
    const type = fixtureType(rgbChannels(), { subFixtures: [subFixture([0])] })
    expect(fixtureDmxFootprintChannelCount(type)).toBe(3)
  })
})

describe('zeroUnpatchedDmxChannels', () => {
  const types = {
    rgb: fixtureType(rgbChannels(), { id: 'rgb' }),
    four: fixtureType([...rgbChannels(), masterChannel()], { id: 'four' }),
  }
  const full = () => new Array<number>(512).fill(200)

  it('zeroes everything that no fixture covers and keeps patched channels', () => {
    const ch = full()
    zeroUnpatchedDmxChannels([patched('rgb', 10)], types, ch)
    for (let i = 0; i < 512; i++) {
      expect(ch[i]).toBe(i >= 9 && i <= 11 ? 200 : 0)
    }
  })

  it('zeroes the whole universe when nothing is patched', () => {
    const ch = full()
    zeroUnpatchedDmxChannels([], types, ch)
    expect(ch.every((v) => v === 0)).toBe(true)
  })

  it('a fixture starting at channel 510 covers 510..512 only and cannot spill past the universe', () => {
    const ch = full()
    zeroUnpatchedDmxChannels([patched('four', 510)], types, ch)
    expect(ch.length).toBe(512)
    expect(ch.slice(0, 509).every((v) => v === 0)).toBe(true)
    expect(ch.slice(509)).toEqual([200, 200, 200])
  })

  it('a fixture starting at channel 512 covers one channel', () => {
    const ch = full()
    zeroUnpatchedDmxChannels([patched('four', 512)], types, ch)
    expect(ch[511]).toBe(200)
    expect(ch.slice(0, 511).every((v) => v === 0)).toBe(true)
  })

  it('ignores fixtures starting below 1, above 512, non-finite or of an unknown type', () => {
    const ch = full()
    zeroUnpatchedDmxChannels(
      [
        patched('rgb', 0),
        patched('rgb', -4),
        patched('rgb', 513),
        patched('rgb', Number.NaN),
        patched('missing', 20),
      ],
      types,
      ch
    )
    expect(ch.every((v) => v === 0)).toBe(true)
  })

  it('treats overlapping patches deterministically as the union of both footprints', () => {
    const a = full()
    const b = full()
    const f1 = patched('rgb', 10)
    const f2 = patched('rgb', 11)
    zeroUnpatchedDmxChannels([f1, f2], types, a)
    zeroUnpatchedDmxChannels([f2, f1], types, b)
    expect(a).toEqual(b)
    for (let i = 0; i < 512; i++) {
      expect(a[i]).toBe(i >= 9 && i <= 12 ? 200 : 0)
    }
  })

  it('truncates a buffer that grew past 512 channels', () => {
    const ch = new Array<number>(600).fill(5)
    zeroUnpatchedDmxChannels([patched('rgb', 1)], types, ch)
    expect(ch.length).toBe(512)
  })

  it('rounds a fractional start address', () => {
    const ch = full()
    zeroUnpatchedDmxChannels([patched('rgb', 10.4)], types, ch)
    expect(ch[9]).toBe(200)
    expect(ch[8]).toBe(0)
  })

  it('respects subfixture-extended footprints', () => {
    const wide = fixtureType(rgbChannels(), { id: 'wide', subFixtures: [subFixture([0, 5])] })
    const ch = full()
    zeroUnpatchedDmxChannels([patched('wide', 1)], { wide }, ch)
    expect(ch.slice(0, 6).every((v) => v === 200)).toBe(true)
    expect(ch.slice(6).every((v) => v === 0)).toBe(true)
  })
})

describe('normalizeDmxUniverseChannels', () => {
  it('returns exactly 512 values for short, long and empty input', () => {
    expect(normalizeDmxUniverseChannels([]).length).toBe(512)
    expect(normalizeDmxUniverseChannels([1, 2, 3]).length).toBe(512)
    expect(normalizeDmxUniverseChannels(new Array<number>(700).fill(9)).length).toBe(512)
  })

  it('zero-fills short input and keeps leading values', () => {
    const out = normalizeDmxUniverseChannels([5, 6, 7])
    expect(out.slice(0, 4)).toEqual([5, 6, 7, 0])
  })

  it('clamps, rounds and zeroes non-finite values when it has to rebuild the array', () => {
    const out = normalizeDmxUniverseChannels([-4, 300, 1.4, 1.5, Number.NaN, Infinity, -Infinity])
    expect(out.slice(0, 7)).toEqual([0, 255, 1, 2, 0, 0, 0])
  })

  it('rebuilds a 512 array that contains NaN', () => {
    const input = new Array<number>(512).fill(10)
    input[100] = Number.NaN
    const out = normalizeDmxUniverseChannels(input)
    expect(out[100]).toBe(0)
    expect(out[99]).toBe(10)
    expect(out.length).toBe(512)
  })

  it('returns an already valid 512 array unchanged', () => {
    const input = new Array<number>(512).fill(10)
    expect(normalizeDmxUniverseChannels(input)).toBe(input)
  })

  // The doc comment promises "512 finite byte values", but a full-length,
  // all-finite array is returned as is, so out-of-range values pass through.
  it.fails('BUG-U1-05: a full-length array with out-of-range values is clamped to 0..255', () => {
    const input = new Array<number>(512).fill(10)
    input[0] = 300
    input[1] = -20
    const out = normalizeDmxUniverseChannels(input)
    expect(out[0]).toBe(255)
    expect(out[1]).toBe(0)
  })

  it('keeps every value finite and within length for random garbage (seeded)', () => {
    const rng = mulberry32(8)
    for (let n = 0; n < 50; n++) {
      const len = Math.floor(rng() * 700)
      const input = Array.from({ length: len }, () => {
        const r = rng()
        return r < 0.1 ? Number.NaN : r < 0.2 ? Infinity : rng() * 600 - 200
      })
      const out = normalizeDmxUniverseChannels(input)
      expect(out.length).toBe(512)
      for (const v of out) expect(Number.isFinite(v)).toBe(true)
    }
  })
})

describe('legacy fixture rewrites', () => {
  it('rewrites legacy channel and model discriminators in persisted JSON', () => {
    const json =
      '{"a":{"type":"fxTrigger"},"b":{"type":"fxLevel"},"model":{"kind":"atmosphericFx"}}'
    expect(migrateLegacyFixturePersistedJson(json)).toBe(
      '{"a":{"type":"fxtrTrigger"},"b":{"type":"fxtrLevel"},"model":{"kind":"atmosphericFxtr"}}'
    )
  })

  it('leaves current JSON untouched', () => {
    const json = '{"type":"fxtrTrigger","kind":"atmosphericFxtr"}'
    expect(migrateLegacyFixturePersistedJson(json)).toBe(json)
  })

  it('migrates legacy channel discriminators on channel arrays without sharing references', () => {
    const legacy = [
      { type: 'fxTrigger', name: 'Fog', off: 0, on: 255 },
      { type: 'fxLevel', name: 'Vol', default: 0, min: 0, max: 255 },
      { type: 'master', min: 0, max: 255, isOnOff: false },
    ] as unknown as FixtureChannel[]
    const migrated = migrateLegacyFixtureChannelDiscriminators(legacy)
    expect(migrated.map((c) => c.type)).toEqual(['fxtrTrigger', 'fxtrLevel', 'master'])
    expect(migrated[0]).not.toBe(legacy[0])
    expect((legacy[0] as { type: string }).type).toBe('fxTrigger')
  })
})

describe('sub-fixture labels', () => {
  it('labels 0..25 a..z then continues with aa, ab, ... (spreadsheet style)', () => {
    expect(subFixtureLabel(0)).toBe('a')
    expect(subFixtureLabel(25)).toBe('z')
    expect(subFixtureLabel(26)).toBe('aa')
    expect(subFixtureLabel(27)).toBe('ab')
    expect(subFixtureLabel(51)).toBe('az')
    expect(subFixtureLabel(52)).toBe('ba')
    expect(subFixtureLabel(701)).toBe('zz')
    expect(subFixtureLabel(702)).toBe('aaa')
  })

  it('labels are unique for the first 1000 indexes', () => {
    const labels = new Set(Array.from({ length: 1000 }, (_, i) => subFixtureLabel(i)))
    expect(labels.size).toBe(1000)
  })

  it('falls back to "a" for invalid indexes', () => {
    expect(subFixtureLabel(-1)).toBe('a')
    expect(subFixtureLabel(Number.NaN)).toBe('a')
    expect(legacySubFixtureLabel(-1)).toBe('a')
    expect(legacySubFixtureLabel(Number.NaN)).toBe('a')
  })

  it('legacy labels continue with raw ASCII past z', () => {
    expect(legacySubFixtureLabel(0)).toBe('a')
    expect(legacySubFixtureLabel(26)).toBe('{')
  })

  it('the legacy remap maps every differing label to its modern label', () => {
    const remap = buildLegacySubFixtureLabelRemap(60)
    expect(remap.get('{')).toBe('aa')
    expect(remap.get('|')).toBe('ab')
    expect(remap.has('a')).toBe(false)
    expect(remap.has('z')).toBe(false)
    expect(LEGACY_SUB_FIXTURE_LABEL_REMAP.get('{')).toBe('aa')
    expect(buildLegacySubFixtureLabelRemap(0).size).toBe(0)
    expect(buildLegacySubFixtureLabelRemap(26).size).toBe(0)
  })

  it('remaps group names, records and fixture types without touching modern labels', () => {
    expect(remapLegacySubFixtureGroupNames(['a', '{', 'Front'])).toEqual(['a', 'aa', 'Front'])

    const record: { [k: string]: boolean | undefined } = { '{': true, a: false }
    remapLegacySubFixtureGroupRecord(record)
    expect(record).toEqual({ aa: true, a: false })

    const type = fixtureType([], {
      groups: ['{'],
      subFixtures: [subFixture([], { name: '{', groups: ['|'] })],
    })
    migrateLegacySubFixtureGroupLabelsOnFixtureType(type)
    expect(type.groups).toEqual(['aa'])
    expect(type.subFixtures[0].name).toBe('aa')
    expect(type.subFixtures[0].groups).toEqual(['ab'])

    const untouched = fixtureType([], { groups: ['x'] })
    migrateLegacySubFixtureGroupLabelsOnFixtureType(untouched, new Map())
    expect(untouched.groups).toEqual(['x'])
  })
})

describe('channel model', () => {
  it('initFixtureChannel creates a valid channel of every type', () => {
    for (const type of channelTypes) {
      const ch = initFixtureChannel(type)
      expect(ch.type).toBe(type)
    }
    expect(initFixtureChannel().type).toBe('master')
    expect(nonSplitChannelTypes).not.toContain('split')
    expect(nonSplitChannelTypes).toHaveLength(channelTypes.length - 1)
  })

  it('channel initialisers default to the full 0..255 range', () => {
    expect(initChannelMaster()).toMatchObject({ min: 0, max: 255, isOnOff: false })
    expect(initChannelAxis('y', true)).toMatchObject({ dir: 'y', isFine: true, min: 0, max: 255 })
    expect(initChannelCustom('x')).toMatchObject({ min: 0, max: 255, default: 0 })
    expect(initChannelStrobe()).toMatchObject({ default_solid: 0, default_strobe: 255 })
    expect(initChannelFxtrTrigger('F')).toMatchObject({ off: 0, on: 255 })
    expect(initChannelFxtrLevel('L')).toMatchObject({ default: 0, min: 0, max: 255 })
    expect(initChannelColor(0.3, 0).color.kind).toBe('white')
    expect(initChannelColor(0.3, 1).color.kind).toBe('color')
  })

  it('axisDirName names pan and tilt', () => {
    expect(axisDirName('x')).toBe('Pan')
    expect(axisDirName('y')).toBe('Tilt')
  })

  it('initChannelSplit covers 0..255 with two ranges without gaps', () => {
    const split = initChannelSplit()
    expect(split.ranges).toHaveLength(2)
    expect(split.ranges[0].min).toBe(0)
    expect(split.ranges[1].min).toBe(split.ranges[0].max + 1)
    expect(split.ranges[1].max).toBe(255)
  })

  it('initSplitChannelRange orders, clamps and names ranges', () => {
    const r = initSplitChannelRange(300, -5, initChannelMaster(), '   ')
    expect(r.min).toBe(0)
    expect(r.max).toBe(255)
    expect(r.name).toBe('Range')
    const swapped = initSplitChannelRange(200, 100, initChannelMaster(), 'Dim')
    expect([swapped.min, swapped.max]).toEqual([100, 200])
    expect(swapped.name).toBe('Dim')
    const nan = initSplitChannelRange(Number.NaN, Number.NaN, initChannelMaster())
    expect(Number.isFinite(nan.min) && Number.isFinite(nan.max)).toBe(true)
  })

  it('range ids are unique', () => {
    const split = initChannelSplit()
    expect(split.ranges[0].id).not.toBe(split.ranges[1].id)
  })

  it('initChannelSplitFromChannel wraps a leaf over the full range and copies an existing split', () => {
    const wrapped = initChannelSplitFromChannel(initChannelMaster())
    expect(wrapped.ranges).toHaveLength(1)
    expect([wrapped.ranges[0].min, wrapped.ranges[0].max]).toEqual([0, 255])
    const original = initChannelSplit()
    const copy = initChannelSplitFromChannel(original)
    expect(copy).toEqual(original)
    expect(copy.ranges).not.toBe(original.ranges)
  })

  it('fixtureChannelLeafChannels flattens a split into its range channels', () => {
    const split = initChannelSplit()
    expect(fixtureChannelLeafChannels(split)).toEqual(split.ranges.map((r) => r.channel))
    const leaf = initChannelMaster()
    expect(fixtureChannelLeafChannels(leaf)).toEqual([leaf])
  })

  it('initFixtureType gives each type a unique id and an empty patch', () => {
    const a = initFixtureType()
    const b = initFixtureType()
    expect(a.id).not.toBe(b.id)
    expect(a.channels.length).toBe(1)
    expect(a.subFixtures).toEqual([])
  })
})

describe('mover / focus / prism detection', () => {
  const mover = fixtureType([axisChannel('x', false), axisChannel('y', false)], { id: 'm' })

  it('a mover needs coarse pan and coarse tilt', () => {
    expect(isMoverFixtureType(mover)).toBe(true)
    expect(isMoverFixtureType(fixtureType([axisChannel('x', false)]))).toBe(false)
    expect(
      isMoverFixtureType(fixtureType([axisChannel('x', true), axisChannel('y', true)]))
    ).toBe(false)
    expect(isMoverFixtureType(fixtureType(rgbChannels()))).toBe(false)
  })

  it('finds pan/tilt inside split channels', () => {
    const split: FixtureChannel = {
      type: 'split',
      ranges: [
        { id: '1', name: 'p', min: 0, max: 255, channel: axisChannel('x', false) as never },
      ],
    }
    expect(isMoverFixtureType(fixtureType([split, axisChannel('y', false)]))).toBe(true)
  })

  it('universeHasMovers checks the patched fixtures only', () => {
    const types = { m: mover, p: fixtureType(rgbChannels(), { id: 'p' }) }
    expect(universeHasMovers([patched('p', 1)], types)).toBe(false)
    expect(universeHasMovers([patched('p', 1), patched('m', 10)], types)).toBe(true)
    expect(universeHasMovers([patched('unknown', 1)], types)).toBe(false)
    expect(universeHasMovers([], types)).toBe(false)
  })

  it('detects focus (typed or named) and prism channels', () => {
    expect(
      fixtureTypeHasFocusChannel(fixtureType([{ type: 'focus', min: 0, max: 255, default: 0 }]))
    ).toBe(true)
    expect(fixtureTypeHasFocusChannel(fixtureType([customChannel(' Beam FOCUS ')]))).toBe(true)
    expect(fixtureTypeHasFocusChannel(fixtureType(rgbChannels()))).toBe(false)
    expect(
      fixtureTypeHasPrismChannel(
        fixtureType([{ type: 'prismMap', defaultIndex: 0, prisms: [] }])
      )
    ).toBe(true)
    expect(fixtureTypeHasPrismChannel(fixtureType(rgbChannels()))).toBe(false)
  })

  it('infers the model kind from the channel set', () => {
    expect(inferFixtureModelKind(fixtureType([fxtrTrigger('F'), fxtrLevel('L')]))).toBe(
      'atmosphericFxtr'
    )
    expect(inferFixtureModelKind(mover)).toBe('moverSpot')
    expect(inferFixtureModelKind(fixtureType(rgbChannels(), { name: 'LED Uplight 6' }))).toBe(
      'uplight'
    )
    expect(
      inferFixtureModelKind(
        fixtureType(rgbChannels(), {
          subFixtures: [subFixture([0]), subFixture([1]), subFixture([2])],
        })
      )
    ).toBe('washBar')
    expect(inferFixtureModelKind(fixtureType(rgbChannels()))).toBe('parCan')
  })
})
