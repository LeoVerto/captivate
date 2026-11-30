import { describe, expect, it } from 'vitest'
import {
  flatten_fixture,
  flatten_fixtures,
  forEachChannel,
  getBrightness,
  getFixturesInGroups,
  getMovingWindow,
  getSortedGroups,
  getSortedGroupsForFixture,
  getSortedGroupsForFixtureType,
  getSortedGroupsFromPlacedFixtures,
  getWindowMultiplier2D,
  getWindowRandomizerLevel,
  listColorMapSlots,
  windowAxisOverlapMultiplier,
} from './dmxUtil'
import { initMoverCalibration, type ChannelColorMap } from './dmxFixtures'
import { colorByName } from './dmxColors'
import {
  axisChannel,
  colorChannel,
  customChannel,
  flat,
  fixtureType,
  fxtrLevel,
  fxtrTrigger,
  masterChannel,
  patched,
  rgbChannels,
  subFixture,
} from 'test/helpers/dmxCoreFactories'

describe('windowAxisOverlapMultiplier', () => {
  const w = (pos: number, width: number) => ({ pos, width })

  it('is 1 when either window is missing', () => {
    expect(windowAxisOverlapMultiplier(undefined, w(0.5, 0.1))).toBe(1)
    expect(windowAxisOverlapMultiplier(w(0.5, 0.1), undefined)).toBe(1)
  })

  it('is 1 while the windows overlap, 0 outside with no feather', () => {
    expect(windowAxisOverlapMultiplier(w(0.5, 0.2), w(0.55, 0.2))).toBe(1)
    expect(windowAxisOverlapMultiplier(w(0.2, 0), w(0.5, 0.2))).toBe(0)
    // touching edge counts as overlap
    expect(windowAxisOverlapMultiplier(w(0.2, 0), w(0.3, 0.2))).toBe(1)
  })

  it('treats two zero-width windows as overlapping only at the same spot', () => {
    expect(windowAxisOverlapMultiplier(w(0.5, 0), w(0.5, 0))).toBe(1)
    expect(windowAxisOverlapMultiplier(w(0.5, 0), w(0.6, 0))).toBe(0)
  })

  it('feather softens the edge monotonically, staying in 0..1', () => {
    let last = 1
    for (let d = 0.1; d < 1; d += 0.02) {
      const v = windowAxisOverlapMultiplier(w(0.5, 0), w(0.5 + d, 0.1), 1)
      expect(v).toBeGreaterThanOrEqual(0)
      expect(v).toBeLessThanOrEqual(1)
      expect(v).toBeLessThanOrEqual(last + 1e-12)
      last = v
    }
    expect(last).toBe(0)
  })

  it('more feather reaches further', () => {
    const at = (feather: number) =>
      windowAxisOverlapMultiplier(w(0.5, 0), w(0.7, 0.1), feather)
    expect(at(0)).toBe(0)
    expect(at(0.5)).toBeGreaterThanOrEqual(at(0.2))
    expect(at(1)).toBeGreaterThanOrEqual(at(0.5))
    expect(at(1)).toBeGreaterThan(0)
  })
})

describe('getWindowMultiplier2D', () => {
  it('is the geometric mean of the per-axis multipliers', () => {
    const fixture = { x: { pos: 0.5, width: 0 }, y: { pos: 0.5, width: 0 } }
    const moving = { x: { pos: 0.5, width: 1 }, y: { pos: 0.5, width: 1 } }
    expect(getWindowMultiplier2D(fixture, moving)).toBe(1)
    const offY = { x: { pos: 0.5, width: 1 }, y: { pos: 0.1, width: 0 } }
    expect(getWindowMultiplier2D(fixture, offY)).toBe(0)
  })

  it('includes z only when both windows define it', () => {
    const fixture = { x: { pos: 0.5, width: 0 }, y: { pos: 0.5, width: 0 } }
    const moving = {
      x: { pos: 0.5, width: 1 },
      y: { pos: 0.5, width: 1 },
      z: { pos: 0.9, width: 0 },
    }
    expect(getWindowMultiplier2D(fixture, moving)).toBe(1)
    expect(getWindowMultiplier2D({ ...fixture, z: { pos: 0.1, width: 0 } }, moving)).toBe(0)
  })
})

describe('getMovingWindow / getWindowRandomizerLevel / getBrightness', () => {
  it('reads x/y windows from the params with full-stage defaults', () => {
    const win = getMovingWindow({})
    expect(win.x).toEqual({ pos: 0.5, width: 1 })
    expect(win.y).toEqual({ pos: 0.5, width: 1 })
    expect(win.z).toBeUndefined()
    expect(getMovingWindow({ x: 0.2, width: 0.3, y: 0.8, height: 0.1 })).toEqual({
      x: { pos: 0.2, width: 0.3 },
      y: { pos: 0.8, height: undefined, width: 0.1 },
    })
  })

  it('adds a z window when z or depth are present (stage-centred by default)', () => {
    const win = getMovingWindow({ z: 0, depth: 0.5 })
    expect(win.z).toBeDefined()
    // stage-centred: stage start 0..0.5 mirrored into internal 1..0.5
    expect(win.z!.pos).toBeCloseTo(0.75, 12)
    expect(win.z!.width).toBeCloseTo(0.5, 12)
  })

  it('uses a symmetric depth around z for dance-centre mode', () => {
    const win = getMovingWindow({ z: 0.4, depth: 0.2, zCenterReference: 1 })
    expect(win.z).toEqual({ pos: 0.4, width: 0.2 })
  })

  it('drops the z window when only 2D placement is wanted', () => {
    expect(getMovingWindow({ z: 0.4, depth: 0.2 }, true).z).toBeUndefined()
  })

  it('clamps z / depth into 0..1', () => {
    const win = getMovingWindow({ z: 7, depth: 7 })
    expect(win.z!.pos).toBeGreaterThanOrEqual(0)
    expect(win.z!.pos).toBeLessThanOrEqual(1)
    expect(win.z!.width).toBeGreaterThanOrEqual(0)
    expect(win.z!.width).toBeLessThanOrEqual(1)
  })

  it('getBrightness = brightness * window * randomizer * chase', () => {
    const fixtureWin = { x: { pos: 0.5, width: 0 }, y: { pos: 0.5, width: 0 } }
    const movingWin = getMovingWindow({})
    expect(getBrightness({ brightness: 0.8 }, 1, fixtureWin, movingWin)).toBeCloseTo(0.8, 12)
    expect(
      getBrightness({ brightness: 0.8, randomize: 1 }, 0.5, fixtureWin, movingWin)
    ).toBeCloseTo(0.4, 12)
    expect(
      getBrightness({ brightness: 1, chase: 1 }, 1, fixtureWin, movingWin, 0.25)
    ).toBeCloseTo(0.25, 12)
    expect(getWindowRandomizerLevel({}, 0.2, fixtureWin, movingWin)).toBe(1)
  })
})

describe('getFixturesInGroups', () => {
  const rgbFx = flat(rgbChannels(), { groups: ['Front'], fixtureTypeName: 'Par' })
  const backFx = flat(rgbChannels(), { groups: ['Back'], fixtureTypeName: 'Bar' })
  const mover = flat([axisChannel('x', false), axisChannel('y', false)], {
    groups: ['Stage'],
    fixtureTypeName: 'Spot',
  })
  const calibrated = flat([masterChannel()], {
    groups: [],
    moverCalibration: initMoverCalibration(),
  })
  const fog = flat([fxtrTrigger('Fog'), fxtrLevel('Volume')], { groups: [] })
  const hazer = flat([customChannel('Haze Output', { isControllable: true })], { groups: [] })
  const panCustom = flat([customChannel('Pan Speed', { isControllable: true })], { groups: [] })
  const all = [rgbFx, backFx, mover, calibrated, fog, hazer, panCustom]

  it('returns everything for an empty selection', () => {
    expect(getFixturesInGroups(all, {})).toEqual(all)
  })

  it('"All" matches every fixture, case-insensitively', () => {
    expect(getFixturesInGroups(all, { All: true })).toHaveLength(all.length)
    expect(getFixturesInGroups(all, { all: true })).toHaveLength(all.length)
  })

  it('the virtual Visualizer group never matches DMX fixtures', () => {
    expect(getFixturesInGroups(all, { Visualizer: true })).toEqual([])
  })

  it('Movers matches axis channels or mover calibration', () => {
    expect(getFixturesInGroups(all, { Movers: true })).toEqual([mover, calibrated])
  })

  it('Atmosphere matches fxtr channels and controllable fog-like custom channels only', () => {
    const out = getFixturesInGroups(all, { Atmosphere: true })
    expect(out).toContain(fog)
    expect(out).toContain(hazer)
    expect(out).not.toContain(panCustom)
    expect(out).not.toContain(rgbFx)
  })

  it('matches stored groups and fixture type names; false excludes', () => {
    expect(getFixturesInGroups(all, { Front: true })).toEqual([rgbFx])
    expect(getFixturesInGroups(all, { Par: true })).toEqual([rgbFx])
    expect(getFixturesInGroups([rgbFx, backFx], { Front: false })).toEqual([backFx])
    expect(getFixturesInGroups([rgbFx, backFx], { All: true, Back: false })).toEqual([rgbFx])
  })

  it('matches nothing for an unknown group', () => {
    expect(getFixturesInGroups(all, { Nope: true })).toEqual([])
  })
})

describe('flatten_fixture / flatten_fixtures / forEachChannel', () => {
  const dimmerRgb = fixtureType([masterChannel(), ...rgbChannels()], { id: 'dimmer-rgb', name: 'Dimmer RGB' })

  it('numbers channels from the fixture start address (1-based)', () => {
    const fx = patched('dimmer-rgb', 10)
    const flattened = flatten_fixture(fx, dimmerRgb, 10)
    const nums = flattened.flatMap((f) => f.channels.map(([n]) => n)).sort((a, b) => a - b)
    expect(nums).toEqual([10, 11, 12, 13])
  })

  it('partitions channels by colour family so splits can target emitters', () => {
    const flattened = flatten_fixture(patched('dimmer-rgb', 1), dimmerRgb, 1)
    expect(flattened).toHaveLength(2)
    const rgb = flattened.find((f) => f.groups.includes('Emitters RGB'))!
    expect(rgb.channels.map(([, c]) => c.type)).toEqual(['color', 'color', 'color'])
    const rest = flattened.find((f) => !f.groups.includes('Emitters RGB'))!
    expect(rest.channels.map(([, c]) => c.type)).toEqual(['master'])
  })

  it('does not split a fixture whose channels are all "other"', () => {
    const type = fixtureType([masterChannel(), customChannel('speed')])
    expect(flatten_fixture(patched('type-1', 1), type, 1)).toHaveLength(1)
  })

  it('derives white/amber/UV family groups', () => {
    const type = fixtureType([
      colorChannel(colorByName('White')),
      colorChannel(colorByName('Warm White')),
      colorChannel(colorByName('Amber')),
      colorChannel(colorByName('UV')),
    ])
    const groups = flatten_fixture(patched('type-1', 1), type, 1).flatMap((f) => f.groups).sort()
    expect(groups).toEqual([
      'Emitters Amber',
      'Emitters Cool White',
      'Emitters UV',
      'Emitters Warm White',
    ])
  })

  it('assigns subfixture channels to their own windows and groups, leaving the rest on the parent', () => {
    const type = fixtureType([masterChannel(), ...rgbChannels(), ...rgbChannels()], {
      subFixtures: [
        subFixture([1, 2, 3], {
          name: 'a',
          groups: ['Left'],
          relative_window: { x: { pos: 0.25, width: 0.5 }, y: { pos: 0.5, width: 1 } },
        }),
        subFixture([4, 5, 6], { name: 'b', groups: ['Right'] }),
      ],
    })
    const fx = patched('type-1', 20, {
      groups: ['Rig'],
      window: { x: { pos: 0.5, width: 1 }, y: { pos: 0.5, width: 1 } },
    })
    const flattened = flatten_fixture(fx, type, 20)
    const all = flattened.flatMap((f) => f.channels.map(([n]) => n)).sort((a, b) => a - b)
    expect(all).toEqual([20, 21, 22, 23, 24, 25, 26])

    const left = flattened.find((f) => f.groups.includes('Left'))!
    expect(left.subFixtureIndex).toBe(0)
    expect(left.groups).toContain('Rig')
    expect(left.window.x!.pos).toBeCloseTo(0.25, 9)
    expect(left.window.x!.width).toBeCloseTo(0.5, 9)
    const parent = flattened.find((f) => f.subFixtureIndex === undefined)!
    expect(parent.channels.map(([n]) => n)).toEqual([20])
  })

  it('drops empty rows (a fully subfixtured type yields no empty parent)', () => {
    const type = fixtureType([...rgbChannels()], {
      subFixtures: [subFixture([0, 1, 2], { groups: ['a'] })],
    })
    const flattened = flatten_fixture(patched('type-1', 1), type, 1)
    expect(flattened.every((f) => f.channels.length > 0)).toBe(true)
  })

  it('carries ids, type info and mover mounting onto each row', () => {
    const flattened = flatten_fixture(
      patched('dimmer-rgb', 1, { id: 'abc', moverMountOrientation: 'inverted' }),
      dimmerRgb,
      1
    )
    for (const f of flattened) {
      expect(f.fixtureId).toBe('abc')
      expect(f.fixtureTypeId).toBe('dimmer-rgb')
      expect(f.fixtureTypeName).toBe('Dimmer RGB')
      expect(f.moverGroup).toMatch(/\(Hung\)$/)
    }
    expect(
      flatten_fixture(patched('dimmer-rgb', 1), dimmerRgb, 1)[0].moverGroup
    ).toMatch(/\(Upright\)$/)
  })

  it('gives movers a calibration and others none', () => {
    const moverType = fixtureType([axisChannel('x', false), axisChannel('y', false)])
    const [m] = flatten_fixture(patched('type-1', 1), moverType, 1)
    expect(m.moverCalibration).toBeDefined()
    expect(flatten_fixture(patched('dimmer-rgb', 1), dimmerRgb, 1)[0].moverCalibration).toBeUndefined()
  })

  it('moverGroup follows the explicit per-fixture assignment, normalising an existing suffix', () => {
    const [m] = flatten_fixture(
      patched('type-1', 1, { id: 'm1' }),
      fixtureType([axisChannel('x', false)]),
      1,
      { m1: 'Spots (Hung)' }
    )
    expect(m.moverGroup).toBe('Spots (Upright)')
  })

  it('flatten_fixtures flattens a whole universe using each fixture\'s own address', () => {
    const rows = flatten_fixtures(
      [patched('dimmer-rgb', 1), patched('dimmer-rgb', 101)],
      { 'dimmer-rgb': dimmerRgb }
    )
    const nums = rows.flatMap((f) => f.channels.map(([n]) => n)).sort((a, b) => a - b)
    expect(nums).toEqual([1, 2, 3, 4, 101, 102, 103, 104])
  })

  it('forEachChannel passes zero-based DMX indexes', () => {
    const calls: Array<[number, number, string]> = []
    forEachChannel([flat(rgbChannels(), { base: 510 })], (fi, _f, ci, ch) => {
      calls.push([fi, ci, ch.type])
    })
    expect(calls).toEqual([
      [0, 509, 'color'],
      [0, 510, 'color'],
      [0, 511, 'color'],
    ])
  })
})

describe('group listings', () => {
  const types = {
    a: fixtureType([masterChannel(), ...rgbChannels()], {
      id: 'a',
      groups: ['Zed'],
      subFixtures: [subFixture([1], { groups: ['Cell'] })],
    }),
  }

  it('getSortedGroupsForFixture normalises and sorts a fixture\'s groups', () => {
    const fx = patched('a', 1, { groups: ['  beta', 'Alpha', 'alpha', ''] })
    expect(getSortedGroupsForFixture(fx, types.a)).toEqual(['Alpha', 'beta'])
  })

  it('getSortedGroupsForFixtureType sorts a type\'s own groups', () => {
    expect(
      getSortedGroupsForFixtureType(fixtureType([], { groups: ['b', 'a', 'c'] }))
    ).toEqual(['a', 'b', 'c'])
  })

  it('getSortedGroups collects fixture, subfixture and channel-family groups', () => {
    const groups = getSortedGroups([patched('a', 1, { groups: ['Front'] })], ['a'], types)
    expect(groups).toEqual(['Cell', 'Emitters RGB', 'Front'])
  })

  it('getSortedGroupsFromPlacedFixtures only lists types that are actually patched', () => {
    const withBoth = {
      ...types,
      b: fixtureType([masterChannel()], { id: 'b', name: 'Unused Type' }),
    }
    const picks = getSortedGroupsFromPlacedFixtures([patched('a', 1)], withBoth)
    expect(picks.join('|')).not.toMatch(/Unused Type/)
  })
})

describe('listColorMapSlots', () => {
  it('orders slots by DMX max and reports the mid-band output', () => {
    const wheel: ChannelColorMap = {
      type: 'colorMap',
      colors: [
        { max: 255, hue: 0.6, saturation: 1 },
        { max: 20, hue: 0, saturation: 0, kind: 'white' },
        { max: 100, hue: 0.3, saturation: 1 },
      ],
    }
    const slots = listColorMapSlots(wheel)
    expect(slots.map((s) => s.outputDmx)).toEqual([10, 61, 178])
    expect(slots[0].kind).toBe('white')
  })

  it('caches the lookup per channel object', () => {
    const wheel: ChannelColorMap = {
      type: 'colorMap',
      colors: [{ max: 255, hue: 0, saturation: 1 }],
    }
    expect(listColorMapSlots(wheel)).toBe(listColorMapSlots(wheel))
  })

  it('is empty when no slot has a usable max', () => {
    expect(
      listColorMapSlots({ type: 'colorMap', colors: [{ max: Number.NaN, hue: 0, saturation: 0 }] })
    ).toEqual([])
  })
})
