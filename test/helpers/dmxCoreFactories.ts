/**
 * Small factories for DMX-core unit tests (channels, flattened fixtures, fixture
 * types, patched fixtures). Pure: every call returns fresh objects.
 */
import {
  DMX_MAX_VALUE,
  DMX_MIN_VALUE,
  initChannelAxis,
  initChannelColor,
  initChannelCustom,
  initChannelFxtrLevel,
  initChannelFxtrTrigger,
  initChannelMaster,
  initChannelStrobe,
  type AxisDir,
  type Fixture,
  type FixtureChannel,
  type FixtureType,
  type FlattenedFixture,
  type SubFixture,
} from '../../src/shared/dmxFixtures'
import { colorByName, type ColorChannel } from '../../src/shared/dmxColors'
import { initTimeState, type TimeState } from '../../src/shared/TimeState'

export const rgbChannels = (): FixtureChannel[] => [
  { type: 'color', color: colorByName('Red') },
  { type: 'color', color: colorByName('Green') },
  { type: 'color', color: colorByName('Blue') },
]

export function colorChannel(color: ColorChannel): FixtureChannel {
  return { type: 'color', color }
}

export function masterChannel(
  min = DMX_MIN_VALUE,
  max = DMX_MAX_VALUE,
  isOnOff = false
): FixtureChannel {
  return { ...initChannelMaster(), min, max, isOnOff }
}

export function axisChannel(
  dir: AxisDir,
  isFine: boolean,
  min = DMX_MIN_VALUE,
  max = DMX_MAX_VALUE
): FixtureChannel {
  return { ...initChannelAxis(dir, isFine), min, max }
}

export function customChannel(
  name: string,
  opts: { default?: number; min?: number; max?: number; isControllable?: boolean } = {}
): FixtureChannel {
  return {
    ...initChannelCustom(name),
    default: opts.default ?? 0,
    min: opts.min ?? DMX_MIN_VALUE,
    max: opts.max ?? DMX_MAX_VALUE,
    isControllable: opts.isControllable ?? false,
  }
}

export function strobeChannel(solid = 0, strobe = 255): FixtureChannel {
  return { ...initChannelStrobe(), default_solid: solid, default_strobe: strobe }
}

export const fxtrTrigger = (name: string, off = 0, on = 255): FixtureChannel => ({
  ...initChannelFxtrTrigger(name),
  off,
  on,
})

export const fxtrLevel = (
  name: string,
  opts: { default?: number; min?: number; max?: number } = {}
): FixtureChannel => ({
  ...initChannelFxtrLevel(name),
  default: opts.default ?? 0,
  min: opts.min ?? DMX_MIN_VALUE,
  max: opts.max ?? DMX_MAX_VALUE,
})

/** A flattened fixture whose channels are numbered 1..n (or from `base`). */
export function flat(
  channels: FixtureChannel[],
  opts: Partial<Omit<FlattenedFixture, 'channels'>> & { base?: number } = {}
): FlattenedFixture {
  const { base = 1, ...rest } = opts
  return {
    intensity: 0,
    window: { x: { pos: 0.5, width: 0 }, y: { pos: 0.5, width: 0 } },
    groups: [],
    ...rest,
    channels: channels.map((ch, i) => [base + i, ch] as [number, FixtureChannel]),
  }
}

export function fixtureType(
  channels: FixtureChannel[],
  opts: Partial<FixtureType> = {}
): FixtureType {
  return {
    id: opts.id ?? 'type-1',
    name: 'Test Type',
    intensity: 0,
    channels,
    subFixtures: [],
    groups: [],
    ...opts,
  }
}

export function subFixture(channels: number[], opts: Partial<SubFixture> = {}): SubFixture {
  return { name: 'a', channels, groups: [], ...opts }
}

export function patched(
  type: string,
  ch: number,
  opts: Partial<Fixture> = {}
): Fixture {
  return {
    id: `fx-${type}-${ch}`,
    ch,
    universe: 1,
    type,
    window: { x: { pos: 0.5, width: 0 }, y: { pos: 0.5, width: 0 } },
    groups: [],
    ...opts,
  }
}

export function timeState(overrides: Partial<TimeState> = {}): TimeState {
  return { ...initTimeState(), ...overrides }
}

export { initChannelColor }
