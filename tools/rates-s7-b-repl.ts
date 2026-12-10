// S7 Part B, P3 (outpost-ops#522): guard deaths per wave and death-to-operational times from the stand-ins (`average`, `human`) at the base size, 6 seeds, Levels 10, 15, 21.
// Changes nothing in the game or the tuner.
//   pnpm exec vite-node tools/rates-s7-b-repl.ts -- [--levels 010,015,021] [--bots average,human] [--seeds 6] [--out C:/Users/dougl/fo-tune-data/defend-rates/S7/partB]
// Set-up = the tuner's whole-level stand-in run (loadLevel + defendLevelRules, the level as shipped, trunk default traits 31 = guards die for good and a settler walks up as the replacement),
// as tools/rates-s5-lag.ts did for S5. Events read: guard_died, settler_sent, hired (guard role), drop / picked. Operational = the hired guard within 12 u of its post (the S5 chain's definition).
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";
import { TPS } from "../packages/sim/src/index.js";
import { commit, loadLevel, type Json } from "./rates-s7-lib.js";
import { medianOf, playRec, type Rec } from "./rates-s7-b-lib.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const OUT = flag("out", "C:/Users/dougl/fo-tune-data/defend-rates/S7/partB");
const levels = flag("levels", "010,015,021").split(",");
const bots = flag("bots", "average,human").split(",");
const nSeeds = Number(flag("seeds", "6"));
const sha = commit();
mkdirSync(OUT, { recursive: true });
const rowsPath = `${OUT}/repl-standins.jsonl`;
writeFileSync(rowsPath, "");
const f1 = (x: number): string => (Number.isFinite(x) ? x.toFixed(1) : "-");
const lines: string[] = [`# S7 Part B, P3: guard deaths and replacement, stand-ins at base size (commit ${sha}, traits ${(content as any).defaults["combat.traits"]}, seeds 1..${nSeeds})`, ""];
for (const lv of levels) {
  const m: Json = loadLevel(lv);
  const did = defendLevelRules(m);
  const nW = (m["waves"] as Json[]).length;
  for (const b of bots) {
    const recs: Rec[] = [];
    for (let sd = 1; sd <= nSeeds; sd++) {
      const t = Date.now(), r = playRec(m, b, sd, 1, { drops: true });
      recs.push(r);
      appendFileSync(rowsPath, JSON.stringify({ level: lv, bot: b, seed: sd, ...r, ms: Date.now() - t, commit: sha }) + "\n");
    }
    // deaths per wave (index = the wave in progress when the guard died; -1 never started)
    const perWave: number[] = Array.from({ length: nW }, () => 0);
    for (const r of recs) for (const d of r.guardDeaths) if (d.wave >= 0 && d.wave < nW) perWave[d.wave] = (perWave[d.wave] ?? 0) + 1 / nSeeds;
    // death -> operational: each death paired with the first unused guard hire at or after it; operational at 12 u of the post
    const toOp: number[] = [], toHire: number[] = [], sentToHire: number[] = [];
    let unreplaced = 0, deaths = 0;
    for (const r of recs) {
      const used = new Set<number>();
      for (const d of r.guardDeaths) {
        deaths++;
        const h = r.hires.findIndex((x, i) => !used.has(i) && x.tick >= d.tick);
        if (h < 0) { unreplaced++; continue; }
        used.add(h);
        const hh = r.hires[h]!;
        toHire.push((hh.tick - d.tick) / TPS);
        if (hh.op12 !== undefined) toOp.push((hh.op12 - d.tick) / TPS);
        const s = r.settlerSent.find((x) => x.tick >= d.tick && x.tick <= hh.tick);
        if (s) sentToHire.push((hh.tick - s.tick) / TPS);
      }
    }
    const lags = recs.flatMap((r) => r.dropLags ?? []).map((t) => t / TPS);
    const wins = recs.filter((r) => r.won).length;
    lines.push(`## Level ${Number(lv)}, ${b} (${wins}/${nSeeds} won; level rules: ${did.length ? did.join("; ") : "none changed"})`, "",
      `- Guard deaths per wave (mean over ${nSeeds} seeds, wave index from 0): ${perWave.map((v, i) => `w${i} ${v.toFixed(2)}`).join(", ")}; total ${perWave.reduce((a, v) => a + v, 0).toFixed(2)} per run; per seed on wave 1: ${recs.map((r) => r.guardDeaths.filter((d) => d.wave === 1).length).join(",")}`,
      `- Death to operational guard (12 u of its post): median ${f1(medianOf(toOp))} s (min ${f1(Math.min(...toOp))}, max ${f1(Math.max(...toOp))}), ${toOp.length} of ${deaths} deaths replaced and operational by the end; ${unreplaced} never rehired`,
      `- Death to the replacement's hire: median ${f1(medianOf(toHire))} s; settler sent to hire: median ${f1(medianOf(sentToHire))} s (${sentToHire.length} pairs)`,
      `- Kill to pick-up (drops that were picked up; commander's trips): median ${f1(medianOf(lags))} s over ${lags.length} drops`, "");
    console.log(lines.slice(-6).join("\n"));
  }
}
writeFileSync(`${OUT}/repl-standins.md`, lines.join("\n") + "\n");
