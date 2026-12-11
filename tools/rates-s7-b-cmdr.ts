// S7 Part B, P1 commander window (outpost-ops#522): the commander-only bot against the tower window's lambda_low, in spawns per second. Changes nothing in the game or the tuner.
//   pnpm exec vite-node tools/rates-s7-b-cmdr.ts -- [--levels 010:1,021:1] [--seeds 6] [--out C:/Users/dougl/fo-tune-data/defend-rates/S7/partB]
// (a) From the Part A rate-axis summaries (duration fixed: counts x r, gap / r): the commander-only seed cliffs in r, converted to the realised gap ticks and spawns/s with gapTicksOf.
// (b) New runs, counts FIXED (the pre-registered P1 table's scan): the wave's own counts at a list of gaps (ticks), commander-only, seeds 1..6; the highest rate with >= 5 of 6 wins.
// lambda_low only compares to the commander alone where the model forced no tower step from other waves on the lane (Levels 10 and 21 wave 1: forced 0).
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { MEASURE as RULE1 } from "../packages/generator/src/counterCheck.js";
import { TPS } from "../packages/sim/src/index.js";
import { attackersOf, commit, gapTicksOf, loadLevel, sizedLevel, waveSetup } from "./rates-s7-lib.js";
import { cellLevel, playRec } from "./rates-s7-b-lib.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const OUT = flag("out", "C:/Users/dougl/fo-tune-data/defend-rates/S7/partB"), PARTA = flag("parta", "C:/Users/dougl/fo-tune-data/defend-rates/S7/parts");
const targets = flag("levels", "010:1,021:1").split(",").map((s) => s.split(":") as [string, string]);
const nSeeds = Number(flag("seeds", "6")), need = Math.ceil(RULE1.holdShare * nSeeds - 1e-9);
const GAPS = [6, 9, 12, 15, 18, 21, 24, 26, 28, 30, 33, 36, 42, 48, 60, 90];
const sha = commit();
mkdirSync(OUT, { recursive: true });
const rowsPath = `${OUT}/cmdr-counts-fixed.jsonl`;
writeFileSync(rowsPath, "");
const out: string[] = [`# S7 Part B, P1: commander-only window (commit ${sha})`, ""];
for (const [lv, kS] of targets) {
  const k = Number(kS), m = loadLevel(lv), ws = waveSetup(m, k);
  out.push(`## Level ${Number(lv)} wave ${k} (${ws.shape}), ${attackersOf(cellLevel(m, k, 1), k)} attackers ${JSON.stringify(ws.base)}, manifest gap ${ws.gapTicks} ticks (${(TPS / ws.gapTicks).toFixed(2)}/s)`, "");
  // (a) duration-fixed, from Part A
  const sum = JSON.parse(readFileSync(`${PARTA}/margin-L${lv}-w${k}-rate.summary.json`, "utf8"));
  const cl: number[] = (sum.cliffs.commander as { cliff: number }[]).map((c) => c.cliff).sort((a, b) => a - b);
  const rate = (r: number): number => TPS / gapTicksOf(sizedLevel(ws, "rate", r), k, ws.gap);
  out.push(`(a) Rate axis, duration fixed (Part A rows): commander-only seed cliffs r = ${cl.map((c) => c.toFixed(3)).join(", ")}; H (second lowest) = ${cl[1]!.toFixed(3)} = ${rate(cl[1]!).toFixed(3)} spawns/s (gap ${gapTicksOf(sizedLevel(ws, "rate", cl[1]!), k, ws.gap)} ticks, ${attackersOf(sizedLevel(ws, "rate", cl[1]!), k)} attackers); seeds range ${rate(cl[0]!).toFixed(3)} to ${rate(cl[cl.length - 1]!).toFixed(3)} spawns/s.`, "");
  // (b) counts fixed: wins out of nSeeds per gap
  out.push(`(b) Counts fixed (${attackersOf(cellLevel(m, k, 1), k)} attackers, the wave's own counts), commander-only, wins out of ${nSeeds} by gap:`, "", "| gap ticks | spawns/s | wins | peak live (max) |", "|---|---|---|---|");
  let best = 0;
  for (const g of GAPS) {
    const x = cellLevel(m, k, 1, g / TPS);
    let wins = 0, peak = 0;
    for (let sd = 1; sd <= nSeeds; sd++) {
      const t = Date.now(), r = playRec(x, "commander", sd, k);
      if (r.won) wins++;
      peak = Math.max(peak, r.peakLive);
      appendFileSync(rowsPath, JSON.stringify({ level: lv, wave: k, gapTicks: g, bot: "commander", seed: sd, ...r, ms: Date.now() - t, commit: sha }) + "\n");
    }
    if (wins >= need) best = Math.max(best, TPS / g);
    out.push(`| ${g} | ${(TPS / g).toFixed(2)} | ${wins}/${nSeeds} | ${peak} |`);
  }
  out.push("", `Highest rate with >= ${need} of ${nSeeds} wins (counts fixed): ${best ? best.toFixed(2) + " spawns/s" : "none"}.`, "");
  console.log(out.join("\n"));
}
writeFileSync(`${OUT}/cmdr-window.md`, out.join("\n") + "\n");
