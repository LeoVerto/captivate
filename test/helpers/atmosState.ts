/**
 * Builders for atmospherics tests: a CleanReduxState with atmospheric fixtures
 * patched and atmospherics settings applied, without touching the file system.
 *
 *   const state = makeAtmosState({
 *     atmos: { enabled: true, armed: true },
 *     fixtures: [{ id: 'fog1', name: 'Fog' }],
 *   })
 *   mgr.apply(state, [splitState({ atmosFxtrOnOff: 1 })], time, audio, dmxOut)
 */
import type { CleanReduxState } from '../../src/renderer/redux/store'
import initState from '../../src/renderer/redux/initState'
import {
  normAtmosSettings,
  type AtmosSettings,
  type AtmosFxtrConfig,
} from '../../src/shared/atmospherics'
import type { SplitState } from '../../src/renderer/redux/realtimeStore'
import type { Fixture, FixtureType } from '../../src/shared/dmxFixtures'

export interface AtmosTestFixture {
  id: string
  name: string
  /** 1-based DMX start channel. Default 1. */
  ch?: number
  universe?: number
  groups?: string[]
  /** Channels of the fixture type. Default: one trigger (off 0 / on 255) + one level (default 10, 0..200). */
  channels?: unknown[]
  /** Overrides on the fixture type (e.g. a pyro flag once one exists). */
  typeExtras?: Record<string, unknown>
  /** Per-fixture atmospherics config patch. */
  config?: Partial<AtmosFxtrConfig>
}

export interface MakeAtmosStateOptions {
  atmos?: Partial<Omit<AtmosSettings, 'fixtures'>>
  fixtures?: AtmosTestFixture[]
  blackout?: boolean
  manualNonces?: { [fixtureId: string]: number }
}

export function defaultAtmosChannels() {
  return [
    { type: 'fxtrTrigger', name: 'Trigger', off: 0, on: 255 },
    { type: 'fxtrLevel', name: 'Level', default: 10, min: 0, max: 200 },
  ]
}

export function makeAtmosState(options: MakeAtmosStateOptions = {}): CleanReduxState {
  const state = initState()
  const fixtures = options.fixtures ?? [{ id: 'fog1', name: 'Fog' }]
  const universe: Fixture[] = []
  const fixtureTypesByID: { [id: string]: FixtureType } = {}
  const configs: { [id: string]: AtmosFxtrConfig } = {}
  for (const f of fixtures) {
    const typeId = `type-${f.id}`
    fixtureTypesByID[typeId] = {
      id: typeId,
      name: `${f.name} type`,
      manufacturer: 'Test',
      intensity: 0,
      channels: f.channels ?? defaultAtmosChannels(),
      subFixtures: [],
      groups: ['Atmosphere'],
      model: { kind: 'atmosphericFxtr' },
      ...(f.typeExtras ?? {}),
    } as unknown as FixtureType
    universe.push({
      id: f.id,
      name: f.name,
      ch: f.ch ?? 1,
      universe: f.universe ?? 1,
      type: typeId,
      window: {
        x: { pos: 0.5, width: 0 },
        y: { pos: 0.5, width: 0 },
        z: { pos: 0.5, width: 0 },
      },
      groups: f.groups ?? ['Atmosphere'],
    } as unknown as Fixture)
    if (f.config) {
      configs[f.id] = { fixtureId: f.id, ...f.config } as AtmosFxtrConfig
    }
  }
  state.dmx = {
    ...state.dmx,
    universe,
    fixtureTypes: Object.keys(fixtureTypesByID),
    fixtureTypesByID,
  } as unknown as CleanReduxState['dmx']
  const atmos: AtmosSettings = {
    ...normAtmosSettings({ fixtures: configs }),
    ...(options.atmos ?? {}),
  }
  state.control = {
    ...state.control,
    device: {
      ...state.control.device,
      connectionSettings: {
        ...state.control.device.connectionSettings,
        atmos,
      },
    },
  }
  state.gui = {
    ...state.gui,
    blackout: options.blackout ?? false,
    atmosManualTriggerNonceByFixtureId: { ...(options.manualNonces ?? {}) },
  }
  return state
}

/** Realtime split state with the given post-modulation params. */
export function splitState(outputParams: { [key: string]: number }): SplitState {
  return { outputParams } as unknown as SplitState
}

/** Fresh DMX output buffers: `n` universes of 512 zeroes. */
export function emptyDmxOut(n = 1): number[][] {
  return Array.from({ length: n }, () => Array(512).fill(0))
}
