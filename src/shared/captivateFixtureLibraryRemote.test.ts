import { describe, expect, it } from 'vitest'
import {
  CAPTIVATE_FIXTURE_LIBRARY_DEFAULT_BRANCH,
  CAPTIVATE_FIXTURE_LIBRARY_REPO_SLUG,
  captivateFixtureLibraryContentsApiUrl,
  captivateFixtureLibraryContributeUrl,
  captivateFixtureLibraryIssueFormUrl,
  captivateFixtureLibraryNewFixtureUrl,
  captivateFixtureLibraryRepoUrl,
  fixtureFileDisplayName,
  slugifyLibraryPathSegment,
  suggestedLibraryRelativePath,
} from './captivateFixtureLibraryRemote'
import {
  cloneFixtureType,
  parseFixtureLibrary,
  serializeSingleFixtureForLibrary,
} from './fixtureLibrary'
import { parseOflFixtureDefinition } from './oflFixtureImport'
import { parseQlcFixtureDefinition } from './qlcFixtureImport'
import { fixtureProblems, readOflCorpus, readQlcCorpus } from 'test/fixtures/fixtureImportCorpus'

describe('library URLs', () => {
  it('builds the repo, contributing and contents-API URLs for the community library', () => {
    expect(CAPTIVATE_FIXTURE_LIBRARY_REPO_SLUG).toBe('NicholasTracy/captivate-fixture-library')
    expect(captivateFixtureLibraryRepoUrl()).toBe('https://github.com/NicholasTracy/captivate-fixture-library')
    expect(captivateFixtureLibraryContributeUrl()).toBe(
      `https://github.com/NicholasTracy/captivate-fixture-library/blob/${CAPTIVATE_FIXTURE_LIBRARY_DEFAULT_BRANCH}/CONTRIBUTING.md`
    )
    expect(captivateFixtureLibraryContentsApiUrl()).toBe(
      'https://api.github.com/repos/NicholasTracy/captivate-fixture-library/contents/fixtures'
    )
  })

  it('percent-encodes each path segment and drops empty segments', () => {
    expect(captivateFixtureLibraryContentsApiUrl('fixtures//acme corp/par #1.json')).toBe(
      'https://api.github.com/repos/NicholasTracy/captivate-fixture-library/contents/fixtures/acme%20corp/par%20%231.json'
    )
    expect(captivateFixtureLibraryContentsApiUrl('/')).toMatch(/\/contents\/$/)
  })

  it('encodes the issue-form title safely', () => {
    const url = new URL(captivateFixtureLibraryIssueFormUrl('A&B Co', 'Par=1 ?#', 'ignored', 'ignored'))
    expect(url.pathname).toBe('/NicholasTracy/captivate-fixture-library/issues/new')
    expect(url.searchParams.get('template')).toBe('fixture-submission.yml')
    expect(url.searchParams.get('title')).toBe('Fixture: A&B Co — Par=1 ?#')
    expect(url.hash).toBe('')
  })

  it('builds the new-file URL for a suggested library path', () => {
    expect(captivateFixtureLibraryNewFixtureUrl('acme', 'par-64')).toBe(
      `https://github.com/NicholasTracy/captivate-fixture-library/new/${CAPTIVATE_FIXTURE_LIBRARY_DEFAULT_BRANCH}/fixtures/acme/par-64.json`
    )
  })
})

describe('slugifyLibraryPathSegment', () => {
  it.each([
    ['Chauvet DJ', 'chauvet-dj'],
    ['  Par 64 / 18x3W  ', 'par-64-18x3w'],
    ['Lumière Éclair', 'lumiere-eclair'],
    ['---A---B---', 'a-b'],
    ['ABC123', 'abc123'],
    ['', 'custom'],
    ['   ', 'custom'],
    ['!!!', 'custom'],
  ])('slugifies %j to %j', (input, expected) => {
    expect(slugifyLibraryPathSegment(input)).toBe(expected)
  })

  it('only ever produces path-safe slugs, even for hostile input', () => {
    for (const input of ['../../etc/passwd', 'a/b\\c', '<script>', '%2e%2e', 'x\u0000y', '🔥🔥', 'a'.repeat(300)]) {
      expect(slugifyLibraryPathSegment(input)).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    }
  })

  it('is idempotent', () => {
    for (const input of ['Chauvet DJ', 'Lumière', '', '!!!']) {
      const once = slugifyLibraryPathSegment(input)
      expect(slugifyLibraryPathSegment(once)).toBe(once)
    }
  })

  it.fails('BUG-U3-27: different non-Latin names do not collapse onto the same slug ("custom")', () => {
    expect(slugifyLibraryPathSegment('舞台灯')).not.toBe(slugifyLibraryPathSegment('照明'))
  })
})

describe('suggestedLibraryRelativePath', () => {
  it('uses fixtures/<manufacturer>/<name>.json', () => {
    expect(suggestedLibraryRelativePath({ manufacturer: 'Chauvet DJ', name: 'Intimidator Spot 110' })).toBe(
      'fixtures/chauvet-dj/intimidator-spot-110.json'
    )
  })

  it('falls back to "custom" for a missing manufacturer or empty name', () => {
    expect(suggestedLibraryRelativePath({ name: 'Thing' })).toBe('fixtures/custom/thing.json')
    expect(suggestedLibraryRelativePath({ manufacturer: '', name: '' })).toBe('fixtures/custom/custom.json')
  })
})

describe('fixtureFileDisplayName', () => {
  it.each([
    ['intimidator-spot-110.json', 'intimidator spot 110'],
    ['PAR-64.JSON', 'PAR 64'],
    ['no-extension', 'no extension'],
    ['a.json.json', 'a.json'],
    ['', ''],
  ])('%j displays as %j', (input, expected) => {
    expect(fixtureFileDisplayName(input)).toBe(expected)
  })
})

// The download step (fetch + response.ok) lives inside QlcFixtureBrowserModal.tsx and is not
// exported, so it is not tested here (see docs/testing/findings/U3.md). These tests cover what
// the modal hands to `parseFixtureLibrary`: the text of a downloaded library file.
describe('importing downloaded library files (parseFixtureLibrary)', () => {
  it('imports an OFL file downloaded from the Open Fixture Library and matches the direct importer', () => {
    const body = readOflCorpus('chauvet-dj-intimidator-spot-110.json')
    const imported = parseFixtureLibrary(body)
    const direct = parseOflFixtureDefinition(body)
    expect(imported.map((f) => f.name)).toEqual(direct.map((f) => f.name))
    expect(imported.map((f) => f.channels)).toEqual(direct.map((f) => f.channels))
    for (const f of imported) expect(fixtureProblems(f)).toEqual([])
  })

  it('imports a QLC+ .qxf file downloaded from the QLC+ repository and matches the direct importer', () => {
    const body = readQlcCorpus('generic-rgbw.qxf')
    const imported = parseFixtureLibrary(body)
    const direct = parseQlcFixtureDefinition(body)
    expect(imported).toHaveLength(6)
    expect(imported.map((f) => f.channels)).toEqual(direct.map((f) => f.channels))
  })

  it('imports a Captivate-native community fixture and keeps its channels intact', () => {
    const source = parseQlcFixtureDefinition(readQlcCorpus('eurolite-led-par64-rgb.qxf'))[0]
    const [imported] = parseFixtureLibrary(serializeSingleFixtureForLibrary(source))
    expect(imported.id).toBe(source.id)
    expect(imported.name).toBe(source.name)
    expect(imported.channels).toEqual(source.channels)
  })

  it('round-trips a cloned fixture through the community serialisation with a fresh id', () => {
    const source = parseQlcFixtureDefinition(readQlcCorpus('eurolite-led-par64-rgb.qxf'))[0]
    const clone = cloneFixtureType(source)
    expect(clone.id).not.toBe(source.id)
    expect(parseFixtureLibrary(serializeSingleFixtureForLibrary(clone))[0].channels).toEqual(source.channels)
  })

  const NOT_VALID = 'Fixture file is not valid Captivate JSON, Open Fixture Library JSON, or QLC+ fixture XML.'
  const NO_FIXTURES = 'Fixture file does not contain any valid fixtures.'
  it.each([
    ['an HTML error page', '<!DOCTYPE html><html><body>Rate limited</body></html>', NOT_VALID],
    ['a GitHub API error object', '{"message":"API rate limit exceeded","documentation_url":"https://docs.github.com"}', NO_FIXTURES],
    ['a truncated JSON download', '{"name":"Half","channels":[{"type":"master","min":0,', NOT_VALID],
    ['an empty body', '', 'Fixture file is empty.'],
    ['a whitespace body', '   \n', 'Fixture file is empty.'],
    ['a JSON array of strings', '["a","b"]', NO_FIXTURES],
    ['JSON null', 'null', NO_FIXTURES],
  ])('rejects %s with the documented message', (_label, body, message) => {
    let thrown: unknown
    try {
      parseFixtureLibrary(body)
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(Error)
    expect(thrown).not.toBeInstanceOf(TypeError)
    expect((thrown as Error).message).toContain(message)
  })
})
