import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTENT_VERSION, content, type Manifest } from "../packages/content/src/index.js";
import { HUMAN, PROFILES, playBot } from "../packages/bots/src/index.js";
import { ENGINE_VERSION } from "../packages/sim/src/index.js";
import { repin, type HistoryEntry } from "../packages/rater/src/index.js";
import { sequenceRange } from "../packages/sequencer/src/index.js";
import sequencer from "../packages/sequencer/data/sequencer.json";
import { GEN, generateDetailed, newSearchMemory, stormSurvivedIdle, templateById, type Candidate, type CandidateRecord, type GenRequest } from "../packages/generator/src/index.js";
import { bossGoal, postTuneGate, tuneDefend } from "../packages/generator/src/defendTune.js";
import { softCounterCheck } from "../packages/generator/src/counterCheck.js";
import { checkManifest, rowVerdict } from "./check-level.js";
import type { PoolRow } from "./build-levels.js";

// One-off (outpost-ops#254): re-check the generated levels removed from pack s1 (26+) against today's gates and put each
// passer into the candidate pool. No level is re-tuned or rebuilt: every gate is the generator's own function, run on the
// old manifest re-pinned to this engine and content.
//
// vite-node tools/old-levels-pool.ts -- --src <old levels/packs dir> [--jobs N] [--only s1-L026,..] [--summary]

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const argv = process.argv.slice(2);
const arg = (n: string, d?: string): string | undefined => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
// --out and --min exist for the control run on the shipped pack
const outDir = resolve(arg("--out") ?? join(root, "levels", "candidates", "pool", "old-26plus"));
const resultsDir = join(outDir, "results");
const PACKS = (arg("--packs") ?? "s1,s1-061,s1-081,s1-100,s1-110,s1-130,s1-150,s1-170").split(",");
const MIN_INDEX = Number(arg("--min", "26"));
const failGap = (JSON.parse(readFileSync(join(root, "packages", "sequencer", "data", "recipe-register.json"), "utf8")) as { settings: { failGap: number } }).settings.failGap;

/** What the old build log records about a level (tools/build-levels.ts LevelResult). */
interface Old { index: number; id: string; file: string; family: string; secondary: string | null; features: string[]; template: string; phase: string; target: number; D: number; seed: number; denseWaves?: boolean }
interface Job { pack: string; dir: string; old: Old }
interface Result {
  id: string; index: number; pack: string; family: string; secondary: string | null; goal: string; template: string;
  oldD: number; oldTarget: number; target: number; D: number | null; F: number | null;
  /** Gate name -> "pass" | "fail: why" | "-" (not run: an earlier gate already cut the level). */
  gates: Record<string, string>;
  verdict: "pool" | "cut";
  failed: string | null;
  /** Information only, not an admission gate: would today's `levels:check` ship check pass this pool level? */
  levelsCheck: string;
  seconds: number;
  row?: PoolRow;
}

export const ADMISSION = ["load", "quick", "storm", "human", "verify"] as const;
export const DEFEND_POST = ["warlord", "dgate", "rates"] as const;

function work(job: Job): Result {
  const t0 = Date.now();
  const { old } = job;
  const req0 = sequenceRange(1, old.index, [], { engine: ENGINE_VERSION });
  const planned = req0[old.index - 1]!;
  const history: HistoryEntry[] = req0.slice(0, old.index - 1).map((r) => ({ id: r.id, modules: r.modules, goal: r.goalType, template: templateById(r.template).zones.join("|") }));
  const defend = old.family === "defend" || old.secondary === "defend";
  const res: Result = {
    id: old.id, index: old.index, pack: job.pack, family: old.family, secondary: old.secondary, goal: "?", template: old.template,
    oldD: old.D, oldTarget: old.target, target: planned.target, D: null, F: null,
    gates: Object.fromEntries([...ADMISSION, ...(defend ? DEFEND_POST : [])].map((g) => [g, "-"])), verdict: "cut", failed: null, levelsCheck: "-", seconds: 0,
  };
  const done = (): Result => {
    res.failed = Object.entries(res.gates).find(([, v]) => v.startsWith("fail"))?.[0] ?? null;
    res.seconds = Math.round((Date.now() - t0) / 1000);
    return res;
  };
  const gate = (name: string, why: string | null): boolean => { res.gates[name] = why === null ? "pass" : `fail: ${why}`; return why === null; };
  let step = "load";
  try {
    const m = repin(JSON.parse(readFileSync(join(job.dir, old.file), "utf8")) as Manifest);
    res.goal = m.goal.type;
    const REF = PROFILES["good"]!;
    // the generator's loop gates that run before a candidate is verified (generator index.ts generateDetailed)
    const quick = [1, 2, 3].map((s) => playBot(m, REF, s, { content, timeBudgetSeconds: 900 }));
    gate("load", null);
    step = "quick";
    if (!gate("quick", quick.every((r) => r.won) ? null : `good bot lost ${quick.filter((r) => !r.won).length}/3 (${quick.filter((r) => !r.won).map((r) => r.reason).join(",")})`)) return done();
    step = "storm";
    const storm = m.events.some((e) => e.type === "event.hazard") ? stormSurvivedIdle(m, content) : null;
    if (!gate("storm", storm === null ? null : `storm ${storm} survived with no help`)) return done();
    step = "human";
    const wins = Array.from({ length: GEN.search.humanCheck.seeds }, (_, i) => playBot(m, HUMAN, i + 1, { content })).filter((h) => h.won).length;
    if (!gate("human", wins >= GEN.search.humanCheck.minWins ? null : `human-view bot won ${wins}/${GEN.search.humanCheck.seeds}`)) return done();
    // verify: the generator's own full check, entered through its `finish` path (no search: the old manifest is the only candidate)
    step = "verify";
    const family = old.family as keyof typeof sequencer.families;
    const fmin = old.family === "defend" ? sequencer.funThresholds.defend : sequencer.funThresholds.band;
    const req: GenRequest = {
      id: old.id, seed: old.seed, target: planned.target, family: old.family as GenRequest["family"], secondary: old.secondary as GenRequest["family"] | null,
      features: old.features, goalType: m.goal.type, modules: m.modules, template: old.template, challenges: [...sequencer.families[family].challenges],
      phase: old.phase as NonNullable<GenRequest["phase"]>, funThreshold: fmin, introduced: [],
    } as GenRequest;
    const memory = newSearchMemory();
    memory.pool.push({ m: structuredClone(m), p: 0.5, err: 0, seed: old.seed, knobs: {} });
    const recs: CandidateRecord[] = [];
    const gated: Candidate[] = [];
    generateDetailed(req, { history, memory, maxIterations: 0, finish: true, onCandidate: (c) => recs.push(c), onGated: (c) => gated.push(c) });
    const cand = gated[0];
    const last = recs[recs.length - 1];
    res.D = cand?.rating.D ?? last?.rating?.D ?? null;
    res.F = cand?.rating.F ?? last?.rating?.F ?? null;
    if (!cand) {
      const why = [...new Set(recs.flatMap((r) => r.rejects).filter((k) => k !== "offTarget"))];
      if ((res.F ?? 1) < fmin) why.push("lowFun");
      const detail = last?.why ?? (last?.idleElements?.length ? `idle: ${last.idleElements.join(", ")}` : "");
      gate("verify", `${why.join("+") || "no candidate"}${detail ? ` (${detail})` : ""}`);
      return done();
    }
    gate("verify", null);
    const out = cand.manifest;
    if (defend) {
      // post-tune gates on the level as it is (no re-tune): all three are measured
      step = "warlord";
      const c = structuredClone(out) as Manifest;
      const n = bossGoal(c);
      gate("warlord", n > 0 && out.goal.type === "boss" && (out.goal as unknown as { n: number }).n === n ? null : n > 0 ? `goal is ${out.goal.type}, not Defeat the warlord` : "last wave has no warlord");
      step = "dgate";
      gate("dgate", postTuneGate(cand.rating.D, planned.target, failGap) === null ? null : `D ${cand.rating.D.toFixed(3)} vs target ${planned.target.toFixed(3)} (failGap ${failGap})`);
      step = "rates";
      // tuneDefend with the searches and mix dial off: only its soft-counter check decides (`pool` is set where a scored wave fails it)
      const tr = tuneDefend(out, content, { modes: false, reshape: false, repin: false, prefer: () => undefined, soft: (x, k) => softCounterCheck(x, k, content) });
      gate("rates", tr.pool === undefined ? null : tr.waves.filter((w) => w.pool).map((w) => w.pool).join("; "));
    }
    if (Object.values(res.gates).every((v) => v === "pass")) {
      res.verdict = "pool";
      const r = cand.rating;
      res.row = {
        ref: `old-${old.id}`, manifest: relative(root, join(outDir, `old-${old.id}.json`)).replace(/\\/g, "/"), family: old.family, secondary: old.secondary, goal: out.goal.type,
        features: [...old.features].sort(), D: r.D, F: r.F, passedGates: true, source: old.index, seed: out.seed, dense: old.denseWaves ?? true, template: old.template,
        result: { objectives: (out.objectives ?? []) as PoolRow["result"]["objectives"], stars: cand.stars, starsByRung: cand.starsByRung, modules: out.modules, margin: r.margin, winRate: r.winRate, botsPassed: r.botsPassed, beats: r.beats, signature: r.signature },
      };
      writeFileSync(join(outDir, `old-${old.id}.json`), JSON.stringify(out, null, 2) + "\n");
      const chk = rowVerdict(checkManifest(out as unknown as Parameters<typeof checkManifest>[0], 10, 3));
      res.levelsCheck = chk.ok ? "pass" : `fail: ${chk.reasons.join("; ")}`;
    }
  } catch (e) {
    gate(step, `error: ${(e as Error).message.slice(0, 200)}`);
  }
  return done();
}

function jobs(src: string): Job[] {
  return PACKS.flatMap((pack) => {
    const dir = join(src, pack);
    const log = JSON.parse(readFileSync(join(dir, "build-log.json"), "utf8")) as Old[];
    const ids = new Set((JSON.parse(readFileSync(join(dir, "pack.json"), "utf8")) as { levels: { id: string }[] }).levels.map((l) => l.id));
    return log.filter((r) => ids.has(r.id) && r.index >= MIN_INDEX).map((old) => ({ pack, dir, old }));
  }).sort((a, b) => a.old.index - b.old.index);
}

const resultPath = (id: string): string => join(resultsDir, `${id}.json`);

/** rows.json (the pool, sorted by ref) and summary.md from the per-level result files. */
function summarize(all: Job[]): void {
  const rs = all.flatMap((j) => (existsSync(resultPath(j.old.id)) ? [JSON.parse(readFileSync(resultPath(j.old.id), "utf8")) as Result] : []));
  const rows = rs.flatMap((r) => (r.row ? [r.row] : [])).sort((a, b) => (a.ref < b.ref ? -1 : 1));
  writeFileSync(join(outDir, "rows.json"), JSON.stringify(rows, null, 2) + "\n");
  const fam = (r: Result) => (r.secondary ? `${r.family}+${r.secondary}` : r.family);
  const lines = [
    `Engine ${ENGINE_VERSION}, content ${CONTENT_VERSION}. ${rs.length} of ${all.length} levels measured: ${rows.length} pool, ${rs.length - rows.length} cut.`, "",
    "| family | levels | pool | cut |", "|---|---|---|---|",
    ...[...new Set(rs.map(fam))].sort().map((f) => { const xs = rs.filter((r) => fam(r) === f); const p = xs.filter((r) => r.verdict === "pool").length; return `| ${f} | ${xs.length} | ${p} | ${xs.length - p} |`; }),
    "", "First failing gate, cut levels:", "", "| gate | levels |", "|---|---|",
    ...[...new Set(rs.map((r) => r.failed).filter(Boolean))].map((g) => `| ${g} | ${rs.filter((r) => r.failed === g).length} |`),
    "", "| level | family | goal | template | D | F | target | verdict | first failing gate | other failing gates | levels:check |", "|---|---|---|---|---|---|---|---|---|---|---|",
    ...rs.map((r) => {
      const bad = Object.entries(r.gates).filter(([, v]) => v.startsWith("fail"));
      const esc = (s: string) => s.replace(/\|/g, "/");
      return `| ${r.id} | ${fam(r)} | ${r.goal} | ${r.template} | ${r.D?.toFixed(3) ?? "-"} | ${r.F?.toFixed(3) ?? "-"} | ${r.target.toFixed(2)} | ${r.verdict} | ${bad[0] ? esc(`${bad[0][0]} ${bad[0][1].slice(6)}`) : ""} | ${esc(bad.slice(1).map(([k, v]) => `${k} ${v.slice(6)}`).join("; "))} | ${esc(r.levelsCheck)} |`;
    }),
  ];
  writeFileSync(join(outDir, "summary.md"), lines.join("\n") + "\n");
  console.log(lines.slice(0, 1).join("\n"));
}

async function main(): Promise<void> {
  const src = resolve(arg("--src")!);
  const all = jobs(src);
  mkdirSync(resultsDir, { recursive: true });
  const only = arg("--only")?.split(",");
  const todo = argv.includes("--summary") ? [] : all.filter((j) => (only ? only.includes(j.old.id) : !existsSync(resultPath(j.old.id))));
  const n = Number(arg("--jobs", "8"));
  const t0 = Date.now();
  console.log(`${all.length} old levels, ${todo.length} to run, ${n} jobs`);
  const queue = [...todo];
  const viteNode = join(root, "node_modules", "vite-node", "vite-node.mjs");
  await Promise.all(Array.from({ length: Math.min(n, todo.length) }, async () => {
    while (queue.length > 0) {
      const j = queue.shift()!;
      await new Promise<void>((ok) => {
        const ch = spawn(process.execPath, [viteNode, fileURLToPath(import.meta.url), "--", "--worker", JSON.stringify(j), "--out", outDir], { cwd: root, stdio: ["ignore", "inherit", "inherit"] });
        ch.on("close", () => ok());
      });
      const r = existsSync(resultPath(j.old.id)) ? (JSON.parse(readFileSync(resultPath(j.old.id), "utf8")) as Result) : null;
      console.log(r ? `${r.id} ${r.family} ${r.verdict}${r.failed ? ` [${r.failed}] ${r.gates[r.failed]!.slice(6, 120)}` : ""} ${r.seconds}s` : `${j.old.id} WORKER CRASHED`);
    }
  }));
  summarize(all);
  console.log(`${((Date.now() - t0) / 1000).toFixed(0)} s wall`);
}

if (argv.includes("--worker")) {
  const job = JSON.parse(arg("--worker")!) as Job;
  mkdirSync(resultsDir, { recursive: true });
  writeFileSync(resultPath(job.old.id), JSON.stringify(work(job), null, 2) + "\n");
} else void main();
