import { readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { playBot, onlyProfile, countsHp } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { cutToWave, holdFromShares, probeGrid, scaleGap, scaleWave } from "../packages/generator/src/defendProbe.js";

// Defend counter gate (outpost-ops#273; strategies are "only X": one defence class bought, nothing else): on one level, a single-shape test wave (mite swarm / raider / armoured warlord) at wave `--at`,
// every strategy's hold over a multiplier grid. Pass for the level = each shape's intended defence is best and best/worst >= 1.4.
//   pnpm exec vite-node tools/counter-gate.ts -- manifest.json [--at 4] [--seeds 4] [--points 8] [--lo 0.3] [--hi 8] [--shapes mite,raider,warlord] [--json out.json]
const args = process.argv.slice(2).filter((a) => a !== "--");
const sv = (n: string): string | undefined => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; };
const val = (n: string, d: number): number => (sv(n) === undefined ? d : Number(sv(n)));
const file = args.find((a, i) => a.endsWith(".json") && args[i - 1] !== "--json")!;
const base = JSON.parse(readFileSync(file, "utf8")) as Record<string, any>;
const m = JSON.parse(JSON.stringify(repin(base))) as Record<string, any>;
m["params"] = { ...(m["params"] ?? {}), "defense.maxLive": 1 };
const K = Math.min(val("at", 4), m["waves"].length - 1), seeds = val("seeds", 4);
const grid = probeGrid(val("lo", 0.3), val("hi", 8), val("points", 8));
const SW = "hostile.swarmling", RA = "hostile.raider_humanoid", WL = "hostile.boss_armoured";
const hp = (id: string) => (content as any).hostiles[id].hp as number;
const w0 = m["waves"][K], P = countsHp(w0.counts, content as any), n0 = Object.values(w0.counts as Record<string, number>).reduce((a, x) => a + x, 0);
const T: Record<string, { counts: Record<string, number>; want: string }> = {
  mite: { counts: { [SW]: Math.round(P / hp(SW)) }, want: "drones_only" },
  raider: { counts: { [RA]: Math.round(P / hp(RA)) }, want: "turrets_only" },
  warlord: { counts: { [WL]: Math.max(1, Math.round(P / hp(WL))) }, want: "guards_only" },
};
const want = (sv("shapes") ?? "mite,raider,warlord").split(",");
const out: any = { file, K, P, seeds, grid, shapes: {} };
for (const sh of want) {
  const t = T[sh]!, n1 = Object.values(t.counts).reduce((a, x) => a + x, 0);
  const gap0 = Math.min(2, Math.max(0.1, Math.round(((w0.gap ?? 0.7) * n0 / n1) * 100) / 100));
  const cut = cutToWave(m, K);
  const holds: Record<string, any> = {};
  for (const s of ["turrets_only", "guards_only", "drones_only"]) {
    const shares = grid.map((g) => {
      const x = JSON.parse(JSON.stringify(cut));
      x.waves[K].counts = scaleWave(t.counts, g); x.waves[K].gap = scaleGap(gap0, g); delete x.waves[K].shape;
      const last = Math.max(...x.waves.map((w: any) => Number(w.t ?? 0)));
      let w = 0;
      for (let sd = 1; sd <= seeds; sd++) if (playBot(x, onlyProfile(s.replace("_only", "") as "turrets" | "guards" | "drones"), sd, { maxTicks: Math.round((last + 900) * TPS) }).won) w++;
      return w / seeds;
    });
    holds[s] = holdFromShares(grid, shares);
  }
  const hs = Object.entries(holds).map(([s, h]) => [s, h.hold as number] as const).sort((a, b) => b[1] - a[1]);
  const ratio = hs[0]![1] / hs.at(-1)![1];
  const pass = hs[0]![0] === t.want && ratio >= 1.4;
  out.shapes[sh] = { counts: t.counts, gap: gap0, want: t.want, holds, best: hs[0]![0], ratio: Math.round(ratio * 100) / 100, pass };
  console.log(`${sh}: ${Object.entries(holds).map(([s, h]) => `${s} ${h.censored === "lo" ? "<" : h.censored === "hi" ? ">=" : ""}${h.hold.toFixed(2)}`).join("  ")}  best ${hs[0]![0]} ratio ${ratio.toFixed(2)} ${pass ? "PASS" : "fail"}`);
}
if (sv("json")) writeFileSync(sv("json")!, JSON.stringify(out, null, 1) + "\n");
