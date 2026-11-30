/**
 * Harness self-test (unit-dom project, jsdom): renderer code gets jsdom's
 * working storage, not Node's built-in Web Storage, and test/setup/dom.ts
 * clears it between tests.
 */
import { describe, expect, it } from 'vitest'
import {
  readOpenModelWizardAfterCreatePreference,
  writeOpenModelWizardAfterCreatePreference,
} from 'shared/fixtureWizardHelpers'

const jsdomWindow = (globalThis as unknown as { jsdom: { window: Window } }).jsdom.window

describe('web storage in unit-dom', () => {
  it('is jsdom storage with working methods', () => {
    expect(localStorage).toBe(jsdomWindow.localStorage)
    expect(sessionStorage).toBe(jsdomWindow.sessionStorage)
    localStorage.setItem('k', 'v')
    sessionStorage.setItem('k', 's')
    expect(localStorage.getItem('k')).toBe('v')
    expect(sessionStorage.getItem('k')).toBe('s')
    writeOpenModelWizardAfterCreatePreference(true)
    expect(readOpenModelWizardAfterCreatePreference()).toBe(true)
  })

  it('is cleared before each test', () => {
    expect(localStorage.length).toBe(0)
    expect(sessionStorage.length).toBe(0)
    expect(readOpenModelWizardAfterCreatePreference()).toBe(false)
  })
})
