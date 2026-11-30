/**
 * `npm run test:e2e` step 1: run `npm run build` only when the bundles in
 * release/app/dist are missing or older than src/ (same check as the
 * Playwright global setup, which fails instead of building).
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { BUILD_STAMP, checkE2ePrerequisites } from './prerequisites'
import { REPO_ROOT } from './paths'

function main(): number {
  try {
    checkE2ePrerequisites()
    console.log('[e2e] build output is up to date')
    return 0
  } catch (err) {
    console.log(String((err as Error).message).split('\n').slice(0, 4).join('\n'))
    console.log('[e2e] running npm run build ...')
  }
  const result = spawnSync('npm', ['run', 'build'], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  })
  if (result.status === 0) {
    fs.writeFileSync(path.join(REPO_ROOT, BUILD_STAMP), `${new Date().toISOString()}\n`)
  }
  return result.status ?? 1
}

process.exit(main())
