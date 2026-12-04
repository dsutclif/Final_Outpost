// Test C (orchestrator 2026-12-03): guards capped in every bot + pure raider waves, step D rules, story levels untouched. Run-time patches only; nothing written to level files.
// Guard cap: Brain.excludedByOnly is wrapped so a guard hire pad is closed once the bot has hired CAP guards (warlord need + 1).
// Pure raider waves: every raider wave keeps only raiders, same THREAT (hp): raiders = round(sum hp / raider hp); the crawlers and mites taken out move to the next warlord wave as escort.
// Seeds: the sim stream alone gave identical brackets, so each seed also shifts every wave's start (+0,+3,-3,+6 s) and stretches its gap (x1,.97,1.03,.94).
// Usage: vite-node tools/rps-testc.ts -- run <rps dir> <level 10|15|21> <wave k> <out.jsonl>   (tuned wave sizes come from <rps dir>/L<level>-D.jsonl)
//        vite-node tools/rps-testc.ts -- report <rps dir> <out.md>
import { appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { playBot, onlyProfile, withoutProfile, FULL_BOT, Brain } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { cutToWave } from "../packages/generator/src/defendProbe.js";
import { reshapeWaves, convergeHold, canHurt, scaleShaped } from "../packages/generator/src/defendTune.js";
import { applyStep } from "./rps-steps.js";

const [mode, ...rest] = process.argv.slice(2).filter((a) => a !== "--");
const SLOW: Record<string, string> = { "10": "3", "15": "3", "21": "2" };
const CAPS: Record<string, number> = { "10": 4, "15": 8, "21": 4 }; // planned guard supply given by the orchestrator: warlord need + 1 (L10 3+1, L21 3+1, L15 as given)
const RAIDER = "hostile.raider_humanoid", WL = "hostile.boss_armoured";
const SPAWN_LIMIT = 6000; // bodies in the tested wave (was 3000 in the pure run, which censored every tower-class row)
const SEEDS = [1, 2, 3, 4], DT = [0, 3, -3, 6], DG = [1, 0.97, 1.03, 0.94];
const BOTS = ["towers", "guards", "drones", "no_towers", "full", "no_guards"] as const;
type Bot = (typeof BOTS)[number];
const STRAT: Record<Bot, string> = { towers: "turrets_first", guards: "guards_first", drones: "drones_first", no_towers: "without_turrets", full: "full", no_guards: "without_guards" };

let CAP = Infinity, BUDGETLOSS = 0; const CAPOVR = process.env.RPS_CAP;
const origEx = (Brain.prototype as any).excludedByOnly;
(Brain.prototype as any).excludedByOnly = function (this: any, s: any): boolean {
  if (Number.isFinite(CAP)) {
    const e = this.cp.entityById[s.pad];
    if (e && e.type === "pad.hire" && this.cp.roles[e.role.role]?.behavior === "guard" && (this.hiresByPad[s.pad] ?? 0) >= CAP) return true;
  }
  return origEx.call(this, s);
};

const profileOf = (b: Bot): any => {
  const base = b === "full" ? FULL_BOT : b === "no_towers" ? withoutProfile("turrets") : b === "no_guards" ? withoutProfile("guards") : onlyProfile(({ towers: "turrets", guards: "guards", drones: "drones" } as any)[b]);
  return { ...base, commander: "surge" };
};
const hp = (t: string): number => Number((content.hostiles as any)[t]?.hp ?? 1);

if (mode === "run") {
  const [dir, L, kS, out] = rest as [string, string, string, string];
  const K = Number(kS);
  applyStep(content, `D@${SLOW[L!]}`);
  CAP = CAPOVR !== undefined ? Number(CAPOVR) : CAPS[L!]!;
  const rows = readFileSync(`${dir}/L${L}-D.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const m = JSON.parse(JSON.stringify(repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8"))))); reshapeWaves(m, content);
  // tuned counts per wave from the D run, then the pure-raider transform
  const counts: Record<string, number>[] = rows.map((r: any) => ({ ...r.counts }));
  const shapes: string[] = rows.map((r: any) => r.shape);
  const moved: Record<string, number>[] = counts.map(() => ({}));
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
  const bots: Bot[] = process.env.RPS_ONLY ? [process.env.RPS_ONLY as Bot] : shape === "raider" ? ["towers", "guards", "drones", "no_towers", "full"] : ["guards", "no_guards", "towers", "drones", "full"];
  const bodies = Object.values(counts[K]!).reduce((a, b) => a + b, 0);
  const gMax = SPAWN_LIMIT / bodies;
  const mk = (b: Bot, g: number, seed: number): boolean => {
    const x = cutToWave(JSON.parse(JSON.stringify(m)), K);
    for (let j = 0; j <= K; j++) {
      let c: Record<string, number> = j === K ? (shape === "warlord" ? scaleShaped(counts[j]!, g, content) : Object.fromEntries(Object.entries(counts[j]!).map(([t, n]) => [t, Math.max(1, Math.round(n * g))]))) : { ...counts[j]! };
      if (b !== "full" && b !== "no_towers" && b !== "no_guards") for (const t of Object.keys(c)) if (!canHurt(content, STRAT[b], t)) delete c[t];
      if (Object.keys(c).length === 0) c["hostile.creature"] = 1;
      x.waves[j].counts = c;
      x.waves[j].t = Number(x.waves[j].t) + DT[seed - 1]!;
      x.waves[j].gap = Number(x.waves[j].gap) * DG[seed - 1]!;
    }
    // the run must outlast the spawn stream itself (bodies x gap); a fixed lastT+900 s made every big wave a "budget" loss (bug found 2026-12-03)
    const endT = Math.max(...x.waves.map((w: any) => Number(w.t ?? 0) + Object.values(w.counts as Record<string, number>).reduce((a, n) => a + n, 0) * Number(w.gap ?? 0.7)));
    const r = playBot(x, profileOf(b), seed, { maxTicks: Math.round((endT + 900) * TPS) });
    if (!r.won && r.reason === "budget") BUDGETLOSS++;
    if (process.env.RPS_DEBUG && seed === 1) console.log(`DBG ${b} g${g.toFixed(2)} ${r.won ? "W" : "L"} ${r.reason} t${r.ticks} dmgBy ${JSON.stringify(r.dmgBy)} killsBy ${JSON.stringify(r.trace.killsBy)} pads ${JSON.stringify(r.used.pads)}`);
    return r.won;
  };
  const t0 = Date.now();
  const res: Record<string, any> = {};
  for (const b of bots) {
    const holds: any[] = [];
    for (const seed of SEEDS) {
      const r = convergeHold((g) => mk(b, g, seed), 1, 1 / 64, gMax, 1.1);
      holds.push({ seed, hold: r.hold, censored: r.censored, win1: mk(b, 1, seed) });
    }
    res[b] = holds;
    console.log(`L${L} k${K} ${b}`, holds.map((h) => `${h.hold.toFixed(2)}${h.censored ?? ""}${h.win1 ? "W" : "L"}`).join(" "), `${Math.round((Date.now() - t0) / 1000)}s`);
  }
  // everything-but-towers at the size the towers held (per seed): must lose
  if (shape === "raider") res["no_towers@towers"] = SEEDS.map((seed, i) => ({ seed, g: res.towers[i].hold, win: mk("no_towers", res.towers[i].hold, seed) }));
  appendFileSync(out, JSON.stringify({ level: L, k: K, shape, cap: CAP, budgetLosses: BUDGETLOSS, bodies, gMax, counts: counts[K], res, s: Math.round((Date.now() - t0) / 1000) }) + "\n");
  console.log("done", L, K, `${Math.round((Date.now() - t0) / 1000)}s`);
} else if (mode === "report") {
  const [dir, out] = rest as [string, string];
  const recs: any[] = existsSync(`${dir}/testC.jsonl`) ? readFileSync(`${dir}/testC.jsonl`, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const mean = (a: number[]): number => a.reduce((x, y) => x + y, 0) / a.length;
  const cell = (hs: any[]): string => `${mean(hs.map((h) => h.hold)).toFixed(2)} (min ${Math.min(...hs.map((h) => h.hold)).toFixed(2)}${hs.some((h) => h.censored) ? "*" : ""}), wins@1 ${hs.filter((h) => h.win1).length}/4`;
  let md = `# Test C: guards capped + pure raider waves (step D rules)\n\nMetric: hold = largest multiple of the tuned wave the bot still wins (1.00 = the tuned wave of the D run; wave 1 sizes below), geometric search to a 1.1 bracket, spawn limit ${SPAWN_LIMIT} bodies (\`*\` = censored at the limit). Cell = mean (per-seed min), then wins at the tuned size (1.0x). Seeds 1-4 differ by sim seed plus wave start shift +0/+3/-3/+6 s and gap x1/.97/1.03/.94. Guard cap = hires per bot: ${JSON.stringify(CAPS)} (planned supply, warlord need + 1, as given in the brief; cap is a run-time patch of Brain.excludedByOnly). Pure raider waves: raiders only, same threat (hp: raiders = round(hp sum / 4)); crawlers + mites moved to the next warlord wave as escort. Step D: traits 3, tower damage 4, warlord plating 9, commander slowed (L10 x3, L15 x3, L21 x2); surge commander in every bot.\n\n`;
  const verdicts: string[] = [];
  for (const L of ["10", "15", "21"]) for (const r of recs.filter((x) => x.level === L).sort((a, b) => a.k - b.k)) {
    md += `## Level ${L} wave ${r.k} (${r.shape}), cap ${r.cap}, ${r.bodies} bodies at 1.0x, counts ${JSON.stringify(r.counts)}\n\n| bot | hold mean (min), wins@1 |\n|---|---|\n`;
    for (const b of Object.keys(r.res).filter((k) => !k.includes("@"))) md += `| ${b} | ${cell(r.res[b])} |\n`;
    const g = (b: string): number[] => r.res[b].map((h: any) => h.hold);
    if (r.shape === "raider") {
      const T = g("towers"), N = g("no_towers"), D = g("drones");
      const ratio = T.map((t: number, i: number) => t / N[i]!);
      const nw = r.res["no_towers@towers"].filter((x: any) => x.win).length;
      md += `\nRatios towers / everything-but-towers per seed: ${ratio.map((x: number) => x.toFixed(2)).join(", ")}; towers / guards per seed: ${T.map((t: number, i: number) => (t / g("guards")[i]!).toFixed(2)).join(", ")}. Everything-but-towers wins at the size towers held: ${nw}/4. Censored rows: ${Object.entries(r.res).filter(([k]) => !k.includes("@")).filter(([, v]: any) => v.some((h: any) => h.censored)).map(([k]) => k).join(", ") || "none"}.\n\n`;
      const cenHi = (b: string): boolean => r.res[b].some((h: any) => h.censored === "hi");
      const ok = (c: boolean): string => (c ? "GO" : "NO-GO");
      const ok2 = (c: boolean, b: string): string => (cenHi(b) && !c ? "INCONCLUSIVE (censored at the spawn limit)" : ok(c));
      const ratioOk = mean(ratio) >= 2 && Math.min(...ratio) >= 1.5;
      const lines = [
        `${ok2(ratioOk, "no_towers")}: towers >= 2x everything-but-towers (mean ${mean(ratio).toFixed(2)}, min ${Math.min(...ratio).toFixed(2)})`,
        `${ok2(nw === 0, "no_towers")}: everything-but-towers loses 4/4 at the towers' size (loses ${4 - nw}/4); at the tuned 1.0x size it wins ${r.res.no_towers.filter((h: any) => h.win1).length}/4`,
        `${ok(mean(D) < 0.25 * mean(T))}: drones-only < 1/4 of towers (${(mean(D) / mean(T)).toFixed(2)})`,
        `${ok(r.res.full.every((h: any) => h.win1))}: full kit wins at the tuned size (${r.res.full.filter((h: any) => h.win1).length}/4)`,
      ];
      if (L === "15" && r.k === 1) lines.push(`${ok(r.res.towers.every((h: any) => h.win1) && r.res.full.every((h: any) => h.win1))}: Level 15 wave 1 passes (towers ${r.res.towers.filter((h: any) => h.win1).length}/4, full ${r.res.full.filter((h: any) => h.win1).length}/4 at 1.0x)`);
      md += lines.map((l) => `- ${l}`).join("\n") + "\n\n";
      verdicts.push(...lines.map((l) => `L${L} w${r.k} ${l}`));
    } else {
      const Gd = r.res.guards, F = r.res.full;
      const l = `${Gd.every((h: any) => h.win1) ? "GO" : "NO-GO"}: warlord wave passes with capped guards only (${Gd.filter((h: any) => h.win1).length}/4 at 1.0x, hold mean ${mean(Gd.map((h: any) => h.hold)).toFixed(2)}); full kit ${F.filter((h: any) => h.win1).length}/4 (hold mean ${mean(F.map((h: any) => h.hold)).toFixed(2)})`;
      md += `\n- ${l}\n\n`; verdicts.push(`L${L} w${r.k} ${l}`);
    }
  }
  md = md.replace("\n\n## ", `\n\n## GO / NO-GO summary\n\n${verdicts.map((v) => `- ${v}`).join("\n")}\n\n## `);
  writeFileSync(out, md);
  console.log(verdicts.join("\n"));
}
