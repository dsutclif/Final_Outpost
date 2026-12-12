import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HUMAN, LADDER, playBot } from "../packages/bots/src/index.js";
import { loopOverCap } from "../packages/generator/src/loops.js";

// The ladder replay of one level, shared by `pnpm levels:check` (tools/regress-levels.ts) and the check block of
// `pnpm levels:eval` (tools/eval-lib.ts, outpost-ops#96). One definition, so the two never disagree.

export const HS = (JSON.parse(readFileSync(join(resolve(dirname(fileURLToPath(import.meta.url)), ".."), "packages/generator/data/generator.json"), "utf8")) as { humanStars: { seeds: number; minEarned: number; regressTolerance: number } }).humanStars;

export interface HumanRow {
  /** Mean stars over HS.seeds, and the mean recorded at generation (null before the human-view rule). */
  mean: number;
  recorded: number | null;
  /** Seeds that earned each star objective, in manifest order after the goal. */
  earned: { kind: string; n: number }[];
  three: number;
  /** Why the level misses the human bar ("" when it meets it). */
  miss: string;
}
export interface Row { id: string; family: string; feasible: boolean; refMinMargin: number; stalls: string[]; wins: Record<string, number>; stars: Record<string, number>; goodThree: number; loopBad: string[]; human: HumanRow; seconds: number }

export function humanRung(m: unknown): HumanRow {
  const rs = Array.from({ length: HS.seeds }, (_, i) => playBot(m, HUMAN, i + 1));
  const objs = (m as { objectives?: { kind: string }[] }).objectives ?? [];
  const earned = objs.slice(1).map((o, i) => ({ kind: o.kind, n: rs.filter((r) => r.objectives[i + 1]?.done).length }));
  const mean = rs.reduce((a, r) => a + r.stars, 0) / rs.length;
  const rec = (m as { rating?: { stars?: { human?: number } } }).rating?.stars?.human;
  const recorded = typeof rec === "number" ? rec : null;
  // a full-star run: every star slot of the level (story levels list up to 8 objectives, #123; s1 levels have 3)
  const slots = Math.max(3, objs.length);
  const three = rs.filter((r) => r.stars >= slots).length;
  const miss = [
    ...(recorded !== null && mean < recorded - HS.regressTolerance ? [`human stars ${mean.toFixed(2)} < recorded ${recorded.toFixed(2)}`] : []),
    ...earned.filter((e) => e.n < HS.minEarned).map((e) => `${e.kind} ${e.n}/${HS.seeds}`),
    ...(three === 0 ? ["no three-star seed"] : []),
  ].join(", ");
  return { mean, recorded, earned, three, miss };
}

export function checkManifest(m: { id: string; family?: string }, refSeeds: number, otherSeeds: number): Row {
  const t0 = Date.now();
  const stalls: string[] = [];
  const wins: Record<string, number> = {};
  const stars: Record<string, number> = {};
  let goodThree = 0;
  let feasible = true, refMin = Infinity;
  // outpost-ops#87: levels that carry a recorded loopMax are re-checked against the loop bound (older levels carry none and are skipped)
  const recLoop = (m as { rating?: { loopMax?: number } }).rating?.loopMax;
  const loopBad: string[] = [];
  for (const p of LADDER) {
    const n = p.name === "good" ? refSeeds : otherSeeds;
    let w = 0, st = 0;
    for (let s = 1; s <= n; s++) {
      const r = playBot(m, p, s);
      if (r.won) w++;
      st += r.stars;
      if (p.name === "good" && r.stars === 3) goodThree++;
      if (recLoop !== undefined && p.name === "good" && loopOverCap(r.trace.loopMax, r.trace.loopKey, (m as unknown as { entities: never[] }).entities)) loopBad.push(`${r.trace.loopMax} x ${r.trace.loopKey} (seed ${s})`);
      if (r.stalls > 0) stalls.push(`${p.name}#${s}@${r.stallStates[0]?.tick ?? 0}`);
      if (p.name === "good") { refMin = Math.min(refMin, r.won ? r.margin : -1); if (!r.won || r.margin < 0.2) feasible = false; }
    }
    wins[p.name] = w / n;
    stars[p.name] = st / n;
  }
  const human = humanRung(m);
  return { id: m.id, family: m.family ?? "-", feasible, refMinMargin: refMin, stalls, wins, stars, goodThree: goodThree / refSeeds, loopBad, human, seconds: (Date.now() - t0) / 1000 };
}

/** The pass/fail call for one replayed level, shared by `pnpm levels:check` and its test (outpost-ops#100). */
export function rowVerdict(r: Row, strictStars = false, starsReportOnly = false): { ok: boolean; reasons: string[] } {
  const h = r.human;
  const starFail = !starsReportOnly && h.miss !== "" && (h.recorded !== null || strictStars);
  const reasons = [
    ...(r.feasible ? [] : [`infeasible (reference bot ${r.refMinMargin < 0 ? "does not win every seed" : `margin ${r.refMinMargin.toFixed(2)} under 0.2`})`]),
    ...(r.stalls.length ? [`stalls ${r.stalls.join(",")}`] : []),
    ...(starFail ? [`human stars: ${h.miss}`] : []),
    ...(r.loopBad.length ? [`loop ${r.loopBad.join(",")}`] : []),
  ];
  return { ok: reasons.length === 0, reasons };
}

/** The shipped packs listed in levels/packs/index.json, as folders under levels/packs. */
export function shippedPacks(levelsDir: string): string[] {
  const idx = JSON.parse(readFileSync(join(levelsDir, "packs", "index.json"), "utf8")) as { packs: string[] };
  return idx.packs.map((p) => join(levelsDir, "packs", p));
}
