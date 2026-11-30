import { describe, expect, it } from 'vitest'
import {
  ALL_GROUP_NAME,
  RESERVED_FIXTURE_GROUP_NAMES,
  collectReferencedSceneGroupNames,
  filterGroupsForActiveUseLists,
  fixtureBelongsToNamedGroup,
  fixtureTypeDefaultGroupNames,
  getFixtureGroupPickerOptions,
  isAllGroupName,
  isAutoFixtureTypeGroupName,
  isObsoleteLaserGroupName,
  isReservedFixtureGroupName,
  normalizeFixtureGroupList,
  normalizeFixtureGroupName,
  pruneFixtureGroupsInUniverse,
  syncFixtureGroupCatalog,
} from './fixtureGroups'
import { initFixtureType, type Fixture, type FixtureType } from './dmxFixtures'

function type(id: string, name: string): FixtureType {
  return { ...initFixtureType(), id, name }
}

function fixture(typeId: string, groups: string[] = [], ch = 1): Fixture {
  return { ch, universe: 0, type: typeId, window: {}, groups }
}

const types = (...ts: FixtureType[]) => Object.fromEntries(ts.map((t) => [t.id, t]))

describe('group name helpers', () => {
  it('normalizeFixtureGroupName trims and returns null for blanks', () => {
    expect(normalizeFixtureGroupName('  Front  ')).toBe('Front')
    expect(normalizeFixtureGroupName('')).toBeNull()
    expect(normalizeFixtureGroupName('   \t\n')).toBeNull()
  })

  it('normalizeFixtureGroupName keeps interior spaces, unicode and case', () => {
    expect(normalizeFixtureGroupName(' Bühne  links ')).toBe('Bühne  links')
    expect(normalizeFixtureGroupName('灯')).toBe('灯')
  })

  it('isAllGroupName ignores case and padding', () => {
    expect(isAllGroupName('All')).toBe(true)
    expect(isAllGroupName(' aLL ')).toBe(true)
    expect(isAllGroupName('Allies')).toBe(false)
    expect(isAllGroupName('')).toBe(false)
  })

  it('isReservedFixtureGroupName matches the reserved set exactly (case-sensitive) after trimming', () => {
    for (const name of RESERVED_FIXTURE_GROUP_NAMES) {
      expect(isReservedFixtureGroupName(` ${name} `)).toBe(true)
    }
    expect(isReservedFixtureGroupName('Front')).toBe(false)
    expect(isReservedFixtureGroupName('')).toBe(false)
    expect(isReservedFixtureGroupName('   ')).toBe(false)
  })

  it('isObsoleteLaserGroupName recognises the removed laser groups case-insensitively', () => {
    for (const n of ['Main Lasers', 'lasers', ' LASER ', 'ILDA', 'helios']) {
      expect(isObsoleteLaserGroupName(n)).toBe(true)
    }
    expect(isObsoleteLaserGroupName('Laser Wash')).toBe(false)
    expect(isObsoleteLaserGroupName('')).toBe(false)
  })

  it('normalizeFixtureGroupList drops blanks and case-insensitive duplicates, first spelling wins', () => {
    expect(normalizeFixtureGroupList([' Front ', 'front', '', 'Back', 'BACK', '  '])).toEqual(['Front', 'Back'])
    expect(normalizeFixtureGroupList([])).toEqual([])
  })
})

describe('fixtureTypeDefaultGroupNames', () => {
  it('lists each fixture type on the universe once, sorted case-insensitively', () => {
    const t = types(type('a', 'Zed Par'), type('b', 'alpha wash'), type('c', 'Unused'))
    const universe = [fixture('a'), fixture('b'), fixture('a'), fixture('b')]
    expect(fixtureTypeDefaultGroupNames(universe, t)).toEqual(['alpha wash', 'Zed Par'])
  })

  it('merges type names that differ only by case, and skips unknown or blank-named types', () => {
    const t = types(type('a', 'Par'), type('b', 'PAR'), type('c', '   '))
    const universe = [fixture('a'), fixture('b'), fixture('c'), fixture('missing')]
    expect(fixtureTypeDefaultGroupNames(universe, t)).toEqual(['Par'])
  })

  it('returns an empty list for an empty universe', () => {
    expect(fixtureTypeDefaultGroupNames([], {})).toEqual([])
  })
})

describe('isAutoFixtureTypeGroupName', () => {
  const t = types(type('a', 'Mover'))
  const universe = [fixture('a')]

  it('is true for a type name present on the universe, ignoring case', () => {
    expect(isAutoFixtureTypeGroupName('mover', universe, t)).toBe(true)
  })

  it('is false for absent types, blanks and reserved names', () => {
    expect(isAutoFixtureTypeGroupName('Wash', universe, t)).toBe(false)
    expect(isAutoFixtureTypeGroupName('  ', universe, t)).toBe(false)
    const reservedTypes = types(type('r', 'Movers'))
    expect(isAutoFixtureTypeGroupName('Movers', [fixture('r')], reservedTypes)).toBe(false)
  })
})

describe('getFixtureGroupPickerOptions', () => {
  it('offers All, the type labels and custom groups assigned to at least one fixture, sorted', () => {
    const t = types(type('a', 'Par'), type('b', 'Mover'))
    const universe = [fixture('a', ['Front', 'Par']), fixture('b', ['front', 'Back'])]
    expect(getFixtureGroupPickerOptions(universe, t)).toEqual(['All', 'Back', 'Front', 'Mover', 'Par'])
  })

  it('does not duplicate All or type names stored on fixtures', () => {
    const t = types(type('a', 'Par'))
    const options = getFixtureGroupPickerOptions([fixture('a', ['all', 'PAR'])], t)
    expect(options).toEqual(['All', 'Par'])
  })

  it('returns just All for an empty rig', () => {
    expect(getFixtureGroupPickerOptions([], {})).toEqual(['All'])
  })
})

describe('collectReferencedSceneGroupNames', () => {
  it('collects trimmed names from split group maps and skips undefined flags and blanks', () => {
    const out = collectReferencedSceneGroupNames([
      { groups: { ' Front ': true, Back: false, '  ': true, Skipped: undefined } },
      undefined,
      {},
      { groups: { All: true } },
    ])
    expect([...out].sort()).toEqual(['All', 'Back', 'Front'])
  })

  it('returns an empty set for no splits', () => {
    expect(collectReferencedSceneGroupNames([]).size).toBe(0)
  })
})

describe('filterGroupsForActiveUseLists', () => {
  const t = types(type('a', 'Par'), type('b', 'Mover'))
  const universe = [fixture('a'), fixture('b', ['Mover'])]

  it('keeps All and custom groups, and drops auto type groups nobody references or pins', () => {
    const out = filterGroupsForActiveUseLists(['All', 'Par', 'Mover', 'Front'], {
      universe,
      fixtureTypesById: t,
      referencedNames: new Set<string>(),
    })
    expect(out).toEqual(['All', 'Mover', 'Front'])
  })

  it('keeps an auto type group once a split references it (case-insensitive)', () => {
    const out = filterGroupsForActiveUseLists(['All', 'Par'], {
      universe,
      fixtureTypesById: t,
      referencedNames: new Set(['par']),
    })
    expect(out).toEqual(['All', 'Par'])
  })

  it('drops blank candidates', () => {
    expect(
      filterGroupsForActiveUseLists(['', '  ', 'All'], {
        universe: [],
        fixtureTypesById: {},
        referencedNames: new Set<string>(),
      })
    ).toEqual(['All'])
  })
})

describe('pruneFixtureGroupsInUniverse / syncFixtureGroupCatalog', () => {
  it('removes the virtual All group, blanks and duplicates from patched fixtures', () => {
    const t = types(type('a', 'Par'))
    const universe = [fixture('a', ['All', 'Front', 'front', '', 'Par'])]
    pruneFixtureGroupsInUniverse(universe, t)
    expect(universe[0].groups).toEqual(['Front', 'Par'])
  })

  it.fails('BUG-U3-26: a padded stored group name is trimmed, not silently dropped', () => {
    const universe = [fixture('a', [' Front '])]
    pruneFixtureGroupsInUniverse(universe, types(type('a', 'Par')))
    expect(universe[0].groups).toEqual(['Front'])
  })

  it('syncFixtureGroupCatalog applies the same pruning', () => {
    const universe = [fixture('a', ['ALL', 'Back'])]
    syncFixtureGroupCatalog(universe, types(type('a', 'Par')))
    expect(universe[0].groups).toEqual(['Back'])
  })

  it('leaves fixtures without groups untouched', () => {
    const universe = [fixture('a')]
    pruneFixtureGroupsInUniverse(universe, types(type('a', 'Par')))
    expect(universe[0].groups).toEqual([])
  })
})

describe('fixtureBelongsToNamedGroup', () => {
  it('treats All as every fixture, ignoring case and padding', () => {
    expect(fixtureBelongsToNamedGroup([], ' all ')).toBe(true)
    expect(fixtureBelongsToNamedGroup([], ALL_GROUP_NAME)).toBe(true)
  })

  it('rejects blank group names', () => {
    expect(fixtureBelongsToNamedGroup(['x'], '')).toBe(false)
    expect(fixtureBelongsToNamedGroup(['x'], '   ')).toBe(false)
  })

  it('matches the auto type-label group case-insensitively', () => {
    expect(fixtureBelongsToNamedGroup([], 'par', { fixtureTypeName: 'PAR' })).toBe(true)
    expect(fixtureBelongsToNamedGroup([], 'par', { fixtureTypeName: 'Wash' })).toBe(false)
    expect(fixtureBelongsToNamedGroup([], 'par', { fixtureTypeName: null })).toBe(false)
  })

  it('matches stored groups with identical spelling', () => {
    expect(fixtureBelongsToNamedGroup(['Front', 'Back'], 'Front')).toBe(true)
    expect(fixtureBelongsToNamedGroup(['Front'], '  Front ')).toBe(true)
    expect(fixtureBelongsToNamedGroup(['Front'], 'Side')).toBe(false)
    expect(fixtureBelongsToNamedGroup(['  Front  '], 'Front')).toBe(true)
  })

  // Note: conflicting requirements. U5's sceneGroups.test.ts ("matches stored
  // groups exactly (case-sensitive)") asserts the opposite. The intended
  // behaviour is case-insensitive (KNOWN-ISSUES P5).
  it.fails('BUG-U3-24: stored group names match case-insensitively, like every other group comparison', () => {
    expect(fixtureBelongsToNamedGroup(['Front'], 'front')).toBe(true)
  })
})
