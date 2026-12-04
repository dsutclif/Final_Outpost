import { readFileSync } from "node:fs";
import { playBot, PROFILES, FULL_BOT } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { content } from "../packages/content/src/index.js";
import { applyStep } from "./rps-steps.js";

// Bot rule 1b validation (outpost-ops DEFEND-LEVEL-RULES.md): per hard-counter wave, the stand-in's counter count at wave arrival vs the full-kit ladder bot at 1x
// (the level file as it is), within the profile lag, over seeds. Counter: raiders -> ranged towers standing at the wave's start; mites -> drone bay owned
// (counted 0/1); warlord -> guards standing when it came. Usage: vite-node tools/bot-rule-check.ts -- levels/packs/s1/s1-L015.json [--from 1 --to 30]
const args = process.argv.slice(2).filter((a) => a !== "--");
const sv = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const file = args.find((a) => a.endsWith(".json"))!;
applyStep(content, "D");
const m = JSON.parse(readFileSync(file, "utf8"));
const waves = m.waves as { t: number; counts: Record<string, number> }[];
const last = Math.max(...waves.map((w) => w.t));
const kind = (w: { counts: Record<string, number> }): "warlord" | "mites" | "raiders" | null => w.counts["hostile.boss_armoured"] ? "warlord" : w.counts["hostile.swarmling"] ? "mites" : w.counts["hostile.raider_humanoid"] ? "raiders" : null;
const LAG: Record<string, number> = { weak: 2, average: 1, human: 0 };
const count = (y: any, k: number, c: string): number => {
  const d = y.defend;
  if (c === "raiders") return d.towers[k] ?? 0;
  if (c === "warlord") return d.guardsAtWarlord ?? 0;
  return d.buys.filter((b: string) => { const [w, f = ""] = b.split(":"); return f.startsWith("d") && Number(w) < k; }).length > 0 ? 1 : 0;
};
const from = Number(sv("from", "1")), to = Number(sv("to", "30"));
const run = (p: any, s: number) => playBot(m, p, s, { maxTicks: Math.round((last + 900) * TPS) });
const ladder: any[] = [];
for (let s = from; s <= to; s++) ladder[s] = run(FULL_BOT, s);
for (const bot of ["weak", "average", "human"]) {
  const ok: number[] = waves.map(() => 0), tot: number[] = waves.map(() => 0), sum: number[] = waves.map(() => 0), lsum: number[] = waves.map(() => 0);
  let wins = 0;
  for (let s = from; s <= to; s++) {
    const y = run(PROFILES[bot]!, s); if (y.won) wins++;
    waves.forEach((w, k) => { const c = kind(w); if (!c) return; const a = count(y, k, c), b = count(ladder[s], k, c); tot[k]!++; sum[k]! += a; lsum[k]! += b; if (a >= b - LAG[bot]!) ok[k]!++; });
  }
  console.log(`${bot} (lag ${LAG[bot]}) clear ${wins}/${to - from + 1}`);
  waves.forEach((w, k) => { const c = kind(w); if (c) console.log(`  wave ${k} ${c} size ${Object.values(w.counts).reduce((a, n) => a + n, 0)}: within lag ${ok[k]}/${tot[k]} (${Math.round(100 * ok[k]! / tot[k]!)}%), mean count ${(sum[k]! / tot[k]!).toFixed(2)} vs ladder ${(lsum[k]! / tot[k]!).toFixed(2)}`); });
}
