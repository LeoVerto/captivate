import fs from 'node:fs'
import { test, expect, knownBug } from './fixtures'
import { DEMO_PROJECT } from './support/paths'
import { lightSceneNames, lightSceneNamesInFile, lightSceneRows } from './support/ui'

test.describe('load demo project', { tag: '@pr' }, () => {
  test('populates the light scene list from tools/screenshots/fixtures/demo.cap', async ({
    mainWindow,
    copyProject,
    loadProject,
    setPage,
    consoleErrors,
  }) => {
    const committedBefore = fs.readFileSync(DEMO_PROJECT)
    const projectPath = await copyProject(DEMO_PROJECT)
    const expectedNames = lightSceneNamesInFile(projectPath)
    expect(expectedNames.length).toBeGreaterThan(1)

    const applied = await loadProject(projectPath)
    expect(applied.level).toBe('info')

    await setPage('Modulation')
    await expect(lightSceneRows(mainWindow)).toHaveCount(expectedNames.length)
    expect(await lightSceneNames(mainWindow)).toEqual(expectedNames)

    // The app now works on the sandbox copy; the committed fixture is untouched.
    expect(fs.readFileSync(DEMO_PROJECT).equals(committedBefore)).toBe(true)
    consoleErrors.expectNone()
  })

  // demo.cap has no `oneShots` section; mergeProjectSave hands the frozen
  // control.oneShots to fixState(), which mutates it. At E2E level this fails
  // straight after boot: startup's own state reset already froze the state.
  test(
    'BUG-D5: loading the committed demo.cap (no oneShots section) applies the project',
    async ({ mainWindow, copyProject, loadProject, setPage }) => {
      knownBug('BUG-D5', 'loading a save without oneShots mutates the frozen control state', /Cannot assign to read only property 'ids'/)
      const projectPath = await copyProject(DEMO_PROJECT, { bugD5Workaround: false })
      expect(JSON.parse(fs.readFileSync(projectPath, 'utf8')).state.oneShots).toBeUndefined()

      const loadError = await loadProject(projectPath).then(
        () => null,
        (err: Error) => err.message
      )
      // Today: "Cannot assign to read only property 'ids' of object".
      expect(loadError).toBeNull()

      await setPage('Modulation')
      await expect(lightSceneRows(mainWindow)).toHaveCount(lightSceneNamesInFile(projectPath).length)
    }
  )
})
