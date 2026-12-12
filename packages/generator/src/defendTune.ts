import { applyModeOverlay, MAX_SPAWN_RATE, type Content } from "@fo/content";
import { repin } from "@fo/rater";
import { playBot, GAP_STRATEGIES, PROFILES, type DefendRecord, type ModelStrategy } from "@fo/bots";
import { TPS, combatTraits } from "@fo/sim";
import { GEN, shapeWaves, type WaveShape } from "./build.js";
import { spawnSecondsOf } from "./defendProbe.js";
import { affordRow } from "./replacement.js";
import { COUNTER } from "./windows.js";
import { BRACKET_STOP, COUNTER_OF, WARLORD, baseRateOf, convergeHold, firstCounterWave, ladderBots, shapeOfCounts, type SearchResult, type SoftCounter } from "./counterCheck.js";
import { RATE_MAX, calcNeed, calcRewardRuns, calcOf, calcSeedCell, dropOf, mixPreference, mixStep, modeScaleSeed, seedRate, type Calc, type MixStep, type ModeName, type RateSeed, type RewardRun, type SeedCell } from "./rateSeed.js";
export { BRACKET_STOP, convergeHold, shapeOfCounts, type SearchResult } from "./counterCheck.js";
export type { ModeName } from "./rateSeed.js";

// S9a (outpost-ops#525, plan fo-tune-data/defend-rates/S9-plan.md): the defend tuner sets per-wave arrival RATES, never counts. The generator still decides shapes,
// counts (sized from scrap, so drops pay for the purchase list) and lanes. The calculator seeds each wave's rate (windows.ts), the soft-counter check (counterCheck.ts,
// margin 1.25) bounds it and may move the mix, the tower-pad preparation lever times pads and wave starts, then one level-wide scale f (Pilot) and one rateScale each
// for Cadet and Captain are searched against the mode rows (clear and star rows). Rule 1 and rules A/B/C (391e2edf) and the size search are deleted.
type Json = Record<string, any>;
/** Scripted shape sequence for a tuned defend level: wave 0 swarm (mites), raider / swarm alternating, and the last wave the warlord (rule 4:
 * every defend level 6-25 ends with a warlord wave and its goal is Defeat the warlord). No LLM, no per-level edit. */
export function tuneShapes(n: number): WaveShape[] {
  const cyc: WaveShape[] = ["raider", "swarm"];
  return Array.from({ length: n }, (_, k) => (k === 0 ? "swarm" : n >= 3 && k === n - 1 ? "warlord" : cyc[(k - 1) % cyc.length]!));
}

/** Recompose the manifest's waves by tuneShapes (each wave keeps its points); warlords come in small groups (generator.json warlord.max). */
export function reshapeWaves(m: Json, c: Content): void {
  const ws = m["waves"] as any[];
  shapeWaves(ws, new Set(ws), c, GEN.defendCounters.shapes, { seed: 0, spawnMax: GEN.defendWaves.spawnMax, minGap: GEN.defendWaves.minGap, seq: tuneShapes(ws.length) });
}

/** Combat traits for a level: the game-wide content value (0 on legacy story levels); a level param is never read (combatTraits). */
export function levelTraits(m: Json, c: Content): number { return combatTraits(String(m["id"] ?? ""), m["params"] as Record<string, number> | undefined, c); }

/** Can the only-X bot for strategy s (its defence class, or the commander's own hit) damage attacker type t at all? Hit - armour > 0;
 * drone troops also lose troopArmour. The full bot buys every class, so it can hurt anything any class can. */
export function canHurt(c: Content, s: string, t: string, traits: number = Number(c.defaults?.["combat.traits"] ?? 0)): boolean {
  const h = (c.hostiles[t] ?? {}) as Json;
  const arm = Number(h["armour"] ?? 0), ta = Number(h["troopArmour"] ?? 0);
  const hit: Record<string, number> = {
    turrets_first: Number((c.structures["struct.ranged_defense"] as Json)?.["damage"] ?? 2),
    guards_first: Number((c.roles["role.defender"] as Json)?.["damage"] ?? 3),
    drones_first: Number((c.structures["struct.barracks"] as Json)?.["troops"]?.["damage"] ?? 1) - ta,
  };
  if (Number(c.defaults?.["player.attackDamage"] ?? 1) - arm > 0) return true;
  // guards pierce armour under combat.traits bit 2 (sim combat.ts landed)
  const armOf = (k: string): number => (k === "guards_first" && (traits & 2) ? 0 : arm);
  return s === "full" ? Object.entries(hit).some(([k, x]) => x - armOf(k) > 0) : (hit[s] ?? 0) - armOf(s) > 0;
}

const salvage = (e: Json): number => Number(e["cost"]?.["res.salvage"] ?? Infinity);
const openAt = (e: Json, k: number): boolean => Number(e["requires"]?.["wave"] ?? 0) <= k;

/** Each strategy's first own purchase price open by wave k: a tower (cheapest open socket), a guard (train), drones (guard post Lv2). */
export function firstBuys(m: Json, k: number): Record<ModelStrategy, number> {
  const ents = (m["entities"] as Json[]).filter((e) => e["type"] === "pad.build" || e["type"] === "pad.hire");
  const min = (xs: Json[]) => Math.min(Infinity, ...xs.map(salvage));
  return {
    turrets_first: min(ents.filter((e) => e["build"] === "struct.ranged_defense" && openAt(e, k))),
    guards_first: min(ents.filter((e) => e["type"] === "pad.hire" && e["role"]?.["role"] === "role.defender")),
    drones_first: min(ents.filter((e) => e["build"] === "struct.barracks.t2")),
  } as Record<ModelStrategy, number>;
}

/** Salvage dropped by the waves that start before wave k, plus the level's start salvage. */
export function budgetBefore(m: Json, k: number, c: Content): number {
  const ws = m["waves"] as Json[];
  const tk = Number(ws[k]?.["t"] ?? 0);
  const start = Number(m["params"]?.["start.salvage"] ?? m["params"]?.["start.currency"] ?? 0);
  const piles = (m["entities"] as Json[]).filter((e) => e["type"] === "node.salvage_pile").reduce((a, e) => a + Number(e["stock"] ?? c.nodes["node.salvage_pile"]?.stock ?? 0), 0);
  return start + piles + ws.filter((w, i) => i !== k && Number(w["t"] ?? 0) < tk).reduce((a, w) =>
    a + Object.entries(w["counts"] as Record<string, number>).reduce((b, [h, n]) => b + n * (c.hostiles[h]?.drops["res.salvage"] ?? 0), 0), 0);
}

/** Item 6 (panel 2026-12-04): why hard-counter wave k (raider or mite, k >= 1) is unscored (some strategy cannot afford its first purchase before it),
 * or null when it is scored or not a hard-counter wave. An unscored hard-counter wave is never margin-sized: the slot goes to the pool. */
export function unscoredCounterWave(m: Json, k: number, c: Content, ss: readonly ModelStrategy[] = GAP_STRATEGIES): string | null {
  const w = (m["waves"] as Json[])[k];
  if (k < 1 || !w || !ladderBots(String(w["shape"] ?? shapeOfCounts(w["counts"])))) return null;
  const budget = budgetBefore(m, k, c), fb = firstBuys(m, k);
  const short = ss.filter((s) => budget < fb[s]);
  return short.length ? `unscored hard-counter wave: ${short.map((s) => `${s.split("_")[0]} needs ${fb[s]}`).join(", ")} (budget ${budget}); no margin sizing for a counter wave` : null;
}

// ---- converging search, affordability gate, mode grid (outpost-ops#273, knob panel 2026-12-01) ----
/** Counter separation floor: the counter's hold must beat the next-best only-X bot by this ratio (cliff x seed noise, about 1.25). */
export const SEPARATION = 1.25;

/** Stand-in bots per mode (Doug 2026-11-30) and the success grid: win rate of the first try, of 2+ stars, of 3 stars. */
export const MODE_GRID: Record<ModeName, { bot: string; clear: number; star2: number; star3: number }> = {
  cadet: { bot: "weak", clear: 0.95, star2: 0.9, star3: 0.8 },
  pilot: { bot: "average", clear: 0.9, star2: 0.7, star3: 0.5 },
  captain: { bot: "human", clear: 0.8, star2: 0.5, star3: 0.3 },
};

/** Wilson score interval for k wins in n runs (z 1.645, 90%). */
export function wilson(k: number, n: number, z = 1.645): [number, number] {
  if (n === 0) return [0, 1];
  const p = k / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), r = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - r) / d, (c + r) / d];
}

/** Runs one measurement until its interval separates from the target rate, or `max` runs (seed noise decides the run count, no margin formula). */
export function rateVs(run: (seed: number) => boolean, target: number, min = 5, max = 30): { wins: number; n: number; rate: number; pass: boolean; decided: boolean } {
  let k = 0, n = 0;
  while (n < max) {
    if (run(n + 1)) k++;
    n++;
    if (n >= min) { const [lo, hi] = wilson(k, n); if (lo >= target || hi < target) break; }
  }
  const [lo, hi] = wilson(k, n);
  return { wins: k, n, rate: k / n, pass: k / n >= target, decided: lo >= target || hi < target };
}

const DEFENCE_PADS = (m: Json): Json[] => (m["entities"] as Json[]).filter((e) => (e["type"] === "pad.hire" && e["role"]?.["role"] === "role.defender") || (e["type"] === "pad.build" && e["build"] === "struct.ranged_defense"));
const PILE = "node.salvage_pile";

/** Worst-case price of a wave's counter before wave k: its base price grown by every cheaper defence purchase open at k bought first (pads.defenceGrowth each). */
export function counterNeed(m: Json, k: number, counter: ModelStrategy): number {
  const fb = firstBuys(m, k);
  const base = fb[counter];
  if (!Number.isFinite(base)) return Infinity;
  const growth = Number(m["params"]?.["pads.defenceGrowth"] ?? 1);
  const n = DEFENCE_PADS(m).filter((e) => salvage(e) < base && openAt(e, k)).length;
  return base * Math.pow(growth, n);
}

export interface PileGate { stock: number; piles: number; ok: boolean; rows: { k: number; counter: string; need: number; budget: number }[] }

/**
 * Affordability gate, by arithmetic (outpost-ops#273): the smallest salvage pile stock (content node.salvage_pile.stock, a per-level override; never below the
 * content value) at which every scored wave's counter is affordable before the wave arrives, at its worst-case grown price. Wave 0 is the opening (never scored).
 * Budget = start salvage + piles x stock + salvage dropped by the earlier waves (template sizes). Sets `stock` on each pile entity of m. ok=false: even `maxStock` is not enough.
 */
export function setPileStock(m: Json, c: Content, maxStock = 64): PileGate {
  const piles = (m["entities"] as Json[]).filter((e) => e["type"] === PILE);
  const def = Number(c.nodes[PILE]?.stock ?? 0);
  const ws = m["waves"] as Json[];
  const rowsAt = (s: number): PileGate["rows"] => {
    for (const p of piles) p["stock"] = s;
    return ws.flatMap((w, k) => {
      const counter = COUNTER_OF[String(w["shape"] ?? "")];
      return k >= 1 && counter ? [{ k, counter, need: counterNeed(m, k, counter), budget: budgetBefore(m, k, c) }] : [];
    });
  };
  if (piles.length === 0) { const rows = rowsAt(def); return { stock: def, piles: 0, ok: rows.every((r) => r.budget >= r.need), rows }; }
  for (let s = def; s <= maxStock; s++) { const rows = rowsAt(s); if (rows.every((r) => r.budget >= r.need)) return { stock: s, piles: piles.length, ok: true, rows }; }
  return { stock: maxStock, piles: piles.length, ok: false, rows: rowsAt(maxStock) };
}

/** One logged measurement (JSONL): what was played and what happened, for a fitted hold model later. */
export interface HoldRecord {
  level: string; phase: string; wave: number; bot: string; mult: number; stock: number | null; seed: number; won: boolean; ms: number;
  /** Run log (Phase 1): wave of death (-1 won), buys "wave:family", guards standing when the warlord came (-1 none), peak live, seconds at the live cap. */
  death?: number; goalUnmet?: boolean; econ?: { earned: number; spent: number; bank: number }[]; buys?: string[]; guardsAtWarlord?: number; peakLive?: number; capS?: number;
  /** Fingerprint: commit, content hash and the like (TuneOptions.fingerprint). Numbers from another fingerprint are stale. */
  fp?: Record<string, string>;
}

export interface ModeCheck {
  mode: ModeName; bot: string; wins: number; runs: number; rate: number; target: number; pass: boolean; decided: boolean; stars: { two: number; three: number; scorable: boolean };
  /** Runs where a warlord came, and those that had 2+ guards standing then (Phase 1 gate: 95%). */
  warlord: { reached: number; guards2: number };
  /** Runs per wave of death (index = wave), losses in the fight only. */
  deaths: number[];
  /** Lost runs that cleared every wave with the base standing but never finished the goal (not a death; loud warning). */
  goalUnmet: number;
  /** Runs that reached the first warlord wave with salvage income (earned before it, plus the starting bank) below two guards at their worst-case grown price. */
  guardsUnaffordable: number;
  peakLive: number; capSeconds: number;
  /** S9: star rows (null: not gated), live-cap seconds within CAP_SECONDS, peak live within peakLiveMax; rowPass = all of them and the clear row. */
  starPass: boolean | null; capOk: boolean; peakOk: boolean; rowPass: boolean;
  /** S9b: runs lost on the warlord wave with fewer than GOAL_GUARDS guards standing when it came: `poor` = the bank at that wave's start was below the
   * missing guards at their grown price (pile stock is the lever), `time` = it was not (prep time is the lever). Optional: fixtures may leave it out. */
  warlordLoss?: { poor: number; time: number };
  /** S9d: won runs that lost the gate_held star (absent: none): the star shares had the gate held, and the wave that most often broke it first. */
  gate?: { runs: number; two: number; three: number; wave: number };
}

/** A fingerprint mismatch: the record was measured on other code or content (stale). Keys missing on either side do not count. */
export function staleKeys(rec: Pick<HoldRecord, "fp">, now: Record<string, string>): string[] {
  return Object.keys(now).filter((k) => rec.fp?.[k] !== undefined && rec.fp[k] !== now[k]);
}

export const STAND_IN: Record<ModeName, string> = { cadet: "weak", pilot: "average", captain: "human" };

// ---- Counter pads open before the first counter wave (general rule, 2026-12-04, Level 10 evidence) ----

/** Margin: the counter pads a wave needs are open and affordable this many seconds before it starts. */
export const COUNTER_PAD_MARGIN_S = 15;
/** Guards the stand-in buys first for a warlord goal card (rule 1b: 1-2 guards; the worst case). */
export const GOAL_GUARDS = 2;

const counterPadOf = (counter: ModelStrategy) => (e: Json): boolean =>
  counter !== "guards_first" && e["type"] === "pad.build" && (counter === "turrets_first" ? e["build"] === "struct.ranged_defense" : e["build"] === "struct.barracks.t2"); // guards: hires, no pads (rule A re-map)
const unlockWave = (e: Json): number => Number(e["requires"]?.["wave"] ?? 0);

export interface CounterPadRow { k: number; counter: string; need: number; afford: number; t: number; opened: string[]; shifted: number; ok: boolean; /** The level's first hard-counter wave (its pads open at level start). */ first: boolean }

/**
 * The counter-pad rule, by arithmetic on the level file (no bot): for every hard-counter wave k, the pads of its counter needed to reach `need[k]`
 * (the full-kit ladder bot's counter count at wave k's arrival) must be open, and affordable, at least COUNTER_PAD_MARGIN_S before wave k starts:
 * max(unlock time, afford time) + margin <= t_k. The afford time is when the level's salvage (start piles, then each earlier wave's drops once that
 * wave has spawned) first covers GOAL_GUARDS guards and those pads at their grown prices. Fix (apply = true): open the needed pads at the latest
 * wave start that still meets the margin (at the level start when none does); when even then the money comes too late, wave k and every later
 * wave start later by the shortfall (rule 1b's level duty). Returns one row per hard-counter wave.
 */
export function counterPads(m: Json, c: Content, need: Record<number, number>, apply = true): CounterPadRow[] {
  const ws = m["waves"] as Json[];
  const ents = m["entities"] as Json[];
  const growth = Number(m["params"]?.["pads.defenceGrowth"] ?? c.defaults?.["pads.defenceGrowth"] ?? 1);
  const def = Number(c.nodes[PILE]?.stock ?? 0);
  const rows: CounterPadRow[] = [];
  const k1 = firstCounterWave(m);
  for (let k = 1; k < ws.length; k++) {
    const shape = String(ws[k]!["shape"] ?? shapeOfCounts(ws[k]!["counts"]));
    const lb = ladderBots(shape);
    if (!lb || need[k] === undefined) continue;
    const n = need[k]!;
    const tk = (): number => Number(ws[k]!["t"] ?? 0);
    const pads = ents.filter(counterPadOf(lb.counter)).sort((a, b) => unlockWave(a) - unlockWave(b));
    const chosen = pads.slice(0, Math.min(n, pads.length));
    const guard = ents.filter((e) => e["type"] === "pad.hire" && e["role"]?.["role"] === "role.defender").map(salvage).sort((a, b) => a - b)[0] ?? 0;
    let cost = 0, buys = 0;
    for (const p of [...Array.from({ length: GOAL_GUARDS }, () => guard), ...chosen.map(salvage)]) cost += p * Math.pow(growth, buys++);
    // salvage over time: piles at the start; each earlier wave's drops once it has spawned (t + its spawn seconds: spawnSecondsOf reads the rate schedule)
    const income: [number, number][] = [[0, ents.filter((e) => e["type"] === PILE).reduce((a, e) => a + Number(e["stock"] ?? def), 0)]];
    for (const w of ws.slice(0, k)) {
      const cs = w["counts"] as Record<string, number>;
      const drop = Object.entries(cs).reduce((a, [h, x]) => a + x * Number(c.hostiles[h]?.drops?.["res.salvage"] ?? 0), 0);
      income.push([Number(w["t"] ?? 0) + spawnSecondsOf(w, cs), drop]);
    }
    income.sort((a, b) => a[0] - b[0]);
    let have = 0, afford = Infinity;
    for (const [t, x] of income) { have += x; if (have >= cost) { afford = t; break; } }
    const opened: string[] = [];
    let shifted = 0;
    const openT = (e: Json): number => (unlockWave(e) > 0 ? Number(ws[unlockWave(e)]?.["t"] ?? 0) : 0);
    if (apply) {
      for (const p of chosen.filter((e) => openT(e) + COUNTER_PAD_MARGIN_S > tk())) {
        const j = [...ws.keys()].filter((i) => i < k && Number(ws[i]!["t"] ?? 0) + COUNTER_PAD_MARGIN_S <= tk()).pop();
        if (k === k1 || j === undefined || j === 0) delete p["requires"]["wave"]; else p["requires"]["wave"] = j;
        if (Object.keys(p["requires"]).length === 0) delete p["requires"];
        opened.push(String(p["id"]));
      }
      const short = Math.max(0, ...chosen.map(openT), afford) + COUNTER_PAD_MARGIN_S - tk();
      if (Number.isFinite(short) && short > 0) { shifted = Math.ceil(short); for (const w of ws.slice(k)) w["t"] = Number(w["t"] ?? 0) + shifted; }
    }
    const unlockT = Math.max(0, ...chosen.map(openT));
    rows.push({ k, counter: lb.counter, need: n, afford, t: tk(), opened, shifted, ok: chosen.length >= n && Math.max(unlockT, afford) + COUNTER_PAD_MARGIN_S <= tk(), first: k === k1 });
  }
  return rows;
}

/**
 * Generator rules for a defend level before it is tuned: no combat.traits level param (one game-wide content value, panel 2026-12-04;
 * Manifest parsing rejects a level that carries one), and on a level with a warlord enough colonists for the warlord's guards (rule 2 (6):
 * guards = colonists - 1, never below need + 1, need = GOAL_GUARDS). Returns what it changed.
 */
export function defendLevelRules(m: Json): string[] {
  const did: string[] = [];
  const params = ((m["params"] ??= {}) as Json);
  if (params["combat.traits"] !== undefined) { delete params["combat.traits"]; did.push("combat.traits level param removed (game-wide content value)"); }
  const warlord = (m["waves"] as Json[] | undefined ?? []).some((w) => ((w["counts"] as Record<string, number>)[WARLORD] ?? 0) > 0);
  if (warlord) {
    const people = ((m["people"] ??= []) as Json[]);
    const want = GOAL_GUARDS + 2;
    let idle = people.filter((p) => p["role"] === "idle").length;
    if (idle < want) { did.push(`colonists ${idle} -> ${want}`); while (idle < want) { people.push({ role: "idle" }); idle++; } }
  }
  return did;
}

/** Rule 4: a defend level whose last wave holds warlords ends on "Defeat the warlord", n = the warlords on that wave (computed, never pinned). */
export function bossGoal(m: Json): number {
  const ws = m["waves"] as Json[];
  const n = Number((ws[ws.length - 1]?.["counts"] as Record<string, number> | undefined)?.[WARLORD] ?? 0);
  if (n <= 0) return 0;
  m["goal"] = { type: "boss", n };
  const objs = (m["objectives"] ??= []) as Json[];
  const main = objs.find((x) => x["id"] === "main");
  if (main) { main["kind"] = "boss"; main["params"] = { n }; } else objs.unshift({ id: "main", kind: "boss", params: { n } });
  return n;
}

// ---- Rule A (panel 2026-12-04 build failures): one authority per quantity ----

/** Who rejected a slot: no feasible candidate, the D gate (before tuning for non-defend slots, after tuning for defend slots) or the rates pool. */
export type SlotAuthority = "feasibility" | "D gate (pre-tune)" | "rates pool" | "D gate (post-tune)";
/** The pre-tune screen. A defend slot needs only a feasible candidate (the search's verified pick: structurally valid, not trivial, not humanLost);
 * rule 1 resizes its waves, so its D is judged on the tuned level (postTuneGate). Other slots keep the D gate here. null = passes. */
export function preTuneGate(defend: boolean, D: number | null, target: number, failGap: number): SlotAuthority | null {
  if (D === null) return "feasibility";
  return !defend && Math.abs(D - target) > failGap ? "D gate (pre-tune)" : null;
}
/** The D gate on a tuned defend level (rated once, its waves at the Pilot sizes): outside failGap of the sequencer target the slot pools. */
export function postTuneGate(D: number, target: number, failGap: number): SlotAuthority | null {
  return Math.abs(D - target) > failGap ? "D gate (post-tune)" : null;
}

// ---- the rate tuner (S9a) ----

/** Seconds per run a mode's stand-in may spend at the 200 live cap (amended rule 3: Cadet and Pilot 0, Captain 5). */
export const CAP_SECONDS: Record<ModeName, number> = { cadet: 0, pilot: 0, captain: 5 };
/** Mix dial (plan 3.3): at most this many steps per wave, each moving this share of the wave's drop value. */
export const MIX_STEPS = 3;
export const MIX_FRAC = 0.1;
/** Smallest scale the searches go to. */
export const SCALE_MIN = 1 / 16;
/** Smallest rate written (spawns/s; the file needs a positive rate). */
const RATE_FLOOR = 0.05;
/** S9b warlord-wave levers (plan 5: prep time and pile stock only; the warlord is never weakened): the warlord wave (and any after it) starts
 * PREP_STEP_S later per step, up to PREP_MAX_S; each salvage pile gains STOCK_STEP per step, up to STOCK_MAX_ADD over the gate's stock. */
export const PREP_STEP_S = 15;
export const PREP_MAX_S = 60;
export const STOCK_STEP = 4;
export const STOCK_MAX_ADD = 16;
/** S9d gate-held lever: prep seconds per step. It adds pile stock (STOCK_STEP) first, then prep, and has its own STOCK_MAX_ADD and PREP_MAX_S, apart from the warlord levers'. */
export const GATE_PREP_STEP_S = 10;
/** Pre-mortem 3 (S9-plan): when a mode's clear rate is flat in rate (the search is bounded by the live cap, not the row), the target is the largest rate with peak live under this. */
export const FLAT_PEAK_LIVE = 150;
/** S9b: the pad lever re-runs at the final rates (then the searches re-run) at most this many rounds; each round repeats counterPads until no pad opens and no wave moves. */
export const PAD_ROUNDS = 3;
const PAD_REPEATS = 6;

/** Second the last wave's last spawn leaves at: one wave at a time (defense.maxLive 1), each from max(its t, the previous wave spawned out).
 * Clearing time is not counted, so it is a lower bound on the run's length. */
export function spawnEnd(waves: Json[], rateOf: (k: number) => number): number {
  return waves.reduce((end, w, k) => Math.max(end, Number(w["t"] ?? 0)) + Object.values((w["counts"] ?? {}) as Record<string, number>).reduce((a, n) => a + n, 0) / rateOf(k), 0);
}

/** The smallest g in [lo, hi] with fits(g) (fits is monotone: a higher g spawns faster); hi when none does. */
function smallestFit(fits: (g: number) => boolean, lo: number, hi: number): number {
  if (fits(lo)) return lo;
  if (!fits(hi)) return hi;
  let a = lo, b = hi;
  while (b / a > 1.001) { const g = Math.sqrt(a * b); if (fits(g)) b = g; else a = g; }
  return b;
}

/** S9c reward lever (plan section 6): wave k is short when the scrap for its right counter (build through k plus guard refills) is not paid out by the time the wave
 * needs it (affordRow). The reward goes on the latest earlier wave whose clear reaches the pack before that time: the shortfall at that time, rounded up, the most over
 * the runs (one per mode). `runs(add)` re-runs the calculator with the rewards chosen so far, so they count as income and their refills as cost. Returns the scrap to
 * add per wave (the last wave never gets one) and the shortfalls no reward can reach in time, wave 0's among them (`missed`: start scrap and prep time are the levers there). */
export function rewardShortfalls(n: number, runs: (add: number[]) => RewardRun[]): { add: number[]; missed: { wave: number; short: number }[] } {
  const add = Array.from({ length: n }, () => 0), missed: { wave: number; short: number }[] = [];
  for (let k = 0; k < n; k++) {
    let short = 0, on = Infinity, lost = 0;
    for (const r of runs(add)) {
      const need = r.need[k];
      if (!need) continue;
      const boughtAt = r.arrivals.find((t) => r.income(t) >= need.cost - 1e-9);
      if (affordRow(need.needBy, r.income(0) >= need.cost - 1e-9 ? 0 : boughtAt ?? Infinity).flag === "afford-ok") continue;
      const s = Math.ceil(need.cost - r.income(need.needBy) - 1e-9);
      let j = k - 1;
      while (j >= 0 && r.rewardAt(j) > need.needBy + 1e-9) j--;
      if (j < 0) lost = Math.max(lost, s);
      else { short = Math.max(short, s); on = Math.min(on, j); }
    }
    if (short > 0) add[on] = add[on]! + short;
    if (lost > 0) missed.push({ wave: k, short: lost });
  }
  return { add, missed };
}

/** A mode's version of the level: its `modes` overlay (rateScale; counts are the same in every mode). */
export function modeManifest(m: Json, mode: ModeName): Json { return applyModeOverlay(m, mode); }

/** One stand-in run as the mode rows read it. */
export interface StandInRun { won: boolean; stars: number; scorable: boolean; d?: DefendRecord; /** The run ended on its tick limit with the core standing. */ timeout?: boolean;
  /** S9d: a won run that lost the gate_held star, and the wave in which the first barrier broke (0-based). */ gateBreakWave?: number }

export interface TuneOptions {
  /** Affordability gate on by default (sets the pile stock); false = leave the level's pile stock alone. */
  gate?: boolean;
  /** pads.defenceGrowth for this run (default: the level's, then content). */
  growth?: number;
  /** Recompose every wave by shape first (tuneShapes). Default off. */
  reshape?: boolean;
  /** Search the mode rows (Pilot f, then Cadet and Captain rateScale). Off: the seeded rates are written and nothing is played. */
  modes?: boolean;
  modeMinRuns?: number;
  modeMaxRuns?: number;
  tailSeconds?: number;
  /** Every stand-in run (JSONL by the tool). */
  log?: (r: HoldRecord) => void;
  fingerprint?: Record<string, string>;
  /** repin the manifest first (default on; tests pass plain fixtures). */
  repin?: boolean;
  /** The right counter's calculator window on wave k at a mode's skill (default: windows.ts windowOf via rateSeed.calcSeedCell). null = none. */
  seedCell?: (m: Json, k: number, mode: ModeName) => SeedCell | null;
  /** Counter units wave k's right counter needs (pad lever; default: windows.ts needOf, most over the modes). */
  need?: (m: Json, k: number) => number | undefined;
  /** S9c reward lever: the calculator runs a reward has to satisfy, with `add[j]` more reward on wave j (default: rateSeed.calcRewardRuns). */
  rewardRuns?: (m: Json, add: number[]) => RewardRun[];
  /** The soft-counter check (sims, counterCheck.softCounterCheck). Absent: not run (no hold bound, no mix, no pool). */
  soft?: (m: Json, k: number) => SoftCounter | null;
  /** The type the mix dial moves share toward (default: the pairing table, rateSeed.mixPreference). */
  prefer?: (m: Json, k: number) => string | undefined;
  /** One stand-in run (default: playBot with the mode's MODE_GRID bot on the mode's overlay). */
  standIn?: (x: Json, mode: ModeName, seed: number) => StandInRun;
  /** Peak live attackers a mode's runs may reach (default 200, the cap: off). Pre-mortem 3a sets 150 when clear rate is flat in rate. */
  peakLiveMax?: number;
  /** Gate the star rows (default on; plan 3.5). */
  starRows?: boolean;
  onWave?: (w: RateWave) => void;
}

/** One lever step: pile stock added per pile, or seconds added to every wave start from `from` on. `gate`: the gate-held lever's. */
interface LeverMove { stock: number; seconds: number; from: number; gate: boolean }

export interface RateWave {
  k: number; shape: string; scored: boolean; counter: string | null;
  seed: RateSeed;
  /** Cadet / Captain calculator seeds (the window's middle at that mode's skill), for the rateScale seed. */
  modeSeed: Partial<Record<ModeName, number | null>>;
  /** Upper bound on the shipped rate: 30/s, and H(counter) on the check's axis (the counter holds what ships). */
  cap: number;
  /** The file's (Pilot) rate after the search. */
  rate: number;
  soft: SoftCounter | null;
  mix: MixStep[];
  /** Per mode, where the shipped rate sits vs H(best wrong): above = the counter is needed. Below is expected in Cadet, a warning in Pilot, a fail in Captain. */
  choice: Partial<Record<ModeName, "needs-counter" | "no-choice">>;
  pool?: string;
  notes: string[];
}

export interface ScaleSearch { value: number; seed: number; /** Search floor: below it the waves cannot even spawn inside the run's tick limit. */ min: number; max: number; censored: "lo" | "hi" | null; points: [number, boolean][] }

export interface TuneResult {
  id: string; waves: RateWave[]; manifest: Json; warnings: string[]; gate?: PileGate;
  /** The tower-pad preparation lever: the calculator's need per hard-counter wave, the rows as applied before the search, and the check at the final rates. */
  pads: { need: Record<number, number>; applied: CounterPadRow[]; final: CounterPadRow[]; /** S9b: pad lever rows that moved something at the final rates, per round. */ rounds?: CounterPadRow[][] };
  /** S9b warlord-wave levers applied during the searches: prep seconds added to the warlord wave's start, stock added per pile, and why (one line per step).
   * S9c: `rewards` = the scrap the reward lever added per wave (index = the wave whose clear pays it), absent when the lever never fired. */
  prep?: { seconds: number; stock: number; steps: string[]; rewards?: number[] };
  /** S9b: the peak-live bound the final searches used (FLAT_PEAK_LIVE when pre-mortem 3 applied). */
  peakLiveMax?: number;
  /** Pilot: the level-wide scale f over the seeded rates. Cadet / Captain: modes.<mode>.rateScale. */
  scale: Partial<Record<ModeName, ScaleSearch>>;
  modes?: ModeCheck[];
  /** A wave that reaches neither 1.25 by rate nor by mix: the slot goes to the pool (build-levels re-rolls it; a fixed demo level reports it). */
  pool?: string;
  levelRules: string[];
  /** Engineering calls this run made (reported). */
  calls: string[];
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;
const floor4 = (x: number): number => Math.floor(x * 10000) / 10000;

export function tuneDefend(manifest: unknown, c: Content, o: TuneOptions = {}): TuneResult {
  const tail = o.tailSeconds ?? 900, starRows = o.starRows !== false;
  let peakMax = o.peakLiveMax ?? 200;
  const m = JSON.parse(JSON.stringify(o.repin === false ? manifest : repin(manifest))) as Json;
  const growth = o.growth ?? Number(m["params"]?.["pads.defenceGrowth"] ?? c.defaults?.["pads.defenceGrowth"] ?? 1);
  m["params"] = { ...((m["params"] as Json | undefined) ?? {}), "defense.maxLive": 1, "pads.defenceGrowth": growth };
  if (o.reshape) reshapeWaves(m, c);
  const levelRules = defendLevelRules(m);
  const waves = m["waves"] as Json[];
  const warnings: string[] = [], calls: string[] = [];
  const shapeOf = (w: Json): string => String(w["shape"] ?? shapeOfCounts(w["counts"]));
  // counts are the same in every mode (plan 3.4: modes differ in rate only)
  for (const [md, ov] of Object.entries((m["modes"] ?? {}) as Record<string, Json>)) if (ov && ov["waveScale"] !== undefined) { delete ov["waveScale"]; calls.push(`modes.${md}.waveScale removed (counts are the same in every mode)`); }
  const gate = o.gate === false ? undefined : setPileStock(m, c);
  let calc: Calc | undefined;
  const calcNow = (): Calc => (calc ??= calcOf(m, c));
  // 1. tower-pad preparation lever (plan 5): before the rate search, the calculator's need
  const needFn = o.need ?? ((_x: Json, k: number) => calcNeed(calcNow(), k));
  const need: Record<number, number> = {};
  for (let k = 1; k < waves.length; k++) if (ladderBots(shapeOf(waves[k]!))) { const n = needFn(m, k); if (n !== undefined) need[k] = n; }
  const applied = counterPads(m, c, need, true);
  if (applied.some((r) => r.shifted > 0 || r.opened.length)) calc = undefined;
  // 2. per wave: soft-counter check, mix dial, seed
  const seedCell = o.seedCell ?? ((_x: Json, k: number, mode: ModeName) => calcSeedCell(calcNow(), k, mode));
  const drop = (t: string): number => Number(c.hostiles[t]?.drops?.["res.salvage"] ?? 0);
  const out: RateWave[] = [];
  let pool: string | undefined;
  for (let k = 0; k < waves.length; k++) {
    const w = waves[k]!, shape = shapeOf(w), notes: string[] = [];
    const gapRate = baseRateOf(w, c);
    const budget = budgetBefore(m, k, c), fb = firstBuys(m, k);
    const counter = COUNTER_OF[shape] ?? null;
    const scored = k >= 1 && counter !== null && GAP_STRATEGIES.every((s) => budget >= fb[s]);
    const why = unscoredCounterWave(m, k, c);
    if (why) { notes.push(why); warnings.push(`wave ${k}: ${why}`); }
    if (k >= 1 && counter && !scored && !why) notes.push(`not scored: ${GAP_STRATEGIES.filter((s) => budget < fb[s]).map((s) => `${s.split("_")[0]} needs ${fb[s]}`).join(", ")} (budget ${budget})`);
    const soft0 = scored && o.soft ? o.soft(m, k) : null;
    let soft = soft0;
    const mix: MixStep[] = [];
    let wavePool: string | undefined;
    if (soft0 && !soft0.pass) {
      const prefer = o.prefer ? o.prefer(m, k) : mixPreference(calcNow().pt, Object.keys(w["counts"] as object), COUNTER[shape]!).prefer;
      const orig = { ...(w["counts"] as Record<string, number>) }, d0 = dropOf(orig, c);
      for (let i = 1; prefer && i <= MIX_STEPS && !soft?.pass; i++) {
        w["counts"] = mixStep(w["counts"] as Record<string, number>, prefer, drop, MIX_FRAC);
        calc = undefined;
        soft = o.soft!(m, k);
        mix.push({ step: i, prefer, counts: { ...(w["counts"] as Record<string, number>) }, drop: dropOf(w["counts"], c), ratio: soft?.ratio ?? null });
        if (Math.abs(dropOf(w["counts"], c) - d0) > Math.max(...Object.keys(orig).map(drop))) notes.push(`mix step ${i}: drop total ${dropOf(w["counts"], c)} vs ${d0}`);
      }
      if (!soft?.pass) {
        w["counts"] = orig; calc = undefined; soft = soft0;
        wavePool = `wave ${k} (${shape}): ${soft0.untestable ? "untestable (both holds at the 30/s cap)" : `ratio ${soft0.ratio === null ? "-" : soft0.ratio.toFixed(2)} < 1.25`}${mix.length ? ` after ${mix.length} mix steps toward ${mix[0]!.prefer}` : prefer ? "" : " (no mix preference)"}`;
        pool ??= `rates pool: ${wavePool}`;
        notes.push(`POOL ${wavePool}`);
      } else if (mix.length) notes.push(`mix: ${mix.length} steps toward ${mix[0]!.prefer}, ratio ${soft.ratio?.toFixed(2)}`);
    }
    const hCtr = soft ? soft.holds[soft.counter]!.rate : undefined;
    const cell = scored ? seedCell(m, k, "pilot") : null;
    const seed = seedRate(cell, { gapRate, ...(hCtr !== undefined && hCtr > 0 ? { hCtr } : {}) });
    const modeSeed: RateWave["modeSeed"] = {};
    if (scored) for (const md of ["cadet", "captain"] as ModeName[]) modeSeed[md] = seedRate(seedCell(m, k, md), { gapRate }).calc;
    if (soft && hCtr !== undefined && hCtr <= 0) notes.push("the counter bot holds nothing on the axis");
    const cap = hCtr !== undefined && hCtr > 0 ? Math.min(RATE_MAX, hCtr) : RATE_MAX;
    const rw: RateWave = { k, shape, scored, counter, seed, modeSeed, cap, rate: seed.r0, soft, mix, choice: {}, notes, ...(wavePool ? { pool: wavePool } : {}) };
    out.push(rw);
  }
  // 3. write the seeded rates (the file loses `gap` on every tuned wave)
  const setPilot = (x: Json, f: number): Json => {
    (x["waves"] as Json[]).forEach((w, k) => { w["rate"] = r3(Math.max(RATE_FLOOR, Math.min(out[k]!.cap, out[k]!.seed.r0 * f))); delete w["gap"]; });
    return x;
  };
  setPilot(m, 1);
  calls.push("seed: geometric middle of the right counter's window, bounded by H(counter) / 1.25; Captain's window read at the middle of its skill band");
  // 4. mode rows
  // the run's tick limit follows the file (prep time moves the last wave)
  const lastTOf = (x: Json): number => Math.max(0, ...(x["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));
  const wk = waves.findIndex((w) => ((w["counts"] as Record<string, number>)[WARLORD] ?? 0) > 0);
  const guardNeed = wk >= 0 ? 2 * counterNeed(m, wk, "guards_first") : 0;
  // S9b: a guard's base price (the cheapest defender hire) for the warlord-loss split
  const guardBase = (m["entities"] as Json[]).filter((e) => e["type"] === "pad.hire" && e["role"]?.["role"] === "role.defender").map(salvage).sort((a, b) => a - b)[0] ?? 0;
  let phaseNow = "", multNow = 1;
  const standIn = o.standIn ?? ((x: Json, mode: ModeName, sd: number): StandInRun => {
    let wave = 0, broke = -1;
    const y = playBot(modeManifest(x, mode), PROFILES[MODE_GRID[mode].bot]!, sd, { maxTicks: Math.round((lastTOf(x) + tail) * TPS), content: c,
      onTick: (_st, _b, evs) => { for (const e of evs) { if (e.t === "wave_started") wave = e.idx; else if (e.t === "barrier_broken" && broke < 0) broke = wave; } } });
    const gateLost = y.won && y.objectives.some((q) => q.kind === "gate_held" && !q.done);
    return { won: y.won, stars: y.stars, scorable: y.objectives.length > 0, ...(gateLost ? { gateBreakWave: Math.max(0, broke) } : {}), timeout: y.reason === "budget" && !y.won && !y.defend?.goalUnmet, ...(y.defend ? { d: y.defend } : {}) };
  });
  const check = (x: Json, mode: ModeName): ModeCheck => {
    const g = MODE_GRID[mode];
    let two = 0, three = 0, scorable = false, reached = 0, guards2 = 0, peak = 0, capS = 0, goalUnmet = 0, guardsUnaffordable = 0, poor = 0, time = 0;
    const deaths: number[] = [], breaks: number[] = [];
    let gated = 0, gatedTwo = 0, gatedThree = 0;
    const r = rateVs((sd) => {
      const t = Date.now();
      const y = standIn(x, mode, sd);
      o.log?.({ level: String(m["id"] ?? ""), phase: `${phaseNow}-${mode}`, wave: -1, bot: g.bot, mult: multNow, stock: gate ? gate.stock : null, seed: sd, won: y.won, ms: Date.now() - t, ...(y.timeout ? { timeout: true } : {}),
        ...(y.d ? { death: y.d.waveOfDeath, goalUnmet: y.d.goalUnmet, econ: y.d.econ, buys: y.d.buys, guardsAtWarlord: y.d.guardsAtWarlord, peakLive: y.d.peakLive, capS: y.d.capSeconds } : {}),
        ...(o.fingerprint ? { fp: o.fingerprint } : {}) });
      scorable = y.scorable;
      if (y.won && y.stars >= 2) two++;
      if (y.won && y.stars >= 3) three++;
      if (y.won && y.gateBreakWave !== undefined) {
        gated++; breaks[y.gateBreakWave] = (breaks[y.gateBreakWave] ?? 0) + 1;
        if (y.stars === 1) gatedTwo++;
        if (y.stars === 2) gatedThree++;
      }
      const d = y.d;
      if (d) {
        if (d.guardsAtWarlord >= 0) { reached++; if (d.guardsAtWarlord >= 2) guards2++; }
        if (d.waveOfDeath >= 0) deaths[d.waveOfDeath] = (deaths[d.waveOfDeath] ?? 0) + 1;
        if (d.goalUnmet) goalUnmet++;
        const e = wk >= 0 ? d.econ[wk] : undefined;
        // earned leaves reward pickups out (they count toward no salvage goal), so the rewards paid before the warlord wave are added
        if (e && e.earned >= 0 && e.earned + (d.econ[0]?.bank ?? 0) + waves.slice(0, wk).reduce((a, w) => a + Number(w["reward"] ?? 0), 0) < guardNeed) guardsUnaffordable++;
        if (wk >= 0 && d.waveOfDeath === wk && d.guardsAtWarlord < GOAL_GUARDS) {
          // price of the missing guards after the defence buys made before the warlord wave (+pads.defenceGrowth each; inferred from the shared defence count)
          const nDef = (d.buys ?? []).filter((b) => Number.parseInt(b, 10) < wk && /:(tower|drone|guard)$/.test(b)).length;
          const missing = GOAL_GUARDS - Math.max(0, d.guardsAtWarlord);
          let price = 0;
          for (let i = 0; i < missing; i++) price += guardBase * Math.pow(growth, nDef + i);
          if ((e?.bank ?? -1) < price) poor++; else time++;
        }
        peak = Math.max(peak, d.peakLive); capS += d.capSeconds;
      }
      return y.won;
    }, g.clear, o.modeMinRuns ?? 5, o.modeMaxRuns ?? 30);
    const stars = { two: two / r.n, three: three / r.n, scorable };
    const starPass = !starRows || !scorable ? null : stars.two >= g.star2 && stars.three >= g.star3;
    const capOk = capS / r.n <= CAP_SECONDS[mode] + 1e-9, peakOk = peak <= peakMax;
    const worst = Math.max(0, ...Array.from(breaks, (n) => n ?? 0));
    const gateInfo = gated ? { gate: { runs: gated, two: (two + gatedTwo) / r.n, three: (three + gatedThree) / r.n, wave: breaks.indexOf(worst) } } : {};
    return { mode, bot: g.bot, wins: r.wins, runs: r.n, rate: r.rate, target: g.clear, pass: r.pass, decided: r.decided, stars, starPass, capOk, peakOk,
      rowPass: r.pass && starPass !== false && capOk && peakOk,
      warlord: { reached, guards2 }, deaths: Array.from(deaths, (n) => n ?? 0), goalUnmet, guardsUnaffordable, peakLive: peak, capSeconds: capS / r.n, warlordLoss: { poor, time }, ...gateInfo };
  };
  const scale: TuneResult["scale"] = {};
  let modes: ModeCheck[] | undefined;
  // S9b warlord-wave levers (prep time, pile stock; never the warlord) and the pad lever at the final rates
  const piles = (m["entities"] as Json[]).filter((e) => e["type"] === PILE);
  const pileDef = Number(c.nodes[PILE]?.stock ?? 0);
  const prep: NonNullable<TuneResult["prep"]> = { seconds: 0, stock: 0, steps: [] };
  const padRounds: CounterPadRow[][] = [];
  /** Bumps whenever a lever or the peak bound changes what a row measures; rows cached from an older version are re-checked. */
  let version = 0;
  /** The gate lever's share of prep.stock and prep.seconds. */
  const gated = { stock: 0, seconds: 0 };
  /** Every lever step taken, oldest first: the S9e give-back walks it backwards. `from` = the first wave a prep step moved. */
  const moves: LeverMove[] = [];
  const move = (mv: LeverMove, sign: 1 | -1): void => {
    if (mv.stock) for (const p of piles) p["stock"] = Number(p["stock"] ?? pileDef) + sign * mv.stock;
    for (const w of waves.slice(mv.from)) w["t"] = Number(w["t"] ?? 0) + sign * mv.seconds;
    prep.stock += sign * mv.stock; prep.seconds += sign * mv.seconds;
    if (mv.gate) { gated.stock += sign * mv.stock; gated.seconds += sign * mv.seconds; }
  };
  const take = (mv: LeverMove): void => { move(mv, 1); moves.push(mv); };
  // A mode check lost mostly on the warlord wave: one lever step. Pile stock first when most such runs were short of the missing guards' price, else prep time first.
  const warlordLever = (r: ModeCheck, at: string): boolean => {
    if (wk < 0 || r.rowPass) return false;
    const dw = r.deaths[wk] ?? 0, lost = r.runs - r.wins;
    if (dw === 0 || 2 * dw < lost) return false;
    const wl = r.warlordLoss ?? { poor: 0, time: 0 };
    const stock = (): boolean => {
      if (piles.length === 0 || prep.stock - gated.stock + STOCK_STEP > STOCK_MAX_ADD) return false;
      take({ stock: STOCK_STEP, seconds: 0, from: 0, gate: false });
      return true;
    };
    const delay = (): boolean => {
      if (prep.seconds - gated.seconds + PREP_STEP_S > PREP_MAX_S) return false;
      take({ stock: 0, seconds: PREP_STEP_S, from: wk, gate: false });
      return true;
    };
    const which = wl.poor > wl.time ? (stock() ? "stock" : delay() ? "prep" : null) : (delay() ? "prep" : stock() ? "stock" : null);
    if (!which) return false;
    version++;
    prep.steps.push(`${at}: ${dw}/${r.runs} runs lost on the warlord wave (${wl.poor} short of the missing guards' price, ${wl.time} not) -> ${which === "stock" ? `pile stock +${STOCK_STEP} (total +${prep.stock} per pile)` : `prep +${PREP_STEP_S} s (total +${prep.seconds} s)`}`);
    return true;
  };
  // S9d: a row that clears and fails its stars only because the gate broke gets pile stock, then prep before the wave that breaks it, before its rate goes down.
  // Only at or below the mode's seed: a probe above it asks whether the rate can go higher, and must not spend levers to get there.
  const gateLever = (r: ModeCheck, at: string, above: boolean): boolean => {
    const h = r.gate, g = MODE_GRID[r.mode];
    if (above || !h || r.rowPass || !r.pass || !r.capOk || !r.peakOk || r.starPass !== false || h.two < g.star2 || h.three < g.star3) return false;
    let step: string;
    if (piles.length > 0 && gated.stock + STOCK_STEP <= STOCK_MAX_ADD) {
      take({ stock: STOCK_STEP, seconds: 0, from: 0, gate: true });
      step = `pile stock +${STOCK_STEP} (gate total +${gated.stock} per pile)`;
    } else if (gated.seconds + GATE_PREP_STEP_S <= PREP_MAX_S) {
      take({ stock: 0, seconds: GATE_PREP_STEP_S, from: h.wave, gate: true });
      step = `prep +${GATE_PREP_STEP_S} s from wave ${h.wave} (gate total +${gated.seconds} s)`;
    } else return false;
    version++;
    prep.steps.push(`${at}: GATE ${h.runs}/${r.runs} won runs broke the gate, mostly on wave ${h.wave} -> ${step}`);
    return true;
  };
  // S9c: stand-ins that lose on income (the INCOME condition) get the wave reward before their rate goes down; computed once, from the calculator
  let rewarded = false;
  const rewardLever = (r: ModeCheck, at: string, x: Json): boolean => {
    if (rewarded || r.rowPass || r.guardsUnaffordable === 0) return false;
    rewarded = true;
    const runsFor = o.rewardRuns ?? ((y: Json, add: number[]) => calcRewardRuns(y, c, add, budgetBefore(y, 0, c), wk >= 0 ? GOAL_GUARDS : 0));
    const { add, missed } = rewardShortfalls(waves.length, (a) => runsFor(x, a));
    const why = `${at}: INCOME ${r.guardsUnaffordable}/${r.runs} runs short of two guards before the warlord wave`;
    const late = missed.length ? `; no reward arrives in time for ${missed.map((y) => `wave ${y.wave} (short ${y.short})`).join(", ")}` : "";
    if (!add.some((y) => y > 0)) { prep.steps.push(`${why} -> no reward: ${missed.length ? late.slice(2) : "income covers the right counter in time on every wave"}`); return false; }
    add.forEach((y, i) => { if (y > 0) waves[i]!["reward"] = Number(waves[i]!["reward"] ?? 0) + y; });
    prep.rewards = add;
    version++;
    prep.steps.push(`${why} -> reward ${add.map((y, i) => (y > 0 ? `wave ${i} +${y}` : "")).filter(Boolean).join(", ")}${late}`);
    return true;
  };
  const tried = new Map<string, { r: ModeCheck; v: number }>();
  // one search point: the row, with warlord lever steps, then the reward lever, until it passes or the levers are spent ("prep never makes a level harder" is assumed, not checked)
  const measure = (mode: ModeName, v: number, seed: number, build: () => Json): boolean => {
    multNow = v;
    let r = check(build(), mode);
    while (!r.rowPass && (gateLever(r, `${mode} x${r3(v)}`, v > seed + 1e-4) || warlordLever(r, `${mode} x${r3(v)}`) || rewardLever(r, `${mode} x${r3(v)}`, build()))) r = check(build(), mode);
    tried.set(`${mode}:${v}`, { r, v: version });
    return r.rowPass;
  };
  let f = 1;
  // The run's tick limit once every wave has started is the last wave's t + tail: a rate below this floor loses on the clock with the core standing,
  // which says nothing about difficulty (and would spend warlord levers), so the searches stop here.
  const fits = (rateOf: (k: number) => number): boolean => spawnEnd(waves, rateOf) <= lastTOf(m) + tail;
  const sps: Partial<Record<ModeName, SearchResult>> = {};
  const search = (): void => {
    // Pilot: the largest level-wide f over the seeds whose Pilot run meets the Pilot row ("higher rate = harder"; the per-wave caps bound it)
    const fMax = Math.max(1, ...out.map((w) => w.cap / w.seed.r0));
    const fMin = smallestFit((x) => fits((k) => Math.max(RATE_FLOOR, Math.min(out[k]!.cap, out[k]!.seed.r0 * x))), SCALE_MIN, fMax);
    phaseNow = "pilot";
    // every pass starts from the seed (f 1, the mode seed), never from the previous pass's value: a floor measured on an older file must not stick
    const sp = convergeHold((x) => measure("pilot", x, 1, () => setPilot(JSON.parse(JSON.stringify(m)) as Json, x)), 1, fMin, fMax, BRACKET_STOP);
    f = sp.censored === "lo" ? fMin : sp.lastWin;
    setPilot(m, f);
    sps.pilot = sp;
    scale.pilot = { value: f, seed: 1, min: fMin, max: fMax, censored: sp.censored, points: sp.points };
    // Cadet and Captain: one rateScale each, searched on their own against their rows (plan 3.4)
    const ms = (m["modes"] ??= {}) as Record<string, Json>;
    const rates = waves.map((w) => Number(w["rate"]));
    for (const mode of ["cadet", "captain"] as ModeName[]) {
      const s0 = modeScaleSeed(out.filter((w) => w.scored).map((w) => ({ mode: w.modeSeed[mode] ?? null, pilot: w.seed.calc })));
      const sMax = Math.max(SCALE_MIN, Math.min(RATE_MAX / Math.max(...rates), ...out.map((w, k) => w.cap / rates[k]!)));
      const sMin = smallestFit((x) => fits((k) => Math.min(RATE_MAX, rates[k]! * x)), SCALE_MIN, sMax);
      phaseNow = mode;
      const at = (s: number): Json => { (ms[mode] ??= {})["rateScale"] = floor4(s); return m; };
      const sr = convergeHold((s) => measure(mode, s, s0, () => at(s)), s0, sMin, sMax, BRACKET_STOP);
      const v = sr.censored === "lo" ? sMin : sr.lastWin;
      at(v);
      sps[mode] = sr;
      scale[mode] = { value: floor4(v), seed: s0, min: sMin, max: sMax, censored: sr.censored, points: sr.points };
    }
  };
  // re-run the searches while a lever moved during the last one (earlier points were measured on the older file), at most 3 times
  const searchAll = (): void => { for (let i = 0; i < 3; i++) { const v0 = version; search(); if (version === v0) break; } };
  // pre-mortem 3: a mode whose search is bounded by the live cap, not its row (every failing point above the found value passes clear and stars and fails
  // only on the live-cap seconds or peak live; or the search is censored high at peak live >= FLAT_PEAK_LIVE) has a clear rate flat in rate
  const flat = (md: ModeName): boolean => {
    const sp = sps[md], val = md === "pilot" ? f : scale[md]?.value ?? 0;
    if (!sp) return false;
    const rowAt = (x: number): ModeCheck | undefined => tried.get(`${md}:${x}`)?.r;
    if (sp.censored === "hi") return (rowAt(sp.lastWin)?.peakLive ?? 0) >= FLAT_PEAK_LIVE;
    const above = sp.points.filter(([x, ok]) => !ok && x > val).map(([x]) => rowAt(x));
    return above.length > 0 && above.every((r) => !!r && r.pass && r.starPass !== false && !(r.capOk && r.peakOk));
  };
  // S9e give-back: the levers fire on search probes, often far below the final rates. At the final rates step them back, newest first, one step at a time,
  // while every mode row still passes, no counter-pad row turns late and no mode newly gets the warlord guard-readiness warning. A step that is needed stays and closes its dial (pile stock, or the starts from
  // that wave); older steps on other dials are still tried. A level with a failing row keeps everything. The rates are not searched again.
  const latePads = (): string[] => (["cadet", "pilot", "captain"] as ModeName[]).flatMap((md) =>
    counterPads(md === "pilot" ? m : modeManifest(m, md), c, need, false).filter((r) => !r.ok).map((r) => `${md} wave ${r.k}`));
  // under 95% of the runs that reached the warlord had two guards then
  const shortGuards = (r: ModeCheck): boolean => wk >= 0 && r.warlord.reached > 0 && r.warlord.guards2 < 0.95 * r.warlord.reached;
  const giveBack = (start: ModeCheck[]): ModeCheck[] => {
    let rows = start;
    if (!moves.length || !rows.every((r) => r.rowPass)) return rows;
    const late = new Set(latePads()), needed = new Set<string>();
    const short = new Set(rows.filter(shortGuards).map((r) => r.mode));
    for (const mv of [...moves].reverse()) {
      const dial = mv.stock ? "stock" : `starts from wave ${mv.from}`;
      if (needed.has(dial)) continue;
      const what = mv.stock ? `pile stock -${mv.stock}` : `prep -${mv.seconds} s from wave ${mv.from}`;
      move(mv, -1);
      let why = latePads().find((x) => !late.has(x));
      if (why) why = `counter pads late (${why})`;
      const next: ModeCheck[] = [];
      for (const md of ["pilot", "cadet", "captain"] as ModeName[]) {
        if (why) break;
        phaseNow = "giveback";
        multNow = md === "pilot" ? f : scale[md]!.value;
        const r = check(m, md);
        next.push(r);
        if (!r.rowPass) why = `${md} row fails (${r.wins}/${r.runs})`;
        else if (shortGuards(r) && !short.has(md)) why = `${md} has 2+ guards at the warlord in only ${r.warlord.guards2}/${r.warlord.reached} runs`;
      }
      if (why) {
        move(mv, 1);
        needed.add(dial);
        prep.steps.push(`give back: ${what} kept, without it ${why}`);
      } else {
        rows = (["cadet", "pilot", "captain"] as ModeName[]).map((md) => next.find((r) => r.mode === md)!);
        prep.steps.push(`give back: ${what} (total now prep +${prep.seconds} s, stock +${prep.stock} per pile)`);
      }
    }
    return rows;
  };
  if (o.modes) {
    searchAll();
    const flatModes = (["cadet", "pilot", "captain"] as ModeName[]).filter(flat);
    if (flatModes.length && peakMax > FLAT_PEAK_LIVE) {
      peakMax = FLAT_PEAK_LIVE;
      version++;
      calls.push(`pre-mortem 3: clear rate flat in rate (${flatModes.join(", ")}: the search was bounded by the live cap, not the row); every mode's target is the largest rate with peak live <= ${FLAT_PEAK_LIVE}`);
      searchAll();
    }
    // the pad lever at the final rates until stable (open pads earlier first, then delay the wave), then the searches again
    for (let round = 1; round <= PAD_ROUNDS; round++) {
      const moved: CounterPadRow[] = [];
      for (let i = 0; i < PAD_REPEATS; i++) { const rows = counterPads(m, c, need, true).filter((r) => r.shifted > 0 || r.opened.length > 0); if (!rows.length) break; moved.push(...rows); }
      if (!moved.length) break;
      padRounds.push(moved);
      version++;
      calls.push(`pad lever at the final rates, round ${round}: ${moved.map((r) => `wave ${r.k} ${r.opened.length ? `opened ${r.opened.join("/")}` : ""}${r.shifted ? ` +${r.shifted} s` : ""}`).join("; ")}; searches re-run`);
      searchAll();
    }
    for (const md of ["pilot", "cadet", "captain"] as ModeName[]) if (scale[md]?.censored === "lo") warnings.push(md === "pilot" ? `PILOT: no rate scale down to ${r3(scale.pilot!.min)} meets the Pilot row` : `${md.toUpperCase()}: no rateScale down to ${r3(scale[md]!.min)} meets the ${md} row`);
    if (scale.pilot?.censored === "hi") calls.push("Pilot passes with every wave at its cap (the per-wave caps bound the level, not the row)");
    // the mode check at the final values: the same seeds and run caps as the search step (deterministic per seed); re-checked when a lever moved since
    modes = (["cadet", "pilot", "captain"] as ModeName[]).map((md) => {
      const t = tried.get(`${md}:${md === "pilot" ? f : findKey(tried, md, scale[md]!.value)}`);
      if (t && t.v === version) return t.r;
      phaseNow = "mode";
      multNow = md === "pilot" ? f : scale[md]!.value;
      return check(m, md);
    });
    modes = giveBack(modes);
    if (prep.steps.length) calls.push(`levers: prep +${prep.seconds} s, pile stock +${prep.stock} per pile, reward ${prep.rewards?.reduce((a, b) => a + b, 0) ?? 0} (${prep.steps.length} steps)`);
    for (const x of modes) {
      if (!x.rowPass) warnings.push(`MODE ${x.mode}: row not met (clear ${x.wins}/${x.runs}${x.starPass === false ? ", stars" : ""}${x.capOk ? "" : ", live cap"}${x.peakOk ? "" : ", peak live"})`);
      if (x.guardsUnaffordable > 0) warnings.push(`INCOME: mode ${x.mode} (${x.bot}): ${x.guardsUnaffordable}/${x.runs} runs earned less salvage before the warlord wave than two guards cost (${guardNeed.toFixed(0)})`);
      if (x.goalUnmet > 0) warnings.push(`GOAL-UNMET: mode ${x.mode} (${x.bot}): ${x.goalUnmet}/${x.runs} runs cleared every wave with the base standing but never finished the goal`);
      if (shortGuards(x)) warnings.push(`mode ${x.mode} (${x.bot}): 2+ guards in only ${x.warlord.guards2}/${x.warlord.reached} runs that reached the warlord`);
    }
    calls.push("mode rows: higher rate = harder; a failed star row lowers the rate like a failed clear row");
  }
  // 5. the soft-counter choice rows: where each mode's shipped rate sits vs H(best wrong)
  for (const w of out) {
    if (!w.soft) continue;
    const hw = w.soft.holds[w.soft.bestWrong]!.rate;
    for (const md of ["cadet", "pilot", "captain"] as ModeName[]) {
      const shipped = Math.min(RATE_MAX, Number(waves[w.k]!["rate"]) * (md === "pilot" ? 1 : Number(m["modes"]?.[md]?.["rateScale"] ?? 1)));
      w.choice[md] = shipped > hw ? "needs-counter" : "no-choice";
    }
    if (w.choice.pilot === "no-choice") warnings.push(`wave ${w.k}: Pilot rate at or below H(best wrong) ${hw.toFixed(2)}/s: no class choice needed in Pilot`);
    if (w.choice.captain === "no-choice") warnings.push(`wave ${w.k}: SOFT-COUNTER FAIL: Captain rate at or below H(best wrong) ${hw.toFixed(2)}/s (Captain must need the counter)`);
  }
  for (const w of out) w.rate = Number(waves[w.k]!["rate"]);
  // 6. the pad lever re-checked at the final rates; rule 4
  const final = counterPads(m, c, need, false);
  for (const r of final) if (!r.ok) warnings.push(`wave ${r.k}: COUNTER-PADS at final rates: afford at ${r.afford} s, wave at ${r.t} s`);
  // S9b: the same check on the Cadet and Captain overlays (their rateScale moves the income clock); reported, not applied (the file carries one set of pads and starts)
  if (o.modes) for (const md of ["cadet", "captain"] as ModeName[]) for (const r of counterPads(modeManifest(m, md), c, need, false)) if (!r.ok) warnings.push(`wave ${r.k}: COUNTER-PADS (${md}) at final rates: afford at ${Number.isFinite(r.afford) ? r.afford.toFixed(1) : "never"} s, wave at ${r.t} s`);
  bossGoal(m);
  for (const w of out) o.onWave?.(w);
  return { id: String(m["id"] ?? ""), waves: out, manifest: m, warnings, ...(gate ? { gate } : {}), pads: { need, applied, final, ...(padRounds.length ? { rounds: padRounds } : {}) }, ...(o.modes ? { prep, peakLiveMax: peakMax } : {}), scale, ...(modes ? { modes } : {}), ...(pool ? { pool } : {}), levelRules, calls };
}
/** The tried key for a mode's final (floored) scale: the search value whose floor equals it. */
function findKey(tried: Map<string, unknown>, mode: string, v: number): number {
  for (const key of tried.keys()) { const [md, s] = key.split(":"); if (md === mode && floor4(Number(s)) === v) return Number(s); }
  return -1;
}

// ---- the rate report (replaces the rule-1 report and the size table) ----

export interface RateReport {
  pool: string | null; warnings: string[]; levelRules: string[]; calls: string[];
  waves: { k: number; shape: string; scored: boolean; seed: string; calc: number | null; holdBound: number | null; cap: number; rate: number; rateBy: Partial<Record<ModeName, number>>;
    soft: { axis: string; holds: Record<string, string>; bestWrong: string; ratio: number | null; pass: boolean; untestable: boolean; runs: number } | null;
    mix: MixStep[]; choice: RateWave["choice"]; pool: string | null; notes: string[] }[];
  pads: CounterPadRow[]; padsFinal: CounterPadRow[]; padRounds: CounterPadRow[][];
  /** S9b: warlord levers (prep seconds, stock per pile, steps), the peak-live bound used, and the final wave starts. */
  prep: TuneResult["prep"] | null; peakLiveMax: number | null; starts: number[];
  scale: TuneResult["scale"];
  modes: { mode: ModeName; bot: string; wins: number; runs: number; ci95: [number, number]; star2: number; star3: number; starPass: boolean | null; capOk: boolean; peakOk: boolean; peakLive: number; pass: boolean; deaths: number[]; goalUnmet: number; warlordLoss: ModeCheck["warlordLoss"] | null }[];
}
export function rateReport(r: TuneResult): RateReport {
  const ci = (k: number, n: number): [number, number] => wilson(k, n, 1.96).map((x) => Math.round(x * 1000) / 1000) as [number, number];
  const ms = r.manifest["modes"] as Record<string, Json> | undefined;
  return {
    pool: r.pool ?? null, warnings: r.warnings, levelRules: r.levelRules, calls: r.calls,
    waves: r.waves.map((w) => ({ k: w.k, shape: w.shape, scored: w.scored, seed: `${w.seed.r0.toFixed(2)} (${w.seed.by}${w.seed.flags.length ? `; ${w.seed.flags.join(", ")}` : ""})`, calc: w.seed.calc, holdBound: w.seed.holdBound,
      cap: r3(w.cap), rate: w.rate, rateBy: Object.fromEntries((["cadet", "pilot", "captain"] as ModeName[]).map((md) => [md, r3(Math.min(RATE_MAX, w.rate * (md === "pilot" ? 1 : Number(ms?.[md]?.["rateScale"] ?? 1))))])),
      soft: w.soft ? { axis: w.soft.axis, holds: Object.fromEntries(Object.entries(w.soft.holds).map(([b, h]) => [b, `${h.censored === "hi" ? ">=" : h.censored === "lo" ? "<" : ""}${h.rate.toFixed(2)}/s`])),
        bestWrong: w.soft.bestWrong, ratio: w.soft.ratio, pass: w.soft.pass, untestable: w.soft.untestable, runs: w.soft.runs } : null,
      mix: w.mix, choice: w.choice, pool: w.pool ?? null, notes: w.notes })),
    pads: r.pads.applied, padsFinal: r.pads.final, padRounds: r.pads.rounds ?? [], prep: r.prep ?? null, peakLiveMax: r.peakLiveMax ?? null,
    starts: (r.manifest["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)), scale: r.scale,
    modes: (r.modes ?? []).map((x) => ({ mode: x.mode, bot: x.bot, wins: x.wins, runs: x.runs, ci95: ci(x.wins, x.runs), star2: x.stars.two, star3: x.stars.three, starPass: x.starPass, capOk: x.capOk, peakOk: x.peakOk, peakLive: x.peakLive, pass: x.rowPass, deaths: x.deaths, goalUnmet: x.goalUnmet, warlordLoss: x.warlordLoss ?? null })),
  };
}

/** Per-wave markdown table: seed, cap, rate per mode, soft-counter ratio, mix steps, pool. */
export function rateTable(r: TuneResult): string {
  const rep = rateReport(r);
  const lines = ["| wave | shape | scored | seed /s | cap /s | cadet | pilot | captain | ratio | mix | pool |", "|---|---|---|---|---|---|---|---|---|---|---|"];
  for (const w of rep.waves) lines.push(`| ${w.k} | ${w.shape} | ${w.scored ? "yes" : "no"} | ${w.seed} | ${w.cap} | ${w.rateBy.cadet} | ${w.rateBy.pilot} | ${w.rateBy.captain} | ${w.soft ? (w.soft.untestable ? "untestable" : w.soft.ratio?.toFixed(2) ?? "-") : "-"} | ${w.mix.length} | ${w.pool ?? ""} |`);
  const modes = rep.modes.map((x) => `${x.mode} ${x.wins}/${x.runs} [${x.ci95.join(", ")}] ${x.pass ? "pass" : "FAIL"}`).join("; ");
  return `${lines.join("\n")}\n\n${modes || "modes not checked"}${rep.pool ? `\n\n${rep.pool}` : ""}`;
}
