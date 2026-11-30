/**
 * Reader for Captivate's unified verbose log
 * (`<userData>/logs/captivate-verbose.ndjson`, see docs/DEBUG_TELEMETRY.md).
 * Lines are appended asynchronously by the main process, so assertions should
 * poll with `waitForTelemetry` rather than read once.
 */
import fs from 'node:fs'
import path from 'node:path'

export const VERBOSE_LOG_NAME = 'captivate-verbose.ndjson'

export interface TelemetryRecord {
  kind: 'session_start' | 'diagnostic' | 'mark' | 'telemetry_snapshot' | string
  receivedAtMs: number
  isoTime: string
  sessionId: string
  source?: string
  /** diagnostic */
  area?: string
  /** diagnostic: event name, e.g. `project_load_apply_complete`, `autosave_write` */
  event?: string
  level?: 'info' | 'warn' | 'error' | string
  message?: string
  data?: Record<string, unknown> & { phase?: string }
  /** mark */
  subsystem?: string
  metric?: string
  type?: string
  [key: string]: unknown
}

export type TelemetryPredicate = (record: TelemetryRecord) => boolean

/** Matches a diagnostic or mark by event / metric / data.phase name. */
export function telemetryNamed(name: string): TelemetryPredicate {
  return (r) => r.event === name || r.metric === name || r.data?.phase === name
}

/** Parse every line of the verbose log in `logsDir` (oldest rotation first). Bad lines are skipped. */
export function readTelemetryFrom(logsDir: string): TelemetryRecord[] {
  const base = path.join(logsDir, VERBOSE_LOG_NAME)
  const files = [`${base}.3`, `${base}.2`, `${base}.1`, base].filter((f) => fs.existsSync(f))
  const out: TelemetryRecord[] = []
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8')
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      try {
        out.push(JSON.parse(line) as TelemetryRecord)
      } catch {
        // a partially written last line; ignore
      }
    }
  }
  return out
}

export async function waitForTelemetryIn(
  logsDir: string,
  predicate: TelemetryPredicate,
  options: { timeoutMs?: number; since?: number } = {}
): Promise<TelemetryRecord> {
  const timeoutMs = options.timeoutMs ?? 10_000
  const since = options.since ?? 0
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const hit = readTelemetryFrom(logsDir).find(
      (r) => (r.receivedAtMs ?? 0) >= since && predicate(r)
    )
    if (hit) return hit
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for a telemetry record in ${logsDir}`)
    }
    await new Promise((r) => setTimeout(r, 100))
  }
}
