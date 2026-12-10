// S7 drones step 5 probe (outpost-ops#522): the window scan rows of the swarm tower duration highs (P1-g), decoys on vs off.
//   pnpm exec vite-node tools/rates-s7-swarmhigh.ts [L010:1,L021:1] [maxGap]
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { defaultFit, levelModel, windowOf } from "../packages/generator/src/windows.js";

const cells = (process.argv[2] ?? "010:1,021:1").split(",").map((c) => c.split(":") as [string, string]);
const maxGap = Number(process.argv[3] ?? 6);
for (const [lv, wi] of cells) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
  const cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
  for (const decoys of [false, true]) {
    const c = windowOf(m, { ...defaultFit(), decoys }, 0.982, Number(wi), "tower", "duration");
    console.log(`L${lv} w${wi} decoys=${decoys} high=${c.lambdaHigh} by=${c.highBy} forced=${c.forced}`);
    for (const r of c.rows.filter((r) => r.gapTicks <= maxGap)) console.log(`  g${r.gapTicks} l=${r.lambda.toFixed(1)} n=${r.counts} units=${r.units} feas=${r.feasible} peakLive=${r.peakLive} lWalk=${r.lWalk.toFixed(1)} lPeak=${r.lPeak.toFixed(1)}`);
  }
}
// --build=<padId>:<tier>,... : the sim bot's build (from rates-s7-fix-towers.ts) on wave wi at each gap, duration fixed; calculator kill rate, hold, peak live, both flag states, eta 0.608 and 1
import { emptyPlan, holds, rate, runWave, waveOf } from "../packages/generator/src/windows.js";
const bArg = process.argv.find((a) => a.startsWith("--build="));
if (bArg) for (const [lv, wi] of cells) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
  const cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
  const p = emptyPlan(m);
  for (const it of bArg.slice(8).split(",")) { const [id, tier] = it.split(":"); const i = m.towers.findIndex((t) => t.ids.includes(id!)); if (i < 0) throw new Error(`no pad ${id}`); p.towers[i] = Number(tier); }
  const w0 = waveOf(m, Number(wi)), g0 = w0.gapTicks, head = w0.counts[0]![0];
  console.log(`L${lv} w${wi} build [${p.towers.join(",")}] head ${head} manifest gap ${g0}`);
  for (const g of [8, 6, 5, 4, 3, 2]) {
    const wave = waveOf(m, Number(wi), g0 / g, g);
    const parts = [false, true].flatMap((decoys) => [0.608, 1].map((eta) => { const f = { ...defaultFit(), decoys, eta: { ...defaultFit().eta, tower: eta } }; const o = runWave(m, f, 0.982, p, wave, "tower"); return `${decoys ? "on" : "off"}/eta${eta}: K=${rate(m, f, 0.982, p, head, 0, "tower", wave.lane).toFixed(2)} hold=${holds(m, o)} peak=${o.peakLive} dmg=${Number.isFinite(o.damage) ? o.damage.toFixed(1) : "inf"}`; }));
    console.log(`  g${g} ${(30 / g).toFixed(1)}/s n=${wave.counts.reduce((s, [, n]) => s + n, 0)} | ${parts.join(" | ")}`);
  }
}
// --need : the minimal holding plan (needOf) at gaps 1-4, duration fixed, and its tower kill rate K on the head type (flag on and off)
import { needOf } from "../packages/generator/src/windows.js";
if (process.argv.includes("--need")) for (const [lv, wi] of cells) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any;
  const cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`);
  const w0 = waveOf(m, Number(wi)), g0 = w0.gapTicks, head = w0.counts[0]![0];
  for (const decoys of [false, true]) for (const g of [1, 2, 3, 4]) {
    const f = { ...defaultFit(), decoys }, wave = waveOf(m, Number(wi), g0 / g, g), nd = needOf(m, f, 0.982, wave, "tower", 0);
    console.log(`L${lv} w${wi} ${decoys ? "on " : "off"} g${g} ${(30 / g).toFixed(1)}/s need units=${nd.units} feas=${nd.feasible} plan [${nd.plan.towers.join(",")}] K=${rate(m, f, 0.982, nd.plan, head, 0, "tower", wave.lane).toFixed(2)}`);
  }
}
