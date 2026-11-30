import { describe, expect, it } from 'vitest'
import { gravity, type ParticleState } from './particlePhysics'

const PHYS = { type: 'gravity', gravity: 2, drag: 1 } as const

function state(patch: Partial<ParticleState> = {}): ParticleState {
  return { x: 0, y: 0, tx: 0, ty: 0, vx: 0, vy: 0, ...patch }
}

describe('gravity()', () => {
  it('moves by velocity * dt and keeps the target', () => {
    const next = gravity(0.5, state({ vx: 2, vy: -4, tx: 3, ty: 5 }), PHYS, 0)
    expect(next.x).toBeCloseTo(1)
    expect(next.y).toBeCloseTo(-2)
    expect(next.tx).toBe(3)
    expect(next.ty).toBe(5)
  })

  it('accelerates toward the target', () => {
    const next = gravity(0.1, state({ tx: 10, ty: 0 }), { type: 'gravity', gravity: 5, drag: 0 }, 0)
    expect(next.vx).toBeGreaterThan(0)
  })

  it('is deterministic for the same inputs', () => {
    const s = state({ x: 1, y: 2, tx: 3, ty: 4, vx: 0.5, vy: 0.1 })
    expect(gravity(0.016, s, PHYS, 12.5)).toEqual(gravity(0.016, s, PHYS, 12.5))
  })

  it('does not mutate its input', () => {
    const s = Object.freeze(state({ vx: 1 }))
    expect(() => gravity(0.016, s, PHYS, 0)).not.toThrow()
  })

  it('a particle sitting on its target at rest stays finite (no divide by zero)', () => {
    const next = gravity(0.016, state(), PHYS, 0)
    for (const v of Object.values(next)) expect(Number.isFinite(v)).toBe(true)
  })

  it('dt = 0 changes nothing', () => {
    const s = state({ x: 1, vx: 2, tx: 5 })
    expect(gravity(0, s, PHYS, 0)).toEqual(s)
  })

  // Drag is documented as growing with speed squared, but is written
  // `speed ^ 2`, which is bitwise XOR in JavaScript (4 ^ 2 === 6, not 16).
  it.fails('BUG-U6-07: drag grows with the square of the speed', () => {
    const dt = 0.01
    const drag = 1
    // At the target (distance 0) only drag acts: a = drag * speed^2 / 0.6.
    const next = gravity(dt, state({ vx: 4 }), { type: 'gravity', gravity: 0, drag }, 0)
    const expectedSlowdown = ((drag * 16) / 0.6) * dt
    expect(4 - next.vx).toBeCloseTo(expectedSlowdown, 4)
  })
})
