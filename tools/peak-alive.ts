import { readFileSync } from "node:fs";
import { playBot, FULL_BOT } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
// Peak simultaneously-alive hostiles per wave (a full-bot run per file). pnpm exec vite-node tools/peak-alive.ts -- a.json b.json ...
const files = process.argv.slice(2).filter((a) => a !== "--");
for (const f of files) {
  const m = JSON.parse(readFileSync(f, "utf8"));
  const last = Math.max(0, ...m.waves.map((w: any) => Number(w.t ?? 0)));
  const peak: number[] = m.waves.map(() => 0); let overall = 0;
  const r = playBot(m, FULL_BOT, 1, { maxTicks: Math.round((last + 900) * TPS), onTick: (st: any) => {
    const n = st.hostiles.length; const i = Math.max(0, Math.min(m.waves.length - 1, (st.waves.idx ?? 1) - 1));
    if (n > peak[i]!) peak[i] = n; if (n > overall) overall = n;
  } });
  console.log(`${f.split("/").pop()} won ${r.won} peak/wave ${peak.join(" ")} overall ${overall} totals ${m.waves.map((w: any) => Object.values(w.counts).reduce((a: number, b: any) => a + b, 0)).join(" ")}`);
}
