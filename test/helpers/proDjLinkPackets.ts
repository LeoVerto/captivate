/**
 * Hand-built Pioneer Pro DJ Link datagrams (layouts as in src/shared/proDjLink.ts,
 * after beat-link / prolink-connect) for wire-level tests.
 */
import { PRO_DJ_LINK_MAGIC } from 'shared/proDjLink'

function header(length: number, type: number): Buffer {
  const buf = Buffer.alloc(length)
  buf.write(PRO_DJ_LINK_MAGIC, 0, 'ascii')
  buf[0x0a] = type
  return buf
}

function writePitch(buf: Buffer, offset: number, pitchPercent: number) {
  const raw = Math.round(0x100000 * (1 + pitchPercent / 100))
  buf[offset] = (raw >> 16) & 0xff
  buf[offset + 1] = (raw >> 8) & 0xff
  buf[offset + 2] = raw & 0xff
}

/** UDP 50000 keep-alive / announce (0x36 bytes). type 1 = CDJ, 3 = DJM mixer. */
export function announcePacket(opts: {
  id: number
  name: string
  mac?: string
  ip?: string
  type?: number
}): Buffer {
  const buf = header(0x36, 0x06)
  buf.write(opts.name.slice(0, 20), 0x0c, 'ascii')
  buf[0x24] = opts.id
  buf[0x25] = opts.type ?? 0x01
  const mac = (opts.mac ?? `02:00:00:00:00:${opts.id.toString(16).padStart(2, '0')}`)
    .split(':')
    .map((p) => Number.parseInt(p, 16))
  mac.forEach((b, i) => (buf[0x26 + i] = b))
  ;(opts.ip ?? '0.0.0.0').split('.').forEach((p, i) => (buf[0x2c + i] = Number(p)))
  return buf
}

/** UDP 50001 beat packet (type 0x28, 0x60 bytes), sent by a playing player on every beat. */
export function beatPacket(opts: {
  id: number
  bpm: number
  pitchPercent?: number
  beatInBar: number
  name?: string
}): Buffer {
  const buf = header(0x60, 0x28)
  buf.write((opts.name ?? `CDJ-${opts.id}`).slice(0, 20), 0x0b, 'ascii')
  buf[0x21] = opts.id
  writePitch(buf, 0x55, opts.pitchPercent ?? 0)
  buf.writeUInt16BE(Math.round(opts.bpm * 100), 0x5a)
  buf[0x5c] = opts.beatInBar
  return buf
}

export const PLAY_STATE = { playing: 0x03, looping: 0x04, paused: 0x05, cued: 0x06 } as const

/** UDP 50002 CDJ status (0xc8 bytes). */
export function statusPacket(opts: {
  id: number
  playState: number
  bpm: number | null
  pitchPercent?: number
  master?: boolean
  sync?: boolean
  onAir?: boolean
  beatInBar?: number
}): Buffer {
  const buf = header(0xc8, 0x0a)
  buf[0x21] = opts.id
  buf[0x7b] = opts.playState
  buf[0x89] = (opts.master ? 1 << 5 : 0) | (opts.sync ? 1 << 4 : 0) | (opts.onAir ? 1 << 3 : 0)
  buf.writeUInt16BE(opts.bpm === null ? 0xffff : Math.round(opts.bpm * 100), 0x92)
  writePitch(buf, 0x99, opts.pitchPercent ?? 0)
  buf[0xa6] = opts.beatInBar ?? 0
  return buf
}
