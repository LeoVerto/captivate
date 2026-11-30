import { describe, expect, it } from 'vitest'
import {
  isAtmosFxtrType,
  isMappedAtmosphericFixture,
  listAtmosFxtrs,
  universeHasAtmospherics,
} from './atmosphericsMapping'
import type { Fixture, FixtureType } from './dmxFixtures'
import type { DmxState } from '../renderer/redux/dmxSlice'

function ftype(
  channels: unknown[],
  extra: Record<string, unknown> = {}
): FixtureType {
  return {
    id: 't',
    name: 'Type',
    manufacturer: 'M',
    intensity: 0,
    channels,
    subFixtures: [],
    groups: [],
    model: { kind: 'atmosphericFxtr' },
    ...extra,
  } as unknown as FixtureType
}

function fixture(partial: Partial<Fixture> = {}): Fixture {
  return {
    id: 'f1',
    name: 'Fog',
    ch: 1,
    universe: 1,
    type: 't',
    window: { x: { pos: 0, width: 0 }, y: { pos: 0, width: 0 }, z: { pos: 0, width: 0 } },
    groups: [],
    ...partial,
  } as unknown as Fixture
}

function dmxWith(fixtures: Fixture[], types: { [id: string]: FixtureType }) {
  return { universe: fixtures, fixtureTypesByID: types } as unknown as DmxState
}

const trig = { type: 'fxtrTrigger', name: 'Fog', off: 0, on: 255 }
const level = { type: 'fxtrLevel', name: 'Vol', default: 5, min: 10, max: 200 }
const custom = (name: string, controllable = true) => ({
  type: 'custom',
  name,
  default: 7,
  isControllable: controllable,
  min: 0,
  max: 255,
})

describe('isAtmosFxtrType', () => {
  it('is true for fxtrTrigger / fxtrLevel channels', () => {
    expect(isAtmosFxtrType(ftype([trig]))).toBe(true)
    expect(isAtmosFxtrType(ftype([level]))).toBe(true)
  })

  it('is true for controllable custom channels with an atmos keyword', () => {
    for (const name of ['Fog output', 'CO2 jet', 'Confetti', 'Haze', 'Pump', 'On/Off', 'Bubble volume']) {
      expect(isAtmosFxtrType(ftype([custom(name)]))).toBe(true)
    }
  })

  it('ignores non-controllable custom channels and excluded movement words', () => {
    expect(isAtmosFxtrType(ftype([custom('Fog', false)]))).toBe(false)
    expect(isAtmosFxtrType(ftype([custom('Fan speed')]))).toBe(false)
    expect(isAtmosFxtrType(ftype([custom('Pan')]))).toBe(false)
    expect(isAtmosFxtrType(ftype([custom('Mystery')]))).toBe(false)
  })

  it('finds channels inside split channels', () => {
    const split = { type: 'split', ranges: [{ min: 0, max: 99, channel: trig }] }
    expect(isAtmosFxtrType(ftype([split]))).toBe(true)
  })

  it('is false for a plain dimmer fixture', () => {
    expect(isAtmosFxtrType(ftype([{ type: 'master', min: 0, max: 255, isOnOff: false }]))).toBe(false)
  })
})

describe('isMappedAtmosphericFixture', () => {
  it('requires atmospheric channels AND an atmospheric effective model kind', () => {
    expect(isMappedAtmosphericFixture(fixture(), ftype([trig]))).toBe(true)
    // channels present but model forced to another kind
    expect(
      isMappedAtmosphericFixture(fixture(), ftype([trig], { model: { kind: 'parCan' } }))
    ).toBe(false)
    // keyword-only custom channel with auto kind is not enough (docs/atmospherics.md Setup 1)
    expect(
      isMappedAtmosphericFixture(fixture(), ftype([custom('Fog')], { model: { kind: 'auto' } }))
    ).toBe(false)
    // auto kind with real fxtr channels is inferred atmospheric
    expect(
      isMappedAtmosphericFixture(fixture(), ftype([trig], { model: { kind: 'auto' } }))
    ).toBe(true)
  })
})

describe('listAtmosFxtrs', () => {
  it('describes a trigger + level fixture', () => {
    const t = ftype([trig, level])
    const [d] = listAtmosFxtrs(dmxWith([fixture({ ch: 100, universe: 2 })], { t }))
    expect(d.fixtureId).toBe('f1')
    expect(d.fixtureName).toBe('Fog')
    expect(d.universe).toBe(2)
    expect(d.triggerChannels).toEqual([{ channel: 100, name: 'Fog', off: 0, on: 255 }])
    expect(d.auxChannels).toEqual([
      { channel: 101, name: 'Vol', min: 10, max: 200, defaultValue: 5 },
    ])
  })

  it('always adds the Atmosphere group', () => {
    const t = ftype([trig])
    const [d] = listAtmosFxtrs(dmxWith([fixture({ groups: ['Back', ' '] })], { t }))
    expect(d.groups).toEqual(['Back', 'Atmosphere'])
  })

  it('skips fixtures without an id, with an unknown type, or that are not atmospheric', () => {
    const t = ftype([trig])
    const other = ftype([{ type: 'master', min: 0, max: 255, isOnOff: false }], {
      model: { kind: 'parCan' },
    })
    const list = listAtmosFxtrs(
      dmxWith(
        [
          fixture({ id: '  ' }),
          fixture({ id: undefined }),
          fixture({ id: 'ghost', type: 'missing' }),
          fixture({ id: 'par', type: 'o' }),
          fixture({ id: 'ok' }),
        ],
        { t, o: other }
      )
    )
    expect(list.map((d) => d.fixtureId)).toEqual(['ok'])
  })

  it('skips channels that fall outside 1..512 and fixtures left with none', () => {
    const t = ftype([trig])
    expect(listAtmosFxtrs(dmxWith([fixture({ ch: 600 })], { t }))).toEqual([])
    expect(listAtmosFxtrs(dmxWith([fixture({ ch: 0 })], { t }))).toEqual([])
  })

  it('maps keyword custom channels to aux channels using their own default', () => {
    const t = ftype([custom('CO2 jet')])
    const [d] = listAtmosFxtrs(dmxWith([fixture()], { t }))
    expect(d.triggerChannels).toEqual([])
    expect(d.auxChannels).toEqual([
      { channel: 1, name: 'CO2 jet', min: 0, max: 255, defaultValue: 7 },
    ])
  })

  it('clamps split-range channels into their DMX window', () => {
    const split = {
      type: 'split',
      ranges: [
        { min: 50, max: 100, channel: { ...trig, off: 0, on: 255 } },
        { min: 200, max: 100, channel: { ...level, min: 0, max: 255, default: 255 } },
      ],
    }
    const [d] = listAtmosFxtrs(dmxWith([fixture()], { t: ftype([split]) }))
    expect(d.triggerChannels[0]).toMatchObject({ off: 50, on: 100 })
    // reversed range is normalised to 100..200
    expect(d.auxChannels[0]).toMatchObject({ min: 100, max: 200, defaultValue: 200 })
  })

  it('uses the fixture-type name when the fixture has no name', () => {
    const t = ftype([trig], { name: 'Hazer 3000' })
    const [d] = listAtmosFxtrs(dmxWith([fixture({ name: undefined })], { t }))
    expect(d.fixtureName).toBe('Hazer 3000')
  })

  it('uses default trigger/level names for unnamed channels', () => {
    const t = ftype([
      { type: 'fxtrTrigger', name: '  ', off: 0, on: 255 },
      { type: 'fxtrLevel', name: '', default: 0, min: 0, max: 255 },
    ])
    const [d] = listAtmosFxtrs(dmxWith([fixture()], { t }))
    expect(d.triggerChannels[0].name).toBe('Trigger 1')
    expect(d.auxChannels[0].name).toBe('Level 1')
  })
})

describe('universeHasAtmospherics', () => {
  it('detects mapped atmospheric fixtures in a universe', () => {
    const t = ftype([trig])
    expect(universeHasAtmospherics([fixture()], { t })).toBe(true)
    expect(universeHasAtmospherics([], { t })).toBe(false)
    expect(universeHasAtmospherics([fixture({ type: 'zz' })], { t })).toBe(false)
  })
})
