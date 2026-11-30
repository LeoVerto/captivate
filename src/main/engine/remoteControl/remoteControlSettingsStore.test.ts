/**
 * Persistence of remote-control settings only (protocol / allowlists are U5).
 * A corrupt or missing file must not leave the operator guessing: the PIN they
 * gave to phones/tablets must be stable across launches.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { app } from 'test/fakes'
import { crashFs } from 'test/helpers/crashFs'
import {
  loadRemoteControlSettings,
  saveRemoteControlSettings,
} from './remoteControlSettingsStore'
import {
  REMOTE_CONTROL_DEFAULT_PORT,
  REMOTE_CONTROL_MAX_PORT,
  REMOTE_CONTROL_MIN_PORT,
} from '../../../shared/remoteControl'

vi.mock('fs/promises', async () =>
  (await import('test/helpers/crashFs')).makeCrashingFsPromises()
)

function file() {
  return path.join(app.getPath('userData'), 'remote-control-settings.json')
}
function seed(text: string) {
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  fs.writeFileSync(file(), text)
}

beforeEach(() => crashFs.reset())

describe('loadRemoteControlSettings', () => {
  it('missing file: disabled, default port, 6-digit PIN', async () => {
    const s = await loadRemoteControlSettings()
    expect(s.enabled).toBe(false)
    expect(s.port).toBe(REMOTE_CONTROL_DEFAULT_PORT)
    expect(s.pin).toMatch(/^\d{6}$/)
  })

  it('round-trips a save', async () => {
    await saveRemoteControlSettings({ enabled: true, port: 9000, pin: '4321' })
    expect(await loadRemoteControlSettings()).toEqual({ enabled: true, port: 9000, pin: '4321' })
  })

  it('save normalises: clamps port, trims PIN, replaces a too-short PIN', async () => {
    const low = await saveRemoteControlSettings({ enabled: true, port: 80, pin: ' 1234 ' })
    expect(low).toEqual({ enabled: true, port: REMOTE_CONTROL_MIN_PORT, pin: '1234' })
    const high = await saveRemoteControlSettings({ enabled: false, port: 99999, pin: '12' })
    expect(high.port).toBe(REMOTE_CONTROL_MAX_PORT)
    expect(high.pin).toMatch(/^\d{6}$/)
    expect(await loadRemoteControlSettings()).toEqual(high)
  })

  it('enabled is true only for the boolean true', async () => {
    seed(JSON.stringify({ enabled: 'true', port: 9000, pin: '1234' }))
    expect((await loadRemoteControlSettings()).enabled).toBe(false)
  })

  it('non-numeric port falls back to the default port', async () => {
    seed(JSON.stringify({ enabled: true, port: 'abc', pin: '1234' }))
    expect((await loadRemoteControlSettings()).port).toBe(REMOTE_CONTROL_DEFAULT_PORT)
  })

  it('does not write anything on load', async () => {
    await loadRemoteControlSettings()
    expect(fs.existsSync(file())).toBe(false)
  })

  it.each([
    ['empty', ''],
    ['garbage', 'xx'],
    ['truncated', '{"enabled":true,"port":90'],
    ['null', 'null'],
  ])('%s file falls back to defaults without throwing', async (_n, content) => {
    seed(content)
    const s = await loadRemoteControlSettings()
    expect(s.enabled).toBe(false)
    expect(s.port).toBe(REMOTE_CONTROL_DEFAULT_PORT)
  })

  // A truncated file that held {enabled:true} silently turns remote control
  // off (and swaps the PIN). The operator gets no signal that their settings
  // were unreadable and the corrupt file is neither reported nor preserved.
  it.fails('BUG-D3: a corrupt settings file is not silently treated as "never configured" (file preserved)', async () => {
    const corrupt = '{"enabled":true,"port":9000,"pin":"48'
    seed(corrupt)
    await loadRemoteControlSettings()
    const dir = path.dirname(file())
    const siblings = fs.readdirSync(dir).filter((f) => f.startsWith('remote-control-settings') && f !== 'remote-control-settings.json')
    expect(siblings.length).toBeGreaterThan(0)
  })

  it('a corrupt file is left on disk by load (until the next save replaces it)', async () => {
    seed('{"enabled":true')
    await loadRemoteControlSettings()
    expect(fs.readFileSync(file(), 'utf8')).toBe('{"enabled":true')
  })
})

describe('saveRemoteControlSettings', () => {
  it('creates the userData directory if needed and writes pretty JSON', async () => {
    fs.rmSync(app.getPath('userData'), { recursive: true, force: true })
    await saveRemoteControlSettings({ enabled: false, port: 9000, pin: '1234' })
    expect(fs.readFileSync(file(), 'utf8')).toContain('\n  "pin": "1234"')
  })

  it('concurrent saves leave one complete, parseable settings file', async () => {
    const a = { enabled: true, port: 9001, pin: '1111' }
    const b = { enabled: true, port: 9002, pin: '2222' } // same length as `a` (see fixtureLibraryStorage.test.ts)
    await Promise.all([saveRemoteControlSettings(a), saveRemoteControlSettings(b)])
    const loaded = await loadRemoteControlSettings()
    expect([a, b]).toContainEqual(loaded)
  })

  it.fails('BUG-D3: a crash mid-write leaves the previous settings intact', async () => {
    await saveRemoteControlSettings({ enabled: true, port: 9000, pin: '4242' })
    crashFs.armNextWrite({ file: 'remote-control-settings.json', keepFraction: 0.4 })
    await saveRemoteControlSettings({ enabled: false, port: 9100, pin: '9999' }).catch(() => undefined)
    expect(await loadRemoteControlSettings()).toEqual({ enabled: true, port: 9000, pin: '4242' })
  })
})
