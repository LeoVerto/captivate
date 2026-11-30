/**
 * Committed golden project files.
 *
 *   - Current format (schema 'captivate.project', version 7):
 *       tools/screenshots/fixtures/demo.cap  (+ sibling demo.cfx fixture library)
 *     Regenerate with `npm run screenshots:demo-project` (uses buildDemoProject).
 *   - Legacy Captivate 1 saves (`*.captivate`, no schema/version envelope),
 *     which the app must REJECT ("Legacy save format detected ..."):
 *       saves/*.captivate
 *
 * Treat these as read-only inputs. Tests that mutate must copy to a tmpdir
 * (e.g. `app.getPath('userData')` from the electron fake).
 */
import fs from 'fs'
import path from 'path'

const REPO_ROOT = path.resolve(__dirname, '..', '..')

export const GOLDEN_DEMO_CAP = path.join(REPO_ROOT, 'tools/screenshots/fixtures/demo.cap')
export const GOLDEN_DEMO_CFX = path.join(REPO_ROOT, 'tools/screenshots/fixtures/demo.cfx')
export const LEGACY_SAVES_DIR = path.join(REPO_ROOT, 'saves')

/** Raw text of the golden demo project and library. */
export function readGoldenDemo(): { capText: string; cfxText: string } {
  return {
    capText: fs.readFileSync(GOLDEN_DEMO_CAP, 'utf8'),
    cfxText: fs.readFileSync(GOLDEN_DEMO_CFX, 'utf8'),
  }
}

/** Absolute paths of every legacy `.captivate` save, sorted. */
export function legacySavePaths(): string[] {
  return fs
    .readdirSync(LEGACY_SAVES_DIR)
    .filter((f) => f.endsWith('.captivate'))
    .sort()
    .map((f) => path.join(LEGACY_SAVES_DIR, f))
}
