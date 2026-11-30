/**
 * Setup for node-environment projects (`unit`, `integration`): reset every
 * native/Electron fake before each test so tests are order-independent
 * (unless the file called `keepFakesAcrossTests()`), and tear everything
 * down after the file.
 *
 * Module state of the code under test is NOT reset between tests in a file
 * (Vitest isolates per file). Use `vi.resetModules()` + dynamic import when a
 * test needs a fresh copy of a stateful module.
 */
import { afterAll, beforeEach } from 'vitest'
import { fakesKeptAcrossTests, resetAllFakes } from '../fakes'

beforeEach(() => {
  if (!fakesKeptAcrossTests()) resetAllFakes()
})

afterAll(() => {
  resetAllFakes({ full: true })
})
