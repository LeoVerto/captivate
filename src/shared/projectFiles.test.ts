/**
 * Project/fixture-library path rules (docs/PROJECTS.md "File pair"): legacy
 * extensions load, the next save normalises to .cap/.cfx, the .cfx sibling
 * always sits next to the .cap.
 */
import { describe, expect, it } from 'vitest'
import {
  FIXTURE_LIBRARY_FILE_EXT,
  LEGACY_FIXTURE_LIBRARY_FILE_EXT,
  LEGACY_PROJECT_FILE_EXT,
  PROJECT_FILE_EXT,
  allProjectLoadFilters,
  createFullSaveConfig,
  fixtureLibraryFileFilters,
  isFixtureLibraryFilePath,
  isLegacyProjectFilePath,
  isProjectFilePath,
  normalizeFixtureLibrarySavePath,
  normalizeProjectSavePath,
  projectFileFilters,
  resolveWorkspaceFixtureLibraryPath,
  siblingFixtureLibraryPath,
} from './projectFiles'
import { describeLegacyProjectMigration } from './projectFileMigration'
import { saveTypes } from './save'
import {
  countProjectContent,
  describeSaveConfig,
  describeSaveFileSections,
  formatProjectContentCounts,
} from './projectPersistenceSummary'
import { RECENT_PROJECTS_MAX, formatRecentProjectMenuLabel } from './recentProjects'

describe('extensions and filters', () => {
  it('uses cap / cfx as current and captivate / captivate-fixtures as legacy', () => {
    expect(PROJECT_FILE_EXT).toBe('cap')
    expect(FIXTURE_LIBRARY_FILE_EXT).toBe('cfx')
    expect(LEGACY_PROJECT_FILE_EXT).toBe('captivate')
    expect(LEGACY_FIXTURE_LIBRARY_FILE_EXT).toBe('captivate-fixtures')
  })

  it('open dialogs offer both project extensions', () => {
    expect(projectFileFilters.extensions).toEqual(['cap', 'captivate'])
    expect(allProjectLoadFilters.extensions).toEqual(['cap', 'captivate'])
  })

  it('fixture dialogs offer cfx, legacy and json', () => {
    expect(fixtureLibraryFileFilters.extensions).toEqual(['cfx', 'captivate-fixtures', 'json'])
  })

  it.each([
    ['/a/show.cap', true],
    ['/a/show.CAP', true],
    ['/a/show.captivate', true],
    ['C:\\a\\show.Captivate', true],
    ['/a/show.cfx', false],
    ['/a/show', false],
    ['/a.b/show', false],
    ['/a/show.cap.bak', false],
  ])('isProjectFilePath(%s) = %s', (p, expected) => {
    expect(isProjectFilePath(p)).toBe(expected)
  })

  it.each([
    ['/a/lib.cfx', true],
    ['/a/lib.captivate-fixtures', true],
    ['/a/lib.json', true],
    ['/a/lib.cap', false],
    ['/a/lib', false],
  ])('isFixtureLibraryFilePath(%s) = %s', (p, expected) => {
    expect(isFixtureLibraryFilePath(p)).toBe(expected)
  })

  it('isLegacyProjectFilePath only matches .captivate', () => {
    expect(isLegacyProjectFilePath('/x/y.captivate')).toBe(true)
    expect(isLegacyProjectFilePath('/x/y.cap')).toBe(false)
    expect(isLegacyProjectFilePath('/x/y.captivate-fixtures')).toBe(false)
  })
})

describe('normalizeProjectSavePath', () => {
  it('keeps .cap paths verbatim', () => {
    expect(normalizeProjectSavePath('/shows/main.cap')).toBe('/shows/main.cap')
  })

  it('converts legacy .captivate to .cap in the same folder', () => {
    expect(normalizeProjectSavePath('/shows/main.captivate')).toBe('/shows/main.cap')
  })

  it('appends .cap to extensionless names', () => {
    expect(normalizeProjectSavePath('/shows/main')).toBe('/shows/main.cap')
  })

  it('replaces only the last extension of dotted names', () => {
    expect(normalizeProjectSavePath('/shows/my.show.v2.captivate')).toBe('/shows/my.show.v2.cap')
  })

  // parseFileStem() rewrites '\\' to '/' before joinPath() looks for a
  // backslash, so joinPath's Windows branch is dead and a migrated path comes
  // back with forward slashes (a .cap path is returned verbatim, so the two
  // forms differ for the same file).
  it.fails('BUG-U2-02: preserves Windows separators when migrating a legacy path', () => {
    expect(normalizeProjectSavePath('C:\\Shows\\main.captivate')).toBe('C:\\Shows\\main.cap')
  })

  it('migrating a Windows legacy path still yields a usable (forward-slash) .cap path', () => {
    expect(normalizeProjectSavePath('C:\\Shows\\main.captivate')).toBe('C:/Shows/main.cap')
  })

  it('handles a bare filename', () => {
    expect(normalizeProjectSavePath('main.captivate')).toBe('main.cap')
  })

  it('does not treat dots in directory names as extensions', () => {
    expect(normalizeProjectSavePath('/my.dir/show')).toBe('/my.dir/show.cap')
  })

  it('is idempotent', () => {
    const once = normalizeProjectSavePath('/s/a.captivate')
    expect(normalizeProjectSavePath(once)).toBe(once)
  })
})

describe('normalizeFixtureLibrarySavePath', () => {
  it('keeps .cfx', () => {
    expect(normalizeFixtureLibrarySavePath('/s/a.cfx')).toBe('/s/a.cfx')
  })
  it('converts .captivate-fixtures and .json to .cfx', () => {
    expect(normalizeFixtureLibrarySavePath('/s/a.captivate-fixtures')).toBe('/s/a.cfx')
    expect(normalizeFixtureLibrarySavePath('/s/a.json')).toBe('/s/a.cfx')
  })
})

describe('siblingFixtureLibraryPath', () => {
  it.each([
    ['/s/show.cap', '/s/show.cfx'],
    ['/s/show.captivate', '/s/show.cfx'],
    ['C:\\s\\show.cap', 'C:/s/show.cfx'], // BUG-U2-02: separators rewritten
    ['show.cap', 'show.cfx'],
    ['/s/show', '/s/show.cfx'],
  ])('%s -> %s', (project, fixture) => {
    expect(siblingFixtureLibraryPath(project)).toBe(fixture)
  })

  it('keeps the same directory as the project (never writes elsewhere)', () => {
    const p = '/a/b/c/show.cap'
    expect(siblingFixtureLibraryPath(p).startsWith('/a/b/c/')).toBe(true)
  })
})

describe('resolveWorkspaceFixtureLibraryPath', () => {
  it('prefers an explicit fixture path (normalised)', () => {
    expect(resolveWorkspaceFixtureLibraryPath('/s/a.cap', '/lib/x.captivate-fixtures')).toBe('/lib/x.cfx')
  })
  it('falls back to the sibling of a (normalised) project path', () => {
    expect(resolveWorkspaceFixtureLibraryPath('/s/a.captivate', null)).toBe('/s/a.cfx')
  })
  it('ignores a blank explicit fixture path', () => {
    expect(resolveWorkspaceFixtureLibraryPath('/s/a.cap', '   ')).toBe('/s/a.cfx')
  })
  it('returns null with neither (or only blank) paths', () => {
    expect(resolveWorkspaceFixtureLibraryPath(null, null)).toBeNull()
    expect(resolveWorkspaceFixtureLibraryPath('  ', null)).toBeNull()
  })
})

describe('createFullSaveConfig', () => {
  it('enables every section', () => {
    const cfg = createFullSaveConfig()
    expect(Object.keys(cfg).sort()).toEqual([...saveTypes].sort())
    for (const t of saveTypes) expect(cfg[t]).toBe(true)
  })
})

describe('describeLegacyProjectMigration', () => {
  it('suggests .cap for a legacy .captivate file', () => {
    expect(describeLegacyProjectMigration('/s/old.captivate')).toEqual({
      fromExtension: 'captivate',
      toExtension: 'cap',
      suggestedSavePath: '/s/old.cap',
    })
  })
  it('returns null for current and unrelated files', () => {
    expect(describeLegacyProjectMigration('/s/new.cap')).toBeNull()
    expect(describeLegacyProjectMigration('/s/new.txt')).toBeNull()
  })
})

describe('projectPersistenceSummary', () => {
  it('countProjectContent on a SaveState', () => {
    expect(
      countProjectContent({
        light: { ids: ['a', 'b'] } as any,
        visual: { ids: ['v'] } as any,
        dmx: { universe: [1, 2, 3], fixtureTypes: [1], led: { ledFixtures: [1, 2] } } as any,
      })
    ).toEqual({ lightScenes: 2, visualScenes: 1, universeFixtures: 3, fixtureTypes: 1, ledFixtures: 2 })
  })

  it('countProjectContent on an empty SaveState gives zeros', () => {
    expect(countProjectContent({})).toEqual({
      lightScenes: 0,
      visualScenes: 0,
      universeFixtures: 0,
      fixtureTypes: 0,
      ledFixtures: 0,
    })
  })

  it('countProjectContent on a CleanReduxState-like source', () => {
    expect(
      countProjectContent({
        dmx: { universe: [1], fixtureTypes: [1, 2] },
        control: { light: { ids: [1, 2, 3] }, visual: { ids: [] } },
      })
    ).toEqual({ lightScenes: 3, visualScenes: 0, universeFixtures: 1, fixtureTypes: 2, ledFixtures: 0 })
  })

  it('describeSaveConfig coerces to strict booleans for every section', () => {
    const out = describeSaveConfig({ dmx: true } as any)
    expect(out.dmx).toBe(true)
    expect(out.light).toBe(false)
    expect(Object.keys(out).length).toBe(saveTypes.length)
  })

  it('describeSaveFileSections reports presence', () => {
    const out = describeSaveFileSections({ gui: {}, mixer: undefined } as any)
    expect(out.gui).toBe(true)
    expect(out.mixer).toBe(false)
  })

  it('formatProjectContentCounts is stable', () => {
    expect(
      formatProjectContentCounts({
        lightScenes: 1,
        visualScenes: 2,
        universeFixtures: 3,
        fixtureTypes: 4,
        ledFixtures: 5,
      })
    ).toBe('scenes=1/2 fixtures=3 types=4 led=5')
  })
})

describe('recentProjects (shared)', () => {
  it('caps at 12 entries', () => {
    expect(RECENT_PROJECTS_MAX).toBe(12)
  })
  it('labels with the file name from posix and windows paths', () => {
    expect(formatRecentProjectMenuLabel({ path: '/a/b/main.cap', savedAt: Date.now() })).toMatch(/^main\.cap — /)
    expect(formatRecentProjectMenuLabel({ path: 'C:\\a\\main.cap', savedAt: Date.now() })).toMatch(/^main\.cap — /)
  })
  it('falls back to the bare name when savedAt is not a valid date', () => {
    expect(formatRecentProjectMenuLabel({ path: '/a/main.cap', savedAt: NaN })).toBe('main.cap')
  })
})
