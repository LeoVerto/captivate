/**
 * `npm run test:e2e:headless [-- <playwright args>]`
 *
 * Linux: runs `npm run test:e2e` inside `xvfb-run -a` with a 1920x1080x24
 * virtual screen (xvfb-run's default is 8-bit colour). Other platforms: runs
 * `npm run test:e2e` as is (Electron there needs no X server).
 */
import { spawnSync } from 'node:child_process'

const passThrough = process.argv.slice(2)
const npmArgs = ['run', 'test:e2e', ...(passThrough.length > 0 ? ['--', ...passThrough] : [])]

let command = 'npm'
let args = npmArgs
if (process.platform === 'linux') {
  const probe = spawnSync('xvfb-run', ['--help'], { stdio: 'ignore' })
  if (probe.error) {
    console.error('xvfb-run not found. Install it (Debian/Ubuntu: sudo apt-get install -y xvfb).')
    process.exit(1)
  }
  command = 'xvfb-run'
  args = ['-a', '-s', '-screen 0 1920x1080x24', 'npm', ...npmArgs]
}

const result = spawnSync(command, args, {
  stdio: 'inherit',
  shell: process.platform === 'win32',
})
process.exit(result.status ?? 1)
