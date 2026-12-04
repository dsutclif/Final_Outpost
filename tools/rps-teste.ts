// Test E (Phase 2 gates): the Test A method on the real level files (levels/packs/s1/s1-L0NN.json, E_LEVEL=10|15|21), waves as written, combat.traits and commander intervals from the level params.
// Run-time patch: step D unit stats only (tower damage 4, warlord plating 9). 4 seeds (sim seed + wave start shift +0/+3/-3/+6 s, gap x1/.97/1.03/.94).
//   run:     E_LEVEL=10 vite-node tools/rps-teste.ts -- run <wave k> <sizes csv> <out.jsonl> [rows csv]   (sizes multiply wave k's counts; a warlord group stays 3)
//   opening: E_LEVEL=10 vite-node tools/rps-teste.ts -- opening <out.jsonl>   (wave 0 alone: buys before it spawns, first-buy seconds per row and seed)
//   report:  E_LEVEL=10 vite-node tools/rps-teste.ts -- report <out.md> <jsonl...>
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { playBot, onlyProfile, withoutProfile, FULL_BOT, Brain } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { cutToWave, scaleGap } from "../packages/generator/src/defendProbe.js";
import { canHurt } from "../packages/generator/src/defendTune.js";
import { applyStep } from "./rps-steps.js";

const [mode, ...rest] = process.argv.slice(2).filter((a) => a !== "--");
const LEVEL = process.env.E_FILE ?? `levels/packs/s1/s1-L0${process.env.E_LEVEL}.json`;
const SEEDS = (process.env.E_SEEDS === "6" ? [1, 2, 3, 4, 5, 6] : [1, 2, 3, 4]), DT = [0, 3, -3, 6, -6, 9], DG = [1, 0.97, 1.03, 0.94, 1.05, 0.91]; // 6 seeds for the guard-count gate
const ALL = ["towers", "guards", "guards_noheal", "drones", "no_towers", "no_guards", "no_drones", "full"] as const;
type Row = (typeof ALL)[number];
const STRAT: Record<string, string> = { towers: "turrets_first", guards: "guards_first", guards_noheal: "guards_first", drones: "drones_first", no_towers: "without_turrets", no_guards: "without_guards", no_drones: "without_drones", full: "full" };
const WL = "hostile.boss_armoured";

// Test E: combat.traits, guardArmour (content) and the commander intervals (level params) come from the real files. Only the two unit stats of step D are patched at run time: tower damage 4 and warlord plating 9 (content, not per level: a Doug call to bake).
if (!process.env.E_NOSTAT) applyStep(content, "D");
let CAP = process.env.E_CAP ? Number(process.env.E_CAP) : Infinity, NOHEAL = false;
const origEx = (Brain.prototype as any).excludedByOnly;
(Brain.prototype as any).excludedByOnly = function (this: any, s: any): boolean {
  const e = this.cp.entityById[s.pad];
  if (e && e.type === "pad.hire" && this.cp.roles[e.role.role]?.behavior === "guard" && (this.hiresByPad[s.pad] ?? 0) >= CAP) return true;
  return origEx.call(this, s);
};
const origRev = (Brain.prototype as any).reviveTarget;
(Brain.prototype as any).reviveTarget = function (this: any, st: any): any { return NOHEAL ? null : origRev.call(this, st); };
const profileOf = (b: Row): any => {
  const base = b === "full" ? FULL_BOT : b === "no_towers" ? withoutProfile("turrets") : b === "no_guards" ? withoutProfile("guards") : b === "no_drones" ? withoutProfile("drones") : onlyProfile(({ towers: "turrets", guards: "guards", guards_noheal: "guards", drones: "drones" } as any)[b]);
  return { ...base, commander: "surge" };
};
const m0 = JSON.parse(JSON.stringify(repin(JSON.parse(readFileSync(LEVEL, "utf8")))));
const scale = (c: Record<string, number>, g: number): Record<string, number> => Object.fromEntries(Object.entries(c).map(([t, n]) => [t, t === WL ? n : Math.max(1, Math.round(n * g))]));
const play = (b: Row, k: number, g: number, seed: number, cut: number): any => {
  NOHEAL = b === "guards_noheal";
  const x = cutToWave(JSON.parse(JSON.stringify(m0)), cut);
  for (let j = 0; j <= cut; j++) {
    const w = x.waves[j];
    let c: Record<string, number> = j === k ? scale(w.counts, g) : { ...w.counts };
    // an only-X row's wave k loses the attackers it cannot hurt (as the tuner and Test A); earlier waves stay whole except attackers it cannot hurt
    if (b !== "full" && b !== "no_towers" && b !== "no_guards" && b !== "no_drones") for (const t of Object.keys(c)) if (!canHurt(content, STRAT[b]!, t, Number((m0 as any).params["combat.traits"] ?? 0))) delete c[t];
    if (Object.keys(c).length === 0) c["hostile.creature"] = 1;
    w.counts = c;
    w.t = Number(w.t) + DT[seed - 1]!;
    w.gap = (j === k && !process.env.E_FIXGAP ? scaleGap(Number(w.gap), g) : Number(w.gap)) * DG[seed - 1]!; // density: a wave m times bigger spawns m times faster (as the tuner)
  }
  const endT = Math.max(...x.waves.map((w: any) => Number(w.t) + Object.values(w.counts as Record<string, number>).reduce((a, n) => a + n, 0) * Number(w.gap ?? 0.7)));
  return playBot(x, profileOf(b), seed, { maxTicks: Math.round((endT + 900) * TPS) });
};

if (mode === "run") {
  const [kS, sizesS, out, rowsS] = rest as [string, string, string, string?];
  const K = Number(kS), sizes = sizesS.split(",").map(Number);
  const rows = (rowsS ? rowsS.split(",") : [...ALL]) as Row[];
  const res: Record<string, any[]> = {};
  const t0 = Date.now();
  for (const g of sizes) for (const b of rows) {
    const rs = SEEDS.map((s) => { const r = play(b, K, g, s, K); return { won: r.won, reason: r.reason, guards: r.defend?.guardsAtWarlord, death: r.defend?.waveOfDeath }; });
    res[`${b}@${g}`] = rs;
    console.log(`k${K} ${b} ${g}x`, rs.map((r) => `${r.won ? "W" : "L"}${r.reason === "budget" ? "B" : ""}`).join(" "), `${Math.round((Date.now() - t0) / 1000)}s`);
  }
  appendFileSync(out, JSON.stringify({ k: K, shape: m0.waves[K].shape, counts: m0.waves[K].counts, sizes, res }) + "\n");
  console.log("done", K);
} else if (mode === "opening") {
  const [out] = rest as [string];
  const t0 = m0.waves[0].t;
  const rec: any = { wave0t: t0, rows: {} };
  for (const b of ["towers", "guards", "drones", "full"] as Row[]) {
    rec.rows[b] = SEEDS.map((s) => {
      const r = play(b, 0, 1, s, 0);
      const d = r.defend!;
      const before = d.buys.map((x: string, i: number) => [x, d.buyAt?.[i]] as [string, number]).filter(([x]: [string, number]) => x.startsWith("-1:"));
      return { won: r.won, buysBefore: before.length, firstBuyS: before.length ? Math.min(...before.map(([, t]: [string, number]) => t)) : null, shift: DT[s - 1] };
    });
    console.log("opening", b, JSON.stringify(rec.rows[b]));
  }
  appendFileSync(out, JSON.stringify(rec) + "\n");
} else if (mode === "report") {
  const [out, ...files] = rest;
  const recs: any[] = files.flatMap((f) => readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))).filter((r) => r.k !== undefined);
  const wr = (rs: any[]): number => rs.filter((r) => r.won).length;
  let md = "# Level 15 reshape: Test A method on the level's own waves\n\n";
  const lines: string[] = [];
  for (const r of recs) {
    md += `## wave ${r.k} (${r.shape}) ${JSON.stringify(r.counts)}\n\n| row | ${r.sizes.map((g: number) => g + "x").join(" | ")} |\n|---|${r.sizes.map(() => "---").join("|")}|\n`;
    const rowsHere = [...new Set(Object.keys(r.res).map((k) => k.split("@")[0]!))];
    for (const b of rowsHere) md += `| ${b} | ${r.sizes.map((g: number) => (r.res[`${b}@${g}`] ? `${wr(r.res[`${b}@${g}`])}/4` : "-")).join(" | ")} |\n`;
    md += "\n";
  }
  writeFileSync(out!, md);
  console.log(md);
}
