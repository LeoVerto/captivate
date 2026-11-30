/**
 * Builds tools/screenshots/fixtures/demo.cap (+ demo.cfx) from the bundled
 * Captivate fixture library and default light/visual scenes.
 *
 * The project itself is built by test/fixtures/buildDemoProject.ts, which the
 * test suite also uses; this script only writes it to disk.
 *
 * Run: npm run screenshots:demo-project
 */
import fs from 'fs'
import path from 'path'
import { buildDemoProject, REPO_ROOT } from '../test/fixtures/buildDemoProject'

const outDir = path.join(REPO_ROOT, 'tools/screenshots/fixtures')

function main() {
  const { projectSave, fixtureLibrary, fixtureLibraryText } = buildDemoProject({
    savedAt: Date.now(),
  })

  fs.mkdirSync(outDir, { recursive: true })
  const capPath = path.join(outDir, 'demo.cap')
  const cfxPath = path.join(outDir, 'demo.cfx')
  fs.writeFileSync(capPath, JSON.stringify(projectSave, null, 2), 'utf8')
  fs.writeFileSync(cfxPath, fixtureLibraryText, 'utf8')

  const state = projectSave.state
  console.log(`Wrote ${path.relative(REPO_ROOT, capPath)}`)
  console.log(`Wrote ${path.relative(REPO_ROOT, cfxPath)}`)
  console.log(
    `Fixtures: ${state.dmx?.universe.length ?? 0} patched, ${fixtureLibrary.length} types, ${state.light?.ids.length ?? 0} light scenes`
  )
}

main()
