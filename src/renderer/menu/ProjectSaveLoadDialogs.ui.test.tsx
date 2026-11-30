/**
 * The "Load Project" section dialog: only ticked sections are applied;
 * sections the file does not contain are disabled; Cancel changes nothing.
 */
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { renderWithProviders } from 'test/helpers/renderWithProviders'
import { installFakeProjectDisk } from 'test/helpers/fakeProjectDisk'
import { buildDemoProject } from 'test/fixtures/buildDemoProject'
import { parseProjectSaveOrThrow } from 'test/helpers/projectState'
import { store, resetState, applySave, getCleanReduxState } from 'renderer/redux/store'
import defaultState from 'renderer/redux/defaultState'
import { setLoading } from 'renderer/redux/guiSlice'
import { getSaveConfig } from 'shared/save'
import ProjectSaveLoadDialogs from './ProjectSaveLoadDialogs'

vi.mock('renderer/redux/defaultState', async (orig) =>
  (await import('test/helpers/freshDefaultState')).freshDefaultStateModule(await orig<any>())
)

function openDialog(filePath?: string) {
  const state = parseProjectSaveOrThrow(JSON.parse(JSON.stringify(buildDemoProject().projectSave)))
  store.dispatch(setLoading({ state, config: getSaveConfig(state), filePath }))
  return state
}

beforeEach(() => {
  installFakeProjectDisk()
  store.dispatch(resetState(defaultState()))
})

describe('ProjectSaveLoadDialogs', () => {
  it('renders nothing while no load is pending', () => {
    renderWithProviders(<ProjectSaveLoadDialogs />, { store })
    expect(screen.queryByText('Load Project')).not.toBeInTheDocument()
  })

  it('lists every section; sections absent from the file are disabled and unchecked', async () => {
    openDialog()
    renderWithProviders(<ProjectSaveLoadDialogs />, { store })
    const dialog = within(await screen.findByText(/DMX Settings/).then((el) => el.closest('body') as HTMLElement))
    const boxes = dialog.getAllByRole('checkbox') as HTMLInputElement[]
    expect(boxes.length).toBe(9)
    const labelled = (label: RegExp) => dialog.getByText(label).closest('div')!.querySelector('input')! as HTMLInputElement
    expect(labelled(/DMX Settings/)).toBeChecked()
    expect(labelled(/Light Scenes/)).toBeChecked()
    // buildDemoProject has no mixer / device / performance / one-shots sections
    expect(labelled(/DMX Mixer State/)).toBeDisabled()
    expect(labelled(/One-shots/)).toBeDisabled()
    expect(labelled(/Performance Controls/)).toBeDisabled()
  })

  it('Load applies only the ticked sections', async () => {
    const state = openDialog()
    const before = JSON.stringify(store.getState().control.present.light.ids)
    const { user } = renderWithProviders(<ProjectSaveLoadDialogs />, { store })
    const dialog = within(await screen.findByText(/DMX Settings/).then((el) => el.closest('body') as HTMLElement))
    await user.click(dialog.getByText(/DMX Settings/).closest('div')!.querySelector('input')!)
    await user.click(screen.getByRole('button', { name: 'Load' }))
    await waitFor(() => expect(store.getState().gui.loading).toBeNull())
    // DMX unticked: the patch is NOT applied...
    await waitFor(() => expect(store.getState().control.present.light.ids).toEqual(state.light!.ids))
    expect(store.getState().dmx.present.universe).toHaveLength(0)
    expect(before).toBeDefined()
  })

  it('Load with everything ticked applies the whole file', async () => {
    const state = openDialog()
    const { user } = renderWithProviders(<ProjectSaveLoadDialogs />, { store })
    await screen.findByText(/DMX Settings/)
    await user.click(screen.getByRole('button', { name: 'Load' }))
    await waitFor(() => expect(store.getState().dmx.present.universe.length).toBe(state.dmx!.universe.length))
  })

  it('Cancel closes the dialog and applies nothing', async () => {
    openDialog('/shows/a.cap')
    const { user } = renderWithProviders(<ProjectSaveLoadDialogs />, { store })
    await screen.findByText(/DMX Settings/)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(store.getState().gui.loading).toBeNull()
    expect(store.getState().dmx.present.universe).toHaveLength(0)
    expect(store.getState().gui.projectWorkspace.projectFilePath).toBeNull()
  })

  describe('a project that parses but cannot be applied (damaged section)', () => {
    /**
     * `void applyLoadedConfig(...)` has no catch, so today the failure becomes an
     * unhandled promise rejection; collect it here so it cannot fail the run.
     */
    function collectUnhandledRejections() {
      const seen: unknown[] = []
      const previous = process.listeners('unhandledRejection')
      process.removeAllListeners('unhandledRejection')
      const handler = (e: unknown) => void seen.push(e)
      process.on('unhandledRejection', handler)
      onTestFinished(() => {
        process.off('unhandledRejection', handler)
        for (const l of previous) process.on('unhandledRejection', l)
      })
      return seen
    }

    // Damage that fixState cannot repair (see fixState.test.ts / BUG-U2-19).
    const DAMAGE: [string, (save: ReturnType<typeof parseProjectSaveOrThrow>) => void][] = [
      ['a patched fixture with a non-string group', (save) => void ((save.dmx!.universe[0] as any).groups = [null])],
      ['a fixture type without a groups list', (save) => void delete (save.dmx!.fixtureTypesByID[save.dmx!.fixtureTypes[0]!] as any).groups],
    ]

    it.each(DAMAGE)('control: %s only matters because fixState cannot repair it', (_n, damage) => {
      const save = parseProjectSaveOrThrow(JSON.parse(JSON.stringify(buildDemoProject().projectSave)))
      damage(save)
      const dispatch = () =>
        store.dispatch(applySave({ state: save, config: getSaveConfig(save) }))
      expect(dispatch).toThrow(TypeError)
    })

    // The store is left untouched (the reducer throws before returning), which
    // is what we want; but the user must be told the project was not loaded.
    it.fails.each(DAMAGE)('BUG-U2-17: loading %s shows a Load Failed alert and leaves the project unchanged', async (_n, damage) => {
      const rejections = collectUnhandledRejections()
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const save = parseProjectSaveOrThrow(JSON.parse(JSON.stringify(buildDemoProject().projectSave)))
      damage(save)
      const before = JSON.stringify(getCleanReduxState(store.getState()))
      store.dispatch(setLoading({ state: save, config: getSaveConfig(save) }))
      const { user } = renderWithProviders(<ProjectSaveLoadDialogs />, { store })
      await screen.findByText(/DMX Settings/)
      await user.click(screen.getByRole('button', { name: 'Load' }))
      await new Promise((r) => setTimeout(r, 50)) // let the async apply settle
      expect(JSON.stringify(getCleanReduxState(store.getState())).length).toBe(before.length)
      expect(rejections).toEqual([]) // no unhandled rejection...
      expect(store.getState().gui.appDialog?.title).toBe('Load Failed') // ...and the user is told
    })
  })
})
