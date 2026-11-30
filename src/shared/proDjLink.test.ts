import { describe, expect, it } from 'vitest'
import {
  PRO_DJ_LINK_MAGIC,
  chooseProDjFollow,
  formatProDjBpm,
  formatProDjPitch,
  initProDjLinkStatus,
  isProDjDeviceFollowed,
  isProDjMagic,
  parseProDjAnnounce,
  parseProDjBeat,
  parseProDjStatus,
  proDjBeatWindowMs,
  proDjEffectiveBpm,
  proDjKindFromType,
  proDjPitchMultiplier,
  proDjPitchPercent,
  proDjPlayLabel,
  proDjStatusLine,
  readProDjName,
  type ProDjFollowCandidate,
} from './proDjLink'
import { mulberry32 } from 'test/helpers/determinism'

// ---------------------------------------------------------------------------
// Hand-built packets following the layouts in the module header
// (beat-link / dysentery): see src/shared/proDjLink.ts.
// ---------------------------------------------------------------------------

function header(type: number, length: number, name = 'CDJ-2000NXS2', nameOffset = 0x0b): Buffer {
  const b = Buffer.alloc(length)
  b.write(PRO_DJ_LINK_MAGIC, 0, 'ascii')
  b[0x0a] = type
  b.write(name, nameOffset, 'ascii')
  return b
}

function announce(opts: { id?: number; kind?: number; name?: string; mac?: number[] } = {}): Buffer {
  const b = header(0x06, 0x36, opts.name ?? 'CDJ-3000', 0x0c)
  b[0x24] = opts.id ?? 2
  b[0x25] = opts.kind ?? 0x01
  ;(opts.mac ?? [0xaa, 0xbb, 0xcc, 0x01, 0x02, 0x0f]).forEach((v, i) => (b[0x26 + i] = v))
  return b
}

function beat(opts: { id?: number; bpm100?: number; pitch?: number; beatInBar?: number; name?: string } = {}): Buffer {
  const b = header(0x28, 0x60, opts.name ?? 'CDJ-2000NXS2')
  b[0x21] = opts.id ?? 1
  const pitch = opts.pitch ?? 0x100000
  b[0x55] = (pitch >> 16) & 0xff
  b[0x56] = (pitch >> 8) & 0xff
  b[0x57] = pitch & 0xff
  b.writeUInt16BE(opts.bpm100 ?? 12800, 0x5a)
  b[0x5c] = opts.beatInBar ?? 1
  return b
}

function status(
  opts: {
    id?: number
    playState?: number
    flags?: number
    bpm100?: number
    pitch?: number
    beatInBar?: number
    type?: number
    length?: number
  } = {}
): Buffer {
  const b = header(opts.type ?? 0x0a, opts.length ?? 0xd4)
  b[0x21] = opts.id ?? 1
  b[0x7b] = opts.playState ?? 0x03
  b[0x89] = opts.flags ?? 0
  b.writeUInt16BE(opts.bpm100 ?? 12800, 0x92)
  const pitch = opts.pitch ?? 0x100000
  b[0x99] = (pitch >> 16) & 0xff
  b[0x9a] = (pitch >> 8) & 0xff
  b[0x9b] = pitch & 0xff
  b[0xa6] = opts.beatInBar ?? 1
  return b
}

describe('pitch / BPM maths', () => {
  it('0x100000 is 0 % (x1.0), 0x200000 is +100 %, 0 is stopped', () => {
    expect(proDjPitchMultiplier(0x10, 0x00, 0x00)).toBe(1)
    expect(proDjPitchMultiplier(0x20, 0x00, 0x00)).toBe(2)
    expect(proDjPitchMultiplier(0, 0, 0)).toBe(0)
    expect(proDjPitchPercent(1)).toBe(0)
    expect(proDjPitchPercent(1.08)).toBeCloseTo(8, 9)
  })

  it('masks each byte to 8 bits', () => {
    expect(proDjPitchMultiplier(0x110, 0x100, 0x100)).toBe(proDjPitchMultiplier(0x10, 0x00, 0x00))
  })

  it('effective BPM is track x pitch, null outside 20..300 or for invalid input', () => {
    expect(proDjEffectiveBpm(128, 1)).toBe(128)
    expect(proDjEffectiveBpm(100, 1.08)).toBeCloseTo(108, 9)
    expect(proDjEffectiveBpm(128, 0)).toBeNull()
    expect(proDjEffectiveBpm(0, 1)).toBeNull()
    expect(proDjEffectiveBpm(NaN, 1)).toBeNull()
    expect(proDjEffectiveBpm(10, 1)).toBeNull()
    expect(proDjEffectiveBpm(250, 1.5)).toBeNull()
    expect(proDjEffectiveBpm(20, 1)).toBe(20)
    expect(proDjEffectiveBpm(300, 1)).toBe(300)
  })

  it('beat window scales with tempo, clamped to 0.8..2.5 s; unknown tempo is 1.5 s', () => {
    expect(proDjBeatWindowMs(null)).toBe(1500)
    expect(proDjBeatWindowMs(10)).toBe(1500)
    expect(proDjBeatWindowMs(NaN)).toBe(1500)
    expect(proDjBeatWindowMs(120)).toBeCloseTo(1100, 6)
    expect(proDjBeatWindowMs(300)).toBe(800)
    expect(proDjBeatWindowMs(25)).toBe(2500)
  })
})

describe('device kinds and labels', () => {
  it('classifies by type byte and device id', () => {
    expect(proDjKindFromType(0x01, 1)).toBe('player')
    expect(proDjKindFromType(0x03, 33)).toBe('mixer')
    expect(proDjKindFromType(0x00, 33)).toBe('mixer')
    expect(proDjKindFromType(0x04, 5)).toBe('rekordbox')
    expect(proDjKindFromType(0x00, 6)).toBe('player')
    expect(proDjKindFromType(0x00, 7)).toBe('other')
  })

  it('labels play states, falling back to the playing flag for unknown states', () => {
    expect(proDjPlayLabel(0x03, false)).toBe('Playing')
    expect(proDjPlayLabel(0x04, false)).toBe('Looping')
    expect(proDjPlayLabel(0x05, true)).toBe('Paused')
    expect(proDjPlayLabel(0x11, false)).toBe('Ended')
    expect(proDjPlayLabel(0xee, true)).toBe('Playing')
    expect(proDjPlayLabel(0xee, false)).toBe('Idle')
    expect(proDjPlayLabel(null, true)).toBe('Playing')
    expect(proDjPlayLabel(null, false)).toBe('Idle')
  })
})

describe('magic and names', () => {
  it('detects the 10-byte magic', () => {
    expect(isProDjMagic(announce())).toBe(true)
    expect(isProDjMagic(Buffer.from('Qspt1WmJO'))).toBe(false)
    expect(isProDjMagic(Buffer.from('Qspt1WmJOX'))).toBe(false)
    expect(isProDjMagic(Buffer.alloc(0))).toBe(false)
  })

  it('reads a NUL-padded 20-byte name, trimmed, and returns "" when truncated', () => {
    const b = Buffer.alloc(0x40)
    b.write('  CDJ-900  ', 0x0c, 'ascii')
    expect(readProDjName(b, 0x0c)).toBe('CDJ-900')
    expect(readProDjName(b.subarray(0, 0x1f), 0x0c)).toBe('')
  })
})

describe('parseProDjAnnounce (UDP 50000, 0x36 bytes)', () => {
  it('parses id, name, kind and MAC', () => {
    expect(parseProDjAnnounce(announce({ id: 3, kind: 0x01, name: 'CDJ-3000' }))).toEqual({
      id: 3,
      name: 'CDJ-3000',
      kind: 'player',
      mac: 'aa:bb:cc:01:02:0f',
    })
  })

  it('classifies a DJM (type 3 / id >= 33) as a mixer', () => {
    expect(parseProDjAnnounce(announce({ id: 33, kind: 0x03, name: 'DJM-V10' }))?.kind).toBe('mixer')
  })

  it('names an unnamed device "Device <id>"', () => {
    expect(parseProDjAnnounce(announce({ id: 4, name: '' }))?.name).toBe('Device 4')
  })

  it('rejects wrong magic, wrong packet type, device id 0 and short packets', () => {
    const bad = announce()
    bad.write('XXXXXXXXXX', 0, 'ascii')
    expect(parseProDjAnnounce(bad)).toBeNull()
    const wrongType = announce()
    wrongType[0x0a] = 0x0a
    expect(parseProDjAnnounce(wrongType)).toBeNull()
    expect(parseProDjAnnounce(announce({ id: 0 }))).toBeNull()
    expect(parseProDjAnnounce(announce().subarray(0, 0x35))).toBeNull()
    expect(parseProDjAnnounce(Buffer.alloc(0))).toBeNull()
  })
})

describe('parseProDjBeat (UDP 50001, type 0x28, 0x60 bytes)', () => {
  it('parses tempo, pitch and beat-in-bar', () => {
    const v = parseProDjBeat(beat({ id: 2, bpm100: 12800, pitch: 0x100000, beatInBar: 3 }))
    expect(v).toMatchObject({
      id: 2,
      name: 'CDJ-2000NXS2',
      trackBpm: 128,
      multiplier: 1,
      effectiveBpm: 128,
      pitchPercent: 0,
      beatInBar: 3,
    })
  })

  it('applies the pitch fader: +8 % on 100 bpm', () => {
    const v = parseProDjBeat(beat({ bpm100: 10000, pitch: Math.round(0x100000 * 1.08) }))
    expect(v?.effectiveBpm).toBeCloseTo(108, 2)
    expect(v?.pitchPercent).toBeCloseTo(8, 2)
  })

  it('a stopped pitch (0) yields no effective BPM (never a zero tempo)', () => {
    expect(parseProDjBeat(beat({ pitch: 0 }))?.effectiveBpm).toBeNull()
  })

  it('rejects an unknown BPM (0 or 0xFFFF), wrong type, id 0, bad magic and short packets', () => {
    expect(parseProDjBeat(beat({ bpm100: 0 }))).toBeNull()
    expect(parseProDjBeat(beat({ bpm100: 0xffff }))).toBeNull()
    const wrong = beat()
    wrong[0x0a] = 0x0b // CDJ-3000 absolute position packets are not beats
    expect(parseProDjBeat(wrong)).toBeNull()
    expect(parseProDjBeat(beat({ id: 0 }))).toBeNull()
    const noMagic = beat()
    noMagic[0] = 0
    expect(parseProDjBeat(noMagic)).toBeNull()
    expect(parseProDjBeat(beat().subarray(0, 0x5f))).toBeNull()
  })

  it('beat-in-bar outside 1..4 is null', () => {
    expect(parseProDjBeat(beat({ beatInBar: 0 }))?.beatInBar).toBeNull()
    expect(parseProDjBeat(beat({ beatInBar: 5 }))?.beatInBar).toBeNull()
    expect(parseProDjBeat(beat({ beatInBar: 4 }))?.beatInBar).toBe(4)
  })

  it('an out-of-range effective tempo is reported as null effectiveBpm, never as a huge number', () => {
    expect(parseProDjBeat(beat({ bpm100: 65000, pitch: 0x100000 }))?.effectiveBpm).toBeNull()
    expect(parseProDjBeat(beat({ bpm100: 500, pitch: 0x100000 }))?.effectiveBpm).toBeNull()
  })
})

describe('parseProDjStatus (UDP 50002, >= 0xc8 bytes)', () => {
  it('parses play state, flags, tempo and pitch', () => {
    const v = parseProDjStatus(status({ id: 2, playState: 0x03, flags: 0b0111000, bpm100: 12800, beatInBar: 2 }))
    expect(v).toMatchObject({
      id: 2,
      playState: 3,
      playing: true,
      isMaster: true,
      isSync: true,
      isOnAir: true,
      trackBpm: 128,
      effectiveBpm: 128,
      beatInBar: 2,
    })
  })

  it('only play (3) and loop (4) states count as playing', () => {
    for (const [state, playing] of [
      [0x00, false],
      [0x02, false],
      [0x03, true],
      [0x04, true],
      [0x05, false],
      [0x06, false],
      [0x09, false],
      [0x11, false],
    ] as const) {
      expect(parseProDjStatus(status({ playState: state }))?.playing, state.toString(16)).toBe(playing)
    }
  })

  it('flag bits map to master (5), sync (4), on-air (3) independently', () => {
    expect(parseProDjStatus(status({ flags: 1 << 5 }))).toMatchObject({ isMaster: true, isSync: false, isOnAir: false })
    expect(parseProDjStatus(status({ flags: 1 << 4 }))).toMatchObject({ isMaster: false, isSync: true, isOnAir: false })
    expect(parseProDjStatus(status({ flags: 1 << 3 }))).toMatchObject({ isMaster: false, isSync: false, isOnAir: true })
  })

  it('an unknown track BPM is null (no tempo), not zero', () => {
    for (const raw of [0, 0xffff]) {
      const v = parseProDjStatus(status({ bpm100: raw }))
      expect(v?.trackBpm).toBeNull()
      expect(v?.effectiveBpm).toBeNull()
    }
  })

  it('rejects announce packets, id 0, bad magic and short packets', () => {
    expect(parseProDjStatus(status({ type: 0x06 }))).toBeNull()
    expect(parseProDjStatus(status({ id: 0 }))).toBeNull()
    expect(parseProDjStatus(status({ length: 0xc7 }))).toBeNull()
    const noMagic = status()
    noMagic[3] = 0
    expect(parseProDjStatus(noMagic)).toBeNull()
  })

  it('a paused deck with a valid tempo is not marked playing (CDJ-3000 playhead rule)', () => {
    const v = parseProDjStatus(status({ playState: 0x05, bpm100: 12000 }))
    expect(v?.playing).toBe(false)
    expect(v?.effectiveBpm).toBe(120)
  })
})

describe('fuzz: parsers never throw on arbitrary or truncated packets', () => {
  const valid = [announce(), beat(), status()]
  const parsers = [parseProDjAnnounce, parseProDjBeat, parseProDjStatus, isProDjMagic]

  it('random bytes', () => {
    const rng = mulberry32(5150)
    for (let i = 0; i < 4000; i++) {
      const buf = Buffer.alloc(Math.floor(rng() * 260))
      for (let j = 0; j < buf.length; j++) buf[j] = Math.floor(rng() * 256)
      for (const p of parsers) expect(() => p(buf)).not.toThrow()
    }
  })

  it('valid packets truncated at every length and mutated at every byte', () => {
    const rng = mulberry32(1)
    for (const p of valid) {
      for (let cut = 0; cut <= p.length; cut++) {
        for (const parse of parsers) expect(() => parse(p.subarray(0, cut))).not.toThrow()
      }
      for (let i = 0; i < p.length; i++) {
        const copy = Buffer.from(p)
        copy[i] = Math.floor(rng() * 256)
        for (const parse of parsers) expect(() => parse(copy)).not.toThrow()
      }
    }
  })

  it('whatever parses has finite, in-range numbers', () => {
    const rng = mulberry32(77)
    for (let i = 0; i < 3000; i++) {
      const base = valid[i % valid.length]
      const copy = Buffer.from(base)
      for (let k = 0; k < 6; k++) copy[Math.floor(rng() * copy.length)] = Math.floor(rng() * 256)
      const b = parseProDjBeat(copy)
      if (b) {
        expect(Number.isFinite(b.trackBpm)).toBe(true)
        expect(b.effectiveBpm === null || (b.effectiveBpm >= 20 && b.effectiveBpm <= 300)).toBe(true)
      }
      const s = parseProDjStatus(copy)
      if (s) expect(s.effectiveBpm === null || (s.effectiveBpm >= 20 && s.effectiveBpm <= 300)).toBe(true)
    }
  })
})

describe('choosing which deck to follow', () => {
  const dev = (over: Partial<ProDjFollowCandidate>): ProDjFollowCandidate => ({
    id: 1,
    name: 'CDJ',
    kind: 'player',
    playing: false,
    isMaster: false,
    lastBeatMs: 0,
    effectiveBpm: 120,
    beatInBar: 1,
    ...over,
  })

  it('isProDjDeviceFollowed: all players by default, explicit ids otherwise', () => {
    expect(isProDjDeviceFollowed({ id: 1, kind: 'player' }, false, [])).toBe(true)
    expect(isProDjDeviceFollowed({ id: 33, kind: 'mixer' }, false, [])).toBe(false)
    expect(isProDjDeviceFollowed({ id: 33, kind: 'mixer' }, true, [33])).toBe(true)
    expect(isProDjDeviceFollowed({ id: 1, kind: 'player' }, true, [2])).toBe(false)
  })

  it('follows the single playing deck at its effective tempo', () => {
    const choice = chooseProDjFollow([dev({ id: 1, playing: true, effectiveBpm: 126 }), dev({ id: 2 })], false, [], null)
    expect(choice).toEqual({ mode: 'following', deviceId: 1, bpm: 126, beatInBar: 1 })
  })

  it('the tempo master wins among several playing decks, otherwise the latest beat', () => {
    const devices = [
      dev({ id: 1, playing: true, lastBeatMs: 100, effectiveBpm: 100 }),
      dev({ id: 2, playing: true, lastBeatMs: 200, effectiveBpm: 110 }),
      dev({ id: 3, playing: true, lastBeatMs: 50, isMaster: true, effectiveBpm: 120 }),
    ]
    expect(chooseProDjFollow(devices, false, [], null).deviceId).toBe(3)
    expect(chooseProDjFollow(devices.slice(0, 2), false, [], null).deviceId).toBe(2)
  })

  it('coasts at the last tempo when no followed player is playing, idles with no last tempo', () => {
    expect(chooseProDjFollow([dev({ playing: false })], false, [], 124)).toEqual({
      mode: 'coasting',
      deviceId: null,
      bpm: 124,
      beatInBar: null,
    })
    expect(chooseProDjFollow([dev({ playing: false })], false, [], null).mode).toBe('idle')
    expect(chooseProDjFollow([], false, [], null).mode).toBe('idle')
    expect(chooseProDjFollow([], false, [], NaN).mode).toBe('idle')
  })

  it('a playing deck with no usable tempo coasts rather than following nothing', () => {
    expect(chooseProDjFollow([dev({ playing: true, effectiveBpm: null })], false, [], 100)).toMatchObject({
      mode: 'coasting',
      bpm: 100,
    })
  })

  it('a mixer is a tempo source only when no player is followed', () => {
    const mixer = dev({ id: 33, kind: 'mixer', playing: true, effectiveBpm: 99 })
    expect(chooseProDjFollow([mixer, dev({ id: 1 })], true, [33, 1], 90).mode).toBe('coasting')
    expect(chooseProDjFollow([mixer], true, [33], null)).toMatchObject({ mode: 'following', deviceId: 33, bpm: 99 })
  })

  it('unchecked players are ignored in explicit mode', () => {
    const choice = chooseProDjFollow(
      [dev({ id: 1, playing: true, effectiveBpm: 130 }), dev({ id: 2, playing: true, effectiveBpm: 90 })],
      true,
      [2],
      null
    )
    expect(choice.deviceId).toBe(2)
  })
})

describe('display helpers', () => {
  it('format pitch and BPM', () => {
    expect(formatProDjPitch(null)).toBe('')
    expect(formatProDjPitch(NaN)).toBe('')
    expect(formatProDjPitch(8)).toBe('+8.00%')
    expect(formatProDjPitch(-3.456)).toBe('-3.46%')
    expect(formatProDjPitch(0)).toBe('0.00%')
    expect(formatProDjBpm(null)).toBe('—')
    expect(formatProDjBpm(123.456)).toBe('123.46')
  })

  it('status line reflects error, off, following, coasting and waiting states', () => {
    const base = initProDjLinkStatus()
    expect(proDjStatusLine({ ...base, error: 'boom' })).toBe('boom')
    expect(proDjStatusLine(base)).toBe('Pro DJ Link follow is off')
    expect(
      proDjStatusLine({ ...base, enabled: true, mode: 'following', bpm: 128, followName: 'CDJ-1', followDeviceId: 1 })
    ).toBe('Following CDJ-1 at 128.00 BPM')
    expect(proDjStatusLine({ ...base, enabled: true, mode: 'coasting', bpm: 120 })).toMatch(/Coasting at 120.00 BPM/)
    expect(proDjStatusLine({ ...base, enabled: true, listening: false })).toBe('Pro DJ Link sockets are not open')
    expect(proDjStatusLine({ ...base, enabled: true, listening: true })).toMatch(/Listening for CDJs/)
    expect(
      proDjStatusLine({ ...base, enabled: true, listening: true, devices: [{} as never] })
    ).toBe('Waiting for a selected CDJ to play')
  })
})
