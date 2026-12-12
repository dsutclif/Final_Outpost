import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { counterPads, counterNeed, budgetBefore } from "../packages/generator/src/defendTune.js";
import { spawnSecondsOf } from "../packages/generator/src/defendProbe.js";
import { ladderBots, shapeOfCounts } from "../packages/generator/src/counterCheck.js";
import { calcNeed, calcOf } from "../packages/generator/src/rateSeed.js";

// S9b-tune diagnosis (arithmetic only, no sims): for a tuned demo level (S9/tuned-L0nn.manifest.json + .json), at each level-wide scale f,
// the shipped Pilot rates, each wave's spawn window (start, end), overlaps with the next wave, the run's tick limit (last t + 900 s tail),
// the pad lever's rows at those rates (counterPads, apply = false; need = calculator), and the warlord wave's guard price vs the budget before it.
// usage: vite-node tools/rates-s9b-diag.ts -- <tuned.manifest.json> <tuned.json> [f,f,...]
type Json = Record<string, any>;
const [mf, rf, fs = "1,0.5,0.25,0.125,0.0625"] = process.argv.slice(2).filter((a) => a !== "--");
const m0 = JSON.parse(readFileSync(mf!, "utf8")) as Json;
const rep = JSON.parse(readFileSync(rf!, "utf8")) as Json;
const r0 = (rep["waves"] as Json[]).map((w) => parseFloat(String(w["seed"])));
const cap = (rep["waves"] as Json[]).map((w) => Number(w["cap"]));
const at = (f: number): Json => {
  const m = JSON.parse(JSON.stringify(m0)) as Json;
  (m["waves"] as Json[]).forEach((w, k) => { w["rate"] = Math.round(Math.max(0.05, Math.min(cap[k]!, r0[k]! * f)) * 1000) / 1000; });
  return m;
};
const base = at(1);
const calc = calcOf(base, content);
const need: Record<number, number> = {};
(base["waves"] as Json[]).forEach((w, k) => { if (k >= 1 && ladderBots(String(w["shape"] ?? shapeOfCounts(w["counts"])))) { const n = calcNeed(calc, k); if (n !== undefined) need[k] = n; } });
console.log(`${m0["id"]}  seeds r0 ${r0.map((x) => x.toFixed(2)).join(" ")}  caps ${cap.map((x) => x.toFixed(2)).join(" ")}  need ${JSON.stringify(need)}`);
const wk = (base["waves"] as Json[]).findIndex((w) => (w["counts"]["hostile.boss_armoured"] ?? 0) > 0);
for (const f of fs.split(",").map(Number)) {
  const m = at(f);
  const ws = m["waves"] as Json[];
  const lastT = Math.max(...ws.map((w) => Number(w["t"] ?? 0)));
  const win = ws.map((w) => { const t = Number(w["t"] ?? 0); return [t, t + spawnSecondsOf(w, w["counts"])] as const; });
  const over = win.slice(0, -1).map(([, e], k) => Math.max(0, e - win[k + 1]![0]));
  const pads = counterPads(m, content, need, false);
  const g2 = wk >= 0 ? 2 * counterNeed(m, wk, "guards_first") : 0;
  console.log(`f ${f}: rates ${ws.map((w) => w["rate"]).join(" ")} | spawn ${win.map(([a, b]) => `${a}-${b.toFixed(0)}`).join(" ")} | overlap into next ${over.map((x) => x.toFixed(0)).join(" ")} | last spawn ${Math.max(...win.map((x) => x[1])).toFixed(0)} s vs tick limit ${lastT + 900} s`);
  console.log(`   pads: ${pads.map((r) => `w${r.k} ${r.counter} need ${r.need} afford ${Number.isFinite(r.afford) ? r.afford.toFixed(1) : "inf"} wave ${r.t} margin ${(r.t - r.afford).toFixed(1)} ${r.ok ? "ok" : "MISS"}`).join(" | ")}`);
  if (wk >= 0) console.log(`   warlord w${wk}: 2 guards worst-case ${g2.toFixed(1)}, budget before it ${budgetBefore(m, wk, content).toFixed(0)}`);
}
