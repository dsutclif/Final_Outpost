// Test A (orchestrator 2026-12-03): fixed stream sizes (1x, 3x, 8x of the level's real wave) scored by win rate over 4 seeds and core hp left, plus the "guard armour" rule:
// guardArmour = what comes off every GUARD hit on a raider (control 0 = guards hit for 3, value 1 = hit for 2... see VALUES: the listed number is the damage a guard deals to a raider).
// Run-time patches only: step D rules (traits 3, tower damage 4, plating 9, commander slowed), traits bit 4 + raider.guardArmour set on the loaded content, guard cap 4/8/4, pure raider waves as in Test C.
// Seeds: sim seed plus each wave's start shift +0/+3/-3/+6 s and gap x1/.97/1.03/.94 (as Test C).
// Usage: vite-node tools/rps-testa.ts -- run <rps dir> <level 10|15|21> <wave k> <guard dmg to raider 3|1|0> <out.jsonl>
//        vite-node tools/rps-testa.ts -- report <rps dir> <out.md> <jsonl...>
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { playBot, onlyProfile, withoutProfile, FULL_BOT, Brain } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { cutToWave } from "../packages/generator/src/defendProbe.js";
import { reshapeWaves, canHurt, scaleShaped } from "../packages/generator/src/defendTune.js";
import { applyStep } from "./rps-steps.js";

const [mode, ...rest] = process.argv.slice(2).filter((a) => a !== "--");
const SLOW: Record<string, string> = { "10": "3", "15": "3", "21": "2" };
const CAPS: Record<string, number> = { "10": 4, "15": 8, "21": 4 };
const RAIDER = "hostile.raider_humanoid";
const SEEDS = [1, 2, 3, 4], DT = [0, 3, -3, 6], DG = [1, 0.97, 1.03, 0.94];
const ROWS = ["towers", "guards", "guards_noheal", "drones", "guards_drones", "no_towers", "full"] as const;
type Row = (typeof ROWS)[number];
const STRAT: Record<string, string> = { towers: "turrets_first", guards: "guards_first", guards_noheal: "guards_first", drones: "drones_first", no_towers: "without_turrets", guards_drones: "without_turrets", full: "full" };

let CAP = Infinity, NOHEAL = false;
const origEx = (Brain.prototype as any).excludedByOnly;
(Brain.prototype as any).excludedByOnly = function (this: any, s: any): boolean {
  if (Number.isFinite(CAP)) {
    const e = this.cp.entityById[s.pad];
    if (e && e.type === "pad.hire" && this.cp.roles[e.role.role]?.behavior === "guard" && (this.hiresByPad[s.pad] ?? 0) >= CAP) return true;
  }
  return origEx.call(this, s);
};
const origRev = (Brain.prototype as any).reviveTarget;
(Brain.prototype as any).reviveTarget = function (this: any, st: any): any { return NOHEAL ? null : origRev.call(this, st); };

const profileOf = (b: Row): any => {
  const base = b === "full" ? FULL_BOT : b === "no_towers" || b === "guards_drones" ? withoutProfile("turrets") : onlyProfile(({ towers: "turrets", guards: "guards", guards_noheal: "guards", drones: "drones" } as any)[b]);
  return { ...base, commander: "surge" };
};
const hp = (t: string): number => Number((content.hostiles as any)[t]?.hp ?? 1);

if (mode === "run") {
  const [dir, L, kS, vS, out] = rest as [string, string, string, string, string];
  const K = Number(kS), V = Number(vS);
  applyStep(content, `D@${SLOW[L!]}`);
  if (V < 3) { (content.defaults as any)["combat.traits"] = process.env.RPS_FIX ? 3 | 4 | 8 : 3 | 4; if (V !== 1) (content.hostiles as any)[RAIDER].guardArmour = 3 - V; }
  CAP = CAPS[L!]!;
  const rows = readFileSync(`${dir}/L${L}-D.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const m = JSON.parse(JSON.stringify(repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8"))))); reshapeWaves(m, content);
  const counts: Record<string, number>[] = rows.map((r: any) => ({ ...r.counts }));
  const shapes: string[] = rows.map((r: any) => r.shape);
  counts.forEach((c, j) => {
    if (shapes[j] !== "raider") return;
    const threat = Object.entries(c).reduce((a, [t, n]) => a + n * hp(t), 0);
    const esc: Record<string, number> = {};
    for (const [t, n] of Object.entries(c)) if (t !== RAIDER) esc[t] = n;
    counts[j] = { [RAIDER]: Math.round(threat / hp(RAIDER)) };
    const w = shapes.findIndex((s, i) => i > j && s === "warlord");
    if (w >= 0) for (const [t, n] of Object.entries(esc)) counts[w]![t] = (counts[w]![t] ?? 0) + n;
  });
  const shape = shapes[K]!;
  const sizes = shape === "swarm" && Object.values(counts[K]!).reduce((a, b) => a + b, 0) > 800 ? [1, 3] : [1, 3, 8, 24]; // 24x is beyond the brief: L15 wave 1 is so small that every row wins 8x
  const mk = (b: Row, g: number, seed: number): { won: boolean; hp: number; reason: string } => {
    NOHEAL = b === "guards_noheal";
    const x = cutToWave(JSON.parse(JSON.stringify(m)), K);
    for (let j = 0; j <= K; j++) {
      let c: Record<string, number> = j === K ? (shape === "warlord" ? scaleShaped(counts[j]!, g, content) : Object.fromEntries(Object.entries(counts[j]!).map(([t, n]) => [t, Math.max(1, Math.round(n * g))]))) : { ...counts[j]! };
      if (b !== "full" && b !== "no_towers" && b !== "guards_drones") for (const t of Object.keys(c)) if (!canHurt(content, STRAT[b]!, t)) delete c[t];
      if (Object.keys(c).length === 0) c["hostile.creature"] = 1;
      x.waves[j].counts = c;
      x.waves[j].t = Number(x.waves[j].t) + DT[seed - 1]!;
      x.waves[j].gap = Number(x.waves[j].gap) * DG[seed - 1]!;
    }
    const endT = Math.max(...x.waves.map((w: any) => Number(w.t ?? 0) + Object.values(w.counts as Record<string, number>).reduce((a, n) => a + n, 0) * Number(w.gap ?? 0.7)));
    const r = playBot(x, profileOf(b), seed, { maxTicks: Math.round((endT + 900) * TPS) });
    if (process.env.RPS_DBG) console.log(`DBG ${b} ${g}x seed${seed} ${r.won ? "W" : "L"} ${r.reason} death w${r.defend?.waveOfDeath} baseHp ${JSON.stringify(r.defend?.baseHp)} guardsAtWarlord ${r.defend?.guardsAtWarlord} buys ${JSON.stringify(r.defend?.buys)} towers ${JSON.stringify(r.defend?.towers)} dmgBy ${JSON.stringify(r.dmgBy)} pads ${JSON.stringify(r.used.pads)}`);
    return { won: r.won, hp: r.won ? Math.round(r.margin * 1000) / 1000 : 0, reason: r.reason };
  };
  if (process.env.RPS_DBG) { const [b, g, sd] = process.env.RPS_DBG.split(":"); mk(b as Row, Number(g), Number(sd)); process.exit(0); }
  const t0 = Date.now();
  const res: Record<string, any> = {};
  for (const g of sizes) for (const b of ROWS) {
    const rs = SEEDS.map((s) => mk(b, g, s));
    res[`${b}@${g}`] = rs;
    console.log(`L${L} k${K} v${V} ${b} ${g}x`, rs.map((r) => `${r.won ? "W" : "L"}${r.hp.toFixed(2)}${r.reason === "budget" ? "B" : ""}`).join(" "), `${Math.round((Date.now() - t0) / 1000)}s`);
  }
  appendFileSync(out, JSON.stringify({ level: L, k: K, shape, value: V, bodies: Object.values(counts[K]!).reduce((a, b) => a + b, 0), counts: counts[K], sizes, res, s: Math.round((Date.now() - t0) / 1000) }) + "\n");
  console.log("done", L, K, V);
} else if (mode === "report") {
  const [, out, ...files] = rest;
  const recs: any[] = files.flatMap((f) => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  const mean = (a: number[]): number => a.reduce((x, y) => x + y, 0) / a.length;
  const wr = (rs: any[]): number => rs.filter((r) => r.won).length;
  const cell = (rs: any[]): string => `${wr(rs)}/4 hp ${mean(rs.map((r) => r.hp)).toFixed(2)}`;
  let md = `# Test A: guard armour (guard damage to a raider 3 / 1 / 0), fixed stream sizes\n\nStep D rules, guard cap 4/8/4, pure raider waves, surge commander; sizes are multiples of the level's real wave. Cell = wins out of 4 seeds, mean core hp left (0 when lost). Seeds: sim seed + wave start shift +0/+3/-3/+6 s + gap x1/.97/1.03/.94. Rows: towers, guards (with commander revive), guards_noheal (commander never revives), drones, guards_drones (= everything-but-towers minus nothing: same buy set as no_towers), no_towers, full kit.\n\n`;
  md += `Reading notes: (1) core hp left is 1.00 on every win, so it separates nothing; win rate per size is the measure. (2) Single-strategy rows (towers, guards, drones) delete the attackers they cannot hurt (canHurt filter), so on the warlord stream 'towers 4/4' means towers against the escort only; those rows are not warlord passes. (3) The 24x column is beyond the brief. (4) Level 15 seed 2: the towers-only and full-kit bots buy nothing before wave 0 (the swarm) and the core dies there at every value, a level/seed effect, not armour; guards or drones rows survive that wave.

`;
  const verdict: string[] = [];
  const key = (r: any): string => `L${r.level} wave ${r.k} (${r.shape})`;
  const groups = [...new Set(recs.map(key))];
  for (const gk of groups) {
    md += `## ${gk}\n\n`;
    for (const r of recs.filter((x) => key(x) === gk).sort((a, b) => b.value - a.value)) {
      md += `### guard damage to raider = ${r.value}${r.value === 3 ? " (control, today)" : ""}, ${r.bodies} bodies at 1x\n\n| row | ${r.sizes.map((g: number) => g + "x").join(" | ")} |\n|---|${r.sizes.map(() => "---").join("|")}|\n`;
      for (const b of ROWS) md += `| ${b} | ${r.sizes.map((g: number) => cell(r.res[`${b}@${g}`])).join(" | ")} |\n`;
      const f = (b: string, g: number): any[] => r.res[`${b}@${g}`];
      const line: string[] = [];
      if (r.shape === "raider") {
        // ratio = how many times bigger a stream the towers beat than everything-but-towers: read off the sizes ladder (highest size with 4/4... use win count at each size)
        const lad = (b: string): string => r.sizes.map((g: number) => `${g}x:${wr(f(b, g))}`).join(" ");
        md += `\nWin counts per size: towers ${lad("towers")}; everything-but-towers ${lad("no_towers")}; guards ${lad("guards")}; guards no heal ${lad("guards_noheal")}; drones ${lad("drones")}; full ${lad("full")}.\n\n`;
        const holdSeed = (b: string, i: number): number => Math.max(0, ...r.sizes.filter((g: number) => f(b, g)[i].won));
        const hT = [0, 1, 2, 3].map((i) => holdSeed("towers", i)), hN = [0, 1, 2, 3].map((i) => holdSeed("no_towers", i));
        const ratios = hT.map((t: number, i: number) => (hN[i] === 0 ? (t > 0 ? Infinity : NaN) : t / hN[i]!)).filter((x: number) => !Number.isNaN(x));
        const fin = ratios.map((x: number) => (x === Infinity ? 99 : x));
        const ratioOk = fin.length > 0 && mean(fin) >= 2 && Math.min(...fin) >= 1.5;
        md += `Per-seed hold (largest listed size won): towers ${hT.join(", ")}; everything-but-towers ${hN.join(", ")}; ratios ${ratios.map((x: number) => (x === Infinity ? "inf" : x.toFixed(2))).join(", ")} (seeds where both lose even 1x are left out).

`;
        const t3 = wr(f("towers", 3)), n3 = wr(f("no_towers", 3)), g3 = wr(f("guards", 3)), gn3 = wr(f("guards_noheal", 3)), d3 = wr(f("drones", 3));
        const t8 = wr(f("towers", 8)), n8 = wr(f("no_towers", 8));
        const sepOk = ratioOk;
        const loses = g3 === 0 && d3 === 0 && gn3 === 0;
        const fullOk = wr(f("full", 1)) === 4;
        line.push(`${sepOk ? "GO" : "NO-GO"}: towers >= 2x everything-but-towers, no seed < 1.5x (mean ${fin.length ? mean(fin).toFixed(2) : "n/a"}, min ${fin.length ? Math.min(...fin).toFixed(2) : "n/a"}; wins 3x ${t3}/4 vs ${n3}/4, 8x ${t8}/4 vs ${n8}/4)`, `${loses ? "GO" : "NO-GO"}: guards-only (${g3}/4), guards-only no heal (${gn3}/4) and drones-only (${d3}/4) lose at 3x`, `${fullOk ? "GO" : "NO-GO"}: full kit wins 1x (${wr(f("full", 1))}/4)`);
      } else {
        const gA = wr(f("guards", 1)), fu = wr(f("full", 1));
        line.push(`${fu === 4 ? "GO" : "NO-GO"}: full kit passes 1x (${fu}/4); guards-only 1x ${gA}/4`);
      }
      md += line.map((l) => `- ${l}`).join("\n") + "\n\n";
      verdict.push(...line.map((l) => `${gk} v${r.value} ${l}`));
    }
  }
  md += `## All verdict lines\n\n${verdict.map((v) => `- ${v}`).join("\n")}\n`;
  writeFileSync(out!, md);
  console.log(verdict.join("\n"));
}
