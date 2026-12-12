import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LADDER } from "../packages/bots/src/index.js";
import { HS, checkManifest, mergeSeedResults, rowVerdict, runSeedTask, seedTasks, shippedPacks, type Row, type SeedResult } from "./check-level.js";
import { marsGreenhouse } from "../packages/skins/src/index.js";
import { lintStory, type StoryManifest } from "./story-lint.js";
import { repeatRunsInOrder } from "./variety-pass.js";
import { QUICK_LABEL, pickLevels, planRun } from "./regress-quick.js";

// pnpm levels:check [--pack levels/packs/s1 | levels/story | --all (every pack in levels/packs/index.json)] [--jobs N] [--seeds 10] [--others 3] [--strict-stars] [--no-cache]
//                    [--levels id,id] only those levels (no cache write); [--quick]  fast look while tuning (3/1 seeds, only named or git-changed levels, no cache); never a ship check
//
// Bot regression over a shipped pack: every level replayed by the whole ladder (10 seeds for the
// reference bot, 3 for each other rung). Fails when any run stalls or the reference bot does not win
// every seed with at least 20% margin. Also reports levels per family and the star distribution
// (REDESIGN-R2 �6): mean stars per rung per family, and the good bot's share of three-star runs.
//
// Human-view rung (BACKLOG-R4 Batch 2): the human-view bot replays the generator's star seeds
// (generator.json humanStars). A level fails when its human mean stars fall more than regressTolerance
// below the mean recorded at generation (rating.stars.human), or when a star objective is earned on
// fewer than minEarned seeds. Levels generated before that rule carry no record: they are reported
// and only fail with --strict-stars.
//
// Result cache (outpost-ops#245): each level's row is saved in levels/check-cache/<pack>.json under a key made
// from the level file, the code the replay runs (sim, bots, content, generator loops + data, this tool) and
// the seed counts. A later run reuses rows whose key is unchanged and replays only the rest. --no-cache
// replays every level (use it when identical results before/after a pure speed-up are the proof).

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const argv = process.argv.slice(2);
const arg = (n: string, d?: string) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const base = process.env["INIT_CWD"] ?? process.cwd();
const strictStars = argv.includes("--strict-stars");
const packDir = ((p: string) => (isAbsolute(p) ? p : resolve(base, p)))(arg("--pack", "levels/packs/s1")!);

function checkLevel(file: string, refSeeds: number, otherSeeds: number): Row {
  return checkManifest(JSON.parse(readFileSync(join(packDir, file), "utf8")) as { id: string; family?: string }, refSeeds, otherSeeds);
}

/** Hash of every source and data file the replay depends on; any change re-runs every level. */
function codeHash(): string {
  const h = createHash("sha256");
  const dirs = ["packages/sim/src", "packages/bots/src", "packages/bots/data", "packages/content/src", "packages/content/data", "packages/generator/data"];
  const files = [...dirs.flatMap((d) => existsSync(join(root, d))
    ? readdirSync(join(root, d), { recursive: true }).map((f) => join(d, String(f))).filter((f) => /\.(ts|json)$/.test(f))
    : []), "packages/generator/src/loops.ts", "tools/regress-levels.ts", "tools/check-level.ts"].map((f) => f.replace(/\\/g, "/")).sort();
  for (const f of files) h.update(f).update("\0").update(readFileSync(join(root, f))).update("\0");
  return h.digest("hex");
}

/** Files git shows as changed against origin/main, plus untracked ones (for --quick without --levels). */
function changedFiles(): string[] {
  const git = (a: string[]) => { try { return execFileSync("git", a, { cwd: root, encoding: "utf8" }).split(/\r?\n/).filter(Boolean); } catch { return []; } };
  return [...git(["diff", "--name-only", "origin/main"]), ...git(["ls-files", "--others", "--exclude-standard"])];
}

interface Cache { rows: Record<string, { key: string; row: Row }> }

function runChild(args: string[]): Promise<string> {
  const viteNode = join(root, "node_modules", "vite-node", "vite-node.mjs");
  return new Promise((ok) => {
    const ch = spawn(process.execPath, [viteNode, fileURLToPath(import.meta.url), "--", ...args], { cwd: root, stdio: ["ignore", "pipe", "inherit"] });
    let out = "";
    ch.stdout.on("data", (b: Buffer) => { out += b.toString(); });
    ch.on("close", () => ok(out));
  });
}

async function main(): Promise<void> {
  // a folder of hand-made levels with no pack.json (levels/story) replays every manifest in it
  const pack = existsSync(join(packDir, "pack.json"))
    ? JSON.parse(readFileSync(join(packDir, "pack.json"), "utf8")) as { id: string; levels: { id: string; file: string; goal?: string; template?: string }[] }
    : { id: basename(packDir), levels: readdirSync(packDir).filter((f) => f.endsWith(".json")).sort().map((f) => ({ id: f.replace(/\.json$/, ""), file: f, goal: undefined as string | undefined, template: undefined as string | undefined })) };
  // pack order check (warning only): runs of the same goal kind / layout template in play order
  for (const o of repeatRunsInOrder(pack.levels.flatMap((l) => (l.goal ? [{ id: l.id, goal: l.goal, template: l.template }] : [])))) {
    console.log(`WARN pack-order ${o.kind} "${o.value}" x${o.ids.length}: ${o.ids.join(", ")}`);
  }
  const jobs = Number(arg("--jobs", String(Math.max(1, cpus().length - 2))));
  const plan = planRun(argv);
  const { seeds, others, useCache } = plan;
  const t0 = Date.now();
  if (plan.quick) console.log(`${QUICK_LABEL}\n`);
  const files = pickLevels(pack.levels, plan, plan.quick && !plan.only ? changedFiles() : []).map((l) => l.file);
  if (plan.quick && files.length === 0) { console.log("quick: no level named (--levels id,id) and none changed vs origin/main; nothing replayed"); return; }
  // story lint (outpost-ops#345): warnings only for now, never a failure; printed for hand-built story levels
  if (pack.id === "story") {
    const tips = { module: marsGreenhouse.text.moduleTips, kiln: marsGreenhouse.text.kilnTips ?? {} };
    const warns = files.flatMap((f) => lintStory(JSON.parse(readFileSync(join(packDir, f), "utf8")) as StoryManifest, tips));
    for (const w of warns) console.log(`WARN story-lint ${w.level} [${w.rule}] ${w.message}`);
    const per = files.map((f) => f.replace(/\.json$/, "")).map((id) => `${id}=${warns.filter((w) => w.level === id).length}`);
    console.log(`story lint: ${warns.length} warnings (not failures yet) ${per.join(" ")}\n`);
  }
  const cacheDir = join(root, "levels", "check-cache");
  const cachePath = join(cacheDir, `${pack.id}.json`);
  let cache: Cache = { rows: {} };
  if (useCache && existsSync(cachePath)) { try { cache = JSON.parse(readFileSync(cachePath, "utf8")) as Cache; } catch { console.log("check cache unreadable, replaying every level"); } }
  const code = codeHash();
  const keyOf = (f: string) => createHash("sha256").update(code).update(`|${seeds}|${others}|`).update(readFileSync(join(packDir, f))).digest("hex");
  const keys = new Map(files.map((f) => [f, keyOf(f)]));
  const rows: Row[] = [];
  const reused = new Set<string>();
  const todo: string[] = [];
  for (const f of files) {
    const c = useCache ? cache.rows[f] : undefined;
    if (c && c.key === keys.get(f)) { rows.push(c.row); reused.add(c.row.id); } else todo.push(f);
  }
  const fileOfId = new Map<string, string>();
  for (const f of todo) fileOfId.set((JSON.parse(readFileSync(join(packDir, f), "utf8")) as { id: string }).id, f);
  const chunks: string[][] = Array.from({ length: jobs }, () => []);
  todo.forEach((f, i) => chunks[i % jobs]!.push(f));
  if (todo.length >= jobs) {
    await Promise.all(chunks.filter((c) => c.length > 0).map(async (c) => {
      const out = await runChild(["--worker", "--pack", packDir, "--files", c.join(","), "--seeds", seeds, "--others", others]);
      for (const line of out.split(/\r?\n/)) if (line.startsWith("ROW ")) rows.push(JSON.parse(line.slice(4)) as Row);
    }));
  } else if (todo.length > 0) {
    // fewer levels than jobs: spread every bot seed of every level over the workers, then merge per level in seed order
    const nTasks = seedTasks(Number(seeds), Number(others)).length;
    const slots: string[][] = Array.from({ length: jobs }, () => []);
    let k = 0;
    for (let i = 0; i < nTasks; i++) for (const f of todo) slots[k++ % jobs]!.push(`${f}:${i}`);
    const got = new Map<string, SeedResult[]>(todo.map((f) => [f, new Array<SeedResult>(nTasks)]));
    const tSeed = Date.now();
    await Promise.all(slots.filter((c) => c.length > 0).map(async (c) => {
      const out = await runChild(["--worker-seeds", "--pack", packDir, "--tasks", c.join(","), "--seeds", seeds, "--others", others]);
      for (const line of out.split(/\r?\n/)) if (line.startsWith("SEED ")) { const x = JSON.parse(line.slice(5)) as { f: string; i: number; r: SeedResult }; got.get(x.f)![x.i] = x.r; }
    }));
    for (const f of todo) {
      const rs = got.get(f)!;
      if (Array.from({ length: nTasks }).some((_, i) => rs[i] === undefined)) continue; // a worker died: the level counts as missing
      rows.push(mergeSeedResults(JSON.parse(readFileSync(join(packDir, f), "utf8")) as { id: string; family?: string }, Number(seeds), Number(others), rs, (Date.now() - tSeed) / 1000));
    }
  }
  // save every row this run holds (fresh or reused) under its current key; levels no longer in the pack drop out
  const next: Cache = { rows: {} };
  for (const r of rows) {
    const f = reused.has(r.id) ? files.find((x) => cache.rows[x]?.row.id === r.id) : fileOfId.get(r.id);
    if (f) next.rows[f] = { key: keys.get(f)!, row: r };
  }
  if (!plan.quick && !plan.only) { // a quick or named-levels run holds only part of the pack: never overwrite the full-run cache with it
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(cachePath + ".tmp", JSON.stringify(next));
    renameSync(cachePath + ".tmp", cachePath);
  }
  if (useCache) console.log(`check cache: ${reused.size} reused, ${todo.length} replayed (--no-cache replays every level)\n`);
  rows.sort((a, b) => (a.id < b.id ? -1 : 1));
  let bad = 0, starBad = 0;
  for (const r of rows) {
    const h = r.human;
    const ok = rowVerdict(r, strictStars, argv.includes("--stars-report-only")).ok;
    if (!ok) bad++;
    if (h.miss !== "") starBad++;
    const hs = ` human=${h.mean.toFixed(1)}${h.recorded !== null ? `(rec ${h.recorded.toFixed(1)})` : ""} [${h.earned.map((e) => `${e.kind} ${e.n}/${HS.seeds}`).join(", ")}]${h.miss ? ` MISS ${h.miss}` : ""}`;
    console.log(`${ok ? "ok  " : "FAIL"} ${r.id} ${r.family} refMin=${r.refMinMargin.toFixed(2)} wins=${LADDER.map((p) => (r.wins[p.name] ?? 0).toFixed(2)).join("/")} stars=${LADDER.map((p) => (r.stars[p.name] ?? 0).toFixed(1)).join("/")}${hs}${r.stalls.length ? " stalls=" + r.stalls.join(",") : ""}${r.loopBad.length ? " LOOP " + r.loopBad.join(",") : ""} ${reused.has(r.id) ? "cached" : `${r.seconds.toFixed(0)}s`}`);
  }
  console.log("\nper family (levels; mean stars good/average/weak/novice/floor; good 3-star share; good win share):");
  for (const f of [...new Set(rows.map((r) => r.family))]) {
    const xs = rows.filter((r) => r.family === f);
    const mean = (k: string) => (xs.reduce((a, r) => a + (r.stars[k] ?? 0), 0) / xs.length).toFixed(2);
    const three = (xs.reduce((a, r) => a + r.goodThree, 0) / xs.length).toFixed(2);
    const win = (xs.reduce((a, r) => a + (r.wins["good"] ?? 0), 0) / xs.length).toFixed(2);
    console.log(`  ${f}: ${xs.length}; ${LADDER.map((p) => mean(p.name)).join("/")}; ${three}; ${win}`);
  }
  const dist: Record<number, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
  for (const r of rows) dist[Math.round(r.stars["weak"] ?? 0)]!++;
  const unrec = rows.filter((r) => r.human.recorded === null).length;
  console.log(`human-view rung: ${rows.length - starBad}/${rows.length} levels meet the star bar (each star on ${HS.minEarned}/${HS.seeds} seeds, one three-star seed); ${unrec} levels predate the rule${strictStars ? "" : " (reported, not failed; --strict-stars fails them)"}; mean human stars ${(rows.reduce((a, r) => a + r.human.mean, 0) / Math.max(1, rows.length)).toFixed(2)}`);
  console.log(`median-bot (weak) mean stars per level, rounded: ${JSON.stringify(dist)}; levels where the good bot averages >= 2.5 stars: ${rows.filter((r) => (r.stars["good"] ?? 0) >= 2.5).length}/${rows.length}`);
  const missing = files.length - rows.length;
  console.log(`\n${pack.id}: ${rows.length} levels replayed, ${bad} failing, ${missing} missing, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (plan.quick) console.log(`\n${QUICK_LABEL}`);
  if (bad > 0 || missing > 0) process.exitCode = 1;
}

// --all: stalls and infeasible levels fail; human-star misses in older packs are printed, not failed (--stars-report-only). Every pack in levels/packs/index.json, one after the other, each with its own cache; fails when any pack fails (outpost-ops#100)
async function allPacks(): Promise<void> {
  const viteNode = join(root, "node_modules", "vite-node", "vite-node.mjs");
  const forwarded = argv.filter((a, i) => a !== "--all" && !(argv[i - 1] === "--pack") && a !== "--pack");
  let failed = 0;
  for (const dir of shippedPacks(join(root, "levels"))) {
    console.log(`\n=== ${basename(dir)} ===`);
    const code = await new Promise<number>((ok) => spawn(process.execPath, [viteNode, fileURLToPath(import.meta.url), "--", ...forwarded, "--stars-report-only", "--pack", dir], { cwd: root, stdio: "inherit" }).on("close", (c) => ok(c ?? 1)));
    if (code !== 0) failed++;
  }
  console.log(`\nall shipped packs: ${failed} failing pack(s)`);
  if (failed > 0) process.exitCode = 1;
}

if (argv.includes("--worker-seeds")) {
  const ms = new Map<string, unknown>();
  for (const t of arg("--tasks")!.split(",")) {
    const [f, i] = t.split(":") as [string, string];
    if (!ms.has(f)) ms.set(f, JSON.parse(readFileSync(join(packDir, f), "utf8")));
    const task = seedTasks(Number(arg("--seeds")), Number(arg("--others")))[Number(i)]!;
    process.stdout.write(`SEED ${JSON.stringify({ f, i: Number(i), r: runSeedTask(ms.get(f), task) })}\n`);
  }
} else if (argv.includes("--worker")) {
  for (const f of arg("--files")!.split(",")) process.stdout.write(`ROW ${JSON.stringify(checkLevel(f, Number(arg("--seeds")), Number(arg("--others"))))}\n`);
} else if (argv.includes("--all")) void allPacks();
else void main();
