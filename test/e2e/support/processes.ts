/**
 * Process hygiene for E2E teardown: no Electron (or Chromium helper) process
 * may survive its test.
 *
 * Playwright spawns Electron detached, so the main process leads its own
 * process group, and `kill(-pid)` reaches the zygote, GPU, utility and
 * renderer children too. As a last resort we also scan /proc for anything
 * whose command line mentions the test's private user-data dir (Chromium
 * passes `--user-data-dir` down to its helpers).
 */
import { spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export function isAlive(pid: number | undefined): boolean {
  if (!pid) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export function hasExited(proc: ChildProcess): boolean {
  return proc.exitCode !== null || proc.signalCode !== null
}

/** Resolves true once `proc` has exited, false on timeout. */
export function waitForExit(proc: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (hasExited(proc)) return Promise.resolve(true)
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      proc.off('exit', onExit)
      resolve(hasExited(proc))
    }, timeoutMs)
    const onExit = () => {
      clearTimeout(timer)
      resolve(true)
    }
    proc.once('exit', onExit)
  })
}

/** SIGKILL the process group led by `pid` (and `pid` itself). */
export function killProcessGroup(pid: number | undefined): void {
  if (!pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' })
    return
  }
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 'SIGKILL')
    } catch {
      // already gone
    }
  }
}

/** Linux only: pids whose command line contains `needle` (never our own process). */
export function pidsWithCommandLineContaining(needle: string): number[] {
  if (process.platform !== 'linux') return []
  const out: number[] = []
  let entries: string[] = []
  try {
    entries = fs.readdirSync('/proc')
  } catch {
    return out
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue
    const pid = Number(entry)
    if (pid === process.pid) continue
    try {
      const cmdline = fs.readFileSync(`/proc/${entry}/cmdline`, 'utf8').replace(/\0/g, ' ')
      if (cmdline.includes(needle)) out.push(pid)
    } catch {
      // exited meanwhile, or not ours
    }
  }
  return out
}

/** SIGKILL every process mentioning `needle`; returns the pids that were still alive. */
export function killStragglers(needle: string): number[] {
  const pids = pidsWithCommandLineContaining(needle)
  for (const pid of pids) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // gone
    }
  }
  return pids
}

/**
 * Chromium's single-instance lock puts its socket in a temp dir
 * (`$TMPDIR/scoped_dir*`) and symlinks it as `<userData>/SingletonSocket`.
 * A graceful exit removes it; a SIGKILL leaves it behind. Remove it.
 */
export function removeSingletonSocketDir(userDataDir: string): void {
  const link = path.join(userDataDir, 'SingletonSocket')
  let target: string
  try {
    target = fs.readlinkSync(link)
  } catch {
    return
  }
  const dir = path.dirname(target)
  if (!/scoped_dir|\.org\.chromium\./.test(path.basename(dir))) return
  try {
    fs.rmSync(dir, { recursive: true, force: true })
  } catch {
    // best effort
  }
}
