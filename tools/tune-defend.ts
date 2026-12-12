import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { content } from "../packages/content/src/index.js";
import { rateReport, rateTable, tuneDefend } from "../packages/generator/src/defendTune.js";
import { softCounterCheck, type SoftAxis } from "../packages/generator/src/counterCheck.js";

// Defend rates (S9a, outpost-ops#525): the scripted tuning method for one defend level, unattended (no LLM, no hand edit per level; see packages/generator/src/defendTune.ts).
// Per wave: the soft-counter check (H of the counter vs the best wrong bot), the mix step, the calculator-seeded rate capped by H(counter); then the Pilot f search and the
// Cadet / Captain rateScale searches, the choice rows, the pad re-check and the boss goal. Counts are the same in every mode; `gap` is never written.
//   pnpm exec vite-node tools/tune-defend.ts -- manifest.json [--level 21] [--no-modes] [--no-gate] [--no-soft] [--axis s7|rate] [--keep-shapes]
//     [--min-runs 5] [--max-runs 30] [--peak-live 200] [--no-star-rows]
//     [--outdir C:/Users/dougl/fo-tune-data/defend-rates] [--tag name] [--results results.jsonl] [--json out.json] [--out tuned.json]
// Every stand-in run is logged to <outdir>/<tag>-holds.jsonl with the fingerprint (commit, content hash, input file); one verdict line per level goes to results.jsonl.
const args = process.argv.slice(2).filter((a) => a !== "--");
const sv = (n: string): string | undefined => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const val = (n: string, d: number): number => (sv(n) === undefined ? d : Number(sv(n)));
const flagged = new Set(["--json", "--out", "--results", "--outdir", "--tag", "--level", "--axis", "--growth", "--min-runs", "--max-runs", "--peak-live"].map((f) => args.indexOf(f) + 1).filter((i) => i > 0));
const file = args.find((a, i) => a.endsWith(".json") && !flagged.has(i))!;
const m = JSON.parse(readFileSync(file, "utf8"));
const t0 = Date.now();
const outdir = sv("outdir") ?? "C:/Users/dougl/fo-tune-data/defend-rates";
mkdirSync(outdir, { recursive: true });
const tag = sv("tag") ?? `L${sv("level") ?? "x"}`;
const holdLog = `${outdir}/${tag}-holds.jsonl`;
const axis = (sv("axis") ?? "s7") as SoftAxis;
let sha = "";
try { sha = execSync("git rev-parse --short=8 HEAD", { encoding: "utf8" }).trim() + (execSync("git status --porcelain -- packages tools", { encoding: "utf8" }).trim() ? "+dirty" : ""); } catch { /* not a checkout */ }
const fp = { sha, content: createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 12), file: createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 12), axis };
const r = tuneDefend(m, content, {
  ...(sv("growth") ? { growth: Number(sv("growth")) } : {}), reshape: !args.includes("--keep-shapes"), modes: !args.includes("--no-modes"), gate: !args.includes("--no-gate"),
  starRows: !args.includes("--no-star-rows"), peakLiveMax: val("peak-live", 200), modeMinRuns: val("min-runs", 5), modeMaxRuns: val("max-runs", 30),
  ...(args.includes("--no-soft") ? {} : { soft: (x, k) => softCounterCheck(x, k, content, { axis }) }),
  fingerprint: fp,
  log: (x) => appendFileSync(holdLog, JSON.stringify({ at: new Date().toISOString(), ...x }) + "\n"),
  onWave: (w) => console.log(`w${w.k} ${w.shape}  seed ${w.seed.r0.toFixed(2)} (${w.seed.by})  cap ${w.cap.toFixed(2)}  rate ${w.rate.toFixed(3)}  soft ${w.soft ? (w.soft.untestable ? "untestable" : `ratio ${w.soft.ratio?.toFixed(2)} ${w.soft.pass ? "ok" : "FAIL"}`) : "-"}  mix ${w.mix.length}${w.pool ? `  POOL ${w.pool}` : ""}`),
});
console.log(r.warnings.length ? `LOUD WARNINGS (${r.warnings.length}):\n${r.warnings.map((w) => `  ${w}`).join("\n")}` : "loud warnings: none");
for (const c of r.calls) console.log(`call: ${c}`);
for (const [md, s] of Object.entries(r.scale)) console.log(`scale ${md}: ${s.value} (seed ${s.seed}, max ${s.max}${s.censored ? `, censored ${s.censored}` : ""})`);
for (const x of r.modes ?? []) console.log(`mode ${x.mode} (${x.bot}): clear ${x.wins}/${x.runs} = ${(100 * x.rate).toFixed(0)}% vs ${(100 * x.target).toFixed(0)}% ${x.pass ? "PASS" : "FAIL"}${x.decided ? "" : " (undecided at run cap)"}; stars 2+ ${(100 * x.stars.two).toFixed(0)}% 3 ${(100 * x.stars.three).toFixed(0)}% (star rows ${x.starPass === null ? "not gated" : x.starPass ? "ok" : "FAIL"}); peak live ${x.peakLive}, cap seconds ${x.capSeconds.toFixed(1)}; deaths by wave [${x.deaths.join(",")}]; goal unmet ${x.goalUnmet}`);
if (r.prep) console.log(`levers: prep +${r.prep.seconds} s, pile stock +${r.prep.stock} per pile, reward [${r.prep.rewards?.join(",") ?? ""}]${r.prep.steps.map((x) => `\n  ${x}`).join("")}`);
for (const [i, rows] of (r.pads.rounds ?? []).entries()) console.log(`pad lever round ${i + 1} at final rates: ${rows.map((x) => `w${x.k} opened [${x.opened.join(",")}] +${x.shifted} s`).join("; ")}`);
console.log(`wave starts ${(r.manifest["waves"] as any[]).map((w: any) => w["t"]).join(" ")}; peak-live bound ${r.peakLiveMax ?? "-"}`);
console.log(`pile stock ${r.gate ? `${r.gate.stock} (${r.gate.piles} piles, gate ${r.gate.ok ? "ok" : "FAIL"})` : "unchanged"}`);
console.log(`\n${r.id}\n\n${rateTable(r)}`);
const res = sv("results") ?? `${outdir}/results.jsonl`;
mkdirSync(dirname(res), { recursive: true });
const rep = rateReport(r);
const line = {
  at: new Date().toISOString(), level: sv("level") ? Number(sv("level")) : null, id: r.id, file, sha, fp,
  pass: r.pool === undefined && (r.modes ?? []).every((x) => x.pass), pool: r.pool ?? null, scored: r.waves.filter((w) => w.scored).map((w) => w.k),
  waves: rep.waves, scale: r.scale, warnings: r.warnings, calls: r.calls, pileStock: r.gate?.stock ?? null, gateOk: r.gate?.ok ?? null, modes: rep.modes,
  seconds: Math.round((Date.now() - t0) / 1000),
};
appendFileSync(res, JSON.stringify(line) + "\n");
if (sv("json")) writeFileSync(sv("json")!, JSON.stringify({ ...line, report: rep }, null, 1) + "\n");
if (sv("out")) writeFileSync(sv("out")!, JSON.stringify(r.manifest, null, 1) + "\n");

// Replay the tuned level whole (counts are the same in every mode): the full planner bot must win it, and each drop-one bot must lose it.
import { playBot, onlyProfile, withoutProfile, FULL_BOT } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
{
  const seeds = 4;
  const core = r.manifest as any;
  const lastT = Math.max(0, ...(core["waves"] as any[]).map((w: any) => Number(w["t"] ?? 0)));
  const rep2: Record<string, { won: number; runs: number }> = {};
  const bots: [string, any][] = [["full", FULL_BOT], ["without-turrets", withoutProfile("turrets")], ["without-guards", withoutProfile("guards")], ["without-drones", withoutProfile("drones")], ["only-turrets", onlyProfile("turrets")], ["only-guards", onlyProfile("guards")], ["only-drones", onlyProfile("drones")]];
  for (const [s, prof] of bots) {
    const a = (rep2[s] = { won: 0, runs: 0 });
    for (let sd = 1; sd <= seeds; sd++) { const x = playBot(core, prof, sd, { maxTicks: Math.round((lastT + 900) * TPS) }); a.runs++; if (x.won) a.won++; }
  }
  console.log(`\nreplay of the tuned level (Pilot rates, same seeds): ${Object.entries(rep2).map(([s, a]) => `${s} ${a.won}/${a.runs}`).join("; ")}`);
  const won = (k: string) => rep2[k]!.won, runs = rep2["full"]!.runs;
  const dropOne = won("full") === runs && ["turrets", "guards", "drones"].every((d) => won(`without-${d}`) === 0);
  console.log(`drop-one test: ${dropOne ? "PASS" : "FAIL"}`);
  if (sv("json")) writeFileSync(sv("json")!.replace(/\.json$/, "-replay.json"), JSON.stringify(rep2, null, 1) + "\n");
}
