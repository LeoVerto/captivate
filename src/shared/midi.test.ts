import { describe, expect, it } from 'vitest'
import { midiInputID, parseMessage, type MidiMessage } from './midi'
import { mulberry32 } from 'test/helpers/determinism'

const parse = (...bytes: number[]) => parseMessage(bytes as never)

describe('parseMessage: channel voice messages (MIDI 1.0)', () => {
  it('parses Note On with channel, note and velocity', () => {
    expect(parse(0x93, 60, 100)).toEqual({ type: 'On', number: 60, velocity: 100, channel: 3 })
  })

  it('parses Note Off', () => {
    expect(parse(0x85, 61, 64)).toEqual({ type: 'Off', number: 61, channel: 5 })
  })

  it('parses Control Change with 0..127 values', () => {
    expect(parse(0xb0, 7, 0)).toEqual({ type: 'CC', number: 7, value: 0, channel: 0 })
    expect(parse(0xbf, 127, 127)).toEqual({ type: 'CC', number: 127, value: 127, channel: 15 })
  })

  it('decodes all 16 channels for all three message kinds', () => {
    for (let ch = 0; ch < 16; ch++) {
      expect(parse(0x80 | ch, 1, 0)).toMatchObject({ type: 'Off', channel: ch })
      expect(parse(0x90 | ch, 1, 1)).toMatchObject({ type: 'On', channel: ch })
      expect(parse(0xb0 | ch, 1, 1)).toMatchObject({ type: 'CC', channel: ch })
    }
  })

  it('maps every CC number 0..127 and value 0..127 without loss', () => {
    for (let n = 0; n < 128; n++) {
      expect(parse(0xb0, n, 127 - n)).toMatchObject({ number: n, value: 127 - n })
    }
  })

  it('ignores messages the app does not use (no program change / pitch bend / aftertouch)', () => {
    for (const status of [0xa0, 0xc0, 0xd0, 0xe0, 0xaf, 0xcf, 0xdf, 0xef]) {
      expect(parse(status, 1, 2), status.toString(16)).toBeNull()
    }
  })

  it('ignores system messages (sysex, clock, start/stop, active sensing, reset)', () => {
    for (const status of [0xf0, 0xf1, 0xf2, 0xf3, 0xf6, 0xf7, 0xf8, 0xfa, 0xfb, 0xfc, 0xfe, 0xff]) {
      expect(parse(status, 1, 2), status.toString(16)).toBeNull()
    }
  })

  it('treats a leading data byte as invalid (no status byte): cannot be parsed', () => {
    for (const first of [0x00, 0x20, 0x3c, 0x40, 0x7f]) {
      expect(parse(first, 60, 100), first.toString(16)).toBeNull()
    }
  })

  it('returns null for an empty message', () => {
    expect(parseMessage([] as never)).toBeNull()
  })
})

describe('SAFE/W6: Note On with velocity 0 is Note Off (MIDI 1.0 sec. 2)', () => {
  it.fails('BUG-W6: [0x90, note, 0] parses as Off', () => {
    expect(parse(0x90, 60, 0)).toEqual({ type: 'Off', number: 60, channel: 0 })
  })

  it('Note On with velocity 1 is still a Note On', () => {
    expect(parse(0x90, 60, 1)).toMatchObject({ type: 'On', velocity: 1 })
  })
})

describe('malformed MIDI input must be rejected, not half-parsed', () => {
  it.fails('BUG-U5-10: truncated Note On / CC messages return null', () => {
    expect(parse(0x90)).toBeNull()
    expect(parse(0x90, 60)).toBeNull()
    expect(parse(0xb0, 7)).toBeNull()
    expect(parse(0xb0)).toBeNull()
  })

  it.fails('BUG-U5-10: data bytes above 127 return null', () => {
    expect(parse(0x90, 200, 100)).toBeNull()
    expect(parse(0xb0, 7, 255)).toBeNull()
    expect(parse(0xb0, 128, 1)).toBeNull()
  })

  it('never throws on random byte strings (seeded fuzz) and only returns well-formed messages', () => {
    const rng = mulberry32(99)
    const kinds = new Set(['On', 'Off', 'CC'])
    for (let i = 0; i < 20000; i++) {
      const len = Math.floor(rng() * 6)
      const bytes = Array.from({ length: len }, () => Math.floor(rng() * 256))
      const out = parseMessage(bytes as never)
      if (out === null) continue
      expect(kinds.has(out.type)).toBe(true)
      expect(out.channel).toBeGreaterThanOrEqual(0)
      expect(out.channel).toBeLessThanOrEqual(15)
    }
  })

  it('does not throw for non-numeric / non-integer bytes', () => {
    for (const msg of [[NaN, 1, 2], [undefined, 1, 2], [144.5, 60, 100], [-1, 1, 2], [300, 1, 2]]) {
      expect(() => parseMessage(msg as never)).not.toThrow()
    }
  })
})

describe('MIDI sanity: unsupported features', () => {
  it('14-bit CC (MSB 0-31 / LSB 32-63) is not combined: each CC is a separate control', () => {
    const msb = parse(0xb0, 1, 64) as MidiMessage
    const lsb = parse(0xb0, 33, 10) as MidiMessage
    expect(midiInputID(msb)).not.toBe(midiInputID(lsb))
  })
})

describe('midiInputID', () => {
  it('encodes channel and number, notes and CCs in separate namespaces', () => {
    expect(midiInputID({ type: 'On', channel: 0, number: 70, velocity: 1 })).toBe('0note70')
    expect(midiInputID({ type: 'Off', channel: 0, number: 70 })).toBe('0note70')
    expect(midiInputID({ type: 'CC', channel: 0, number: 1, value: 0 })).toBe('0cc1')
    expect(midiInputID({ type: 'CC', channel: 15, number: 127, value: 0 })).toBe('15cc127')
  })

  it('a note and a CC with the same number never collide, and channels never collide', () => {
    const ids = new Set<string>()
    for (let ch = 0; ch < 16; ch++) {
      for (let n = 0; n < 128; n++) {
        ids.add(midiInputID({ type: 'On', channel: ch, number: n, velocity: 1 }))
        ids.add(midiInputID({ type: 'CC', channel: ch, number: n, value: 0 }))
      }
    }
    expect(ids.size).toBe(16 * 128 * 2)
  })

  it('does not collide across the channel/number digit boundary ("1"+"23" vs "12"+"3")', () => {
    const a = midiInputID({ type: 'CC', channel: 1, number: 23, value: 0 })
    const b = midiInputID({ type: 'CC', channel: 12, number: 3, value: 0 })
    expect(a).not.toBe(b)
  })

  it('OSC addresses (start with "/") share the id namespace without colliding with MIDI ids', () => {
    expect(midiInputID({ type: 'CC', channel: 0, number: 1, value: 0 }).startsWith('/')).toBe(false)
  })

  it('Off and On for one note share an id (so Off can release what On pressed)', () => {
    expect(midiInputID({ type: 'Off', channel: 2, number: 9 })).toBe(
      midiInputID({ type: 'On', channel: 2, number: 9, velocity: 5 })
    )
  })
})
