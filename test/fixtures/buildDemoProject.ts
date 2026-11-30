/**
 * Demo project factory: 9 patched fixtures (washes, LED bar, cyc, 3 movers,
 * fog machine) + 1 WLED string, built from the bundled Captivate fixture
 * library (assets/captivate_fixtures.db) and the committed default scenes
 * (src/renderer/redux/defaultSave.json).
 *
 * Shared by tests and by `npm run screenshots:demo-project`
 * (scripts/generate-screenshot-demo-project.ts), which writes the result to
 * tools/screenshots/fixtures/demo.cap / demo.cfx. Pure: reads inputs, never
 * writes files.
 *
 * Uses only relative imports into src/ so it also runs under ts-node.
 */
import fs from 'fs'
import path from 'path'
import {
  createVersionedProjectSave,
  PROJECT_SAVE_SCHEMA,
  PROJECT_SAVE_VERSION,
  type VersionedProjectSave,
} from '../../src/shared/save'
import {
  serializeFixtureLibrary,
  cloneFixtureType,
  parseFixtureLibrary,
} from '../../src/shared/fixtureLibrary'
import { initStageDimensions } from '../../src/shared/stage'
import { initLedFixture, type WLedStringFixture } from '../../src/shared/ledFixtures'
import type { FixtureType } from '../../src/shared/dmxFixtures'
import type { DmxState } from '../../src/renderer/redux/dmxSlice'

export const REPO_ROOT = path.resolve(__dirname, '..', '..')

/** Fixed `savedAt` so the factory output is deterministic. */
export const DEMO_SAVED_AT = Date.UTC(2026, 0, 1)

/** Fixture type IDs from assets/captivate_fixtures.db */
export const DEMO_LIBRARY_TYPE_IDS = [
  'AvrusNHGxq7OBvhEkSLgK', // Generic RGB
  'Zg6-Ux65Qh1eKtWWS1Gp6', // Generic Dimmer RGB
  '_crXsi4Dm7bqbCTnL2KlD', // AFX BARLED200-FX
  'OPXunHp-K4g-a18Vc247S', // Altman Spectra CYC
  'BWlR_JKlNsvRlkGsmcJTb', // Chauvet Intimidator Barrel 300
  'tRXYtyqHCZoWgZSWf8lJG', // Chauvet Intimidator Beam LED 350
  'XJpELDBUSoTKoe4yFT4F7', // Betopper LM108 Wash MH
] as const

export const DEMO_ATMOS_TYPE_ID = 'demo-captivate-fog'

/** Patched fixture ids in the demo universe (universe 1). */
export const DEMO_FIXTURE_IDS = {
  washL: 'demo-wash-l',
  washR: 'demo-wash-r',
  front: 'demo-front',
  bar: 'demo-bar',
  cyc: 'demo-cyc',
  moverBarrel: 'demo-mover-barrel',
  moverBeam: 'demo-mover-beam',
  moverWash: 'demo-mover-wash',
  fog: 'demo-fog',
} as const

export interface BuildDemoProjectOptions {
  /** `savedAt` of the envelope. Default DEMO_SAVED_AT (deterministic). */
  savedAt?: number
  /** Repo root to read assets from. Default: this checkout. */
  repoRoot?: string
}

export interface DemoProject {
  /** Versioned `.cap` envelope (what the app writes / loads). */
  projectSave: VersionedProjectSave
  /** Fixture types in the sibling `.cfx` library (7 library types + fog). */
  fixtureLibrary: FixtureType[]
  /** `.cfx` file contents for `fixtureLibrary`. */
  fixtureLibraryText: string
  /** 1-based DMX start channel of each patched fixture. */
  channels: Record<keyof typeof DEMO_FIXTURE_IDS, number>
}

function win(x: number, y: number, z = 0.75) {
  return {
    x: { pos: x, width: 0 },
    y: { pos: y, width: 0 },
    z: { pos: z, width: 0 },
  }
}

function makeAtmosFixtureType(): FixtureType {
  return {
    id: DEMO_ATMOS_TYPE_ID,
    name: 'Demo Fog Machine',
    manufacturer: 'Captivate Demo',
    intensity: 0,
    channels: [
      {
        type: 'fxtrTrigger',
        name: 'Fog',
        off: 0,
        on: 255,
      },
      {
        type: 'fxtrLevel',
        name: 'Volume',
        default: 0,
        min: 0,
        max: 255,
      },
    ],
    subFixtures: [],
    groups: ['Atmosphere'],
    model: { kind: 'atmosphericFxtr' },
  } as unknown as FixtureType
}

function channelCount(ft: { channels: unknown[] }) {
  return Array.isArray(ft.channels) ? ft.channels.length : 0
}

let cachedLibrary: { root: string; fixtures: FixtureType[] } | null = null

function readBundledLibrary(repoRoot: string): FixtureType[] {
  if (cachedLibrary?.root !== repoRoot) {
    const dbRaw = fs.readFileSync(path.join(repoRoot, 'assets/captivate_fixtures.db'), 'utf8')
    cachedLibrary = { root: repoRoot, fixtures: parseFixtureLibrary(dbRaw) }
  }
  return cachedLibrary.fixtures
}

export function buildDemoProject(options: BuildDemoProjectOptions = {}): DemoProject {
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const byId = new Map(readBundledLibrary(repoRoot).map((f) => [f.id, f]))

  const selected: FixtureType[] = []
  for (const id of DEMO_LIBRARY_TYPE_IDS) {
    const found = byId.get(id)
    if (!found) {
      throw new Error(`Fixture type not found in captivate_fixtures.db: ${id}`)
    }
    selected.push(cloneFixtureType(found, { keepId: true }))
  }
  selected.push(makeAtmosFixtureType())

  const typesById: Record<string, FixtureType> = Object.fromEntries(
    selected.map((f) => [f.id, f])
  )
  const typeIds = selected.map((f) => f.id)

  const ch = {
    washL: 1,
    washR: 1 + channelCount(typesById['AvrusNHGxq7OBvhEkSLgK']),
    front: 10,
    bar: 20,
    cyc: 30,
    moverBarrel: 40,
    moverBeam: 60,
    moverWash: 80,
    fog: 100,
  }

  const universe = [
    {
      id: DEMO_FIXTURE_IDS.washL,
      name: 'Wash L',
      ch: ch.washL,
      universe: 1,
      type: 'AvrusNHGxq7OBvhEkSLgK',
      window: win(0.2, 0.55),
      groups: ['Wash'],
    },
    {
      id: DEMO_FIXTURE_IDS.washR,
      name: 'Wash R',
      ch: ch.washR,
      universe: 1,
      type: 'AvrusNHGxq7OBvhEkSLgK',
      window: win(0.8, 0.55),
      groups: ['Wash'],
    },
    {
      id: DEMO_FIXTURE_IDS.front,
      name: 'Front Wash',
      ch: ch.front,
      universe: 1,
      type: 'Zg6-Ux65Qh1eKtWWS1Gp6',
      window: win(0.5, 0.35),
      groups: ['Wash'],
    },
    {
      id: DEMO_FIXTURE_IDS.bar,
      name: 'LED Bar',
      ch: ch.bar,
      universe: 1,
      type: '_crXsi4Dm7bqbCTnL2KlD',
      window: win(0.5, 0.75),
      groups: ['Bars'],
    },
    {
      id: DEMO_FIXTURE_IDS.cyc,
      name: 'Cyc',
      ch: ch.cyc,
      universe: 1,
      type: 'OPXunHp-K4g-a18Vc247S',
      window: win(0.5, 0.9, 0.9),
      groups: ['Cyc'],
    },
    {
      id: DEMO_FIXTURE_IDS.moverBarrel,
      name: 'Mover Barrel',
      ch: ch.moverBarrel,
      universe: 1,
      type: 'BWlR_JKlNsvRlkGsmcJTb',
      window: win(0.25, 0.2, 0.55),
      groups: ['Movers'],
    },
    {
      id: DEMO_FIXTURE_IDS.moverBeam,
      name: 'Mover Beam',
      ch: ch.moverBeam,
      universe: 1,
      type: 'tRXYtyqHCZoWgZSWf8lJG',
      window: win(0.5, 0.15, 0.5),
      groups: ['Movers'],
    },
    {
      id: DEMO_FIXTURE_IDS.moverWash,
      name: 'Mover Wash',
      ch: ch.moverWash,
      universe: 1,
      type: 'XJpELDBUSoTKoe4yFT4F7',
      window: win(0.75, 0.2, 0.55),
      groups: ['Movers'],
    },
    {
      id: DEMO_FIXTURE_IDS.fog,
      name: 'Fog',
      ch: ch.fog,
      universe: 1,
      type: DEMO_ATMOS_TYPE_ID,
      window: win(0.1, 0.85, 0.95),
      groups: ['Atmosphere'],
    },
  ]

  const led = initLedFixture() as WLedStringFixture
  led.id = 'demo-wled-string'
  led.name = 'Stage LED String'
  led.led_count = 60
  led.points = [
    { x: 0.15, y: 0.2 },
    { x: 0.5, y: 0.15 },
    { x: 0.85, y: 0.2 },
  ]
  led.curve_handles = [
    { in: 0.04, out: 0.04 },
    { in: 0.04, out: 0.04 },
    { in: 0.04, out: 0.04 },
  ]
  led.points_xz = [
    { x: 0.15, y: 0.5 },
    { x: 0.5, y: 0.45 },
    { x: 0.85, y: 0.5 },
  ]
  led.curve_handles_xz = [
    { in: 0.04, out: 0.04 },
    { in: 0.04, out: 0.04 },
    { in: 0.04, out: 0.04 },
  ]

  // Use committed defaultSave scenes (same content as Extras → Generate Scenes /
  // generate:default-save) to avoid ts-node path-alias issues in sceneGeneration.
  const defaultSave = JSON.parse(
    fs.readFileSync(path.join(repoRoot, 'src/renderer/redux/defaultSave.json'), 'utf8')
  )
  const light = defaultSave.light
  const visual = defaultSave.visual
  if (!light?.ids?.length) {
    throw new Error('defaultSave.json is missing light scenes')
  }

  const dmx = {
    universe,
    fixtureTypes: typeIds,
    fixtureTypesByID: typesById,
    activeFixtureType: null,
    activeFixture: null,
    activeUniverse: 1,
    activeSubFixture: null,
    moverGroupByFixtureId: {
      [DEMO_FIXTURE_IDS.moverBarrel]: 'Movers',
      [DEMO_FIXTURE_IDS.moverBeam]: 'Movers',
      [DEMO_FIXTURE_IDS.moverWash]: 'Movers',
    },
    stage: initStageDimensions(),
    lighting3d: {
      showCurtain: true,
      showBoundsOverlay: true,
      environmentFog: 0.65,
      roomEnabled: false,
      roomWidthFt: 36,
      roomDepthFt: 28,
      roomHeightFt: 12,
    },
    led: {
      ledFixtures: [led],
      activeFixture: 0,
    },
  } as unknown as DmxState

  const projectSave = createVersionedProjectSave({
    dmx,
    light,
    visual,
    gui: {
      activePage: 'Modulation',
      blackout: false,
      ledEnabled: true,
      videoEnabled: false,
      fxtrDepthOn: false,
      ledSidebarEnabled: true,
    },
  })
  projectSave.savedAt = options.savedAt ?? DEMO_SAVED_AT

  if (
    projectSave.schema !== PROJECT_SAVE_SCHEMA ||
    projectSave.version !== PROJECT_SAVE_VERSION
  ) {
    throw new Error('Unexpected project save envelope')
  }

  return {
    projectSave,
    fixtureLibrary: selected,
    fixtureLibraryText: serializeFixtureLibrary(selected),
    channels: ch,
  }
}
