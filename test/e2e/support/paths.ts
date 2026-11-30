import path from 'node:path'

/** Repository root (this file lives in test/e2e/support/). */
export const REPO_ROOT = path.resolve(__dirname, '..', '..', '..')

/** Everything the E2E run writes goes below here (gitignored via `.tmp-*`). */
export const E2E_TMP_ROOT = path.join(REPO_ROOT, '.tmp-e2e')

/** Playwright output: traces, videos, screenshots, attachments. */
export const E2E_RESULTS_DIR = path.join(E2E_TMP_ROOT, 'results')

/** Per-test sandboxes (user data, project copies, logs). */
export const E2E_RUNS_DIR = path.join(E2E_TMP_ROOT, 'runs')

export const MAIN_PRELOAD = path.join(REPO_ROOT, 'test', 'e2e', 'support', 'main-preload.cjs')

export const DEMO_PROJECT = path.join(REPO_ROOT, 'tools', 'screenshots', 'fixtures', 'demo.cap')

export function electronExecutable(): string {
  const dist = path.join(REPO_ROOT, 'node_modules', 'electron', 'dist')
  if (process.platform === 'win32') return path.join(dist, 'electron.exe')
  if (process.platform === 'darwin') {
    return path.join(dist, 'Electron.app', 'Contents', 'MacOS', 'Electron')
  }
  return path.join(dist, 'electron')
}
