/**
 * Project file envelope (`captivate.project`): parse / version range / legacy
 * rejection / normalisation. See docs/PROJECTS.md ("What is saved") and the
 * U2 findings (docs/testing/findings/U2.md).
 */
import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  PROJECT_SAVE_SCHEMA,
  PROJECT_SAVE_VERSION,
  createVersionedProjectSave,
  displaySaveType,
  getSaveConfig,
  parseVersionedProjectSave,
  saveTypes,
  summarizeProjectSave,
  unwrapPersistedSlice,
  type SaveState,
} from './save'
import { migrateLegacyFixturePersistedJson } from './dmxFixtures'
import { GOLDEN_DEMO_CAP, legacySavePaths } from 'test/fixtures/golden'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'

function envelope(over: Record<string, unknown> = {}) {
  return {
    schema: PROJECT_SAVE_SCHEMA,
    version: PROJECT_SAVE_VERSION,
    savedAt: 1,
    state: { light: { ids: ['a'], byId: {}, active: 'a' } },
    ...over,
  }
}

describe('constants', () => {
  it('uses the documented schema and current version 7', () => {
    expect(PROJECT_SAVE_SCHEMA).toBe('captivate.project')
    expect(PROJECT_SAVE_VERSION).toBe(7)
  })
})

describe('parseVersionedProjectSave: rejection', () => {
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['a string', 'hello'],
    ['a number', 42],
    ['a boolean', true],
  ])('rejects %s without throwing', (_name, raw) => {
    const r = parseVersionedProjectSave(raw)
    expect(r.compatible).toBe(false)
    expect(r.save).toBeNull()
    expect(r.reason).toMatch(/not a valid object/)
  })

  it('rejects an empty object as a legacy save', () => {
    const r = parseVersionedProjectSave({})
    expect(r.compatible).toBe(false)
    expect(r.save).toBeNull()
    expect(r.reason).toMatch(/Legacy save format/)
  })

  it('rejects an array (no schema) without throwing', () => {
    const r = parseVersionedProjectSave([1, 2, 3])
    expect(r.compatible).toBe(false)
    expect(r.save).toBeNull()
  })

  it('rejects an envelope missing the version', () => {
    const e: Record<string, unknown> = envelope()
    delete e.version
    expect(parseVersionedProjectSave(e).compatible).toBe(false)
  })

  it('rejects a non-numeric version', () => {
    const r = parseVersionedProjectSave(envelope({ version: 'seven' }))
    expect(r.compatible).toBe(false)
    expect(r.reason).toMatch(/Legacy save format/)
  })

  it('rejects a wrong schema and names it', () => {
    const r = parseVersionedProjectSave(envelope({ schema: 'captivate.autosave' }))
    expect(r.compatible).toBe(false)
    expect(r.reason).toContain('Unsupported save schema "captivate.autosave"')
  })

  it.each([0, 1, 4, 8, 99, -1])('rejects version %i outside 5..7', (version) => {
    const r = parseVersionedProjectSave(envelope({ version }))
    expect(r.compatible).toBe(false)
    expect(r.save).toBeNull()
    expect(r.reason).toMatch(/Unsupported save version/)
  })

  it('rejects an envelope without state', () => {
    const e: Record<string, unknown> = envelope()
    delete e.state
    const r = parseVersionedProjectSave(e)
    expect(r.compatible).toBe(false)
    expect(r.reason).toMatch(/missing state/)
  })

  it.each([null, 'x', 7])('rejects state %j', (state) => {
    expect(parseVersionedProjectSave(envelope({ state })).compatible).toBe(false)
  })

  it('never crashes on any committed legacy Captivate 1 save (saves/*.captivate)', () => {
    const paths = legacySavePaths()
    expect(paths.length).toBeGreaterThan(0)
    for (const p of paths) {
      const raw = fs.readFileSync(p, 'utf8')
      let json: unknown
      try {
        json = JSON.parse(raw)
      } catch {
        continue // truncated legacy file: JSON.parse rejection is handled by the caller
      }
      const r = parseVersionedProjectSave(json)
      expect(r.compatible, path.basename(p)).toBe(false)
      expect(r.save).toBeNull()
      expect(r.reason).toMatch(/Legacy save format/)
    }
  })
})

describe('parseVersionedProjectSave: accepted versions 5-7', () => {
  const dmxLegacy = {
    universe: [],
    fixtureTypes: ['f1'],
    fixtureTypesByID: {
      f1: {
        id: 'f1',
        name: 'Fog',
        channels: [
          { type: 'fxTrigger', name: 'T' },
          { type: 'fxLevel', name: 'L' },
        ],
      },
    },
    model: { kind: 'atmosphericFx' },
  }

  it.each([5, 6, 7])('version %i loads and keeps its sections', (version) => {
    const r = parseVersionedProjectSave(
      envelope({
        version,
        state: {
          light: { ids: ['a'], byId: {}, active: 'a' },
          gui: { blackout: true },
          mixer: { x: 1 },
        },
      })
    )
    expect(r.compatible).toBe(true)
    expect(r.reason).toBeNull()
    expect(r.save?.light?.ids).toEqual(['a'])
    expect(r.save?.gui?.blackout).toBe(true)
    expect((r.save?.mixer as unknown as { x: number }).x).toBe(1)
  })

  it.each([5, 6, 7])('version %i migrates legacy fixture discriminators in dmx', (version) => {
    const r = parseVersionedProjectSave(envelope({ version, state: { dmx: dmxLegacy } }))
    expect(r.compatible).toBe(true)
    const ft = (r.save!.dmx as any).fixtureTypesByID.f1
    expect(ft.channels.map((c: any) => c.type)).toEqual(['fxtrTrigger', 'fxtrLevel'])
    expect((r.save!.dmx as any).model.kind).toBe('atmosphericFxtr')
    expect(r.normalization).toContain('migrate_legacy_dmx')
  })

  it('accepts a numeric string version ("6") because Number() coerces it', () => {
    expect(parseVersionedProjectSave(envelope({ version: '6' })).compatible).toBe(true)
  })

  it('does not mutate the input object', () => {
    const raw = envelope({ state: { dmx: dmxLegacy } })
    const before = JSON.stringify(raw)
    parseVersionedProjectSave(raw)
    expect(JSON.stringify(raw)).toBe(before)
  })

  it('returns an independent deep copy of state', () => {
    const raw = envelope()
    const r = parseVersionedProjectSave(raw)
    expect(r.save).not.toBe(raw.state)
    expect(r.save!.light).not.toBe(raw.state.light)
  })

  it('accepts an empty state object (all sections absent)', () => {
    const r = parseVersionedProjectSave(envelope({ state: {} }))
    expect(r.compatible).toBe(true)
    expect(r.save).toEqual({})
    expect(r.normalization).toBeUndefined()
  })

  it('keeps unknown top-level sections verbatim (forward compatibility)', () => {
    const r = parseVersionedProjectSave(envelope({ state: { future: { a: 1 } } }))
    expect((r.save as Record<string, unknown>).future).toEqual({ a: 1 })
  })
})

describe('parseVersionedProjectSave: normalisation of mistaken payloads', () => {
  it('flattens a CleanReduxState-shaped payload (state.control.*) and promotes sections', () => {
    const light = { ids: ['l'], byId: {}, active: 'l' }
    const visual = { ids: ['v'], byId: {}, active: 'v' }
    const device = { midi: 1 }
    const performance = { pads: [] }
    const oneShots = { ids: ['o'], byId: {} }
    const r = parseVersionedProjectSave(
      envelope({ state: { control: { light, visual, device, performance, oneShots } } })
    )
    expect(r.compatible).toBe(true)
    expect((r.save as any).control).toBeUndefined()
    expect(r.save!.light).toEqual(light)
    expect(r.save!.visual).toEqual(visual)
    expect(r.save!.device).toEqual(device)
    expect(r.save!.performance).toEqual(performance)
    expect(r.save!.oneShots).toEqual(oneShots)
    expect(r.normalization).toEqual(
      expect.arrayContaining([
        'flatten_nested_control',
        'promote_control_light',
        'promote_control_visual',
        'promote_control_device',
        'promote_control_performance',
        'promote_control_one_shots',
      ])
    )
  })

  it('prefers explicit top-level sections over nested control ones', () => {
    const r = parseVersionedProjectSave(
      envelope({
        state: {
          light: { ids: ['top'], byId: {}, active: 'top' },
          control: { light: { ids: ['nested'], byId: {}, active: 'nested' } },
        },
      })
    )
    expect(r.save!.light!.ids).toEqual(['top'])
    expect(r.normalization).not.toContain('promote_control_light')
  })

  it('unwraps redux-undo {past,present,future} blobs for dmx, light and visual', () => {
    const r = parseVersionedProjectSave(
      envelope({
        state: {
          dmx: { past: [], present: { universe: [1] }, future: [] },
          light: { past: [], present: { ids: ['p'] }, future: [] },
          visual: { past: [], present: { ids: ['q'] }, future: [] },
        },
      })
    )
    expect((r.save!.dmx as any).universe).toEqual([1])
    expect(r.save!.light!.ids).toEqual(['p'])
    expect(r.save!.visual!.ids).toEqual(['q'])
    expect(r.normalization).toEqual(
      expect.arrayContaining(['unwrap_dmx_present', 'unwrap_light_present', 'unwrap_visual_present'])
    )
  })

  it('unwrapPersistedSlice handles null / primitives / present:null', () => {
    expect(unwrapPersistedSlice(undefined)).toBeUndefined()
    expect(unwrapPersistedSlice(null)).toBeUndefined()
    expect(unwrapPersistedSlice(5)).toBeUndefined()
    const blob = { present: null, other: 1 }
    expect(unwrapPersistedSlice(blob)).toBe(blob)
  })
})

describe('helpers', () => {
  it('createVersionedProjectSave stamps schema/version/time and keeps state by reference', () => {
    const state: SaveState = { gui: { blackout: false } }
    const before = Date.now()
    const v = createVersionedProjectSave(state)
    expect(v.schema).toBe(PROJECT_SAVE_SCHEMA)
    expect(v.version).toBe(PROJECT_SAVE_VERSION)
    expect(v.savedAt).toBeGreaterThanOrEqual(before)
    expect(v.state).toBe(state)
  })

  it('getSaveConfig marks exactly the sections that exist', () => {
    const cfg = getSaveConfig({ light: {} as any, gui: {} })
    expect(cfg.light).toBe(true)
    expect(cfg.gui).toBe(true)
    expect(cfg.dmx).toBe(false)
    expect(Object.keys(cfg).sort()).toEqual([...saveTypes].sort())
  })

  it('every save type has a human label', () => {
    for (const t of saveTypes) {
      expect(displaySaveType(t).length).toBeGreaterThan(0)
    }
  })

  it('summarizeProjectSave tolerates missing sections', () => {
    expect(summarizeProjectSave({})).toEqual({
      lightScenes: 0,
      universeFixtures: 0,
      fixtureTypes: 0,
    })
    expect(
      summarizeProjectSave({
        light: { ids: ['a', 'b'] } as any,
        dmx: { universe: [1], fixtureTypes: ['x', 'y', 'z'] } as any,
      })
    ).toEqual({ lightScenes: 2, universeFixtures: 1, fixtureTypes: 3 })
  })
})

describe('parseVersionedProjectSave: goldens', () => {
  it('parses the committed demo.cap (v7) with all sections except oneShots', () => {
    const raw = JSON.parse(fs.readFileSync(GOLDEN_DEMO_CAP, 'utf8'))
    const r = parseVersionedProjectSave(raw)
    expect(r.compatible).toBe(true)
    const cfg = getSaveConfig(r.save!)
    for (const k of ['light', 'visual', 'visualizerStreaming', 'dmx', 'device', 'gui', 'mixer', 'performance'] as const) {
      expect(cfg[k], k).toBe(true)
    }
    expect(cfg.oneShots).toBe(false)
    expect(r.save!.light!.ids.length).toBeGreaterThan(0)
    expect(r.save!.dmx!.fixtureTypes.length).toBeGreaterThan(0)
  })

  it('buildDemoProject() serialises, parses and keeps its counts', () => {
    const { projectSave } = buildDemoProject()
    const r = parseVersionedProjectSave(JSON.parse(JSON.stringify(projectSave)))
    expect(r.compatible).toBe(true)
    expect(summarizeProjectSave(r.save!)).toEqual(summarizeProjectSave(projectSave.state))
  })
})

describe('migrateLegacyFixturePersistedJson (dmxFixtures.ts)', () => {
  it('rewrites compact JSON', () => {
    const out = migrateLegacyFixturePersistedJson(
      '{"type":"fxTrigger","a":{"type":"fxLevel"},"kind":"atmosphericFx"}'
    )
    expect(out).toBe('{"type":"fxtrTrigger","a":{"type":"fxtrLevel"},"kind":"atmosphericFxtr"}')
  })

  it('is idempotent on already-migrated JSON', () => {
    const once = '{"type":"fxtrTrigger","kind":"atmosphericFxtr"}'
    expect(migrateLegacyFixturePersistedJson(once)).toBe(once)
  })

  // Suspected: it is a textual replace that only matches compact JSON.
  // Every production caller feeds it JSON.stringify() output, so file
  // formatting does not matter in practice (refuted at the file level, see the
  // next test), but the function itself is whitespace-sensitive.
  it.fails('BUG-U2-01: also rewrites pretty-printed JSON', () => {
    const pretty = JSON.stringify({ type: 'fxTrigger', kind: 'atmosphericFx' }, null, 2)
    expect(migrateLegacyFixturePersistedJson(pretty)).not.toContain('fxTrigger')
  })

  it('a pretty-printed v6 project file still migrates, because parse re-serialises compactly', () => {
    const dmx = {
      universe: [],
      fixtureTypes: [],
      fixtureTypesByID: { f: { channels: [{ type: 'fxTrigger' }, { type: 'fxLevel' }] } },
    }
    const prettyFile = JSON.stringify(envelope({ version: 6, state: { dmx } }), null, 4)
    const r = parseVersionedProjectSave(JSON.parse(prettyFile))
    const types = (r.save!.dmx as any).fixtureTypesByID.f.channels.map((c: any) => c.type)
    expect(types).toEqual(['fxtrTrigger', 'fxtrLevel'])
  })
})
