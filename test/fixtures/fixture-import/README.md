# Fixture import corpus

Inputs for the fixture-import unit tests (`src/shared/oflFixtureImport.test.ts`,
`qlcFixtureImport.test.ts`, `fixtureImportEndToEnd.test.ts`). Load them through
`test/fixtures/fixtureImportCorpus.ts`.

## Fetched, unmodified third-party files

Fetched on 2026-11-29 from the `master` branch of each project.

### Open Fixture Library (MIT licence, (c) Open Fixture Library contributors)

Source: https://github.com/OpenLightingProject/open-fixture-library (MIT)

| Local file | Upstream path |
| --- | --- |
| `ofl/showtec-club-par-12-6-rgbwauv.json` | `fixtures/showtec/club-par-12-6-rgbwauv.json` |
| `ofl/chauvet-dj-intimidator-spot-110.json` | `fixtures/chauvet-dj/intimidator-spot-110.json` |
| `ofl/showtec-pixel-bar-12-mkii.json` | `fixtures/showtec/pixel-bar-12-mkii.json` |
| `ofl/showtec-phantom-25-led-wash.json` | `fixtures/showtec/phantom-25-led-wash.json` |

Raw URL pattern:
`https://raw.githubusercontent.com/OpenLightingProject/open-fixture-library/master/<upstream path>`

### QLC+ fixture definitions (Apache-2.0 licence, (c) the QLC+ contributors)

Source: https://github.com/mcallegari/qlcplus (`resources/fixtures/`, Apache-2.0)

| Local file | Upstream path (`resources/fixtures/`) |
| --- | --- |
| `qlc/eurolite-led-par64-rgb.qxf` | `Eurolite/Eurolite-LED-PAR64-RGB.qxf` |
| `qlc/generic-rgbw.qxf` | `Generic/Generic-Generic-RGBW.qxf` |
| `qlc/futurelight-djscan250.qxf` | `Futurelight/Futurelight-DJScan250.qxf` (QLC 2.6 era, `<Group>`-based) |
| `qlc/robe-clubscan-250ct.qxf` | `Robe/Robe-ClubScan-250CT.qxf` (Preset pan/tilt, `<Group>` wheels) |
| `qlc/robe-colormix-240-at.qxf` | `Robe/Robe-ColorMix-240-AT.qxf` (two modes, Preset + Group mix) |

Raw URL pattern:
`https://raw.githubusercontent.com/mcallegari/qlcplus/master/resources/fixtures/<upstream path>`

## Hand-authored synthetic files

These follow the published formats (OFL fixture schema, QLC+ `.qxf`). They exist
because no single real fixture combines every trap the tests need. They are
original to this repository.

| File | Purpose |
| --- | --- |
| `ofl/synthetic-mover-16bit.json` | Moving head: Pan/Tilt with `fineChannelAliases`, `PanTiltSpeed`, "Dimmer fine", colour wheel (incl. a colour the name matcher does not know, plus a `WheelRotation` range), gobo wheel, shutter/strobe, focus, a `null` slot; two modes with different channel order |
| `ofl/synthetic-name-traps.json` | Channel names that trap substring matching: "Expansion" (contains `pan`), "Predefined programs" (contains `red`), "Mauve" (contains `uv`), "Shutter/Strobe", "Speed" |
| `qlc/synthetic-preset-mover.qxf` | Modern `Preset=` channels: PositionPan/PanFine/Tilt/TiltFine, SpeedPanTilt, IntensityMasterDimmer(+Fine), ColorWheel with `Open`, `Orange` and `Rainbow` slots, GoboWheel, two modes |
| `qlc/synthetic-group-based.qxf` | Older QLC+ 4 style: no `Preset`, only `<Group Byte="0|1">` and `<Colour>` (Pan/Pan fine, Intensity colours, Colour/Gobo/Shutter wheels incl. "Mauve" and "Orange" slots) |
| `qlc/synthetic-heads-and-traps.qxf` | Mode with `<Head>` definitions, channels named "Expansion", "Predefined programs", "Mauve", "Speed", UV and Amber presets |

The real OFL manufacturer list and the QLC+ GitHub contents API were also
fetched while preparing the corpus, only to pick fixtures. They are not stored.
