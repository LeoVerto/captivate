/**
 * App preferences + theme file parse. Preferences are NOT part of a project
 * (docs/PROJECTS.md "What is not restored from a project").
 */
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_APP_SETTINGS,
  isCustomThemeActive,
  normalizeAppSettings,
  normalizeGpuAccelerationMode,
  normalizeThemePackId,
} from './appSettings'
import {
  CAPTIVATE_THEME_FORMAT,
  CAPTIVATE_THEME_VERSION,
  createThemeTemplate,
  mergeThemeColors,
  mergeThemeElevation,
  parseCaptivateThemeFile,
  serializeThemeDocument,
} from './themeFile'

const theme = () =>
  createThemeTemplate({ id: 'ocean', name: 'Ocean', colors: { bg: { primary: '#001122' } } as any })

describe('normalizeAppSettings', () => {
  it.each([null, undefined, 5, 'x', true])('%j gives the defaults', (raw) => {
    expect(normalizeAppSettings(raw)).toEqual(DEFAULT_APP_SETTINGS)
  })

  it('never returns the shared default object', () => {
    expect(normalizeAppSettings(null)).not.toBe(DEFAULT_APP_SETTINGS)
  })

  it('keeps valid values', () => {
    const out = normalizeAppSettings({
      themePackId: 'black',
      languagePackId: 'en',
      autosaveEnabled: false,
      lastProjectFilePath: '/s/a.cap',
      lastFixtureLibraryFilePath: '/s/a.cfx',
      firstRunTutorialCompleted: true,
      gpuAccelerationMode: 'off',
    })
    expect(out).toMatchObject({
      themePackId: 'black',
      autosaveEnabled: false,
      lastProjectFilePath: '/s/a.cap',
      lastFixtureLibraryFilePath: '/s/a.cfx',
      firstRunTutorialCompleted: true,
      gpuAccelerationMode: 'off',
    })
  })

  it('falls back per field on garbage', () => {
    const out = normalizeAppSettings({
      themePackId: 'neon',
      languagePackId: 'fr',
      autosaveEnabled: 'yes',
      lastProjectFilePath: 12,
      lastFixtureLibraryFilePath: '',
      firstRunTutorialCompleted: 1,
      gpuAccelerationMode: 'turbo',
      customTheme: 'nope',
      useCustomTheme: true,
    })
    expect(out).toEqual(DEFAULT_APP_SETTINGS)
  })

  it('maps legacy theme id "dark" to "captivate"', () => {
    expect(normalizeThemePackId('dark')).toBe('captivate')
    expect(normalizeAppSettings({ themePackId: 'dark' }).themePackId).toBe('captivate')
  })

  it('allows null for last paths and treats empty strings as unset (default)', () => {
    expect(normalizeAppSettings({ lastProjectFilePath: null }).lastProjectFilePath).toBeNull()
    expect(normalizeAppSettings({ lastProjectFilePath: '' }).lastProjectFilePath).toBeNull()
  })

  it('useCustomTheme requires a valid custom theme document', () => {
    expect(normalizeAppSettings({ useCustomTheme: true }).useCustomTheme).toBe(false)
    const withTheme = normalizeAppSettings({
      useCustomTheme: true,
      customTheme: { path: ' /t/ocean.cth ', document: theme() },
    })
    expect(withTheme.useCustomTheme).toBe(true)
    expect(withTheme.customTheme?.path).toBe('/t/ocean.cth')
    expect(isCustomThemeActive(withTheme)).toBe(true)
    expect(isCustomThemeActive({ ...withTheme, useCustomTheme: false })).toBe(false)
  })

  it('drops an invalid cached custom theme document', () => {
    const out = normalizeAppSettings({ customTheme: { path: '/x', document: { format: 'nope' } } })
    expect(out.customTheme).toBeNull()
  })

  it('is idempotent', () => {
    const once = normalizeAppSettings({ themePackId: 'light', autosaveEnabled: false })
    expect(normalizeAppSettings(once)).toEqual(once)
  })

  it('normalizeGpuAccelerationMode', () => {
    expect(normalizeGpuAccelerationMode('force')).toBe('force')
    expect(normalizeGpuAccelerationMode(3)).toBe('default')
  })
})

describe('themeFile', () => {
  it('round-trips through serialize and parse', () => {
    const doc = theme()
    const r = parseCaptivateThemeFile(serializeThemeDocument(doc))
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.document.id).toBe('ocean')
      expect(r.document.format).toBe(CAPTIVATE_THEME_FORMAT)
      expect(r.document.version).toBe(CAPTIVATE_THEME_VERSION)
      expect(r.document.colors?.bg?.primary).toBe('#001122')
    }
  })

  it.each([
    ['invalid JSON', '{nope'],
    ['an array', '[]'],
    ['null', 'null'],
    ['wrong format', JSON.stringify({ format: 'x', version: 1, id: 'a', name: 'A' })],
    ['wrong version', JSON.stringify({ format: CAPTIVATE_THEME_FORMAT, version: 2, id: 'a', name: 'A' })],
    ['missing id', JSON.stringify({ format: CAPTIVATE_THEME_FORMAT, version: 1, name: 'A' })],
    ['bad id', JSON.stringify({ format: CAPTIVATE_THEME_FORMAT, version: 1, id: 'Bad Id', name: 'A' })],
    ['missing name', JSON.stringify({ format: CAPTIVATE_THEME_FORMAT, version: 1, id: 'a' })],
  ])('rejects %s without throwing', (_n, raw) => {
    const r = parseCaptivateThemeFile(raw)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error.length).toBeGreaterThan(0)
  })

  it('rejects non-object colour groups and over-long colours', () => {
    const base = { format: CAPTIVATE_THEME_FORMAT, version: 1, id: 'a', name: 'A' }
    expect(parseCaptivateThemeFile({ ...base, colors: { bg: 5 } }).ok).toBe(false)
    expect(parseCaptivateThemeFile({ ...base, colors: { bg: { primary: 'x'.repeat(500) } } }).ok).toBe(false)
  })

  it('mergeThemeColors/Elevation overlay without mutating the base', () => {
    const base = { bg: { primary: '#000', secondary: '#111' }, text: { primary: '#fff' }, accent: '#f00' }
    const merged = mergeThemeColors(base as any, { bg: { primary: '#222' }, accent: '#0f0' } as any) as any
    expect(merged.bg).toEqual({ primary: '#222', secondary: '#111' })
    expect(merged.accent).toBe('#0f0')
    expect(base.bg.primary).toBe('#000')
    expect(mergeThemeColors(base as any, undefined)).toBe(base)
    expect(mergeThemeElevation({ a: '1' }, undefined)).toEqual({ a: '1' })
    expect(mergeThemeElevation({ a: '1' }, { a: '2' } as any)).toEqual({ a: '2' })
  })
})
