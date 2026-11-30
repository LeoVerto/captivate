/**
 * Simulate a crash / power loss in the middle of a file write.
 *
 * Use from a test file with `vi.mock` so the production module under test sees
 * the wrapped `fs`:
 *
 *   vi.mock('fs', async (orig) =>
 *     (await import('test/helpers/crashFs')).makeCrashingFs(await orig<typeof import('fs')>()))
 *   vi.mock('fs/promises', async () =>
 *     (await import('test/helpers/crashFs')).makeCrashingFsPromises())
 *
 *   crashFs.armNextWrite({ file: 'app-settings.json', keepFraction: 0.5 })
 *   // the next write to a file with that basename keeps half the bytes, then throws EIO
 *
 * The write goes to whatever path the production code passed: an in-place
 * write truncates the real file (what a power loss does), whereas a
 * temp-file + rename write only damages the temp file.
 */
import { createRequire } from 'node:module'

// Load the genuine fs through require so a `vi.mock('fs')` in the test file
// cannot hand this helper its own mock back.
const realFs = createRequire(__filename)('fs') as typeof import('fs')

export interface CrashPlan {
  /** Fraction of the data that reaches disk before the "crash" (0..1). */
  keepFraction: number
  /**
   * Exact BASENAME of the file whose write crashes (e.g. 'app-settings.json').
   * Writes to any other file (a `.tmp`, a `.bak`) pass through, so only code
   * that writes the real file in place is hit; temp-file + rename is not.
   */
  file: string
}

let armed: CrashPlan | null = null
let crashCount = 0

export const crashFs = {
  armNextWrite(plan: Pick<CrashPlan, 'file'> & Partial<CrashPlan>) {
    armed = { keepFraction: plan.keepFraction ?? 0.5, file: plan.file }
  },
  disarm() {
    armed = null
  },
  /** How many simulated crashes have fired since the last `reset()`. */
  get crashes() {
    return crashCount
  },
  reset() {
    armed = null
    crashCount = 0
  },
}

function takePlan(file: unknown): CrashPlan | null {
  if (armed === null) return null
  if (String(file).split(/[/\\]/).pop() !== armed.file) return null
  const plan = armed
  armed = null
  crashCount += 1
  return plan
}

function crashError() {
  const err = new Error('EIO: simulated crash during write') as NodeJS.ErrnoException
  err.code = 'EIO'
  return err
}

function partial(data: unknown, fraction: number): string | Buffer {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')
  return buf.subarray(0, Math.floor(buf.length * fraction))
}

type WriteFileSync = typeof realFs.writeFileSync
type WriteFileAsync = typeof realFs.promises.writeFile

export function makeCrashingFs(actual: typeof realFs) {
  const writeFileSync = ((file: any, data: any, options?: any) => {
    const plan = takePlan(file)
    if (plan === null) return actual.writeFileSync(file, data, options)
    actual.writeFileSync(file, partial(data, plan.keepFraction) as any, options)
    throw crashError()
  }) as WriteFileSync
  const writeFile = (async (file: any, data: any, options?: any) => {
    const plan = takePlan(file)
    if (plan === null) return actual.promises.writeFile(file, data, options)
    await actual.promises.writeFile(file, partial(data, plan.keepFraction) as any, options)
    throw crashError()
  }) as WriteFileAsync
  const promises = { ...actual.promises, writeFile }
  const merged = { ...actual, writeFileSync, promises }
  return { ...merged, default: merged }
}

export function makeCrashingFsPromises() {
  const actual = realFs.promises
  const writeFile = (async (file: any, data: any, options?: any) => {
    const plan = takePlan(file)
    if (plan === null) return actual.writeFile(file, data, options)
    await actual.writeFile(file, partial(data, plan.keepFraction) as any, options)
    throw crashError()
  }) as WriteFileAsync
  const merged = { ...actual, writeFile }
  return { ...merged, default: merged }
}
