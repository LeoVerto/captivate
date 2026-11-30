import { describe, expect, it } from 'vitest'
import {
  dmxFixtureMatchesSceneGroup,
  dmxFixtureMatchesSceneGroups,
  evaluateSceneGroups,
  fixtureGroupsMatchSceneGroups,
  ledFixtureMatchesSceneGroup,
  ledFixtureMatchesSceneGroups,
  sceneGroupsHasExplicitInclude,
} from './sceneGroups'

describe('evaluateSceneGroups', () => {
  const has = (...groups: string[]) => (g: string) => groups.includes(g)

  it('no selectors means everything matches', () => {
    expect(evaluateSceneGroups({}, has())).toBe(true)
  })

  it('include: any included group must match', () => {
    expect(evaluateSceneGroups({ A: true, B: true }, has('B'))).toBe(true)
    expect(evaluateSceneGroups({ A: true, B: true }, has('C'))).toBe(false)
  })

  it('exclude: no excluded group may match', () => {
    expect(evaluateSceneGroups({ A: false }, has('B'))).toBe(true)
    expect(evaluateSceneGroups({ A: false }, has('A'))).toBe(false)
  })

  it('include and exclude combine (exclude wins)', () => {
    const groups = { A: true, B: false }
    expect(evaluateSceneGroups(groups, has('A'))).toBe(true)
    expect(evaluateSceneGroups(groups, has('A', 'B'))).toBe(false)
    expect(evaluateSceneGroups(groups, has())).toBe(false)
  })

  it('undefined entries are ignored', () => {
    expect(evaluateSceneGroups({ A: undefined }, has())).toBe(true)
  })

  it('an exclude-only selector set matches fixtures in no groups', () => {
    expect(evaluateSceneGroups({ A: false, B: false }, has())).toBe(true)
  })
})

describe('fixtureGroupsMatchSceneGroups', () => {
  // Note: conflicting requirements. This U5 test pins stored-group matching as
  // case-sensitive, while U3's it.fails('BUG-U3-24 …') in fixtureGroups.test.ts
  // and smartFixtureGroupings.test.ts asserts case-insensitive matching. The
  // intended behaviour is case-insensitive (KNOWN-ISSUES P5), so this test
  // changes when BUG-U3-24 is fixed.
  it('matches stored groups exactly (case-sensitive) and the virtual All group', () => {
    expect(fixtureGroupsMatchSceneGroups(['Wash'], { Wash: true })).toBe(true)
    expect(fixtureGroupsMatchSceneGroups(['wash'], { Wash: true })).toBe(false)
    expect(fixtureGroupsMatchSceneGroups([], { All: true })).toBe(true)
    expect(fixtureGroupsMatchSceneGroups([], { all: true })).toBe(true)
  })

  it('matches the auto type-name group case-insensitively', () => {
    expect(fixtureGroupsMatchSceneGroups([], { 'Par 64': true }, { fixtureTypeName: 'par 64' })).toBe(true)
  })

  it('"All" with an excluded group removes just that group', () => {
    expect(fixtureGroupsMatchSceneGroups(['Front'], { All: true, Front: false })).toBe(false)
    expect(fixtureGroupsMatchSceneGroups(['Back'], { All: true, Front: false })).toBe(true)
  })
})

describe('dmxFixtureMatchesSceneGroup', () => {
  const base = { fixtureGroups: ['Wash'] }

  it('blank names and the Visualizer pseudo-group never match DMX fixtures', () => {
    expect(dmxFixtureMatchesSceneGroup('  ', base)).toBe(false)
    expect(dmxFixtureMatchesSceneGroup('Visualizer', base)).toBe(false)
  })

  it('All matches every fixture', () => {
    expect(dmxFixtureMatchesSceneGroup('All', base)).toBe(true)
    expect(dmxFixtureMatchesSceneGroup(' all ', base)).toBe(true)
  })

  it('Movers and Atmosphere are decided by the flags, not by stored group names', () => {
    expect(dmxFixtureMatchesSceneGroup('Movers', { ...base, isMover: true })).toBe(true)
    expect(dmxFixtureMatchesSceneGroup('Movers', { fixtureGroups: ['Movers'] })).toBe(false)
    expect(dmxFixtureMatchesSceneGroup('Atmosphere', { ...base, isAtmosphere: true })).toBe(true)
    expect(dmxFixtureMatchesSceneGroup('Atmosphere', { fixtureGroups: ['Atmosphere'] })).toBe(false)
  })

  it('other names fall back to stored group membership', () => {
    expect(dmxFixtureMatchesSceneGroup('Wash', base)).toBe(true)
    expect(dmxFixtureMatchesSceneGroup('Bars', base)).toBe(false)
  })

  it('an Atmosphere-only scene selector keeps lights out and fog in', () => {
    const lights = { fixtureGroups: ['Wash'], isAtmosphere: false }
    const fog = { fixtureGroups: ['Atmosphere'], isAtmosphere: true }
    expect(dmxFixtureMatchesSceneGroups({ Atmosphere: true }, lights)).toBe(false)
    expect(dmxFixtureMatchesSceneGroups({ Atmosphere: true }, fog)).toBe(true)
    expect(dmxFixtureMatchesSceneGroups({ Atmosphere: false }, fog)).toBe(false)
    expect(dmxFixtureMatchesSceneGroups({ Atmosphere: false }, lights)).toBe(true)
  })
})

describe('LED fixture group matching', () => {
  it('All matches; LEDs and Pixels are aliases of each other', () => {
    expect(ledFixtureMatchesSceneGroup([], 'All')).toBe(true)
    expect(ledFixtureMatchesSceneGroup(['LEDs'], 'Pixels')).toBe(true)
    expect(ledFixtureMatchesSceneGroup(['Pixels'], 'LEDs')).toBe(true)
    expect(ledFixtureMatchesSceneGroup(['pixels'], 'LEDs')).toBe(true)
    expect(ledFixtureMatchesSceneGroup(['Wash'], 'LEDs')).toBe(false)
  })

  it('other groups match by exact name; blank never matches', () => {
    expect(ledFixtureMatchesSceneGroup(['Stage'], 'Stage')).toBe(true)
    expect(ledFixtureMatchesSceneGroup(['Stage'], 'stage')).toBe(false)
    expect(ledFixtureMatchesSceneGroup(['Stage'], '  ')).toBe(false)
  })

  it('ledFixtureMatchesSceneGroups applies include/exclude', () => {
    expect(ledFixtureMatchesSceneGroups(['LEDs'], { Pixels: true })).toBe(true)
    expect(ledFixtureMatchesSceneGroups(['LEDs'], { Pixels: false })).toBe(false)
  })
})

describe('sceneGroupsHasExplicitInclude', () => {
  it('is true only when at least one group is included (excludes and undefined do not count)', () => {
    expect(sceneGroupsHasExplicitInclude({})).toBe(false)
    expect(sceneGroupsHasExplicitInclude({ A: false, B: undefined })).toBe(false)
    expect(sceneGroupsHasExplicitInclude({ A: false, B: true })).toBe(true)
  })
})
