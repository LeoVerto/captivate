/**
 * Fixture library (.cfx) parse / serialize. A library is the sibling file of a
 * project (docs/PROJECTS.md); parse must be forgiving about shape but must
 * never invent or drop fixtures silently.
 */
import { describe, expect, it } from 'vitest'
import fs from 'fs'
import path from 'path'
import {
  FIXTURE_LIBRARY_SCHEMA,
  FIXTURE_LIBRARY_VERSION,
  cloneFixtureType,
  parseFixtureLibrary,
  serializeFixtureLibrary,
  serializeSingleFixtureForLibrary,
  toFixtureLibrary,
} from './fixtureLibrary'
import { GOLDEN_DEMO_CFX } from 'test/fixtures/golden'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'

const dimmerChannel = { type: 'intensity' } as const

function fixture(id: string, name = `Fixture ${id}`, extra: Record<string, unknown> = {}) {
  return { id, name, intensity: 0, channels: [dimmerChannel], subFixtures: [], groups: [], ...extra }
}

describe('parseFixtureLibrary: shapes', () => {
  it('parses the current library envelope', () => {
    const out = parseFixtureLibrary(
      JSON.stringify({ schema: FIXTURE_LIBRARY_SCHEMA, version: 2, fixtures: [fixture('a'), fixture('b')] })
    )
    expect(out.map((f) => f.id)).toEqual(['a', 'b'])
  })

  it('parses a bare array of fixtures', () => {
    expect(parseFixtureLibrary(JSON.stringify([fixture('a')])).map((f) => f.id)).toEqual(['a'])
  })

  it('parses a single fixture object', () => {
    expect(parseFixtureLibrary(JSON.stringify(fixture('solo'))).map((f) => f.id)).toEqual(['solo'])
  })

  it('parses { fixture: {...} } wrappers', () => {
    expect(parseFixtureLibrary(JSON.stringify({ fixtures: [{ fixture: fixture('w') }] }))[0]!.id).toBe('w')
  })

  it('reads fixtureTypes (ids) + fixtureTypesByID (dmx-state shape)', () => {
    const out = parseFixtureLibrary(
      JSON.stringify({ fixtureTypes: ['a'], fixtureTypesByID: { a: fixture('a'), b: fixture('b') } })
    )
    expect(out.map((f) => f.id)).toEqual(['a'])
  })

  it('falls back to fixtureTypesByID values when the id list is empty', () => {
    const out = parseFixtureLibrary(JSON.stringify({ fixtureTypes: [], fixtureTypesByID: { b: fixture('b') } }))
    expect(out.map((f) => f.id)).toEqual(['b'])
  })

  it('reads inline fixtureTypes objects', () => {
    expect(parseFixtureLibrary(JSON.stringify({ fixtureTypes: [fixture('i')] }))[0]!.id).toBe('i')
  })

  it('reads a whole project-state shape via dmx / state / present', () => {
    for (const wrap of ['dmx', 'state', 'present']) {
      const raw = { [wrap]: { fixtureTypes: ['a'], fixtureTypesByID: { a: fixture('a') } } }
      expect(parseFixtureLibrary(JSON.stringify(raw))[0]!.id).toBe('a')
    }
  })

  it('accepts channels as an index-keyed object and sorts numerically', () => {
    const f = fixture('c', 'C', {
      channels: { '10': { type: 'master' }, '2': { type: 'intensity' } },
    })
    const out = parseFixtureLibrary(JSON.stringify(f))
    expect(out[0]!.channels.map((c) => c.type)).toEqual(['intensity', 'master'])
  })

  it('generates an id for fixtures that lack one', () => {
    const out = parseFixtureLibrary(JSON.stringify([{ name: 'x', channels: [dimmerChannel] }]))
    expect(out[0]!.id).toMatch(/^t\d+$/) // nanoid fake
  })

  it('skips malformed entries but keeps valid siblings', () => {
    const out = parseFixtureLibrary(
      JSON.stringify({ fixtures: [fixture('ok'), { name: 'no channels' }, 5, null, { channels: [] }] })
    )
    expect(out.map((f) => f.id)).toEqual(['ok'])
  })

  it('migrates legacy atmospheric discriminators', () => {
    const out = parseFixtureLibrary(
      JSON.stringify(fixture('fog', 'Fog', { channels: [{ type: 'fxTrigger', name: 'T' }, { type: 'fxLevel', name: 'L' }] }))
    )
    expect(out[0]!.channels.map((c) => c.type)).toEqual(['fxtrTrigger', 'fxtrLevel'])
  })

  it('normalises non-string groups, non-finite intensity and manufacturer', () => {
    const out = parseFixtureLibrary(
      JSON.stringify(fixture('g', 'G', { groups: ['A', 3, null], intensity: 'bright', manufacturer: 5 }))
    )
    expect(out[0]!.groups).toEqual(['A'])
    expect(out[0]!.intensity).toBe(0)
    expect(out[0]!.manufacturer).toBeUndefined()
  })
})

describe('parseFixtureLibrary: rejection', () => {
  it('throws on empty / whitespace input', () => {
    expect(() => parseFixtureLibrary('')).toThrow(/empty/i)
    expect(() => parseFixtureLibrary('  \n ')).toThrow(/empty/i)
  })

  it('throws a helpful error on garbage text', () => {
    expect(() => parseFixtureLibrary('this is not json')).toThrow(/not valid Captivate JSON/)
  })

  it('throws on truncated JSON', () => {
    const text = serializeFixtureLibrary([fixture('a') as any, fixture('b') as any])
    expect(() => parseFixtureLibrary(text.slice(0, text.length - 20))).toThrow()
  })

  it('throws on JSON with no valid fixture', () => {
    expect(() => parseFixtureLibrary('{"hello":"world"}')).toThrow(/does not contain any valid fixtures/)
    expect(() => parseFixtureLibrary('[]')).toThrow(/does not contain any valid fixtures/)
  })

  // Intended: the library written for a project that has no fixture types is a
  // valid (empty) library, so loading the sibling .cfx must not be an error.
  // Today an empty `fixtures: []` is indistinguishable from "not a library".
  it.fails('BUG-U2-03: a library with zero fixtures (as written by a project with no fixture types) parses to []', () => {
    const text = serializeFixtureLibrary([])
    expect(parseFixtureLibrary(text)).toEqual([])
  })
})

describe('serialize', () => {
  it('toFixtureLibrary stamps schema and version and deep-clones', () => {
    const f = fixture('a') as any
    const lib = toFixtureLibrary([f])
    expect(lib.schema).toBe(FIXTURE_LIBRARY_SCHEMA)
    expect(lib.version).toBe(FIXTURE_LIBRARY_VERSION)
    expect(lib.fixtures[0]).toEqual(f)
    expect(lib.fixtures[0]).not.toBe(f)
  })

  it('serialize -> parse round trip keeps id, name and channels', () => {
    const fixtures = [fixture('a', 'A', { channels: [{ type: 'intensity' }, { type: 'master' }] }), fixture('b')] as any[]
    const back = parseFixtureLibrary(serializeFixtureLibrary(fixtures))
    expect(back.map((f) => [f.id, f.name, f.channels.length])).toEqual([
      ['a', 'A', 2],
      ['b', 'Fixture b', 1],
    ])
  })

  it('is pretty-printed JSON', () => {
    expect(serializeFixtureLibrary([fixture('a') as any])).toContain('\n  "schema"')
  })

  it('serializeSingleFixtureForLibrary wraps exactly one fixture', () => {
    const lib = JSON.parse(serializeSingleFixtureForLibrary(fixture('only') as any))
    expect(lib.fixtures).toHaveLength(1)
  })

  it('cloneFixtureType: fresh id by default, keepId, or explicit id', () => {
    const f = fixture('orig') as any
    expect(cloneFixtureType(f).id).not.toBe('orig')
    expect(cloneFixtureType(f, { keepId: true }).id).toBe('orig')
    expect(cloneFixtureType(f, { id: 'new' }).id).toBe('new')
    expect(f.id).toBe('orig')
    expect(cloneFixtureType(f, { keepId: true }).channels).not.toBe(f.channels)
  })
})

describe('golden libraries', () => {
  it('parses the committed demo.cfx', () => {
    const fixtures = parseFixtureLibrary(fs.readFileSync(GOLDEN_DEMO_CFX, 'utf8'))
    expect(fixtures.length).toBeGreaterThan(0)
    for (const f of fixtures) {
      expect(f.id.length).toBeGreaterThan(0)
      expect(f.channels.length).toBeGreaterThan(0)
    }
  })

  it('re-serialising demo.cfx and parsing again is lossless for ids, names and channels', () => {
    const first = parseFixtureLibrary(fs.readFileSync(GOLDEN_DEMO_CFX, 'utf8'))
    const second = parseFixtureLibrary(serializeFixtureLibrary(first))
    expect(second).toEqual(first)
  })

  /** Remove model emitter sizes (see BUG-U2-04) so the rest can be compared exactly. */
  function withoutEmitterSizes<T>(value: T): T {
    return JSON.parse(JSON.stringify(value), (key, v) => (key === 'size' ? undefined : v))
  }

  it('the buildDemoProject library round-trips losslessly (ignoring emitter sizes)', () => {
    const { fixtureLibrary, fixtureLibraryText } = buildDemoProject()
    const parsed = parseFixtureLibrary(fixtureLibraryText)
    expect(parsed.map((f) => f.id)).toEqual(fixtureLibrary.map((f) => f.id))
    expect(withoutEmitterSizes(parseFixtureLibrary(serializeFixtureLibrary(parsed)))).toEqual(
      withoutEmitterSizes(parsed)
    )
  })

  // normalizeEmitterDiameterM() treats any size in [0.149, 4.001] as a legacy
  // relative size and multiplies it by 0.045, but valid stored diameters are
  // metres up to 0.6. A 0.2156 m emitter written by the app comes back as
  // 0.0097 m after one load. (src/shared/dmxFixtures.ts:951)
  it.fails('BUG-U2-04: parsing an app-written library does not rescale emitter diameters', () => {
    const { fixtureLibraryText } = buildDemoProject()
    const once = parseFixtureLibrary(fixtureLibraryText)
    const twice = parseFixtureLibrary(serializeFixtureLibrary(once))
    expect(twice).toEqual(once)
  })

  it.fails('BUG-U2-04: an emitter diameter of 0.2 m survives a serialize/parse cycle', () => {
    const f = fixture('big', 'Big', {
      model: { kind: 'custom', customEmitters: [{ id: 'e', x: 0.5, y: 0.5, z: 1, shape: 'disc', size: 0.2, channelIndexes: [0] }] },
    }) as any
    const back = parseFixtureLibrary(serializeFixtureLibrary([f]))
    expect((back[0]!.model as any).customEmitters[0].size).toBeCloseTo(0.2, 6)
  })

  it('the bundled assets/captivate_fixtures.db parses (every fixture has channels)', () => {
    const db = fs.readFileSync(path.join(__dirname, '../../assets/captivate_fixtures.db'), 'utf8')
    const parsed = parseFixtureLibrary(db)
    expect(parsed.length).toBeGreaterThan(100)
    expect(new Set(parsed.map((f) => f.id)).size).toBe(parsed.length)
  })
})

describe('third-party formats', () => {
  it('parses a minimal QLC+ .qxf definition', () => {
    const qxf = `<?xml version="1.0"?>
<FixtureDefinition xmlns="http://www.qlcplus.org/FixtureDefinition">
 <Manufacturer>Acme</Manufacturer><Model>Spot</Model><Type>Color Changer</Type>
 <Channel Name="Dimmer"><Group Byte="0">Intensity</Group></Channel>
 <Mode Name="1ch"><Channel Number="0">Dimmer</Channel></Mode>
</FixtureDefinition>`
    const out = parseFixtureLibrary(qxf)
    expect(out.length).toBeGreaterThan(0)
    expect(out[0]!.name).toContain('Spot')
  })
})
