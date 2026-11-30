import { describe, expect, it } from 'vitest'
import {
  CONTROL_BUS_EPSILON,
  CONTROL_BUS_HEARTBEAT_ADDRESSES,
  buildControlBusSnapshot,
  controlBusValuesEqual,
  flattenControlBusAddresses,
  isLocalhostHost,
  linkRoleAllowsLocalTempoAuthorship,
  normalizeLinkRole,
  sanitizeGroupNameForOsc,
  type ControlBusControlInput,
  type ControlBusRealtimeInput,
} from './controlBus'

function control(over: Partial<ControlBusControlInput['control']> = {}, blackout = false): ControlBusControlInput {
  return {
    control: {
      master: 1,
      groupIntensity: {},
      light: { active: 'b', ids: ['a', 'b', 'c'] },
      ...over,
    },
    gui: { blackout },
  }
}

function realtime(over: Partial<ControlBusRealtimeInput> = {}): ControlBusRealtimeInput {
  return {
    time: { bpm: 120, beats: 8.5, phase: 0.5, isPlaying: true },
    splitStates: [{ outputParams: { intensity: 0.25, hue: 0.5 }, modulatorValues: [0.1, 0.9] }],
    audio: { energyLevel: 0.4, inputLevel: 0.6, beatDetected: true, detectedBpm: 128 },
    ...over,
  }
}

describe('link role helpers', () => {
  it('normalizeLinkRole accepts the three roles and defaults to full', () => {
    expect(normalizeLinkRole('leader')).toBe('leader')
    expect(normalizeLinkRole('follow')).toBe('follow')
    expect(normalizeLinkRole('full')).toBe('full')
    for (const v of [undefined, null, 'x', 3, {}]) expect(normalizeLinkRole(v)).toBe('full')
  })

  it('only the follow role forbids local tempo authorship', () => {
    expect(linkRoleAllowsLocalTempoAuthorship('full')).toBe(true)
    expect(linkRoleAllowsLocalTempoAuthorship('leader')).toBe(true)
    expect(linkRoleAllowsLocalTempoAuthorship('follow')).toBe(false)
  })
})

describe('isLocalhostHost (OSC loop guard)', () => {
  it('recognises loopback and wildcard spellings, case and whitespace insensitively', () => {
    for (const h of ['127.0.0.1', 'localhost', ' LocalHost ', '::1', '[::1]', '0.0.0.0']) {
      expect(isLocalhostHost(h), h).toBe(true)
    }
  })

  it('does not treat other hosts as local', () => {
    for (const h of ['192.168.1.5', '10.0.0.1', 'example.com', '127.0.0.2', '', 'localhost.example.com']) {
      expect(isLocalhostHost(h), h).toBe(false)
    }
  })

  it('FINDING: the rest of 127.0.0.0/8 and IPv4-mapped loopback are not recognised by the loop guard', () => {
    // 127.0.0.2 and ::ffff:127.0.0.1 also reach this machine; the guard misses them (low risk).
    expect(isLocalhostHost('127.1.2.3')).toBe(false)
    expect(isLocalhostHost('::ffff:127.0.0.1')).toBe(false)
  })
})

describe('controlBusValuesEqual', () => {
  it('compares within epsilon (1e-4)', () => {
    expect(CONTROL_BUS_EPSILON).toBe(1e-4)
    expect(controlBusValuesEqual(0.5, 0.5 + 9e-5)).toBe(true)
    expect(controlBusValuesEqual(0.5, 0.5 + 2e-4)).toBe(false)
  })

  it('treats two non-finite values as equal and non-finite vs finite as different', () => {
    expect(controlBusValuesEqual(NaN, Infinity)).toBe(true)
    expect(controlBusValuesEqual(NaN, 0)).toBe(false)
    expect(controlBusValuesEqual(1, -Infinity)).toBe(false)
  })

  it('honours a custom epsilon', () => {
    expect(controlBusValuesEqual(1, 1.4, 0.5)).toBe(true)
    expect(controlBusValuesEqual(1, 2, 0.5)).toBe(false)
  })
})

describe('sanitizeGroupNameForOsc', () => {
  it('maps spaces to underscores and strips unsafe characters', () => {
    expect(sanitizeGroupNameForOsc('Front Wash')).toBe('Front_Wash')
    expect(sanitizeGroupNameForOsc('  Back   Lights ')).toBe('Back_Lights')
    expect(sanitizeGroupNameForOsc('A&B*C#D')).toBe('A_B_C_D')
    expect(sanitizeGroupNameForOsc('ok-name_1.2')).toBe('ok-name_1.2')
  })

  it('collapses slashes and trims leading/trailing ones', () => {
    expect(sanitizeGroupNameForOsc('/a//b/')).toBe('a/b')
  })

  it('cannot produce characters illegal in an OSC address part (space # * , ? [ ] { })', () => {
    for (const name of ['a b', 'a#b', 'a*b', 'a,b', 'a?b', 'a[b]', 'a{b}', 'ünï']) {
      expect(sanitizeGroupNameForOsc(name)).toMatch(/^[a-zA-Z0-9_\-./]*$/)
    }
  })

  it('FINDING: a group name with "/" adds extra address segments (injects path structure)', () => {
    expect(sanitizeGroupNameForOsc('a/b')).toBe('a/b')
    expect(sanitizeGroupNameForOsc('..')).toBe('..')
  })

  it('empty or all-slash names sanitise to the empty string', () => {
    expect(sanitizeGroupNameForOsc('')).toBe('')
    expect(sanitizeGroupNameForOsc('   ')).toBe('')
    expect(sanitizeGroupNameForOsc('///')).toBe('')
  })

  it.fails('BUG-U5-13: distinct group names never collide on one OSC address', () => {
    const names = ['Front Wash', 'Front_Wash', 'Front!Wash', 'Front?Wash', 'Bühne', 'Bxhne']
    const sanitised = names.map(sanitizeGroupNameForOsc)
    expect(new Set(sanitised).size).toBe(names.length)
  })

  it.fails('BUG-U5-13: two colliding groups are both published (the later one silently overwrites the earlier today)', () => {
    const snap = buildControlBusSnapshot(
      control({ groupIntensity: { 'Front Wash': 0.2, Front_Wash: 0.8 } }),
      realtime()
    )
    const flat = flattenControlBusAddresses(snap)
    const groupAddrs = Object.keys(flat).filter((a) => a.startsWith('/captivate/group/'))
    expect(groupAddrs).toHaveLength(2)
  })
})

describe('buildControlBusSnapshot', () => {
  it('builds time, master, blackout, active scene index and audio', () => {
    const snap = buildControlBusSnapshot(control({ master: 0.7 }, true), realtime())
    expect(snap.time).toEqual({ bpm: 120, beats: 8.5, phase: 0.5, playing: true })
    expect(snap.master).toBe(0.7)
    expect(snap.blackout).toBe(true)
    expect(snap.activeLightSceneIndex).toBe(1)
    expect(snap.audio).toEqual({ energy: 0.4, level: 0.6, beat: 1, bpm: 128 })
    expect(snap.modulatorValues).toEqual([0.1, 0.9])
    expect(snap.splitOutputParams).toEqual([{ intensity: 0.25, hue: 0.5 }])
  })

  it('blackout is true only for literal true', () => {
    expect(buildControlBusSnapshot(control({}, 1 as never), realtime()).blackout).toBe(false)
  })

  it('non-finite numbers are replaced by safe values', () => {
    const snap = buildControlBusSnapshot(
      control({ master: NaN }),
      realtime({
        time: { bpm: NaN, beats: Infinity, phase: -Infinity, isPlaying: false },
        splitStates: [{ outputParams: {}, modulatorValues: [NaN, 2] }],
        audio: { energyLevel: NaN, inputLevel: NaN, beatDetected: false, detectedBpm: null },
      })
    )
    expect(snap.time).toEqual({ bpm: 0, beats: 0, phase: 0, playing: false })
    expect(snap.modulatorValues).toEqual([0, 2])
    expect(snap.audio).toEqual({ energy: 0, level: 0, beat: 0, bpm: 0 })
  })

  // BUG-U5-14 contract for this stateless snapshot. SAFETY-SPEC SAFE-4 requires
  // an invalid master to hold the last valid master; the snapshot only reports
  // the state it is given, so the hold belongs where a master enters state
  // (controlSlice.test.ts BUG-U5-05, handleOsc.test.ts BUG-U5-12,
  // performanceControl.test.ts and the main control-state test in
  // test/integration/engineFaults.test.ts). Here an invalid master only has to
  // be reported as a finite level in 0..1.
  it('BUG-U5-14 contract: a non-finite or missing master is reported as a finite level in 0..1', () => {
    for (const bad of [NaN, Infinity, -Infinity, undefined]) {
      const reported = buildControlBusSnapshot(control({ master: bad as unknown as number }), realtime()).master
      expect(Number.isFinite(reported)).toBe(true)
      expect(reported).toBeGreaterThanOrEqual(0)
      expect(reported).toBeLessThanOrEqual(1)
    }
  })

  it('BUG-U5-14 contract: a valid master is reported as is', () => {
    expect(buildControlBusSnapshot(control({ master: 0.4 }), realtime()).master).toBe(0.4)
  })

  it('an orphaned active scene id reports index 0 rather than -1', () => {
    expect(buildControlBusSnapshot(control({ light: { active: 'ghost', ids: ['a'] } }), realtime()).activeLightSceneIndex).toBe(0)
  })

  it('group intensities are resolved per group; a missing map is fine', () => {
    const snap = buildControlBusSnapshot(control({ groupIntensity: { Wash: 0.3 } }), realtime())
    expect(snap.groupIntensities).toEqual({ Wash: 0.3 })
    expect(buildControlBusSnapshot(control({ groupIntensity: undefined }), realtime()).groupIntensities).toEqual({})
  })

  it('handles no splits at all', () => {
    const snap = buildControlBusSnapshot(control(), realtime({ splitStates: [] }))
    expect(snap.splitOutputParams).toEqual([])
    expect(snap.modulatorValues).toEqual([])
  })
})

describe('flattenControlBusAddresses (documented OSC namespace)', () => {
  const flat = () =>
    flattenControlBusAddresses(
      buildControlBusSnapshot(
        control({ master: 0.5, groupIntensity: { 'Front Wash': 0.25 } }, true),
        realtime({
          splitStates: [
            { outputParams: { intensity: 0.5, bad: NaN, hue: 0.1 }, modulatorValues: [0.3] },
            { outputParams: { intensity: 0.9 } },
          ],
        })
      )
    )

  it('publishes exactly the documented fixed addresses', () => {
    const f = flat()
    expect(f['/captivate/time/bpm']).toBe(120)
    expect(f['/captivate/time/beats']).toBe(8.5)
    expect(f['/captivate/time/phase']).toBe(0.5)
    expect(f['/captivate/time/playing']).toBe(1)
    expect(f['/captivate/master']).toBe(0.5)
    expect(f['/captivate/blackout']).toBe(1)
    expect(f['/captivate/scene/light']).toBe(1)
    expect(f['/captivate/audio/energy']).toBe(0.4)
    expect(f['/captivate/audio/level']).toBe(0.6)
    expect(f['/captivate/audio/beat']).toBe(1)
    expect(f['/captivate/audio/bpm']).toBe(128)
  })

  it('publishes group, per-split param and modulator addresses; drops non-finite params', () => {
    const f = flat()
    expect(f['/captivate/group/Front_Wash/intensity']).toBe(0.25)
    expect(f['/captivate/split/0/param/intensity']).toBe(0.5)
    expect(f['/captivate/split/1/param/intensity']).toBe(0.9)
    expect(f['/captivate/modulator/0/value']).toBe(0.3)
    expect('/captivate/split/0/param/bad' in f).toBe(false)
  })

  it('skips groups whose sanitised name is empty', () => {
    const f = flattenControlBusAddresses(
      buildControlBusSnapshot(control({ groupIntensity: { '///': 0.1 } }), realtime())
    )
    expect(Object.keys(f).some((a) => a.startsWith('/captivate/group/'))).toBe(false)
  })

  it('every published address is a valid OSC path and every value is finite', () => {
    for (const [address, value] of Object.entries(flat())) {
      expect(address).toMatch(/^\/[a-zA-Z0-9_\-./]+$/)
      expect(Number.isFinite(value)).toBe(true)
    }
  })

  it('the heartbeat addresses are the four time addresses (OSC clock)', () => {
    expect([...CONTROL_BUS_HEARTBEAT_ADDRESSES]).toEqual([
      '/captivate/time/bpm',
      '/captivate/time/beats',
      '/captivate/time/phase',
      '/captivate/time/playing',
    ])
    for (const a of CONTROL_BUS_HEARTBEAT_ADDRESSES) expect(a in flat()).toBe(true)
  })
})
