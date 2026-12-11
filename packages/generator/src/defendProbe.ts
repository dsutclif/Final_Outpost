import { MAX_SPAWN_RATE, rateScaleOf } from "@fo/content";
import { TPS, waveSpawnTicks } from "@fo/sim";

// Wave helpers the rate tuner, the soft-counter check and the S7/S8 tools share: counts and density scaling, the spawn schedule length, the level cut to a wave.
// (The S9a rewrite removed the old whole-level in-order probe and the choice-matters check with it: nothing called them once rule 1 was gone.)
type Json = Record<string, any>;

export const BOSS_ID = "hostile.boss";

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

