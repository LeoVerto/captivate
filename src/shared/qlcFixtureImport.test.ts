import { describe, it, expect } from 'vitest'
import {
  looksLikeQlcFixtureDefinition,
  parseQlcFixtureDefinition,
} from './qlcFixtureImport'
import type { FixtureChannel, FixtureType } from './dmxFixtures'
import {
  channelLabels,
  fixtureProblems,
  modeByName,
  qlcCorpusFiles,
  readQlcCorpus,
} from 'test/fixtures/fixtureImportCorpus'

function importCorpus(file: string): FixtureType[] {
  return parseQlcFixtureDefinition(readQlcCorpus(file))
}

/** Wrap channel pool + one mode into a minimal .qxf document. */
function qxf(pool: string, modeChannels: string, extra = '', model = 'Test'): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE FixtureDefinition>
<FixtureDefinition xmlns="http://www.qlcplus.org/FixtureDefinition">
 <Manufacturer>Maker</Manufacturer>
 <Model>${model}</Model>
 ${pool}
 <Mode Name="Only">${modeChannels}${extra}</Mode>
</FixtureDefinition>`
}

function numbered(...names: string[]): string {
  return names.map((n, i) => `<Channel Number="${i}">${n}</Channel>`).join('')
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

describe('looksLikeQlcFixtureDefinition', () => {
  it('recognises a FixtureDefinition root or its DOCTYPE', () => {
    expect(looksLikeQlcFixtureDefinition('<FixtureDefinition></FixtureDefinition>')).toBe(true)
    expect(looksLikeQlcFixtureDefinition('  <!DOCTYPE FixtureDefinition>\n')).toBe(true)
    expect(looksLikeQlcFixtureDefinition(readQlcCorpus('eurolite-led-par64-rgb.qxf'))).toBe(true)
  })

  it.each([
    ['empty text', ''],
    ['whitespace', '  \n\t '],
    ['JSON', '{"name": "x", "channels": []}'],
    ['another XML root', '<Workspace></Workspace>'],
  ])('rejects %s', (_label, input) => {
    expect(looksLikeQlcFixtureDefinition(input)).toBe(false)
  })
})

describe('parseQlcFixtureDefinition: input handling', () => {
  it('rejects empty input, plain text and foreign XML with clear errors', () => {
    expect(() => parseQlcFixtureDefinition('')).toThrow('QLC+ fixture file missing FixtureDefinition root.')
    expect(() => parseQlcFixtureDefinition('hello <<<')).toThrow('Invalid QLC+ fixture XML.')
    expect(() => parseQlcFixtureDefinition('<Workspace/>')).toThrow('missing FixtureDefinition root')
    expect(() => parseQlcFixtureDefinition('<FixtureDefinition/>')).toThrow('missing FixtureDefinition root')
    expect(() => parseQlcFixtureDefinition('<FixtureDefinition>text only</FixtureDefinition>')).toThrow(
      'missing FixtureDefinition root'
    )
  })

  it('rejects a fixture without any mode', () => {
    expect(() =>
      parseQlcFixtureDefinition('<FixtureDefinition><Model>A</Model><Channel Name="R" Preset="IntensityRed"/></FixtureDefinition>')
    ).toThrow('QLC+ fixture file does not contain any modes.')
  })

  it('names single-mode fixtures after the model and multi-mode fixtures "Model (Mode)"', () => {
    expect(only(parseQlcFixtureDefinition(qxf('<Channel Name="R" Preset="IntensityRed"/>', numbered('R')))).name).toBe(
      'Test'
    )
    const multi = importCorpus('generic-rgbw.qxf')
    expect(multi.map((f) => f.name)).toEqual([
      'Generic RGBW (RGBW)',
      'Generic RGBW (WRGB)',
      'Generic RGBW (RGBW Dimmer)',
      'Generic RGBW (WRGB Dimmer)',
      'Generic RGBW (Dimmer RGBW)',
      'Generic RGBW (Dimmer WRGB)',
    ])
    expect(new Set(multi.map((f) => f.id)).size).toBe(multi.length)
  })

  it('uses Manufacturer and Model from the file, with fallbacks', () => {
    const f = only(importCorpus('eurolite-led-par64-rgb.qxf'))
    expect(f.manufacturer).toBe('Eurolite')
    expect(f.name).toBe('LED PAR64 RGB')
    const bare = only(
      parseQlcFixtureDefinition('<FixtureDefinition><Mode Name="m"><Channel Number="0">x</Channel></Mode></FixtureDefinition>', 'file.qxf')
    )
    expect(bare.manufacturer).toBe('Unknown')
    expect(bare.name).toBe('file.qxf')
  })

  it('names unnamed modes "Mode N"', () => {
    const out = parseQlcFixtureDefinition(
      '<FixtureDefinition><Model>M</Model><Mode><Channel Number="0">x</Channel></Mode><Mode Name="B"><Channel Number="0">x</Channel></Mode></FixtureDefinition>'
    )
    expect(out.map((f) => f.name)).toEqual(['M (Mode 1)', 'M (B)'])
  })
})

describe('parseQlcFixtureDefinition: Preset-based channels', () => {
  describe('Eurolite LED PAR64 RGB', () => {
    const f = only(importCorpus('eurolite-led-par64-rgb.qxf'))

    it('imports five channels in mode order', () => {
      expect(f.channels).toHaveLength(5)
    })

    it('maps IntensityRed/Green/Blue each to its own colour, not to the dimmer', () => {
      const hues = f.channels.slice(0, 3).map((c) => asType(c, 'color').color.hue)
      expect(hues).toEqual([0, 0.333, 0.667])
      f.channels.slice(0, 3).forEach((c) => expect(asType(c, 'color').color.saturation).toBe(1))
    })

    it('maps IntensityDimmer to master with a full range', () => {
      expect(asType(f.channels[3], 'master')).toMatchObject({ min: 0, max: 255, isOnOff: false })
    })

    it.fails('BUG-W2: a <Group>-based shutter channel with StrobeSlowToFast capabilities becomes a strobe that is open (0-10) when not strobing', () => {
      const strobe = asType(f.channels[4], 'strobe')
      expect(strobe.default_solid).toBeGreaterThanOrEqual(0)
      expect(strobe.default_solid).toBeLessThanOrEqual(10)
    })
  })

  describe('Generic RGBW (six channel orders)', () => {
    const modes = importCorpus('generic-rgbw.qxf')

    it('keeps each mode in its own channel order', () => {
      expect(modes.map((m) => m.channels.length)).toEqual([4, 4, 5, 5, 5, 5])
      expect(channelLabels(modeByName(modes, 'RGBW'))).toEqual([
        'color:color:0:1',
        'color:color:0.333:1',
        'color:color:0.667:1',
        'color:white:0:0',
      ])
      expect(channelLabels(modeByName(modes, 'WRGB'))[0]).toBe('color:white:0:0')
      expect(channelLabels(modeByName(modes, 'Dimmer WRGB'))[0]).toBe('master')
      expect(types(modeByName(modes, 'WRGB Dimmer'))[4]).toBe('master')
    })

    it('maps IntensityWhite to an unsaturated white colour channel', () => {
      const white = asType(modeByName(modes, 'RGBW').channels[3], 'color')
      expect(white.color).toMatchObject({ saturation: 0, kind: 'white' })
    })

    it('has exactly one master in the dimmer modes and none in the others', () => {
      const masters = modes.map((m) => types(m).filter((t) => t === 'master').length)
      expect(masters).toEqual([0, 0, 1, 1, 1, 1])
    })
  })

  describe('Robe ColorMix 240 AT (CMY, two modes)', () => {
    const modes = importCorpus('robe-colormix-240-at.qxf')
    const mode1 = modeByName(modes, 'Mode 1')
    const mode2 = modeByName(modes, 'Mode 2')

    it('has 11 and 8 channels', () => {
      expect([mode1.channels.length, mode2.channels.length]).toEqual([11, 8])
    })

    it('maps CMY intensity presets to cyan, magenta and yellow hues', () => {
      expect(channelLabels(mode1).slice(2, 5)).toEqual([
        'color:color:0.5:1',
        'color:color:0.833:1',
        'color:color:0.167:1',
      ])
    })

    it('maps NoFunction presets to a custom channel with the channel name', () => {
      expect(channelLabels(mode1)[1]).toBe('custom:No function 2')
    })

    it('maps the trailing Dimmer to master in both modes', () => {
      expect(types(mode1)[10]).toBe('master')
      expect(types(mode2)[7]).toBe('master')
    })

    it.fails('BUG-W2 + BUG-U3-28: the <Group>-based Shutter channel becomes a strobe whose not-strobing value is in an Open range (32-95), not Closed (0-31)', () => {
      const strobe = asType(mode1.channels[9], 'strobe')
      const open = (strobe.default_solid >= 32 && strobe.default_solid <= 95) || strobe.default_solid >= 224
      expect(open).toBe(true)
    })
  })

  describe('Synthetic preset mover (16-bit pan/tilt, wheels, two modes)', () => {
    const modes = importCorpus('synthetic-preset-mover.qxf')
    const m16 = modeByName(modes, '16bit')
    const m8 = modeByName(modes, '8bit')

    it('keeps channel counts and orders per mode', () => {
      expect([m16.channels.length, m8.channels.length]).toEqual([12, 8])
      expect(channelLabels(m16).slice(0, 4)).toEqual(['pan', 'pan-fine', 'tilt', 'tilt-fine'])
      expect(types(m8).slice(0, 4)).toEqual(['master', 'strobe', 'axis', 'axis'])
      expect(channelLabels(m8).slice(2, 4)).toEqual(['pan', 'tilt'])
    })

    it('links fine channels as fine axes, never as a second coarse axis', () => {
      const coarse = m16.channels.filter((c) => c.type === 'axis' && !c.isFine)
      const fine = m16.channels.filter((c) => c.type === 'axis' && c.isFine)
      expect([coarse.length, fine.length]).toEqual([2, 2])
    })

    it('does not map SpeedPanTilt as a pan axis', () => {
      expect(channelLabels(m16)[4]).toBe('custom:Pan/Tilt Speed')
      expect(channelLabels(m8)[6]).toBe('custom:Pan/Tilt Speed')
    })

    it('maps the master dimmer, keeps "Dimmer fine" as its own custom channel (not a second master)', () => {
      expect(types(m16)[5]).toBe('master')
      expect(channelLabels(m16)[6]).toBe('custom:Dimmer fine')
      expect(types(m16).filter((t) => t === 'master')).toHaveLength(1)
    })

    it('maps ShutterStrobeSlowFast to a strobe (solid 0 / strobe 255) and focus presets to focus', () => {
      expect(asType(m16.channels[7], 'strobe')).toMatchObject({ default_solid: 0, default_strobe: 255 })
      expect(types(m16)[10]).toBe('focus')
    })

    it('imports the gobo wheel with names and DMX bands in order', () => {
      const gobo = asType(m16.channels[9], 'goboMap')
      expect(gobo.gobos).toEqual([
        { name: 'Open', max: 31 },
        { name: 'Dots', max: 63 },
        { name: 'Stars', max: 95 },
        { name: 'Breakup', max: 127 },
      ])
    })

    it('imports NoFunction as a custom channel so the footprint is kept', () => {
      expect(channelLabels(m16)[11]).toBe('custom:Reserved')
    })

    it('keeps the colour wheel as a colorMap channel in both modes', () => {
      expect(types(m16)[8]).toBe('colorMap')
      expect(types(m8)[4]).toBe('colorMap')
    })

    it.fails('BUG-W2: every wheel capability (incl. Open, Orange and Rainbow) keeps its DMX band', () => {
      const wheel = asType(m16.channels[8], 'colorMap')
      expect(wheel.colors.map((c) => c.max)).toEqual([19, 39, 79, 99, 119, 139, 159, 255])
    })

    it.fails('BUG-W2: an unknown colour (Orange) does not enlarge the band of the next colour (Blue)', () => {
      const wheel = asType(m16.channels[8], 'colorMap')
      const blue = wheel.colors.find((c) => Math.abs(c.hue - 0.667) < 0.01)
      expect(blue?.max).toBe(99)
      // Blue must start at 80: the entry before it ends at 79.
      const index = blue ? wheel.colors.indexOf(blue) : -1
      expect(index).toBeGreaterThan(0)
      expect(wheel.colors[index - 1].max).toBe(79)
    })
  })

  describe('wheel colour recognition', () => {
    const wheelOf = (...slots: Array<[number, string]>) =>
      asType(
        only(
          parseQlcFixtureDefinition(
            qxf(
              `<Channel Name="W" Preset="ColorWheel">${slots
                .map(([max, text], i) => `<Capability Min="${i === 0 ? 0 : slots[i - 1][0] + 1}" Max="${max}">${text}</Capability>`)
                .join('')}</Channel>`,
              numbered('W')
            )
          )
        ).channels[0],
        'colorMap'
      )

    it('recognises primary and secondary colour names inside longer labels', () => {
      const wheel = wheelOf([9, 'Red'], [19, 'Light Blue'], [29, 'Dark Green'], [39, 'Yellow'], [49, 'Magenta'], [59, 'Cyan'])
      expect(wheel.colors.map((c) => c.hue)).toEqual([0, 0.667, 0.333, 0.167, 0.833, 0.5])
      expect(wheel.colors.every((c) => c.saturation === 1)).toBe(true)
    })

    it('turns white and amber slots into white/amber kinds', () => {
      const wheel = wheelOf([9, 'White'], [19, 'Warm White'], [29, 'Amber'])
      expect(wheel.colors.map((c) => c.kind)).toEqual(['white', 'warmWhite', 'amber'])
    })

    it('sorts bands by upper bound', () => {
      const wheel = wheelOf([29, 'Blue'], [9, 'Red'])
      expect(wheel.colors.map((c) => c.max)).toEqual([9, 29])
    })

    it('yields a valid, non-empty colour map even when no slot name is recognised', () => {
      const wheel = wheelOf([9, 'Chartreuse'], [19, 'Puce'])
      expect(wheel.colors.length).toBeGreaterThanOrEqual(1)
      expect(fixtureProblems({ ...only(importCorpus('eurolite-led-par64-rgb.qxf')), channels: [wheel] })).toEqual([])
    })

    it.fails('BUG-W2: an unrecognised colour keeps its slot (Orange between Red and Blue)', () => {
      const wheel = wheelOf([9, 'Red'], [19, 'Orange'], [29, 'Blue'])
      expect(wheel.colors.map((c) => c.max)).toEqual([9, 19, 29])
    })

    it.fails('BUG-W2: "Open" is a white slot and is not dropped', () => {
      const wheel = wheelOf([9, 'Open'], [19, 'Red'])
      expect(wheel.colors.map((c) => c.max)).toEqual([9, 19])
      expect(wheel.colors[0].saturation).toBe(0)
    })

    it.fails('BUG-W2: "Mauve" is not mistaken for a UV slot ("uv" substring)', () => {
      const wheel = wheelOf([9, 'Red'], [19, 'Mauve'])
      expect(wheel.colors.map((c) => c.kind)).not.toContain('uv')
    })

    it('recognises a genuine UV slot', () => {
      const wheel = wheelOf([9, 'Red'], [19, 'UV'])
      expect(wheel.colors.map((c) => c.kind)).toEqual(['color', 'uv'])
    })
  })

  describe('fine channels and presets', () => {
    it('maps PositionPan/PositionPanFine/PositionTilt/PositionTiltFine and X/Y axis presets', () => {
      const f = only(
        parseQlcFixtureDefinition(
          qxf(
            ['Pan:PositionPan', 'PanF:PositionPanFine', 'Tilt:PositionTilt', 'TiltF:PositionTiltFine', 'X:PositionXAxis', 'Y:PositionYAxis']
              .map((s) => `<Channel Name="${s.split(':')[0]}" Preset="${s.split(':')[1]}"/>`)
              .join(''),
            numbered('Pan', 'PanF', 'Tilt', 'TiltF', 'X', 'Y')
          )
        )
      )
      expect(channelLabels(f)).toEqual(['pan', 'pan-fine', 'tilt', 'tilt-fine', 'pan', 'tilt'])
    })

    it('keeps fine intensity channels as custom channels carrying the channel name', () => {
      const f = only(
        parseQlcFixtureDefinition(
          qxf(
            '<Channel Name="Red fine" Preset="IntensityRedFine"/><Channel Name="Dim fine" Preset="IntensityMasterDimmerFine"/>',
            numbered('Red fine', 'Dim fine')
          )
        )
      )
      expect(channelLabels(f)).toEqual(['custom:Red fine', 'custom:Dim fine'])
    })

    it('maps ShutterStrobeFastSlow to an inverted strobe', () => {
      const f = only(
        parseQlcFixtureDefinition(qxf('<Channel Name="S" Preset="ShutterStrobeFastSlow"/>', numbered('S')))
      )
      expect(asType(f.channels[0], 'strobe')).toMatchObject({ default_solid: 255, default_strobe: 0 })
    })

    it('maps CMY, white, amber and a prism wheel preset', () => {
      const f = only(
        parseQlcFixtureDefinition(
          qxf(
            `<Channel Name="C" Preset="IntensityCyan"/><Channel Name="M" Preset="IntensityMagenta"/><Channel Name="Y" Preset="IntensityYellow"/>
             <Channel Name="W" Preset="IntensityWhite"/><Channel Name="A" Preset="IntensityAmber"/>
             <Channel Name="P" Preset="PrismWheel"><Capability Min="0" Max="9">Open</Capability><Capability Min="10" Max="255">3 facet</Capability></Channel>`,
            numbered('C', 'M', 'Y', 'W', 'A', 'P')
          )
        )
      )
      expect(types(f)).toEqual(['color', 'color', 'color', 'color', 'color', 'prismMap'])
      expect(asType(f.channels[4], 'color').color.hue).toBe(0.12)
      expect(asType(f.channels[5], 'prismMap').prisms).toEqual([
        { name: 'Open', max: 9 },
        { name: '3 facet', max: 255 },
      ])
    })

    it('treats unrecognised presets as custom channels with the original name', () => {
      const f = only(
        parseQlcFixtureDefinition(
          qxf('<Channel Name="Hue" Preset="IntensityHue"/><Channel Name="Z" Preset="BeamZoomSmallBig"/>', numbered('Hue', 'Z'))
        )
      )
      expect(channelLabels(f)).toEqual(['custom:Hue', 'custom:Z'])
    })

    it('maps BeamFocus presets to focus with a full range', () => {
      const f = only(parseQlcFixtureDefinition(qxf('<Channel Name="F" Preset="BeamFocusFarNear"/>', numbered('F'))))
      expect(asType(f.channels[0], 'focus')).toMatchObject({ min: 0, max: 255, default: 0 })
    })

    it.fails('BUG-U3-14: IntensityUV is a controllable UV colour channel, not a dead custom channel', () => {
      const f = only(
        parseQlcFixtureDefinition(qxf('<Channel Name="Black light" Preset="IntensityUV"/>', numbered('Black light')))
      )
      expect(f.channels[0].type).toBe('color')
      expect(f.channels[0].type === 'color' && f.channels[0].color.kind).toBe('uv')
    })

    it.fails('BUG-U3-14: IntensityLime and IntensityIndigo are colour channels', () => {
      const f = only(
        parseQlcFixtureDefinition(
          qxf('<Channel Name="L" Preset="IntensityLime"/><Channel Name="I" Preset="IntensityIndigo"/>', numbered('L', 'I'))
        )
      )
      expect(types(f)).toEqual(['color', 'color'])
    })

    it.fails('BUG-U3-14: an IntensityUV channel keeps the channel name it was given', () => {
      const f = only(
        parseQlcFixtureDefinition(qxf('<Channel Name="Black light" Preset="IntensityUV"/>', numbered('Black light')))
      )
      expect(channelLabels(f)[0]).not.toBe('custom:UV')
    })
  })
})

describe('parseQlcFixtureDefinition: older <Group>-based channels (QLC+ 4 era)', () => {
  const modes = importCorpus('synthetic-group-based.qxf')
  const standard = modeByName(modes, 'Standard')
  const rgb = modeByName(modes, 'RGB')

  it('imports both modes with the right channel counts', () => {
    expect([standard.channels.length, rgb.channels.length]).toEqual([9, 4])
  })

  it.fails('BUG-W2: Group Pan / Byte 0 is the coarse pan axis and Byte 1 its fine channel', () => {
    expect(channelLabels(standard).slice(0, 4)).toEqual(['pan', 'pan-fine', 'tilt', 'tilt-fine'])
  })

  it.fails('BUG-W2: Group Intensity + Colour Red/Green/Blue are colour channels', () => {
    expect(channelLabels(rgb).slice(0, 3)).toEqual([
      'color:color:0:1',
      'color:color:0.333:1',
      'color:color:0.667:1',
    ])
  })

  it.fails('BUG-W2: a Group Intensity channel without colour is the master dimmer', () => {
    expect(types(rgb)[3]).toBe('master')
  })

  it.fails('BUG-W2: Group Shutter channels with strobe capabilities are strobes that are open (0-9) when not strobing', () => {
    const strobe = asType(standard.channels[6], 'strobe')
    expect(strobe.default_solid).toBeGreaterThanOrEqual(0)
    expect(strobe.default_solid).toBeLessThanOrEqual(9)
  })

  it.fails('BUG-U3-28: a Preset shutter whose DMX 0 is "Closed" does not import with 0 as its not-strobing value', () => {
    const f = only(
      parseQlcFixtureDefinition(
        qxf(
          `<Channel Name="Shutter" Preset="ShutterStrobeSlowFast">
            <Capability Min="0" Max="9" Preset="ShutterClose">Closed</Capability>
            <Capability Min="10" Max="19" Preset="ShutterOpen">Open</Capability>
            <Capability Min="20" Max="255" Preset="StrobeSlowToFast">Strobe</Capability>
          </Channel>`,
          numbered('Shutter')
        )
      )
    )
    const strobe = asType(f.channels[0], 'strobe')
    expect(strobe.default_solid).toBeGreaterThanOrEqual(10)
    expect(strobe.default_solid).toBeLessThanOrEqual(19)
  })

  it.fails('BUG-W2: Group Colour channels become a colorMap with one entry per capability', () => {
    const wheel = asType(standard.channels[7], 'colorMap')
    expect(wheel.colors.map((c) => c.max)).toEqual([14, 29, 44, 59, 74, 255])
  })

  it.fails('BUG-W2: Group Gobo channels become a goboMap with one entry per capability', () => {
    const gobo = asType(standard.channels[8], 'goboMap')
    expect(gobo.gobos.map((g) => g.max)).toEqual([15, 31, 255])
  })

  it('does not treat Group Speed as a pan/tilt axis', () => {
    expect(types(standard)[4]).not.toBe('axis')
  })
})

describe('parseQlcFixtureDefinition: real <Group>-based fixtures from the corpus', () => {
  it('Futurelight DJScan250 imports six channels with pan and tilt first', () => {
    const f = only(importCorpus('futurelight-djscan250.qxf'))
    expect(f.channels).toHaveLength(6)
    expect(channelLabels(f).slice(0, 2)).toEqual(['pan', 'tilt'])
  })

  it('guard: the ClubScan multi-function Shutter (Closed/Dimmer/Open/Strobe/Reset) is never a master dimmer', () => {
    // Half master would land in its Reset range, so a "Group Intensity -> master" fix must not claim it.
    const f = only(importCorpus('robe-clubscan-250ct.qxf'))
    expect(types(f)[5]).not.toBe('master')
  })

  it('Robe ClubScan 250 CT imports six channels and keeps the mode order', () => {
    const f = only(importCorpus('robe-clubscan-250ct.qxf'))
    expect(f.channels).toHaveLength(6)
    expect(channelLabels(f).slice(0, 2)).toEqual(['pan', 'tilt'])
  })

  it.fails('BUG-W2: the ClubScan "Colour" and "Gobo" channels become colour and gobo wheels', () => {
    const f = only(importCorpus('robe-clubscan-250ct.qxf'))
    expect(types(f).slice(2, 4)).toEqual(['colorMap', 'goboMap'])
  })

  it.fails('BUG-W2: the ClubScan colour wheel keeps all 22 slots, unknown names included', () => {
    const f = only(importCorpus('robe-clubscan-250ct.qxf'))
    const wheel = asType(f.channels[2], 'colorMap')
    expect(wheel.colors).toHaveLength(22)
  })

  it.fails('BUG-W2: the DJScan250 "Colour" and "Gobo Selection" channels become colour and gobo wheels', () => {
    const f = only(importCorpus('futurelight-djscan250.qxf'))
    expect(types(f).slice(2, 4)).toEqual(['colorMap', 'goboMap'])
  })
})

describe('parseQlcFixtureDefinition: mode channel entries', () => {
  const pool = '<Channel Name="R" Preset="IntensityRed"/><Channel Name="G" Preset="IntensityGreen"/>'

  it('keeps document order for sequentially numbered channels', () => {
    const f = only(parseQlcFixtureDefinition(qxf(pool, numbered('G', 'R'))))
    expect(channelLabels(f)).toEqual(['color:color:0.333:1', 'color:color:0:1'])
  })

  it('imports unknown channel references as custom channels with the referenced name', () => {
    const f = only(parseQlcFixtureDefinition(qxf(pool, numbered('R', 'Ghost'))))
    expect(channelLabels(f)).toEqual(['color:color:0:1', 'custom:Ghost'])
  })

  it('falls back to "Channel N" for an empty <Channel/> element', () => {
    const f = only(parseQlcFixtureDefinition(qxf(pool, '<Channel/>')))
    expect(channelLabels(f)).toEqual(['custom:Channel 1'])
  })

  it.fails('BUG-U3-11: channels are placed by their Number attribute, not document order', () => {
    const f = only(
      parseQlcFixtureDefinition(
        qxf(pool, '<Channel Number="1">G</Channel><Channel Number="0">R</Channel>')
      )
    )
    expect(channelLabels(f)).toEqual(['color:color:0:1', 'color:color:0.333:1'])
  })

  it.fails('BUG-U3-12: a mode <Channel> with no attributes still resolves its channel by name', () => {
    const f = only(parseQlcFixtureDefinition(qxf(pool, '<Channel>R</Channel><Channel>G</Channel>')))
    expect(channelLabels(f)).toEqual(['color:color:0:1', 'color:color:0.333:1'])
  })

  it.fails('BUG-U3-08: a mode with no channels is skipped or rejected rather than imported as 0 channels', () => {
    let result: FixtureType[] = []
    try {
      result = parseQlcFixtureDefinition(
        '<FixtureDefinition><Model>A</Model><Mode Name="empty"/><Mode Name="real"><Channel Number="0">x</Channel></Mode></FixtureDefinition>'
      )
    } catch (err) {
      // A rejection is fine, but it must be a clear Error about the mode, not a crash.
      expect(err).toBeInstanceOf(Error)
      expect(err).not.toBeInstanceOf(TypeError)
      expect((err as Error).message).toMatch(/mode|channel/i)
    }
    expect(result.every((f) => f.channels.length > 0)).toBe(true)
  })
})

describe('parseQlcFixtureDefinition: Head definitions and name traps', () => {
  const f = only(importCorpus('synthetic-heads-and-traps.qxf'))

  it('imports all 14 mode channels in order, Head blocks not counted as channels', () => {
    expect(f.channels).toHaveLength(14)
    expect(types(f)[0]).toBe('master')
    expect(channelLabels(f).slice(1, 7)).toEqual([
      'color:color:0:1',
      'color:color:0.333:1',
      'color:color:0.667:1',
      'color:color:0:1',
      'color:color:0.333:1',
      'color:color:0.667:1',
    ])
  })

  it('keeps names that merely contain "pan"/"red"/"uv" as ordinary custom channels', () => {
    const labels = channelLabels(f)
    expect(labels[7]).toBe('custom:Expansion')
    expect(labels[8]).toBe('custom:Predefined programs')
    expect(labels[9]).toBe('custom:Mauve')
    expect(labels[10]).toBe('custom:Speed')
  })

  it('maps ShutterStrobeFastSlow and IntensityAmber', () => {
    expect(types(f)[11]).toBe('strobe')
    expect(asType(f.channels[13], 'color').color.hue).toBe(0.12)
  })

  it.fails('BUG-U3-15: <Head> definitions become subFixtures that group each head\'s channels', () => {
    expect(f.subFixtures).toHaveLength(2)
    expect(f.subFixtures.map((s) => s.channels)).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ])
  })
})

describe('parseQlcFixtureDefinition: untrusted and malformed input', () => {
  it.each(qlcCorpusFiles())('%s: every imported channel has finite, in-range values', (file) => {
    for (const f of importCorpus(file)) {
      expect(fixtureProblems(f), f.name).toEqual([])
    }
  })

  it('clamps huge and negative capability limits into 0..255', () => {
    const f = only(
      parseQlcFixtureDefinition(
        qxf(
          '<Channel Name="C" Preset="GoboWheel"><Capability Min="0" Max="99999">A</Capability><Capability Min="-5" Max="-2">B</Capability><Capability Min="x" Max="NaN">C</Capability></Channel>',
          numbered('C')
        )
      )
    )
    expect(fixtureProblems(f)).toEqual([])
    const gobo = asType(f.channels[0], 'goboMap')
    expect(gobo.gobos.map((g) => g.name).sort()).toEqual(['A', 'B', 'C'])
  })

  it('survives capabilities without attributes or text', () => {
    const f = only(
      parseQlcFixtureDefinition(
        qxf(
          '<Channel Name="C" Preset="GoboWheel"><Capability/><Capability>text only</Capability><Capability Min="0" Max="5"/></Channel>' +
            '<Channel Name="W" Preset="ColorWheel"><Capability/><Capability Min="0" Max="5"/></Channel>',
          numbered('C', 'W')
        )
      )
    )
    expect(fixtureProblems(f)).toEqual([])
  })

  it('survives a wheel preset without any capability', () => {
    const f = only(
      parseQlcFixtureDefinition(
        qxf(
          '<Channel Name="C" Preset="GoboWheel"/><Channel Name="W" Preset="ColorWheel"/><Channel Name="P" Preset="PrismWheel"/>',
          numbered('C', 'W', 'P')
        )
      )
    )
    expect(fixtureProblems(f)).toEqual([])
    expect(types(f)).toEqual(['goboMap', 'colorMap', 'prismMap'])
  })

  it('imports unicode and markup-heavy names unchanged', () => {
    const f = only(
      parseQlcFixtureDefinition(
        qxf(
          '<Channel Name="Rötte 灯 🔥" Preset="Custom"/><Channel Name="A &amp; B &lt;x&gt;" Preset="Custom"/>',
          numbered('Rötte 灯 🔥', 'A &amp; B &lt;x&gt;'),
          '',
          'Lumière Ünï 灯'
        )
      )
    )
    expect(f.name).toBe('Lumière Ünï 灯')
    expect(channelLabels(f)).toEqual(['custom:Rötte 灯 🔥', 'custom:A & B <x>'])
  })

  it('does not expand DOCTYPE entities (no billion-laughs amplification)', () => {
    const xml =
      '<?xml version="1.0"?><!DOCTYPE FixtureDefinition [<!ENTITY a "AAAAAAAAAAAAAAAA"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]>' +
      '<FixtureDefinition><Model>&b;</Model><Mode Name="m"><Channel Number="0">x</Channel></Mode></FixtureDefinition>'
    const f = only(parseQlcFixtureDefinition(xml))
    expect(f.name.length).toBeLessThan(50)
  })

  it('resolves two pool channels with the same name consistently to one of the definitions, without crashing', () => {
    const f = only(
      parseQlcFixtureDefinition(
        qxf('<Channel Name="X" Preset="IntensityRed"/><Channel Name="X" Preset="IntensityBlue"/>', numbered('X', 'X'))
      )
    )
    expect(f.channels).toHaveLength(2)
    // Which definition wins is not specified; both references must agree and be one of the two.
    expect(f.channels[0]).toEqual(f.channels[1])
    expect(['color:color:0:1', 'color:color:0.667:1']).toContain(channelLabels(f)[0])
    expect(fixtureProblems(f)).toEqual([])
  })

  it('copes with a mode that references the same channel many times', () => {
    const names = Array(600).fill('R')
    const f = only(parseQlcFixtureDefinition(qxf('<Channel Name="R" Preset="IntensityRed"/>', numbered(...names))))
    expect(f.channels).toHaveLength(600)
  })

  it('does not return NaN values for empty Min/Max attributes', () => {
    const f = only(
      parseQlcFixtureDefinition(
        qxf(
          '<Channel Name="C" Preset="ColorWheel"><Capability Min="" Max="">Red</Capability><Capability Min="" Max="">Blue</Capability></Channel>',
          numbered('C')
        )
      )
    )
    expect(fixtureProblems(f)).toEqual([])
  })

  it.fails('BUG-U3-13: a purely numeric model name is kept as text', () => {
    const f = only(
      parseQlcFixtureDefinition(qxf('<Channel Name="R" Preset="IntensityRed"/>', numbered('R'), '', '575'))
    )
    expect(f.name).toBe('575')
  })

  it.fails('BUG-U3-13: a mode channel referencing a purely numeric channel name still resolves', () => {
    const f = only(
      parseQlcFixtureDefinition(
        qxf('<Channel Name="1" Preset="IntensityRed"/><Channel Name="2" Preset="IntensityGreen"/>', numbered('1', '2'))
      )
    )
    expect(channelLabels(f)).toEqual(['color:color:0:1', 'color:color:0.333:1'])
  })

  it.fails('BUG-U3-13: a numeric capability label is kept as the gobo name', () => {
    const f = only(
      parseQlcFixtureDefinition(
        qxf(
          '<Channel Name="G" Preset="GoboWheel"><Capability Min="0" Max="9">42</Capability><Capability Min="10" Max="19">Open</Capability></Channel>',
          numbered('G')
        )
      )
    )
    expect(asType(f.channels[0], 'goboMap').gobos[0].name).toBe('42')
  })

  it.fails('BUG-U3-16: a channel called "constructor" keeps its name when it is only referenced by a mode', () => {
    const f = only(parseQlcFixtureDefinition(qxf('', numbered('constructor', 'toString'))))
    expect(channelLabels(f)).toEqual(['custom:constructor', 'custom:toString'])
  })
})
