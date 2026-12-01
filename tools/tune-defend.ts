import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { execSync } from "node:child_process";
import { content } from "../packages/content/src/index.js";
import { tuneDefend, tuneTable } from "../packages/generator/src/defendTune.js";

// Defend counters B4 (outpost-ops#474/#470/#471): the scripted tuning method for one defend level, unattended (no LLM, no
// hand edit per level; see packages/generator/src/defendTune.ts). Sizes the waves in order on the whole level (maxLive 1, never
// past 0.9 x the best strategy's hold), runs the choice check on the waves every strategy can afford its first purchase
// before, and appends one verdict line per level to results.jsonl.
//   pnpm exec vite-node tools/tune-defend.ts -- manifest.json [--seeds 4] [--points 6] [--fine 3] [--lo 1] [--hi 256]
//     [--margin 0.9] [--level 21] [--results C:/Users/dougl/fo-tune-data/defend/results.jsonl] [--json out.json] [--out tuned.json]
const args = process.argv.slice(2).filter((a) => a !== "--");
const sv = (n: string): string | undefined => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const val = (n: string, d: number): number => (sv(n) === undefined ? d : Number(sv(n)));
const flagged = new Set(["--json", "--out", "--results"].map((f) => args.indexOf(f) + 1).filter((i) => i > 0));
const file = args.find((a, i) => a.endsWith(".json") && !flagged.has(i))!;
const m = JSON.parse(readFileSync(file, "utf8"));
const seeds = val("seeds", 4);
const t0 = Date.now();
const r = tuneDefend(m, content, {
  lo: val("lo", 1), hi: val("hi", 64), points: val("points", 6), fine: val("fine", 3), seeds, holdMargin: val("margin", 0.8), reshape: !args.includes("--keep-shapes"),
  onWave: (w) => console.log(`w${w.k} ${w.shape ?? "-"}  ${Object.entries(w.holds).map(([s, h]) => `${s[0]} ${h.censored === "lo" ? "<" : h.censored === "hi" ? ">=" : ""}${h.hold.toFixed(2)}`).join("  ")}  full ${w.full ? w.full.hold.toFixed(2) : "-"}  final ${w.final.toFixed(2)} budget ${w.budget} ${w.scored ? "scored" : "unscored"} ${JSON.stringify(w.counts)} ${w.notes.join("; ")}  (${((Date.now() - t0) / 1000).toFixed(0)} s)`),
});
console.log(`\n${r.id}\n\n${tuneTable(r)}`);
let sha = "";
try { sha = execSync("git rev-parse --short=8 HEAD", { encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
const res = sv("results") ?? "C:/Users/dougl/fo-tune-data/defend/results.jsonl";
mkdirSync(dirname(res), { recursive: true });
const line = {
  at: new Date().toISOString(), level: sv("level") ? Number(sv("level")) : null, id: r.id, file, sha, seeds,
  pass: r.verdict.pass, scored: r.waves.filter((w) => w.scored).map((w) => w.k),
  waves: r.waves.map((w) => ({ k: w.k, shape: w.shape ?? null, holds: Object.fromEntries(Object.entries(w.holds).map(([s, h]) => [s, Math.round(h.hold * 100) / 100])), final: Math.round(w.final * 100) / 100, scored: w.scored })),
  verdict: r.verdict.verdict, seconds: Math.round((Date.now() - t0) / 1000),
};
appendFileSync(res, JSON.stringify(line) + "\n");
if (sv("json")) writeFileSync(sv("json")!, JSON.stringify({ ...line, result: r.waves, rules: r.rules }, null, 1) + "\n");
if (sv("out")) writeFileSync(sv("out")!, JSON.stringify(r.manifest, null, 1) + "\n");

// B5: replay the tuned level whole. The full planner bot ("good", no strategy) must win it; the only-X bots show the choice; kill shares per defence.
import { playBot, onlyProfile, withoutProfile, FULL_BOT } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
{
  const lastT = Math.max(0, ...(r.manifest["waves"] as any[]).map((w) => Number(w["t"] ?? 0)));
  const rep: Record<string, { won: number; runs: number; kills: number; by: Record<string, number>; dmg: Record<string, number> }> = {};
  const bots: [string, any][] = [["full", FULL_BOT], ["only-turrets", onlyProfile("turrets")], ["only-guards", onlyProfile("guards")], ["only-drones", onlyProfile("drones")], ["without-turrets", withoutProfile("turrets")], ["without-guards", withoutProfile("guards")], ["without-drones", withoutProfile("drones")]];
  for (const [s, prof] of bots) {
    const a = (rep[s] = { won: 0, runs: 0, kills: 0, by: {}, dmg: {} });
    for (let sd = 1; sd <= seeds; sd++) {
      const x = playBot(r.manifest, prof, sd, { maxTicks: Math.round((lastT + 900) * TPS) });
      a.runs++; if (x.won) a.won++;
      a.kills += x.runStats.kills ?? 0;
      for (const [k, n] of Object.entries(x.dmgBy ?? {})) a.dmg[k] = (a.dmg[k] ?? 0) + n;
      for (const [k, n] of Object.entries(x.trace.killsBy ?? {})) a.by[k] = (a.by[k] ?? 0) + (n as number);
    }
  }
  console.log("\nreplay of the tuned level (whole level, same seeds):");
  for (const [s, a] of Object.entries(rep)) console.log(`  ${s}: won ${a.won}/${a.runs}; kills ${a.kills}; kills ${Object.entries(a.by).map(([k, n]) => `${k} ${(100 * n / Math.max(1, a.kills)).toFixed(0)}%`).join(" ")}; damage (player=hero, structure=towers, resident=guards, troop=drones) ${Object.entries(a.dmg).map(([k, n]) => `${k} ${(100 * n / Math.max(1, Object.values(a.dmg).reduce((p, q) => p + q, 0))).toFixed(0)}%`).join(" ")}`);
  if (sv("json")) writeFileSync(sv("json")!.replace(/\.json$/, "-replay.json"), JSON.stringify(rep, null, 1) + "\n");
}
