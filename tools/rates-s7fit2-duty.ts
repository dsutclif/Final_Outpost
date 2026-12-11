// S7 fit2 step 1 (outpost-ops#523 follow-up): the tower duty rule (Fit.towerDuty) on the towers-first bot's own builds, against the sim's kill rates.
//   pnpm exec vite-node tools/rates-s7fit2-duty.ts
// Per cell: the calculator's static tower rate K on the head (eta 0.608 / eta 1 / duty: every tower busy), then runWave (decoys on) with eta 0.608, eta 1 and the duty
// rule: hold, peak, kills per second by second (entry clock), the mean over the saturated part (seconds with a queue), and each built tower's busy share of the fight.
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { defaultFit, emptyPlan, holds, levelModel, rate, runWave, waveOf, type Fit } from "../packages/generator/src/windows.js";

// sim (tools/rates-s7-fix-towers.ts seed 1; DRONES-REPORT Step 5): the bot's towers at the wave start, the rate, the body count (0 = duration fixed), the sim's kill rate
const CELLS: { lv: string; wi: number; build: string; gap: number; n: number; sim: string }[] = [
  { lv: "015", wi: 1, build: "e1:2,e2:2", gap: 3, n: 168, sim: "7.8 flat (7-9 from 9 s to 30 s)" },
  { lv: "010", wi: 1, build: "n1:1,n2:1,n3:1,n4:1,w1:1", gap: 3, n: 120, sim: "ramp 2 5 5 6 7 8 10 11 12 10 11 11, ~11 (incl. commander ~0.4)" },
  { lv: "010", wi: 2, build: "n1:1,n2:1,n3:1,n4:1,w1:2,w2:1", gap: 3, n: 0, sim: "~8, peak live 127, lost 38.9 s" },
  { lv: "021", wi: 2, build: "e1:1,e2:1,e3:1,e4:1,n1:1,n2:1,n3:1,n4:1,n5:1", gap: 2, n: 0, sim: "13-14, peak live 154, lost 43.2 s" },
];
const skill = Number(process.argv.find((a) => a.startsWith("--skill="))?.slice(8) ?? 0.982);
for (const c of CELLS) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${c.lv}.json`, "utf8"))) as any;
  const cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${c.lv}` }), `s1-L${c.lv}`);
  const p = { ...emptyPlan(m), commander: !process.argv.includes("--no-cmd") };
  for (const it of c.build.split(",")) { const [id, tier] = it.split(":"); const i = m.towers.findIndex((t) => t.ids.some((x) => x === id || x.endsWith(`_${id}`))); if (i < 0) throw new Error(`no pad ${id} in ${m.towers.map((t) => t.ids.join("/")).join(" ")}`); p.towers[i] = Number(tier); }
  const w0 = waveOf(m, c.wi), n0 = w0.counts.reduce((s, [, k]) => s + k, 0), scale = c.n > 0 ? c.n / n0 : w0.gapTicks / c.gap;
  const wave = { ...waveOf(m, c.wi, scale, c.gap), trace: true }, head = wave.counts[0]![0], N = wave.counts.reduce((s, [, k]) => s + k, 0);
  const built = m.towers.map((t, i) => ({ i, id: t.ids[0], tier: p.towers[i] })).filter((x) => x.tier! > 0);
  console.log(`\nL${c.lv} w${c.wi} lane ${wave.lane} build [${built.map((b) => `${b.id}:t${b.tier}`).join(" ")}] ${N} bodies (${wave.counts.map(([t, k]) => `${t} ${k}`).join(", ")}) at ${(30 / c.gap).toFixed(1)}/s | sim ${c.sim}`);
  const all = m.towers.map(() => true);
  const kE = (eta: number) => rate(m, { ...defaultFit(), eta: { ...defaultFit().eta, tower: eta } }, skill, p, head, 0, "tower", wave.lane);
  console.log(`  static K on ${head}: eta 0.608 ${kE(0.608).toFixed(2)} | eta 1 ${kE(1).toFixed(2)} | duty, all busy ${rate(m, { ...defaultFit(), towerDuty: true }, skill, p, head, 0, "tower", wave.lane, all).toFixed(2)}`);
  const variants: [string, Fit][] = [["eta0.608", defaultFit()], ["eta1", { ...defaultFit(), eta: { ...defaultFit().eta, tower: 1 } }], ["duty", { ...defaultFit(), towerDuty: true }]];
  for (const [name, f] of variants) {
    const o = runWave(m, f, skill, p, wave, "tower"), kt = o.trace!.killT, T = Math.ceil(o.lastKillS) + 1, by = new Array<number>(T).fill(0);
    for (const k of kt) by[Math.min(T - 1, Math.floor(k))]!++;
    // saturated: seconds where kills happened and fewer had been killed than had arrived by the end of that second (a queue stood)
    const arr = (s: number) => Math.min(N, Math.floor(s / (c.gap / 30)) + 1);
    let kills = 0, secs = 0, cum = 0; for (let s = 0; s < T; s++) { cum += by[s]!; if (by[s]! > 0 && cum < arr(s + 1) - 1) { kills += by[s]!; secs++; } }
    const busy = built.map((b) => `${b.id}:${(o.trace!.busyS[b.i]! / Math.max(1e-9, o.lastKillS)).toFixed(2)}`).join(" ");
    console.log(`  ${name.padEnd(8)} hold=${holds(m, o)} peak=${o.peakLive} all=${o.liveAll} lastKill=${o.lastKillS.toFixed(1)} gateLeft=${o.gateLeft.toFixed(0)} | saturated ${secs} s mean ${(kills / Math.max(1, secs)).toFixed(2)}/s`);
    console.log(`    kills/s: ${by.join(" ")}`);
    if (name === "duty") console.log(`    busy share: ${busy}`);
  }
}
// --geo: each built tower's reach on the wave's lane (towerOn: chord s from the gate outward, gate stand, walk in) and the zone walk per type
import { dwellParts, towerOn } from "../packages/generator/src/windows.js";
if (process.argv.includes("--geo")) for (const c of CELLS) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${c.lv}.json`, "utf8"))) as any;
  const cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${c.lv}` }), `s1-L${c.lv}`);
  const p = emptyPlan(m); for (const it of c.build.split(",")) { const [id, tier] = it.split(":"); p.towers[m.towers.findIndex((t) => t.ids.some((x) => x.endsWith(`_${id}`)))] = Number(tier); }
  const wave = waveOf(m, c.wi), rg = m.inp.towerRange ?? [];
  console.log(`L${c.lv} w${c.wi} lane ${wave.lane} len ${m.paths[wave.lane]?.len} stand ${m.geo.stand} gateCore ${m.geo.gateCore[wave.lane]} ranges ${rg.join("/")} laneHalf ${m.laneHalf} cmdReach ${m.commanderReach}`);
  m.towers.forEach((tp, i) => { const tier = p.towers[i]!; if (!tier) return; const g = towerOn(m, tp, wave.lane, rg[tier - 1] ?? 0); console.log(`  ${tp.ids[0]} t${tier} at ${tp.at?.map((v) => v.toFixed(0))} lo ${g.lo.toFixed(0)} hi ${g.hi.toFixed(0)} gate ${g.gate} inner ${g.inner} reach ${g.reach}`); });
  for (const [ty] of wave.counts) { const d = dwellParts(m, p, wave, ty, "tower", true); console.log(`  ${ty} speed ${m.attackers[ty]!.speed} walk ${d.walk.toFixed(2)} s (${(d.walk * m.attackers[ty]!.speed).toFixed(0)}) brk ${d.brk.toFixed(1)}`); }
}
