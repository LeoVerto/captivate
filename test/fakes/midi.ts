/**
 * Fake `midi` (@julusian/midi, RtMidi binding) with scriptable virtual ports.
 *
 *   midiFake.setInputPorts(['Launchpad', 'Clock Box'])
 *   midiFake.setOutputPorts(['Launchpad'])
 *   midiFake.emit('Launchpad', [0x90, 60, 127])     // note on to open inputs
 *   midiFake.emitClock('Clock Box', 24)            // 24 x 0xF8
 *   midiFake.sentTo('Launchpad')                   // messages sent by Output
 *
 * Faithful RtMidi semantics that matter for tests:
 *   - Inputs ignore sysex, timing (0xF8 clock, 0xF1 MTC) and active sensing
 *     (0xFE) by default, exactly like RtMidi. Code must call
 *     `input.ignoreTypes(sysex, timing, activeSensing)` with `false` to receive
 *     them.
 *   - Messages only reach an Input whose port is open.
 *   - Port indices are positions in the current port list; removing a port
 *     (simulating unplug) shifts later indices. `openPort` on a bad index throws.
 *   - `openPortByName` with an unknown name opens nothing and returns
 *     undefined (it does not throw), like @julusian/midi's JS wrapper.
 *   - `sendMessage` on an Output with no open port is dropped without throwing
 *     (RtMidi only prints a warning). Dropped messages are recorded in
 *     `midiFake.dropped`.
 */
import { EventEmitter } from 'node:events'

export type Message = number[]

interface SentMessage {
  port: string
  message: Message
}

let inputPorts: string[] = []
let outputPorts: string[] = []
const openInputs = new Set<Input>()
const sent: SentMessage[] = []
const dropped: Message[] = []
const inputInstances: Input[] = []
const outputInstances: Output[] = []

function isSysex(status: number) {
  return status === 0xf0 || status === 0xf7
}
function isTiming(status: number) {
  return status === 0xf8 || status === 0xf1
}
function isActiveSensing(status: number) {
  return status === 0xfe
}

export class Input extends EventEmitter {
  private openPortName: string | null = null
  private ignoreSysex = true
  private ignoreTiming = true
  private ignoreActiveSensing = true

  constructor() {
    super()
    inputInstances.push(this)
  }

  getPortCount(): number {
    return inputPorts.length
  }

  getPortName(index: number): string {
    return inputPorts[index] ?? ''
  }

  openPort(index: number): void {
    const name = inputPorts[index]
    if (name === undefined) {
      throw new Error(`Invalid MIDI input port index ${index}`)
    }
    this.openPortName = name
    openInputs.add(this)
  }

  openPortByName(name: string): void {
    const index = inputPorts.indexOf(name)
    if (index === -1) return undefined
    this.openPort(index)
  }

  openVirtualPort(name: string): void {
    this.openPortName = name
    openInputs.add(this)
  }

  closePort(): void {
    this.openPortName = null
    openInputs.delete(this)
  }

  destroy(): void {
    this.closePort()
    this.removeAllListeners()
  }

  isPortOpen(): boolean {
    return this.openPortName !== null
  }

  /** Name of the port this input has open (test helper, not in the real API). */
  get portName(): string | null {
    return this.openPortName
  }

  ignoreTypes(sysex: boolean, timing: boolean, activeSensing: boolean): void {
    this.ignoreSysex = sysex
    this.ignoreTiming = timing
    this.ignoreActiveSensing = activeSensing
  }

  /** @internal delivered by midiFake.emit */
  __deliver(deltaTime: number, message: Message): boolean {
    const status = message[0] ?? 0
    if (this.ignoreSysex && isSysex(status)) return false
    if (this.ignoreTiming && isTiming(status)) return false
    if (this.ignoreActiveSensing && isActiveSensing(status)) return false
    this.emit('message', deltaTime, message)
    return true
  }
}

export class Output {
  private openPortName: string | null = null

  constructor() {
    outputInstances.push(this)
  }

  getPortCount(): number {
    return outputPorts.length
  }

  getPortName(index: number): string {
    return outputPorts[index] ?? ''
  }

  openPort(index: number): void {
    const name = outputPorts[index]
    if (name === undefined) {
      throw new Error(`Invalid MIDI output port index ${index}`)
    }
    this.openPortName = name
  }

  openPortByName(name: string): void {
    const index = outputPorts.indexOf(name)
    if (index === -1) return undefined
    this.openPort(index)
  }

  openVirtualPort(name: string): void {
    this.openPortName = name
  }

  closePort(): void {
    this.openPortName = null
  }

  destroy(): void {
    this.closePort()
  }

  isPortOpen(): boolean {
    return this.openPortName !== null
  }

  get portName(): string | null {
    return this.openPortName
  }

  sendMessage(message: Message): void {
    if (this.openPortName === null) {
      // RtMidiOut::sendMessage with no open port: warning only, nothing sent.
      dropped.push([...message])
      return
    }
    sent.push({ port: this.openPortName, message: [...message] })
  }

  send(message: Message): void {
    this.sendMessage(message)
  }
}

export const midiFake = {
  setInputPorts(names: string[]) {
    inputPorts = [...names]
    // A port that disappeared closes any input that had it open.
    for (const input of [...openInputs]) {
      const name = input.portName
      if (name !== null && !inputPorts.includes(name)) input.closePort()
    }
  },
  setOutputPorts(names: string[]) {
    outputPorts = [...names]
  },
  get inputPorts() {
    return [...inputPorts]
  },
  get outputPorts() {
    return [...outputPorts]
  },
  /** All Input instances constructed since the last reset. */
  inputs: inputInstances,
  outputs: outputInstances,
  /** Inputs currently open on `portName`. */
  openInputsOn(portName: string): Input[] {
    return [...openInputs].filter((i) => i.portName === portName)
  },
  /**
   * Deliver a message to every open Input on `portName`.
   * Returns how many inputs actually received it (after ignoreTypes filtering).
   */
  emit(portName: string, message: Message, deltaTime = 0): number {
    let delivered = 0
    for (const input of this.openInputsOn(portName)) {
      if (input.__deliver(deltaTime, message)) delivered++
    }
    return delivered
  },
  /** Emit `count` MIDI clock ticks (0xF8). 24 ticks = 1 quarter note. */
  emitClock(portName: string, count = 1, deltaTime = 0): number {
    let delivered = 0
    for (let i = 0; i < count; i++) {
      delivered += this.emit(portName, [0xf8], deltaTime)
    }
    return delivered
  },
  /** Every message sent through any Output, in order. */
  sent,
  /** Messages `sendMessage` dropped because the Output had no open port. */
  dropped,
  sentTo(portName: string): Message[] {
    return sent.filter((s) => s.port === portName).map((s) => s.message)
  },
  reset() {
    for (const input of [...openInputs]) input.closePort()
    openInputs.clear()
    inputPorts = []
    outputPorts = []
    sent.length = 0
    dropped.length = 0
    inputInstances.length = 0
    outputInstances.length = 0
  },
}

const midi = { Input, Output }
export default midi
