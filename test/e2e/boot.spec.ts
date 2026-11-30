import fs from 'node:fs'
import { test, expect } from './fixtures'

/** Quit (window close → "Stop!" → autosave flush → app quit) must finish within this. */
const QUIT_BUDGET_MS = 10_000

test.describe('boot', { tag: '@pr' }, () => {
  test('starts, shows a ready main window and quits cleanly', async ({
    app,
    mainWindow,
    consoleErrors,
    sandbox,
    readTelemetry,
    quitViaUi,
  }) => {
    await expect(mainWindow).toHaveTitle(/Captivate/)
    // The main menu bar rendered (BLACKOUT lives there on every page).
    await expect(mainWindow.getByTitle('Blackout all output (MIDI-assignable)')).toBeVisible()

    // Main process is up and isolated to the test's user-data dir.
    const paths = await app.evaluate(({ app: electronApp }) => ({
      userData: electronApp.getPath('userData'),
      logs: electronApp.getPath('logs'),
    }))
    expect(paths.userData).toBe(sandbox.userDataDir)
    expect(paths.logs).toBe(sandbox.logsDir)

    // Telemetry session started; the GPU policy came from the seeded setting.
    const records = readTelemetry()
    expect(records.some((r) => r.kind === 'session_start')).toBe(true)
    expect(
      records.find((r) => r.event === 'gpu-acceleration-flags')?.data,
      'gpu-acceleration-flags diagnostic'
    ).toMatchObject({ mode: 'off' })

    consoleErrors.expectNone()

    const quit = await quitViaUi()
    test.info().annotations.push({ type: 'quit-ms', description: String(quit.durationMs) })
    expect(quit.exited, `app still running ${quit.durationMs}ms after "Stop!"`).toBe(true)
    expect(quit.durationMs).toBeLessThan(QUIT_BUDGET_MS)

    const mainLog = fs.readFileSync(sandbox.mainLogFile, 'utf8')
    expect(consoleErrors.uncaughtErrors(mainLog).map((e) => e.text)).toEqual([])
    expect(
      readTelemetry().filter((r) => /uncaught|unhandled/i.test(`${r.event ?? ''} ${r.metric ?? ''}`)),
      'uncaught-error telemetry'
    ).toEqual([])
  })
})
