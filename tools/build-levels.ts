import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { compactRow, keepRawLog } from "./candidate-log.js";
import { cpus } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTENT_VERSION, content, type Manifest } from "../packages/content/src/index.js";
import { postTuneGate, preTuneGate, rateReport, tuneDefend, type RateReport } from "../packages/generator/src/defendTune.js";
import { softCounterCheck } from "../packages/generator/src/counterCheck.js";
import { ENGINE_VERSION } from "../packages/sim/src/index.js";
import { computeReference, type HistoryEntry, type Measurement, type Metrics } from "../packages/rater/src/index.js";
import { recipeKey, recipeOf, sequenceRange, type LevelRequest, type RecipeRegister } from "../packages/sequencer/src/index.js";
import { buildWithRerolls, describeRecipe, stopMessage, type SlotOutcome } from "./recipe-reroll.js";
import { applyNightCadence, assignPool, calibrationSample, dedupeTitles, generateDetailed, newSearchMemory, rateLevel, skinText, templateById, withWaveFallback, type Candidate, type CandidateRecord, type PoolEntry, type PoolSlot } from "../packages/generator/src/index.js";
import { hashStr, mix } from "../packages/generator/src/rand.js";
import { digestLog } from "./candidate-digest.js";
import { VARIETY } from "../packages/rater/src/variety.js";
import { repeatRunsInOrder, varietyPass, type Signed } from "./variety-pass.js";

// pnpm levels:build --from 6 --to 60 --out levels/packs/s1 [--jobs N] [--retries N] [--calibrate] [--verbose]
//   [--target-offset X] [--no-doc] [--register path] [--max-recipes N]
//
// Sequencer -> generator -> rater for each index. Requests come from the sequencer with the earlier
// requests as history, so every level can be generated independently: the CLI runs one child
// process per level, `--jobs` at a time (default: cores - 2). A level whose search fails retries with
// new seeds; after the last retry the closest feasible, filter-clean candidate ships (reported as off
// target) if it is within the register's failGap of its target. Otherwise the recipe failed: it goes
// into the recipe register (packages/sequencer/data/recipe-register.json, or --register) and the slot
// re-rolls with a new recipe, rebuilding every later slot whose request changed; after maxRerolls the
// build stops and names the level and its recipes (tools/recipe-reroll.ts, outpost-ops#198). `--calibrate` first measures one unsearched sample per level and rewrites the
// generator's reference stats (packages/generator/data/reference.json). `--target-offset` shifts every
// level's target difficulty (batch tuning, tools/levels-next.ts); `--no-doc` leaves docs/LEVELS.md alone.
// Every search iteration, rejected or not, is appended to levels/candidates/<pack>.jsonl (outside
// levels/packs, which the client serves; gitignored) and folded into a small daily digest for working
// out up-front generation rules (tools/candidate-digest.ts).
// `--pool [--pool-retries N] [--pool-dir path]` (outpost-ops#254, default off): pool and place. One short search per slot
// keeps every candidate that passed every gate, places them on slots by family, goal, features and measured D
// (packages/generator/src/pool.ts), and runs targeted builds only for the slots left empty.

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const argv = process.argv.slice(2);
const arg = (name: string, def?: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : def;
};
const flag = (name: string): boolean => argv.includes(name);
const base = process.env["INIT_CWD"] ?? process.cwd();
const abs = (p: string) => (isAbsolute(p) ? p : resolve(base, p));

export interface LevelResult {
  index: number;
  id: string;
  file: string;
  title: string;
  phase: string;
  family: string;
  secondary: string | null;
  features: string[];
  objectives: { id: string; kind: string; params: Record<string, number | string> }[];
  /** Mean stars of the good and median bots, share of good seeds with three stars, and per rung. */
  stars: { good: number; median: number; goodAll: number };
  starsByRung: Record<string, number>;
  introduced: string[];
  modules: string[];
  goal: string;
  template: string;
  target: number;
  D: number;
  F: number;
  onTarget: boolean;
  margin: Record<string, number>;
  winRate: Record<string, number>;
  botsPassed: string[];
  /** Beat sheet from the rater's median bot run (outpost-ops#149): ordered first occurrences with ticks. */
  beats: { beat: string; tick: number }[];
  /** Variety signature (outpost-ops#150): no two non-exempt levels of a pack share one. */
  signature?: string;
  seconds: number;
  seed: number;
  attempts: number;
  rejects: Record<string, number>;
  ratings: number;
  /** Defend levels: false where the denser waves failed and the level was built with today's wave sizing (outpost-ops#93). */
  denseWaves?: boolean;
  /** Defend slots: the pre-tune rating's D (D is the post-tune rating, rule A). */
  preTuneD?: number;
  /** Defend slots: the generator's tune (rate seeds, soft-counter checks, mix steps, mode rate scales; packages/generator/src/defendTune.ts rateReport). */
  defendTune?: RateReport;
}

/** Every tuner measurement of a defend slot, one JSONL row each (outside the served pack). */
const defendLogPath = (outDir: string): string => { const d = join(root, "levels", "candidates", "defend"); mkdirSync(d, { recursive: true }); return join(d, `${outDir.split(/[\\/]/).pop()}-holds.jsonl`); };

const historyFor = (reqs: readonly LevelRequest[], index: number): HistoryEntry[] =>
  reqs.slice(0, index - 1).map((r) => ({ id: r.id, modules: r.modules, goal: r.goalType, template: templateById(r.template).zones.join("|") }));

// ---------- worker: one level ----------

const DEFAULT_REGISTER_PATH = join(root, "packages", "sequencer", "data", "recipe-register.json");
const loadRegister = (path: string): RecipeRegister => JSON.parse(readFileSync(path, "utf8")) as RecipeRegister;

/** Requests of `indices` given the register (entries from an older engine are ignored). */
const requestsFor = (indices: number[], targetOffset: number) => (register: RecipeRegister): Map<number, LevelRequest> => {
  const all = sequenceRange(1, Math.max(...indices), [], { targetOffset, register, engine: ENGINE_VERSION });
  return new Map(indices.map((i) => [i, all[i - 1]!] as const));
};

/** A gate-passing candidate as the pool phase reports it (outpost-ops#254): the pool entry plus what a LevelResult needs. */
export interface PoolRow extends PoolEntry {
  source: number;
  seed: number;
  dense: boolean;
  template: string;
  result: Pick<LevelResult, "objectives" | "stars" | "starsByRung" | "modules" | "margin" | "winRate" | "botsPassed" | "beats" | "signature">;
}

function workLevel(index: number, outDir: string, retries: number, verbose: boolean, targetOffset: number, retryBase = 0, registerPath = DEFAULT_REGISTER_PATH, avoidPath?: string, poolDir?: string): void {
  const register = loadRegister(registerPath);
  const reqs = sequenceRange(1, index, [], { targetOffset, register, engine: ENGINE_VERSION });
  const req = reqs[index - 1]!;
  // --avoid: signatures of the levels built before this one, from the parent's variety pass (outpost-ops#150)
  const avoid = avoidPath ? (JSON.parse(readFileSync(avoidPath, "utf8")) as { id: string; signature: string }[]) : [];
  // merged into the planned entries by id, so novelty (the last five entries) still reads the plan
  const sig = new Map(avoid.map((a) => [a.id, a.signature] as const));
  const planned = historyFor(reqs, index);
  const history: HistoryEntry[] = [
    ...avoid.filter((a) => !planned.some((h) => h.id === a.id)).map((a) => ({ ...a, modules: [], goal: "" })),
    ...planned.map((h) => (h.id !== undefined && sig.has(h.id) ? { ...h, signature: sig.get(h.id)! } : h)),
  ];
  const t0 = Date.now();
  const rejects: Record<string, number> = {};
  let ratings = 0, attempts = 0;
  const candidates: (CandidateRecord & { attempt: number; seed: number })[] = [];
  // --pool-dir (outpost-ops#254): every gate-passing candidate is saved there and reported, in band or not.
  const gated: PoolRow[] = [];
  const seen = new Set<string>();
  let searches = 0;
  const search = () => {
    let best: Candidate | null = null, shipped: Candidate | null = null;
    const memory = newSearchMemory();
    const dense = ++searches === 1;
    for (let k = retryBase; k <= retryBase + retries && !shipped && !memory.settled; k++) {
      attempts++;
      const seed = k === 0 ? req.seed : mix(req.seed, hashStr(`retry${k}`)) & 0x7fffffff;
      const onGated = poolDir === undefined ? undefined : (cand: Candidate) => {
        // the search can verify the same level more than once (a revisited pressure): it enters the pool once
        const text = JSON.stringify(cand.manifest, null, 2) + "\n";
        if (seen.has(text)) return;
        seen.add(text);
        const ref = `${req.id}-s${searches}-a${k}-g${gated.length}`;
        const file = join(poolDir, `${ref}.json`);
        writeFileSync(file, text);
        const r = cand.rating;
        gated.push({ ref, manifest: file, family: req.family, secondary: req.secondary, goal: cand.manifest.goal.type, features: [...req.features].sort(), D: r.D, F: r.F, passedGates: true, ...(r.signature !== undefined ? { signature: r.signature } : {}),
          source: index, seed: cand.manifest.seed, dense, template: req.template,
          result: { objectives: (cand.manifest.objectives ?? []) as LevelResult["objectives"], stars: cand.stars, starsByRung: cand.starsByRung, modules: cand.manifest.modules, margin: r.margin, winRate: r.winRate, botsPassed: r.botsPassed, beats: r.beats, signature: r.signature } });
      };
      const d = generateDetailed({ ...req, seed }, { history, memory, finish: k === retryBase + retries, onCandidate: (c) => candidates.push({ ...c, attempt: k, seed }), ...(onGated ? { onGated } : {}), ...(verbose ? { log: (s: string) => process.stderr.write(`[${req.id}] ${s}\n`) } : {}) });
      for (const [r, n] of Object.entries(d.stats.rejects)) rejects[r] = (rejects[r] ?? 0) + n;
      ratings += d.stats.ratings;
      if (d.manifest && d.best) shipped = d.best;
      if (d.best && (!best || d.best.err < best.err)) best = d.best;
    }
    return { shipped, pick: shipped ?? best };
  };
  // Denser defend waves (outpost-ops#93): a recipe they fail is searched again with today's wave sizing (Doug, 2026-11-17).
  // Rule A (panel 2026-12-04): one authority per quantity. For a defend slot the pre-tune check is a feasibility screen only (the search found a
  // structurally valid candidate: verified, not trivial, not humanLost); the D gate rates the tuned level once, after tuneDefend (the rate tuner sets the rates, the mix and the mode scales on the
  // waves, so the pre-tune D is the wrong object). Non-defend slots keep the D gate here.
  const failGap = register.settings.failGap;
  const defendSlot = req.family === "defend" || req.secondary === "defend";
  const preTuneFails = (p: Candidate | null): boolean => preTuneGate(defendSlot, p ? p.rating.D : null, req.target, failGap) !== null;
  const { result: { shipped, pick }, dense } = withWaveFallback(defendSlot, search, (s) => preTuneFails(s.pick));
  if (verbose && !dense && (req.family === "defend" || req.secondary === "defend")) process.stderr.write(`[${req.id}] built with today's wave sizing\n`);
  const level = { index, id: req.id, family: req.family, secondary: req.secondary, features: req.features, goalType: req.goalType, template: req.template, target: req.target };
  process.stdout.write(`CANDIDATES ${JSON.stringify(candidates.map((c) => ({ ...level, ...c })))}\n`);
  if (poolDir !== undefined) process.stdout.write(`POOL ${JSON.stringify(gated)}\n`);
  // The recipe failed (outpost-ops#198): nothing ships, or the closest level is further than the
  // register's failGap from its target. Nothing is written; the parent registers it and re-rolls.
  // A defend slot's D is judged after tuning (rule A); here it only needs a feasible candidate.
  if (!pick || preTuneFails(pick)) {
    const authority = preTuneGate(defendSlot, pick ? pick.rating.D : null, req.target, failGap);
    process.stdout.write(`RESULT ${JSON.stringify({ index, id: req.id, family: req.family, secondary: req.secondary, failed: true, authority, req, closestD: pick ? pick.rating.D : null, attempts, rejects, seconds: (Date.now() - t0) / 1000 })}\n`);
    return;
  }
  let m = pick.manifest;
  applyNightCadence(m, index);
  // Defend slots (P1 guard, Doug 2026-12-04): the generator tunes the level it built, like every other slot. tuneDefend (rate, ramp and mix dials seeded by the calculator, S9a)
  // (soft-counter check, counter-pad rule, rule 4 goal, mix steps, mode rate scales) after the recipe search; a wave that cannot ship sends
  // the slot to the pool (the recipe failed: registered and re-rolled like any other failed recipe).
  let tune: RateReport | undefined;
  let post: ReturnType<typeof rateLevel> | undefined;
  if (defendSlot && Array.isArray(m.waves) && m.waves.length > 0) {
    const tagged = (s: string) => process.stderr.write(`[${req.id}] ${s}\n`);
    const tr = tuneDefend(m, content, {
      modes: true, reshape: true, soft: (x, k) => softCounterCheck(x, k, content), fingerprint: { engine: ENGINE_VERSION, content: CONTENT_VERSION, level: req.id, seed: String(m.seed) },
      log: (x) => appendFileSync(defendLogPath(outDir), JSON.stringify({ at: new Date().toISOString(), ...x }) + "\n"),
    });
    tune = rateReport(tr);
    if (tr.pool !== undefined) {
      tagged(`POOL: ${tr.pool}`);
      process.stdout.write(`RESULT ${JSON.stringify({ index, id: req.id, family: req.family, secondary: req.secondary, failed: true, authority: "rates pool", req, closestD: pick.rating.D, attempts, rejects: { ...rejects, defendPool: 1 }, pool: tr.pool, tune, seconds: (Date.now() - t0) / 1000 })}\n`);
      return;
    }
    const params = { ...(tr.manifest["params"] as Record<string, number>) };
    const own = (pick.manifest.params as Record<string, number> | undefined)?.["defense.maxLive"];
    if (own === undefined) delete params["defense.maxLive"]; else params["defense.maxLive"] = own; // the tuner's measuring setting; the level keeps its own
    m = { ...(tr.manifest as unknown as typeof m), params } as typeof m;
    // rule A: the D gate, once, on the tuned level (its waves carry the Pilot sizes); outside failGap of the sequencer target the slot pools and re-rolls
    post = rateLevel(m, { history });
    tagged(`post-tune D ${post.D.toFixed(3)} (pre-tune ${pick.rating.D.toFixed(3)}, target ${req.target}, failGap ${failGap})`);
    if (postTuneGate(post.D, req.target, failGap)) {
      process.stdout.write(`RESULT ${JSON.stringify({ index, id: req.id, family: req.family, secondary: req.secondary, failed: true, authority: "D gate (post-tune)", req, closestD: post.D, preTuneD: pick.rating.D, attempts, rejects: { ...rejects, postTuneD: 1 }, tune, seconds: (Date.now() - t0) / 1000 })}\n`);
      return;
    }
    const rt = (m as unknown as { rating?: Record<string, unknown> }).rating;
    const r3 = (x: number): number => Math.round(x * 1000) / 1000;
    if (rt) Object.assign(rt, { difficulty: r3(post.D), fun: r3(post.F), botMargin: r3(post.margin["good"] ?? 0), botsPassed: [...post.botsPassed] });
  }
  const file = `${m.id}.json`;
  writeFileSync(join(outDir, file), JSON.stringify(m, null, 2) + "\n");
  const r = post ?? pick.rating;
  const res: LevelResult = {
    index, id: m.id, file, title: m.text["mars_greenhouse"]?.title ?? m.id, phase: req.phase, introduced: req.introduced,
    family: req.family, secondary: req.secondary, features: req.features, objectives: (m.objectives ?? []) as LevelResult["objectives"],
    stars: pick.stars, starsByRung: pick.starsByRung,
    modules: m.modules, goal: m.goal.type, template: req.template, target: req.target, D: r.D, F: r.F, onTarget: shipped !== null,
    margin: r.margin, winRate: r.winRate, botsPassed: r.botsPassed, beats: r.beats, signature: r.signature, ...(post ? { preTuneD: pick.rating.D } : {}), seconds: (Date.now() - t0) / 1000, seed: m.seed,
    attempts, rejects, ratings, ...(req.family === "defend" || req.secondary === "defend" ? { denseWaves: dense } : {}), ...(tune ? { defendTune: tune } : {}),
  };
  process.stdout.write(`RESULT ${JSON.stringify({ ...res, req })}\n`);
}

function workCalib(index: number): void {
  const reqs = sequenceRange(1, index);
  const s = calibrationSample(reqs[index - 1]!);
  process.stdout.write(`RESULT ${JSON.stringify({ index, sample: s })}\n`);
}

// ---------- main ----------

/** Write a pool level into the pack as the slot's level: the slot's id, night cadence and intro text; ratings as measured. */
function placeFromPool(q: LevelRequest, row: PoolRow, outDir: string): LevelResult {
  const m = JSON.parse(readFileSync(row.manifest, "utf8")) as Manifest;
  m.id = q.id;
  applyNightCadence(m, q.index);
  m.text = { ...m.text, mars_greenhouse: skinText(m, q.introduced) };
  const file = `${m.id}.json`;
  writeFileSync(join(outDir, file), JSON.stringify(m, null, 2) + "\n");
  return {
    index: q.index, id: m.id, file, title: m.text["mars_greenhouse"]?.title ?? m.id, phase: q.phase, introduced: q.introduced,
    family: q.family, secondary: q.secondary, features: q.features, ...row.result, goal: m.goal.type, template: row.template, target: q.target,
    D: row.D, F: row.F, onTarget: true, seconds: 0, seed: row.seed, attempts: 0, rejects: {}, ratings: 0,
    ...(q.family === "defend" || q.secondary === "defend" ? { denseWaves: row.dense } : {}),
  };
}

function runChild(args: string[]): Promise<string> {
  const viteNode = join(root, "node_modules", "vite-node", "vite-node.mjs");
  return new Promise((ok) => {
    const ch = spawn(process.execPath, [viteNode, fileURLToPath(import.meta.url), "--", ...args], { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    ch.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    ch.on("close", () => ok(out));
  });
}

async function pool<T>(items: number[], jobs: number, fn: (i: number) => Promise<T>, onDone: (i: number, r: T) => void): Promise<void> {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(jobs, items.length) }, async () => {
    while (queue.length > 0) {
      const i = queue.shift()!;
      onDone(i, await fn(i));
    }
  }));
}

const parseResult = (out: string): Record<string, unknown> | null => {
  const line = out.split(/\r?\n/).find((l) => l.startsWith("RESULT "));
  return line ? JSON.parse(line.slice(7)) as Record<string, unknown> : null;
};

async function main(): Promise<void> {
  const from = Number(arg("--from", "6")), to = Number(arg("--to", "60"));
  const outDir = abs(arg("--out", "levels/packs/s1")!);
  const jobs = Number(arg("--jobs", String(Math.max(1, cpus().length - 2))));
  const retries = Number(arg("--retries", "3"));
  const verbose = flag("--verbose");
  const packId = outDir.split(/[\\/]/).pop()!;
  mkdirSync(outDir, { recursive: true });
  // --only 12,15 rebuilds just those numbers (the supply refilling slots whose seeds all failed);
  // --retry-base N starts their retry seeds at N so a refill tries seeds the first pass never did.
  const only = arg("--only");
  const indices = only ? only.split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0) : Array.from({ length: to - from + 1 }, (_, k) => from + k);
  const retryBase = arg("--retry-base", "0")!;
  const t0 = Date.now();

  if (flag("--calibrate")) {
    console.log(`calibrating: one unsearched sample per level, ${jobs} jobs`);
    const samples: { goal: string; metrics: Metrics }[] = [];
    await pool(indices, jobs, (i) => runChild(["--calib", "--index", String(i)]), (i, out) => {
      const r = parseResult(out) as { sample: { goal: string; metrics: Metrics } | null } | null;
      if (r?.sample) samples.push(r.sample); else console.log(`  L${i}: no calibration sample`);
    });
    const ref = computeReference(samples.map((s) => ({ metrics: s.metrics, manifest: { goal: { type: s.goal } } }) as unknown as Measurement),
      `generated calibration batch: ${samples.length} unsearched samples of levels ${from}-${to} (refSeeds 10, others 3)`);
    const refPath = join(root, "packages", "generator", "data", "reference.json");
    writeFileSync(refPath, JSON.stringify(ref, null, 2) + "\n");
    console.log(`wrote ${relative(root, refPath)} from ${samples.length} samples in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }

  console.log(`building ${packId} levels ${only ? indices.join(",") : `${from}-${to}`} with ${jobs} jobs`);
  const results: LevelResult[] = [];
  const failed: { index: number; rejects: unknown }[] = [];
  // Levels whose every seed failed. A crashed worker is not one: it says nothing about the level.
  const dropped: { index: number; id: unknown; family: unknown; secondary: unknown; rejects: unknown }[] = [];
  const offset = arg("--target-offset", "0")!;
  const candPath = join(root, "levels", "candidates", `${packId}.jsonl`);
  mkdirSync(dirname(candPath), { recursive: true });
  const run = new Date(t0).toISOString();
  // A failed recipe is registered and the slot re-rolled (tools/recipe-reroll.ts, outpost-ops#198).
  const registerPath = abs(arg("--register", DEFAULT_REGISTER_PATH)!);
  const register = loadRegister(registerPath);
  // #251: every row of this build is also kept in memory, so the raw log can be archived whole (levels/candidates/archive, and the ops backup) at the end.
  const buildId = run.replace(/[:.]/g, "-");
  const rowsOfBuild: string[] = [];
  const log = (rec: object) => { const line = JSON.stringify({ run, engine: ENGINE_VERSION, content: CONTENT_VERSION, ...rec }); rowsOfBuild.push(line); appendFileSync(candPath, line + "\n"); };
  log({ kind: "build", buildId, pack: packId, start: run, jobs, retries, only: only ?? null, from, to, targetOffset: Number(arg("--target-offset", "0")), indices });
  const rerolls = new Map<number, number>();
  let candN = 0;
  // --pool (outpost-ops#254): candidates are counted per phase ("pool" or "targeted") for the end report.
  const poolMode = flag("--pool");
  let phase: "pool" | "targeted" = "targeted";
  const candsByPhase = { pool: 0, targeted: 0 };
  const logCandidates = (out: string, i: number, sent: LevelRequest) => {
    const cands = out.split("\n").find((l) => l.startsWith("CANDIDATES "));
    if (!cands) return;
    const rows = JSON.parse(cands.slice(11)) as (CandidateRecord & { index: number })[];
    candsByPhase[phase] += rows.length;
    const recipeId = recipeKey(recipeOf(sent)), reroll = rerolls.get(i) ?? 0;
    const tag = poolMode ? { phase } : {};
    for (const c of rows) log({ n: ++candN, recipeId, reroll, ...tag, ...compactRow(c) });
    // per recipe: the lowest and highest D any candidate reached (a target outside it is out of reach for this recipe)
    const Ds = rows.map((c) => c.rating?.D).filter((d): d is number => typeof d === "number");
    log({ kind: "recipe", index: i, id: sent.id, recipeId, reroll, ...tag, target: sent.target, candidates: rows.length, rated: Ds.length, Dmin: Ds.length ? Math.min(...Ds) : null, Dmax: Ds.length ? Math.max(...Ds) : null, shipped: rows.some((c) => c.shipped) });
  };
  let buildRetryBase = retryBase;
  const build = async (i: number, sent: LevelRequest, extra: string[] = []): Promise<SlotOutcome<LevelResult>> => {
    const out = await runChild(["--worker", "--index", String(i), "--out", outDir, "--retries", String(retries), "--retry-base", buildRetryBase, "--target-offset", offset, "--register", registerPath, ...(verbose ? ["--verbose"] : []), ...extra]);
    const r = parseResult(out);
    logCandidates(out, i, sent);
    if (!r) { console.log(`  L${i}: worker crashed`); return { req: sent, ok: false, crashed: true, closestD: null, seeds: 0, rejects: {} }; }
    const req = r["req"] as LevelRequest;
    if (r["failed"]) {
      const d = r["closestD"] as number | null;
      // which authority rejected (rule A): feasibility, the D gate (pre-tune for non-defend slots, post-tune for defend slots) or the rates pool
      console.log(`  L${i}: recipe failed [${String(r["authority"] ?? "D gate (pre-tune)")}] (${d === null ? "nothing shipped" : `closest D=${d.toFixed(3)}, target ${req.target}`})${r["pool"] ? ` pool: ${String(r["pool"])}` : ""} ${JSON.stringify(r["rejects"] ?? {})}`);
      return { req, ok: false, closestD: d, seeds: r["attempts"] as number, rejects: r["rejects"] as Record<string, number> };
    }
    const { req: _req, ...lr } = r as unknown as LevelResult & { req: LevelRequest };
    console.log(`  L${i} ${lr.onTarget ? "ok " : "off"} D=${lr.D.toFixed(3)} (target ${lr.target}) F=${lr.F.toFixed(3)} ${lr.seconds.toFixed(0)}s`);
    return { req, ok: true, result: lr, closestD: lr.D, seeds: lr.attempts, rejects: lr.rejects };
  };
  const targeted = (ix: number[]) => buildWithRerolls({
    indices: ix, register, engine: ENGINE_VERSION, jobs, date: new Date(t0).toISOString().slice(0, 10),
    requests: requestsFor(ix, Number(offset)), build,
    // --max-recipes N: per-slot recipe cap (panel 2026-12-04); default the register's maxRerolls + 1
    ...(arg("--max-recipes") ? { maxRecipes: Math.max(1, Number(arg("--max-recipes"))) } : {}),
    // written whole then renamed, so a worker starting meanwhile never reads half a file
    onRegister: (_e, reg) => { writeFileSync(`${registerPath}.tmp`, JSON.stringify(reg, null, 2) + "\n"); renameSync(`${registerPath}.tmp`, registerPath); },
    onEvent: (ev) => {
      rerolls.set(ev.index, (rerolls.get(ev.index) ?? 0) + 1);
      log({ kind: "reroll", index: ev.index, id: ev.id, from: ev.from, to: ev.to, reason: ev.reason });
      console.log(`  L${ev.index}: re-roll -> ${ev.to ? describeRecipe(ev.to) : "none"}`);
    },
  });
  // Pool and place (outpost-ops#254, --pool): one short search per slot keeps every gate-passing candidate, in band or
  // not; pool levels are placed on slots by family, goal, mechanics and measured D (assignPool); only the slots left
  // empty get targeted builds, on seeds the pool phase did not try. Off by default: without --pool nothing changes.
  const fromPool = new Map<number, LevelResult>();
  const placedReq = new Map<number, LevelRequest>();
  let poolRows: PoolRow[] = [];
  let toBuild = indices;
  if (poolMode) {
    const poolRetries = Number(arg("--pool-retries", "0"));
    const poolDir = abs(arg("--pool-dir", join(root, "levels", "candidates", "pool", `${packId}-${buildId}`))!);
    const shipDir = join(poolDir, "ship");
    mkdirSync(shipDir, { recursive: true });
    const slotReqs = requestsFor(indices, Number(offset))(register);
    console.log(`pool phase: ${indices.length} slots, ${poolRetries + 1} seed(s) each, candidates in ${poolDir}`);
    phase = "pool";
    await pool(indices, jobs, (i) => runChild(["--worker", "--index", String(i), "--out", shipDir, "--retries", String(poolRetries), "--retry-base", retryBase, "--target-offset", offset, "--register", registerPath, "--pool-dir", poolDir, ...(verbose ? ["--verbose"] : [])]), (i, out) => {
      logCandidates(out, i, slotReqs.get(i)!);
      const line = out.split("\n").find((l) => l.startsWith("POOL "));
      const rows = line ? (JSON.parse(line.slice(5)) as PoolRow[]) : [];
      poolRows.push(...rows);
      console.log(`  L${i}: ${line ? `${rows.length} gate-passing candidate(s)${rows.length ? ` D=${rows.map((r) => r.D.toFixed(3)).join(",")}` : ""}` : "worker crashed"}`);
    });
    poolRows = poolRows.sort((a, b) => (a.ref < b.ref ? -1 : 1));
    const slots: PoolSlot[] = indices.map((i) => { const q = slotReqs.get(i)!; return { index: i, family: q.family, secondary: q.secondary, goal: q.goalType, features: q.features, target: q.target, funThreshold: q.funThreshold }; });
    // levels already in the pack (outside this build) keep their signatures: a pool level never duplicates one
    const logFile = join(outDir, "build-log.json");
    const inPack: LevelResult[] = existsSync(logFile) ? JSON.parse(readFileSync(logFile, "utf8")) as LevelResult[] : [];
    const avoidSignatures = inPack.filter((r) => !indices.includes(r.index) && r.signature !== undefined).map((r) => r.signature!);
    const placed = assignPool(slots, poolRows, undefined, { avoidSignatures });
    if (placed.unordered.length) console.log(`pool: placements taken back, D below an earlier slot's level by more than the band half: ${placed.unordered.join(",")}`);
    for (const a of placed.assignments) {
      const q = slotReqs.get(a.index)!, row = poolRows.find((r) => r.ref === a.ref)!;
      fromPool.set(a.index, placeFromPool(q, row, outDir));
      placedReq.set(a.index, q);
      log({ kind: "pool", index: a.index, id: q.id, ref: a.ref, source: row.source, D: row.D, target: q.target, gap: a.gap });
      console.log(`  L${a.index} pool D=${row.D.toFixed(3)} (target ${q.target}) from L${row.source}`);
    }
    toBuild = placed.empty;
    phase = "targeted";
    // targeted builds start past the seeds the pool phase searched
    buildRetryBase = String(Number(retryBase) + poolRetries + 1);
    console.log(`pool: ${poolRows.length} gate-passing candidates, ${placed.assignments.length} of ${indices.length} slots filled; targeted builds for ${toBuild.length ? toBuild.join(",") : "none"}`);
  }
  const rep = toBuild.length > 0 ? await targeted(toBuild) : { results: new Map<number, LevelResult>(), failedRecipes: new Map(), builtWith: new Map(), events: [], crashed: [] as number[], stopped: null };
  if (poolMode) {
    // A re-roll can change a later slot's request; a pool level placed for the old request is built again, targeted.
    const now = requestsFor(indices, Number(offset))(loadRegister(registerPath));
    const stale = [...fromPool.keys()].filter((i) => JSON.stringify(now.get(i)) !== JSON.stringify(placedReq.get(i)));
    for (const i of stale) fromPool.delete(i);
    if (stale.length > 0 && !rep.stopped) {
      console.log(`pool: requests changed by a re-roll, building ${stale.join(",")} targeted`);
      const rep2 = await targeted(stale);
      for (const [i, r] of rep2.results) rep.results.set(i, r);
      rep.crashed.push(...rep2.crashed);
      if (rep2.stopped) rep.stopped = rep2.stopped;
    }
    for (const [i, r] of fromPool) rep.results.set(i, r);
  }
  // Variety pass (outpost-ops#150): no level of the pack the same as an earlier one. Earlier levels outside this
  // build come from the pack's build log; levels from before the rule carry no signature and match nothing.
  const logPath = join(outDir, "build-log.json");
  const prevLog: LevelResult[] = existsSync(logPath) ? JSON.parse(readFileSync(logPath, "utf8")) as LevelResult[] : [];
  const before: Signed[] = prevLog.filter((r) => !rep.results.has(r.index)).map((r) => ({ index: r.index, id: r.id, signature: r.signature }));
  const avoidDir = join(root, "levels", "candidates", "avoid");
  mkdirSync(avoidDir, { recursive: true });
  const variety = await varietyPass({
    before, results: rep.results, maxPasses: VARIETY.maxPasses, log: (s) => console.log(s),
    rebuild: async (i, avoid) => {
      const file = join(avoidDir, `${packId}-L${i}.json`);
      writeFileSync(file, JSON.stringify(avoid));
      const out = await build(i, requestsFor([i], Number(offset))(loadRegister(registerPath)).get(i)!, ["--avoid", file]);
      log({ kind: "variety", index: i, ok: out.ok, avoided: avoid.length });
      return out.ok ? out.result! : null;
    },
  });
  for (const u of variety.unresolved) failed.push({ index: u.index, rejects: { duplicateOf: u.sameAs } });
  results.push(...variety.results.values());
  for (const i of rep.crashed) failed.push({ index: i, rejects: {} });
  if (rep.stopped) {
    const s = rep.stopped;
    log({ kind: "reroll", index: s.index, stopped: s.reason, tried: s.tried });
    failed.push({ index: s.index, rejects: {} });
    const req = requestsFor([s.index], Number(offset))({ ...register, entries: [] }).get(s.index)!;
    dropped.push({ index: s.index, id: req.id, family: req.family, secondary: req.secondary, rejects: { recipes: s.tried.length } });
  }
  log({ kind: "buildEnd", buildId, end: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), candidates: candN });
  keepRawLog(rowsOfBuild, join(dirname(candPath), "archive"), `${packId}-${buildId}.jsonl.gz`, flag("--no-backup") ? null : join(root, "..", "outpost-ops", "data", "bot-runs", "candidates"));
  digestLog(candPath, join(dirname(candPath), "digest"));
  results.sort((a, b) => a.index - b.index);

  // pack.json: merge with any levels already in the pack outside this range.
  const packPath = join(outDir, "pack.json");
  type Entry = { id: string; file: string; title: string; family: string; secondary?: string; modules: string[]; goal: string; template?: string; rating: number; fun: number; target: number; beats?: { beat: string; tick: number }[]; signature?: string };
  const old: Entry[] = existsSync(packPath) ? (JSON.parse(readFileSync(packPath, "utf8")) as { levels: Entry[]; engineVersion: string }).levels : [];
  const byId = new Map<string, Entry>();
  for (const e of old) byId.set(e.id, e);
  for (const r of results) byId.set(r.id, { id: r.id, file: r.file, title: r.title, family: r.family, ...(r.secondary ? { secondary: r.secondary } : {}), modules: r.modules, goal: r.goal, template: r.template, rating: round3(r.D), fun: round3(r.F), target: r.target, beats: r.beats, ...(r.signature ? { signature: r.signature } : {}) });
  // Titles are unique across the pack: a level keeps the title players know unless its goal changed;
  // new or re-goaled levels are deduped against the kept ones.
  const keep: Record<string, string> = {};
  for (const e of old) {
    const r = results.find((x) => x.id === e.id);
    if (e.title && e.title !== e.id && (!r || r.goal === e.goal)) keep[e.id] = e.title;
  }
  const titles = dedupeTitles([...byId.values()].map((e) => ({ id: e.id, goal: e.goal, modules: e.modules })), keep);
  for (const r of results) {
    const mf = JSON.parse(readFileSync(join(outDir, r.file), "utf8")) as { text: Record<string, { title: string }> };
    mf.text["mars_greenhouse"]!.title = titles[r.id]!;
    writeFileSync(join(outDir, r.file), JSON.stringify(mf, null, 2) + String.fromCharCode(10));
    r.title = titles[r.id]!;
  }
  for (const e of byId.values()) e.title = titles[e.id]!;
  const levels = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  writeFileSync(packPath, JSON.stringify({ id: packId, engineVersion: ENGINE_VERSION, contentVersion: CONTENT_VERSION, levels, ...(dropped.length > 0 ? { dropped: dropped.sort((a, b) => a.index - b.index) } : {}) }, null, 2) + "\n");

  // levels/packs/index.json lists the pack ids the client offers.
  const indexPath = join(dirname(outDir), "index.json");
  const idx = existsSync(indexPath) ? (JSON.parse(readFileSync(indexPath, "utf8")) as { packs: string[] }) : { packs: [] };
  if (!idx.packs.includes(packId)) idx.packs.push(packId);
  writeFileSync(indexPath, JSON.stringify(idx, null, 2) + "\n");

  // Run log next to the pack (summary data for docs/LEVELS.md and the report).
  const logMap = new Map(prevLog.map((r) => [r.index, r] as const));
  for (const r of results) logMap.set(r.index, r);
  const all = [...logMap.values()].sort((a, b) => a.index - b.index);
  writeFileSync(logPath, JSON.stringify(all, null, 1) + "\n");
  if (!flag("--no-doc")) writeFileSync(join(root, "docs", "LEVELS.md"), levelsDoc(packId, all));

  printSummary(results, failed.length, (Date.now() - t0) / 1000);
  if (poolMode) {
    const shipped = results.length, viaPool = results.filter((r) => fromPool.get(r.index) === r).length;
    const targetedShipped = shipped - viaPool;
    console.log(`\npool and place: ${viaPool} of ${shipped} shipped slots from the pool (${pct(shipped ? viaPool / shipped : 0)}), ${targetedShipped} from targeted builds; ${poolRows.length} gate-passing candidates in the pool`);
    console.log(`candidates built: pool phase ${candsByPhase.pool}, targeted phase ${candsByPhase.targeted}; per shipped level: ${(candN / Math.max(1, shipped)).toFixed(1)} overall, targeted phase alone ${targetedShipped ? (candsByPhase.targeted / targetedShipped).toFixed(1) : "-"}`);
  }
  // Re-roll summary: slot, recipes tried, the one that built.
  if (rep.failedRecipes.size > 0) {
    console.log(`\nre-rolls (register ${relative(root, registerPath)}, ${register.entries.length} entries):`);
    for (const [i, tried] of [...rep.failedRecipes.entries()].sort((a, b) => a[0] - b[0])) {
      const built = rep.builtWith.get(i);
      console.log(`  Level ${i}: ${tried.length} recipe(s) failed; ${built ? `built with ${describeRecipe(built)}` : "not built"}`);
      for (const r of tried) console.log(`    x ${describeRecipe(r)}`);
    }
  }
  // Retries per level for the variety rule: duplicate candidates the search rejected, and rebuilds by the pass.
  console.log(`\nvariety (signature v1, whole pack${VARIETY.exempt.length ? `, exempt ${VARIETY.exempt.join(",")}` : ""}):`);
  for (const r of results) console.log(`  Level ${r.index}: ${r.rejects["duplicate"] ?? 0} duplicate candidate(s) rejected, ${variety.reruns.get(r.index) ?? 0} rebuild(s), signature ${r.signature ?? "-"}`);
  for (const u of variety.unresolved) console.log(`  Level ${u.index}: STILL THE SAME AS ${u.sameAs} after ${VARIETY.maxPasses} passes`);
  for (const o of repeatRunsInOrder(levels)) console.log(`  WARN pack order: ${o.ids.length} ${o.kind === "goal" ? "goal" : "template"} "${o.value}" in a row: ${o.ids.join(", ")}`);
  if (rep.stopped) console.log(`\nBUILD STOPPED. ${stopMessage(rep.stopped)}`);
  if (failed.length > 0) process.exitCode = 1;
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;
const pct = (x: number | undefined) => `${Math.round((x ?? 0) * 100)}%`;
const RUNGS = ["good", "average", "weak", "novice", "floor"];

function printSummary(rs: LevelResult[], failed: number, secs: number): void {
  console.log("\n" + ["idx", "modules", "goal", "target", "D", "F", ...RUNGS.map((r) => r.slice(0, 4)), "time"].join("\t"));
  for (const r of rs) {
    const mods = r.modules.filter((m) => !["carry", "gather", "core", "sales"].includes(m)).join(",");
    console.log([r.index, mods || "-", r.goal, r.target.toFixed(2), r.D.toFixed(3) + (r.onTarget ? "" : "*"), r.F.toFixed(3),
      ...RUNGS.map((p) => `${(r.winRate[p] ?? 0) === 1 ? "W" : (r.winRate[p] ?? 0) > 0 ? "w" : "L"}${pct(r.margin[p])}`), `${r.seconds.toFixed(0)}s`].join("\t"));
  }
  const rej: Record<string, number> = {};
  for (const r of rs) for (const [k, n] of Object.entries(r.rejects)) rej[k] = (rej[k] ?? 0) + n;
  const off = rs.filter((r) => !r.onTarget).length;
  console.log(`\n${rs.length} levels, ${off} off target (*), ${failed} failed, ${secs.toFixed(0)} s wall; rejected candidates: ${JSON.stringify(rej)}`);
  console.log(familySummary(rs).join("\n"));
}

const objText = (o: LevelResult["objectives"][number]): string => {
  const ps = Object.entries(o.params).map(([k, v]) => `${k}=${String(v).replace(/^(res|role|struct)\./, "")}`).join(" ");
  return ps ? `${o.kind} (${ps})` : o.kind;
};

/** Per-family counts, goals and star objectives used, and mean stars per rung. */
function familySummary(rs: LevelResult[]): string[] {
  const out: string[] = [];
  const fams = [...new Set(rs.map((r) => r.family))];
  for (const f of fams) {
    const xs = rs.filter((r) => r.family === f);
    const goals = [...new Set(xs.map((r) => r.goal))].join(", ");
    const stars = [...new Set(xs.flatMap((r) => r.objectives.slice(1).map((o) => o.kind)))].join(", ");
    const rung = RUNGS.map((p) => `${p} ${(xs.reduce((a, r) => a + (r.starsByRung?.[p] ?? 0), 0) / Math.max(1, xs.length)).toFixed(2)}`).join(" / ");
    out.push(`${f}: ${xs.length} levels; goals: ${goals}; star objectives: ${stars}; mean stars: ${rung}`);
  }
  return out;
}

function levelsDoc(packId: string, rs: LevelResult[]): string {
  const lines = [
    `# Level pack ${packId}`,
    "",
    `Generated by \`pnpm levels:build\` (engine ${ENGINE_VERSION}, content ${CONTENT_VERSION}). Regenerated on every build; do not edit by hand.`,
    "",
    "D and F are the rater's difficulty and fun indexes against the generator's reference stats",
    "(`packages/generator/data/reference.json`). `*` marks a level shipped off target: the closest",
    "feasible, filter-clean candidate after every retry. Margins are the good and median (weak) bots'",
    "mean margins; Passed lists the rungs that win at least half their runs.",
    "",
    "Every level has a family and three star objectives: the main goal, then a time target (or, for goals that end",
    "on the clock, a second family challenge), then the family challenge. Stars are the good and median (weak) bots'",
    "mean stars on the final objectives (10 and 3 seeds).",
    "",
    "| # | Id | Family | Phase | Introduces | Features | Goal | Star 2 | Star 3 | Target | D | F | Good | Weak | Stars good/median |",
    "|---|----|--------|-------|------------|----------|------|--------|--------|--------|---|---|------|------|-------------------|",
  ];
  for (const r of rs) {
    const fam = r.secondary ? `${r.family} + ${r.secondary}` : r.family;
    const [g, s2, s3] = r.objectives ?? [];
    lines.push(`| ${r.index} | ${r.id} | ${fam} | ${r.phase} | ${r.introduced.join(" + ") || ""} | ${r.features.join(", ") || "-"} | ${g ? objText(g) : r.goal} | ${s2 ? objText(s2) : ""} | ${s3 ? objText(s3) : ""} | ${r.target.toFixed(2)} | ${r.D.toFixed(3)}${r.onTarget ? "" : "*"} | ${r.F.toFixed(3)} | ${pct(r.margin["good"])} | ${pct(r.margin["weak"])} | ${r.stars?.good ?? 0}/${r.stars?.median ?? 0} |`);
  }
  lines.push("", "## Families", "", ...familySummary(rs).map((l) => `- ${l}`));
  lines.push("", "## Curve", "", "```");
  for (const r of rs) {
    const bar = (x: number) => Math.round(x * 50);
    const row = Array.from({ length: 51 }, (_, k) => (k === bar(r.D) ? "#" : k === bar(r.target) ? "|" : k % 10 === 0 ? "." : " ")).join("");
    lines.push(`${String(r.index).padStart(2)} ${row} ${r.D.toFixed(2)}`);
  }
  lines.push("```", "", "`#` is D, `|` the sequencer's target, dots mark 0.2 steps.", "");
  return lines.join("\n");
}

if (flag("--worker")) workLevel(Number(arg("--index")), arg("--out")!, Number(arg("--retries", "3")), flag("--verbose"), Number(arg("--target-offset", "0")), Number(arg("--retry-base", "0")), arg("--register", DEFAULT_REGISTER_PATH)!, arg("--avoid"), arg("--pool-dir"));
else if (flag("--calib")) workCalib(Number(arg("--index")));
else void main();
