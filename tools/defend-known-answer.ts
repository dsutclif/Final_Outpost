import { content } from "../packages/content/src/index.js";
import { createSim, TPS } from "../packages/sim/src/index.js";
import { BRACKET_STOP, tuneDefend } from "../packages/generator/src/defendTune.js";

// Known-answer level (defend framework plan): one lane, one raider wave, towers only. Its right size is worked out by hand from
// tower damage and raider hit points; the tuner's own search (tuneDefend, only-turrets strategy) must land within one step
// (BRACKET_STOP 1.10) of it. Guards the tuner against ruler bugs: sizes that follow the search grid instead of the game.
//   pnpm exec vite-node tools/defend-known-answer.ts -- [--seeds 1,2,3,4] [--check]
// Exit 1 on FAIL. --check also plays the sim at a few sizes with an unkillable base and prints sim vs formula base damage.
//
// The level: a 120-wide, 1200-tall map, the core at (60, 900) with one built tower (struct.ranged_defense, tier 1) on it, no
// walls, no pads, no people, the commander parked at (60, 1150) (out of raider shot range 100 of the base ring at 64, and his
// own ranged shot off). One wave of N = 12 raiders (hostile.raider_humanoid) from the north, gap 2.2 s. The tuner scales the
// wave by m: count round(N m), gap g/m. Nothing else fights, so the only randomness is each raider's spawn x in [30, 90]
// (at least 950 units out, so its path to the core is at most 0.5 units longer): seeds barely matter.
//
// Content numbers (structures.json, enemies.json, defaults.json; 30 ticks/s):
//   tower: damage 2, tier-1 range 115, rate 0.35 s = 11 ticks (round(10.5)); raider: hp 4, armour 0 -> 2 shots per raider.
//   The tower shoots the nearest raider in range (the front one), so it kills one raider every S = 2 x 11 = 22 ticks
//   (first shot on the tick the raider enters range, the kill rt = 11 ticks later, the next raider's first shot 11 after that).
//   raider: speed 36/s = 1.2 units/tick, stops at defense.baseRange 64 and shoots the base (shot damage 1 x defense.baseDamage 1)
//   every 1.5 s = 45 ticks, its first shot the tick after it gets there. Range edge to base ring: (115 - 64) / 1.2 = 42.5 -> tau 43 ticks.
//   base: meters.baseHealth 15; the run is lost when the base reaches 0, so it survives D <= 14 hits.
// Raider i (0-based) enters range at E0 + i r (r = gap in ticks = round(30 g / m)). If r >= S the tower is always free:
// every raider dies 11 ticks after entering, 32 ticks short of the base, so no hits at all. If r < S the tower falls behind
// from the first raider: first shot at E0 + i S, kill at E0 + i S + 11, base reached at E0 + i r + 43, so raider i stands at
// the base for L_i = i (S - r) - 33 ticks (it shoots at 0, 45, 90, ...): hits_i = L_i >= 0 ? 1 + floor(L_i / 45) : 0.
//   D(m) = sum over i < round(N m) of hits_i.
// Continuous form (delta = S - 30 g / m, n = N m): the leakers are k = n - 33 / delta, D ~= k + delta k^2 / 90.
// Arrivals outpace kills at m* = 30 g / S = 66 / 22 = 3.0; the base buffer (15 hits) adds a little: with N = 12, g = 2.2,
// m = 3.15 gives r = 21, delta 1, n 38: leakers i = 33..37, D = 5 (win); m = 3.3 gives r = 20, delta 2, n 40: leakers
// i = 17..39, D = 24 (loss). Exact: hand answer = the largest m (scanned in 0.1% steps) with D <= 14.

type Json = Record<string, any>;
const args = process.argv.slice(2).filter((a) => a !== "--");
const val = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };

export const N = 12, GAP = 2.2, BASE_HP = 15;
/** The rate point: arrivals outpace kills past m* = 30 g / S (content 0.24.0: tower damage 4 kills a 4 hp raider in one shot, S = 11, m* = 6.0). */
export function ratePoint(g0 = GAP): number { return (TPS * g0) / handNumbers().S; }

export function knownLevel(n = N, gap = GAP, baseHp = BASE_HP): Json {
  return {
    id: "known-answer", seed: 1, engineVersion: "0.38.0", contentVersion: "0.24.0",
    map: { w: 120, h: 1200, zones: ["base"] },
    modules: ["barrier_lines", "build_pads", "carry", "core", "defense", "gather", "sales"],
    start: [60, 1150],
    entities: [
      { type: "sink.core", id: "core", at: [60, 900], params: { fuel: 16, level: 1 } },
      { type: "struct.ranged_defense", id: "tower", at: [60, 900] },
    ],
    people: [],
    waves: [{ t: 5, counts: { "hostile.raider_humanoid": n }, side: "n", gap }],
    events: [],
    params: { "core.burn": 0, "player.rangedRange": 0, "defense.maxLive": 1, "meters.baseHealth": baseHp },
    goal: { type: "waves_survived", n: 1 },
    family: "defend",
    fail: ["meter.base_health"],
  };
}

/** Hand formula numbers, read from content (see the derivation above). */
/** Hand numbers from the content: tower reload rt and kill time S (ticks), the walk from range edge to base tau, the raider shot interval, and the base damage per raider shot (shot damage x defense.baseDamage; content 0.24.0: raider shot damage 2). */
export function handNumbers(): { rt: number; S: number; tau: number; shot: number; dmg: number } {
  const S0 = (content as any).structures["struct.ranged_defense"], R = (content as any).hostiles["hostile.raider_humanoid"], d = (content as any).defaults;
  const tier = S0.tiers[0];
  const rt = Math.max(1, Math.round(tier.rate * TPS));
  const shots = Math.ceil(R.hp / Math.max(1, S0.damage - (R.armour ?? 0)));
  const tau = Math.ceil((tier.range - d["defense.baseRange"]) / (R.speed / TPS));
  return { rt, S: shots * rt, tau, shot: Math.round(R.shot.interval * TPS), dmg: Number(R.shot.damage ?? 1) * Number(d["defense.baseDamage"] ?? 1) };
}

/** Base damage the hand formula predicts for the wave at multiplier m (hits x damage per hit). */
export function handDamage(m: number, n0 = N, g0 = GAP): number {
  const { rt, S, tau, shot, dmg } = handNumbers();
  const n = Math.max(1, Math.round(n0 * m)), r = Math.max(1, Math.round((TPS * g0) / m));
  if (r >= S) return 0;
  let D = 0;
  for (let i = 0; i < n; i++) { const L = i * (S - r) + rt - tau - 1; if (L >= 0) D += 1 + Math.floor(L / shot); }
  return D * dmg;
}

/** The hand answer: the largest m (0.1% steps up from 1) before the first m the formula loses. */
export function handHold(n0 = N, g0 = GAP, hp = BASE_HP): number {
  let m = 1;
  while (handDamage(m * 1.001, n0, g0) < hp) m *= 1.001;
  return m;
}

/** One sim run with no input: true when the wave is cleared with the base alive. */
export function playIdle(m: Json, seed: number, maxS = 600): boolean {
  const sim = createSim({ ...m, seed }, { content });
  for (let t = 0; t < maxS * TPS && !sim.state.over; t++) sim.step({ dx: 0, dy: 0 });
  return sim.state.won === true;
}

function simDamage(mult: number, seed: number): number {
  const sim = createSim({ ...knownLevel(Math.max(1, Math.round(N * mult)), Math.round((GAP / mult) * 1000) / 1000, 1000), seed }, { content });
  for (let t = 0; t < 600 * TPS && !sim.state.over; t++) sim.step({ dx: 0, dy: 0 });
  return 1000 - (sim.state as any).meters.baseHealth;
}

if (!process.env["VITEST"]) {
  const t0 = Date.now();
  const seeds = val("seeds", "1,2,3,4").split(",").map(Number);
  const hand = handHold();
  console.log(`known-answer: N ${N} raiders, gap ${GAP} s, base ${BASE_HP}; formula ${JSON.stringify(handNumbers())}; hand answer m = ${hand.toFixed(3)} (D ${handDamage(hand)} at it, ${handDamage(hand * 1.001)} just above)`);
  let fails = 0;
  for (const sd of seeds) {
    const r = tuneDefend(knownLevel(), content, { playFn: (x, _s, s) => playIdle(x, s + sd * 1000), strategies: ["turrets_first"], gate: false, full: false, counterSize: false, realHistory: false });
    const h = r.waves[0]!.holds["turrets_first"]!;
    const ratio = h.hold / hand, ok = h.censored === null && ratio >= 1 / BRACKET_STOP && ratio <= BRACKET_STOP;
    if (!ok) fails++;
    console.log(`${ok ? "PASS" : "FAIL"} seed ${sd}: measured hold ${h.hold.toFixed(3)}${h.censored ? ` (censored ${h.censored})` : ""} vs hand ${hand.toFixed(3)}, ratio ${ratio.toFixed(3)} (one step ${BRACKET_STOP}); grid ${h.grid.map((g, i) => `${g.toFixed(3)}${h.shares[i] ? "W" : "L"}`).join(" ")}`);
  }
  if (args.includes("--check")) for (const f of [0.9, 0.97, 1, 1.03, 1.1, 1.3]) console.log(`check m ${(hand * f).toFixed(3)}: formula D ${handDamage(hand * f)}, sim D ${simDamage(hand * f, 1)}`);
  console.log(`${fails === 0 ? "KNOWN-ANSWER: PASS" : `KNOWN-ANSWER: FAIL (${fails}/${seeds.length} seeds)`} in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  process.exit(fails === 0 ? 0 : 1);
}
