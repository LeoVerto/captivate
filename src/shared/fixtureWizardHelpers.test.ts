import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FIXTURE_CHANNEL_TEMPLATES,
  applyFixtureChannelTemplate,
  applySubfixtureSuggestion,
  buildFixtureChannelsFromTemplate,
  initFixtureTypeForCreation,
  readOpenModelWizardAfterCreatePreference,
  suggestSubfixtureSegments,
  writeOpenModelWizardAfterCreatePreference,
  type FixtureChannelTemplateId,
} from './fixtureWizardHelpers'
import {
  initChannelAxis,
  initChannelColor,
  initChannelMaster,
  initFixtureType,
  type FixtureChannel,
  type FixtureType,
} from './dmxFixtures'
import { channelLabels, fixtureProblems } from 'test/fixtures/fixtureImportCorpus'

const TEMPLATE_IDS = FIXTURE_CHANNEL_TEMPLATES.map((t) => t.id)

function fixtureOf(channels: FixtureChannel[]): FixtureType {
  return { ...initFixtureType(), channels, subFixtures: [] }
}

const rgb = () => [initChannelColor(0, 1), initChannelColor(0.333, 1), initChannelColor(0.667, 1)]

describe('FIXTURE_CHANNEL_TEMPLATES', () => {
  it('lists each template once with a label and description', () => {
    expect(new Set(TEMPLATE_IDS).size).toBe(TEMPLATE_IDS.length)
    for (const t of FIXTURE_CHANNEL_TEMPLATES) {
      expect(t.label.length).toBeGreaterThan(0)
      expect(t.description.length).toBeGreaterThan(0)
    }
  })
})

describe('buildFixtureChannelsFromTemplate', () => {
  it.each([
    ['dimmer', ['master']],
    ['rgb', ['color:color:0:1', 'color:color:0.333:1', 'color:color:0.666:1']],
    ['rgb_dimmer', ['master', 'color:color:0:1', 'color:color:0.333:1', 'color:color:0.666:1']],
    ['rgbw', ['master', 'color:color:0:1', 'color:color:0.333:1', 'color:color:0.666:1', 'color:white:0:0']],
    ['mover_pt', ['master', 'pan', 'tilt']],
  ] as Array<[FixtureChannelTemplateId, string[]]>)('"%s" builds the documented channel order', (id, expected) => {
    expect(channelLabels(fixtureOf(buildFixtureChannelsFromTemplate(id)))).toEqual(expected)
  })

  it('produces finite, in-range channels for every template', () => {
    for (const id of TEMPLATE_IDS) {
      expect(fixtureProblems(fixtureOf(buildFixtureChannelsFromTemplate(id))), id).toEqual([])
    }
  })

  it('returns fresh channel objects on every call, so editing one fixture cannot change another', () => {
    const a = buildFixtureChannelsFromTemplate('rgb_dimmer')
    const b = buildFixtureChannelsFromTemplate('rgb_dimmer')
    expect(a).toEqual(b)
    expect(a[0]).not.toBe(b[0])
    expect(a[1]).not.toBe(b[1])
    const red = a[1]
    if (red.type === 'color') red.color.hue = 0.9
    const redB = b[1]
    expect(redB.type === 'color' && redB.color.hue).toBe(0)
  })

  it('falls back to a single master for an unknown template id', () => {
    const channels = buildFixtureChannelsFromTemplate('nonsense' as FixtureChannelTemplateId)
    expect(channels).toHaveLength(1)
    expect(channels[0].type).toBe('master')
  })
})

describe('applyFixtureChannelTemplate', () => {
  it('replaces channels and clears subfixtures without mutating the input', () => {
    const base: FixtureType = {
      ...initFixtureType(),
      name: 'Keep Me',
      manufacturer: 'Maker',
      channels: [initChannelMaster()],
      subFixtures: [{ name: 'Old', channels: [0], groups: [] }],
      groups: ['A'],
    }
    const out = applyFixtureChannelTemplate(base, 'mover_pt')
    expect(channelLabels(out)).toEqual(['master', 'pan', 'tilt'])
    expect(out.subFixtures).toEqual([])
    expect(out).toMatchObject({ id: base.id, name: 'Keep Me', manufacturer: 'Maker', groups: ['A'] })
    expect(base.channels).toHaveLength(1)
    expect(base.subFixtures).toHaveLength(1)
  })
})

describe('initFixtureTypeForCreation', () => {
  it('starts as a "New Fixture" with a dimmer + RGB layout and a normalised model', () => {
    const f = initFixtureTypeForCreation()
    expect(f.name).toBe('New Fixture')
    expect(f.manufacturer).toBe('')
    expect(channelLabels(f)).toEqual(['master', 'color:color:0:1', 'color:color:0.333:1', 'color:color:0.666:1'])
    expect(f.model).toBeDefined()
    expect(f.subFixtures).toEqual([])
    expect(fixtureProblems(f)).toEqual([])
  })

  it('gives each new fixture its own id', () => {
    expect(initFixtureTypeForCreation().id).not.toBe(initFixtureTypeForCreation().id)
  })
})

describe('suggestSubfixtureSegments', () => {
  it('suggests one segment per RGB triplet and includes the shared master in each', () => {
    const f = fixtureOf([initChannelMaster(), ...rgb(), ...rgb()])
    const s = suggestSubfixtureSegments(f)
    expect(s).not.toBeNull()
    expect(s!.pixelCount).toBe(2)
    expect(s!.segments).toEqual([
      { name: 'Pixel 1', channels: [0, 1, 2, 3] },
      { name: 'Pixel 2', channels: [0, 4, 5, 6] },
    ])
    expect(s!.message).toContain('2 RGB groups (6 color channels)')
  })

  it('works without a master dimmer', () => {
    const s = suggestSubfixtureSegments(fixtureOf([...rgb(), ...rgb(), ...rgb()]))
    expect(s!.segments.map((seg) => seg.channels)).toEqual([
      [0, 1, 2],
      [3, 4, 5],
      [6, 7, 8],
    ])
  })

  it('skips non-colour channels between pixels when numbering colour triplets', () => {
    const f = fixtureOf([...rgb(), { ...initChannelAxis('x', false) }, ...rgb()])
    const s = suggestSubfixtureSegments(f)
    expect(s!.segments.map((seg) => seg.channels)).toEqual([
      [0, 1, 2],
      [4, 5, 6],
    ])
  })

  it('names pixels "Zone N" above 12 pixels', () => {
    const channels = Array.from({ length: 13 }, () => rgb()).flat()
    const s = suggestSubfixtureSegments(fixtureOf(channels))
    expect(s!.pixelCount).toBe(13)
    expect(s!.segments[0].name).toBe('Zone 1')
    const twelve = suggestSubfixtureSegments(fixtureOf(Array.from({ length: 12 }, () => rgb()).flat()))
    expect(twelve!.segments[11].name).toBe('Pixel 12')
  })

  it.each([
    ['a fixture with subfixtures already', () => ({ ...fixtureOf([...rgb(), ...rgb()]), subFixtures: [{ name: 'x', channels: [0], groups: [] }] })],
    ['a single RGB triplet', () => fixtureOf([initChannelMaster(), ...rgb()])],
    ['a colour count that is not a multiple of 3', () => fixtureOf([...rgb(), initChannelColor(0, 0)])],
    ['no colour channels', () => fixtureOf([initChannelMaster()])],
    ['no channels', () => fixtureOf([])],
  ] as Array<[string, () => FixtureType]>)('returns null for %s', (_label, make) => {
    expect(suggestSubfixtureSegments(make())).toBeNull()
  })

  it.fails('BUG-U3-23: three RGBW pixels (12 colour channels) are not suggested as four RGB pixels', () => {
    const rgbw = () => [...rgb(), initChannelColor(0, 0)]
    const s = suggestSubfixtureSegments(fixtureOf([...rgbw(), ...rgbw(), ...rgbw()]))
    // Intended: either no suggestion or one segment per physical (RGBW) pixel.
    expect(s === null || s.pixelCount === 3).toBe(true)
  })
})

describe('applySubfixtureSuggestion', () => {
  it('turns segments into subfixtures with copied channel lists and does not mutate the fixture', () => {
    const f = fixtureOf([initChannelMaster(), ...rgb(), ...rgb()])
    const s = suggestSubfixtureSegments(f)!
    const out = applySubfixtureSuggestion(f, s)
    expect(out.subFixtures.map((sf) => [sf.name, sf.channels])).toEqual([
      ['Pixel 1', [0, 1, 2, 3]],
      ['Pixel 2', [0, 4, 5, 6]],
    ])
    expect(out.subFixtures.every((sf) => sf.groups.length === 0)).toBe(true)
    expect(f.subFixtures).toEqual([])
    out.subFixtures[0].channels.push(99)
    expect(s.segments[0].channels).toEqual([0, 1, 2, 3])
  })
})

describe('open-model-wizard preference', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  function stubStorage(initial: Record<string, string> = {}) {
    const store = new Map(Object.entries(initial))
    const storage = {
      getItem: vi.fn((k: string) => store.get(k) ?? null),
      setItem: vi.fn((k: string, v: string) => void store.set(k, v)),
    }
    vi.stubGlobal('localStorage', storage)
    return { store, storage }
  }

  it('defaults to false when nothing was stored', () => {
    stubStorage()
    expect(readOpenModelWizardAfterCreatePreference()).toBe(false)
  })

  it('round-trips true and false', () => {
    const { store } = stubStorage()
    writeOpenModelWizardAfterCreatePreference(true)
    expect(readOpenModelWizardAfterCreatePreference()).toBe(true)
    expect([...store.values()]).toEqual(['true'])
    writeOpenModelWizardAfterCreatePreference(false)
    expect(readOpenModelWizardAfterCreatePreference()).toBe(false)
  })

  it('treats any stored value other than "true" as false', () => {
    stubStorage({ 'captivate.fixtureWizard.openModelAfterCreate': 'yes' })
    expect(readOpenModelWizardAfterCreatePreference()).toBe(false)
  })

  it('is a no-op without localStorage', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(readOpenModelWizardAfterCreatePreference()).toBe(false)
    expect(() => writeOpenModelWizardAfterCreatePreference(true)).not.toThrow()
  })
})
