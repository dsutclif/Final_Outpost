import { applyModeOverlay, type Content } from "@fo/content";
import { repin } from "@fo/rater";
import { playBot, strategyProfile, onlyProfile, commanderOnlyProfile, withoutProfile, FULL_BOT, type DefendRecord } from "@fo/bots";
import { GAP_STRATEGIES, PROFILES, type BotProfile, type ModelStrategy } from "@fo/bots";
import { TPS, combatTraits } from "@fo/sim";
import { GEN, shapeWaves, type WaveShape } from "./build.js";
import { CHOICE_RULES, choiceMatters, cutToWave, densityOf, holdFromShares, rateCap, scaleDensity, scaleGap, scaleWave, spawnSecondsOf, type ChoiceRules, type ChoiceVerdict, type Hold } from "./defendProbe.js";

// Defend counters B4 (outpost-ops#474/#470/#471, Doug 2026-11-29): the scripted tuning method for every defend level, no LLM
// and no hand edit per level. It plays the whole level in order (waves 0..k-1 at their final size, wave k scaled, maxLive 1),
// finds each strategy's hold on a coarse grid and then a finer one inside the bracket where its win share crosses 1/2, fixes
// wave k at its own size but never past holdMargin x the best hold, and runs the choice check on the waves where every
// strategy can afford its own first purchase before the wave (salvage dropped by the earlier waves, plus any start salvage).
type Json = Record<string, any>;

export interface TuneOptions {
  /** Where each hold search starts (default 1). The grid-shift check moves it with `lo`. */
  g0?: number;
  /** Smallest multiplier searched (a wave no bot holds at this is censored "lo"). Default 1/16. */
  lo?: number;
  /** Seeds per search measurement (default 1: one is enough while searching; the mode grid decides its own run count). */
  searchSeeds?: number;
  /** Bracket ratio the search stops at (default 1.10). */
  bracket?: number;
  /** Counter separation floor (default 1.25). */
  separation?: number;
  /** Affordability gate on by default (sets the pile stock); false = leave the level's pile stock alone. */
  gate?: boolean;
  /** pads.defenceGrowth for this run (default: the content value). */
  growth?: number;
  /** Run the success-grid check (Cadet weak, Pilot average, Captain human) on the tuned level. */
  modes?: boolean;
  modeMinRuns?: number;
  modeMaxRuns?: number;
  /** Runs per mode per dial step (default: modeMaxRuns, so the mode check at the chosen dial is the same runs, same seeds). */
  dialMaxRuns?: number;
  /** Every hold measurement is passed here (JSONL by the tool). */
  log?: (r: HoldRecord) => void;
  seeds?: number;
  /** Used only for unscored waves (size = margin x best hold). */
  holdMargin?: number;
  tailSeconds?: number;
  strategies?: readonly ModelStrategy[];
  rules?: ChoiceRules;
  playFn?: (m: Json, s: ModelStrategy, seed: number) => boolean;
  onWave?: (w: TuneWave) => void;
  /** Recompose every wave by shape first (mite/raider/warlord groups, no mixed "long" wave), see reshapeWaves. Default off. */
  reshape?: boolean;
  /** Also find the full planner bot's hold (LADDER[0], buys everything); the wave is sized by that hold (winnable), the choice check uses only the only-X holds. Default: on unless playFn is given. */
  full?: boolean;
  /** Size each shaped wave to its counter (see tuneDefend). Default on; false = the older ramp x margin x best-hold rule. */
  counterSize?: boolean;
  /** Full-bot real-history check on every scored wave (default on). */
  realHistory?: boolean;
  /** Measurement only (structural counter tests): per search seed, every only-X bot's hold and the "everything but the counter" bot's hold on every scored wave. Off by default; sizing ignores it. */
  perSeed?: boolean;
  /** Measurement only: commander policy for the only-X, without-counter and full bots ("worker" never fights, "surge" fights past the line). Absent = today. */
  commanderPolicy?: "worker" | "surge";
  /** Measurement only, with perSeed: extra per-seed bots: "commander" (buys no defence), "full_worker", "full_surge". */
  extraBots?: string[];
  /** Phase 4: each mode's stand-in plays that mode's version (the level's `modes` overlay, via applyModeOverlay) instead of the hand-made fixture multipliers. Default off. */
  perMode?: boolean;
  /** With perMode: called for every scored wave once its size is final; the sizes it returns (a wave size multiplier per mode, same scale as TuneWave.final) are written into the overlay by setWaveModeSizes. No rule is built in: absent = the overlay is left as the level file has it. */
  modeSizes?: (w: TuneWave) => Partial<Record<ModeName, number>> | undefined;
  /** Defend rule 1 (DEFEND-LEVEL-RULES.md revision 2026-12-04): every hard-counter wave (raiders, mites) is sized per mode by floorFirst (an unscored one pools the slot)
   * (ladder bots judge separation, rule 1b stand-ins judge the floors; levers, Veteran trial flag, pool). Implies perMode. The counter-pad rule
   * (counterPads via leverPrep) runs inside floorFirst after S_sep and before the floors, rule 4 (bossGoal) after; the dial is off (the floors set the sizes). Default off. */
  rule1?: boolean;
  /** With rule1: progress lines (ladder holds, floors, levers). */
  rule1Log?: (s: string) => void;
  /** Stamped on every logged record (commit, content hash, ...); the tool fills it. The level id, bot and seed are on the record already. */
  fingerprint?: Record<string, string>;
}

const WARLORD = "hostile.boss_armoured";
const COUNTER_OF: Record<string, ModelStrategy> = { swarm: "drones_first", raider: "turrets_first", warlord: "guards_first" };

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


/** The incoming-wave hint's shape, read from the wave's own counts (the hint is built from each wave's counts): any warlord = warlord; mostly mites = swarm; else raider. */
export function shapeOfCounts(counts: Record<string, number>): WaveShape {
  if ((counts["hostile.boss_armoured"] ?? 0) > 0) return "warlord";
  const n = (t: string): number => counts[t] ?? 0;
  return n("hostile.swarmling") >= n("hostile.raider_humanoid") + n("hostile.creature") ? "swarm" : "raider";
}

/** scaleWave with the warlord group capped at generator.json warlord.max: hp beyond the cap becomes creatures (filler). */
export function scaleShaped(counts: Record<string, number>, mult: number, c: Content, pin?: number): Record<string, number> {
  const WL = "hostile.boss_armoured", CR = "hostile.creature";
  const out = scaleWave(counts, mult);
  if (pin !== undefined && (counts[WL] ?? 0) > 0) { out[WL] = pin; return out; }
  const max = GEN.defendCounters.shapes.warlord?.max ?? 3;
  const n = out[WL] ?? 0;
  if (n > max) {
    const extra = (n - max) * (c.hostiles[WL]?.hp ?? 1);
    out[WL] = max;
    out[CR] = (out[CR] ?? 0) + Math.round(extra / (c.hostiles[CR]?.hp ?? 1));
  }
  return out;
}

export interface TuneWave {
  k: number;
  holds: Record<string, Hold & { grid: number[] }>;
  /** The full planner bot's hold (sizes the wave); absent when off. */
  full?: Hold & { grid: number[] };
  final: number;
  counts: Record<string, number>;
  /** Salvage dropped before wave k (earlier waves at final size) plus start salvage. */
  budget: number;
  /** Each strategy's first own purchase price open at wave k (Infinity: none on the level). */
  firstBuy: Record<string, number>;
  scored: boolean;
  shape?: string;
  notes: string[];
  /** perSeed option: per search seed, each bot's hold (only-X bots and without_<counter>). */
  perSeed?: { seed: number; holds: Record<string, Hold> }[];
}

export interface TuneResult {
  id: string; waves: TuneWave[]; verdict: ChoiceVerdict; rules: ChoiceRules; manifest: Json; gate?: PileGate; modes?: ModeCheck[];
  /** Level difficulty dial: every wave (the opening included) x this after the grid search. */
  dial?: number;
  /** The core level: every wave at its tuned size before the dial (Phase 1: the drop-one gate runs here, the framework's core gate). */
  core?: Json;
  /** Loud warnings (defend Phase 1): a size set by a censored hold, a starved probe, a probe verdict the real level does not replay within
   * one step, a stand-in that does not field the warlord's counter. Each one means the measurement, not the level, is in question. */
  warnings: string[];
  /** Rule 1 (option rule1): one entry per scored hard-counter wave. */
  rule1?: Rule1Wave[];
  /** Rule 1 for the opening (option rule1): wave 0's per-mode floor sizes, any delay, or its pool reason. */
  opening?: Rule1Opening;
  /** The counter-pad rule (option rule1): one row per hard-counter wave, as applied before sizing; and the check at the final sizes. */
  counterPads?: { applied: CounterPadRow[]; final: CounterPadRow[] };
  /** Set when a wave cannot ship under rule 1: the slot goes to the level pool. */
  pool?: string;
  /** defendLevelRules changes (option rule1). */
  levelRules?: string[];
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

/** The choice rules for n scored waves: "best on 2+ waves" becomes 1+ below 4 scored waves (2 strategies can each be best only once on 2-3). */
export function rulesFor(n: number, r: ChoiceRules = CHOICE_RULES): ChoiceRules {
  return n < 4 ? { ...r, minBestWaves: 1 } : r;
}

// ---- converging search, affordability gate, mode grid (outpost-ops#273, knob panel 2026-12-01) ----

/** Search stop: the bracket between the last win and the first loss is at most this ratio (the cliff is x1.12-1.22 wide). */
export const BRACKET_STOP = 1.10;
/** Counter separation floor: the counter's hold must beat the next-best only-X bot by this ratio (cliff x seed noise, about 1.25). */
export const SEPARATION = 1.25;
/** Doubling stops when a wave would pass this many spawns: a sim-time bound for the measurement, not a design cap (the live budget is the sim's LIVE_HOSTILE_BUDGET). */
export const MAX_SPAWNS = 3000;

export type ModeName = "cadet" | "pilot" | "captain";
/** Stand-in bots per mode (Doug 2026-11-30) and the success grid: win rate of the first try, of 2+ stars, of 3 stars. */
export const MODE_GRID: Record<ModeName, { bot: string; clear: number; star2: number; star3: number }> = {
  cadet: { bot: "weak", clear: 0.99, star2: 0.95, star3: 0.85 },
  pilot: { bot: "average", clear: 0.9, star2: 0.7, star3: 0.5 },
  captain: { bot: "human", clear: 0.8, star2: 0.5, star3: 0.3 },
};
/** Mode rules in code: none. The modes exist only as hand-made fixtures (tools/make-mode-fixtures.ts): defend swarmlings x0.8 Cadet, x1.2 Captain. The tuner applies the same. */
const MODE_SWARM: Record<ModeName, number> = { cadet: 0.8, pilot: 1, captain: 1.2 };
export function modeManifest(m: Json, mode: ModeName, perMode = false): Json {
  if (perMode) return applyModeOverlay(m, mode);
  const x = JSON.parse(JSON.stringify(m)) as Json;
  for (const w of x["waves"] as Json[]) { const c = w["counts"] as Record<string, number>; if (c["hostile.swarmling"]) c["hostile.swarmling"] = Math.round(c["hostile.swarmling"] * MODE_SWARM[mode]); }
  return x;
}

/** Hook for the per-mode sizing rule: write per-mode target sizes for wave k into the level's `modes` overlay. The level file's wave k is at size
 * `final`; a mode's overlay scale is target / final (1 = same as the file), stored in modes.<mode>.waveScale[k] (an existing single number is
 * first spread to one entry per wave). Modes absent from `sizes` are left alone. Mutates `m`. */
export function setWaveModeSizes(m: Json, k: number, sizes: Partial<Record<ModeName, number>>, final: number): void {
  const n = (m["waves"] as unknown[]).length;
  const modes = ((m["modes"] ??= {}) as Record<string, Json>);
  for (const [mode, target] of Object.entries(sizes)) {
    if (target === undefined) continue;
    const o = (modes[mode] ??= {}) as Json;
    const cur = o["waveScale"];
    const arr: number[] = Array.isArray(cur) ? [...(cur as number[])] : Array.from({ length: n }, () => (typeof cur === "number" ? cur : 1));
    while (arr.length < n) arr.push(1);
    arr[k] = Math.round((target / final) * 10000) / 10000;
    o["waveScale"] = arr;
  }
}

/** hold: the bracket middle (a hold estimate); lastWin: the largest size actually measured as a win (0 if none). */
export interface SearchResult { hold: number; lastWin: number; censored: "lo" | "hi" | null; points: [number, boolean][] }

/** Converging search for the largest multiplier the bot still wins: double (or halve) from g0 to the first flip, then bisect geometrically to a bracket <= `stop`. win() is one measurement. */
export function convergeHold(win: (g: number) => boolean, g0: number, gMin: number, gMax: number, stop = BRACKET_STOP): SearchResult {
  const seen = new Map<number, boolean>();
  const w = (g: number): boolean => { if (!seen.has(g)) seen.set(g, win(g)); return seen.get(g)!; };
  g0 = Math.min(gMax, Math.max(gMin, g0));
  let lastWin = 0, loss = 0, censored: SearchResult["censored"] = null;
  if (w(g0)) {
    lastWin = g0;
    for (;;) {
      if (lastWin >= gMax) { censored = "hi"; break; }
      const g = Math.min(gMax, lastWin * 2);
      if (w(g)) lastWin = g; else { loss = g; break; }
    }
  } else {
    loss = g0;
    for (;;) {
      if (loss <= gMin) { censored = "lo"; break; }
      const g = Math.max(gMin, loss / 2);
      if (w(g)) { lastWin = g; break; } else loss = g;
    }
  }
  if (censored === "hi") return { hold: lastWin, lastWin, censored, points: [...seen] };
  if (censored === "lo") return { hold: gMin, lastWin: 0, censored, points: [...seen] };
  while (loss / lastWin > stop) {
    const g = Math.sqrt(lastWin * loss);
    if (w(g)) lastWin = g; else loss = g;
  }
  return { hold: Math.sqrt(lastWin * loss), lastWin, censored: null, points: [...seen] };
}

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
}

/** A fingerprint mismatch: the record was measured on other code or content (stale). Keys missing on either side do not count. */
export function staleKeys(rec: Pick<HoldRecord, "fp">, now: Record<string, string>): string[] {
  return Object.keys(now).filter((k) => rec.fp?.[k] !== undefined && rec.fp[k] !== now[k]);
}

export function tuneDefend(manifest: unknown, c: Content, o: TuneOptions = {}): TuneResult {
  if (o.rule1) o = { ...o, perMode: true };
  const ss = o.strategies ?? GAP_STRATEGIES;
  const lo0 = o.lo ?? 1 / 16, searchSeeds = Math.max(1, o.searchSeeds ?? 1), margin = o.holdMargin ?? 0.8;
  const stop = o.bracket ?? BRACKET_STOP, sep = o.separation ?? SEPARATION, tail = o.tailSeconds ?? 900;
  const m = JSON.parse(JSON.stringify(o.playFn ? manifest : repin(manifest))) as Json;
  // price growth has one owner, the level (Phase 1): the tuner keeps the level's pads.defenceGrowth; o.growth overrides it for a run; content is the fallback
  const growth = o.growth ?? Number(m["params"]?.["pads.defenceGrowth"] ?? c.defaults?.["pads.defenceGrowth"] ?? 1);
  m["params"] = { ...((m["params"] as Json | undefined) ?? {}), "defense.maxLive": 1, "pads.defenceGrowth": growth };
  if (o.reshape) reshapeWaves(m, c);
  const levelRules = o.rule1 ? defendLevelRules(m) : [];
  const waves = m["waves"] as Json[];
  // full-size warlords stay (every level): a wave's warlord count is never dialed or scaled, it stays as the generator made it
  const pinOf = (cs: Record<string, number>): number | undefined => ((cs[WARLORD] ?? 0) > 0 ? cs[WARLORD] : undefined);
  const warnings: string[] = [];
  const out: TuneWave[] = [];
  const loud = (k: number, s: string): void => { warnings.push(`wave ${k}: ${s}`); out[k]?.notes.push(`LOUD ${s}`); };
  // affordability gate, before the difficulty dial: pile stock
  const gate = o.gate === false ? undefined : setPileStock(m, c);
  const stock = gate ? gate.stock : null;
  let ctx = { phase: "", k: 0 };
  const lastOf = (x: Json): number => Math.max(0, ...(x["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));
  const record = (phase: string, k: number, bot: string, mult: number, seed: number, won: boolean, t: number, d?: DefendRecord): void => {
    o.log?.({ level: String(m["id"] ?? ""), phase, wave: k, bot, mult, stock, seed, won, ms: Date.now() - t,
      ...(d ? { death: d.waveOfDeath, goalUnmet: d.goalUnmet, econ: d.econ, buys: d.buys, guardsAtWarlord: d.guardsAtWarlord, peakLive: d.peakLive, capS: d.capSeconds } : {}),
      ...(o.fingerprint ? { fp: o.fingerprint } : {}) });
  };
  const profileFor = (s: string): BotProfile => {
    if (s === "weak" || s === "average" || s === "human") return PROFILES[s]!;
    const base = s === "full" ? FULL_BOT : s === "full_worker" ? { ...FULL_BOT, commander: "worker" as const } : s === "full_surge" ? { ...FULL_BOT, commander: "surge" as const }
      : s === "commander" ? commanderOnlyProfile() : s.startsWith("without_") ? withoutProfile(s.slice(8) as "turrets" | "guards" | "drones") : onlyProfile(s.replace("_first", "") as "turrets" | "guards" | "drones");
    return o.commanderPolicy && !base.commander ? { ...base, commander: o.commanderPolicy } : base;
  };
  const play = (x: Json, s: string, seed: number, mult: number): boolean => {
    const t = Date.now();
    if (o.playFn) { const won = o.playFn(x, s as ModelStrategy, seed); record(ctx.phase, ctx.k, s, mult, seed, won, t); return won; }
    const y = playBot(x, profileFor(s), seed, { maxTicks: Math.round((lastOf(x) + tail) * TPS) });
    record(ctx.phase, ctx.k, s, mult, seed, y.won, t, y.defend);
    return y.won;
  };
  // rule 1: one run of a ladder bot or a stand-in on a level cut to the measured wave (the size is logged as attackers on that wave)
  const play1: R1Play = (x, bot, seed, phase, counterTarget) => {
    const t = Date.now();
    const ws1 = x["waves"] as Json[];
    const lbPlay = ladderBots(String(ws1[ws1.length - 1]!["shape"] ?? shapeOfCounts(ws1[ws1.length - 1]!["counts"])));
    // the drone counter bot is no drones-only bot: it plays the earlier (raider) waves too, so it buys the guards and towers they need until the swarm wave is next (a drones-only bot died on the history raiders and "failed" the mite wave)
    const base1 = bot === "drones_first" && lbPlay?.counter === "drones_first" ? (o.commanderPolicy ? { ...strategyProfile("drones_first"), commander: o.commanderPolicy } : strategyProfile("drones_first")) : profileFor(bot);
    const y = playBot(x, counterTarget !== undefined ? { ...base1, counterTarget } : base1, seed, { maxTicks: Math.round((lastOf(x) + tail) * TPS) });
    record(phase, ws1.length - 1, bot, Object.values(ws1[ws1.length - 1]!["counts"] as Record<string, number>).reduce((a, n) => a + n, 0), seed, y.won, t, y.defend);
    const lb = ladderBots(String(ws1[ws1.length - 1]!["shape"] ?? shapeOfCounts(ws1[ws1.length - 1]!["counts"])));
    return { won: y.won, peakLive: y.defend?.peakLive ?? 0, capS: y.defend?.capSeconds ?? 0, counters: lb ? countersAt(y.defend, lb.counter, ws1.length - 1) : 0,
      countersBy: Object.fromEntries(COUNTER_CLASSES.map((cl) => [cl, countersAt(y.defend, cl, ws1.length - 1)])), death: y.defend?.waveOfDeath ?? -1, goalUnmet: y.defend?.goalUnmet ?? false };
  };
  const rule1: Rule1Wave[] = [];
  let openingOut: Rule1Opening | undefined;
  let pool: string | undefined;
  // the counter-pad rule (panel 2026-12-04 item 7) runs per hard-counter wave inside floorFirst, its N taken from the counter bot at S_sep
  const padRows: CounterPadRow[] | undefined = o.rule1 && !o.playFn ? [] : undefined;
  const probe = JSON.parse(JSON.stringify(m)) as Json; // probe history: earlier waves small enough for every only-X bot, so a wave sized to its counter does not zero the others later
  for (let k = 0; k < waves.length; k++) {
    const tpl = { ...(waves[k]!["counts"] as Record<string, number>) };
    const d0 = densityOf(waves[k]!), cap0 = rateCap(m, k); // S8: a rate wave scales its rate (x g, capped), others their gap (/ g)
    const pin = pinOf(tpl);
    const nSpawn = Math.max(1, Object.values(scaleShaped(tpl, 1, c, pin)).reduce((a, x) => a + x, 0));
    const gMax = Math.max(1, MAX_SPAWNS / nSpawn);
    const budget = budgetBefore(m, k, c);
    const fb = firstBuys(m, k);
    // scored: every strategy can afford its first purchase before the wave. Wave 0 is the opening: never scored for separation; under rule 1 it is
    // scored for floors only (openingFloor, below).
    const scored = k >= 1 && ss.every((s) => budget >= fb[s]);
    const counter = o.counterSize !== false && scored ? COUNTER_OF[String(waves[k]!["shape"] ?? "")] : undefined;
    const setWave = (x: Json, g: number): Json => {
      (x["waves"] as Json[])[k]!["counts"] = scaleShaped(tpl, g, c, pin);
      scaleDensity((x["waves"] as Json[])[k]!, d0, g, cap0);
      return x;
    };
    const winsAt = (x: Json, s: string, g: number): boolean => {
      let w = 0;
      for (let sd = 1; sd <= searchSeeds; sd++) if (play(x, s, sd, g)) w++;
      return w / searchSeeds >= 0.5;
    };
    // item 6 (panel 2026-12-04): every raider and mite wave goes through rule 1; none keeps the old margin sizing. An unscored one (some strategy cannot
    // afford its first purchase before it) is an income defect: delaying it cannot help (budgetBefore counts the salvage of the waves before it, and
    // every later wave shifts with it), so the slot goes to the pool and re-rolls its recipe.
    const why = o.rule1 && !o.playFn ? unscoredCounterWave(m, k, c, ss) : null;
    if (why) {
      const ctr1 = ladderBots(String(waves[k]!["shape"] ?? shapeOfCounts(tpl)))!;
      rule1.push({ k, shape: String(waves[k]!["shape"] ?? shapeOfCounts(tpl)), counter: ctr1.counter, holds: {}, H_ctr: 0, H_other: 0, S_sep: null, sizes: {}, floors: {}, base: { ...tpl }, tries: [], levers: [], flags: [why], veteranTrial: false, pool: why, pads: null, manifest: m });
      pool = `wave ${k}: ${why}`;
      warnings.push(`POOL ${pool}`);
      out.push({ k, holds: {}, final: 0, counts: { ...tpl }, budget, firstBuy: fb, scored, notes: [`POOL: ${why}`], ...(waves[k]!["shape"] ? { shape: String(waves[k]!["shape"]) } : {}) });
      break;
    }
    const lb1 = o.rule1 && !o.playFn && scored ? ladderBots(String(waves[k]!["shape"] ?? shapeOfCounts(tpl))) : undefined;
    if (lb1) {
      // rule 1 (floor-first): sizes per mode from the ladder holds and the stand-in floors, on the real history (earlier waves as now in m)
      const r = floorFirst(m, k, c, play1, { ...(pin !== undefined ? { pin } : {}), ...(o.rule1Log ? { log: o.rule1Log } : {}) });
      rule1.push(r);
      if (r.pads) {
        padRows!.push(r.pads);
        if (!r.pads.ok) warnings.push(`wave ${k}: COUNTER-PADS: ${r.pads.need} ${r.pads.counter.split("_")[0]} pads not open and affordable ${COUNTER_PAD_MARGIN_S} s before the wave (afford at ${r.pads.afford} s, wave at ${r.pads.t} s)`);
      }
      if (r.levers.length || r.pads?.opened.length || r.pads?.shifted) {
        // a lever or the counter-pad rule changed the level (wave times, pads, pile stock or this wave's composition): take it over in place
        // (the "denser" saturation lever also shortens this wave's gap)
        (r.manifest["waves"] as Json[]).forEach((w, i) => { waves[i]!["t"] = w["t"]; if (i === k) { waves[i]!["counts"] = w["counts"]; copyDensity(w, waves[i]!); } });
        const ents = m["entities"] as Json[];
        ents.splice(0, ents.length, ...(r.manifest["entities"] as Json[]));
        (probe["waves"] as Json[]).forEach((w, i) => { w["t"] = waves[i]!["t"]; if (i === k) copyDensity(waves[i]!, w); });
        probe["entities"] = JSON.parse(JSON.stringify(ents));
      }
      const notes1 = [`rule 1: H_ctr ${r.H_ctr} H_other ${r.H_other} S_sep ${r.S_sep ?? "none"}; sizes ${Object.entries(r.sizes).map(([md, x]) => `${md} ${x}`).join(", ")}`, ...r.flags];
      if (r.pool !== null) {
        pool = `wave ${k}: ${r.pool}`;
        warnings.push(`POOL ${pool}`);
        out.push({ k, holds: {}, final: 0, counts: { ...tpl }, budget, firstBuy: fb, scored, notes: [...notes1, `POOL: ${r.pool}`], ...(waves[k]!["shape"] ? { shape: String(waves[k]!["shape"]) } : {}) });
        break;
      }
      const pilot = r.sizes.pilot!;
      const counts1 = scaleShaped(r.base, pilot, c, pin);
      waves[k]!["counts"] = counts1; // the file carries the Pilot size; Cadet and Captain are its overlay (gap unchanged: one gap for every mode)
      setWaveModeSizes(m, k, r.sizes, pilot);
      if (r.veteranTrial) ((((m["modes"] ??= {}) as Json)["captain"] ??= {}) as Json)["veteranTrial"] = true;
      const onlyHolds = Object.entries(r.holds).filter(([b]) => !b.startsWith("without_")).map(([, h]) => h.hold);
      const histSize = Math.max(lo0, Math.min(pilot, Math.min(...onlyHolds) / sep));
      (probe["waves"] as Json[])[k]!["counts"] = scaleShaped(r.base, histSize, c, pin);
      const holds1: TuneWave["holds"] = {};
      for (const s of ss) { const h = r.holds[s]; if (h) holds1[s] = { hold: h.hold, censored: h.hi ? "hi" : h.hold === 0 ? "lo" : null, shares: [], grid: [] }; }
      const tw1: TuneWave = { k, holds: holds1, final: pilot, counts: counts1, budget, firstBuy: fb, scored, notes: notes1, ...(waves[k]!["shape"] ? { shape: String(waves[k]!["shape"]) } : {}) };
      out.push(tw1);
      for (const f of r.flags) if (f.startsWith("Captain stand-in below floor")) loud(k, f);
      o.onWave?.(tw1);
      continue;
    }
    ctx = { phase: "hold", k };
    const holds: TuneWave["holds"] = {};
    const notes: string[] = [];
    const starved: string[] = [];
    const useFull = o.full ?? !o.playFn;
    for (const s of (useFull ? [...ss, "full" as ModelStrategy] : ss)) {
      // Phase 1: an only-X bot's probe history drops the attackers it cannot hurt (the warlord for only-towers and only-drones), so its hold
      // on wave k measures wave k, not a history it could never clear. A wave left empty keeps one creature, so the wave count and times stay.
      // The old start-coin top-up is gone: coin cannot pay salvage pads, so it never reached a bot. The probe's own budget is checked instead.
      const prep = (x: Json): Json => {
        if ((s as string) === "full") return x;
        for (const w of (x["waves"] as Json[]).slice(0, k)) {
          const cs = w["counts"] as Record<string, number>;
          for (const t of Object.keys(cs)) if (!canHurt(c, s, t, levelTraits(m, c))) delete cs[t];
          if (Object.keys(cs).length === 0) cs["hostile.creature"] = 1;
        }
        return x;
      };
      if (scored && (s as string) !== "full") { const pb = budgetBefore(prep(cutToWave(probe, k)), k, c); if (pb < fb[s]) starved.push(`${s.split("_")[0]} ${pb} < ${fb[s]}`); }
      const r = convergeHold((g) => winsAt(prep(setWave(cutToWave(probe, k), g)), s, g), o.g0 ?? 1, lo0, gMax, stop);
      const grid = r.points.map(([g]) => g).sort((a, b) => a - b);
      holds[s] = { hold: r.hold, censored: r.censored, shares: grid.map((g) => (r.points.find(([x]) => x === g)![1] ? 1 : 0)), grid };
    }
    const fullHold = holds["full"];
    delete holds["full"];
    let perSeed: TuneWave["perSeed"];
    if (o.perSeed && scored && !o.playFn) {
      // per seed, the same probe history: each only-X bot (history it cannot hurt dropped, as above) and the without-counter bot (no drop)
      const bots = [...ss as string[], ...(counter ? [`without_${counter.split("_")[0]}`] : []), ...(o.extraBots ?? [])];
      const prev = ctx;
      ctx = { phase: "perseed", k };
      perSeed = [];
      for (let sd = 1; sd <= searchSeeds; sd++) {
        const row: Record<string, Hold> = {};
        for (const s of bots) {
          const r = convergeHold((g) => {
            const x = setWave(cutToWave(probe, k), g);
            if (!s.startsWith("without_") && !s.startsWith("full")) for (const w of (x["waves"] as Json[]).slice(0, k)) {
              const cs = w["counts"] as Record<string, number>;
              for (const t of Object.keys(cs)) if (!canHurt(c, s, t, levelTraits(m, c))) delete cs[t];
              if (Object.keys(cs).length === 0) cs["hostile.creature"] = 1;
            }
            return play(x, s, sd, g);
          }, o.g0 ?? 1, lo0, gMax, stop);
          row[s] = { hold: r.hold, censored: r.censored } as Hold;
        }
        perSeed.push({ seed: sd, holds: row });
      }
      ctx = prev;
    }
    const bestOnly = Math.max(...Object.values(holds).map((h) => h.hold));
    let final: number;
    const cens: string[] = []; // holds that set the size and were censored (a size tried, not a hold)
    if (counter && holds[counter]) {
      const cH = holds[counter]!.hold, others = ss.filter((s) => s !== counter), nb = Math.max(0, ...others.map((s) => holds[s]!.hold));
      if (holds[counter]!.censored) cens.push(`${counter.split("_")[0]} ${holds[counter]!.censored}`);
      if (others.every((s) => holds[s]!.censored === "lo")) {
        // Phase 1 hard counter: no other only-X bot holds even the smallest size, so there is no next-best hold to sit between; the size is
        // one separation step under the counter's hold. (The old geometric middle with the smallest size tried followed the search grid.)
        final = cH / sep;
        notes.push(`hard counter ${counter.split("_")[0]} ${cH.toFixed(2)} / ${sep} -> ${final.toFixed(2)}`);
      } else {
        // soft: the counter's only-X bot holds it, the next-best loses it, at least `sep` apart; between them (geometric middle)
        final = cH >= sep * nb ? Math.sqrt(cH * Math.max(nb, 1e-9)) : cH / stop;
        if (cH < sep * nb) notes.push(`NOT-SEPARATED ${(cH / Math.max(nb, 1e-9)).toFixed(2)} < ${sep}`);
        const nbS = others.find((s) => holds[s]!.hold === nb);
        if (nbS && holds[nbS]!.censored && cH >= sep * nb) cens.push(`${nbS.split("_")[0]} ${holds[nbS]!.censored}`);
        notes.push(`counter ${counter.split("_")[0]} ${cH.toFixed(2)} next ${nb.toFixed(2)} -> ${final.toFixed(2)}`);
      }
      if (fullHold && fullHold.censored !== "hi" && final > fullHold.hold / stop) {
        notes.push(`full-bot-limited: ${final.toFixed(2)} -> ${(fullHold.hold / stop).toFixed(2)}`); final = fullHold.hold / stop;
        if (fullHold.censored) cens.push(`full ${fullHold.censored}`);
      }
    } else {
      const best = fullHold ? fullHold.hold : bestOnly;
      final = Math.max(lo0, margin * best);
      notes.push(`size ${margin} x best ${best.toFixed(2)}`);
      if (scored && fullHold?.censored) cens.push(`full ${fullHold.censored}`);
    }
    final = Math.min(final, gMax);
    if (Object.values(holds).every((h) => h.censored === "lo")) notes.push(`noHold: no strategy holds ${lo0.toFixed(3)}x`);
    // real history: the full bot on the level as it stands (earlier waves final, later at the template) must win; downward-only converging search, no shrink loop
    let replay: string | undefined;
    if (useFull && o.realHistory !== false && scored) {
      ctx = { phase: "real", k };
      const r = convergeHold((g) => winsAt(cutToWave(setWave(JSON.parse(JSON.stringify(m)) as Json, g), k), "full", g), final, lo0, final, stop);
      if (r.hold < final) {
        notes.push(`real-history: ${final.toFixed(2)} -> ${r.hold.toFixed(2)}`);
        if (r.hold * stop < final) replay = `NO-REPLAY: probe size ${final.toFixed(2)}, the real level holds only ${r.hold.toFixed(2)} (more than one step)`;
        final = r.hold;
      }
    }
    // rule 1, the opening (panel 2026-12-04 opening-saturation item 1): wave 0 is scored for floors only (no separation). Size per mode =
    // min(0.8 x full hold, the largest ladder size the mode's stand-in meets its floor at); the weak stand-in failing at the lowest size moves it later; then pool.
    let opening: Rule1Opening | undefined;
    if (o.rule1 && !o.playFn && k === 0) {
      opening = openingFloor(m, c, play1, { cap: final, ...(pin !== undefined ? { pin } : {}), ...(o.rule1Log ? { log: o.rule1Log } : {}) });
      openingOut = opening;
      if (opening.delay) {
        (opening.manifest["waves"] as Json[]).forEach((w, i) => { waves[i]!["t"] = w["t"]; });
        (probe["waves"] as Json[]).forEach((w, i) => { w["t"] = waves[i]!["t"]; });
      }
      if (opening.pool !== null) {
        pool = `wave 0: ${opening.pool}`;
        warnings.push(`POOL ${pool}`);
        out.push({ k, holds, final: 0, counts: { ...tpl }, budget, firstBuy: fb, scored, notes: [...notes, ...opening.flags, `POOL: ${opening.pool}`], ...(waves[k]!["shape"] ? { shape: String(waves[k]!["shape"]) } : {}) });
        break;
      }
      notes.push(`opening rule 1: cap ${final.toFixed(2)}; sizes ${Object.entries(opening.sizes).map(([md, x]) => `${md} ${x}`).join(", ")}`, ...opening.flags);
      final = opening.sizes.pilot!;
    }
    const counts = scaleShaped(tpl, final, c, pin);
    waves[k]!["counts"] = counts;
    if (!opening) scaleDensity(waves[k]!, d0, final, cap0); // the opening keeps its base gap (its floors were measured there)
    if (opening) setWaveModeSizes(m, k, opening.sizes, final);
    const minHold = Math.min(...ss.map((s) => holds[s]!.hold));
    setWave(probe, Math.max(lo0, Math.min(final, minHold / sep))); // one cliff x seed noise (the separation floor) under the weakest hold, so every only-X bot survives the history
    if (!scored) notes.push(k === 0 ? (opening ? "opening (floors only)" : "opening (not scored)") : `not scored: ${ss.filter((s) => budget < fb[s]).map((s) => `${s.split("_")[0]} needs ${fb[s]}`).join(", ")} (budget ${budget})`);
    const tw: TuneWave = { k, holds, final, counts, budget, firstBuy: fb, scored, notes, ...(perSeed ? { perSeed } : {}), ...(fullHold ? { full: fullHold } : {}), ...(waves[k]!["shape"] ? { shape: String(waves[k]!["shape"]) } : {}) };
    out.push(tw);
    if (o.perMode && o.modeSizes && scored) { const sz = o.modeSizes(tw); if (sz) setWaveModeSizes(m, k, sz, final); }
    if (scored && cens.length) loud(k, `CENSORED: size set by a censored hold (${cens.join(", ")})`);
    if (starved.length) loud(k, `PROBE-STARVED: probe budget below the first buy (${starved.join("; ")})`);
    if (replay) loud(k, replay);
    o.onWave?.(tw);
  }
  // gate recheck at final sizes (the drops changed with the sizes)
  const miss = out.filter((w) => w.scored).flatMap((w) => { const cn = COUNTER_OF[w.shape ?? ""]; const need = cn ? counterNeed(m, w.k, cn) : 0; return w.budget < need ? [`wave ${w.k}: budget ${w.budget} < need ${need.toFixed(1)}`] : []; });
  if (miss.length) out[0]!.notes.push(`GATE-MISS at final sizes: ${miss.join("; ")}`);
  const sc = out.filter((w) => w.scored);
  const rules = rulesFor(sc.length, o.rules);
  const verdict = choiceMatters(sc.map((w) => Object.fromEntries(Object.entries(w.holds).map(([s, h]) => [s, h.hold]))), rules);
  verdict.rows.forEach((r, i) => { r.k = sc[i]!.k; });
  // success grid: each mode's stand-in bot on the whole tuned level, first try (no learning); runs until the rate is told apart from the target.
  // The level difficulty dial f (<= 1, every wave x f, the opening included: Phase 1) is the last, finest knob: converging search for the largest f at which every mode meets its row.
  let modes: ModeCheck[] | undefined, dial: number | undefined, coreOut: Json | undefined;
  if (o.modes && !o.playFn && pool === undefined) {
    const lastT = lastOf(m);
    const base = waves.map((w) => ({ counts: { ...(w["counts"] as Record<string, number>) }, d: densityOf(w) }));
    const withDial = (f: number): Json => {
      const x = JSON.parse(JSON.stringify(m)) as Json;
      base.forEach((b, k) => { const w = (x["waves"] as Json[])[k]!; w["counts"] = scaleShaped(b.counts, f, c, pinOf(b.counts)); scaleDensity(w, b.d, f, rateCap(m, k)); });
      return x;
    };
    let dialNow = 1;
    // the first warlord wave and two guards' worst-case price before it (the 2+ guards gate), for the income check
    const wk = waves.findIndex((w) => ((w["counts"] as Record<string, number>)[WARLORD] ?? 0) > 0);
    const guardNeed = wk >= 0 ? 2 * counterNeed(m, wk, "guards_first") : 0;
    const check = (x: Json, min: number, max: number, phase: string): ModeCheck[] => (["cadet", "pilot", "captain"] as ModeName[]).map((mode) => {
      const g = MODE_GRID[mode], mm = modeManifest(x, mode, o.perMode), prof = PROFILES[g.bot]!;
      let two = 0, three = 0, scorable = false, reached = 0, guards2 = 0, peak = 0, capS = 0, goalUnmet = 0, guardsUnaffordable = 0;
      const deaths: number[] = [];
      const r = rateVs((sd) => {
        const t = Date.now();
        const y = playBot(mm, prof, sd, { maxTicks: Math.round((lastT + tail) * TPS) });
        record(`${phase}-${mode}`, -1, g.bot, dialNow, sd, y.won, t, y.defend);
        scorable = y.objectives.length > 0;
        if (y.won && y.stars >= 2) two++;
        if (y.won && y.stars >= 3) three++;
        const d = y.defend;
        if (d) {
          if (d.guardsAtWarlord >= 0) { reached++; if (d.guardsAtWarlord >= 2) guards2++; }
          if (d.waveOfDeath >= 0) deaths[d.waveOfDeath] = (deaths[d.waveOfDeath] ?? 0) + 1;
          if (d.goalUnmet) goalUnmet++;
          const e = wk >= 0 ? d.econ[wk] : undefined;
          if (e && e.earned >= 0 && e.earned + (d.econ[0]?.bank ?? 0) < guardNeed) guardsUnaffordable++;
          peak = Math.max(peak, d.peakLive); capS += d.capSeconds;
        }
        return y.won;
      }, g.clear, min, max);
      return { mode, bot: g.bot, wins: r.wins, runs: r.n, rate: r.rate, target: g.clear, pass: r.pass, decided: r.decided, stars: { two: two / r.n, three: three / r.n, scorable },
        warlord: { reached, guards2 }, deaths: Array.from(deaths, (n) => n ?? 0), goalUnmet, guardsUnaffordable, peakLive: peak, capSeconds: capS / r.n };
    });
    // Phase 1: each dial step runs as many seeds as the mode check (Cadet's 99% row fails on any one loss: an 8-seed step passed a size
    // that seed 9 then lost), and the dial keeps the largest size that passed, not the bracket middle (Level 21 passed 8/8 at 0.648, took 0.677).
    if (o.rule1) {
      // rule 1: the floors set every size, no dial; the whole level is checked per mode on the floor seeds (1..30), each stand-in on its mode's overlay
      modes = check(m, RULE1.floorSeeds, RULE1.floorSeeds, "mode");
    } else {
    const core = JSON.parse(JSON.stringify(m)) as Json;
    const maxR = o.dialMaxRuns ?? o.modeMaxRuns ?? 30, sameRuns = maxR === (o.modeMaxRuns ?? 30);
    const tried = new Map<number, ModeCheck[]>();
    const search = convergeHold((f) => { dialNow = f; const r = check(withDial(f), o.modeMinRuns ?? 5, maxR, "dial"); tried.set(f, r); return r.every((x) => x.pass); }, 1, 1 / 16, 1, stop);
    dial = search.censored === "lo" ? 1 : search.lastWin;
    coreOut = core;
    dialNow = dial;
    if (search.censored === "lo") out[0]!.notes.push("DIAL: no level scale down to 1/16 meets every mode's row");
    const fx = withDial(dial);
    (fx["waves"] as Json[]).forEach((w, k) => { waves[k]!["counts"] = w["counts"]; copyDensity(w, waves[k]!); out[k]!.counts = w["counts"]; out[k]!.final *= dial ?? 1; });
    // same seeds, same run cap: the dial step's result is the mode check (the sim is deterministic per seed)
    modes = sameRuns && tried.has(dial) ? tried.get(dial)! : check(m, o.modeMinRuns ?? 5, o.modeMaxRuns ?? 30, "mode");
    }
    // loud: on a warlord level, a stand-in that does not field the warlord's counter (2+ guards when it comes) in 95% of the runs that reach it
    // loud: a lost run that cleared every wave with the base standing lost on the goal, not the fight (Phase 1, Level 10: a price rule, not the waves)
    for (const x of modes) if (x.guardsUnaffordable > 0) warnings.push(`INCOME: mode ${x.mode} (${x.bot}): ${x.guardsUnaffordable}/${x.runs} runs earned less salvage before the warlord wave than two guards cost (${guardNeed.toFixed(0)})`);
    for (const x of modes) if (x.goalUnmet > 0) warnings.push(`GOAL-UNMET: mode ${x.mode} (${x.bot}): ${x.goalUnmet}/${x.runs} runs cleared every wave with the base standing but never finished the goal`);
    if (waves.some((w) => ((w["counts"] as Record<string, number>)[WARLORD] ?? 0) > 0)) for (const x of modes) {
      if (x.warlord.reached > 0 && x.warlord.guards2 < 0.95 * x.warlord.reached) warnings.push(`mode ${x.mode} (${x.bot}): 2+ guards in only ${x.warlord.guards2}/${x.warlord.reached} runs that reached the warlord`);
    }
  }
  let padFinal: CounterPadRow[] | undefined;
  if (o.rule1 && padRows) {
    // rule 4 from the waves as tuned; the counter-pad rule re-checked at the final sizes (drops changed with the sizes)
    bossGoal(m);
    const need = Object.fromEntries(padRows.map((r) => [r.k, r.need]));
    padFinal = counterPads(m, c, need, false);
    for (const r of padFinal) if (!r.ok) warnings.push(`wave ${r.k}: COUNTER-PADS at final sizes: afford at ${r.afford} s, wave at ${r.t} s`);
  }
  return { id: String(m["id"] ?? ""), waves: out, verdict, rules, manifest: m, warnings, ...(o.rule1 ? { rule1, ...(openingOut ? { opening: openingOut } : {}), ...(padRows ? { counterPads: { applied: padRows, final: padFinal ?? [] } } : {}) } : {}), ...(pool !== undefined ? { pool } : {}), ...(levelRules.length ? { levelRules } : {}), ...(gate ? { gate } : {}), ...(modes ? { modes } : {}), ...(dial !== undefined ? { dial } : {}), ...(coreOut ? { core: coreOut } : {}) };
}

// ---- Defend rule 1 (floor-first), rule 1b stand-ins, amended rules 3 and 5, and the counter-pad rule ----
// Source: outpost-ops docs/process/DEFEND-LEVEL-RULES.md, revision 2026-12-04 and 2026-12-04 b. Every number below is a rule constant
// for every defend level; none is chosen for one level. Two sticks, never mixed: the LADDER bots (counter only-X, everything-but-counter,
// the other only-X bots) judge separation; the STAND-INS (weak / average / human, rule 1b, standInLag) judge the clear floors.

/** Rule 1 constants (every defend level). Sizes are multiples of the wave as the generator made it (the base wave); the gap stays the base gap. */
export const RULE1 = {
  /** Ladder grid (Test E ladder, multiples of the base wave). */
  ladder: [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 16] as readonly number[],
  /** Paired seeds per ladder size (seeds 1..6). */
  ladderSeeds: 6,
  /** A hold is the largest size won on at least this share of the ladder seeds. */
  holdShare: 0.75,
  /** Separated: the everything-but-counter bot loses the size on at least this many of the ladder seeds. */
  sepLosses: 5,
  /** Separation ratio: S_sep >= 1.25 x H_other and <= H_ctr / 1.25. */
  separation: 1.25,
  /** Mode ceilings as multiples of H_other: Cadet <= 0.9, Pilot <= 1.0, Captain capped at 1.5 (never below S_sep: Captain must separate). */
  ceil: { cadet: 0.9, pilot: 1.0, captain: 1.5 } as Record<ModeName, number>,
  /** Stand-in floors on `floorSeeds` seeds: Cadet 30/30 (hard), Pilot >= 27/30, Captain >= 24/30. */
  floorSeeds: 30,
  floors: { cadet: 30, pilot: 27, captain: 24 } as Record<ModeName, number>,
  /** Floor of floors: Captain ships at S_sep flagged "Veteran trial" only if the human stand-in clears at least this many of 30 there. */
  floorOfFloors: 12,
  /** Amended rule 3 bounds: peak live attackers cap (the sim's live cap; Doug's phone cap) and seconds per run allowed at that cap, per mode. */
  peakLive: 200,
  capSeconds: { cadet: 0, pilot: 0, captain: 5 } as Record<ModeName, number>,
  /** A wave's spawn time (attackers x gap) is at most this. */
  spawnSecondsMax: 120,
  /** Lever (b): start stock + this many counter units (salvage spread over the level's piles). */
  stockUnits: 1,
  /** Rule B (panel 2026-12-04 build failures): a saturated ladder (the counter holds the top and H_other >= top / 1.25) is extended above its top
   * with these sizes, in order, while each fits the spawn bound and the counter bot's run stays within the peak-live cap. */
  ladderExtend: [20, 24, 32, 40, 48, 64] as readonly number[],
  /** Rule C lever "later": the wave the weak stand-in loses at the lowest size, and every later wave, start this many seconds later. */
  laterStartS: 30,
  /** Opening lever (panel 2026-12-04 ladder gap item 3): after the afford delay, a stand-in that still fails the opening floor adds laterStartS this many times at most. */
  openingLaterSteps: 3,
} as const;

/** Stand-in profile per mode (rule 1b bots): weak lags 2 counter buys, average 1, human 0. */
export const STAND_IN: Record<ModeName, string> = { cadet: "weak", pilot: "average", captain: "human" };

export type Rule1Lever = "prep" | "stock" | "composition" | "later" | "denser";
/** Revised rule 1 conflict ladder (S_floor < S_sep): one lever per try, in this order. */
export const LEVERS_CONFLICT: readonly Rule1Lever[] = ["prep", "stock", "composition"];
/** Rule 1 Cadet failure (below 30/30 at every size): levers (a), (b), then (rule C, panel 2026-12-04) composition and a later start of the wave
 * the weak stand-in loses at the lowest size; never ship otherwise. */
export const LEVERS_CADET: readonly Rule1Lever[] = ["prep", "stock", "composition", "later"];
/** Rule B / saturation (panel 2026-12-04 opening-saturation item 2): a saturated ladder (no room above the top, or still saturated after extending it)
 * tries, one per try: (a) composition (tougher units only the counter handles well; no extra spawn load), (b) denser spawns (a shorter gap, the ladder
 * re-run at that gap, the peak-live cap still binding); then pools. The 120 s spawn bound and the 200 live cap are never raised; no burst split. */
export const LEVERS_SATURATED: readonly Rule1Lever[] = ["denser", "composition"];
/** Rule 2 (no size separates), the levers that are data on the same map, in rule 2's order: (1) composition, (4) start stock, (5) wave timing. */
export const LEVERS_NO_SEPARATION: readonly Rule1Lever[] = ["composition", "stock", "prep"];

/** The ladder bots for a hard-counter wave: the counter's only-X bot and the "other" bots whose best hold is H_other. `counter` (rule A, panel
 * 2026-12-04 raider counter): the measured counter when the ladder re-mapped it; default the fixed mapping. */
export function ladderBots(shape: string, counter: ModelStrategy | undefined = COUNTER_OF[shape]): { counter: ModelStrategy; without: string; others: string[] } | undefined {
  if (!counter || !COUNTER_OF[shape] || shape === "warlord") return undefined;
  const short = counter.split("_")[0]!;
  const without = `without_${short}`;
  const others = [without, ...(counter === "guards_first" ? ["turrets_first", "drones_first"] : ["guards_first", counter === "turrets_first" ? "drones_first" : "turrets_first"])];
  return { counter, without, others };
}

/** The unit-class ladder bots (one defence class each). */
export const COUNTER_CLASSES: readonly ModelStrategy[] = ["turrets_first", "guards_first", "drones_first"];
/**
 * Rule A (panel 2026-12-04 raider counter): a hard-counter mapping is a claim. For a raider wave the counter is the unit class whose ladder bot holds the
 * most on the ladder; ties (and classes not measured) keep the fixed mapping (COUNTER_OF). Swarm stays drones_first (panel 2026-12-05 mite counter / drone
 * wave: the mite counter is not re-assigned) and warlord stays guards_first.
 */
export function measuredCounter(shape: string, holds: Record<string, { hold: number }>): ModelStrategy | undefined {
  const fixed = COUNTER_OF[shape];
  if (!fixed || shape !== "raider") return fixed;
  let best = fixed;
  for (const b of COUNTER_CLASSES) { const h = holds[b]; if (h && h.hold > (holds[best]?.hold ?? 0) + 1e-9) best = b; }
  return best;
}

/** One run as rule 1 needs it. */
export interface R1Run { won: boolean; peakLive: number; capS: number; /** Counter units of the wave's counter the bot owned when the measured wave arrived (towers standing; drone bays bought). */ counters?: number;
  /** Rule C diagnostic: the wave the run lost on (-1: none, or every wave cleared and the goal unmet) and whether the goal was unmet. */
  death?: number; goalUnmet?: boolean;
  /** Counter units per class owned when the measured wave arrived (rule A: the counter may be re-mapped to another class). */
  countersBy?: Partial<Record<ModelStrategy, number>> }
/** Plays manifest x with a bot: a ladder bot name (turrets_first, without_turrets, ...) or a stand-in profile name (weak, average, human). */
export type R1Play = (x: Json, bot: string, seed: number, phase: string, counterTarget?: number) => R1Run;

export interface Rule1Floor { size: number; wins: number; runs: number; seeds: string }
export interface Rule1Try { lever: Rule1Lever | "base"; note: string; H_ctr: number; H_other: number; S_sep: number | null; captain: number | null; human: string }
export interface Rule1Wave {
  k: number; shape: string; counter: string;
  /** Ladder holds per bot (largest size won on >= 75% of the paired seeds; `hi` = won at the top of the ladder). */
  holds: Record<string, { hold: number; hi: boolean }>;
  H_ctr: number; H_other: number; S_sep: number | null;
  sizes: Partial<Record<ModeName, number>>;
  floors: Partial<Record<ModeName, Rule1Floor>>;
  /** The base wave the sizes multiply (a composition lever replaces it). */
  base: Record<string, number>;
  tries: Rule1Try[];
  levers: Rule1Lever[];
  flags: string[];
  veteranTrial: boolean;
  /** Set when the wave cannot ship: the slot goes to the level pool. */
  pool: string | null;
  /** Rule B: both holds at the ladder top (after any extension), so the ladder cannot judge separation. */
  saturated?: boolean;
  /** Rule B: the sizes added above the ladder top. */
  extended?: number[];
  /** The first ladder size refused by the spawn bound (the ladder stopped there; the "denser" lever can make room). */
  spawnBound?: number;
  /** Rule C: why the weak stand-in loses at the lowest size (set when Cadet finds no size). */
  cadetLoss?: string;
  /** The counter-pad rule for this wave (item 7): N from the counter bot at S_sep, pads opened, wave start shifted (the prep lever). */
  pads: CounterPadRow | null;
  /** The level with any lever applied (the input when no lever was used). */
  manifest: Json;
}

const r1clone = (x: Json): Json => JSON.parse(JSON.stringify(x)) as Json;

type FloorRun = Rule1Floor & { ok: boolean; losses: { seed: number; death: number; over: boolean; goalUnmet: boolean }[] };
/** One stand-in floor measurement: mode's stand-in on level x (cut to wave k, the measured wave at size s), seeds 1..floorSeeds, stopping once the
 * floor is reached or out of reach (`full`: all seeds, for the loss log); a run over the peak-live allowance fails it. */
function standInFloor(play: R1Play, x: Json, mode: ModeName, k: number, s: number, full: boolean, log: (s: string) => void, counterTarget?: number): FloorRun {
  const target = RULE1.floors[mode];
  let won = 0, n = 0, over = false;
  const seeds: string[] = [];
  const losses: FloorRun["losses"] = [];
  for (let sd = 1; sd <= RULE1.floorSeeds; sd++) {
    const r = play(x, STAND_IN[mode], sd, `r1-floor-${mode}-w${k}`, counterTarget);
    n++;
    const overNow = r.capS > RULE1.capSeconds[mode] || r.peakLive > RULE1.peakLive;
    if (overNow) over = true;
    if (r.won && !over) won++; else { seeds.push(String(sd)); losses.push({ seed: sd, death: r.won ? -1 : r.death ?? -1, over: overNow, goalUnmet: !r.won && r.goalUnmet === true }); }
    if (!full && (over || won >= target && n >= RULE1.floorSeeds || n - won > RULE1.floorSeeds - target)) break;
  }
  log(`w${k} ${mode} ${STAND_IN[mode]} at ${s}: ${won}/${n}${over ? " (over the peak-live bound)" : ""}`);
  return { size: s, wins: won, runs: n, seeds: seeds.length ? `lost ${seeds.join(",")}` : "none lost", ok: !over && won >= target && n === RULE1.floorSeeds, losses };
}
const spawnSeconds = (counts: Record<string, number>, gap: number): number => Object.values(counts).reduce((a, n) => a + n, 0) * gap;
/** S8: copy a wave's density onto another wave: `rate` from a rate wave (never a `gap` beside it), else `gap` when set. */
const copyDensity = (from: Json, to: Json): void => {
  if (from["rate"] !== undefined) { to["rate"] = from["rate"]; delete to["gap"]; } else if (from["gap"] !== undefined) to["gap"] = from["gap"];
};

/** Lever (a), prep (panel 2026-12-04 item 7): the counter-pad shift. Wave k's counter pads for n counters open (the first hard-counter wave's at level
 * start) and wave k and every later wave start late enough that GOAL_GUARDS guards + n counters are affordable COUNTER_PAD_MARGIN_S before it.
 * Not limited to a share of the gap; bounded only by the money ever arriving (row.ok false = it never does). Returns the row and a note. */
export function leverPrep(m: Json, k: number, c: Content, n: number): { row: CounterPadRow | null; note: string | null } {
  const row = counterPads(m, c, { [k]: n })[0] ?? null;
  if (!row) return { row, note: null };
  const did = [row.opened.length ? `counter pads ${row.opened.join(", ")} open${row.first ? " at level start" : " earlier"}` : "", row.shifted ? `waves ${k}+ start ${row.shifted} s later` : ""].filter(Boolean);
  return { row, note: did.length ? `prep: ${did.join("; ")} (N ${n}, afford at ${row.afford} s, wave at ${row.t} s)` : null };
}

/** Lever (b): the level's salvage piles hold one more counter unit (the counter's first price open at wave k), spread over the piles. */
export function leverStock(m: Json, k: number, c: Content, counter: ModelStrategy): string | null {
  const piles = (m["entities"] as Json[]).filter((e) => e["type"] === PILE);
  const price = firstBuys(m, k)[counter];
  if (piles.length === 0 || !Number.isFinite(price)) return null;
  const add = Math.ceil((RULE1.stockUnits * price) / piles.length), def = Number(c.nodes[PILE]?.stock ?? 0);
  for (const p of piles) p["stock"] = Number(p["stock"] ?? def) + add;
  return `stock: +${add} salvage on each of ${piles.length} piles (one ${counter.split("_")[0]} at ${price})`;
}

/** Lever (c) / rule 2 (1): the wave's own composition made pure (only the shape's main attacker; the hit points stay). */
export function leverComposition(m: Json, k: number, c: Content): string | null {
  const w = (m["waves"] as Json[])[k]!;
  const shape = String(w["shape"] ?? shapeOfCounts(w["counts"]));
  const main = shape === "swarm" ? "hostile.swarmling" : shape === "raider" ? "hostile.raider_humanoid" : undefined;
  const counts = w["counts"] as Record<string, number>;
  if (!main || Object.keys(counts).every((t) => t === main)) return null;
  const hp = (t: string): number => Number(c.hostiles[t]?.hp ?? 1);
  const total = Object.entries(counts).reduce((a, [t, n]) => a + n * hp(t), 0);
  w["counts"] = { [main]: Math.max(1, Math.round(total / hp(main))) };
  return `composition: wave ${k} pure ${main.split(".")[1]} (${w["counts"][main]})`;
}

/** Rule C lever "later": wave j and every later wave start RULE1.laterStartS later (more time to gather and buy before the wave the stand-in loses). */
export function leverLater(m: Json, j: number): string | null {
  const ws = m["waves"] as Json[];
  if (j < 0 || j >= ws.length) return null;
  for (const w of ws.slice(j)) w["t"] = Number(w["t"] ?? 0) + RULE1.laterStartS;
  return `later: waves ${j}+ start ${RULE1.laterStartS} s later`;
}

// ---- The opening wave (wave 0): floors only (panel 2026-12-04 opening-saturation item 1) ----

/** When a stand-in can first afford its first required purchase for the opening: the cheapest first buy of a defence class that can hurt every
 * attacker type in wave 0, paid from the start salvage and then the salvage piles gathered at the content's pile rate. Null when it cannot be
 * computed (no such purchase on the level, or start salvage + piles never cover it): the caller falls back to RULE1.laterStartS. */
export function openingAfford(m: Json, c: Content): number | null {
  const w = (m["waves"] as Json[])[0];
  if (!w) return null;
  const types = Object.entries(w["counts"] as Record<string, number>).filter(([, n]) => n > 0).map(([t]) => t);
  const fb = firstBuys(m, 0), traits = levelTraits(m, c);
  const prices = (GAP_STRATEGIES as readonly ModelStrategy[]).filter((s) => types.every((t) => canHurt(c, s, t, traits))).map((s) => fb[s]).filter(Number.isFinite);
  if (prices.length === 0) return null;
  const price = Math.min(...prices);
  const start = Number(m["params"]?.["start.salvage"] ?? m["params"]?.["start.currency"] ?? 0);
  if (start >= price) return 0;
  const def = Number(c.nodes[PILE]?.stock ?? 0), rate = Number((c.nodes[PILE] as Json | undefined)?.["rate"] ?? 0);
  const piles = (m["entities"] as Json[]).filter((e) => e["type"] === PILE).reduce((a, e) => a + Number(e["stock"] ?? def), 0);
  if (rate <= 0 || start + piles < price) return null;
  return Math.ceil((price - start) / rate);
}

/** The "later" lever applied to the opening: wave 0 (and every later wave, by the same shift) starts at max(now + RULE1.laterStartS, the time the
 * stand-in affords its first required purchase + COUNTER_PAD_MARGIN_S). laterStartS is the minimum shift and the fallback when income cannot be computed. */
export function leverOpeningLater(m: Json, c: Content): string | null {
  const ws = m["waves"] as Json[];
  if (ws.length === 0) return null;
  const t0 = Number(ws[0]!["t"] ?? 0), afford = openingAfford(m, c);
  const t1 = afford === null ? t0 + RULE1.laterStartS : Math.max(t0 + RULE1.laterStartS, afford + COUNTER_PAD_MARGIN_S);
  const d = Math.ceil(t1 - t0);
  for (const w of ws) w["t"] = Number(w["t"] ?? 0) + d;
  return `later (opening): waves 0+ start ${d} s later (wave 0 at ${t0 + d} s; first purchase affordable at ${afford === null ? "unknown, fallback" : `${afford} s`})`;
}

export interface Rule1Opening {
  /** The cap: holdMargin (0.8) x the full bot's hold on the opening (multiple of the base wave). */
  cap: number;
  /** Per mode: the largest ladder size <= cap where the mode's stand-in meets its floor (Pilot >= Cadet, Captain >= Pilot). */
  sizes: Partial<Record<ModeName, number>>;
  floors: Partial<Record<ModeName, Rule1Floor>>;
  /** Seconds the opening (and every later wave) was moved later; 0 = not moved. */
  delay: number;
  flags: string[];
  /** Set when the weak stand-in still loses the opening at the lowest size after the delay: the slot goes to the pool. */
  pool: string | null;
  manifest: Json;
}

/**
 * Rule 1 for the opening (wave 0): a scored-for-floors wave, never used for separation (no counter requirement, no ladder bots). Size per mode =
 * min(cap, the largest ladder size where the mode's stand-in meets its floor: Cadet weak 30/30, Pilot average 27/30, Captain human 24/30). If the
 * weak stand-in fails at the lowest size, the opening starts later (leverOpeningLater) and is measured once more; still failing: pool.
 */
export function openingFloor(m0: Json, c: Content, play: R1Play, o: { cap: number; pin?: number; levers?: boolean; log?: (s: string) => void }): Rule1Opening {
  const m = r1clone(m0);
  const w = (m["waves"] as Json[])[0]!;
  const base = { ...(w["counts"] as Record<string, number>) }, gap = Number(w["gap"] ?? 0), dens = { ...w }; // S8: dens = the density at the start (rate or gap)
  const log = o.log ?? (() => {});
  const sized = (s: number, mode: ModeName): Json => {
    const x = applyModeOverlay(cutToWave(m, 0), mode);
    (x["waves"] as Json[])[0]!["counts"] = scaleShaped(base, s, c, o.pin);
    return x;
  };
  const fits = (s: number): boolean => spawnSecondsOf(dens, scaleShaped(base, s, c, o.pin)) <= RULE1.spawnSecondsMax;
  const cands = [...new Set([...RULE1.ladder.filter((s) => s <= o.cap + 1e-9), ...(o.cap > 0 ? [o.cap] : [])])].filter(fits).sort((a, b) => b - a);
  const memo = new Map<string, FloorRun>();
  const floorAt = (mode: ModeName, s: number, full = false): FloorRun => {
    const key = `${mode}@${s}${full ? "!" : ""}`;
    if (!memo.has(key)) memo.set(key, standInFloor(play, sized(s, mode), mode, 0, s, full, log));
    return memo.get(key)!;
  };
  const largest = (mode: ModeName, min = 0): FloorRun | null => { for (const s of cands) { if (s < min - 1e-9) break; const f = floorAt(mode, s); if (f.ok) return f; } return null; };
  const out: Rule1Opening = { cap: o.cap, sizes: {}, floors: {}, delay: 0, flags: [], pool: null, manifest: m };
  const cadet = largest("cadet");
  if (!cadet) {
    const lowest = cands[cands.length - 1];
    const low = lowest === undefined ? null : floorAt("cadet", lowest, true);
    const why = low ? `at the lowest size ${lowest} the weak stand-in won ${low.wins}/${low.runs}: ${lossReason(low.losses, 0)}` : `no ladder size <= the cap ${o.cap} fits the ${RULE1.spawnSecondsMax} s spawn bound`;
    log(`w0 opening Cadet diagnostic: ${why}`);
    if (o.levers !== false && low) {
      const m2 = r1clone(m0);
      const note = leverOpeningLater(m2, c);
      if (note !== null) {
        log(`w0 opening: try lever ${note}`);
        let notes = note, r = openingFloor(m2, c, play, { ...o, levers: false });
        // the afford time is an optimistic lower bound (no travel): a stand-in still failing adds laterStartS per step, re-measured, bounded
        for (let i = 1; r.pool !== null && i <= RULE1.openingLaterSteps; i++) {
          const wsx = m2["waves"] as Json[];
          for (const w of wsx) w["t"] = Number(w["t"] ?? 0) + RULE1.laterStartS;
          const step = `later step ${i}: +${RULE1.laterStartS} s (wave 0 at ${Number(wsx[0]!["t"])} s)`;
          log(`w0 opening: shortfall after ${notes}: ${r.pool}; ${step}`);
          notes += `; ${step}`;
          r = openingFloor(m2, c, play, { ...o, levers: false });
        }
        r.delay = Number((m2["waves"] as Json[])[0]!["t"]) - Number((m0["waves"] as Json[])[0]!["t"]);
        r.flags.unshift(`lever ${note}${notes.length > note.length ? notes.slice(note.length) : ""}`);
        if (r.pool === null) return r;
        return { ...r, pool: `${r.pool} (after lever ${notes})` };
      }
    }
    out.pool = `opening: the weak stand-in clears 30/30 at no size <= the cap ${o.cap} (0.8 x full hold); ${why}`;
    return out;
  }
  out.sizes.cadet = cadet.size; out.floors.cadet = cadet;
  const pilot = largest("pilot", cadet.size);
  if (pilot) { out.sizes.pilot = pilot.size; out.floors.pilot = pilot; }
  else { out.sizes.pilot = cadet.size; out.flags.push(`opening Pilot: the average stand-in clears ${RULE1.floors.pilot}/30 at no size from ${cadet.size} to the cap; Pilot takes the Cadet size`); }
  const captain = largest("captain", out.sizes.pilot);
  if (captain) { out.sizes.captain = captain.size; out.floors.captain = captain; }
  else { out.sizes.captain = out.sizes.pilot; out.flags.push(`opening Captain: the human stand-in clears ${RULE1.floors.captain}/30 at no size from ${out.sizes.pilot} to the cap; Captain takes the Pilot size`); }
  log(`w0 opening: cap ${o.cap}; sizes ${Object.entries(out.sizes).map(([md, x]) => `${md} ${x}`).join(", ")}`);
  return out;
}

/** Saturation lever (b) "denser": wave k's gap shortens so the largest ladder extension size fits the spawn bound (gap = spawnSecondsMax / its
 * attackers, never below GEN.defendWaves.minGap, the floor shapeWaves uses). Only when the ladder stopped on the spawn bound (`spawnBound` set): the re-run ladder then climbs until the
 * peak-live cap (checked on every extension size) stops it. Null when the gap cannot shorten. */
export function leverDenser(m: Json, k: number, c: Content, spawnBound: number | undefined, pin?: number): string | null {
  if (spawnBound === undefined) return null;
  const w = (m["waves"] as Json[])[k]!;
  const gap = Number(w["gap"] ?? 0);
  const top = Math.max(spawnBound, ...RULE1.ladderExtend);
  const n = Object.values(scaleShaped(w["counts"] as Record<string, number>, top, c, pin)).reduce((a, x) => a + x, 0);
  if (w["rate"] !== undefined) {
    // S8 rate wave: the lowest rate (to 1/1000) whose schedule, ramp included, fits the top size in the spawn bound; at most 1 / minGap and the mode cap
    const r0 = Number(w["rate"]), counts = scaleShaped(w["counts"] as Record<string, number>, top, c, pin);
    const hiQ = Math.floor(Math.min(rateCap(m, k), 1 / GEN.defendWaves.minGap) * 1000), fitsAt = (q: number) => spawnSecondsOf({ ...w, rate: q / 1000 }, counts) <= RULE1.spawnSecondsMax;
    let lo = Math.round(r0 * 1000), hi = hiQ;
    if (fitsAt(lo) || lo >= hi) return null;
    if (fitsAt(hi)) { while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (fitsAt(mid)) hi = mid; else lo = mid; } }
    w["rate"] = hi / 1000;
    return `denser: wave ${k} rate ${r0} -> ${hi / 1000} /s (size ${top}, ${n} attackers, ${fitsAt(hi) ? "fits" : "the closest to"} the ${RULE1.spawnSecondsMax} s spawn bound; peak live <= ${RULE1.peakLive})`;
  }
  const g = Math.max(GEN.defendWaves.minGap, Math.floor((RULE1.spawnSecondsMax / Math.max(1, n)) * 1000) / 1000);
  if (!(g < gap - 1e-9)) return null;
  w["gap"] = g;
  return `denser: wave ${k} gap ${gap} -> ${g} s (size ${top} fits the ${RULE1.spawnSecondsMax} s spawn bound; peak live <= ${RULE1.peakLive})`;
}

function applyLever(m: Json, k: number, c: Content, counter: ModelStrategy, lever: "stock" | "composition" | "later" | "denser", laterFrom = k, spawnBound?: number, pin?: number): string | null {
  return lever === "stock" ? leverStock(m, k, c, counter) : lever === "later" ? leverLater(m, laterFrom) : lever === "denser" ? leverDenser(m, k, c, spawnBound, pin) : leverComposition(m, k, c);
}

/** Rule C: the loss reason of a stand-in's floor runs (one line, for the pool text and the log). */
export function lossReason(losses: readonly { seed: number; death: number; over: boolean; goalUnmet: boolean }[], k: number): string {
  if (losses.length === 0) return "no loss";
  const seeds = (xs: typeof losses) => (xs.length > 5 ? `${xs.length} seeds (${xs.slice(0, 5).map((l) => l.seed).join(",")},...)` : `seed ${xs.map((l) => l.seed).join(",")}`);
  const over = losses.filter((l) => l.over), goal = losses.filter((l) => !l.over && l.goalUnmet);
  const early = losses.filter((l) => !l.over && !l.goalUnmet && l.death >= 0 && l.death < k), atK = losses.filter((l) => !l.over && !l.goalUnmet && l.death === k);
  const other = losses.filter((l) => !l.over && !l.goalUnmet && (l.death < 0 || l.death > k));
  const parts: string[] = [];
  if (early.length) parts.push(`lost an earlier wave (${[...new Set(early.map((l) => l.death))].sort((a, b) => a - b).map((d) => `wave ${d}`).join(", ")}) on ${seeds(early)}: a bot or level defect, not the size`);
  if (atK.length) parts.push(`lost the measured wave ${k} on ${seeds(atK)} even at the lowest size: a bot or level defect, not the size`);
  if (goal.length) parts.push(`cleared every wave but missed the goal on ${seeds(goal)}`);
  if (over.length) parts.push(`over the peak-live bound on ${seeds(over)}`);
  if (other.length) parts.push(`lost (no wave of death recorded) on ${seeds(other)}`);
  return parts.join("; ");
}

/** Counter units of `counter` a run owned when wave k arrived (towers standing; drone bays bought before wave k). */
export function countersAt(d: DefendRecord | undefined, counter: ModelStrategy, k: number): number {
  if (!d) return 0;
  return counter === "turrets_first" ? Number(d.towers[k] ?? 0) : d.buys.filter((b) => b.endsWith(counter === "guards_first" ? ":guard" : ":drone") && Number(b.split(":")[0]) < k).length;
}

/** The first hard-counter wave (raider or mite, k >= 1; wave 0 is the opening), or -1. */
export function firstCounterWave(m: Json): number {
  const ws = m["waves"] as Json[];
  for (let k = 1; k < ws.length; k++) if (ladderBots(String(ws[k]!["shape"] ?? shapeOfCounts(ws[k]!["counts"])))) return k;
  return -1;
}

/** Opens every pad of the wave's counter that unlocks by wave k at level start (the first hard-counter wave has no earlier wave to unlock them). */
function openFirstWavePads(m: Json, k: number, counter: ModelStrategy): string[] {
  const opened: string[] = [];
  for (const e of m["entities"] as Json[]) {
    if (!counterPadOf(counter)(e) || !e["requires"]?.["wave"] || unlockWave(e) > k) continue;
    delete e["requires"]["wave"];
    if (Object.keys(e["requires"]).length === 0) delete e["requires"];
    opened.push(String(e["id"]));
  }
  return opened;
}

/**
 * Rule 1 (floor-first, separation checked) for one scored hard-counter wave k (raider or mite wave). Earlier waves are as the level file has them
 * (the real history; each stand-in plays its own mode's overlay of them). Returns the per-mode sizes (multiples of the wave's base counts),
 * the floors measured, the levers used and the flags. Never weakens a counter, never touches unit stats, never raises Cadet or Pilot to fill a gap.
 */
export function floorFirst(m0: Json, k: number, c: Content, play: R1Play, o: { pin?: number; levers?: boolean; log?: (s: string) => void } = {}): Rule1Wave {
  const m = r1clone(m0);
  const w = (m["waves"] as Json[])[k]!;
  const shape = String(w["shape"] ?? shapeOfCounts(w["counts"]));
  const lb0 = ladderBots(shape);
  if (!lb0) throw new Error(`floorFirst: wave ${k} (${shape}) is not a hard-counter wave`);
  let lb = lb0;
  // item 7: the first hard-counter wave's counter pads open at level start, before the ladder measures anything
  const first = firstCounterWave(m) === k;
  const openedEarly = first ? openFirstWavePads(m, k, lb.counter) : [];
  const base = { ...(w["counts"] as Record<string, number>) }, gap = Number(w["gap"] ?? 0), dens = { ...w }; // S8: dens = the density at the start (rate or gap)
  const log = o.log ?? (() => {});
  const sized = (s: number, mode?: ModeName): Json => {
    let x = cutToWave(m, k);
    if (mode) x = applyModeOverlay(x, mode);
    else delete x["modes"];
    (x["waves"] as Json[])[k]!["counts"] = scaleShaped(base, s, c, o.pin);
    return x;
  };
  const fits = (s: number): boolean => spawnSecondsOf(dens, scaleShaped(base, s, c, o.pin)) <= RULE1.spawnSecondsMax;
  // ladder: memoised wins per bot and size over the paired seeds, stopping as soon as the share is decided
  const memo = new Map<string, R1Run>();
  const run = (bot: string, s: number, sd: number): R1Run => {
    const key = `${bot}@${s}#${sd}`;
    if (!memo.has(key)) memo.set(key, play(sized(s), bot, sd, `r1-ladder-w${k}`));
    return memo.get(key)!;
  };
  const once = (bot: string, s: number, sd: number): boolean => run(bot, s, sd).won;
  const need = Math.ceil(RULE1.holdShare * RULE1.ladderSeeds - 1e-9);
  const holdsAt = (bot: string, s: number): boolean => {
    let won = 0, lost = 0;
    for (let sd = 1; sd <= RULE1.ladderSeeds; sd++) { if (once(bot, s, sd)) won++; else lost++; if (won >= need || lost > RULE1.ladderSeeds - need) break; }
    return won >= need;
  };
  const sepAt = (s: number): boolean => {
    let lost = 0, won = 0;
    for (let sd = 1; sd <= RULE1.ladderSeeds; sd++) { if (once(lb.without, s, sd)) won++; else lost++; if (lost >= RULE1.sepLosses || won > RULE1.ladderSeeds - RULE1.sepLosses) break; }
    return lost >= RULE1.sepLosses;
  };
  const grid = RULE1.ladder.filter(fits);
  const holdOf = (bot: string): { hold: number; hi: boolean } => {
    let h = 0;
    for (const s of grid) { if (holdsAt(bot, s)) h = s; else return { hold: h, hi: false }; }
    return { hold: h, hi: grid.length > 0 };
  };
  let holds: Rule1Wave["holds"] = {};
  const measureHolds = (): void => { holds = {}; for (const b of [lb.counter, ...lb.others]) holds[b] = holdOf(b); };
  measureHolds();
  // rule A (panel 2026-12-04 raider counter): the counter is the unit class whose ladder bot holds the most (ties keep the fixed mapping); the "without"
  // and other bots follow the re-mapped counter (any not yet measured are measured now)
  let remapNote: string | null = null;
  const mc = measuredCounter(shape, holds);
  if (mc && mc !== lb.counter) {
    const from = lb.counter;
    lb = ladderBots(shape, mc)!;
    for (const b of [lb.counter, ...lb.others]) holds[b] ??= holdOf(b);
    remapNote = `counter re-mapped: ${from} holds ${holds[from]?.hold ?? 0}, ${mc} holds ${holds[mc]!.hold} (rule A: the measured counter; ${from} stays the claim only as the tie-break)`;
    log(`w${k} ${remapNote}`);
  }
  const otherHold = (): number => Math.max(...lb.others.map((b) => holds[b]!.hold));
  // panel 2026-12-04 ladder gap item 1: S_sep = the smallest grid size >= 1.25 x H_other (and <= the counter's top) where the counter-less bot loses
  const findSep = (): number | null => {
    const hc = holds[lb.counter]!, ctr = hc.hi ? Infinity : hc.hold / RULE1.separation;
    return grid.find((s) => s >= RULE1.separation * otherHold() - 1e-9 && s <= ctr + 1e-9 && sepAt(s)) ?? null;
  };
  // saturated = the counter holds the ladder top and no size separates (after the extension below): the ladder cannot judge
  const isSaturated = (): boolean => grid.length > 0 && holds[lb.counter]!.hi && findSep() === null;
  const extended: number[] = [];
  let extStop = "", spawnBound: number | undefined;
  if (isSaturated()) { // the counter holds the top and no S_sep exists: larger sizes are untried, not proven useless
    extStop = "the extension sizes ran out";
    // extend the ladder above its top while the spawn bound and the live cap allow (the counter bot's first-seed run must stay within the cap)
    for (const s of RULE1.ladderExtend) {
      if (s <= grid[grid.length - 1]!) continue;
      if (!fits(s)) { extStop = `${s} is over the ${RULE1.spawnSecondsMax} s spawn bound`; spawnBound = s; break; }
      if (run(lb.counter, s, 1).peakLive > RULE1.peakLive) { extStop = `${s} is over the ${RULE1.peakLive} live cap`; break; }
      grid.push(s); extended.push(s);
      measureHolds();
      if (findSep() !== null) break; // re-test S_sep after each pushed size; stop at the first separation
    }
  }
  const saturated = isSaturated();
  const H_ctr = holds[lb.counter]!.hold, ctrTop = holds[lb.counter]!.hi ? Infinity : H_ctr / RULE1.separation;
  const H_other = otherHold();
  const S_sep = saturated ? null : findSep();
  log(`w${k} ladder: ${Object.entries(holds).map(([b, h]) => `${b} ${h.hi ? ">=" : ""}${h.hold}`).join(", ")}; H_ctr ${H_ctr} H_other ${H_other} S_sep ${S_sep ?? "none"}${extended.length ? `; extended ${extended.join(", ")}` : ""}${saturated ? "; SATURATED" : ""}`);
  // panel 2026-12-05 drone wave: the counter is a claim the ladder must validate. A counter bot that holds less than the best other bot (or nothing) cannot be separated
  // by size, and no lever (stock, denser, composition) fixes a bot: pool with its own reason instead of the generic "not separated".
  if (H_ctr === 0 || H_ctr < H_other) {
    const why = `counter bot fails: fix the bot (${lb.counter} holds ${H_ctr}, the best other bot holds ${H_other}; ladder ${Object.entries(holds).map(([b, h]) => `${b} ${h.hi ? ">=" : ""}${h.hold}`).join(", ")})`;
    log(`w${k} POOL: ${why}`);
    return { k, shape, counter: lb.counter, holds, H_ctr, H_other, S_sep: null, sizes: {}, floors: {}, base, tries: [], levers: [], flags: [why], veteranTrial: false, pool: why, pads: null, manifest: m };
  }
  // item 7, the counter-pad rule (binding): N = the counters the ladder counter bot owned at wave arrival when it held S_sep (most over the ladder
  // seeds), capped by the counter pads the map offers by wave k; then the prep lever (leverPrep) opens those pads and shifts wave k so the stand-ins
  // can afford GOAL_GUARDS guards + N counters COUNTER_PAD_MARGIN_S before it. Runs before the floors, so the floors are measured on the shifted level.
  const padsOffered = (m["entities"] as Json[]).filter((e) => counterPadOf(lb.counter)(e) && unlockWave(e) <= k).length;
  let nSep = 0;
  if (S_sep !== null) for (let sd = 1; sd <= RULE1.ladderSeeds; sd++) { const r0 = run(lb.counter, S_sep, sd); nSep = Math.max(nSep, r0.countersBy?.[lb.counter] ?? r0.counters ?? 0); }
  // the stand-ins' counter target is a tower / drone count; a guards counter (rule A re-map) has none
  const standTarget = lb.counter === "guards_first" ? undefined : nSep;
  const N = Math.min(nSep, padsOffered);
  const prep = leverPrep(m, k, c, N);
  const pads = prep.row ? { ...prep.row, opened: [...new Set([...openedEarly, ...prep.row.opened])] } : null;
  const prepNote = openedEarly.length && !prep.note ? `prep: counter pads ${openedEarly.join(", ")} open at level start (N ${N})` : openedEarly.length ? `${prep.note}; counter pads ${openedEarly.join(", ")} open at level start` : prep.note;
  if (prepNote) log(`w${k} ${prepNote}`);
  // floors: the stand-in on its mode's level, seeds 1..30, stopping once the floor is reached or out of reach; a run over the peak-live allowance fails it
  const floorRuns = new Map<string, FloorRun>();
  const floorAt = (mode: ModeName, s: number, full = false): FloorRun => {
    const key = `${mode}@${s}${full ? "!" : ""}`;
    if (!floorRuns.has(key)) floorRuns.set(key, standInFloor(play, sized(s, mode), mode, k, s, full, log, standTarget));
    return floorRuns.get(key)!;
  };
  const between = (lo: number, hi: number): number[] => [...new Set([...grid.filter((s) => s >= lo - 1e-9 && s <= hi + 1e-9), ...(fits(hi) ? [hi] : [])])].sort((a, b) => b - a);
  const largest = (mode: ModeName, lo: number, hi: number): Rule1Floor | null => {
    for (const s of between(lo, hi)) { const f = floorAt(mode, s); if (f.ok) return f; }
    return null;
  };
  const out: Rule1Wave = { k, shape, counter: lb.counter, holds, H_ctr, H_other, S_sep, sizes: {}, floors: {}, base, tries: [], levers: pads?.shifted ? ["prep"] : [], flags: [...(remapNote ? [remapNote] : []), ...(prepNote ? [prepNote] : [])], veteranTrial: false, pool: null, pads, manifest: m,
    ...(saturated ? { saturated } : {}), ...(extended.length ? { extended } : {}), ...(spawnBound !== undefined ? { spawnBound } : {}) };
  if (pads && !pads.ok) {
    out.pool = `counter pads: GOAL_GUARDS guards + ${N} ${lb.counter.split("_")[0]} are never affordable ${COUNTER_PAD_MARGIN_S} s before wave ${k} (afford ${pads.afford})`;
    return out;
  }
  const humanAt = (s: number | null): string => { if (s === null) return "-"; const f = floorAt("captain", s); return `${f.wins}/${f.runs} at ${s}`; };
  let laterFrom = k;
  // the inner failure of the lever that got furthest (one that separates beats one still saturated; ties keep the first): reported instead of a stale saturated line
  let furthest: { lever: Rule1Lever; pool: string; sep: boolean } | null = null;
  const retry = (order: readonly Rule1Lever[], why: string): Rule1Wave | null => {
    if (o.levers === false) return null;
    for (const lever of order) {
      if (lever === "prep") { out.tries.push({ lever, note: `applied at base as the counter-pad shift (${prepNote ?? "nothing to open or shift"})`, H_ctr, H_other, S_sep, captain: null, human: "-" }); continue; }
      const m2 = r1clone(m0);
      const note = applyLever(m2, k, c, lb.counter, lever, laterFrom, spawnBound, o.pin);
      if (note === null) { out.tries.push({ lever, note: "not available on this level", H_ctr, H_other, S_sep, captain: null, human: "-" }); continue; }
      log(`w${k} ${why}: try lever ${note}`);
      const r = floorFirst(m2, k, c, play, { ...o, levers: false });
      out.tries.push(...r.tries.map((t) => ({ ...t, lever, note })));
      if (r.pool !== null) { const sep = r.S_sep !== null; if (!furthest || (sep && !furthest.sep)) furthest = { lever, pool: r.pool, sep }; }
      if (r.pool === null && !r.veteranTrial) return { ...r, tries: out.tries, levers: [...r.levers, lever], flags: [...r.flags, `lever ${note}`] };
    }
    return null;
  };
  const top = grid[grid.length - 1] ?? 0;
  let pressure = false;
  if (saturated) {
    // rule B + per-slot cost cap: a saturated ladder pools fast, before any floor is run; one more ladder with the composition lever first
    out.tries.push({ lever: "base", note: "as generated", H_ctr, H_other, S_sep, captain: null, human: "-" });
    const r = retry(LEVERS_SATURATED, "saturated ladder");
    if (r) return r;
    const fu = furthest as { lever: Rule1Lever; pool: string; sep: boolean } | null;
    if (fu && fu.sep) { out.pool = `after the ${fu.lever} lever the ladder separates but: ${fu.pool}`; return out; }
    // rule B (panel 2026-12-04 raider counter): a raider wave whose measured counter (rule A) and best other bot both hold the top, with the next size over
    // the spawn bound, is an unscored pressure wave too ("raider-saturated"); a raider wave stopped by the live cap, or with the other bots below the top, still pools
    const raiderSat = shape === "raider" && spawnBound !== undefined && H_other >= top - 1e-9 && lb.others.some((b) => holds[b]!.hi);
    if ((shape === "swarm" || raiderSat) && o.levers !== false) {
      // panel 2026-12-05 mite counter, interim rule (b): a swarm tie at the saturated top cannot be judged (the live cap hides any counter difference), so it is an unscored
      // pressure wave sized by the floors path only; warlord waves keep full rule 1 (a tie pools; they never reach floorFirst)
      pressure = true;
      out.flags.push(`${shape}-saturated: ${lb.counter} and the best other bot (H_other ${H_other}) tie at the ladder top ${top}${raiderSat ? ` (${spawnBound} is over the ${RULE1.spawnSecondsMax} s spawn bound)` : ""} after levers ${LEVERS_SATURATED.join(", ")}; unscored pressure wave, sized by the floors only`);
      log(`w${k} ${shape}-saturated: pressure wave, floors only`);
    } else {
    out.pool = `saturated: the counter (${lb.counter}) and the best other bot (H_other ${H_other}) both hold the ladder top ${top}${extended.length ? ` after extending it to ${extended.join(", ")}` : ""}, so no size >= ${RULE1.separation} x H_other exists (no room above: ${extStop}); levers ${LEVERS_SATURATED.join(", ")} tried`;
    return out;
    }
  }
  const bottom = grid[0] ?? 0;
  // Cadet: largest size <= 0.9 x H_other where weak clears 30/30 (hard)
  const cadet = largest("cadet", bottom, RULE1.ceil.cadet * H_other);
  // Pilot: largest size <= 1.0 x H_other where average clears >= 27/30
  const pilot = largest("pilot", bottom, RULE1.ceil.pilot * H_other);
  // Captain: S_floor in [S_sep, max(S_sep, min(1.5 x H_other, H_ctr / 1.25))]; it must separate there too
  let captain: Rule1Floor | null = null;
  if (S_sep !== null) {
    const top = Math.max(S_sep, Math.min(RULE1.ceil.captain * H_other, ctrTop));
    for (const s of between(S_sep, top)) { if (!sepAt(s)) continue; const f = floorAt("captain", s); if (f.ok) { captain = f; break; } }
  }
  out.tries.push({ lever: "base", note: "as generated", H_ctr, H_other, S_sep, captain: captain?.size ?? null, human: humanAt(S_sep) });
  if (!cadet) {
    // rule C: before any Cadet pool, read the loss log at the lowest ladder size (all 30 seeds): a loss there is not a sizing problem
    const low = floorAt("cadet", bottom, true);
    const why = low.ok ? `the weak stand-in clears 30/30 at the lowest size ${bottom}, above 0.9 x H_other` : `at the lowest size ${bottom} the weak stand-in won ${low.wins}/${low.runs}: ${lossReason(low.losses, k)}`;
    out.cadetLoss = why;
    log(`w${k} Cadet diagnostic: ${why}`);
    const early = low.losses.filter((l) => !l.over && !l.goalUnmet && l.death >= 0 && l.death <= k).map((l) => l.death);
    laterFrom = early.length ? Math.min(...early) : k;
    const r = retry(LEVERS_CADET, "Cadet below 30/30");
    if (r) return r;
    out.pool = `Cadet: the weak stand-in clears 30/30 at no size <= ${RULE1.ceil.cadet} x H_other (${H_other}), levers ${LEVERS_CADET.join(", ")} tried; ${why}`;
    return out;
  }
  out.sizes.cadet = cadet.size; out.floors.cadet = cadet;
  if (pilot) { out.sizes.pilot = Math.max(pilot.size, cadet.size); out.floors.pilot = pilot; }
  else out.flags.push(`Pilot: the average stand-in clears ${RULE1.floors.pilot}/30 at no size <= H_other; Pilot takes the Cadet size`), out.sizes.pilot = cadet.size;
  if (pressure) {
    // swarm- / raider-saturated: Captain = the largest size <= 1.5 x H_other where the human stand-in clears >= 24/30; else the floor of floors at the lowest size, else pool
    const cap = largest("captain", bottom, RULE1.ceil.captain * H_other);
    if (cap) { out.sizes.captain = cap.size; out.floors.captain = cap; return out; }
    const low = floorAt("captain", bottom, true);
    if (low.wins >= RULE1.floorOfFloors && low.runs === RULE1.floorSeeds) { out.sizes.captain = bottom; out.floors.captain = low; out.veteranTrial = true; out.flags.push(`Captain stand-in below floor: human ${low.wins}/30 at the lowest size ${bottom} (>= ${RULE1.floorOfFloors}/30): ships as Veteran trial`); return out; }
    out.pool = `${shape}-saturated pressure wave: human ${low.wins}/${low.runs} at the lowest size ${bottom} is below the floor of floors ${RULE1.floorOfFloors}/30`;
    return out;
  }
  if (S_sep === null) {
    const r = retry(LEVERS_NO_SEPARATION, "no size separates");
    if (r) return r;
    out.pool = `not separated (ladder not saturated): no ladder size >= ${RULE1.separation} x H_other (${H_other}) and <= H_ctr / ${RULE1.separation} (${H_ctr}) where ${lb.without} loses ${RULE1.sepLosses}/${RULE1.ladderSeeds}; rule 5 is retired, no tied wave ships`;
    return out;
  }
  if (captain) { out.sizes.captain = captain.size; out.floors.captain = captain; return out; }
  // conflict: S_floor < S_sep
  const r = retry(LEVERS_CONFLICT, "S_floor < S_sep");
  if (r) return r;
  const atSep = floorAt("captain", S_sep, true);
  if (atSep.wins >= RULE1.floorOfFloors && atSep.runs === RULE1.floorSeeds) {
    out.sizes.captain = S_sep; out.floors.captain = atSep; out.veteranTrial = true;
    out.flags.push(`Captain stand-in below floor: human ${atSep.wins}/30 at S_sep ${S_sep} (>= ${RULE1.floorOfFloors}/30): ships as Veteran trial`);
    return out;
  }
  // rule C (panel 2026-12-04 raider counter): S_sep proves identity only, it is not the Captain size. Below the floor of floors at S_sep (after the levers),
  // Captain takes the largest grid size below S_sep (not below Pilot) where the human stand-in meets its floor (24/30); else the largest where it meets the
  // floor of floors (Veteran trial); pool only if no size does. Cadet and Pilot are unchanged.
  const below = grid.filter((s) => s < S_sep - 1e-9 && s >= (out.sizes.pilot ?? bottom) - 1e-9).sort((a, b) => b - a);
  for (const s of below) { const f = floorAt("captain", s); if (f.ok) { out.sizes.captain = s; out.floors.captain = f; out.flags.push(`Captain below S_sep (rule C): human ${atSep.wins}/30 at S_sep ${S_sep}; Captain at ${s}, human ${f.wins}/30; identity proven at S_sep only`); log(`w${k} Captain below S_sep: ${s}`); return out; } }
  for (const s of below) {
    const f = floorAt("captain", s, true);
    if (f.wins >= RULE1.floorOfFloors && f.runs === RULE1.floorSeeds) {
      out.sizes.captain = s; out.floors.captain = f; out.veteranTrial = true;
      out.flags.push(`Captain below S_sep (rule C): human ${atSep.wins}/30 at S_sep ${S_sep}; Captain at ${s}, human ${f.wins}/30 (>= ${RULE1.floorOfFloors}/30): ships as Veteran trial`);
      log(`w${k} Captain below S_sep: ${s} (Veteran trial)`);
      return out;
    }
  }
  out.pool = `Captain: human ${atSep.wins}/${atSep.runs} at S_sep ${S_sep} is below the floor of floors ${RULE1.floorOfFloors}/30 after levers ${LEVERS_CONFLICT.join(", ")}, and at no size from ${out.sizes.pilot ?? bottom} below S_sep`;
  return out;
}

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
    // salvage over time: piles at the start; each earlier wave's drops once it has spawned (t + attackers x gap)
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

/** Measurement only since panel 2026-12-04 item 7 (the rule's N now comes from the counter bot at S_sep, floorFirst): per hard-counter wave k, the counter units the full-kit ladder bot owns when wave k arrives (towers standing; drone
 * bays bought), most over the ladder seeds, measured on the level cut to wave k with every counter pad open from the start. */
export function fullKitCounters(m: Json, c: Content, onRun?: (k: number, seed: number, won: boolean, t: number, d?: DefendRecord) => void, tail = 900): Record<number, number> {
  const ws = m["waves"] as Json[];
  const need: Record<number, number> = {};
  for (let k = 1; k < ws.length; k++) {
    const lb = ladderBots(String(ws[k]!["shape"] ?? shapeOfCounts(ws[k]!["counts"])));
    if (!lb) continue;
    const x = cutToWave(m, k);
    delete x["modes"];
    for (const e of x["entities"] as Json[]) if (counterPadOf(lb.counter)(e) && e["requires"]) { delete e["requires"]["wave"]; if (Object.keys(e["requires"]).length === 0) delete e["requires"]; }
    const lastT = Math.max(0, ...(x["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));
    let most = 0;
    for (let sd = 1; sd <= RULE1.ladderSeeds; sd++) {
      const t = Date.now(), y = playBot(x, FULL_BOT, sd, { maxTicks: Math.round((lastT + tail) * TPS), content: c });
      onRun?.(k, sd, y.won, t, y.defend);
      const d = y.defend;
      most = Math.max(most, countersAt(d, lb.counter, k));
    }
    need[k] = most;
  }
  return need;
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

/** The build-log summary of a rule-1 tune (per slot): per scored wave the holds, H_ctr / H_other / S_sep, sizes per mode, floors, levers, flags;
 * the counter-pad rows; the whole-level mode check with a 95% Wilson interval and the seeds. */
export interface DefendTuneReport {
  pool: string | null; warnings: string[]; levelRules: string[];
  waves: { k: number; shape: string; H_ctr: number; H_other: number; S_sep: number | null; holds: Record<string, string>; sizes: Partial<Record<ModeName, number>>;
    floors: Partial<Record<ModeName, string>>; levers: string[]; tries: Rule1Try[]; flags: string[]; veteranTrial: boolean; pool: string | null }[];
  counterPads: CounterPadRow[];
  /** Item 7: the first hard-counter wave's start, afford time and N (null when the level has none). */
  firstWave: { k: number; t: number; afford: number; need: number; shifted: number; opened: string[]; ok: boolean } | null;
  modes: { mode: ModeName; bot: string; wins: number; runs: number; ci95: [number, number]; seeds: string; pass: boolean }[];
}
export function defendReport(r: TuneResult): DefendTuneReport {
  const ci = (k: number, n: number): [number, number] => wilson(k, n, 1.96).map((x) => Math.round(x * 1000) / 1000) as [number, number];
  return {
    pool: r.pool ?? null, warnings: r.warnings, levelRules: r.levelRules ?? [],
    waves: (r.rule1 ?? []).map((w) => ({ k: w.k, shape: w.shape, H_ctr: w.H_ctr, H_other: w.H_other, S_sep: w.S_sep,
      holds: Object.fromEntries(Object.entries(w.holds).map(([b, h]) => [b, `${h.hi ? ">=" : ""}${h.hold}`])), sizes: w.sizes,
      floors: Object.fromEntries(Object.entries(w.floors).map(([md, f]) => [md, `${f!.wins}/${f!.runs} at ${f!.size} (${f!.seeds})`])),
      levers: w.levers, tries: w.tries, flags: w.flags, veteranTrial: w.veteranTrial, pool: w.pool })),
    counterPads: r.counterPads?.applied ?? [],
    firstWave: ((f) => (f ? { k: f.k, t: f.t, afford: f.afford, need: f.need, shifted: f.shifted, opened: f.opened, ok: f.ok } : null))((r.counterPads?.applied ?? []).find((x) => x.first)),
    modes: (r.modes ?? []).map((x) => ({ mode: x.mode, bot: x.bot, wins: x.wins, runs: x.runs, ci95: ci(x.wins, x.runs), seeds: `1-${x.runs}`, pass: x.pass })),
  };
}

/** Per-wave markdown table (every wave; unscored ones marked), then the verdict line. */
export function tuneTable(r: TuneResult): string {
  const ss = Object.keys(r.waves[0]?.holds ?? {});
  const fmt = (h: Hold): string => (h.censored === "lo" ? "<" : h.censored === "hi" ? ">=" : "") + h.hold.toFixed(2);
  const lines = [`| wave | shape | ${ss.map((s) => s.split("_")[0]).join(" | ")} | best | ratio | full | scored | final |`, `|---|---|${ss.map(() => "---").join("|")}|---|---|---|---|---|`];
  for (const w of r.waves) {
    if (Object.keys(w.holds).length === 0) { lines.push(`| ${w.k} | ${w.shape ?? "-"} | ${ss.map(() => "-").join(" | ")} | - | - | - | no | fixed |`); continue; }
    const hs = ss.map((s) => w.holds[s]!.hold), top = Math.max(...hs), bot = Math.min(...hs);
    const tops = ss.filter((s) => w.holds[s]!.hold >= top - 1e-6);
    lines.push(`| ${w.k} | ${w.shape ?? "-"} | ${ss.map((s) => fmt(w.holds[s]!)).join(" | ")} | ${tops.length === 1 ? tops[0]!.split("_")[0] : "tie"} | ${bot > 0 ? (top / bot).toFixed(2) : "inf"} | ${w.full ? fmt(w.full) : "-"} | ${w.scored ? "yes" : "no"} | ${w.final.toFixed(2)} |`);
  }
  return `${lines.join("\n")}\n\n${r.verdict.verdict}`;
}

// ---- Rule A (panel 2026-12-04 build failures): one authority per quantity ----

/** Who rejected a slot: no feasible candidate, the D gate (before tuning for non-defend slots, after tuning for defend slots) or the rule 1 pool. */
export type SlotAuthority = "feasibility" | "D gate (pre-tune)" | "rule 1 pool" | "D gate (post-tune)";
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
