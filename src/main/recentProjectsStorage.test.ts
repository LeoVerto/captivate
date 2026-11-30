/**
 * Recent projects (docs/PROJECTS.md "Recent projects"): at most 12 entries,
 * missing files pruned on read, Clear removes the list.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import fs from 'fs'
import path from 'path'
import { app } from 'test/fakes'
import { crashFs } from 'test/helpers/crashFs'
import {
  clearRecentProjects,
  getRecentProjects,
  recordRecentProject,
} from './recentProjectsStorage'
import { RECENT_PROJECTS_MAX } from 'shared/recentProjects'

vi.mock('fs', async (orig) =>
  (await import('test/helpers/crashFs')).makeCrashingFs(await orig<typeof import('fs')>())
)

function storeFile() {
  return path.join(app.getPath('userData'), 'app-data', 'recent-projects.json')
}

/** Create a real project file in a per-test dir. */
function mkProject(name: string) {
  const dir = path.join(app.getPath('userData'), 'projects')
  fs.mkdirSync(dir, { recursive: true })
  const p = path.join(dir, name)
  fs.writeFileSync(p, '{}')
  return p
}

function seedStore(entries: unknown) {
  fs.mkdirSync(path.dirname(storeFile()), { recursive: true })
  fs.writeFileSync(storeFile(), typeof entries === 'string' ? entries : JSON.stringify({ version: 1, entries }))
}

beforeEach(() => {
  crashFs.reset()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-06-01T12:00:00Z'))
})
afterEach(() => vi.useRealTimers())

describe('recordRecentProject', () => {
  it('records a path with a timestamp and returns the list', () => {
    const p = mkProject('a.cap')
    const list = recordRecentProject(p)
    expect(list).toEqual([{ path: p, savedAt: Date.now() }])
  })

  it('puts the most recent first and de-duplicates by path', () => {
    const a = mkProject('a.cap')
    const b = mkProject('b.cap')
    recordRecentProject(a)
    vi.advanceTimersByTime(1000)
    recordRecentProject(b)
    vi.advanceTimersByTime(1000)
    const list = recordRecentProject(a)
    expect(list.map((e) => e.path)).toEqual([a, b])
    expect(list[0]!.savedAt).toBeGreaterThan(list[1]!.savedAt)
  })

  it('normalises paths (trim, ..) before comparing', () => {
    const a = mkProject('a.cap')
    recordRecentProject(a)
    const list = recordRecentProject(`  ${path.dirname(a)}/../projects/a.cap  `)
    expect(list).toHaveLength(1)
    expect(list[0]!.path).toBe(a)
  })

  // path.normalize('') === '.', so the `normalized.length === 0` guard never
  // fires: a blank path is stored as "." (the cwd exists, so it is never pruned).
  it.fails('BUG-U2-06: ignores a blank path', () => {
    const a = mkProject('a.cap')
    recordRecentProject(a)
    expect(recordRecentProject('   ')).toHaveLength(1)
  })

  it('keeps at most 12 entries, dropping the oldest', () => {
    const paths: string[] = []
    for (let i = 0; i < RECENT_PROJECTS_MAX + 5; i++) {
      const p = mkProject(`p${i}.cap`)
      paths.push(p)
      vi.advanceTimersByTime(1000)
      recordRecentProject(p)
    }
    const list = getRecentProjects()
    expect(list).toHaveLength(RECENT_PROJECTS_MAX)
    expect(list[0]!.path).toBe(paths[paths.length - 1])
    expect(list.map((e) => e.path)).not.toContain(paths[0])
    const onDisk = JSON.parse(fs.readFileSync(storeFile(), 'utf8'))
    expect(onDisk.entries).toHaveLength(RECENT_PROJECTS_MAX)
  })

  it('a recorded path that does not exist is pruned immediately', () => {
    expect(recordRecentProject(path.join(app.getPath('userData'), 'nope.cap'))).toEqual([])
  })
})

describe('getRecentProjects', () => {
  it('returns [] when there is no file and does not create one', () => {
    expect(getRecentProjects()).toEqual([])
    expect(fs.existsSync(storeFile())).toBe(false)
  })

  it('prunes missing files from the result and rewrites the store', () => {
    const a = mkProject('a.cap')
    const b = mkProject('b.cap')
    recordRecentProject(a)
    vi.advanceTimersByTime(10)
    recordRecentProject(b)
    fs.unlinkSync(a)
    expect(getRecentProjects().map((e) => e.path)).toEqual([b])
    expect(JSON.parse(fs.readFileSync(storeFile(), 'utf8')).entries.map((e: any) => e.path)).toEqual([b])
  })

  it('sorts newest first regardless of stored order', () => {
    const a = mkProject('a.cap')
    const b = mkProject('b.cap')
    seedStore([
      { path: a, savedAt: 1 },
      { path: b, savedAt: 2 },
    ])
    expect(getRecentProjects().map((e) => e.path)).toEqual([b, a])
  })

  it('does not rewrite the file when nothing changed (no churn)', () => {
    const a = mkProject('a.cap')
    const b = mkProject('b.cap')
    seedStore([
      { path: b, savedAt: 2 },
      { path: a, savedAt: 1 },
    ])
    const before = fs.statSync(storeFile()).mtimeMs
    const text = fs.readFileSync(storeFile(), 'utf8')
    for (let i = 0; i < 5; i++) getRecentProjects()
    expect(fs.readFileSync(storeFile(), 'utf8')).toBe(text)
    expect(fs.statSync(storeFile()).mtimeMs).toBe(before)
  })

  it('rewrites at most once when the stored order is unsorted, then settles', () => {
    const a = mkProject('a.cap')
    const b = mkProject('b.cap')
    seedStore([
      { path: a, savedAt: 1 },
      { path: b, savedAt: 2 },
    ])
    getRecentProjects()
    const settled = fs.readFileSync(storeFile(), 'utf8')
    getRecentProjects()
    expect(fs.readFileSync(storeFile(), 'utf8')).toBe(settled)
  })

  it('filters malformed entries', () => {
    const a = mkProject('a.cap')
    seedStore([
      { path: a, savedAt: 5 },
      { path: '', savedAt: 1 },
      { path: 7, savedAt: 1 },
      { path: a },
      null,
      'str',
    ])
    expect(getRecentProjects()).toEqual([{ path: a, savedAt: 5 }])
  })

  it.each([
    ['garbage', 'not json'],
    ['truncated', '{"version":1,"entries":[{"path":"/a'],
    ['no entries array', '{"version":1}'],
    ['entries not an array', '{"entries":5}'],
  ])('%s: returns [] without throwing', (_n, content) => {
    seedStore(content)
    expect(getRecentProjects()).toEqual([])
  })

  // A project on a network share / USB stick that is merely offline at the
  // time of the read is dropped from the stored list for good.
  it('permanently forgets an entry whose file is temporarily missing', () => {
    const a = mkProject('a.cap')
    recordRecentProject(a)
    const moved = `${a}.offline`
    fs.renameSync(a, moved)
    getRecentProjects()
    fs.renameSync(moved, a)
    expect(getRecentProjects()).toEqual([])
  })

  it('clearRecentProjects empties the stored list', () => {
    recordRecentProject(mkProject('a.cap'))
    expect(clearRecentProjects()).toEqual([])
    expect(getRecentProjects()).toEqual([])
    expect(JSON.parse(fs.readFileSync(storeFile(), 'utf8'))).toEqual({ version: 1, entries: [] })
  })
})

describe('corrupt store and data loss', () => {
  it('recording after a corrupt read replaces the unreadable file (history is lost)', () => {
    const a = mkProject('a.cap')
    seedStore('{"version":1,"entries":[{"path":"/old/show.cap"')
    recordRecentProject(a)
    expect(getRecentProjects().map((e) => e.path)).toEqual([a])
  })

  it.fails('BUG-D3: a crash mid-write leaves the previous recent-projects file intact', () => {
    const a = mkProject('a.cap')
    const b = mkProject('b.cap')
    recordRecentProject(a)
    crashFs.armNextWrite({ file: 'recent-projects.json', keepFraction: 0.4 })
    try {
      recordRecentProject(b)
    } catch {
      // process died mid write
    }
    expect(getRecentProjects().map((e) => e.path)).toContain(a)
  })
})
