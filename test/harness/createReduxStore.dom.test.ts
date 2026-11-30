/**
 * `createReduxStore()` promises a fresh store per call (renderWithProviders
 * relies on it). redux-undo caches the first state its reducer sees, so when
 * the undoable reducers were module-level a store created after a
 * state-changing dispatch started from the *previous* store's project.
 */
import { describe, expect, it } from 'vitest'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { storeFromProjectSave } from 'test/helpers/projectState'
import { createReduxStore } from 'renderer/redux/store'
import { setMaster, setActiveSceneName } from 'renderer/redux/controlSlice'
import { setFixtureName } from 'renderer/redux/dmxSlice'

describe('createReduxStore()', () => {
  it('two sequential stores are independent after a state-changing dispatch', () => {
    const first = storeFromProjectSave(buildDemoProject().projectSave)
    // Any action through the undoable reducers is what primed the cache.
    first.dispatch(setMaster(0.2))
    first.dispatch(setActiveSceneName({ sceneType: 'light', val: 'edited' }))
    first.dispatch(setFixtureName({ index: 0, name: 'renamed' }))
    expect(first.getState().dmx.present.universe.length).toBeGreaterThan(0)

    const second = createReduxStore()
    const state = second.getState()
    expect(state.dmx.present.universe).toHaveLength(0)
    expect(state.control.present.master).toBe(1)
    expect(state.control.past).toHaveLength(0)
    expect(state.control.future).toHaveLength(0)
    expect(state.dmx.past).toHaveLength(0)
    const light = state.control.present.light
    expect(light.ids).toHaveLength(1)
    expect(light.byId[light.active].name).not.toBe('edited')
  })

  it('changing one store never leaks into another that already exists', () => {
    const a = createReduxStore()
    const b = createReduxStore()
    a.dispatch(setMaster(0.4))
    expect(a.getState().control.present.master).toBe(0.4)
    expect(b.getState().control.present.master).toBe(1)
    expect(b.getState().control.past).toHaveLength(0)
  })
})
