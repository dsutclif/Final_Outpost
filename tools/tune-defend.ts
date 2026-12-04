import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { content } from "../packages/content/src/index.js";
import { tuneDefend, tuneTable } from "../packages/generator/src/defendTune.js";

// Defend counters B4 (outpost-ops#474/#470/#471): the scripted tuning method for one defend level, unattended (no LLM, no
// hand edit per level; see packages/generator/src/defendTune.ts). Sizes the waves in order on the whole level (maxLive 1, never
// past 0.9 x the best strategy's hold), runs the choice check on the waves every strategy can afford its first purchase
// before, and appends one verdict line per level to results.jsonl.
//   pnpm exec vite-node tools/tune-defend.ts -- manifest.json [--level 21] [--search-seeds 1] [--seeds 4] [--no-modes] [--no-gate] [--per-mode]
//     [--outdir C:/Users/dougl/fo-tune-data/defend/ladder] [--tag name] [--results results.jsonl] [--json out.json] [--out tuned.json]
// --per-mode (Phase 4): each mode's stand-in plays that mode's version of the level (its "modes" overlay, applyModeOverlay) instead of the fixture multipliers;
// the sizing rule is a hook (TuneOptions.modeSizes -> setWaveModeSizes), none is built in yet.
// Ladder (outpost-ops#273): pile stock by arithmetic, then per wave a converging hold search (double to the first loss, bisect to x1.10), counter separation >= 1.25,
// every measurement logged to <outdir>/<tag>-holds.jsonl, then the success grid (Cadet weak, Pilot average, Captain human) and the drop-one test.
const args = process.argv.slice(2).filter((a) => a !== "--");
const sv = (n: string): string | undefined => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const val = (n: string, d: number): number => (sv(n) === undefined ? d : Number(sv(n)));
const flagged = new Set(["--json", "--out", "--results"].map((f) => args.indexOf(f) + 1).filter((i) => i > 0));
const file = args.find((a, i) => a.endsWith(".json") && !flagged.has(i))!;
const m = JSON.parse(readFileSync(file, "utf8"));
const seeds = val("seeds", 4);
const t0 = Date.now();
const outdir = sv("outdir") ?? "C:/Users/dougl/fo-tune-data/defend/ladder";
mkdirSync(outdir, { recursive: true });
const tag = sv("tag") ?? `L${sv("level") ?? "x"}`;
const holdLog = `${outdir}/${tag}-holds.jsonl`;
let sha = "";
try { sha = execSync("git rev-parse --short=8 HEAD", { encoding: "utf8" }).trim() + (execSync("git status --porcelain -- packages tools", { encoding: "utf8" }).trim() ? "+dirty" : ""); } catch { /* not a checkout */ }
// Fingerprint (Phase 1): every logged number carries the commit, the content hash, the input level file and the run settings (the bot and seed are on each record).
const fp = { sha, content: createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 12), file: createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 12), searchSeeds: String(val("search-seeds", 1)) };
const r = tuneDefend(m, content, {
  searchSeeds: val("search-seeds", 1), ...(sv("growth") ? { growth: Number(sv("growth")) } : {}), seeds, holdMargin: val("margin", 0.8), reshape: !args.includes("--keep-shapes"), modes: !args.includes("--no-modes"), perMode: args.includes("--per-mode"), gate: !args.includes("--no-gate"),
  fingerprint: fp,
  log: (x) => appendFileSync(holdLog, JSON.stringify({ at: new Date().toISOString(), ...x }) + "\n"),
  onWave: (w) => console.log(`w${w.k} ${w.shape ?? "-"}  ${Object.entries(w.holds).map(([s, h]) => `${s[0]} ${h.censored === "lo" ? "<" : h.censored === "hi" ? ">=" : ""}${h.hold.toFixed(2)}`).join("  ")}  full ${w.full ? w.full.hold.toFixed(2) : "-"}  final ${w.final.toFixed(2)} budget ${w.budget} ${w.scored ? "scored" : "unscored"} ${JSON.stringify(w.counts)} ${w.notes.join("; ")}  (${((Date.now() - t0) / 1000).toFixed(0)} s)`),
});
console.log(`level dial ${r.dial === undefined ? "-" : r.dial.toFixed(3)}`);
console.log(r.warnings.length ? `LOUD WARNINGS (${r.warnings.length}):\n${r.warnings.map((w) => `  ${w}`).join("\n")}` : "loud warnings: none");
for (const x of r.modes ?? []) console.log(`run log ${x.mode}: warlord reached ${x.warlord.reached}, 2+ guards ${x.warlord.guards2}; deaths by wave [${x.deaths.join(",")}]; goal unmet ${x.goalUnmet}; guards unaffordable at the warlord ${x.guardsUnaffordable}; peak live ${x.peakLive}; ${x.capSeconds.toFixed(1)} s/run at the live cap`);
console.log(`pile stock ${r.gate ? `${r.gate.stock} (${r.gate.piles} piles, gate ${r.gate.ok ? "ok" : "FAIL"})` : "unchanged"}`);
if (r.gate) console.log(r.gate.rows.map((x) => `  wave ${x.k} ${x.counter.split("_")[0]}: need ${x.need.toFixed(1)}, budget ${x.budget}`).join("\n"));
for (const x of r.modes ?? []) console.log(`mode ${x.mode} (${x.bot}): clear ${x.wins}/${x.runs} = ${(100 * x.rate).toFixed(0)}% vs ${(100 * x.target).toFixed(0)}% ${x.pass ? "PASS" : "FAIL"}${x.decided ? "" : " (undecided at run cap)"}; stars 2+ ${(100 * x.stars.two).toFixed(0)}%, 3 ${(100 * x.stars.three).toFixed(0)}%${x.stars.scorable ? "" : " (not scorable)"}`);
console.log(`\n${r.id}\n\n${tuneTable(r)}`);
const res = sv("results") ?? `${outdir}/results.jsonl`;
mkdirSync(dirname(res), { recursive: true });
const line = {
  at: new Date().toISOString(), level: sv("level") ? Number(sv("level")) : null, id: r.id, file, sha, seeds,
  pass: r.verdict.pass, scored: r.waves.filter((w) => w.scored).map((w) => w.k),
  waves: r.waves.map((w) => ({ k: w.k, shape: w.shape ?? null, notes: w.notes, holds: Object.fromEntries(Object.entries(w.holds).map(([s, h]) => [s, Math.round(h.hold * 100) / 100])), final: Math.round(w.final * 100) / 100, scored: w.scored })),
  fp, warnings: r.warnings, dial: r.dial ?? null,
  verdict: r.verdict.verdict, pileStock: r.gate?.stock ?? null, gateOk: r.gate?.ok ?? null, modes: r.modes ?? null, seconds: Math.round((Date.now() - t0) / 1000),
};
appendFileSync(res, JSON.stringify(line) + "\n");
if (sv("json")) writeFileSync(sv("json")!, JSON.stringify({ ...line, result: r.waves, rules: r.rules }, null, 1) + "\n");
if (sv("out")) writeFileSync(sv("out")!, JSON.stringify(r.manifest, null, 1) + "\n");

// B5: replay the tuned level whole. The full planner bot ("good", no strategy) must win it; the only-X bots show the choice; kill shares per defence.
import { playBot, onlyProfile, withoutProfile, FULL_BOT } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
{
  // Phase 1: drop-one is a core gate (framework report): replay the core level, every wave at its tuned size before the dial.
  const core = (r.core ?? r.manifest) as any;
  const lastT = Math.max(0, ...(core["waves"] as any[]).map((w: any) => Number(w["t"] ?? 0)));
  const rep: Record<string, { won: number; runs: number; kills: number; by: Record<string, number>; dmg: Record<string, number> }> = {};
  const bots: [string, any][] = [["full", FULL_BOT], ["only-turrets", onlyProfile("turrets")], ["only-guards", onlyProfile("guards")], ["only-drones", onlyProfile("drones")], ["without-turrets", withoutProfile("turrets")], ["without-guards", withoutProfile("guards")], ["without-drones", withoutProfile("drones")]];
  for (const [s, prof] of bots) {
    const a = (rep[s] = { won: 0, runs: 0, kills: 0, by: {} as Record<string, number>, dmg: {} as Record<string, number> });
    for (let sd = 1; sd <= seeds; sd++) {
      const x = playBot(core, prof, sd, { maxTicks: Math.round((lastT + 900) * TPS) });
      a.runs++; if (x.won) a.won++;
      a.kills += x.runStats.kills ?? 0;
      for (const [k, n] of Object.entries(x.dmgBy ?? {})) a.dmg[k] = (a.dmg[k] ?? 0) + n;
      for (const [k, n] of Object.entries(x.trace.killsBy ?? {})) a.by[k] = (a.by[k] ?? 0) + (n as number);
    }
  }
  console.log(`\nreplay of the ${r.core ? "core level (before the dial)" : "tuned level"} (whole level, same seeds):`);
  for (const [s, a] of Object.entries(rep)) console.log(`  ${s}: won ${a.won}/${a.runs}; kills ${a.kills}; kills ${Object.entries(a.by).map(([k, n]) => `${k} ${(100 * n / Math.max(1, a.kills)).toFixed(0)}%`).join(" ")}; damage (player=hero, structure=towers, resident=guards, troop=drones) ${Object.entries(a.dmg).map(([k, n]) => `${k} ${(100 * n / Math.max(1, Object.values(a.dmg).reduce((p, q) => p + q, 0))).toFixed(0)}%`).join(" ")}`);
  const won = (k: string) => rep[k]!.won, runs = rep["full"]!.runs;
  const dropOne = won("full") === runs && ["turrets", "guards", "drones"].every((d) => won(`without-${d}`) === 0);
  console.log(`drop-one test: ${dropOne ? "PASS" : "FAIL"} (full ${won("full")}/${runs}; without turrets ${won("without-turrets")}, guards ${won("without-guards")}, drones ${won("without-drones")})`);
  console.log(`LEVEL ${r.verdict.pass && dropOne && (r.modes ?? []).every((x) => x.pass) ? "PASS" : "FAIL"}: choice ${r.verdict.pass ? "ok" : "FAIL"}, drop-one ${dropOne ? "ok" : "FAIL"}, modes ${(r.modes ?? []).map((x) => `${x.mode} ${x.pass ? "ok" : "FAIL"}`).join(" ")}, ${Math.round((Date.now() - t0) / 1000)} s`);
  if (sv("json")) writeFileSync(sv("json")!.replace(/\.json$/, "-replay.json"), JSON.stringify(rep, null, 1) + "\n");
}
