/**
 * Loaders and helpers for the fixture-import corpus in
 * `test/fixtures/fixture-import/` (see the README there for provenance).
 */
import fs from 'fs'
import path from 'path'
import type { FixtureChannel, FixtureType } from '../../src/shared/dmxFixtures'

const CORPUS_ROOT = path.resolve(__dirname, 'fixture-import')

export function oflCorpusPath(file: string): string {
  return path.join(CORPUS_ROOT, 'ofl', file)
}

export function qlcCorpusPath(file: string): string {
  return path.join(CORPUS_ROOT, 'qlc', file)
}

/** Raw text of a corpus OFL fixture (`ofl/<file>`). */
export function readOflCorpus(file: string): string {
  return fs.readFileSync(oflCorpusPath(file), 'utf8')
}

/** Raw text of a corpus QLC+ fixture (`qlc/<file>`). */
export function readQlcCorpus(file: string): string {
  return fs.readFileSync(qlcCorpusPath(file), 'utf8')
}

export function oflCorpusFiles(): string[] {
  return fs.readdirSync(path.join(CORPUS_ROOT, 'ofl')).filter((f) => f.endsWith('.json')).sort()
}

export function qlcCorpusFiles(): string[] {
  return fs.readdirSync(path.join(CORPUS_ROOT, 'qlc')).filter((f) => f.endsWith('.qxf')).sort()
}

/** Compact human-readable label for a channel, for assertions like `toEqual([...])`. */
export function channelLabel(ch: FixtureChannel): string {
  switch (ch.type) {
    case 'axis':
      return `${ch.dir === 'x' ? 'pan' : 'tilt'}${ch.isFine ? '-fine' : ''}`
    case 'color':
      return `color:${ch.color.kind ?? 'color'}:${ch.color.hue}:${ch.color.saturation}`
    case 'custom':
      return `custom:${ch.name}`
    default:
      return ch.type
  }
}

export function channelLabels(fixture: FixtureType): string[] {
  return fixture.channels.map(channelLabel)
}

/** Find the imported mode whose name ends with `(<mode>)`, or the only fixture. */
export function modeByName(fixtures: FixtureType[], mode: string): FixtureType {
  const hit =
    fixtures.length === 1
      ? fixtures[0]
      : fixtures.find((f) => f.name.endsWith(`(${mode})`))
  if (hit === undefined) {
    throw new Error(`No imported mode "${mode}" in ${fixtures.map((f) => f.name).join(', ')}`)
  }
  return hit
}

const KNOWN_CHANNEL_TYPES = new Set([
  'master',
  'color',
  'colorMap',
  'goboMap',
  'focus',
  'prismMap',
  'strobe',
  'fxtrTrigger',
  'fxtrLevel',
  'axis',
  'custom',
  'split',
])

function dmxProblem(label: string, value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return `${label} is not finite (${String(value)})`
  }
  if (value < 0 || value > 255) return `${label} out of DMX range (${value})`
  return null
}

function unitProblem(label: string, value: unknown): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return `${label} is not finite (${String(value)})`
  }
  if (value < 0 || value > 1) return `${label} outside 0..1 (${value})`
  return null
}

/**
 * Every reason an imported channel could produce NaN / out-of-range DMX
 * downstream. An empty array means the channel is sane.
 */
export function channelProblems(ch: FixtureChannel): string[] {
  const out: string[] = []
  const push = (p: string | null) => {
    if (p !== null) out.push(p)
  }
  const c = ch as unknown as Record<string, unknown> & { type: string }
  if (!KNOWN_CHANNEL_TYPES.has(c.type)) {
    return [`unknown channel type ${String(c.type)}`]
  }
  switch (c.type) {
    case 'master':
    case 'focus':
    case 'axis':
    case 'custom':
    case 'fxtrLevel': {
      push(dmxProblem('min', c.min))
      push(dmxProblem('max', c.max))
      if (typeof c.min === 'number' && typeof c.max === 'number' && c.min > c.max) {
        out.push('min > max')
      }
      if ('default' in c) push(dmxProblem('default', c.default))
      if (c.type === 'axis' && c.dir !== 'x' && c.dir !== 'y') {
        out.push(`axis dir ${String(c.dir)}`)
      }
      if (c.type === 'axis' && typeof c.isFine !== 'boolean') {
        out.push('axis isFine not boolean')
      }
      if (c.type === 'custom' && (typeof c.name !== 'string' || c.name.length === 0)) {
        out.push('custom name empty')
      }
      break
    }
    case 'color': {
      const color = c.color as Record<string, unknown> | undefined
      push(unitProblem('hue', color?.hue))
      push(unitProblem('saturation', color?.saturation))
      break
    }
    case 'strobe':
      push(dmxProblem('default_solid', c.default_solid))
      push(dmxProblem('default_strobe', c.default_strobe))
      break
    case 'colorMap': {
      const colors = c.colors as Array<Record<string, unknown>> | undefined
      if (!Array.isArray(colors) || colors.length === 0) {
        out.push('colorMap has no entries')
        break
      }
      let previous = -1
      colors.forEach((entry, i) => {
        push(dmxProblem(`colors[${i}].max`, entry.max))
        push(unitProblem(`colors[${i}].hue`, entry.hue))
        push(unitProblem(`colors[${i}].saturation`, entry.saturation))
        if (typeof entry.max === 'number') {
          if (entry.max < previous) out.push(`colors[${i}].max not ascending`)
          previous = entry.max
        }
      })
      break
    }
    case 'goboMap':
    case 'prismMap': {
      const items = (c.type === 'goboMap' ? c.gobos : c.prisms) as
        | Array<Record<string, unknown>>
        | undefined
      if (!Array.isArray(items) || items.length === 0) {
        out.push(`${c.type} has no entries`)
        break
      }
      let previous = -1
      items.forEach((entry, i) => {
        push(dmxProblem(`items[${i}].max`, entry.max))
        if (typeof entry.name !== 'string' || entry.name.length === 0) {
          out.push(`items[${i}].name empty`)
        }
        if (typeof entry.max === 'number') {
          if (entry.max < previous) out.push(`items[${i}].max not ascending`)
          previous = entry.max
        }
      })
      if (
        typeof c.defaultIndex !== 'number' ||
        c.defaultIndex < 0 ||
        c.defaultIndex >= items.length
      ) {
        out.push('defaultIndex out of range')
      }
      break
    }
    case 'split': {
      const ranges = c.ranges as
        | Array<{ min: unknown; max: unknown; channel: FixtureChannel }>
        | undefined
      if (!Array.isArray(ranges)) {
        out.push('split has no ranges')
      } else {
        ranges.forEach((r, i) => {
          push(dmxProblem(`ranges[${i}].min`, r.min))
          push(dmxProblem(`ranges[${i}].max`, r.max))
          channelProblems(r.channel).forEach((p) => out.push(`ranges[${i}]: ${p}`))
        })
      }
      break
    }
    default:
      break
  }
  return out
}

/** All problems in a fixture type, prefixed with the channel index. */
export function fixtureProblems(fixture: FixtureType): string[] {
  const out: string[] = []
  if (typeof fixture.name !== 'string' || fixture.name.trim().length === 0) {
    out.push('fixture name empty')
  }
  if (fixture.channels.length === 0) out.push('fixture has zero channels')
  fixture.channels.forEach((ch, i) =>
    channelProblems(ch).forEach((p) => out.push(`channel ${i}: ${p}`))
  )
  return out
}
