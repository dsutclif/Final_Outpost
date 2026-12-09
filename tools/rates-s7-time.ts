// S7: time one run of the margin set-up (a 1-wave, 1-bot, 1-seed run per wave), for the timing estimate.
//   pnpm exec vite-node tools/rates-s7-time.ts -- <level> <wave> [axis] [mult] [bot] [seed]
import { content } from "../packages/content/src/index.js";
import { loadLevel, play1, sizedLevel, waveSetup, type Axis } from "./rates-s7-lib.js";
const [lv = "010", k = "1", axis = "size", mult = "1", bot, seed = "1"] = process.argv.slice(2).filter((a) => a !== "--");
const ws = waveSetup(loadLevel(lv), Number(k));
const bots = bot ? [bot] : [ws.lb.counter, ...ws.lb.others, "commander"];
for (const b of bots) {
  const t = Date.now();
  const r = play1(sizedLevel(ws, axis as Axis, Number(mult)), b, Number(seed));
  console.log(`L${lv} w${k} ${axis} x${mult} ${b} seed ${seed}: ${r.won ? "WIN" : "lose"} death ${r.deathWave} killed ${r.killedShare?.toFixed(2) ?? "-"} tLoss ${r.tLoss?.toFixed(1) ?? "-"} peakLive ${r.peakLive} capS ${r.capS.toFixed(1)} ticks ${r.ticks}  ${Date.now() - t} ms`);
}
void content;
