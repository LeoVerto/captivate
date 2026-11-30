/**
 * Project file loading: JSON text -> SaveState (parseProjectSaveFromJson) and
 * the read paths (loadFromPath / load). Legacy and damaged files must be
 * rejected with a clear error, never crash and never half-apply.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'fs'
import { installFakeProjectDisk, type FakeProjectDisk } from 'test/helpers/fakeProjectDisk'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { readGoldenDemo, legacySavePaths } from 'test/fixtures/golden'
import { parseProjectSaveFromJson, load, loadFromPath } from './SaveLoad'
import { isIncompatibleSaveError } from './projectSaveLoadActions'
import { PROJECT_SAVE_VERSION } from 'shared/save'

let disk: FakeProjectDisk
beforeEach(() => {
  disk = installFakeProjectDisk()
})

const envelope = (over: Record<string, unknown> = {}) =>
  JSON.stringify({ schema: 'captivate.project', version: PROJECT_SAVE_VERSION, savedAt: 1, state: { light: { ids: [], byId: {}, active: '' } }, ...over })

describe('parseProjectSaveFromJson', () => {
  it('parses a current save', () => {
    const save = parseProjectSaveFromJson(JSON.stringify(buildDemoProject().projectSave), '/x.cap')
    expect(save.dmx!.universe.length).toBeGreaterThan(0)
  })

  it('parses the committed golden demo.cap', () => {
    expect(parseProjectSaveFromJson(readGoldenDemo().capText).light!.ids.length).toBeGreaterThan(0)
  })

  it('parses a pretty-printed save the same as a compact one', () => {
    const project = buildDemoProject().projectSave
    const compact = parseProjectSaveFromJson(JSON.stringify(project))
    const pretty = parseProjectSaveFromJson(JSON.stringify(project, null, 4))
    expect(pretty).toEqual(compact)
  })

  it.each([
    ['empty string', ''],
    ['whitespace', '   \n'],
    ['plain text', 'hello'],
    ['truncated JSON', envelope().slice(0, 40)],
    ['a half-written file (first half of a real save)', JSON.stringify(buildDemoProject().projectSave).slice(0, 5000)],
  ])('%s: throws (SyntaxError), does not return partial data', (_n, text) => {
    expect(() => parseProjectSaveFromJson(text)).toThrow(SyntaxError)
  })

  it.each([
    ['empty object', '{}', /Legacy save format/],
    ['null', 'null', /not a valid object/, false],
    ['an array', '[]', /Legacy save format/],
    ['wrong schema', envelope({ schema: 'something.else' }), /Unsupported save schema/],
    ['future version', envelope({ version: PROJECT_SAVE_VERSION + 1 }), /Unsupported save version/],
    ['too old version', envelope({ version: 4 }), /Unsupported save version/],
    ['missing state', envelope({ state: null }), /missing state/, false],
  ])('%s: throws a readable error', (_n, text, message, incompatible = true) => {
    let err: unknown
    try {
      parseProjectSaveFromJson(text)
    } catch (e) {
      err = e
    }
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toMatch(message)
    // Only format/version mismatches are classed as "incompatible" (which triggers the reset-to-defaults path).
    expect(isIncompatibleSaveError((err as Error).message)).toBe(incompatible)
  })

  it('rejects every committed legacy Captivate 1 save (saves/*.captivate) cleanly', () => {
    for (const p of legacySavePaths()) {
      const text = fs.readFileSync(p, 'utf8')
      try {
        parseProjectSaveFromJson(text, p)
        throw new Error(`legacy save was accepted: ${p}`)
      } catch (e) {
        expect(e).toBeInstanceOf(Error)
        // either an incompatible-format error (valid JSON) or a JSON syntax error (damaged legacy file)
        expect((e as Error).message).not.toMatch(/was accepted/)
      }
    }
  })

  it('a syntax error is NOT classified as "incompatible format" (so no reset to defaults is offered for it)', () => {
    let msg = ''
    try {
      parseProjectSaveFromJson('{"schema":')
    } catch (e) {
      msg = (e as Error).message
    }
    expect(isIncompatibleSaveError(msg)).toBe(false)
  })
})

describe('loadFromPath', () => {
  it('reads and parses a project file', async () => {
    disk.files.set('/shows/a.cap', JSON.stringify(buildDemoProject().projectSave))
    const r = await loadFromPath('/shows/a.cap')
    expect(r!.filePath).toBe('/shows/a.cap')
    expect(r!.state.dmx).toBeDefined()
  })

  it('loads a legacy-extension file that has the current envelope', async () => {
    disk.files.set('/shows/old.captivate', JSON.stringify(buildDemoProject().projectSave))
    const r = await loadFromPath('/shows/old.captivate')
    expect(r!.filePath).toBe('/shows/old.captivate')
    expect(r!.state.light).toBeDefined()
  })

  it('an empty file returns null (nothing applied)', async () => {
    disk.files.set('/shows/empty.cap', '')
    expect(await loadFromPath('/shows/empty.cap')).toBeNull()
  })

  it('a missing file rejects', async () => {
    await expect(loadFromPath('/shows/missing.cap')).rejects.toThrow(/ENOENT/)
  })

  it('a legacy save rejects with an incompatible-format error', async () => {
    const legacy = legacySavePaths()[0]!
    disk.files.set('/shows/legacy.captivate', fs.readFileSync(legacy, 'utf8'))
    await expect(loadFromPath('/shows/legacy.captivate')).rejects.toThrow(/Legacy save format/)
  })

  it('a successfully parsed file is recorded as a recent project', async () => {
    disk.files.set('/shows/a.cap', JSON.stringify(buildDemoProject().projectSave))
    await loadFromPath('/shows/a.cap')
    expect(disk.recents).toContain('/shows/a.cap')
  })

  // The recent-projects entry is recorded before the file is parsed, so
  // unreadable / incompatible files end up in File > Recent Projects.
  it.fails('BUG-U2-11: a file that fails to parse is not added to Recent Projects', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    disk.files.set('/shows/bad.cap', '{"schema":"captivate.pro')
    await loadFromPath('/shows/bad.cap').catch(() => undefined)
    expect(disk.recents).not.toContain('/shows/bad.cap')
  })
})

describe('load (open dialog)', () => {
  it('cancel returns null', async () => {
    disk.pickFileOnLoad(null)
    expect(await load()).toBeNull()
  })

  it('returns the picked file parsed', async () => {
    disk.files.set('/shows/a.cap', JSON.stringify(buildDemoProject().projectSave))
    disk.pickFileOnLoad('/shows/a.cap')
    const r = await load()
    expect(r!.filePath).toBe('/shows/a.cap')
    expect(r!.state.dmx).toBeDefined()
  })

  it('a picked empty file returns null; a picked corrupt file rejects', async () => {
    disk.files.set('/shows/empty.cap', '   ')
    disk.pickFileOnLoad('/shows/empty.cap')
    expect(await load()).toBeNull()
    disk.files.set('/shows/bad.cap', '{nope')
    disk.pickFileOnLoad('/shows/bad.cap')
    await expect(load()).rejects.toThrow()
  })
})
