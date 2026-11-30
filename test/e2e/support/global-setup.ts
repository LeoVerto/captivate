import fs from 'node:fs'
import { checkE2ePrerequisites } from './prerequisites'
import { E2E_RUNS_DIR } from './paths'
import { killStragglers } from './processes'

export default function globalSetup(): void {
  checkE2ePrerequisites()

  // An aborted earlier run (Ctrl+C, crashed runner) can leave Electron
  // processes behind. They all carry --user-data-dir=<this checkout>/.tmp-e2e/runs/...,
  // so this only ever touches processes started by this checkout's E2E runs.
  const killed = killStragglers(E2E_RUNS_DIR)
  if (killed.length > 0) {
    console.warn(`[e2e] killed ${killed.length} stray Electron process(es) from an earlier run`)
  }

  // Sandboxes from earlier runs (kept because those tests failed).
  fs.rmSync(E2E_RUNS_DIR, { recursive: true, force: true })
  fs.mkdirSync(E2E_RUNS_DIR, { recursive: true })
}
