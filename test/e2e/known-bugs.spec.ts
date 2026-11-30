/**
 * Expected failures for bugs the E2E harness found (docs/testing/findings/E0.md).
 * Each passes while its bug exists. When a bug is fixed, the test fails and
 * must be flipped to a plain `test` (and any KNOWN_CONSOLE_ERRORS entry removed).
 */
import fs from 'node:fs'
import { test, expect, knownBug } from './fixtures'
import { DEMO_PROJECT } from './support/paths'

const noAlsaSequencer = process.platform === 'linux' && !fs.existsSync('/dev/snd/seq')

test.describe('BUG-E0-01 (MIDI without an ALSA sequencer)', { tag: '@pr' }, () => {
  // Without the harness's MIDI fallback the app hits RtMidi directly.
  test.use({ midiFallback: false })

  test('BUG-E0-01: the app starts when RtMidi cannot initialise (no /dev/snd/seq)', async ({ app }) => {
    test.skip(!noAlsaSequencer, 'needs a Linux host without an ALSA sequencer (CI runners, containers)')
    knownBug('BUG-E0-01', 'RtMidi throws at module scope, no window opens', /Timeout \d+ms exceeded|waiting for event "window"/)
    // Today the main process throws "Failed to initialise RtMidi" while
    // importing midiConnection.ts (`new Input()` at module scope) and never
    // opens a window.
    const win = await app.firstWindow({ timeout: 20_000 })
    await win.waitForFunction(() => (window as any).__captivateScreenshot?.ready === true, null, {
      timeout: 20_000,
    })
  })
})

test('BUG-E0-02: the preload lets the renderer subscribe to pro_dj_link_update', { tag: '@pr' }, async ({
  mainWindow,
  consoleErrors,
}) => {
  knownBug('BUG-E0-02', 'pro_dj_link_update is not in the preload allow-list', /invalid channel: pro_dj_link_update/)
  await expect(mainWindow.getByTitle(/Blackout all output/)).toBeVisible()
  expect(
    consoleErrors.rendererErrors().map((e) => e.text).filter((t) => /invalid channel/.test(t))
  ).toEqual([])
})

test('BUG-E0-03: the committed demo.cap patches the fixtures its README lists', { tag: '@pr' }, async ({
  copyProject,
  loadProject,
}) => {
  knownBug('BUG-E0-03', 'demo.cap patches no fixtures', /patched fixtures after load[\s\S]*Received:\s+0/)
  const applied = await loadProject(await copyProject(DEMO_PROJECT))
  const after = applied.data?.after as { universeFixtures: number; fixtureTypes: number }
  // README: washes, dimmer RGB, LED bar, cyc, 3 movers, fog; buildDemoProject() patches 9.
  // Today: 0 patched fixtures, 2 fixture types.
  expect(after.universeFixtures, 'patched fixtures after load').toBeGreaterThanOrEqual(9)
})

test('BUG-E0-04: loading a project with focus-channel fixtures logs no useOutputParam error', { tag: '@pr' }, async ({
  mainWindow,
  generateDemoProject,
  loadProject,
  consoleErrors,
}) => {
  knownBug('BUG-E0-04', 'useOutputParam logs for focus right after a load', /useOutputParam called on undefined output param focus/)
  await loadProject(await generateDemoProject())
  // The renderer re-renders with the new param list before main's realtime
  // state carries `focus`; give it a few realtime ticks either way.
  await mainWindow.waitForTimeout(1_500)
  expect(
    consoleErrors.rendererErrors().map((e) => e.text).filter((t) => /useOutputParam/.test(t))
  ).toEqual([])
})
