# Old levels 26+ against today's gates (2026-12-12)

## Result

- 140 old generated levels measured on engine 0.38.0: **102 into the pool, 38 cut**.
- Defend: **0 of 27** pass. Non-defend: **102 of 113** pass.
- All 102 passers also pass today's `levels:check` ladder.
- Dry run: today's sequencer slots 26-200 would take 45 of the 102 rows (175 slots).
- Run time: 34 min for the old levels (2050 s, 10 workers, heavy-check lock), 7 min for the control.
- Branch `claude/old-levels-pool` (game repo). Pool: `levels/candidates/pool/old-26plus/` (`rows.json` = PoolRow[], one manifest per row, per-level measurements in `results/`).

## Control: the same gates on the shipped pack (Levels 6-25)

16 of 20 pass. The 4 cuts are all levels that are shipped today:

| level | family | cut by |
|---|---|---|
| 10 | defend | dgate (D 0.615 vs target 0.22) and rates (both holds at the 30/s cap) |
| 14 | industrialize | verify: no family challenge the human-view bot earns |
| 15 | defend | verify: ladderSpent |
| 21 | defend | quick: good bot lost 3 of 3 |

What this means:
- The defend gates reject all 3 shipped defend levels too. So "0 of 27 old defend levels pass" says they fail the gates as coded; it does not by itself say they are worse than what ships. Shipped defend levels 6-25 were tuned by the rates work, outside these build gates.
- Most old defend cuts happen at `verify`, before any defend-only rule. 6 old defend levels get past `verify`; all 6 lack the warlord finish and fail the soft-counter check.
- Non-defend: 1 of 17 shipped non-defend levels fails, so a few of the 11 non-defend cuts may be the same kind of strictness (5 of the 11 have the same "no family challenge" reason as Level 14).

## Found on the way (not changed)

- `tools/build-levels.ts` has no reader for a saved pool: `--pool` keeps rows in memory and `--pool-dir` saves only manifests. `rows.json` is in the `PoolRow` shape `assignPool` takes, but using it in a build needs a small loader.
- In a `--pool` build, a defend pool row is captured before `tuneDefend`, and `placeFromPool` does not tune it (build-levels.ts:146-156, 244-258). A defend level placed from the pool would ship untuned.

## Gates a candidate passes before it can be a pool row (game main 991d0ce9, engine 0.38.0)

Pool admission is `generateDetailed`'s `onGated` call (`packages/generator/src/index.ts:624`), collected by `tools/build-levels.ts:146-156`.
There is no difficulty (D) gate at admission: `assignPool` (`packages/generator/src/pool.ts`) applies the slot's band later.

| Script gate | What it checks | Code |
|---|---|---|
| load | old manifest re-pinned to this engine/content and playable | `repin`, `playBot` |
| quick | good bot wins seeds 1-3 | index.ts:698 |
| storm | no storm can be survived with no help | index.ts:688 |
| human | human-view bot wins enough seeds | index.ts:712 |
| verify | full rating: feasible, no rater filter (idle module, trivial, stall, unreadable, duplicate), loop cap, no idle element (after stripping), objectives settle, good bot and human-view bot star checks, spare-pad trim, fun at or above the family bar | index.ts:556-624, `packages/rater/src/rate.ts:115` |

`verify` is entered through `generateDetailed` with `maxIterations: 0` and the old manifest as the only held candidate, so it is the generator's own code.
As in a real build, it may strip unused pads and re-derive the star objectives; the pool stores the verified result.

Extra gates for defend levels (family or second family), on the level as it is (no re-tune), all three measured once verify passes:

| Script gate | What it checks | Code |
|---|---|---|
| warlord | last wave holds warlords and the goal is Defeat the warlord | `bossGoal`, defendTune.ts:275 (the tuner forces this; it has no reject of its own) |
| dgate | rated D within failGap of the current sequencer target at the level's own number | `postTuneGate`, defendTune.ts:297; build-levels.ts:213 |
| rates | soft-counter check (counter bot holds 1.25x the best wrong one) on every scored wave, no mix dial | `tuneDefend` + `softCounterCheck`, defendTune.ts:489-508; build-levels.ts:201 |

Information only, not an admission gate: today's `levels:check` verdict on each passer (`tools/check-level.ts`). `build-levels.ts` does not run it.

## Every level

Engine 0.38.0, content 0.24.0. 140 of 140 levels measured: 102 pool, 38 cut.

| family | levels | pool | cut |
|---|---|---|---|
| defend | 25 | 0 | 25 |
| defend+shelter | 2 | 0 | 2 |
| harvest | 28 | 28 | 0 |
| harvest+industrialize | 2 | 0 | 2 |
| industrialize | 25 | 23 | 2 |
| industrialize+harvest | 2 | 2 | 0 |
| rescue | 24 | 21 | 3 |
| rescue+harvest | 3 | 3 | 0 |
| shelter | 26 | 23 | 3 |
| shelter+harvest | 3 | 2 | 1 |

First failing gate, cut levels:

| gate | levels |
|---|---|
| verify | 28 |
| warlord | 6 |
| human | 1 |
| quick | 2 |
| storm | 1 |

| level | family | goal | template | D | F | target | verdict | first failing gate | other failing gates | levels:check |
|---|---|---|---|---|---|---|---|---|---|---|
| s1-L026 | defend | survive | east_fields | 0.733 | 0.142 | 0.63 | cut | verify idleModule+lowFun (idle: pad medic) |  | - |
| s1-L027 | shelter | admit | north_fields | 0.066 | 0.850 | 0.67 | pool |  |  | pass |
| s1-L028 | rescue | hunt | crossroads | 0.636 | 0.614 | 0.71 | pool |  |  | pass |
| s1-L029 | harvest | sell | west_fields | 0.722 | 0.935 | 0.76 | pool |  |  | pass |
| s1-L030 | rescue+harvest | rescue | corridor | 0.829 | 0.769 | 0.80 | pool |  |  | pass |
| s1-L031 | industrialize | converters_running | east_fields | 0.179 | 0.877 | 0.40 | pool |  |  | pass |
| s1-L032 | defend | boss | corridor | 0.552 | 0.390 | 0.45 | cut | warlord last wave has no warlord | dgate D 0.552 vs target 0.450 (failGap 0.1); rates wave 1 (swarm): ratio 0.24 < 1.25 (no mix preference); wave 3 (swarm): ratio 1.14 < 1.25 (no mix preference) | - |
| s1-L033 | shelter | population | south_fields | 0.336 | 0.889 | 0.49 | pool |  |  | pass |
| s1-L034 | rescue | protein | crescent | 0.134 | 0.897 | 0.54 | cut | verify objectives (no family challenge the human-view bot earns that the ladder can miss) |  | - |
| s1-L035 | harvest | streak | south_fields | 0.508 | 0.786 | 0.58 | pool |  |  | pass |
| s1-L036 | industrialize | haul | west_fields | 0.335 | 0.708 | 0.63 | pool |  |  | pass |
| s1-L037 | defend | waves | crossroads | 0.130 | 0.269 | 0.67 | cut | verify trivial |  | - |
| s1-L038 | shelter | clear_zones | north_fields | 0.727 | 0.597 | 0.71 | pool |  |  | pass |
| s1-L039 | rescue | rescue_before_freeze | crescent | 0.689 | 0.594 | 0.76 | pool |  |  | pass |
| s1-L040 | harvest+industrialize | unlock | east_fields | 0.789 | 0.944 | 0.80 | cut | verify objectives (no family challenge the human-view bot earns that the ladder can miss) |  | - |
| s1-L041 | harvest | hire | north_fields | 0.342 | 0.902 | 0.40 | pool |  |  | pass |
| s1-L042 | industrialize | build | south_fields | 0.424 | 0.914 | 0.45 | pool |  |  | pass |
| s1-L043 | defend | hire | corridor | 0.411 | 0.170 | 0.49 | cut | verify objectives+lowFun (no family challenge the human-view bot earns that the ladder can miss) |  | - |
| s1-L044 | shelter | survive | crescent | 0.023 | 0.727 | 0.54 | pool |  |  | pass |
| s1-L045 | rescue | hunt | corridor | 0.645 | 0.459 | 0.58 | pool |  |  | pass |
| s1-L046 | harvest | earn | crossroads | 0.582 | 0.905 | 0.63 | pool |  |  | pass |
| s1-L047 | industrialize | chain | corridor | 0.336 | 0.950 | 0.67 | pool |  |  | pass |
| s1-L048 | defend | turret_level | east_fields | 0.775 | 0.373 | 0.71 | cut | verify no candidate |  | - |
| s1-L049 | shelter | core_level | north_fields | 0.751 | 0.517 | 0.76 | pool |  |  | pass |
| s1-L050 | industrialize+harvest | produce | corridor | 1.000 | 0.888 | 0.80 | pool |  |  | pass |
| s1-L051 | rescue | rescue_all | south_fields | 0.148 | 0.668 | 0.40 | pool |  |  | pass |
| s1-L052 | harvest | serve_premium | north_fields | 0.557 | 0.955 | 0.45 | pool |  |  | pass |
| s1-L053 | industrialize | converter_level | east_fields | 0.190 | 0.893 | 0.49 | pool |  |  | pass |
| s1-L054 | defend | waves_survived | west_fields | 0.271 | 0.069 | 0.54 | cut | verify lowFun |  | - |
| s1-L055 | shelter | house_all | crossroads | 0.513 | 0.765 | 0.58 | pool |  |  | pass |
| s1-L056 | rescue | crates | crescent | 0.447 | 0.933 | 0.63 | pool |  |  | pass |
| s1-L057 | harvest | currency | south_fields | 0.738 | 0.910 | 0.67 | pool |  |  | pass |
| s1-L058 | industrialize | stockpile | corridor | 0.724 | 0.908 | 0.71 | pool |  |  | pass |
| s1-L059 | defend | survive | south_fields | 0.696 | 0.193 | 0.76 | cut | verify idleModule+lowFun (idle: pad medic) |  | - |
| s1-L060 | defend+shelter | boss | corridor | - | - | 0.80 | cut | human human-view bot won 1/3 |  | - |
| s1-L061 | shelter | clear_zones | south_fields | 0.416 | 0.678 | 0.40 | pool |  |  | pass |
| s1-L062 | rescue | rescue | corridor | 0.429 | 0.851 | 0.45 | pool |  |  | pass |
| s1-L063 | harvest | earn_within | north_fields | 0.436 | 0.818 | 0.49 | pool |  |  | pass |
| s1-L064 | industrialize | hire | crossroads | 0.486 | 0.825 | 0.54 | pool |  |  | pass |
| s1-L066 | shelter | hazard_survive | crescent | 0.048 | 0.437 | 0.63 | pool |  |  | pass |
| s1-L067 | rescue | rescue_all | corridor | 0.642 | 0.972 | 0.67 | pool |  |  | pass |
| s1-L068 | harvest | bulk_order | south_fields | 0.863 | 0.865 | 0.71 | pool |  |  | pass |
| s1-L069 | industrialize | automate | corridor | 0.410 | 0.969 | 0.76 | pool |  |  | pass |
| s1-L070 | shelter+harvest | core_level | crescent | 0.784 | 0.783 | 0.80 | pool |  |  | pass |
| s1-L071 | defend | hire | south_fields | - | - | 0.40 | cut | quick good bot lost 3/3 (budget,budget,budget) |  | - |
| s1-L072 | shelter | build_count | west_fields | 0.351 | 0.493 | 0.45 | pool |  |  | pass |
| s1-L073 | rescue | rescue_before_freeze | crossroads | 0.487 | 0.824 | 0.49 | pool |  |  | pass |
| s1-L074 | harvest | sell | north_fields | 0.487 | 0.919 | 0.54 | pool |  |  | pass |
| s1-L075 | industrialize | haul | east_fields | 1.000 | 0.871 | 0.58 | pool |  |  | pass |
| s1-L076 | defend | turret_level | corridor | 0.732 | 0.218 | 0.63 | cut | warlord last wave has no warlord | dgate D 0.732 vs target 0.625 (failGap 0.1); rates wave 1 (swarm): ratio 0.35 < 1.25 (no mix preference); wave 2 (swarm): ratio 1.04 < 1.25 (no mix preference) | - |
| s1-L077 | shelter | clear_zones | south_fields | 0.676 | 0.881 | 0.67 | pool |  |  | pass |
| s1-L078 | rescue | crates | crescent | 0.340 | 0.870 | 0.71 | pool |  |  | pass |
| s1-L079 | harvest | streak | south_fields | 0.785 | 0.845 | 0.76 | pool |  |  | pass |
| s1-L081 | industrialize | converters_running | corridor | 0.149 | 0.750 | 0.40 | cut | verify objectives (no family challenge the human-view bot earns that the ladder can miss) |  | - |
| s1-L082 | defend | waves_survived | crossroads | 0.666 | 0.178 | 0.45 | cut | verify lowFun |  | - |
| s1-L084 | rescue | rescue | east_fields | 0.142 | 0.714 | 0.54 | cut | verify objectives (no family challenge the human-view bot earns that the ladder can miss) |  | - |
| s1-L085 | harvest | unlock | north_fields | 0.400 | 0.531 | 0.58 | pool |  |  | pass |
| s1-L086 | industrialize | produce | south_fields | 1.000 | 0.891 | 0.63 | pool |  |  | pass |
| s1-L087 | defend | survive | corridor | 0.725 | 0.220 | 0.67 | cut | verify idleModule (idle: pad medic) |  | - |
| s1-L088 | shelter | core_level | crescent | 0.730 | 0.812 | 0.71 | pool |  |  | pass |
| s1-L089 | rescue | hunt | corridor | 0.625 | 0.688 | 0.76 | cut | verify objectives (no family challenge the human-view bot earns that the ladder can miss) |  | - |
| s1-L091 | harvest | hire | crossroads | 0.330 | 0.768 | 0.40 | pool |  |  | pass |
| s1-L092 | industrialize | build | crescent | 0.191 | 0.912 | 0.45 | pool |  |  | pass |
| s1-L094 | shelter | population | corridor | 0.063 | 0.845 | 0.54 | pool |  |  | pass |
| s1-L096 | harvest | earn | north_fields | 1.000 | 0.944 | 0.63 | pool |  |  | pass |
| s1-L097 | industrialize | converter_level | east_fields | 0.727 | 0.890 | 0.67 | pool |  |  | pass |
| s1-L099 | shelter | house_all | east_fields | 0.463 | 0.887 | 0.76 | pool |  |  | pass |
| s1-L101 | rescue | protein | crossroads | 0.340 | 0.695 | 0.40 | pool |  |  | pass |
| s1-L102 | harvest | serve_premium | crescent | 0.501 | 0.728 | 0.45 | pool |  |  | pass |
| s1-L103 | industrialize | hire | south_fields | 0.601 | 0.934 | 0.49 | pool |  |  | pass |
| s1-L104 | defend | turret_level | corridor | 0.525 | 0.190 | 0.54 | cut | verify lowFun+lowFun |  | - |
| s1-L105 | shelter | build_count | south_fields | 0.793 | 0.509 | 0.58 | pool |  |  | pass |
| s1-L106 | rescue | rescue | north_fields | 0.616 | 0.793 | 0.63 | pool |  |  | pass |
| s1-L107 | harvest | currency | east_fields | 0.621 | 0.928 | 0.67 | pool |  |  | pass |
| s1-L108 | industrialize | automate | west_fields | 0.057 | 0.923 | 0.71 | pool |  |  | pass |
| s1-L109 | defend | hire | crossroads | 0.228 | 0.149 | 0.76 | cut | verify lowFun |  | - |
| s1-L111 | shelter | core_level | corridor | 0.489 | 0.877 | 0.40 | pool |  |  | pass |
| s1-L112 | rescue | rescue_before_freeze | south_fields | 0.470 | 0.854 | 0.45 | pool |  |  | pass |
| s1-L113 | harvest | earn_within | west_fields | 0.692 | 0.831 | 0.49 | pool |  |  | pass |
| s1-L114 | industrialize | stockpile | east_fields | 0.999 | 0.768 | 0.54 | pool |  |  | pass |
| s1-L115 | defend | survive | north_fields | 0.864 | 0.272 | 0.58 | cut | warlord last wave has no warlord | dgate D 0.864 vs target 0.581 (failGap 0.1); rates wave 1 (swarm): ratio 0.26 < 1.25 (no mix preference); wave 2 (swarm): ratio 0.50 < 1.25 (no mix preference) | - |
| s1-L116 | shelter | survive | south_fields | 0.056 | 0.419 | 0.63 | pool |  |  | pass |
| s1-L117 | rescue | hunt | crescent | 0.651 | 0.853 | 0.67 | pool |  |  | pass |
| s1-L118 | harvest | sell | south_fields | 1.000 | 0.888 | 0.71 | pool |  |  | pass |
| s1-L120 | shelter+harvest | clear_zones | north_fields | 0.811 | 0.802 | 0.80 | pool |  |  | pass |
| s1-L121 | defend | waves | east_fields | 0.290 | 0.214 | 0.40 | cut | verify idleModule+trivial (idle: pad medic) |  | - |
| s1-L122 | shelter | admit | corridor | 0.031 | 0.711 | 0.45 | pool |  |  | pass |
| s1-L124 | harvest | bulk_order | crescent | 0.534 | 0.913 | 0.54 | pool |  |  | pass |
| s1-L125 | industrialize | haul | south_fields | 0.437 | 0.849 | 0.58 | pool |  |  | pass |
| s1-L126 | defend | boss | west_fields | 0.909 | 0.233 | 0.63 | cut | warlord last wave has no warlord | dgate D 0.909 vs target 0.625 (failGap 0.1); rates wave 1 (swarm): ratio 0.24 < 1.25 (no mix preference); wave 2 (swarm): ratio 0.74 < 1.25 (no mix preference) | - |
| s1-L127 | shelter | core_level | crossroads | 0.780 | 0.852 | 0.67 | pool |  |  | pass |
| s1-L128 | rescue | protein | crescent | 0.692 | 0.894 | 0.71 | pool |  |  | pass |
| s1-L129 | harvest | streak | east_fields | 0.763 | 0.934 | 0.76 | pool |  |  | pass |
| s1-L130 | rescue+harvest | rescue | crossroads | 0.507 | 0.811 | 0.80 | pool |  |  | pass |
| s1-L132 | defend | hire | crescent | 0.446 | 0.143 | 0.45 | cut | verify idleModule+lowFun |  | - |
| s1-L133 | shelter | population | corridor | 0.513 | 0.850 | 0.49 | pool |  |  | pass |
| s1-L135 | harvest | hire | corridor | 0.456 | 0.814 | 0.58 | pool |  |  | pass |
| s1-L136 | industrialize | converter_level | east_fields | 1.000 | 0.891 | 0.63 | pool |  |  | pass |
| s1-L137 | defend | turret_level | north_fields | - | - | 0.67 | cut | quick good bot lost 1/3 (meter.base_health) |  | - |
| s1-L139 | rescue | rescue_before_freeze | west_fields | 0.752 | 0.663 | 0.76 | pool |  |  | pass |
| s1-L140 | harvest+industrialize | unlock | corridor | 1.000 | 0.329 | 0.80 | cut | verify lowFun |  | - |
| s1-L141 | harvest | earn | south_fields | 0.533 | 0.898 | 0.40 | pool |  |  | pass |
| s1-L142 | industrialize | build | north_fields | 0.346 | 0.926 | 0.45 | pool |  |  | pass |
| s1-L143 | defend | waves_survived | east_fields | 0.392 | 0.289 | 0.49 | cut | warlord last wave has no warlord | dgate D 0.392 vs target 0.494 (failGap 0.1); rates wave 2 (swarm): ratio 0.37 < 1.25 (no mix preference); wave 3 (swarm): ratio 0.95 < 1.25 (no mix preference) | - |
| s1-L144 | shelter | house_all | west_fields | 0.460 | 0.831 | 0.54 | pool |  |  | pass |
| s1-L145 | rescue | protein | crossroads | 0.942 | 0.669 | 0.58 | pool |  |  | pass |
| s1-L146 | harvest | serve_premium | crescent | 0.626 | 0.892 | 0.63 | pool |  |  | pass |
| s1-L147 | industrialize | chain | south_fields | 0.626 | 0.951 | 0.67 | pool |  |  | pass |
| s1-L148 | defend | survive | corridor | 0.761 | 0.226 | 0.71 | cut | verify idleModule |  | - |
| s1-L149 | shelter | heat_hold | south_fields | 0.747 | 0.316 | 0.76 | cut | verify lowFun+lowFun |  | - |
| s1-L150 | industrialize+harvest | hire | east_fields | 0.693 | 0.969 | 0.80 | pool |  |  | pass |
| s1-L151 | rescue | crates | north_fields | 0.379 | 0.694 | 0.40 | pool |  |  | pass |
| s1-L152 | harvest | currency | south_fields | 0.403 | 0.891 | 0.45 | pool |  |  | pass |
| s1-L155 | shelter | clear_zones | corridor | 0.593 | 0.567 | 0.58 | pool |  |  | pass |
| s1-L157 | harvest | earn_within | west_fields | 0.672 | 0.805 | 0.67 | pool |  |  | pass |
| s1-L158 | industrialize | produce | east_fields | 0.999 | 0.846 | 0.71 | pool |  |  | pass |
| s1-L159 | defend | hire | north_fields | 0.310 | 0.164 | 0.76 | cut | verify idleModule+lowFun |  | - |
| s1-L160 | defend+shelter | boss | crescent | 0.992 | 0.900 | 0.80 | cut | verify ladderSpent |  | - |
| s1-L161 | shelter | hazard_survive | south_fields | 0.007 | 0.090 | 0.40 | cut | verify lowFun |  | - |
| s1-L162 | rescue | rescue | west_fields | 0.448 | 0.835 | 0.45 | pool |  |  | pass |
| s1-L163 | harvest | sell | crossroads | 0.986 | 0.911 | 0.49 | pool |  |  | pass |
| s1-L164 | industrialize | converters_running | north_fields | 0.532 | 0.891 | 0.54 | pool |  |  | pass |
| s1-L165 | defend | turret_level | east_fields | 0.618 | 0.270 | 0.58 | cut | warlord last wave has no warlord | rates wave 1 (swarm): ratio 0.82 < 1.25 (no mix preference) | - |
| s1-L166 | shelter | core_level | corridor | 0.622 | 0.925 | 0.63 | pool |  |  | pass |
| s1-L167 | rescue | rescue_all | west_fields | 0.665 | 0.832 | 0.67 | pool |  |  | pass |
| s1-L168 | harvest | streak | crescent | 0.718 | 0.924 | 0.71 | pool |  |  | pass |
| s1-L169 | industrialize | stockpile | south_fields | 0.475 | 0.895 | 0.76 | pool |  |  | pass |
| s1-L170 | shelter+harvest | build_count | corridor | 0.656 | 0.950 | 0.80 | cut | verify stall |  | - |
| s1-L171 | defend | waves_survived | south_fields | 0.961 | 0.397 | 0.40 | cut | verify idleModule (idle: pad medic) |  | - |
| s1-L172 | shelter | core_level | east_fields | 0.448 | 0.701 | 0.45 | pool |  |  | pass |
| s1-L173 | rescue | hunt | north_fields | 0.436 | 0.588 | 0.49 | pool |  |  | pass |
| s1-L174 | harvest | bulk_order | crossroads | 0.990 | 0.906 | 0.54 | pool |  |  | pass |
| s1-L175 | industrialize | haul | west_fields | 1.000 | 0.676 | 0.58 | cut | verify no candidate (idle: no winning run) |  | - |
| s1-L176 | defend | survive | crescent | 0.662 | 0.168 | 0.63 | cut | verify lowFun+lowFun |  | - |
| s1-L178 | rescue | rescue_before_freeze | west_fields | 0.753 | 0.699 | 0.71 | pool |  |  | pass |
| s1-L179 | harvest | hire | corridor | 0.735 | 0.930 | 0.76 | pool |  |  | pass |
| s1-L180 | rescue+harvest | protein | crescent | 0.809 | 0.761 | 0.80 | pool |  |  | pass |
| s1-L181 | industrialize | converter_level | crossroads | 0.373 | 0.790 | 0.40 | pool |  |  | pass |
| s1-L182 | defend | waves | crescent | 0.204 | 0.214 | 0.45 | cut | verify idleModule+trivial (idle: pad medic) |  | - |
| s1-L183 | shelter | house_all | south_fields | - | - | 0.49 | cut | storm storm 0 survived with no help |  | - |
