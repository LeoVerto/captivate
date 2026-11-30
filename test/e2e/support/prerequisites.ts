/**
 * Fail fast, with an actionable message, when the app has not been built or
 * the build is older than the sources. The E2E suite runs the production
 * bundles in release/app/dist (what `npm run build` writes); it never builds
 * them itself, because a webpack build inside a test timeout is slow and
 * hides build errors behind test failures.
 *
 * Set CAPTIVATE_E2E_SKIP_STALE_CHECK=1 to skip only the staleness check
 * (e.g. when you deliberately test an older bundle).
 */
import fs from 'node:fs'
import path from 'node:path'
import { REPO_ROOT, electronExecutable } from './paths'

/**
 * Touched by ensure-build.ts after a successful `npm run build`. Needed because
 * a build after a content-neutral edit (checkout, touch) rewrites no bundle.
 */
export const BUILD_STAMP = 'release/app/dist/.e2e-build-stamp'

const REQUIRED_OUTPUTS = [
  'release/app/dist/main/main.js',
  'release/app/dist/main/preload.js',
  'release/app/dist/renderer/index.html',
  'release/app/dist/renderer/renderer.js',
]

/** Sources whose changes require a rebuild (tests and type stubs excluded). */
const SOURCE_DIRS = ['src/main', 'src/renderer', 'src/shared', 'src/math', 'src/visualizer']
const SOURCE_EXT = /\.(tsx?|jsx?|frag|vert|css|scss|html)$/
const IGNORED = /(\.test\.tsx?$|\.d\.ts$|[\\/]node_modules[\\/]|[\\/]__snapshots__[\\/])/

function newestSource(dir: string): { file: string; mtimeMs: number } | null {
  let newest: { file: string; mtimeMs: number } | null = null
  const stack = [dir]
  while (stack.length > 0) {
    const current = stack.pop()!
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(current, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') stack.push(full)
        continue
      }
      if (!entry.isFile() || !SOURCE_EXT.test(entry.name) || IGNORED.test(full)) continue
      const { mtimeMs } = fs.statSync(full)
      if (newest === null || mtimeMs > newest.mtimeMs) newest = { file: full, mtimeMs }
    }
  }
  return newest
}

export function checkE2ePrerequisites(): void {
  const problems: string[] = []

  const electron = electronExecutable()
  if (!fs.existsSync(electron)) {
    problems.push(`Electron binary missing: ${path.relative(REPO_ROOT, electron)} (run npm install)`)
  }

  const missing = REQUIRED_OUTPUTS.filter((rel) => !fs.existsSync(path.join(REPO_ROOT, rel)))
  if (missing.length > 0) {
    problems.push(`Build output missing: ${missing.join(', ')}`)
  }

  if (missing.length === 0 && process.env.CAPTIVATE_E2E_SKIP_STALE_CHECK !== '1') {
    // Newest, not oldest: webpack 5 does not rewrite outputs whose content is
    // unchanged (output.compareBeforeEmit), so after a content-neutral edit
    // some bundles keep their old mtime even though the build ran. Any source
    // edited after the last `npm run build` is still caught; a partial build
    // (`npm run build:main` after a renderer edit) is not.
    const stamp = path.join(REPO_ROOT, BUILD_STAMP)
    const lastBuild = Math.max(
      ...REQUIRED_OUTPUTS.map((rel) => fs.statSync(path.join(REPO_ROOT, rel)).mtimeMs),
      fs.existsSync(stamp) ? fs.statSync(stamp).mtimeMs : 0
    )
    let newest: { file: string; mtimeMs: number } | null = null
    for (const dir of SOURCE_DIRS) {
      const candidate = newestSource(path.join(REPO_ROOT, dir))
      if (candidate && (newest === null || candidate.mtimeMs > newest.mtimeMs)) newest = candidate
    }
    if (newest && newest.mtimeMs > lastBuild) {
      problems.push(
        `Build output is stale: ${path.relative(REPO_ROOT, newest.file)} changed after the last build ` +
          `(${new Date(newest.mtimeMs).toISOString()} > ${new Date(lastBuild).toISOString()}). ` +
          'Set CAPTIVATE_E2E_SKIP_STALE_CHECK=1 to run anyway.'
      )
    }
  }

  if (problems.length > 0) {
    throw new Error(
      ['Captivate E2E prerequisites not met:', ...problems.map((p) => `  - ${p}`), '', 'Run `npm run build` first (or `npm run test:e2e`, which builds when needed).'].join('\n')
    )
  }
}
