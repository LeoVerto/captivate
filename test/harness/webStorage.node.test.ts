/**
 * Harness self-test (unit project, node): Node >= 25's built-in Web Storage is
 * disabled, as in Electron's main process (Node 24 has no localStorage).
 * test/integration/testSupport.test.ts checks the same in the integration project.
 */
import { describe, expect, it } from 'vitest'
import {
  readOpenModelWizardAfterCreatePreference,
  writeOpenModelWizardAfterCreatePreference,
} from 'shared/fixtureWizardHelpers'

describe('web storage in node projects', () => {
  it('has no global localStorage / sessionStorage', () => {
    expect(typeof localStorage).toBe('undefined')
    expect(typeof sessionStorage).toBe('undefined')
  })

  it('lets `typeof localStorage` guards in shared code take their node path', () => {
    expect(() => writeOpenModelWizardAfterCreatePreference(true)).not.toThrow()
    expect(readOpenModelWizardAfterCreatePreference()).toBe(false)
  })
})
