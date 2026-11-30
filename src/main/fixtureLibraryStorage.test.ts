/**
 * The app-wide default fixture library (cached copy outside any project).
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { app } from 'test/fakes'
import { crashFs } from 'test/helpers/crashFs'
import {
  getDefaultFixtureLibraryPath,
  readDefaultFixtureLibrary,
  saveDefaultFixtureLibrary,
} from './fixtureLibraryStorage'
import { parseFixtureLibrary, serializeFixtureLibrary } from 'shared/fixtureLibrary'

vi.mock('fs', async (orig) =>
  (await import('test/helpers/crashFs')).makeCrashingFs(await orig<typeof import('fs')>())
)

beforeEach(() => crashFs.reset())

const lib = (ids: string[]) =>
  serializeFixtureLibrary(
    ids.map((id) => ({ id, name: id, intensity: 0, channels: [{ type: 'intensity' }], subFixtures: [], groups: [] }) as any)
  )

describe('fixtureLibraryStorage', () => {
  it('lives in userData/fixture-library', () => {
    const p = getDefaultFixtureLibraryPath()
    expect(path.dirname(p)).toBe(path.join(app.getPath('userData'), 'fixture-library'))
  })

  it('returns null when nothing has been saved yet', async () => {
    expect(await readDefaultFixtureLibrary()).toBeNull()
  })

  it('save creates the directory and returns the path; read returns the exact text', async () => {
    const text = lib(['a', 'b'])
    const p = await saveDefaultFixtureLibrary(text)
    expect(p).toBe(getDefaultFixtureLibraryPath())
    expect(await readDefaultFixtureLibrary()).toBe(text)
    expect(parseFixtureLibrary((await readDefaultFixtureLibrary())!).map((f) => f.id)).toEqual(['a', 'b'])
  })

  it('an empty file reads as an empty string (callers treat it as "none")', async () => {
    await saveDefaultFixtureLibrary('')
    expect(await readDefaultFixtureLibrary()).toBe('')
  })

  it('a corrupt (truncated) file is returned verbatim, not hidden; parse then fails loudly', async () => {
    const text = lib(['a', 'b'])
    fs.mkdirSync(path.dirname(getDefaultFixtureLibraryPath()), { recursive: true })
    fs.writeFileSync(getDefaultFixtureLibraryPath(), text.slice(0, 40))
    const raw = await readDefaultFixtureLibrary()
    expect(raw).toBe(text.slice(0, 40))
    expect(() => parseFixtureLibrary(raw!)).toThrow()
  })

  it('non-ENOENT read errors propagate (e.g. path is a directory)', async () => {
    fs.mkdirSync(getDefaultFixtureLibraryPath(), { recursive: true })
    await expect(readDefaultFixtureLibrary()).rejects.toThrow()
  })

  // Equal-length payloads: each is a single write at offset 0, so the file is one
  // of them. (With different lengths two overlapping fs.writeFile calls can leave
  // the longer one's tail behind: a real, nondeterministic hazard of in-place
  // writes, BUG-D3.)
  it('concurrent saves of equal-length libraries leave exactly one of them', async () => {
    const a = lib(['a1', 'a2'])
    const b = lib(['b1', 'b2'])
    expect(a.length).toBe(b.length)
    await Promise.all([saveDefaultFixtureLibrary(a), saveDefaultFixtureLibrary(b)])
    const after = await readDefaultFixtureLibrary()
    expect([a, b]).toContain(after)
  })

  it('sequential saves: the last one wins', async () => {
    for (let i = 0; i < 5; i++) await saveDefaultFixtureLibrary(lib([`x${i}`]))
    expect(parseFixtureLibrary((await readDefaultFixtureLibrary())!)[0]!.id).toBe('x4')
  })

  it.fails('BUG-D3: a crash mid-write leaves the previous fixture library intact', async () => {
    const good = lib(['keep1', 'keep2'])
    await saveDefaultFixtureLibrary(good)
    crashFs.armNextWrite({ file: 'captivate-fixtures.captivate-fixtures', keepFraction: 0.5 })
    await saveDefaultFixtureLibrary(lib(['new1', 'new2', 'new3'])).catch(() => undefined)
    expect(await readDefaultFixtureLibrary()).toBe(good)
  })
})
