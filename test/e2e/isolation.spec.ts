import fs from 'node:fs'
import path from 'node:path'
import { test, expect } from './fixtures'
import { lightSceneRows } from './support/ui'

/**
 * Two tests in a fixed order: the first writes state through every
 * persistence channel the app has (main-process settings file, recent
 * projects, renderer localStorage, the autosave flushed on quit), the second
 * must see none of it.
 */
test.describe('isolation between tests', { tag: '@pr' }, () => {
  test.describe.configure({ mode: 'serial' })

  const PROBE_KEY = 'captivate-e2e-isolation-probe'
  let first: { userDataDir: string; defaultSceneCount: number } | null = null

  const invoke = (page: import('playwright/test').Page, channel: string, ...args: unknown[]) =>
    page.evaluate(
      ([c, a]) => (window as any).electron.ipcRenderer.invoke(c, ...(a as unknown[])),
      [channel, args] as const
    )

  test('test 1 writes settings, recent projects, localStorage and an autosave', async ({
    mainWindow,
    sandbox,
    setPage,
    quitViaUi,
  }) => {
    const settings = await invoke(mainWindow, 'get_app_settings')
    expect(settings.autosaveEnabled).toBe(true)
    await invoke(mainWindow, 'set_app_settings', { ...settings, autosaveEnabled: false })
    // Recent projects only lists files that exist.
    const recent = path.join(sandbox.projectsDir, 'isolation.cap')
    fs.writeFileSync(recent, '{}')
    await invoke(mainWindow, 'record_recent_project', recent)
    await mainWindow.evaluate(([k, v]) => localStorage.setItem(k, v), [PROBE_KEY, sandbox.userDataDir])

    await setPage('Modulation')
    const rows = lightSceneRows(mainWindow)
    await expect(rows.first()).toBeVisible()
    const defaultSceneCount = await rows.count()
    await mainWindow.getByTitle('Add a new blank light scene').click()
    await expect(rows).toHaveCount(defaultSceneCount + 1)

    // Written where we expect: this test's user-data dir.
    const onDisk = JSON.parse(
      fs.readFileSync(path.join(sandbox.userDataDir, 'app-data', 'app-settings.json'), 'utf8')
    )
    expect(onDisk.autosaveEnabled).toBe(false)
    expect((await invoke(mainWindow, 'get_recent_projects')).length).toBe(1)

    // Quit like a user so the autosave is flushed.
    expect((await quitViaUi()).exited).toBe(true)
    first = { userDataDir: sandbox.userDataDir, defaultSceneCount }
  })

  test('test 2 starts from a clean slate', async ({ mainWindow, sandbox, setPage }) => {
    expect(first, 'test 1 must run first').not.toBeNull()
    expect(sandbox.userDataDir).not.toBe(first!.userDataDir)
    // Test 1 passed, so its sandbox was deleted.
    expect(fs.existsSync(first!.userDataDir)).toBe(false)

    const settings = await invoke(mainWindow, 'get_app_settings')
    expect(settings.autosaveEnabled).toBe(true)
    expect(await invoke(mainWindow, 'get_recent_projects')).toEqual([])
    expect(await mainWindow.evaluate((k) => localStorage.getItem(k), PROBE_KEY)).toBeNull()

    await setPage('Modulation')
    await expect(lightSceneRows(mainWindow)).toHaveCount(first!.defaultSceneCount)
  })
})
