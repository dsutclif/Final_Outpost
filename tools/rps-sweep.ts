// Commander strength sweep (step D): the commander alone (surge policy, buys no defence) on the OPENING wave of each level, 4 seeds, with his swing
// and gun intervals slowed x1, x1.5, x2, x3. Prints wins/4 and kills; the weakest slow factor that wins 4/4 is the setting for the main run.
// Opening = the pack level's own first wave ("pack") and the tuner's sized opening from the step C run ("tuned").
// Usage: vite-node tools/rps-sweep.ts -- <rps dir> [levels=10,15,21]
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { playBot, commanderOnlyProfile } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { cutToWave } from "../packages/generator/src/defendProbe.js";
import { reshapeWaves } from "../packages/generator/src/defendTune.js";
import { applyStep } from "./rps-steps.js";
const [dir, lv] = process.argv.slice(2).filter((a) => a !== "--");
for (const L of (lv ?? "10,15,21").split(",")) {
  const rows = readFileSync(`${dir}/L${L}-C.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  for (const open of ["pack", "tuned"]) for (const slow of ["1", "1.5", "2", "3", "4", "6", "8"]) {
    applyStep(content, `D@${slow}`);
    const m = JSON.parse(JSON.stringify(repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8")))));
    reshapeWaves(m, content);
    const x = cutToWave(m, 0);
    if (open === "tuned") x.waves[0].counts = rows[0].counts;
    const last = Math.max(...x.waves.map((w: any) => Number(w.t ?? 0)));
    let wins = 0; const info: string[] = [];
    for (const seed of [1, 2, 3, 4]) {
      const r = playBot(x, { ...commanderOnlyProfile(), commander: "surge" }, seed, { maxTicks: Math.round((last + 120) * TPS) });
      if (r.won) wins++;
      info.push(`s${seed} ${r.won ? "W" : "L"} kills ${JSON.stringify(r.trace.killsBy ?? {})} base ${(r as any).defend?.baseHp?.[0] ?? "?"}`);
    }
    console.log(`L${L} ${open} opening slow x${slow}: ${wins}/4 | opening ${JSON.stringify(x.waves[0].counts)} | ${info.join("; ")}`);
    // restore (content is mutated in place): reload is cheapest, so reset the intervals
    content.defaults["player.attackInterval"] = Number(content.defaults["player.attackInterval"]) / Number(slow);
    content.defaults["player.rangedInterval"] = Number(content.defaults["player.rangedInterval"]) / Number(slow);
  }
}
