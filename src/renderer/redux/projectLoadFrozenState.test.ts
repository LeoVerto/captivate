/**
 * BUG-D5 (found while building the Phase 0 harness): loading a project whose
 * save has no `oneShots` section (the committed demo.cap, older v5/v6 saves,
 * or a selective load with "One-shots" unticked) throws once the control
 * state has been produced by any Immer reducer, because mergeProjectSave
 * passes the frozen `control.oneShots` into fixState(), which mutates it.
 */
import { describe, expect, it } from 'vitest'
import { applySave, createReduxStore, resetState } from './store'
import defaultState from './defaultState'
import { setMaster } from './controlSlice'
import { getSaveConfig } from '../../shared/save'
import { parseProjectSaveOrThrow } from 'test/helpers/projectState'
import { readGoldenDemo } from 'test/fixtures/golden'

function bootedStoreAfterUserAction() {
  const store = createReduxStore()
  store.dispatch(resetState(defaultState())) // app boot (autosave/default)
  store.dispatch(setMaster(0.8)) // any control-slice action freezes control state
  return store
}

describe('project load after the user touched a control', () => {
  it('the golden demo.cap has no oneShots section (precondition)', () => {
    const save = parseProjectSaveOrThrow(JSON.parse(readGoldenDemo().capText))
    expect(save.oneShots).toBeUndefined()
  })

  it.fails('BUG-D5: loading demo.cap after a control action does not throw', () => {
    const store = bootedStoreAfterUserAction()
    const save = parseProjectSaveOrThrow(JSON.parse(readGoldenDemo().capText))
    expect(() =>
      store.dispatch(applySave({ state: save, config: getSaveConfig(save) }))
    ).not.toThrow()
  })
})
