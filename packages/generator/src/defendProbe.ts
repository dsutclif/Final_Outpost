import { MAX_SPAWN_RATE, rateScaleOf, type Content } from "@fo/content";
import { repin } from "@fo/rater";
import { playBot, strategyProfile, type Strategy } from "@fo/bots";
import { GAP_STRATEGIES, countsHp, type ModelStrategy } from "@fo/bots";
import { TPS, waveSpawnTicks } from "@fo/sim";

// Defend counters plan, step 0 (outpost-ops#469, B2): the whole-level in-order probe and the choice-matters check.
// The per-wave probe (simBreakFit: survive wave k + 90 s) did not predict the whole level, so this one plays the level in
// order: waves 0..k-1 at their final size, wave k scaled, and a run passes when wave k is cleared with the base alive.
// Waves are sized in order (Doug, 2026-11-28): wave k is fixed before wave k+1 is probed. Waves never overlap (defense.maxLive 1).
type Json = Record<string, any>;

export const BOSS_ID = "hostile.boss";

export interface ProbeOptions {
  /** Multiplier grid on wave k's own counts (geometric, `points` values from lo to hi). Default 0.4..2.5, 6 points. */
  lo?: number;
  hi?: number;
  points?: number;
  /** Paired seeds 1..seeds, the same for every multiplier and strategy. Default 4. */
  seeds?: number;
  strategies?: readonly ModelStrategy[];
  /** The last `last` waves are sized at least (1 + step) x the biggest earlier wave (attacker hp), as the generator escalates. */
  escalate?: { last: number; step: number };
  /** A wave's final size is capped at `holdMargin` x the best strategy's hold (escalation never pushes past it). Default 0.9. */
  holdMargin?: number;
  /** Final size of wave k before the cap and escalation, as a multiplier of its own counts. Default 1 (the manifest's size). */
  sizeFn?: (k: number, holds: Record<string, Hold>) => number;
  /** Seconds after the last wave's scheduled start before a run is stopped and counted lost (the bot's own cap is 120 s,
   *  which cut big waves off before they were cleared or lost). Default 900. */
  tailSeconds?: number;
  /** Scale the wave's spawn gap by 1/m with its counts (a rate wave: its rate x m, capped; S8), so a scaled wave lasts as long and is m x denser (default true).
   *  Counts alone (false) only make the wave longer: each wave spawns at its own fixed rate, and without a clock nothing
   *  breaks (B2 baseline 2026-11-28: Level 15's last wave held at 8x with full base health and no leaks). */
  density?: boolean;
  /** Plays one run: won, and whether it hit the tick cap. Default: the strategy bot (playBot). Tests stub this. */
  playFn?: (m: Json, s: ModelStrategy, seed: number) => boolean | { won: boolean; capped?: boolean };
  /** Called after each wave is fixed (progress for long runs). */
  onWave?: (w: ProbeWave) => void;
}

export interface Hold {
  /** Multiplier of wave k where the isotonic win share crosses 1/2. */
  hold: number;
  /** "lo": even the smallest wave loses half the time (hold = lo); "hi": the largest still holds (hold = hi). */
  censored: "lo" | "hi" | null;
  /** Win share per grid point (raw, before the isotonic fit). */
  shares: number[];
}

export interface ProbeWave {
  k: number;
  holds: Record<string, Hold>;
  /** Runs stopped by the tick cap (counted lost) at this wave, all strategies. */
  capped: number;
  /** Final multiplier of wave k (its counts are fixed at this before wave k+1 is probed). */
  final: number;
  counts: Record<string, number>;
  notes: string[];
}

export interface ProbeResult {
  id: string;
  grid: number[];
  waves: ProbeWave[];
  /** The manifest with every wave at its final size. */
  manifest: Json;
}

export function probeGrid(lo: number, hi: number, points: number): number[] {
  const n = Math.max(2, points);
  return Array.from({ length: n }, (_, i) => lo * Math.pow(hi / lo, i / (n - 1)));
}

/** Where a win share (per grid point) crosses 1/2, after a non-increasing isotonic fit (pool-adjacent violators); log-linear between grid points. */
export function holdFromShares(grid: readonly number[], shares: readonly number[]): Hold {
  const blocks: { v: number; n: number }[] = [];
  for (const v of shares) { blocks.push({ v, n: 1 }); while (blocks.length > 1 && blocks.at(-2)!.v < blocks.at(-1)!.v) { const b = blocks.pop()!, a = blocks.pop()!; blocks.push({ v: (a.v * a.n + b.v * b.n) / (a.n + b.n), n: a.n + b.n }); } }
  const iso = blocks.flatMap((b) => Array(b.n).fill(b.v) as number[]);
  if (iso[0]! < 0.5) return { hold: grid[0]!, censored: "lo", shares: [...shares] };
  const j = iso.findIndex((v) => v < 0.5);
  if (j < 0) return { hold: grid.at(-1)!, censored: "hi", shares: [...shares] };
  const f = (iso[j - 1]! - 0.5) / Math.max(1e-9, iso[j - 1]! - iso[j]!);
  return { hold: Math.exp(Math.log(grid[j - 1]!) + f * Math.log(grid[j]! / grid[j - 1]!)), censored: null, shares: [...shares] };
}

export function scaleWave(counts: Record<string, number>, m: number): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, n] of Object.entries(counts)) if (n > 0) out[id] = id === BOSS_ID ? n : Math.max(1, Math.round(n * m));
  return out;
}

/** A wave's spawn gap (s between attackers) at multiplier m: gap / m, kept at one sim tick or more. */
export function scaleGap(gap: number, m: number): number {
  return Math.max(1 / TPS, Math.round((gap / m) * 1000) / 1000);
}

/** S8: a rate wave's `rate` at multiplier m: rate x m, to 1/1000, at most `cap` (30 = one spawn per tick, less when a mode's rateScale lifts it). */
export function scaleRate(rate: number, m: number, cap = MAX_SPAWN_RATE): number {
  return Math.min(Math.floor(cap * 1000) / 1000, Math.max(0.001, Math.round(rate * m * 1000) / 1000));
}
/** S8: the highest `rate` wave k may carry so rate x rateScale stays within 30 in every mode (checkManifest rejects more). */
export function rateCap(level: Json, k: number): number {
  const modes = Object.values((level["modes"] ?? {}) as Record<string, { rateScale?: number | number[] }>);
  return MAX_SPAWN_RATE / Math.max(1, ...modes.map((o) => rateScaleOf(o, k)));
}
/** S8: a wave's density as the tuner reads it: `rate` on a rate wave, else `gap` (either may be absent). */
export type Density = { rate?: number; gap?: number };
export const densityOf = (w: Json): Density => (w["rate"] !== undefined ? { rate: Number(w["rate"]) } : w["gap"] !== undefined ? { gap: Number(w["gap"]) } : {});
/** S8: write density `d` at multiplier m onto wave `w` (m x denser): a rate wave's `rate` x m (capped), else its `gap` / m. Never writes `gap` onto a rate wave
 * (checkManifest rejects `rate` with `gap`). */
export function scaleDensity(w: Json, d: Density, m: number, cap = MAX_SPAWN_RATE): void {
  if (d.rate !== undefined) w["rate"] = scaleRate(d.rate, m, cap);
  else if (d.gap !== undefined) w["gap"] = scaleGap(d.gap, m);
}
/** S8: seconds from a wave's first spawn to its last for these counts: a rate wave's schedule (the sim's waveSpawnTicks), else attackers x gap (the tuner's old bound). */
export function spawnSecondsOf(w: Json, counts: Record<string, number>): number {
  const n = Object.values(counts).reduce((a, x) => a + x, 0);
  if (w["rate"] === undefined) return n * Number(w["gap"] ?? 0);
  return (waveSpawnTicks({ n, gapTicks: 0, rate: Number(w["rate"]), ramp: w["ramp"], rampFrom: w["rampFrom"] }).at(-1) ?? 0) / TPS;
}

/** The level cut to waves 0..k, won when all k+1 waves are cleared with the base alive (star objectives dropped, so the run ends there). */
export function cutToWave(m: Json, k: number): Json {
  const x = JSON.parse(JSON.stringify(m)) as Json;
  x["waves"] = (x["waves"] as Json[]).slice(0, k + 1);
  x["goal"] = { type: "waves_survived", n: k + 1 };
  delete x["objectives"]; // the goal alone: no star objectives, so the run ends when the goal is done
  return x;
}

/** Whole-level in-order probe (see the file comment). 6 points x 4 seeds x 3 strategies = 72 runs per wave by default. */
export function wholeLevelProbe(manifest: unknown, c: Content, o: ProbeOptions = {}): ProbeResult {
  const ss = o.strategies ?? GAP_STRATEGIES;
  const grid = probeGrid(o.lo ?? 0.4, o.hi ?? 2.5, o.points ?? 6);
  const seeds = Math.max(1, o.seeds ?? 4), margin = o.holdMargin ?? 0.9;
  const esc = o.escalate ?? { last: 2, step: 0.1 };
  const tail = o.tailSeconds ?? 900, density = o.density ?? true;
  const play = o.playFn ?? ((m: Json, s: ModelStrategy, seed: number) => {
    const last = Math.max(0, ...(m["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));
    const r = playBot(m, strategyProfile(s as Strategy), seed, { maxTicks: Math.round((last + tail) * TPS) });
    return { won: r.won, capped: r.reason === "budget" };
  });
  const m = JSON.parse(JSON.stringify(o.playFn ? manifest : repin(manifest))) as Json;
  // waves never overlap: one live wave at a time
  m["params"] = { ...((m["params"] as Json | undefined) ?? {}), "defense.maxLive": 1 };
  const waves = m["waves"] as Json[];
  const out: ProbeWave[] = [];
  let biggestHp = 0;
  for (let k = 0; k < waves.length; k++) {
    const tpl = { ...(waves[k]!["counts"] as Record<string, number>) };
    const d0 = densityOf(waves[k]!), cap0 = rateCap(m, k); // S8: a rate wave scales its rate, others their gap
    const cut = cutToWave(m, k);
    const holds: Record<string, Hold> = {};
    let capped = 0;
    for (const s of ss) {
      const shares = grid.map((g) => {
        const x = JSON.parse(JSON.stringify(cut)) as Json;
        x["waves"][k]["counts"] = scaleWave(tpl, g);
        if (density) scaleDensity(x["waves"][k], d0, g, cap0);
        let w = 0;
        for (let sd = 1; sd <= seeds; sd++) {
          const r = play(x, s, sd), won = typeof r === "boolean" ? r : r.won;
          if (typeof r !== "boolean" && r.capped) capped++;
          if (won) w++;
        }
        return w / seeds;
      });
      holds[s] = holdFromShares(grid, shares);
    }
    const notes: string[] = [];
    const best = Math.max(...Object.values(holds).map((h) => h.hold));
    let final = o.sizeFn ? o.sizeFn(k, holds) : 1;
    const hp1 = countsHp(scaleWave(tpl, 1), c);
    if (k >= waves.length - esc.last && biggestHp > 0 && hp1 > 0) {
      const floor = (biggestHp * (1 + esc.step)) / hp1;
      if (floor > final) { notes.push(`escalate ${final.toFixed(2)} -> ${floor.toFixed(2)}`); final = floor; }
    }
    const cap = best * margin;
    if (final > cap) { notes.push(`capped at ${margin} x best hold: ${final.toFixed(2)} -> ${cap.toFixed(2)}`); final = cap; }
    if (Object.values(holds).every((h) => h.censored === "lo")) notes.push(`noHold: no strategy holds ${grid[0]!.toFixed(2)}x`);
    const counts = scaleWave(tpl, final);
    waves[k]!["counts"] = counts;
    if (density) scaleDensity(waves[k]!, d0, final, cap0);
    biggestHp = Math.max(biggestHp, countsHp(counts, c));
    if (capped) notes.push(`${capped} runs hit the ${tail} s cap (counted lost)`);
    const pw: ProbeWave = { k, holds, capped, final, counts, notes };
    out.push(pw);
    o.onWave?.(pw);
  }
  return { id: String(m["id"] ?? ""), grid, waves: out, manifest: m };
}

export interface ChoiceRules {
  /** best/worst hold >= strongRatio on at least strongShare of the waves... */
  strongRatio: number;
  strongShare: number;
  /** ...and >= minRatio on every wave. */
  minRatio: number;
  /** At least minBests different strategies are best on minBestWaves+ waves each; none is best on more than maxBestShare of the waves. */
  minBests: number;
  minBestWaves: number;
  maxBestShare: number;
}

export const CHOICE_RULES: ChoiceRules = { strongRatio: 1.4, strongShare: 0.7, minRatio: 1.25, minBests: 2, minBestWaves: 2, maxBestShare: 0.6 };

export interface ChoiceRow {
  k: number;
  holds: Record<string, number>;
  /** The strategy with the highest hold; null on a tie at the top. */
  best: string | null;
  worst: string | null;
  ratio: number;
}

export interface ChoiceVerdict {
  pass: boolean;
  rows: ChoiceRow[];
  strongShare: number;
  minRatio: number;
  bestCounts: Record<string, number>;
  /** Failed rules, in words. */
  fails: string[];
  verdict: string;
}

const TIE = 1e-6;

/** Choice-matters check on per-wave holds (strategy -> hold multiplier). Pure. */
export function choiceMatters(holds: readonly Record<string, number>[], rules: ChoiceRules = CHOICE_RULES): ChoiceVerdict {
  const rows: ChoiceRow[] = holds.map((h, k) => {
    const e = Object.entries(h);
    const hi = Math.max(...e.map(([, v]) => v)), lo = Math.min(...e.map(([, v]) => v));
    const tops = e.filter(([, v]) => v >= hi - TIE), bottoms = e.filter(([, v]) => v <= lo + TIE);
    return { k, holds: { ...h }, best: tops.length === 1 ? tops[0]![0] : null, worst: bottoms.length === 1 ? bottoms[0]![0] : null, ratio: lo > 0 ? hi / lo : Infinity };
  });
  const n = rows.length;
  const bestCounts: Record<string, number> = {};
  for (const r of rows) if (r.best) bestCounts[r.best] = (bestCounts[r.best] ?? 0) + 1;
  const strongShare = n ? rows.filter((r) => r.ratio >= rules.strongRatio).length / n : 0;
  const minRatio = n ? Math.min(...rows.map((r) => r.ratio)) : 0;
  const enough = Object.values(bestCounts).filter((v) => v >= rules.minBestWaves).length;
  const topShare = n ? Math.max(0, ...Object.values(bestCounts)) / n : 0;
  const fails: string[] = [];
  if (n === 0) fails.push("no waves");
  if (strongShare < rules.strongShare - 1e-9) fails.push(`ratio >= ${rules.strongRatio} on ${(strongShare * 100).toFixed(0)}% of waves (need ${(rules.strongShare * 100).toFixed(0)}%)`);
  if (minRatio < rules.minRatio) fails.push(`lowest ratio ${minRatio.toFixed(2)} (need ${rules.minRatio} on every wave)`);
  if (enough < rules.minBests) fails.push(`${enough} strateg${enough === 1 ? "y is" : "ies are"} best on ${rules.minBestWaves}+ waves (need ${rules.minBests})`);
  if (topShare > rules.maxBestShare + 1e-9) fails.push(`one strategy is best on ${(topShare * 100).toFixed(0)}% of waves (max ${(rules.maxBestShare * 100).toFixed(0)}%)`);
  const pass = fails.length === 0;
  const bests = Object.entries(bestCounts).map(([s, v]) => `${s.split("_")[0]} ${v}`).join(", ") || "none";
  const verdict = `choice-matters ${pass ? "PASS" : "FAIL"}: ratio >= ${rules.strongRatio} on ${rows.filter((r) => r.ratio >= rules.strongRatio).length}/${n}, lowest ratio ${Number.isFinite(minRatio) ? minRatio.toFixed(2) : "inf"}, best: ${bests}, ties ${rows.filter((r) => !r.best).length}${pass ? "" : ` | ${fails.join("; ")}`}`;
  return { pass, rows, strongShare, minRatio, bestCounts, fails, verdict };
}

/** Per-wave markdown table: hold per strategy (with censoring), best, ratio, then the verdict line. */
export function probeTable(r: ProbeResult, v: ChoiceVerdict = choiceMatters(r.waves.map((w) => Object.fromEntries(Object.entries(w.holds).map(([s, h]) => [s, h.hold]))))): string {
  const ss = Object.keys(r.waves[0]?.holds ?? {});
  const fmt = (h: Hold): string => (h.censored === "lo" ? "<" : h.censored === "hi" ? ">=" : "") + h.hold.toFixed(2);
  const lines = [`| wave | ${ss.map((s) => s.split("_")[0]).join(" | ")} | best | ratio | final | notes |`, `|---|${ss.map(() => "---").join("|")}|---|---|---|---|`];
  for (const w of r.waves) {
    const row = v.rows[w.k]!;
    lines.push(`| ${w.k} | ${ss.map((s) => fmt(w.holds[s]!)).join(" | ")} | ${row.best?.split("_")[0] ?? "tie"} | ${Number.isFinite(row.ratio) ? row.ratio.toFixed(2) : "inf"} | ${w.final.toFixed(2)} | ${w.notes.join("; ")} |`);
  }
  return `${lines.join("\n")}\n\n${v.verdict}`;
}
