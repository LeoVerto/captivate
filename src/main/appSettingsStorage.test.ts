/**
 * app-settings.json under userData. Uses the electron fake (fresh userData per
 * test). See docs/testing/findings/U2.md for the corrupt-file behaviour.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { app } from 'test/fakes'
import { crashFs } from 'test/helpers/crashFs'
import { readAppSettings, writeAppSettings } from './appSettingsStorage'
import { DEFAULT_APP_SETTINGS } from 'shared/appSettings'

vi.mock('fs', async (orig) =>
  (await import('test/helpers/crashFs')).makeCrashingFs(await orig<typeof import('fs')>())
)

function file() {
  return path.join(app.getPath('userData'), 'app-data', 'app-settings.json')
}

beforeEach(() => crashFs.reset())

describe('readAppSettings', () => {
  it('returns defaults when no file exists, and does not create one', () => {
    expect(readAppSettings()).toEqual(DEFAULT_APP_SETTINGS)
    expect(fs.existsSync(file())).toBe(false)
  })

  it('returns a fresh copy of the defaults each time', () => {
    const a = readAppSettings()
    a.themePackId = 'light'
    expect(readAppSettings().themePackId).toBe('captivate')
  })

  it('round-trips a write', () => {
    writeAppSettings({
      ...DEFAULT_APP_SETTINGS,
      themePackId: 'black',
      autosaveEnabled: false,
      lastProjectFilePath: '/shows/a.cap',
      lastFixtureLibraryFilePath: '/shows/a.cfx',
    })
    expect(readAppSettings()).toMatchObject({
      themePackId: 'black',
      autosaveEnabled: false,
      lastProjectFilePath: '/shows/a.cap',
      lastFixtureLibraryFilePath: '/shows/a.cfx',
    })
  })

  it('writes pretty JSON and normalises what it stores', () => {
    const saved = writeAppSettings({ ...DEFAULT_APP_SETTINGS, themePackId: 'nope' as any })
    expect(saved.themePackId).toBe('captivate')
    const text = fs.readFileSync(file(), 'utf8')
    expect(text).toContain('\n  "themePackId"')
    expect(JSON.parse(text).themePackId).toBe('captivate')
  })

  it('migrates a legacy theme id on read', () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    fs.writeFileSync(file(), JSON.stringify({ themePackId: 'dark' }))
    expect(readAppSettings().themePackId).toBe('captivate')
  })

  it('keeps known fields from a partial file and defaults the rest', () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    fs.writeFileSync(file(), JSON.stringify({ autosaveEnabled: false }))
    expect(readAppSettings()).toEqual({ ...DEFAULT_APP_SETTINGS, autosaveEnabled: false })
  })

  it.each([
    ['empty file', ''],
    ['garbage', 'not json at all'],
    ['truncated JSON', '{"themePackId":"bla'],
    ['JSON null', 'null'],
    ['a JSON array', '[1,2]'],
    ['a JSON string', '"x"'],
  ])('%s: returns defaults without throwing', (_n, content) => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    fs.writeFileSync(file(), content)
    expect(readAppSettings()).toEqual(DEFAULT_APP_SETTINGS)
  })

  it('a corrupt file is left untouched by a read (no silent overwrite on read)', () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    fs.writeFileSync(file(), '{"lastProjectFilePath":"/shows/precious.cap","themePa')
    readAppSettings()
    expect(fs.readFileSync(file(), 'utf8')).toBe('{"lastProjectFilePath":"/shows/precious.cap","themePa')
  })

  // Intended: when a settings file cannot be parsed, keep a copy (e.g.
  // app-settings.json.corrupt) so the user's last project path / theme can be
  // recovered. Today the next write silently replaces it.
  it.fails('BUG-U2-05: the next write after a corrupt read preserves a backup of the unreadable file', () => {
    fs.mkdirSync(path.dirname(file()), { recursive: true })
    const corrupt = '{"lastProjectFilePath":"/shows/precious.cap","themePa'
    fs.writeFileSync(file(), corrupt)
    const current = readAppSettings()
    writeAppSettings({ ...current, autosaveEnabled: false })
    const dir = path.dirname(file())
    const backups = fs.readdirSync(dir).filter((f) => f !== 'app-settings.json')
    expect(backups.some((f) => fs.readFileSync(path.join(dir, f), 'utf8') === corrupt)).toBe(true)
  })
})

describe('writeAppSettings', () => {
  it('creates the app-data directory on demand', () => {
    expect(fs.existsSync(path.dirname(file()))).toBe(false)
    writeAppSettings(DEFAULT_APP_SETTINGS)
    expect(fs.existsSync(file())).toBe(true)
  })

  it('successive writes keep only the latest and never interleave', () => {
    for (let i = 0; i < 20; i++) {
      writeAppSettings({ ...DEFAULT_APP_SETTINGS, lastProjectFilePath: `/s/${i}.cap` })
    }
    expect(JSON.parse(fs.readFileSync(file(), 'utf8')).lastProjectFilePath).toBe('/s/19.cap')
  })

  it('lastProjectFilePath written by an autosave-enabled session is read back verbatim', () => {
    writeAppSettings({ ...DEFAULT_APP_SETTINGS, lastProjectFilePath: 'C:\\Shows\\a.cap' })
    expect(readAppSettings().lastProjectFilePath).toBe('C:\\Shows\\a.cap')
  })

  // BUG-D3: writeFileSync truncates the target first; a crash mid-write
  // leaves a half-written (corrupt) file, so readAppSettings() then falls back
  // to defaults and the user's settings (last project path, theme) are lost.
  it('a failed write surfaces the error to the caller', () => {
    writeAppSettings({ ...DEFAULT_APP_SETTINGS, themePackId: 'black' })
    crashFs.armNextWrite({ file: 'app-settings.json', keepFraction: 0.3 })
    expect(() => writeAppSettings({ ...DEFAULT_APP_SETTINGS, themePackId: 'light' })).toThrow(/EIO/)
    expect(crashFs.crashes).toBe(1)
  })

  it('crashFs only crashes the named file: a .bak/.tmp write passes, an in-place write is hit', () => {
    writeAppSettings({ ...DEFAULT_APP_SETTINGS, themePackId: 'black' })
    crashFs.armNextWrite({ file: 'app-settings.json', keepFraction: 0.3 })
    fs.writeFileSync(`${file()}.bak`, 'backup')
    fs.writeFileSync(`${file()}.tmp`, 'tmp')
    expect(crashFs.crashes).toBe(0)
    expect(() => fs.writeFileSync(file(), 'x'.repeat(100))).toThrow(/EIO/)
    expect(crashFs.crashes).toBe(1)
  })

  it.fails('BUG-D3: a crash mid-write leaves the previous settings file intact', () => {
    writeAppSettings({
      ...DEFAULT_APP_SETTINGS,
      themePackId: 'black',
      lastProjectFilePath: '/shows/a.cap',
    })
    crashFs.armNextWrite({ file: 'app-settings.json', keepFraction: 0.3 })
    try {
      writeAppSettings({ ...DEFAULT_APP_SETTINGS, themePackId: 'light' })
    } catch {
      // the process "died" here
    }
    const after = readAppSettings()
    expect(after.themePackId).toBe('black')
    expect(after.lastProjectFilePath).toBe('/shows/a.cap')
  })
})
