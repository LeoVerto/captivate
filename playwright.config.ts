/**
 * Playwright config for Captivate's Electron E2E tests (test/e2e/**). Vitest
 * never loads these files; see vitest.config.mts for unit/integration.
 *
 * Prerequisite: `npm run build` (checked in global setup). On Linux without a
 * display, run under xvfb: `npm run test:e2e:headless`. Full guide:
 * docs/testing/E2E.md.
 */
import { defineConfig } from 'playwright/test'

const isCI = !!process.env.CI

export default defineConfig({
  testDir: 'test/e2e',
  testMatch: '**/*.spec.ts',
  outputDir: '.tmp-e2e/results',
  globalSetup: './test/e2e/support/global-setup.ts',

  // Every test launches its own Electron app; keep the machine calm.
  workers: Number(process.env.CAPTIVATE_E2E_WORKERS || 1),
  fullyParallel: false,
  // With failOnFlakyTests a retry cannot rescue anything: a test that only
  // passes on retry still fails the run. The CI retry only labels a failure
  // as a flake (diagnostic). The E1 specs (data-safety, live-resilience,
  // safety) use 0.
  retries: isCI ? 1 : 0,
  failOnFlakyTests: isCI,
  forbidOnly: isCI,

  // The first launch on a cold disk (Electron + 30 MB renderer bundle) can be slow.
  timeout: 120_000,
  expect: { timeout: 10_000 },

  reporter: [
    ['list'],
    ['html', { outputFolder: '.tmp-e2e/report', open: 'never' }],
    ...(isCI ? ([['github']] as const) : []),
  ],

  use: {
    // test/e2e/fixtures.ts honours `trace` for the Electron context too
    // (electron-trace.zip: actions, DOM snapshots, screenshots).
    trace: 'retain-on-failure',
    // Electron's recordVideo stalls the renderer's boot, so the fixtures never
    // record video; use the trace's screenshots instead.
    video: 'off',
    actionTimeout: 15_000,
  },
})
