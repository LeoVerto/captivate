import { describe, it, expect } from 'vitest'
import {
  looksLikeOflFixtureDefinition,
  parseOflFixtureDefinition,
} from './oflFixtureImport'
import type { FixtureChannel, FixtureType } from './dmxFixtures'
import {
  channelLabels,
  fixtureProblems,
  modeByName,
  oflCorpusFiles,
  readOflCorpus,
} from 'test/fixtures/fixtureImportCorpus'

function importCorpus(file: string): FixtureType[] {
  return parseOflFixtureDefinition(readOflCorpus(file))
}

/** Minimal OFL definition with the given channels, all used by one mode. */
function oflWith(
  availableChannels: Record<string, unknown>,
  channels: unknown[] = Object.keys(availableChannels),
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    name: 'Test Fixture',
    availableChannels,
    modes: [{ name: 'Only', channels }],
    ...extra,
  }
}

function only(fixtures: FixtureType[]): FixtureType {
  expect(fixtures).toHaveLength(1)
  return fixtures[0]
}

function types(f: FixtureType): string[] {
  return f.channels.map((c) => c.type)
}

function asType<T extends FixtureChannel['type']>(
  ch: FixtureChannel,
  type: T
): Extract<FixtureChannel, { type: T }> {
  expect(ch.type).toBe(type)
  return ch as Extract<FixtureChannel, { type: T }>
}

describe('looksLikeOflFixtureDefinition', () => {
  it('accepts the OFL $schema marker', () => {
    expect(
      looksLikeOflFixtureDefinition({
        $schema: 'https://raw.githubusercontent.com/OpenLightingProject/open-fixture-library/master/schemas/fixture.json',
      })
    ).toBe(true)
  })

  it('accepts name + availableChannels + modes without a $schema', () => {
    expect(looksLikeOflFixtureDefinition({ name: 'X', availableChannels: {}, modes: [] })).toBe(true)
  })

  it.each([
    ['null', null],
    ['a number', 5],
    ['a string', 'open-fixture-library'],
    ['an array', []],
    ['an empty object', {}],
    ['a Captivate fixture', { name: 'X', channels: [] }],
    ['modes that are not an array', { name: 'X', availableChannels: {}, modes: {} }],
    ['a numeric name', { name: 5, availableChannels: {}, modes: [] }],
  ])('rejects %s', (_label, input) => {
    expect(looksLikeOflFixtureDefinition(input)).toBe(false)
  })
})

describe('parseOflFixtureDefinition: input handling', () => {
  it('parses a JSON string and an already-parsed object identically', () => {
    const raw = readOflCorpus('synthetic-name-traps.json')
    const fromString = parseOflFixtureDefinition(raw)
    const fromObject = parseOflFixtureDefinition(JSON.parse(raw))
    expect(fromString.map((f) => f.channels)).toEqual(fromObject.map((f) => f.channels))
  })

  it('rejects malformed JSON with a clear error', () => {
    expect(() => parseOflFixtureDefinition('{"name": ')).toThrow(
      'Invalid Open Fixture Library JSON fixture.'
    )
    expect(() => parseOflFixtureDefinition('')).toThrow(/Invalid Open Fixture Library JSON/)
  })

  it.each([
    ['null', null],
    ['an array', []],
    ['a number', 42],
    ['undefined', undefined],
  ])('rejects %s payloads', (_label, input) => {
    expect(() => parseOflFixtureDefinition(input)).toThrow('Invalid Open Fixture Library fixture payload.')
  })

  it('rejects JSON that is not an OFL definition', () => {
    expect(() => parseOflFixtureDefinition('{"foo": 1}')).toThrow(
      'Not a valid Open Fixture Library fixture definition.'
    )
    expect(() => parseOflFixtureDefinition('"just a string"')).toThrow(/Not a valid|Invalid/)
  })

  it('rejects a $schema-marked definition without availableChannels', () => {
    expect(() =>
      parseOflFixtureDefinition({ $schema: 'x/open-fixture-library/y', name: 'X', modes: [{ channels: [] }] })
    ).toThrow('Open Fixture Library fixture is missing availableChannels.')
  })

  it('rejects a definition without modes', () => {
    expect(() =>
      parseOflFixtureDefinition({ $schema: 'x/open-fixture-library/y', name: 'X', availableChannels: {}, modes: [] })
    ).toThrow('Open Fixture Library fixture does not contain any modes.')
    expect(() =>
      parseOflFixtureDefinition({ $schema: 'x/open-fixture-library/y', name: 'X', availableChannels: {} })
    ).toThrow('does not contain any modes')
  })

  it('names a single-mode fixture after the model and multi-mode fixtures "Model (Mode)"', () => {
    const single = only(parseOflFixtureDefinition(oflWith({ Dimmer: { capability: { type: 'Intensity' } } })))
    expect(single.name).toBe('Test Fixture')

    const multi = parseOflFixtureDefinition({
      name: 'Multi',
      availableChannels: { Dimmer: { capability: { type: 'Intensity' } } },
      modes: [
        { name: '1ch', channels: ['Dimmer'] },
        { channels: ['Dimmer'] },
      ],
    })
    expect(multi.map((f) => f.name)).toEqual(['Multi (1ch)', 'Multi (Mode 2)'])
  })

  it('falls back from name to shortName to the source name', () => {
    const base = { availableChannels: { A: {} }, modes: [{ channels: ['A'] }] }
    expect(only(parseOflFixtureDefinition({ ...base, name: '  ', shortName: 'Short' })).name).toBe('Short')
    expect(
      only(
        parseOflFixtureDefinition(
          { ...base, $schema: 'x/open-fixture-library/y' },
          { sourceName: 'from-file.json' }
        )
      ).name
    ).toBe('from-file.json')
    expect(only(parseOflFixtureDefinition({ ...base, $schema: 'x/open-fixture-library/y' })).name).toBe(
      'Imported OFL Fixture'
    )
  })

  it('lets the manufacturer option override the definition and defaults to Unknown', () => {
    const def = oflWith({ A: {} }, ['A'], { manufacturer: 'Definition Maker' })
    expect(only(parseOflFixtureDefinition(def)).manufacturer).toBe('Definition Maker')
    expect(only(parseOflFixtureDefinition(def, { manufacturer: 'Folder Name' })).manufacturer).toBe('Folder Name')
    expect(only(parseOflFixtureDefinition(oflWith({ A: {} }))).manufacturer).toBe('Unknown')
  })

  it('gives every imported mode a distinct id and an empty subFixture/group list', () => {
    const out = importCorpus('synthetic-mover-16bit.json')
    expect(new Set(out.map((f) => f.id)).size).toBe(out.length)
    for (const f of out) {
      expect(f.subFixtures).toEqual([])
      expect(f.groups).toEqual([])
      expect(f.intensity).toBe(0)
    }
  })
})

describe('parseOflFixtureDefinition: channel mapping by type', () => {
  it('maps Pan/Tilt capabilities to coarse axes and their fineChannelAliases to fine axes', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith(
          {
            Pan: { fineChannelAliases: ['Pan fine'], capability: { type: 'Pan' } },
            Tilt: { fineChannelAliases: ['Tilt fine'], capability: { type: 'Tilt' } },
          },
          ['Pan', 'Pan fine', 'Tilt', 'Tilt fine']
        )
      )
    )
    expect(channelLabels(f)).toEqual(['pan', 'pan-fine', 'tilt', 'tilt-fine'])
  })

  it('treats a fine alias listed before its coarse channel as fine too', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({ Pan: { fineChannelAliases: ['Pan fine'], capability: { type: 'Pan' } } }, ['Pan fine', 'Pan'])
      )
    )
    expect(channelLabels(f)).toEqual(['pan-fine', 'pan'])
  })

  it('maps a plain Intensity channel and a "Master" channel to master', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({
          Dimmer: { capability: { type: 'Intensity' } },
          'Master Dimmer': { capability: { type: 'Intensity' } },
        })
      )
    )
    expect(types(f)).toEqual(['master', 'master'])
  })

  it('maps ShutterStrobe capabilities and strobe/shutter names to strobe', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({
          Strobe: { capabilities: [{ dmxRange: [0, 9], type: 'ShutterStrobe', shutterEffect: 'Open' }] },
          Shutter: { capability: { type: 'ShutterStrobe', shutterEffect: 'Open' } },
        })
      )
    )
    expect(types(f)).toEqual(['strobe', 'strobe'])
    const strobe = asType(f.channels[0], 'strobe')
    expect(strobe.default_solid).toBe(0)
    expect(strobe.default_strobe).toBe(255)
  })

  it('maps Focus capabilities to a focus channel with a full 0..255 range', () => {
    const f = only(parseOflFixtureDefinition(oflWith({ Focus: { capability: { type: 'Focus' } } })))
    const focus = asType(f.channels[0], 'focus')
    expect([focus.min, focus.max, focus.default]).toEqual([0, 255, 0])
  })

  it('maps colour channels identified by their name (no ColorIntensity capability)', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith(
          { Red: {}, Green: {}, Blue: {}, White: {}, Cyan: {}, Magenta: {}, Yellow: {}, Amber: {} },
          ['Red', 'Green', 'Blue', 'White', 'Cyan', 'Magenta', 'Yellow', 'Amber']
        )
      )
    )
    expect(types(f)).toEqual(Array(8).fill('color'))
    const hues = f.channels.map((c) => asType(c, 'color').color.hue)
    expect(hues).toEqual([0, 0.333, 0.667, 0, 0.5, 0.833, 0.167, 0.12])
    expect(asType(f.channels[3], 'color').color.saturation).toBe(0)
    expect(asType(f.channels[3], 'color').color.kind).toBe('white')
  })

  it('maps name-only dimmer and master channels (no capability) to master', () => {
    const f = only(parseOflFixtureDefinition(oflWith({ Dimmer: {}, 'Master level': {} })))
    expect(types(f)).toEqual(['master', 'master'])
  })

  it('does not treat a colour-named "dimmer" as the master dimmer', () => {
    const f = only(parseOflFixtureDefinition(oflWith({ 'Red dimmer': {}, 'White dimmer': {} })))
    expect(channelLabels(f)).toEqual(['color:color:0:1', 'color:white:0:0'])
  })

  it('does not treat a "Dimmer" with colour capabilities as the master dimmer', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({ Dimmer: { capability: { type: 'ColorPreset', colors: ['#ff0000'] } } })
      )
    )
    expect(f.channels[0].type).not.toBe('master')
  })

  it('maps unknown generic channels to a non-controllable custom channel', () => {
    const f = only(
      parseOflFixtureDefinition(oflWith({ Reset: { capability: { type: 'Maintenance' } } }))
    )
    const custom = asType(f.channels[0], 'custom')
    expect(custom).toMatchObject({ name: 'Reset', default: 0, isControllable: false, min: 0, max: 255 })
  })

  it('imports null mode entries as "No Function" and unknown channel names as custom', () => {
    const f = only(parseOflFixtureDefinition(oflWith({ A: {} }, [null, 'Missing', 'A'])))
    expect(channelLabels(f)).toEqual(['custom:No Function', 'custom:Missing', 'custom:A'])
  })

  it('accepts object mode entries that reference a channel and falls back to "Channel N"', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({ Dimmer: { capability: { type: 'Intensity' } } }, [
          { channel: 'Dimmer' },
          { channel: 'NotDefined' },
          5,
          {},
        ])
      )
    )
    expect(channelLabels(f)).toEqual([
      'master',
      'custom:NotDefined',
      'custom:Channel 3',
      'custom:Channel 4',
    ])
  })

  it('does not crash on an unknown insert block (result is a fixture or a clear Error)', () => {
    let out: FixtureType[] = []
    try {
      out = parseOflFixtureDefinition(oflWith({ A: {} }, ['A', { insert: 'whatever' }]))
    } catch (err) {
      expect(err).toBeInstanceOf(Error)
      expect(err).not.toBeInstanceOf(TypeError)
    }
    for (const f of out) expect(fixtureProblems(f)).toEqual([])
  })
})

describe('parseOflFixtureDefinition: real OFL fixture from the corpus', () => {
  describe('Showtec Club Par 12/6 RGBWAUV (RGBWA+UV par with master dimmer)', () => {
    const modes = importCorpus('showtec-club-par-12-6-rgbwauv.json')

    it('imports both modes with the right channel counts', () => {
      expect(modes.map((m) => m.name)).toEqual([
        'Club Par 12/6 RGBWAUV (6-channel)',
        'Club Par 12/6 RGBWAUV (11-channel)',
      ])
      expect(modes.map((m) => m.channels.length)).toEqual([6, 11])
      expect(modes.every((m) => m.manufacturer === 'Unknown')).toBe(true)
    })

    it('keeps the 11-channel order: dimmer, six emitters, strobe, three programme controls', () => {
      const m = modeByName(modes, '11-channel')
      expect(types(m).slice(7)).toEqual(['strobe', 'custom', 'custom', 'custom'])
      expect(channelLabels(m).slice(8)).toEqual([
        'custom:Program',
        'custom:Program Speed',
        'custom:Program Duration',
      ])
      expect(types(m)[0]).toBe('master')
    })

    it.fails('BUG-W1: ColorIntensity channels map to colours, only the Dimmer is a master', () => {
      const m = modeByName(modes, '11-channel')
      expect(types(m).slice(0, 7)).toEqual([
        'master',
        'color',
        'color',
        'color',
        'color',
        'color',
        'color',
      ])
    })

    it.fails('BUG-W1: the 6-channel mode (no dimmer) contains no master channel at all', () => {
      const m = modeByName(modes, '6-channel')
      expect(types(m).filter((t) => t === 'master')).toEqual([])
      expect(types(m)).toEqual(Array(6).fill('color'))
    })

    it.fails('BUG-W1: Red, Green and Blue get distinct hues 0, 1/3 and 2/3', () => {
      const m = modeByName(modes, '11-channel')
      const hues = m.channels.slice(1, 4).map((c) => (c.type === 'color' ? c.color.hue : -1))
      expect(hues[0]).toBeCloseTo(0, 2)
      expect(hues[1]).toBeCloseTo(1 / 3, 2)
      expect(hues[2]).toBeCloseTo(2 / 3, 2)
    })

    it.fails('BUG-W1: White is an unsaturated colour channel', () => {
      const m = modeByName(modes, '11-channel')
      const white = m.channels[5]
      expect(white.type).toBe('color')
      expect(white.type === 'color' && white.color.saturation).toBe(0)
    })
  })

  describe('Chauvet Intimidator Spot 110 (moving head)', () => {
    const modes = importCorpus('chauvet-dj-intimidator-spot-110.json')
    const m12 = modeByName(modes, '12-channel')
    const m6 = modeByName(modes, '6-channel')

    it('imports both modes with their channel counts', () => {
      expect(modes.map((m) => m.channels.length)).toEqual([12, 6])
    })

    it('maps Pan, Pan fine, Tilt and Tilt fine as 16-bit axes in order', () => {
      expect(channelLabels(m12).slice(0, 4)).toEqual(['pan', 'pan-fine', 'tilt', 'tilt-fine'])
      expect(channelLabels(m6).slice(0, 2)).toEqual(['pan', 'tilt'])
    })

    it('maps the strobe, dimmer and gobo wheel channels', () => {
      expect(types(m12)[6]).toBe('strobe')
      expect(types(m12)[7]).toBe('master')
      expect(types(m12)[8]).toBe('goboMap')
      expect(types(m6).slice(3)).toEqual(['strobe', 'master', 'goboMap'])
    })

    it('keeps all 8 gobo wheel DMX bands in order with the right upper bounds', () => {
      const gobo = asType(m12.channels[8], 'goboMap')
      expect(gobo.gobos.map((g) => g.max)).toEqual([31, 63, 95, 127, 159, 191, 223, 255])
    })

    it('imports the colour wheel as a colorMap channel', () => {
      expect(types(m12)[5]).toBe('colorMap')
    })

    it.fails('BUG-W1: Pan/Tilt Speed is not a pan axis', () => {
      expect(channelLabels(m12)[4]).not.toBe('pan')
      expect(types(m12)[4]).not.toBe('axis')
    })

    it.fails('BUG-W1: a 12-channel mover has exactly one coarse pan axis', () => {
      const coarsePans = m12.channels.filter((c) => c.type === 'axis' && c.dir === 'x' && !c.isFine)
      expect(coarsePans).toHaveLength(1)
    })

    it.fails('BUG-U3-03 + BUG-U3-04: the colour wheel keeps one entry per DMX band (needs wheel-name default AND the Open slot kept)', () => {
      const wheel = asType(m12.channels[5], 'colorMap')
      expect(wheel.colors.map((c) => c.max)).toEqual([31, 63, 95, 127, 159, 191, 223, 255])
    })

    it.fails('BUG-U3-03: wheel slots resolve to the wheel named like the channel (gobo slot names)', () => {
      const gobo = asType(m12.channels[8], 'goboMap')
      expect(gobo.gobos[0].name).toBe('Open')
    })

    it.fails('BUG-U3-03 + BUG-U3-04: the Open slot of the real colour wheel is kept as a white entry, not dropped', () => {
      const wheel = asType(m12.channels[5], 'colorMap')
      expect(wheel.colors[0].max).toBe(31)
      expect(wheel.colors[0].saturation).toBe(0)
    })
  })

  describe('Showtec Phantom 25 LED Wash (RGBW wash with pan/tilt)', () => {
    const modes = importCorpus('showtec-phantom-25-led-wash.json')
    const m15 = modeByName(modes, '15-channel')

    it('imports 6 and 15 channels', () => {
      expect(modes.map((m) => m.channels.length)).toEqual([6, 15])
    })

    it('puts the fine axes exactly where the mode lists them', () => {
      expect(channelLabels(m15).slice(0, 4)).toEqual(['pan', 'tilt', 'pan-fine', 'tilt-fine'])
    })

    it.fails('BUG-W1: RGBW emitters are colours, not masters', () => {
      expect(types(m15).slice(6, 10)).toEqual(['color', 'color', 'color', 'color'])
    })

    it.fails('BUG-U3-10: a Shutter/Strobe channel mixing Intensity and ShutterStrobe ranges is a strobe whose solid value is in an Open range (not Closed 0-7)', () => {
      const shutter = asType(m15.channels[5], 'strobe')
      // Phantom 25: 0-7 Closed, 8-132 Intensity, 133-134 Closed, 135-239 Strobe, 240-255 Open.
      expect(shutter.default_solid).toBeGreaterThanOrEqual(240)
      expect(shutter.default_solid).toBeLessThanOrEqual(255)
    })
  })

  describe('Showtec Pixel Bar 12 MKII (matrix fixture)', () => {
    const modes = importCorpus('showtec-pixel-bar-12-mkii.json')

    it('imports all eight modes in file order', () => {
      expect(modes.map((m) => m.name.replace('Pixel Bar 12 MKII ', ''))).toEqual([
        '(RGB)',
        '(RGBD)',
        '(RGB Halves)',
        '(RGBD + Effects)',
        '(RGB Thirds)',
        '(RGB Quarters)',
        '(RGB Sixths)',
        '(RGB Individual)',
      ])
    })

    it('imports the non-matrix modes with the channel counts the file declares', () => {
      expect(modeByName(modes, 'RGB').channels).toHaveLength(3)
      expect(modeByName(modes, 'RGBD').channels).toHaveLength(4)
      expect(modeByName(modes, 'RGBD + Effects').channels).toHaveLength(7)
    })

    it.fails.each([
      ['RGB Halves', 6],
      ['RGB Thirds', 9],
      ['RGB Quarters', 12],
      ['RGB Sixths', 18],
      ['RGB Individual', 36],
    ])('BUG-U3-05: matrix mode "%s" expands to %i DMX channels', (mode, count) => {
      expect(modeByName(modes, mode).channels).toHaveLength(count)
    })

    it.fails('BUG-U3-06: template-derived pixel channels ("Red Master") are colour channels', () => {
      const rgb = modeByName(modes, 'RGB')
      expect(types(rgb)).toEqual(['color', 'color', 'color'])
    })
  })

  it.each(oflCorpusFiles())('%s: every imported channel has finite, in-range values', (file) => {
    const fixtures = importCorpus(file)
    expect(fixtures.length).toBeGreaterThan(0)
    for (const f of fixtures) {
      expect(fixtureProblems(f), f.name).toEqual([])
    }
  })
})

describe('parseOflFixtureDefinition: moving head with 16-bit channels (synthetic)', () => {
  const modes = importCorpus('synthetic-mover-16bit.json')
  const m16 = modeByName(modes, '16bit')
  const m8 = modeByName(modes, '8bit')

  it('keeps each mode in its own channel order', () => {
    expect(m16.channels).toHaveLength(12)
    expect(m8.channels).toHaveLength(8)
    expect(channelLabels(m16).slice(0, 4)).toEqual(['pan', 'pan-fine', 'tilt', 'tilt-fine'])
    expect(types(m8).slice(0, 4)).toEqual(['master', 'strobe', 'axis', 'axis'])
    expect(channelLabels(m8).slice(2, 4)).toEqual(['pan', 'tilt'])
  })

  it('imports a null mode slot as a "No Function" custom channel, keeping the footprint', () => {
    expect(channelLabels(m16)[11]).toBe('custom:No Function')
  })

  it('maps shutter/strobe, colour wheel, gobo wheel and focus by type', () => {
    expect(types(m16)[7]).toBe('strobe')
    expect(types(m16)[8]).toBe('colorMap')
    expect(types(m16)[9]).toBe('goboMap')
    expect(types(m16)[10]).toBe('focus')
    expect(types(m8).slice(4, 6)).toEqual(['colorMap', 'goboMap'])
    expect(types(m8)[7]).toBe('focus')
  })

  it('keeps the gobo wheel bands in DMX order', () => {
    const gobo = asType(m16.channels[9], 'goboMap')
    expect(gobo.gobos.map((g) => g.max)).toEqual([31, 63, 95, 127])
    expect(gobo.defaultIndex).toBe(0)
  })

  it.fails('BUG-W1: PanTiltSpeed is a speed control, not a second pan axis', () => {
    expect(types(m16)[4]).not.toBe('axis')
    expect(types(m8)[6]).not.toBe('axis')
  })

  it.fails('BUG-W1: "Dimmer fine" is not a second master dimmer', () => {
    expect(types(m16).filter((t) => t === 'master')).toHaveLength(1)
  })

  it.fails('BUG-U3-03 + BUG-U3-04: the five slot bands of the colour wheel are kept in order (Open slot included)', () => {
    const wheel = asType(m16.channels[8], 'colorMap')
    expect(wheel.colors.slice(0, 5).map((c) => c.max)).toEqual([19, 39, 59, 79, 99])
  })
})

describe('parseOflFixtureDefinition: colour wheel DMX bands', () => {
  const wheelFixture = (slots: unknown[], capabilities: unknown[]) =>
    oflWith({ 'Color Wheel': { capabilities } }, ['Color Wheel'], { wheels: { 'Color Wheel': { slots } } })

  const caps = (ranges: Array<[number, number]>) =>
    ranges.map(([a, b], i) => ({ dmxRange: [a, b], type: 'WheelSlot', wheel: 'Color Wheel', slotNumber: i + 1 }))

  it('converts hex slot colours to hue and saturation when the wheel is named explicitly', () => {
    const f = only(
      parseOflFixtureDefinition(
        wheelFixture(
          [
            { type: 'Color', name: 'Red', colors: ['#ff0000'] },
            { type: 'Color', name: 'Orange', colors: ['#ff8000'] },
            { type: 'Color', name: 'Blue', colors: ['#0000ff'] },
          ],
          caps([
            [0, 9],
            [10, 19],
            [20, 29],
          ])
        )
      )
    )
    const wheel = asType(f.channels[0], 'colorMap')
    expect(wheel.colors.map((c) => c.max)).toEqual([9, 19, 29])
    expect(wheel.colors[0]).toMatchObject({ hue: 0, saturation: 1, kind: 'color' })
    expect(wheel.colors[1].hue).toBeCloseTo(30 / 360, 2)
    expect(wheel.colors[2].hue).toBeCloseTo(2 / 3, 3)
  })

  it('recognises a colour wheel by its slot types even when the channel name does not say "color"', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith(
          {
            'Colour Wheel': {
              capabilities: [
                { dmxRange: [0, 9], type: 'WheelSlot', wheel: 'Colour Wheel', slotNumber: 1 },
                { dmxRange: [10, 19], type: 'WheelSlot', wheel: 'Colour Wheel', slotNumber: 2 },
              ],
            },
          },
          ['Colour Wheel'],
          {
            wheels: {
              'Colour Wheel': {
                slots: [
                  { type: 'Color', name: 'Red', colors: ['#ff0000'] },
                  { type: 'Color', name: 'Blue', colors: ['#0000ff'] },
                ],
              },
            },
          }
        )
      )
    )
    expect(asType(f.channels[0], 'colorMap').colors.map((c) => c.max)).toEqual([9, 19])
  })

  it('treats a wheel with no colour slots as a gobo wheel and uses the slot type for unnamed slots', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith(
          { 'Wheel 1': { capabilities: [{ dmxRange: [0, 9], type: 'WheelSlot', wheel: 'Wheel 1', slotNumber: 1 }] } },
          ['Wheel 1'],
          { wheels: { 'Wheel 1': { slots: [{ type: 'Open' }] } } }
        )
      )
    )
    expect(asType(f.channels[0], 'goboMap').gobos).toEqual([{ name: 'Open', max: 9 }])
  })

  it('sorts bands by upper bound even when the file lists them out of order', () => {
    const f = only(
      parseOflFixtureDefinition(
        wheelFixture(
          [
            { type: 'Color', name: 'Red', colors: ['#ff0000'] },
            { type: 'Color', name: 'Blue', colors: ['#0000ff'] },
          ],
          caps([
            [10, 19],
            [0, 9],
          ])
        )
      )
    )
    const wheel = asType(f.channels[0], 'colorMap')
    expect(wheel.colors.map((c) => c.max)).toEqual([9, 19])
  })

  it('falls back to a name-based hue (and white kinds) when a slot has no hex colour', () => {
    const f = only(
      parseOflFixtureDefinition(
        wheelFixture(
          [
            { type: 'Color', name: 'Red' },
            { type: 'Color', name: 'White' },
            { type: 'Color', name: 'Warm White' },
          ],
          caps([
            [0, 9],
            [10, 19],
            [20, 29],
          ])
        )
      )
    )
    const wheel = asType(f.channels[0], 'colorMap')
    expect(wheel.colors.map((c) => c.kind)).toEqual(['color', 'white', 'warmWhite'])
  })

  it.fails('BUG-U3-04: an Open slot is kept as a white entry so later slots keep their DMX band', () => {
    const f = only(
      parseOflFixtureDefinition(
        wheelFixture(
          [{ type: 'Open' }, { type: 'Color', name: 'Red', colors: ['#ff0000'] }],
          caps([
            [0, 19],
            [20, 39],
          ])
        )
      )
    )
    const wheel = asType(f.channels[0], 'colorMap')
    expect(wheel.colors.map((c) => c.max)).toEqual([19, 39])
    expect(wheel.colors[0].saturation).toBe(0)
  })

  it.fails('BUG-U3-04: a slot whose colour name the importer does not know keeps its own band', () => {
    const f = only(
      parseOflFixtureDefinition(
        wheelFixture(
          [
            { type: 'Color', name: 'Red' },
            { type: 'Color', name: 'Chartreuse' },
            { type: 'Color', name: 'Blue' },
          ],
          caps([
            [0, 9],
            [10, 49],
            [50, 59],
          ])
        )
      )
    )
    const wheel = asType(f.channels[0], 'colorMap')
    expect(wheel.colors.map((c) => c.max)).toEqual([9, 49, 59])
  })
})

describe('parseOflFixtureDefinition: channel names that trap substring matching', () => {
  const traps = only(importCorpus('synthetic-name-traps.json'))
  const labels = channelLabels(traps)

  it('imports six channels in mode order', () => {
    expect(traps.channels).toHaveLength(6)
  })

  it('maps "Master Dimmer" to master, "Shutter/Strobe" to strobe, "Speed" and "Mauve" to custom', () => {
    expect(labels[0]).toBe('master')
    expect(labels[3]).toBe('custom:Mauve')
    expect(labels[4]).toBe('strobe')
    expect(labels[5]).toBe('custom:Speed')
  })

  it.fails('BUG-U3-01: "Expansion" is not a pan axis', () => {
    expect(labels[1]).toBe('custom:Expansion')
  })

  it.fails('BUG-U3-02: "Predefined programs" is not a red colour channel', () => {
    expect(labels[2]).toBe('custom:Predefined programs')
  })
})

describe('parseOflFixtureDefinition: defaults and ranges', () => {
  it.fails('BUG-U3-09: OFL defaultValue is carried into the custom channel default', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({ 'Lamp control': { defaultValue: 128, capability: { type: 'Maintenance' } } })
      )
    )
    expect(asType(f.channels[0], 'custom').default).toBe(128)
  })

  it.fails('BUG-U3-28: a shutter whose DMX 0 is "Closed" does not import with 0 as its not-strobing value', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({
          Shutter: {
            capabilities: [
              { dmxRange: [0, 9], type: 'ShutterStrobe', shutterEffect: 'Closed' },
              { dmxRange: [10, 19], type: 'ShutterStrobe', shutterEffect: 'Open' },
              { dmxRange: [20, 255], type: 'ShutterStrobe', shutterEffect: 'Strobe', speedStart: '1Hz', speedEnd: '20Hz' },
            ],
          },
        })
      )
    )
    const shutter = asType(f.channels[0], 'strobe')
    expect(shutter.default_solid).toBeGreaterThanOrEqual(10)
    expect(shutter.default_solid).toBeLessThanOrEqual(19)
  })

  it('clamps out-of-range and non-numeric dmxRange values into 0..255', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith(
          {
            Gobo: {
              capabilities: [
                { dmxRange: [-50, -1], type: 'WheelSlot', slotNumber: 1 },
                { dmxRange: [0, 99999], type: 'WheelSlot', slotNumber: 2 },
                { dmxRange: ['a', 'b'], type: 'WheelSlot', slotNumber: 3 },
                { dmxRange: [Number.NaN, null], type: 'WheelSlot', slotNumber: 4 },
                { type: 'WheelSlot', slotNumber: 5 },
              ],
            },
          },
          ['Gobo']
        )
      )
    )
    expect(fixtureProblems(f)).toEqual([])
    const gobo = asType(f.channels[0], 'goboMap')
    expect(gobo.gobos.every((g) => Number.isInteger(g.max) && g.max >= 0 && g.max <= 255)).toBe(true)
    expect(gobo.gobos).toHaveLength(5)
  })

  it('derives evenly spaced bands when a capability has no dmxRange', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({
          Gobo: {
            capabilities: [
              { type: 'WheelSlot', slotNumber: 1 },
              { type: 'WheelSlot', slotNumber: 2 },
              { type: 'WheelSlot', slotNumber: 3 },
              { type: 'WheelSlot', slotNumber: 4 },
            ],
          },
        })
      )
    )
    const gobo = asType(f.channels[0], 'goboMap')
    expect(gobo.gobos.map((g) => g.max)).toEqual([64, 128, 191, 255])
  })

  it('clamps wildly large strobe ranges without producing invalid values', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({
          Strobe: { capabilities: [{ dmxRange: [0, 1e12], type: 'ShutterStrobe' }] },
        })
      )
    )
    expect(fixtureProblems(f)).toEqual([])
  })

  it('maps prism wheels by name to a prismMap channel', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith(
          {
            Prism: {
              capabilities: [
                { dmxRange: [0, 9], type: 'WheelSlot', wheel: 'Prism', slotNumber: 1 },
                { dmxRange: [10, 255], type: 'WheelSlot', wheel: 'Prism', slotNumber: 2 },
              ],
            },
          },
          ['Prism'],
          { wheels: { Prism: { slots: [{ type: 'Open' }, { type: 'Prism', name: '3-facet' }] } } }
        )
      )
    )
    const prism = asType(f.channels[0], 'prismMap')
    expect(prism.prisms).toEqual([
      { name: 'Open', max: 9 },
      { name: '3-facet', max: 255 },
    ])
  })
})

describe('parseOflFixtureDefinition: untrusted and malformed input', () => {
  it('never produces non-finite values for hostile capability data', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({
          A: { capability: 'not an object' },
          B: { capabilities: [5, 'x', true] },
          C: { capability: { type: 5 } },
          D: { capabilities: [{ type: 'WheelSlot', slotNumber: 'x', dmxRange: 'bad' }] },
          E: { capability: { type: 'ColorPreset', colors: 'red' } },
        })
      )
    )
    expect(f.channels).toHaveLength(5)
    expect(fixtureProblems(f)).toEqual([])
  })

  it('survives bad wheel definitions (null slots, number colours, bad hex, negative slot numbers)', () => {
    const badWheels = [
      { slots: [null] },
      { slots: [{ colors: '#fff' }] },
      { slots: [{ colors: [5] }] },
      { slots: [{ colors: ['#zzzzzz'] }] },
      { slots: [{ colors: ['#ff0000'] }] },
      'nope',
      null,
    ]
    for (const wheel of badWheels) {
      for (const slotNumber of [1, -3, 0, 99, 1.5, Number.NaN]) {
        const f = only(
          parseOflFixtureDefinition(
            oflWith(
              { W: { capabilities: [{ dmxRange: [0, 10], type: 'WheelSlot', wheel: 'W', slotNumber }] } },
              ['W'],
              { wheels: { W: wheel } }
            )
          )
        )
        expect(fixtureProblems(f), JSON.stringify([wheel, slotNumber])).toEqual([])
      }
    }
  })

  it('accepts a single (non-array) mode object only through the array form', () => {
    expect(() =>
      parseOflFixtureDefinition({ name: 'X', availableChannels: { A: {} }, modes: { name: 'm', channels: ['A'] } })
    ).toThrow('Not a valid Open Fixture Library fixture definition.')
  })

  it('imports channel names with unicode, emoji and RTL text unchanged', () => {
    const names = ['Lumière', '灯光', '🔥 Fire', 'שלום', 'a'.repeat(500)]
    const f = only(
      parseOflFixtureDefinition(oflWith(Object.fromEntries(names.map((n) => [n, {}])), names))
    )
    expect(f.channels.map((c) => (c.type === 'custom' ? c.name : ''))).toEqual(names)
  })

  it('keeps duplicate channel names in a mode as separate channels', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({ Dimmer: { capability: { type: 'Intensity' } } }, ['Dimmer', 'Dimmer', 'Dimmer'])
      )
    )
    expect(f.channels).toHaveLength(3)
  })

  it('treats channel names that collide with Object.prototype members as ordinary names', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({}, ['toString', 'constructor', 'hasOwnProperty', 'valueOf'])
      )
    )
    expect(channelLabels(f)).toEqual([
      'custom:toString',
      'custom:constructor',
      'custom:hasOwnProperty',
      'custom:valueOf',
    ])
  })

  it('ignores a fineChannelAliases list that is not an array of strings', () => {
    const f = only(
      parseOflFixtureDefinition(
        oflWith({ Pan: { fineChannelAliases: [1, null, '  ', {}], capability: { type: 'Pan' } } }, ['Pan'])
      )
    )
    expect(channelLabels(f)).toEqual(['pan'])
  })

  it('is not slowed down by a very large mode', () => {
    const channels = Array.from({ length: 5000 }, (_v, i) => `Ch ${i}`)
    const start = Date.now()
    const f = only(parseOflFixtureDefinition(oflWith(Object.fromEntries(channels.map((c) => [c, {}])), channels)))
    expect(f.channels).toHaveLength(5000)
    expect(Date.now() - start).toBeLessThan(5000)
  })

  it.fails('BUG-U3-07: a null entry inside "capabilities" is skipped instead of throwing a TypeError', () => {
    expect(() =>
      parseOflFixtureDefinition(oflWith({ A: { capabilities: [null, { type: 'Intensity' }] } }))
    ).not.toThrow(TypeError)
  })

  it.fails('BUG-U3-07: a null entry inside "modes" is skipped or rejected with an Error, not a TypeError', () => {
    let thrown: unknown
    try {
      parseOflFixtureDefinition({
        name: 'X',
        availableChannels: { A: {} },
        modes: [null, { name: 'ok', channels: ['A'] }],
      })
    } catch (err) {
      thrown = err
    }
    expect(thrown instanceof TypeError).toBe(false)
  })

  /** Either the empty modes are skipped, or a clear (non-TypeError) Error names the problem. */
  function skippedOrRejected(run: () => FixtureType[]): FixtureType[] {
    try {
      return run()
    } catch (err) {
      expect(err).toBeInstanceOf(Error)
      expect(err).not.toBeInstanceOf(TypeError)
      expect((err as Error).message).toMatch(/mode|channel/i)
      return []
    }
  }

  it.fails('BUG-U3-08: a mode with no channels is skipped or rejected rather than imported as a 0-channel fixture', () => {
    const result = skippedOrRejected(() =>
      parseOflFixtureDefinition({
        name: 'X',
        availableChannels: { A: {} },
        modes: [
          { name: 'empty', channels: [] },
          { name: 'real', channels: ['A'] },
        ],
      })
    )
    expect(result.every((f) => f.channels.length > 0)).toBe(true)
  })

  it.fails('BUG-U3-08: a mode that is not an object does not become a 0-channel fixture', () => {
    const result = skippedOrRejected(() =>
      parseOflFixtureDefinition({ name: 'X', availableChannels: { A: {} }, modes: [5, 'x'] })
    )
    expect(result.every((f) => f.channels.length > 0)).toBe(true)
  })
})
