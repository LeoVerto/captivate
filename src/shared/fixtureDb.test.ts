import { describe, it, expect } from 'vitest'
import {
  closestMatches,
  fixtureForId,
  fuzzySearch,
  getFixtureSearchIds,
} from './fixtureDb'
import type { FixtureType } from './dmxFixtures'
import { fixtureProblems } from 'test/fixtures/fixtureImportCorpus'

const ids = getFixtureSearchIds()
const fixtures: FixtureType[] = ids.map((id) => {
  const f = fixtureForId(id)
  if (f === undefined) throw new Error(`fixtureForId(${id}) is undefined`)
  return f
})

describe('captivate_fixtures.db through fixtureDb', () => {
  it('loads the bundled library (guards against a git-lfs pointer file)', () => {
    expect(ids.length).toBeGreaterThan(1000)
  })

  it('has a unique search id "<manufacturer> - <name>" for every entry', () => {
    expect(new Set(ids).size).toBe(ids.length)
    for (const f of fixtures) {
      expect(ids).toContain(`${f.manufacturer} - ${f.name}`)
    }
  })

  it('resolves every search id back to the matching fixture', () => {
    for (const id of ids) {
      const f = fixtureForId(id)
      expect(f, id).toBeDefined()
      expect(`${f!.manufacturer} - ${f!.name}`).toBe(id)
    }
  })

  it('returns undefined for unknown ids and prototype keys', () => {
    expect(fixtureForId('Nobody - Nothing')).toBeUndefined()
    expect(fixtureForId('')).toBeUndefined()
  })

  it.fails('BUG-U3-21: Object.prototype member names are not fixtures (toString, constructor, __proto__)', () => {
    expect(fixtureForId('__proto__')).toBeUndefined()
    expect(fixtureForId('toString')).toBeUndefined()
    expect(fixtureForId('constructor')).toBeUndefined()
  })

  it('gives every fixture a distinct internal id', () => {
    expect(new Set(fixtures.map((f) => f.id)).size).toBe(fixtures.length)
  })

  it('has a manufacturer, a name and at least one channel on every fixture', () => {
    const offenders = fixtures
      .filter(
        (f) =>
          typeof f.manufacturer !== 'string' ||
          f.manufacturer.trim() === '' ||
          f.name.trim() === '' ||
          f.channels.length === 0
      )
      .map((f) => `${f.manufacturer} - ${f.name}`)
    expect(offenders).toEqual([])
  })

  it('keeps every fixture within a single DMX universe (<= 512 channels)', () => {
    const offenders = fixtures.filter((f) => f.channels.length > 512).map((f) => f.name)
    expect(offenders).toEqual([])
  })

  it('has valid channel types with finite, in-range, ordered min/max/default/hue/saturation values', () => {
    const offenders: string[] = []
    for (const f of fixtures) {
      const problems = fixtureProblems(f)
      if (problems.length > 0) offenders.push(`${f.manufacturer} - ${f.name}: ${problems[0]}`)
    }
    expect(offenders.slice(0, 20)).toEqual([])
  })

  it('has subfixture channel indexes that point at real channels', () => {
    const offenders: string[] = []
    for (const f of fixtures) {
      for (const sub of f.subFixtures) {
        for (const index of sub.channels) {
          if (!Number.isInteger(index) || index < 0 || index >= f.channels.length) {
            offenders.push(`${f.name}: ${sub.name} -> ${index}`)
          }
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('has fixtures that are safe to JSON round-trip (no NaN/Infinity/undefined-only fields)', () => {
    for (const f of fixtures.slice(0, 500)) {
      expect(JSON.parse(JSON.stringify(f))).toEqual(f)
    }
  })

  it.fails('BUG-U3-19: every fine axis channel has a coarse axis of the same direction', () => {
    const offenders = fixtures.filter((f) =>
      f.channels.some(
        (ch) =>
          ch.type === 'axis' &&
          ch.isFine &&
          !f.channels.some((o) => o.type === 'axis' && !o.isFine && o.dir === ch.dir)
      )
    )
    expect(offenders).toEqual([])
  })

  it.fails('BUG-U3-17: colour wheels (colorMap) in the DB list their slots instead of a single placeholder entry', () => {
    const placeholders = fixtures.flatMap((f) =>
      f.channels.filter((ch) => ch.type === 'colorMap' && ch.colors.length <= 1)
    )
    expect(placeholders).toHaveLength(0)
  })

  it.fails('BUG-U3-18: channels named UV / Ultraviolet are controllable colour channels, not dead custom channels', () => {
    const dead = fixtures.flatMap((f) =>
      f.channels
        .filter((ch) => ch.type === 'custom' && /^\s*(uv|ultra[\s-]?violet)\s*$/i.test(ch.name))
        .map(() => f.name)
    )
    expect(dead).toEqual([])
  })

  it.fails('BUG-U3-20: gobo wheels are imported as goboMap channels (the DB has none)', () => {
    const goboMaps = fixtures.flatMap((f) => f.channels.filter((ch) => ch.type === 'goboMap'))
    const goboNamed = fixtures.flatMap((f) =>
      f.channels.filter((ch) => ch.type === 'custom' && /^\s*gobo( wheel)?\s*$/i.test(ch.name))
    )
    // There are plenty of channels literally called "Gobo"; at least some must be maps.
    expect(goboNamed.length).toBeGreaterThan(0)
    expect(goboMaps.length).toBeGreaterThan(0)
  })
})

describe('fuzzySearch', () => {
  const options = [
    'Chauvet - Intimidator Spot 110',
    'Chauvet - Intimidator Spot 160',
    'Showtec - Phantom 25 LED Wash',
    'Eurolite - LED PAR64 RGB',
    'Robe - ClubScan 250 CT',
    'Lumière - Ünï 灯',
  ]

  it('returns the first `count` options for an empty search', () => {
    expect(fuzzySearch('', options, 3)).toEqual(options.slice(0, 3))
    expect(fuzzySearch('', options, 100)).toEqual(options)
  })

  it('finds options by partial, out-of-order words', () => {
    const hits = fuzzySearch('intimidator 110', options, 10)
    expect(hits[0]).toBe('Chauvet - Intimidator Spot 110')
  })

  it('is case-insensitive', () => {
    expect(fuzzySearch('PHANTOM', options, 10)).toContain('Showtec - Phantom 25 LED Wash')
  })

  it('returns an empty list when nothing matches', () => {
    expect(fuzzySearch('zzzzzzzzqqqq', options, 10)).toEqual([])
  })

  it('never returns more than `count` results and only returns given options', () => {
    const hits = fuzzySearch('o', options, 2)
    expect(hits.length).toBeLessThanOrEqual(2)
    hits.forEach((h) => expect(options).toContain(h))
  })

  it('returns nothing for count 0 and for a negative count', () => {
    expect(fuzzySearch('intimidator', options, 0)).toEqual([])
    expect(fuzzySearch('intimidator', options, -1)).toEqual([])
  })

  it('handles an empty option list', () => {
    expect(fuzzySearch('abc', [], 10)).toEqual([])
    expect(fuzzySearch('', [], 10)).toEqual([])
  })

  it('does not throw on regex metacharacters, quotes, unicode or very long input', () => {
    for (const q of ['(', ')', '[', '\\', '.*', '^$', '?', '+', '"', "'", '灯', 'Ü', '🔥', 'a'.repeat(5000), '\u0000']) {
      expect(() => fuzzySearch(q, options, 10), q.slice(0, 10)).not.toThrow()
    }
  })

  it('finds accented names with the accented spelling', () => {
    expect(fuzzySearch('lumière', options, 10)).toContain('Lumière - Ünï 灯')
  })

  it.fails('BUG-U3-22: an unaccented query finds accented fixture names (lumiere -> Lumière)', () => {
    expect(fuzzySearch('lumiere', options, 10)).toContain('Lumière - Ünï 灯')
  })

  it('returns unsorted but valid results when more than 1000 are requested', () => {
    const many = Array.from({ length: 3000 }, (_v, i) => `Maker - Fixture ${i}`)
    const hits = fuzzySearch('fixture', many, 1500)
    expect(hits).toHaveLength(1500)
    expect(new Set(hits).size).toBe(1500)
    hits.forEach((h) => expect(many).toContain(h))
  })

  it('ranks an exact match first among many near matches', () => {
    const many = Array.from({ length: 200 }, (_v, i) => `Maker - Wash ${i}`)
    many.push('Maker - Wash')
    expect(fuzzySearch('Maker - Wash', many, 10)[0]).toBe('Maker - Wash')
  })
})

describe('closestMatches', () => {
  it('returns at most 100 ids and only real search ids', () => {
    const hits = closestMatches('led')
    expect(hits.length).toBeGreaterThan(0)
    expect(hits.length).toBeLessThanOrEqual(100)
    hits.forEach((h) => expect(fixtureForId(h)).toBeDefined())
  })

  it('lists the first 100 fixtures for an empty query', () => {
    expect(closestMatches('')).toEqual(ids.slice(0, 100))
  })

  it('finds a fixture by its own full search id first', () => {
    const target = ids[Math.floor(ids.length / 2)]
    expect(closestMatches(target)[0]).toBe(target)
  })

  it('returns nothing for nonsense and does not throw on odd input', () => {
    expect(closestMatches('qqqqzzzzxxxx0000')).toEqual([])
    expect(() => closestMatches('(((')).not.toThrow()
  })
})
