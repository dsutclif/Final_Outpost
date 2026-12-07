import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evalManifest, historyEntry, type HistoryEntry, type RatingDetail } from "../packages/rater/src/index.js";
import { checkManifest, type Row } from "./check-level.js";
import { pulseLevel, type LevelPulse } from "./review/pulse-core.js";
import { loadLimits } from "./review/lib.js";

// Writer behind `pnpm levels:eval`: reads levels/packs/<pack>/pack.json and the level files (never writes there),
// rates each level and writes levels/eval/<pack>/<id>.json plus index.json.

export interface PackLevel { id: string; file: string }
export interface EvalIndexRow { id: string; goal: string; D: number; F: number; botsPassed: string[]; ok: boolean; waves: number; file: string }
export interface EvalOptions { root: string; pack: string; only?: readonly string[]; refSeeds?: number; otherSeeds?: number; pulseSeeds?: number; log?: (s: string) => void }

/** What the candidate search recorded for one level, summed over the day digests (levels/candidates/digest). */
export interface LevelCandidateDigest { key: string; days: string[]; candidates: number; shipped: number; target: number | null; dMin: number | null; dMax: number | null }

/** A side file: the rating detail plus the review measures (pulse), the check ladder and the candidate digest (outpost-ops#96). */
export interface EvalFile extends RatingDetail {
  /** tools/review pulse: play shape, oneTaskS, noTaskS, loopMax and the human bot's summary, median over `pulse.seeds`. */
  pulse: LevelPulse;
  /** The `levels:check` ladder, one entry per rung (`wins`, `stars` keyed by profile) plus the human-view rung. Run time is dropped. */
  check: Omit<Row, "seconds"> & { refSeeds: number; otherSeeds: number };
  /** The generator's per-candidate digest for this level; null when the search left none. */
  digest: LevelCandidateDigest | null;
}

/** Keys every side file must carry (the coverage test lists the missing ones). */
export const EVAL_KEYS = {
  pulse: ["shape", "oneTaskS", "oneTaskKinds", "noTaskS", "choiceShare", "loopMax", "loopKey", "human", "stars", "winRate", "seeds"],
  check: ["feasible", "refMinMargin", "stalls", "wins", "stars", "goodThree", "loopBad", "human", "refSeeds", "otherSeeds"],
} as const;

/** Sum a level's candidate digests over the days: digest key "<pack>:<n>" where n is the number in the level id (s1-L012 = 12). */
export function levelDigest(root: string, pack: string, levelId: string): LevelCandidateDigest | null {
  const num = /-L(\d+)$/.exec(levelId)?.[1];
  if (num === undefined) return null;
  const key = `${pack}:${Number(num)}`;
  const dir = join(root, "levels", "candidates", "digest");
  if (!existsSync(dir)) return null;
  const out: LevelCandidateDigest = { key, days: [], candidates: 0, shipped: 0, target: null, dMin: null, dMax: null };
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    const l = (JSON.parse(readFileSync(join(dir, f), "utf8")) as { day: string; levels: Record<string, { target: number; candidates: number; shipped: number; dMin: number | null; dMax: number | null }> }).levels[key];
    if (!l) continue;
    out.days.push(f.replace(/\.json$/, ""));
    out.candidates += l.candidates;
    out.shipped += l.shipped;
    out.target = l.target;
    if (l.dMin !== null) out.dMin = out.dMin === null ? l.dMin : Math.min(out.dMin, l.dMin);
    if (l.dMax !== null) out.dMax = out.dMax === null ? l.dMax : Math.max(out.dMax, l.dMax);
  }
  return out.days.length === 0 ? null : out;
}

export const readPack = (root: string, pack: string): { id: string; levels: PackLevel[] } =>
  JSON.parse(readFileSync(join(root, "levels", "packs", pack, "pack.json"), "utf8")) as { id: string; levels: PackLevel[] };

/** Rate one level of a pack (history = the pack's earlier levels, as in generation) and write its side file. Returns the detail. */
export function evalLevel(opts: EvalOptions, levelId: string): EvalFile {
  const pack = readPack(opts.root, opts.pack);
  const dir = join(opts.root, "levels", "packs", opts.pack);
  const history: HistoryEntry[] = [];
  let target: unknown = null;
  for (const l of pack.levels) {
    const m = JSON.parse(readFileSync(join(dir, l.file), "utf8")) as { id: string; rating?: Record<string, unknown> };
    if (l.id === levelId) { target = m; break; }
    history.push(historyEntry(m));
  }
  if (!target) throw new Error(`level ${levelId} not in pack ${opts.pack}`);
  const m = target as { rating?: Record<string, unknown> };
  const d = evalManifest(target, { history, ...(opts.refSeeds ? { refSeeds: opts.refSeeds } : {}), ...(opts.otherSeeds ? { otherSeeds: opts.otherSeeds } : {}) });
  if (m.rating) d.packRecord = m.rating;
  const L = loadLimits();
  const pulse = pulseLevel(target, { seeds: opts.pulseSeeds ?? 3, history, sampling: L.sampling, pack: opts.pack, index: pack.levels.findIndex((l) => l.id === levelId) });
  const { seconds: _s, ...ladder } = checkManifest(target as { id: string; family?: string }, opts.refSeeds ?? 10, opts.otherSeeds ?? 3);
  const check = { ...ladder, refSeeds: opts.refSeeds ?? 10, otherSeeds: opts.otherSeeds ?? 3 };
  const file: EvalFile = Object.assign(d, { pulse, check, digest: levelDigest(opts.root, opts.pack, levelId) });
  const out = join(opts.root, "levels", "eval", opts.pack);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, `${levelId}.json`), JSON.stringify(file) + "\n");
  return file;
}

export function evalPack(opts: EvalOptions): EvalIndexRow[] {
  const pack = readPack(opts.root, opts.pack);
  const out = join(opts.root, "levels", "eval", opts.pack);
  const idxFile = join(out, "index.json");
  const rows = new Map<string, EvalIndexRow>();
  if (existsSync(idxFile)) for (const r of (JSON.parse(readFileSync(idxFile, "utf8")) as { levels: EvalIndexRow[] }).levels) rows.set(r.id, r);
  const ids = pack.levels.map((l) => l.id).filter((id) => !opts.only || opts.only.includes(id));
  for (const id of ids) {
    const t0 = Date.now();
    const d = evalLevel(opts, id);
    rows.set(id, { id, goal: d.goal, D: d.D, F: d.F, botsPassed: d.botsPassed, ok: d.ok, waves: d.defendTrace.length, file: `${id}.json` });
    opts.log?.(`${id} ${d.goal} D=${d.D} F=${d.F} ok=${d.ok} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    const order = new Map(pack.levels.map((l, i) => [l.id, i] as const));
    mkdirSync(out, { recursive: true });
    writeFileSync(idxFile, JSON.stringify({ schema: 1, pack: opts.pack, levels: [...rows.values()].filter((r) => order.has(r.id)).sort((a, b) => order.get(a.id)! - order.get(b.id)!) }, null, 1) + "\n");
  }
  return [...rows.values()];
}

/** Goal group for the fun table (outpost-ops#99): defend family against every economy family. */
export const funGroup = (family: string): "defend" | "economy" => (family === "defend" ? "defend" : "economy");

/**
 * Per-proxy fun table from a pack's side files: for each group, the mean raw value, mean y (-1..1), mean
 * contribution (weight · y) of every proxy, plus mean F and how many levels clear `bar`. F = σ(Σ v·y + bias).
 */
export function funTable(root: string, pack: string, bar = 0.4): string {
  const dir = join(root, "levels", "eval", pack);
  const levels = readPack(root, pack).levels.filter((l) => existsSync(join(dir, `${l.id}.json`)));
  const ds = levels.map((l) => JSON.parse(readFileSync(join(dir, `${l.id}.json`), "utf8")) as RatingDetail);
  const groups = new Map<string, RatingDetail[]>();
  for (const d of ds) { const g = funGroup(d.family); groups.set(g, [...(groups.get(g) ?? []), d]); }
  const order = ["defend", "economy"].filter((g) => groups.has(g));
  const names = [...new Set(ds.flatMap((d) => Object.keys(d.fun.proxies)))];
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const f2 = (x: number) => (x >= 0 ? " " : "") + x.toFixed(2);
  const lines = [`fun per proxy, pack ${pack} (mean over levels; y in -1..1; contribution = weight * y)`];
  lines.push(["proxy".padEnd(16), "w", ...order.flatMap((g) => [`${g} raw`, `${g} y`, `${g} v*y`])].join("\t"));
  for (const k of names) {
    const w = ds.find((d) => d.fun.proxies[k])?.fun.proxies[k]!.weight ?? 0;
    const cells = order.flatMap((g) => {
      const ps = groups.get(g)!.map((d) => d.fun.proxies[k]).filter((p) => p !== undefined);
      return [f2(mean(ps.map((p) => p.raw))), f2(mean(ps.map((p) => p.y))), f2(mean(ps.map((p) => p.contribution)))];
    });
    lines.push([k.padEnd(16), w.toFixed(1), ...cells].join("\t"));
  }
  for (const g of order) {
    const gs = groups.get(g)!;
    lines.push(`${g}: n=${gs.length} sum ${f2(mean(gs.map((d) => d.fun.sum)))} F ${mean(gs.map((d) => d.F)).toFixed(2)} (min ${Math.min(...gs.map((d) => d.F)).toFixed(2)}, max ${Math.max(...gs.map((d) => d.F)).toFixed(2)}), ${gs.filter((d) => d.F >= bar).length}/${gs.length} at or over ${bar}`);
    lines.push(`  ${gs.map((d) => `${d.id} ${d.goal} F=${d.F.toFixed(2)}`).join(", ")}`);
  }
  return lines.join("\n");
}
