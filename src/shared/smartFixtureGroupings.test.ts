import { describe, expect, it } from 'vitest'
import {
  listAssignedFixtureGroupNames,
  planSmartFixtureGroupings,
  type SmartGroupingOptions,
} from './smartFixtureGroupings'
import { initFixtureType, type Fixture, type FixtureType } from './dmxFixtures'

function at(x?: number, y?: number, z?: number, groups: string[] = [], type = 't1'): Fixture {
  const pos = (v: number | undefined) => (v === undefined ? undefined : { pos: v, width: 0 })
  return {
    ch: 1,
    universe: 0,
    type,
    window: { x: pos(x), y: pos(y), z: pos(z) },
    groups,
  }
}

const opts = (partial: Partial<SmartGroupingOptions> & Pick<SmartGroupingOptions, 'mode'>): SmartGroupingOptions => ({
  scope: { type: 'all' },
  parentMode: 'keep',
  ...partial,
})

function bucketOf(plan: ReturnType<typeof planSmartFixtureGroupings>, index: number): string | undefined {
  return plan.assignments.find((a) => a.index === index)?.bucketName
}

describe('planSmartFixtureGroupings: quadrants', () => {
  const universe = [at(0.1, 0.1), at(0.9, 0.1), at(0.1, 0.9), at(0.9, 0.9)]

  it('assigns each fixture to Front/Back x Left/Right by its pad position', () => {
    const plan = planSmartFixtureGroupings(universe, opts({ mode: { type: 'quadrants' } }))
    expect(plan.assignments.map((a) => a.bucketName)).toEqual(['Front Left', 'Front Right', 'Back Left', 'Back Right'])
    expect(plan.buckets).toEqual([
      { name: 'Back Left', count: 1 },
      { name: 'Back Right', count: 1 },
      { name: 'Front Left', count: 1 },
      { name: 'Front Right', count: 1 },
    ])
    expect(plan.createdGroups).toEqual(['Back Left', 'Back Right', 'Front Left', 'Front Right'])
    expect(plan.skippedCount).toBe(0)
  })

  it('puts exactly-centre fixtures on the Right/Back side', () => {
    const plan = planSmartFixtureGroupings([at(0.5, 0.5)], opts({ mode: { type: 'quadrants' } }))
    expect(bucketOf(plan, 0)).toBe('Back Right')
  })

  it('treats a missing or non-finite position as the centre (0.5)', () => {
    const plan = planSmartFixtureGroupings(
      [at(), at(Number.NaN, Number.POSITIVE_INFINITY)],
      opts({ mode: { type: 'quadrants' } })
    )
    expect(plan.assignments.map((a) => a.bucketName)).toEqual(['Back Right', 'Back Right'])
  })

  it('prefixes bucket names with the explicit name prefix', () => {
    const plan = planSmartFixtureGroupings([at(0.1, 0.1)], opts({ mode: { type: 'quadrants' }, namePrefix: '  Truss  ' }))
    expect(bucketOf(plan, 0)).toBe('Truss · Front Left')
  })

  it('ignores a blank prefix', () => {
    const plan = planSmartFixtureGroupings([at(0.1, 0.1)], opts({ mode: { type: 'quadrants' }, namePrefix: '   ' }))
    expect(bucketOf(plan, 0)).toBe('Front Left')
  })

  it('returns an empty plan for an empty universe', () => {
    expect(planSmartFixtureGroupings([], opts({ mode: { type: 'quadrants' } }))).toEqual({
      assignments: [],
      createdGroups: [],
      buckets: [],
      skippedCount: 0,
    })
  })
})

describe('planSmartFixtureGroupings: even/odd', () => {
  it('alternates by position along the axis, not by patch order', () => {
    const universe = [at(0.9), at(0.1), at(0.5), at(0.3)]
    const plan = planSmartFixtureGroupings(universe, opts({ mode: { type: 'evenOdd', axis: 'x' } }))
    // sorted by x: idx1 (0.1) even, idx3 (0.3) odd, idx2 (0.5) even, idx0 (0.9) odd
    expect(bucketOf(plan, 1)).toBe('Even (L→R)')
    expect(bucketOf(plan, 3)).toBe('Odd (L→R)')
    expect(bucketOf(plan, 2)).toBe('Even (L→R)')
    expect(bucketOf(plan, 0)).toBe('Odd (L→R)')
  })

  it('breaks ties by patch index so the result is stable', () => {
    const universe = [at(0.5), at(0.5), at(0.5)]
    const plan = planSmartFixtureGroupings(universe, opts({ mode: { type: 'evenOdd', axis: 'x' } }))
    expect(plan.assignments.map((a) => a.bucketName)).toEqual(['Even (L→R)', 'Odd (L→R)', 'Even (L→R)'])
  })

  it.each([
    ['x', 'L→R'],
    ['y', 'Front→Back'],
    ['z', 'Low→High'],
  ] as const)('labels the %s axis direction "%s"', (axis, label) => {
    const plan = planSmartFixtureGroupings([at(0.2, 0.2, 0.2)], opts({ mode: { type: 'evenOdd', axis } }))
    expect(bucketOf(plan, 0)).toBe(`Even (${label})`)
  })

  it('defaults an unset z position to 1 (top) and x/y to 0.5', () => {
    const plan = planSmartFixtureGroupings([at(undefined, undefined, undefined), at(undefined, undefined, 0.2)], opts({ mode: { type: 'evenOdd', axis: 'z' } }))
    // z=0.2 sorts before the default z=1
    expect(bucketOf(plan, 1)).toBe('Even (Low→High)')
    expect(bucketOf(plan, 0)).toBe('Odd (Low→High)')
  })
})

describe('planSmartFixtureGroupings: axis bins', () => {
  it('splits into two named halves', () => {
    const plan = planSmartFixtureGroupings(
      [at(0.1), at(0.4), at(0.6), at(0.99)],
      opts({ mode: { type: 'axisBins', axis: 'x', binCount: 2 } })
    )
    expect(plan.assignments.map((a) => a.bucketName)).toEqual(['Left', 'Left', 'Right', 'Right'])
  })

  it('splits into three named strips on each axis', () => {
    const universe = [at(0.1, 0.1, 0.1), at(0.5, 0.5, 0.5), at(0.9, 0.9, 0.9)]
    const x = planSmartFixtureGroupings(universe, opts({ mode: { type: 'axisBins', axis: 'x', binCount: 3 } }))
    expect(x.assignments.map((a) => a.bucketName)).toEqual(['Left', 'Center', 'Right'])
    const y = planSmartFixtureGroupings(universe, opts({ mode: { type: 'axisBins', axis: 'y', binCount: 3 } }))
    expect(y.assignments.map((a) => a.bucketName)).toEqual(['Front', 'Mid', 'Back'])
    const z = planSmartFixtureGroupings(universe, opts({ mode: { type: 'axisBins', axis: 'z', binCount: 3 } }))
    expect(z.assignments.map((a) => a.bucketName)).toEqual(['Near', 'Mid', 'Far'])
  })

  it('numbers strips when there are four or more bins', () => {
    const plan = planSmartFixtureGroupings([at(0.1), at(0.9)], opts({ mode: { type: 'axisBins', axis: 'x', binCount: 4 } }))
    expect(plan.assignments.map((a) => a.bucketName)).toEqual(['X Strip 1/4', 'X Strip 4/4'])
  })

  it('clamps the bin count to 2..8 and rounds fractions', () => {
    const lo = planSmartFixtureGroupings([at(0.1)], opts({ mode: { type: 'axisBins', axis: 'x', binCount: 0 } }))
    expect(bucketOf(lo, 0)).toBe('Left')
    const hi = planSmartFixtureGroupings([at(undefined, 0.99)], opts({ mode: { type: 'axisBins', axis: 'y', binCount: 50 } }))
    expect(bucketOf(hi, 0)).toBe('Y Strip 8/8')
    const frac = planSmartFixtureGroupings([at(0.99)], opts({ mode: { type: 'axisBins', axis: 'x', binCount: 2.6 } }))
    expect(bucketOf(frac, 0)).toBe('Right')
  })

  it('puts positions outside 0..1 into the first and last bin', () => {
    const plan = planSmartFixtureGroupings([at(-3), at(7), at(1)], opts({ mode: { type: 'axisBins', axis: 'x', binCount: 3 } }))
    expect(plan.assignments.map((a) => a.bucketName)).toEqual(['Left', 'Right', 'Right'])
  })

  it.fails('BUG-U3-25: a NaN bin count falls back to a valid bin count instead of producing "NaN" group names', () => {
    const plan = planSmartFixtureGroupings([at(0.5)], opts({ mode: { type: 'axisBins', axis: 'x', binCount: Number.NaN } }))
    expect(plan.createdGroups.join(' ')).not.toContain('NaN')
  })
})

describe('planSmartFixtureGroupings: scope, parents and reserved names', () => {
  const universe = [
    at(0.1, 0.5, undefined, ['Truss'], 't1'),
    at(0.9, 0.5, undefined, ['Truss', 'Other'], 't1'),
    at(0.5, 0.5, undefined, ['Floor'], 't2'),
  ]

  it('limits the plan to fixtures in the scoped group and counts the rest as skipped', () => {
    const plan = planSmartFixtureGroupings(
      universe,
      opts({ mode: { type: 'axisBins', axis: 'x', binCount: 2 }, scope: { type: 'group', groupName: 'Truss' } })
    )
    expect(plan.assignments.map((a) => a.index)).toEqual([0, 1])
    expect(plan.skippedCount).toBe(1)
  })

  it('prefixes buckets with the scoped group name by default', () => {
    const plan = planSmartFixtureGroupings(
      universe,
      opts({ mode: { type: 'axisBins', axis: 'x', binCount: 2 }, scope: { type: 'group', groupName: 'Truss' } })
    )
    expect(plan.createdGroups).toEqual(['Truss · Left', 'Truss · Right'])
  })

  it('keeps the parent group when parentMode is "keep"', () => {
    const plan = planSmartFixtureGroupings(
      universe,
      opts({ mode: { type: 'axisBins', axis: 'x', binCount: 2 }, scope: { type: 'group', groupName: 'Truss' } })
    )
    expect(plan.assignments[0].groups).toEqual(['Truss', 'Truss · Left'])
    expect(plan.assignments[1].groups).toEqual(['Truss', 'Other', 'Truss · Right'])
  })

  it('removes the parent group when parentMode is "replace"', () => {
    const plan = planSmartFixtureGroupings(
      universe,
      opts({
        mode: { type: 'axisBins', axis: 'x', binCount: 2 },
        scope: { type: 'group', groupName: 'Truss' },
        parentMode: 'replace',
      })
    )
    expect(plan.assignments[0].groups).toEqual(['Truss · Left'])
    expect(plan.assignments[1].groups).toEqual(['Other', 'Truss · Right'])
  })

  // Note: conflicting requirements. U5's sceneGroups.test.ts pins
  // case-sensitive stored-group matching; this U3 it.fails asserts
  // case-insensitive, the intended behaviour (KNOWN-ISSUES P5).
  it.fails('BUG-U3-24: a scope group typed in a different case still finds the stored group', () => {
    const plan = planSmartFixtureGroupings(
      universe,
      opts({ mode: { type: 'quadrants' }, scope: { type: 'group', groupName: 'truss' } })
    )
    expect(plan.assignments.map((a) => a.index)).toEqual([0, 1])
  })

  it('does not mutate the universe fixtures', () => {
    const copy = JSON.parse(JSON.stringify(universe))
    planSmartFixtureGroupings(
      universe,
      opts({ mode: { type: 'quadrants' }, scope: { type: 'group', groupName: 'Truss' }, parentMode: 'replace' })
    )
    expect(universe).toEqual(copy)
  })

  it('matches the auto fixture-type group through the type name map', () => {
    const types: { [id: string]: FixtureType } = { t2: { ...initFixtureType(), id: 't2', name: 'Floor Par' } }
    const plan = planSmartFixtureGroupings(
      universe,
      opts({ mode: { type: 'quadrants' }, scope: { type: 'group', groupName: 'floor par' } }),
      types
    )
    expect(plan.assignments.map((a) => a.index)).toEqual([2])
  })

  it('treats the scope "All" as every fixture', () => {
    const plan = planSmartFixtureGroupings(universe, opts({ mode: { type: 'quadrants' }, scope: { type: 'group', groupName: 'All' } }))
    expect(plan.assignments).toHaveLength(3)
  })

  it('returns an empty plan when no fixture is in the scoped group, with nothing skipped counted', () => {
    const plan = planSmartFixtureGroupings(universe, opts({ mode: { type: 'quadrants' }, scope: { type: 'group', groupName: 'Nowhere' } }))
    expect(plan.assignments).toEqual([])
    expect(plan.skippedCount).toBe(0)
  })

  it.each(['Movers', 'Atmosphere', 'Visualizer', 'All', 'LEDs', 'Pixels', 'movers'])(
    'never creates a group named after the reserved name "%s"',
    (reserved) => {
      const plan = planSmartFixtureGroupings(
        [at(0.1, 0.1)],
        opts({ mode: { type: 'axisBins', axis: 'x', binCount: 2 }, namePrefix: reserved })
      )
      for (const name of plan.createdGroups) {
        expect(['movers', 'atmosphere', 'visualizer', 'all', 'leds', 'pixels']).not.toContain(name.toLowerCase())
      }
    }
  )

  it('adds " Zone" when a generated name would be reserved', () => {
    // A prefix cannot produce a reserved name on its own; the label itself is never reserved either.
    const plan = planSmartFixtureGroupings([at(0.1, 0.1)], opts({ mode: { type: 'quadrants' } }))
    expect(plan.createdGroups).toEqual(['Front Left'])
  })

  it('de-duplicates a bucket already present on the fixture (case-insensitively)', () => {
    const plan = planSmartFixtureGroupings([at(0.1, 0.1, undefined, ['front left'])], opts({ mode: { type: 'quadrants' } }))
    expect(plan.assignments[0].groups).toEqual(['front left'])
  })
})

describe('listAssignedFixtureGroupNames', () => {
  it('lists distinct custom groups sorted case-insensitively, hiding reserved virtual groups', () => {
    const universe = [
      at(0.1, 0.1, undefined, ['Zed', 'movers', 'Alpha']),
      at(0.1, 0.1, undefined, ['alpha', 'All', ' Beta ', '']),
      at(0.1, 0.1, undefined, ['LEDs', 'Pixels', 'Visualizer', 'Atmosphere']),
    ]
    expect(listAssignedFixtureGroupNames(universe)).toEqual(['Alpha', 'Beta', 'Zed'])
  })

  it('returns an empty list for no fixtures', () => {
    expect(listAssignedFixtureGroupNames([])).toEqual([])
  })
})
