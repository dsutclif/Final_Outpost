import { TPS, ticks } from "./fixed.js";

/**
 * Defend rates S8: the one schedule of a wave's spawns. compile (the CompiledWave), stepDefense, stepApproach, the bots' judgment and
 * the generator's calculators all read spawn ticks through here, so there is no second copy of the formula.
 *
 * A wave without `rate` keeps the gap schedule: spawn k at k * gapTicks (the literal old expression, so old replays are unchanged).
 * A wave with `rate` (spawns per second, at most TPS = one per tick): the rate rises linearly from rampFrom * rate at the first spawn to
 * `rate` over `ramp` seconds, then stays flat. Spawn 0 is at the wave start; spawn k is at the first whole tick t where the arrivals
 * summed over ticks 0..t-1 (each tick adds that tick's rate / TPS) reach k. Integer only: rate and rampFrom are read to 1/1000.
 * Ticks strictly increase because a tick adds at most one arrival (rate <= TPS).
 */
export interface WaveSchedule {
  /** Number of spawns. */
  n: number;
  /** Gap in ticks between spawns, read only without `rate`. */
  gapTicks: number;
  rate?: number | undefined;
  ramp?: number | undefined;
  rampFrom?: number | undefined;
}

/** Default start fraction of a ramp (brief S8 decision 2; S9 tunes it). */
export const RAMP_FROM_DEFAULT = 0.25;

/** Spawn tick offsets from the wave start, one per spawn. */
export function waveSpawnTicks(w: WaveSchedule): number[] {
  const out: number[] = [];
  if (w.rate === undefined) {
    for (let k = 0; k < w.n; k++) out.push(k * w.gapTicks);
    return out;
  }
  const rq = Math.round(w.rate * 1000); // millispawns per second
  const fq = Math.round((w.rampFrom ?? RAMP_FROM_DEFAULT) * 1000); // start rate, per mille of rq
  if (!(rq > 0 && rq <= TPS * 1000)) throw new Error(`wave rate ${w.rate} is outside (0, ${TPS}] spawns per second`);
  if (!(fq > 0 && fq <= 1000)) throw new Error(`wave rampFrom ${w.rampFrom} is outside (0, 1]`);
  const T = w.ramp ? ticks(w.ramp) : 0;
  const Tq = Math.max(1, T);
  // Units: one spawn = TPS * 1000 * 1000 * Tq. A tick at level L (0..Tq) adds rq * (fq * Tq + (1000 - fq) * L): at L = Tq that is
  // rq * 1000 * Tq, i.e. rate / TPS spawns. Only the remainder is kept, so the numbers stay below 2 * TPS * 1e6 * Tq.
  const unit = TPS * 1000 * 1000 * Tq;
  let acc = 0;
  let t = 0;
  if (w.n > 0) out.push(0);
  while (out.length < w.n) {
    const level = T === 0 ? Tq : Math.min(t, Tq);
    acc += rq * (fq * Tq + (1000 - fq) * level);
    t++;
    if (acc >= unit) { acc -= unit; out.push(t); }
  }
  return out;
}

/**
 * The spawn order of a rate wave: at spawn k the type with the largest share * (k + 1) - spawnedSoFar, ties to the earlier key in
 * `counts`. No rng; counts come out exact. (A wave without `rate` keeps its blocks by type, in key order.)
 */
export function interleaveTypes(counts: Record<string, number>): string[] {
  const keys = Object.keys(counts);
  const N = keys.reduce((a, h) => a + counts[h]!, 0);
  const done = keys.map(() => 0);
  const out: string[] = [];
  for (let k = 0; k < N; k++) {
    let best = -1, bestD = 0;
    // deficit times N, in integers: counts[h] * (k + 1) - done * N
    keys.forEach((h, i) => {
      const d = counts[h]! * (k + 1) - done[i]! * N;
      if (best < 0 || d > bestD) { best = i; bestD = d; }
    });
    done[best]!++;
    out.push(keys[best]!);
  }
  return out;
}

/** Spawn k's offset from its wave's start, for a compiled wave (rate waves carry the table built once at compile). */
export function spawnOffset(w: { gapTicks: number; offsets?: number[] }, k: number): number {
  return w.offsets ? w.offsets[k]! : k * w.gapTicks;
}
