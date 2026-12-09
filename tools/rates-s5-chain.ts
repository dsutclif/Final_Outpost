// S5 gate 1 (outpost-ops#520): fit the guard-replacement chain (replacement.ts chainTimes) to every run in S5/chain-merged.txt (tools/rates-s2-chain.ts on the merged trunk), within 3 ticks.
// Read-only. The sim is built as rates-s2-chain.ts builds it (level as the tuner loads it, walls as created, nothing run: no hire, no death, no tick), then the REAL walking code is stepped:
//   settler  = gatedMove (barriers.ts:203) at residents.idleSpeed from its spawn to ringPoint(core, slot, idleRadius) (residents.ts:46); gated arm: moveAgent to the queue spot until admitted first (housing.ts)
//   guard    = guardStep's walk (residents.ts:216-243), no hostile on the map: a sortie guard OUTSIDE the lines first makes for the nearest GATE (residents.ts:238-240, nearestGate = the middle of the nearest gate section, not the nearest
//              opening), via boxedGatedMove (guards.ts:212: gatedMove while outside the lines, a straight line once inside) until it is inside or within defense.barrierStop of it; then boxedGatedMove to guardPost (post 0 = the dead guard's)
// The inputs it reads from the measured file are only what the run itself chose: the settler's random spawn x (the settler_sent event), the price, and where the commander stood. No measured arrival time is fed in.
//   pnpm exec vite-node tools/rates-s5-chain.ts [chain-merged.txt] [--json out.json]
import { readFileSync, writeFileSync } from "node:fs";
import { FP } from "../packages/sim/src/index.js";
import { fit, parse } from "./rates-s5-walk.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const file = args.find((a) => a.endsWith(".txt")) ?? "C:/Users/dougl/fo-tune-data/defend-rates/S5/chain-merged.txt";
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1]! : "";
const lvl = (L: number): string => `L${L}`;
const runs = parse(file);
console.log(`parsed ${runs.length} runs from ${file}`);
let best: { dS: number; dG: number; worst: number } | null = null;
for (const dS of [0, 1]) for (const dG of [0, 1, 2]) {
  const fs = runs.map((r) => fit(r, dS, dG)), worst = Math.max(...fs.map((f) => Math.max(Math.abs(f.err.inside), Math.abs(f.err.hired), Math.abs(f.err.atPost))));
  const sumAtPost = fs.reduce((a, f) => a + Math.abs(f.err.atPost), 0);
  console.log(`offsets settler ${dS} guard ${dG}: worst |error| ${worst} ticks, sum |atPost error| ${sumAtPost}`);
  if (!best || sumAtPost < (best as any).sum) best = { dS, dG, worst, ...({ sum: sumAtPost } as object) } as never;
}
const { dS, dG } = best!;
console.log(`\nchosen offsets: settler starts ${dS} tick(s) after moved_in, guard steps ${dG} tick(s) after the hire (the order of the sim's systems; fitted on all runs, not per run)\n`);
console.log("level | arm | start | mode | keep | price | D | inside meas/pred [err] | hired meas/pred [err] | operational meas/pred [err]");
const fs = runs.map((r) => fit(r, dS, dG));
let worst = 0, over = 0;
for (const f of fs) {
  const { r } = f, e = f.err, w = Math.max(Math.abs(e.inside), Math.abs(e.hired), Math.abs(e.atPost)); worst = Math.max(worst, w); if (w > 3) over++;
  const s = (n = 0): string => (n >= 0 ? "+" : "") + n;
  console.log(`${lvl(r.L)} | ${r.arm} | ${r.start.x === r.spawn.x ? "?" : Math.round(r.start.y / FP)} | ${r.mode} | ${r.keep} | ${r.price} | ${r.D} | ${r.m.inside}/${f.pred.inside} [${s(e.inside)}] | ${r.m.hired}/${f.pred.hired} [${s(e.hired)}] | ${r.m.atPost}/${f.pred.atPost} [${s(e.atPost)}]${w > 3 ? "  <-- over 3" : ""}`);
}
console.log(`\nworst |error| over ${fs.length} runs: ${worst} ticks; runs over 3 ticks: ${over}`);
if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ file, offsets: { dS, dG }, worst, over, runs: fs.map((f) => ({ L: f.r.L, arm: f.r.arm, mode: f.r.mode, keep: f.r.keep, measured: f.r.m, predicted: f.pred, err: f.err })) }, null, 1));
