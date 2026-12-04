# Level pack s1 (25 levels)

Rebuilt 2026-12 on branch claude/rebuild-6-25 (engine 0.37.0, content 0.23.0). The pack is Levels 1-25: the five hand-built story levels
(Levels 1-5, `levels/story/story-L001..L005.json`, not generated and not rated) followed by 20 generated levels (Levels 6-25,
`levels/packs/s1/s1-L006..L025.json`, listed in `levels/packs/s1/pack.json`). Every generated level of the old 60-level pack above Level 25 is gone, and so are
the old packs s1-061..s1-170. Levels 6-25 were rebuilt with `pnpm levels:build`; Level 12 was kept as before. `pnpm levels:check` replays all 20 generated levels
(0 failing) and checks the star bar (each star reachable, one three-star seed on the human rung).

Each generated level has a family, a main goal and two star objectives: the second objective (usually a time target or a family challenge), then the third.
Target is the difficulty the generator aimed for (0 to 1, rising through the pack). Levels 10, 15 and 21 are the defend levels tuned in defend Phase 2
(warlord goal, combat traits, commander intervals set as level params).

| # | Id | Family | Title | Goal | Star 2 | Star 3 | Target |
|---|----|--------|-------|------|--------|--------|--------|
| 1 | story-L001 | shelter | story | survive | hand-built | hand-built | - |
| 2 | story-L002 | rescue | story | rescue_all | hand-built | hand-built | - |
| 3 | story-L003 | harvest | story | build | hand-built | hand-built | - |
| 4 | story-L004 | industrialize | story | crates | hand-built | hand-built | - |
| 5 | story-L005 | defend | story | crates | hand-built | hand-built | - |
| 6 | s1-L006 | shelter | Roof Overhead | house_all | heat_floor (pct=45) | time_target (seconds=95) | 0.17 |
| 7 | s1-L007 | rescue | Tow Lines and Cargo | crates (n=3) | tow_full_trip (n=2) | time_target (seconds=32) | 0.18 |
| 8 | s1-L008 | harvest | Hurried Traders and VIPs | serve_premium (n=12) | no_angry_customers | time_target (seconds=195) | 0.20 |
| 9 | s1-L009 | industrialize | Presses and Overhaul | converter_level (n=2) | heat_floor (pct=15) | time_target (seconds=406) | 0.21 |
| 10 | s1-L010 | defend | Gun Line | boss (n=1) | salvage (n=330) | gate_held | 0.22 |
| 11 | s1-L011 | shelter | Reactors and Power Up | core_level (n=2) | no_colonist_freezes | time_target (seconds=53) | 0.23 |
| 12 | s1-L012 | rescue | Tow Lines and Beat the Frost | rescue_before_freeze (n=4) | tow_trip (n=3) | time_target (seconds=97) | 0.24 |
| 13 | s1-L013 | harvest | Build Sites and Bulk Orders | bulk_order (n=13) | no_angry_customers | time_target (seconds=256) | 0.26 |
| 14 | s1-L014 | industrialize | Conveyors and Reserves | stockpile (res=res.material_basic n=27) | hire (n=11) | time_target (seconds=440) | 0.27 |
| 15 | s1-L015 | defend | Wreckage and Hardpoints | turret_level (n=3) | hire (n=6) | heat_floor (pct=40) | 0.28 |
| 16 | s1-L016 | shelter | Hab Pods and Many Hands | build_count (build=struct.housing n=2) | no_colonist_freezes | time_target (seconds=97) | 0.33 |
| 17 | s1-L017 | rescue | Drift Cables and Protein Run | protein (n=13) | rescue_all | time_target (seconds=154) | 0.34 |
| 18 | s1-L018 | harvest | Vaults and Unsealed | unlock (n=1) | streak (n=20) | time_target (seconds=139) | 0.36 |
| 19 | s1-L019 | industrialize | Presses and Scaffolds | build (target=landmark) | hire (n=11) | time_target (seconds=325) | 0.37 |
| 20 | s1-L020 | shelter | Hab Pods and Cleared Ground | clear_zones (n=1) | heat_floor (pct=50) | time_target (seconds=253) | 0.38 |
| 21 | s1-L021 | defend | Wreckage and Long Night | boss (n=1) | salvage (n=369) | hp_floor (pct=80) | 0.40 |
| 22 | s1-L022 | shelter | Flares and Power Up | core_level (n=3) | no_colonist_freezes | time_target (seconds=214) | 0.45 |
| 23 | s1-L023 | rescue | Drift Cables and Every Pod | rescue_all | tow_full_trip (n=3) | time_target (seconds=104) | 0.49 |
| 24 | s1-L024 | harvest | Hurried Traders and Market Day | sell (res=res.food_raw_1 n=191) | no_angry_customers | time_target (seconds=286) | 0.54 |
| 25 | s1-L025 | industrialize | Galleys and New Hands | hire (n=11) | settlement_never_freezes | time_target (seconds=370) | 0.58 |

## Families (Levels 6-25)

- shelter: 5 levels
- rescue: 4 levels
- harvest: 4 levels
- industrialize: 4 levels
- defend: 3 levels

The five story levels teach shelter, rescue, harvest, industrialize and defend in turn (Level 5 is the defend teach).
