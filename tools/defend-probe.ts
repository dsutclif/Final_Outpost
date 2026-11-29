import { readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { applyOverrides } from "./defend-overrides.js";
import { choiceMatters, probeTable, wholeLevelProbe } from "../packages/generator/src/defendProbe.js";

// Defend counters step 0 (outpost-ops#469): whole-level in-order probe + choice-matters check on one manifest.
// Waves 0..k-1 at their final size, wave k scaled over the grid; pass = wave k cleared with the base alive. Waves sized in order.
//   pnpm exec vite-node tools/defend-probe.ts -- manifest.json [--seeds 4] [--points 6] [--lo 0.4] [--hi 2.5] [--margin 0.9] [--counts-only] [--json out.json]
const args = process.argv.slice(2).filter((a) => a !== "--");
const val = (n: string, d: number): number => { const i = args.indexOf(`--${n}`); return i >= 0 ? Number(args[i + 1]) : d; };
const file = args.find((a, i) => a.endsWith(".json") && args[i - 1] !== "--json")!;
const m = JSON.parse(readFileSync(file, "utf8"));
const over = applyOverrides(args, m, content as any);
if (over.length) console.log(`overrides: ${over.join(", ")}`);
const t0 = Date.now();
const r = wholeLevelProbe(m, content, {
  lo: val("lo", 0.4), hi: val("hi", 2.5), points: val("points", 6), seeds: val("seeds", 4), holdMargin: val("margin", 0.9), density: !args.includes("--counts-only"),
  onWave: (w) => console.log(`w${w.k}  ${Object.entries(w.holds).map(([s, h]) => `${s[0]} ${h.censored === "lo" ? "<" : h.censored === "hi" ? ">=" : ""}${h.hold.toFixed(2)} [${h.shares.map((x) => x.toFixed(2)).join(" ")}]`).join("  ")}  final ${w.final.toFixed(2)} ${JSON.stringify(w.counts)} ${w.notes.join("; ")}  (${((Date.now() - t0) / 1000).toFixed(0)} s)`),
});
const v = choiceMatters(r.waves.map((w) => Object.fromEntries(Object.entries(w.holds).map(([s, h]) => [s, h.hold]))));
console.log(`\n${r.id}  grid ${r.grid.map((g) => g.toFixed(2)).join(" ")}\n`);
console.log(probeTable(r, v));
const j = args.indexOf("--json");
if (j >= 0) writeFileSync(args[j + 1]!, JSON.stringify({ id: r.id, grid: r.grid, waves: r.waves, verdict: v, manifest: r.manifest }, null, 1) + "\n");
