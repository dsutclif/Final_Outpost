// Bare duel sandbox (orchestrator 2026-12-02): flat map, the core as the only target, no walls/economy/story/scrap. One equal-salvage defence
// vs a steady stream of ONE attacker type, step D rules (applyStep), raider troopArmour as a run-time patch. Metric: attackers killed before the core falls.
// Defences are placed in the manifest at their real costs (tower 8, guard 4, barracks 5 + level-2 upgrade 40 = 45, since drones train only at level 2; the drones themselves are free).
// Usage: vite-node tools/rps-sandbox.ts -- <out.md> [budget=90] [stream=400] [armours=1,2,3] [seeds=4] [gap=0.7]
import { readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { createSim, TPS } from "../packages/sim/src/index.js";
import { playBot, commanderOnlyProfile } from "../packages/bots/src/index.js";
import { applyStep } from "./rps-steps.js";

const [out, budgetS, streamS, armS, seedsS, gapS] = process.argv.slice(2).filter((a) => a !== "--");
const BUDGET = Number(budgetS ?? 90), STREAM = Number(streamS ?? 400), SEEDS = Number(seedsS ?? 4);
const ARMOURS = (armS ?? "1,2,3").split(",").map(Number);
const GAP = Number(gapS ?? 0.7); // seconds between spawns
const PREP = 60; // seconds before the first attacker (barracks drones ramp up in this time)
const SLOW = "3"; // step D commander slow factor, as the level 10/15 runs
const RAIDER = "hostile.raider_humanoid";
const ATT: Record<string, string> = { raiders: RAIDER, crawlers: "hostile.creature", mites: "hostile.swarmling", warlords: "hostile.boss_armoured" };
const COST = { tower: 8, guard: 4, barracks: 45 }; // barracks 5 + its level-2 upgrade 40: drones only train from structure level 2 (troops.fromLevel)
type Mix = { tower: number; guard: number; barracks: number };
const half = BUDGET / 2;
const DEFS: Record<string, Mix> = {
  towers: { tower: Math.floor(BUDGET / COST.tower), guard: 0, barracks: 0 },
  guards: { tower: 0, guard: Math.floor(BUDGET / COST.guard), barracks: 0 },
  drones: { tower: 0, guard: 0, barracks: Math.floor(BUDGET / COST.barracks) },
  "guards+drones": { tower: 0, guard: Math.floor(half / COST.guard), barracks: Math.floor(half / COST.barracks) },
  commander: { tower: 0, guard: 0, barracks: 0 },
};
const spent = (x: Mix) => x.tower * COST.tower + x.guard * COST.guard + x.barracks * COST.barracks;

const base = JSON.parse(readFileSync("levels/packs/s1/s1-L010.json", "utf8"));
const core = base.entities.find((e: any) => e.type === "sink.core");
const manifest = (mix: Mix, type: string): any => {
  const m = JSON.parse(JSON.stringify(base));
  const [cx, cy] = core.at as [number, number];
  m.entities = [{ ...core, params: { ...core.params, level: 2, fuel: 9999 } }];
  // defences in a tight cluster on the north (attacker) side of the core
  const spots: [number, number][] = Array.from({ length: 24 }, (_, k) => { const a = (-160 + (k % 12) * (140 / 11)) * Math.PI / 180, r = k < 12 ? 55 : 100; return [Math.cos(a) * r, Math.sin(a) * r]; });
  let i = 0;
  const at = (): [number, number] => { const s = spots[i++ % spots.length]!; return [cx + s[0], cy + s[1]]; };
  for (let k = 0; k < mix.tower; k++) m.entities.push({ type: "struct.ranged_defense", id: `t${k}`, at: at() });
  for (let k = 0; k < mix.barracks; k++) m.entities.push({ type: "struct.barracks", id: `b${k}`, at: at() });
  m.people = Array.from({ length: mix.guard }, () => ({ role: "role.defender" }));
  m.waves = [{ t: PREP, counts: { [type]: STREAM }, side: "n", gap: GAP, shape: "raider" }];
  m.goal = { type: "waves_survived", n: 1 };
  delete m.objectives; m.fail = ["meter.lifeline", "meter.base_health"]; m.events = [];
  m.params = { ...m.params, "start.currency": 0, "housing.base": 99, "defense.maxLive": 1 };
  return m;
};

interface R { kills: number; won: boolean; src: Record<string, number> }
const run = (def: string, type: string, seed: number): R => {
  const m = manifest(DEFS[def]!, type);
  const maxTicks = Math.round((PREP + STREAM * GAP + 900) * TPS);
  if (def === "commander") {
    const r = playBot(m, { ...commanderOnlyProfile(), commander: "surge" }, seed, { maxTicks });
    const ks = r.trace.killsBy ?? {};
    return { kills: Object.values(ks).reduce((a: number, b: any) => a + b, 0) as number, won: r.won, src: ks };
  }
  const sim = createSim(m, { content });
  for (const s of sim.state.structures) if (s.type === "struct.barracks") s.level = 2;
  for (let t = 0; t < maxTicks && !sim.state.over; t++) sim.step({ dx: 0, dy: 0 });
  return { kills: sim.state.stats.kills ?? 0, won: !!sim.state.won, src: { ...(sim.state.stats.killsBy ?? {}) } };
};

// What troopArmour reduces (packages/sim/src/systems/combat.ts landed(): only hits by "troop" = barracks drones).
let md = `# RPS bare duel sandbox\n\n`;
md += `**What raider troopArmour reduces** (combat.ts \`landed()\`): ONLY hits by \`by === "troop"\`, i.e. barracks drones. Guards ("resident"), towers ("structure") and the commander ("player") take NO reduction from it; they only lose \`armour\` (guards pierce it under traits bit 2). So raising raider troopArmour weakens drones, never guards or towers.\n\n`;
md += `Setup: flat map (level 10 core, everything else removed, core level 2), step D (traits 3, tower damage 4, warlord plating 9) with commander slow x${SLOW}, budget ${BUDGET} salvage per defence, real costs (tower ${COST.tower}, guard ${COST.guard}, barracks ${COST.barracks} = 5 + 40 level-2 upgrade, drones free; drones row = ${Math.floor(BUDGET / COST.barracks)} barracks placed at level 2 in the sim state). Spent: ${Object.entries(DEFS).map(([k, v]) => `${k} ${spent(v)}`).join(", ")}. Mix: ${JSON.stringify(DEFS)}.\n`;
md += `Stream: ${STREAM} attackers of one type, gap ${GAP} s from t=${PREP} s (a stream of warlords = hostile.boss_armoured, not the final boss), one wave. Commander idle in every row except "commander" (surge bot, no purchases). Metric: kills before the core falls; "*" = censored (a seed killed the whole stream with the core alive, kills = ${STREAM}). Seeds 1..${SEEDS}. Cell = mean (min).\n\n`;
const verdictRows: Record<number, Record<string, Record<string, number[]>>> = {};
for (const arm of ARMOURS) {
  applyStep(content, `D@${SLOW}`);
  (content.hostiles as any)[RAIDER].troopArmour = arm;
  const tab: Record<string, Record<string, number[]>> = {}, cen: Record<string, Record<string, boolean>> = {};
  for (const d of Object.keys(DEFS)) {
    tab[d] = {}; cen[d] = {};
    for (const [an, at] of Object.entries(ATT)) {
      const ks: number[] = [];
      for (let s = 1; s <= SEEDS; s++) { const r = run(d, at, s); ks.push(r.kills); if (r.won) cen[d]![an] = true; }
      tab[d]![an] = ks;
    }
    console.log(`armour ${arm} ${d}`, Object.entries(tab[d]!).map(([a, k]) => `${a} ${k.join("/")}`).join(" "));
  }
  verdictRows[arm] = tab;
  md += `## troopArmour ${arm}\n\n| defence | ${Object.keys(ATT).join(" | ")} |\n|---|${Object.keys(ATT).map(() => "---").join("|")}|\n`;
  for (const d of Object.keys(DEFS)) md += `| ${d} | ${Object.keys(ATT).map((a) => { const k = tab[d]![a]!; return `${(k.reduce((x, y) => x + y, 0) / k.length).toFixed(1)} (${Math.min(...k)})${cen[d]![a] ? "*" : ""}`; }).join(" | ")} |\n`;
  const T = tab["towers"]!["raiders"]!, G = tab["guards"]!["raiders"]!, GD = tab["guards+drones"]!["raiders"]!;
  md += `\nRaiders ratio per seed: towers/guards ${T.map((t, i) => (t / Math.max(1, G[i]!)).toFixed(2)).join(", ")}; towers/(guards+drones) ${T.map((t, i) => (t / Math.max(1, GD[i]!)).toFixed(2)).join(", ")}\n\n`;
}
const ratios = (arm: number) => { const t = verdictRows[arm]!; const T = t["towers"]!["raiders"]!, G = t["guards"]!["raiders"]!, GD = t["guards+drones"]!["raiders"]!; return T.flatMap((x, i) => [x / Math.max(1, G[i]!), x / Math.max(1, GD[i]!)]); };
const best = (arm: number, a: string, ds: string[]) => { const t = verdictRows[arm]!; const mean = (d: string) => t[d]![a]!.reduce((x, y) => x + y, 0) / SEEDS; return ds.reduce((b, d) => (mean(d) > mean(b) ? d : b)); };
const ok = ARMOURS.filter((a) => { const r = ratios(a); return Math.min(...r) >= 1.5 && r.filter((_, i) => i % 2 === 0).reduce((x, y) => x + y, 0) / SEEDS >= 2 && r.filter((_, i) => i % 2 === 1).reduce((x, y) => x + y, 0) / SEEDS >= 2; });
const L = ok[0];
md += `## Verdict\n\n`;
md += `1. troopArmour touches drone hits only; guards/towers/commander unaffected, so guards still kill raiders in the same 2 hits at any armour.\n`;
md += `2. Lowest armour with towers >= 2x guards AND >= 2x guards+drones vs raiders (mean), no seed under 1.5x: ${L ?? "NONE of " + ARMOURS.join(",")}. (Ratios are in the tables above.)\n`;
if (L !== undefined) {
  const all = ["towers", "guards", "drones", "guards+drones", "commander"];
  const wb = best(L, "warlords", all), mb = best(L, "mites", all);
  md += `3. At armour ${L}: best defence vs warlords = ${wb}: guards best vs warlord ${wb === "guards" ? "CONFIRMED" : "NOT CONFIRMED"}.\n4. At armour ${L}: best vs mites = ${mb}: drones best vs mites ${mb === "drones" ? "CONFIRMED" : "NOT CONFIRMED"}.\n`;
} else md += `3. Guards best vs warlord / 4. drones best vs mites: see tables (no armour met the raider condition).\n`;
md += `5. Sandbox only (no walls, no economy, stream ${STREAM}, budget ${BUDGET}); step D rules; raider troopArmour patched at run time, enemies.json untouched.\n`;
writeFileSync(out!, md);
console.log(md.split("## Verdict")[1]);
