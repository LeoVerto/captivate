/**
 * defaultState() backs "reset to defaults", File > New with default scenes and
 * every startup / load-error fallback, so it must be safe to call repeatedly.
 * It builds the state from the imported defaultSave.json, whose objects are
 * shared by every call.
 *
 * This file deliberately does NOT use the freshDefaultState mock, and every
 * test boots fresh module copies (`vi.resetModules()` + dynamic import),
 * because the bug under test freezes shared module state (BUG-C10 = U2-09 =
 * U5-03 = U6-03 = E1-01, same family as BUG-D5).
 *
 * Merged from U2 and U6 (reviewer plan): U2's first test (a superset of U6's),
 * U6's "independent copies" test, and one "callable after a control action"
 * test.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Each test cold-imports the renderer modules (vi.resetModules); that can exceed 5 s under load.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

async function boot() {
  vi.resetModules()
  const { default: defaultState } = await import('./defaultState')
  const { createReduxStore, resetState } = await import('./store')
  const { setMaster } = await import('./controlSlice')
  return { defaultState, createReduxStore, resetState, setMaster }
}

beforeEach(() => {
  vi.resetModules()
})

describe('defaultState()', () => {
  it('returns scenes and a normalised device', async () => {
    const { defaultState } = await boot()
    const s = defaultState()
    expect(s.control.light.ids.length).toBeGreaterThan(0)
    expect(s.control.master).toBe(1)
    expect(s.control.device.connectionSettings.atmos).toBeDefined()
    expect(s.dmx.universe).toEqual([])
  })

  it.fails('BUG-C10: returns independent copies: mutating one does not change the next', async () => {
    const { defaultState } = await boot()
    const first = defaultState()
    first.control.light.byId[first.control.light.active].name = 'tampered'
    const second = defaultState()
    expect(second.control.light.byId[second.control.light.active].name).not.toBe('tampered')
  })

  // defaultState() assigns the module-level defaultSave.json objects into its
  // result and fixState mutates them. The first resetState() puts them into the
  // store, and the first Immer reducer (any control action) deep-freezes them,
  // so the next call (File > New with default scenes, or reportProjectLoadError
  // -> resetState(defaultState()) when an incompatible file is loaded) throws
  // "Cannot assign to read only property 'randomizer'".
  it.fails('BUG-C10: can be called again after a control action has run', async () => {
    const { defaultState, createReduxStore, resetState, setMaster } = await boot()
    const store = createReduxStore()
    store.dispatch(resetState(defaultState())) // boot
    store.dispatch(setMaster(0.5)) // any control action
    expect(() => defaultState()).not.toThrow()
  })
})
