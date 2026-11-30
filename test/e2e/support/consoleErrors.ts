/**
 * Per-test collection of renderer console output, renderer uncaught errors
 * and main-process output, plus the "no unexpected console errors" assertion.
 */
import fs from 'node:fs'
import { expect } from 'playwright/test'

export interface ConsoleEntry {
  source: 'renderer' | 'main'
  /** console message type (`error`, `warning`, ...) or `pageerror` for uncaught renderer errors. */
  type: string
  text: string
  /** Renderer window URL (main window or `?page=...` detached window). */
  url?: string
  atMs: number
}

/**
 * Console errors the app is known to emit today, each tied to a bug ID. The
 * default assertion ignores these so smoke tests stay green; a dedicated
 * `test.fail('BUG-…')` asserts each one is gone. When a bug is fixed, delete
 * its entry here and flip its test.
 */
export const KNOWN_CONSOLE_ERRORS: ReadonlyArray<{ bug: string; pattern: RegExp }> = [
  {
    bug: 'BUG-E0-02',
    pattern: /Tried to recieve ipc through an invalid channel: pro_dj_link_update/,
  },
  {
    bug: 'BUG-E0-04',
    pattern: /useOutputParam called on undefined output param focus\b/,
  },
]

/** Main-process lines that mean the process hit an uncaught error. */
const MAIN_UNCAUGHT = /Uncaught Exception|A JavaScript error occurred in the main process|Unhandled ?Promise ?Rejection|unhandledRejection/i

export class ConsoleCollector {
  readonly entries: ConsoleEntry[] = []

  constructor(private readonly logFile: string) {}

  add(entry: Omit<ConsoleEntry, 'atMs'>): void {
    const full = { ...entry, atMs: Date.now() }
    this.entries.push(full)
    try {
      fs.appendFileSync(
        this.logFile,
        `${new Date(full.atMs).toISOString()} [${full.source}:${full.type}]${full.url ? ` <${full.url}>` : ''} ${full.text}\n`
      )
    } catch {
      // the run dir may already be gone during teardown
    }
  }

  /** Renderer `console.error` calls and uncaught renderer errors. */
  rendererErrors(): ConsoleEntry[] {
    return this.entries.filter(
      (e) => e.source === 'renderer' && (e.type === 'error' || e.type === 'pageerror')
    )
  }

  /** Uncaught errors anywhere: renderer `pageerror`s and main-process uncaught exceptions. */
  uncaughtErrors(mainLog = ''): ConsoleEntry[] {
    const renderer = this.entries.filter((e) => e.type === 'pageerror')
    const main = mainLog
      .split('\n')
      .filter((line) => MAIN_UNCAUGHT.test(line))
      .map((text) => ({ source: 'main' as const, type: 'uncaught', text, atMs: 0 }))
    return [...renderer, ...main]
  }

  /**
   * Renderer errors that are neither in KNOWN_CONSOLE_ERRORS nor matched by
   * `allow`. Pass `includeKnown: true` to get known-bug errors too.
   */
  unexpectedErrors(options: { allow?: RegExp[]; includeKnown?: boolean } = {}): ConsoleEntry[] {
    const allow = [
      ...(options.allow ?? []),
      ...(options.includeKnown ? [] : KNOWN_CONSOLE_ERRORS.map((k) => k.pattern)),
    ]
    return this.rendererErrors().filter((e) => !allow.some((re) => re.test(e.text)))
  }

  /** Assert that the renderer logged no unexpected errors (see `unexpectedErrors`). */
  expectNone(options: { allow?: RegExp[]; includeKnown?: boolean } = {}): void {
    const unexpected = this.unexpectedErrors(options)
    expect(
      unexpected.map((e) => `[${e.type}] ${e.text}`),
      'renderer console errors (add an `allow` pattern only for errors the test provokes on purpose)'
    ).toEqual([])
  }
}
