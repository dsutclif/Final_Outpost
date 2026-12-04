import { readFileSync } from "node:fs";
import { playBot, PROFILES, FULL_BOT } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { content } from "../packages/content/src/index.js";
import { applyStep } from "./rps-steps.js";
import { modeManifest, type ModeName } from "../packages/generator/src/defendTune.js";

// Defend Phase 1: one mode's stand-in on a tuned manifest, seeds a..b; prints per run the result, wave of death, base hp and towers per wave, buys.
//   pnpm exec vite-node tools/defend-mode-runs.ts -- manifest.json --mode cadet --bot weak|full --from 1 --to 30 [--mode pilot keeps sizes] [--per-mode: play the level's modes overlay for that mode]
const args = process.argv.slice(2).filter((a) => a !== "--");
const sv = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const file = args.find((a) => a.endsWith(".json"))!;
const mode = sv("mode", "cadet") as ModeName, bot = sv("bot", "weak");
if (args.includes("--stepd")) applyStep(content, "D"); // step D unit stats (tower damage 4, warlord plating 9) patched at run time; traits and commander intervals come from the level params
const m = modeManifest(JSON.parse(readFileSync(file, "utf8")), mode, args.includes("--per-mode"));
const last = Math.max(...(m["waves"] as { t?: number }[]).map((w) => Number(w.t ?? 0)));
let wins = 0, n = 0, s2 = 0, s3 = 0;
for (let s = Number(sv("from", "1")); s <= Number(sv("to", "30")); s++) {
  const y = playBot(m, (bot === "full" ? FULL_BOT : PROFILES[bot]!), s, { maxTicks: Math.round((last + 900) * TPS) });
  const d = y.defend!;
  n++; if (y.won) wins++; if (y.won && y.stars >= 2) s2++; if (y.won && y.stars >= 3) s3++;
  console.log(`${y.won ? "W" : "L"} s${s} peak ${d.peakLive} death ${d.waveOfDeath} baseHp ${JSON.stringify(d.baseHp)} towers ${JSON.stringify(d.towers)} leaks ${JSON.stringify(d.leaks)} buys ${d.buys.filter((b) => /^-?[012]:/.test(b)).map((b) => b.replace(/:(\w)\w+/, ":$1")).join(" ")}`);
}
console.log(`${mode} ${bot}: ${wins}/${n}; 2+ stars ${s2}/${n}; 3 stars ${s3}/${n}`);
