/**
 * Turn a project save (e.g. from buildDemoProject or a golden .cap) into the
 * state shapes the app works with, going through the real reducers:
 *
 *   const { projectSave } = buildDemoProject()
 *   const store = storeFromProjectSave(projectSave)      // fresh UI store, save applied
 *   const clean = cleanStateFromProjectSave(projectSave)  // what the renderer sends to main
 *
 * `cleanState` is the `CleanReduxState` the renderer publishes over IPC
 * (`new_control_state`) and that src/main/engine consumes.
 */
import {
  applySave,
  createReduxStore,
  getCleanReduxState,
  resetState,
  type CleanReduxState,
  type ReduxStore,
} from '../../src/renderer/redux/store'
import defaultState from '../../src/renderer/redux/defaultState'
import {
  getSaveConfig,
  parseVersionedProjectSave,
  type SaveState,
  type VersionedProjectSave,
} from '../../src/shared/save'

/** Parse (and migrate/normalise) a versioned envelope exactly like a file load. */
export function parseProjectSaveOrThrow(raw: unknown): SaveState {
  const parsed = parseVersionedProjectSave(raw)
  if (!parsed.compatible || parsed.save === null) {
    throw new Error(`Project save rejected: ${parsed.reason}`)
  }
  return parsed.save
}

export function storeFromProjectSave(
  projectSave: VersionedProjectSave | SaveState
): ReduxStore {
  const state =
    'schema' in projectSave
      ? parseProjectSaveOrThrow(JSON.parse(JSON.stringify(projectSave)))
      : projectSave
  const store = createReduxStore()
  // Mirror app boot: the renderer always resets to the autosave/default state
  // before a project file can be loaded (src/renderer/autosave.ts).
  store.dispatch(resetState(defaultState()))
  store.dispatch(applySave({ state, config: getSaveConfig(state) }))
  return store
}

export function cleanStateFromProjectSave(
  projectSave: VersionedProjectSave | SaveState
): CleanReduxState {
  return getCleanReduxState(storeFromProjectSave(projectSave).getState())
}
