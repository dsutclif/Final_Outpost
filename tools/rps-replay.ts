// Step D replays at the tuned wave sizes (history = the tuner's final sizes of the earlier waves): the full bot with the worker and surge commander
// (step D) and today's full bot (step C), 4 seeds, per scored wave. Reports wins, the share of the wave the commander was on a fight task,
// seconds at the 200 live-enemy cap and salvage earned during the wave (difference of the run's salvage total against the previous wave's cut).
// Usage: vite-node tools/rps-replay.ts -- <rps dir> <out.json>
import { readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { playBot, FULL_BOT } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { cutToWave } from "../packages/generator/src/defendProbe.js";
import { reshapeWaves } from "../packages/generator/src/defendTune.js";
import { applyStep } from "./rps-steps.js";
const [dir, out] = process.argv.slice(2).filter((a) => a !== "--");
const SLOW: Record<string, string> = { "10": "3", "15": "3", "21": "2" };
const res: any[] = [];
const run = (L: string, step: string, stem: string, bots: Record<string, any>) => {
  applyStep(content, step);
  const rows = readFileSync(`${dir}/L${L}-${stem}.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const base = JSON.parse(JSON.stringify(repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8")))));
  reshapeWaves(base, content);
  const prevEarned: Record<string, number[]> = {};
  for (const r of rows) {
    const x = cutToWave(JSON.parse(JSON.stringify(base)), r.k);
    for (let j = 0; j <= r.k; j++) x.waves[j].counts = rows[j].counts;
    const last = Math.max(...x.waves.map((w: any) => Number(w.t ?? 0)));
    for (const [bn, prof] of Object.entries(bots)) {
      let wins = 0, fs = 0, ls = 0, cap = 0, earned = 0;
      const earnedBy: number[] = [];
      for (const seed of [1, 2, 3, 4]) {
        const y = playBot(x, prof, seed, { maxTicks: Math.round((last + 900) * TPS) });
        if (y.won) wins++;
        const d = (y as any).defend;
        fs += d?.fightSeconds ?? 0; ls += d?.liveSeconds ?? 0; cap += d?.capSeconds ?? 0; earnedBy.push(d?.salvageEarned ?? 0);
        earned += d?.salvageEarned ?? 0;
      }
      const key = `${stem}|${bn}`;
      const prev = prevEarned[key];
      const inc = prev ? earnedBy.reduce((a, e, i) => a + e - prev[i]!, 0) / 4 : earned / 4;
      prevEarned[key] = earnedBy;
      const row = { level: L, step: stem, bot: bn, wave: r.k, shape: r.shape, size: r.final, wins, awayShare: ls > 0 ? fs / ls : null, capSeconds: cap / 4, salvageThisWave: inc };
      res.push(row);
      console.log(JSON.stringify(row));
    }
  }
};
for (const L of ["10", "21", "15"]) {
  run(L, "C", "C", { full: FULL_BOT });
  run(L, `D@${SLOW[L]}`, "D", { full_worker: { ...FULL_BOT, commander: "worker" }, full_surge: { ...FULL_BOT, commander: "surge" } });
}
writeFileSync(out!, JSON.stringify(res, null, 1));
