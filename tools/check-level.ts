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

/** What one bot run contributes to a Row (no timing); small enough to cross a process boundary as JSON. */
export interface SeedTask { rung: string; seed: number }
export interface SeedResult { won: boolean; stars: number; margin: number; stallTick: number | null; loop: string | null; objDone: boolean[] }

/** Every bot run a level check makes, in a fixed order: the ladder rungs, then the human rung. */
export function seedTasks(refSeeds: number, otherSeeds: number): SeedTask[] {
  const out: SeedTask[] = [];
  for (const p of LADDER) for (let s = 1; s <= (p.name === "good" ? refSeeds : otherSeeds); s++) out.push({ rung: p.name, seed: s });
  for (let s = 1; s <= HS.seeds; s++) out.push({ rung: "human", seed: s });
  return out;
}

/** Runs one seed task. Seeds are independent, so any subset can run in any process. */
export function runSeedTask(m: unknown, t: SeedTask): SeedResult {
  const prof = t.rung === "human" ? HUMAN : LADDER.find((p) => p.name === t.rung)!;
  const r = playBot(m, prof, t.seed);
  const recLoop = (m as { rating?: { loopMax?: number } }).rating?.loopMax;
  const loop = recLoop !== undefined && t.rung === "good" && loopOverCap(r.trace.loopMax, r.trace.loopKey, (m as unknown as { entities: never[] }).entities) ? `${r.trace.loopMax} x ${r.trace.loopKey} (seed ${t.seed})` : null;
  return { won: r.won, stars: r.stars, margin: r.margin, stallTick: r.stalls > 0 ? (r.stallStates[0]?.tick ?? 0) : null, loop, objDone: r.objectives.map((o) => !!o.done) };
}

function humanFromRuns(m: unknown, rs: SeedResult[]): HumanRow {
  const objs = (m as { objectives?: { kind: string }[] }).objectives ?? [];
  const earned = objs.slice(1).map((o, i) => ({ kind: o.kind, n: rs.filter((r) => r.objDone[i + 1]).length }));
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

export function humanRung(m: unknown): HumanRow {
  return humanFromRuns(m, Array.from({ length: HS.seeds }, (_, i) => runSeedTask(m, { rung: "human", seed: i + 1 })));
}

/** Folds per-seed results (in seedTasks order, however they were computed) into the level's Row. */
export function mergeSeedResults(m: { id: string; family?: string }, refSeeds: number, otherSeeds: number, results: SeedResult[], seconds: number): Row {
  const tasks = seedTasks(refSeeds, otherSeeds);
  if (results.length !== tasks.length) throw new Error(`${m.id}: ${results.length} seed results, expected ${tasks.length}`);
  const stalls: string[] = [];
  const wins: Record<string, number> = {};
  const stars: Record<string, number> = {};
  const loopBad: string[] = [];
  let goodThree = 0;
  let feasible = true, refMin = Infinity;
  for (const p of LADDER) {
    const n = p.name === "good" ? refSeeds : otherSeeds;
    let w = 0, st = 0;
    tasks.forEach((t, i) => {
      if (t.rung !== p.name) return;
      const r = results[i]!;
      if (r.won) w++;
      st += r.stars;
      if (p.name === "good" && r.stars === 3) goodThree++;
      if (r.loop !== null) loopBad.push(r.loop);
      if (r.stallTick !== null) stalls.push(`${p.name}#${t.seed}@${r.stallTick}`);
      if (p.name === "good") { refMin = Math.min(refMin, r.won ? r.margin : -1); if (!r.won || r.margin < 0.2) feasible = false; }
    });
    wins[p.name] = w / n;
    stars[p.name] = st / n;
  }
  const human = humanFromRuns(m, results.filter((_, i) => tasks[i]!.rung === "human"));
  return { id: m.id, family: m.family ?? "-", feasible, refMinMargin: refMin, stalls, wins, stars, goodThree: goodThree / refSeeds, loopBad, human, seconds };
}

export function checkManifest(m: { id: string; family?: string }, refSeeds: number, otherSeeds: number): Row {
  const t0 = Date.now();
  const results = seedTasks(refSeeds, otherSeeds).map((t) => runSeedTask(m, t));
  return mergeSeedResults(m, refSeeds, otherSeeds, results, (Date.now() - t0) / 1000);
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
