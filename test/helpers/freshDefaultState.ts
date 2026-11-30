/**
 * Work around BUG-C10 in tests that call `defaultState()` more than once per
 * module instance. `defaultState()` assigns the module-level `defaultSave.json`
 * objects into the returned state and `fixState` mutates them; once an Immer
 * reducer has frozen them, the next call throws
 * "Cannot assign to read only property". Use as:
 *
 *   vi.mock('renderer/redux/defaultState', async (orig) =>
 *     (await import('test/helpers/freshDefaultState')).freshDefaultStateModule(await orig()))
 *
 * Every call then returns an independent deep copy of the first result.
 */
export function freshDefaultStateModule<T extends { default: () => unknown }>(actual: T): T {
  let snapshot: string | null = null
  return {
    ...actual,
    default: () => {
      snapshot ??= JSON.stringify(actual.default())
      return JSON.parse(snapshot)
    },
  }
}
