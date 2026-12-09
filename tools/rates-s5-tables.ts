// S5 tables (outpost-ops#520): calculator C for Levels 10, 15, 21 (traits 31 = bit 16 on: guards die). Writes to C:/Users/dougl/fo-tune-data/defend-rates/S5/:
//   replacement-L0nn.md, q1-options.md (the file Doug reads), soft-check.md, income-rule.md; and patches the afford flags into S4/S4-windows-L0nn.json and .md (replaces `afford-unchecked`).
//   pnpm exec vite-node tools/rates-s5-tables.ts [010 015 021] [--no-patch]
// Inputs: levels/packs/s1 (as the tuner loads them), S5/raw/lag-rows.jsonl (45 bot runs: income rule + soft check), S5/chain-merged.txt (chain legs via tools/rates-s5-walk.ts, the gate-1 fit).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile, TPS } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { defaultFit, levelModel, priceAt, towerOrder, waveOf, type LevelModel, type WindowCell } from "../packages/generator/src/windows.js";
import { affordSteps, approachS, OPTIONS, runLevel, settlerCounts, spiralFlag, tPad, type LevelRun, type Path, type RunCfg } from "../packages/generator/src/replacement.js";
import { fit as chainFit, parse as chainParse } from "./rates-s5-walk.js";

const BASE = "C:/Users/dougl/fo-tune-data/defend-rates", OUT = `${BASE}/S5`;
const args = process.argv.slice(2).filter((a) => !a.startsWith("--") && a !== "--"), patch = !process.argv.includes("--no-patch");
(content as any).defaults["combat.traits"] = 31;
mkdirSync(OUT, { recursive: true });
const LEVELS = args.length ? args : ["010", "015", "021"], SKILL = 0.982;
const f1 = (x: number): string => (Number.isFinite(x) ? x.toFixed(1) : "never"), f0 = (x: number): string => (Number.isFinite(x) ? x.toFixed(0) : "never");
const med = (a: number[]): number => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1]! : NaN; };
const mean = (a: number[]): number => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);

// ---------- the income rule (one rule, all levels) ----------
type Row = { arm: string; bot: string; seed: number; won: boolean; ticks: number; waveStart: [number, number][]; deaths: number[]; hires: { tick: number; id: number; op12?: number }[]; dp: [number, number, string, string][]; gCount: [number, number][]; scrapAt: [number, number][] };
const rows: Row[] = readFileSync(`${OUT}/raw/lag-rows.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const MODEL_BOTS = ["drones_mix", "full"];
const inBots = (r: Row, bots: string[]): boolean => bots.includes(r.bot);
const lagsOf = (rs: Row[]): number[] => rs.flatMap((r) => r.dp.filter((d) => d[1] >= 0).map((d) => (d[1] - d[0]) / TPS));
/** The rule: lag = the pooled median of picked drops (all 3 levels, drones_mix + full: 30 runs); share = 1 for drops the commander has time to collect (he collects them all in waves 0-2; the never-picked are the last wave(s), the run ends first). */
const POOLED_LAG = med(lagsOf(rows.filter((r) => inBots(r, MODEL_BOTS)))), SHARE = 1;
const POOLED_SHARE_ALL = (() => { const d = rows.filter((r) => inBots(r, MODEL_BOTS)).flatMap((r) => r.dp); return d.filter((x) => x[1] >= 0).length / d.length; })();
/** Error of a rule per level: cumulative picked drops at each wave start, measured (mean of the level's drones_mix + full runs) vs rule: share x (drops dropped by t - lag). */
function ruleError(arm: string, share: number, lag: number): { w: number; meas: number; pred: number }[] {
  const rs = rows.filter((r) => r.arm === arm && inBots(r, MODEL_BOTS)), nw = Math.min(...rs.map((r) => r.waveStart.length)), out = [];
  for (let w = 1; w < nw; w++) {
    let meas = 0, pred = 0;
    for (const r of rs) { const T = r.waveStart[w]![1]; meas += r.dp.filter((d) => d[1] >= 0 && d[1] <= T).length; pred += share * r.dp.filter((d) => d[0] + lag * TPS <= T).length; }
    out.push({ w, meas: meas / rs.length, pred: pred / rs.length });
  }
  return out;
}
function incomeRuleMd(): string {
  const md = ["# Income rule for the hire-kill-collect lag (S5, outpost-ops#520)", "",
    `**Rule (one for all levels, checked: computed from \`S5/raw/lag-rows.jsonl\`, bots drones_mix + full, 3 levels, 5 seeds, 30 runs):** a drop reaches the commander's pack ${f1(POOLED_LAG)} s after the kill (pooled median of the drops that were picked), and the share collected is ${SHARE} for every drop he has time to collect. No per-level value.`, "",
    `**Why share 1, not the pooled ${(POOLED_SHARE_ALL * 100).toFixed(0)}%:** the measured "42-76% picked" is not spread evenly. Picked share by the wave the drop came from (checked, same file):`, "",
    "| level | wave 0 | wave 1 | wave 2 | wave 3 | wave 4 |", "|---|---|---|---|---|---|"];
  for (const arm of ["L10", "L15", "L21"]) {
    const rs = rows.filter((r) => r.arm === arm && inBots(r, MODEL_BOTS)), by: [number, number][] = [[0, 0], [0, 0], [0, 0], [0, 0], [0, 0]];
    for (const r of rs) for (const d of r.dp) { let w = -1; r.waveStart.forEach((s, i) => { if (s[1] <= d[0]) w = i; }); if (w >= 0) { by[w]![1]++; if (d[1] >= 0) by[w]![0]++; } }
    md.push(`| ${arm} | ${by.map((b) => (b[1] ? `${Math.round((100 * b[0]) / b[1])}% (${b[1]})` : "-")).join(" | ")} |`);
  }
  md.push("", "Waves 0-2 (and L15's wave 3 in part) are collected in full; the share collapses only in the last wave, which is killed just before the level ends, and in L15 wave 3 where one run has about 1000 drops but the commander picks about 66 per trip (capacity, inferred from picks per trip). Nothing is bought after the last wave, so those never-picked drops do not change any purchase. A uniform pooled haircut would instead halve the income of waves 0-2, where the purchases are.", "",
    "Rule error per level: cumulative picked drops at each wave start, mean of the level's runs. `meas` = picked in the runs (checked), `rule` = share 1 with the pooled lag, `uniform` = the pooled 45% share with the same lag (the alternative this replaces).", "",
    "| level | wave start | measured | rule (share 1, lag pooled) | error | uniform 45% | error |", "|---|---|---|---|---|---|---|");
  const worst: Record<string, number> = {};
  for (const arm of ["L10", "L15", "L21"]) {
    const a = ruleError(arm, SHARE, POOLED_LAG), u = ruleError(arm, POOLED_SHARE_ALL, POOLED_LAG);
    a.forEach((x, i) => {
      const e = x.meas > 0 ? (x.pred - x.meas) / x.meas : 0, eu = x.meas > 0 ? (u[i]!.pred - x.meas) / x.meas : 0;
      md.push(`| ${arm} | wave ${x.w} | ${f0(x.meas)} | ${f0(x.pred)} | ${(e * 100).toFixed(0)}% | ${f0(u[i]!.pred)} | ${(eu * 100).toFixed(0)}% |`);
      if (x.w <= 3 && x.meas >= 15) worst[arm] = Math.max(worst[arm] ?? 0, Math.abs(e));
    });
  }
  md.push("", `Worst error of the rule at wave starts 1-3 with at least 15 drops picked: ${Object.entries(worst).map(([k, v]) => `${k} ${(v * 100).toFixed(0)}%`).join(", ")}. The last-wave start overshoots (the commander cannot collect that many; capacity), where scrap is far above any price either way (see q1-options.md).`,
    "", "Lag by level and bot for the record (median s, checked): " + ["L10", "L15", "L21"].map((a) => `${a} ${f1(med(lagsOf(rows.filter((r) => r.arm === a && inBots(r, MODEL_BOTS)))))}`).join(", ") + `; pooled ${f1(POOLED_LAG)} is the one used. The spread per level (p25-p75 12-67 s) is larger than the difference between levels.`);
  return md.join("\n");
}

// ---------- chain inputs per level (gateless walk-up) ----------
const chainRuns = chainParse(`${OUT}/chain-merged.txt`);
function chainFor(L: number): { padDistU: number; settlerInsideTicks: number; admitTicks: number; chain: Record<"walkupInside" | "walkupAsap", ReturnType<typeof chainFit>["chain"]> } {
  const rs = chainRuns.filter((r) => r.L === L && r.arm === "walkup" && r.keep === 0), D = Math.min(...rs.map((r) => r.D));
  const near = rs.filter((r) => r.D === D), inside = chainFit(near.find((r) => r.mode === "inside")!, 0, 1), asap = chainFit(near.find((r) => r.mode === "asap")!, 0, 1);
  return { padDistU: D, settlerInsideTicks: inside.pred.inside, admitTicks: 1, chain: { walkupInside: inside.chain, walkupAsap: asap.chain } };
}

// ---------- one level ----------
interface LevelOut { lv: string; m: LevelModel; bank0: number; g0: number; ch: ReturnType<typeof chainFor>; runs: Record<string, Record<string, LevelRun>>; cfgs: Record<string, RunCfg>; towerPad: string }
const PATHS2: ("walkupInside" | "walkupAsap")[] = ["walkupInside", "walkupAsap"];
function runAll(lv: string): LevelOut {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any, cp = compile(m0);
  const m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`), L = Number(lv), bank0 = Number(m0.params["start.currency"]);
  // the guard cap the bots reach: the peak live guard count of the guards_first runs (checked: 3 / 4 / 3)
  const g0 = med(rows.filter((r) => r.arm === `L${L}` && r.bot === "guards_first").map((r) => Math.max(...r.gCount.map((x) => x[1]))));
  const ch = chainFor(L), runs: LevelOut["runs"] = {}, cfgs: Record<string, RunCfg> = {}, fit = defaultFit();
  for (const path of PATHS2) {
    runs[path] = {};
    for (const o of OPTIONS) {
      const cfg: RunCfg = { m, fit, skill: SKILL, option: o.o, g0, bank0, path: path as Path, chain: ch.chain[path], padDistU: ch.padDistU, settlerInsideTicks: ch.settlerInsideTicks, admitTicks: ch.admitTicks, lagS: POOLED_LAG, pickShare: SHARE, build: true };
      cfgs[`${path}/${o.key}`] = cfg; runs[path]![o.key] = runLevel(cfg);
    }
  }
  return { lv, m, bank0, g0, ch, runs, cfgs, towerPad: m.towers.find((t) => t.ids[0])!.ids[0]! };
}
const gStr = (r: LevelRun): string => r.waves.map((w) => `${w.gStart}/${w.gMin}/${w.gEnd}`).join(" ");
const gSummary = (r: LevelRun): { peak: number; minAfter: number; end: number } => {
  const tl = r.gTimeline; let pk = 0, pi = 0; tl.forEach((x, i) => { if (x.g > pk) { pk = x.g; pi = i; } });
  return { peak: pk, minAfter: Math.min(...tl.slice(pi).map((x) => x.g)), end: tl[tl.length - 1]?.g ?? 0 };
};
const deathToOp = (r: LevelRun): { med: number; worst: number; n: number } => { const d = r.settlers.filter((s) => Number.isFinite(s.operational)).map((s) => s.operational - s.created); return { med: med(d), worst: d.length ? Math.max(...d) : NaN, n: d.length }; };
const deathToHired = (r: LevelRun): { med: number; worst: number } => { const d = r.settlers.filter((s) => Number.isFinite(s.hired)).map((s) => s.hired - s.created); return { med: med(d), worst: d.length ? Math.max(...d) : NaN }; };

function levelMd(o: LevelOut): string {
  const { m, ch } = o, L = Number(o.lv), a = o.runs.walkupInside!["a"]!, md: string[] = [];
  md.push(`# Calculator C, Level ${L} (s1-L${o.lv}), S5 (outpost-ops#520)`, "",
    `Generated by \`tools/rates-s5-tables.ts\`. Traits 31 (bit 16: guards die; checked: the guard rows of the pairing table fall \`death\`). Skill ${SKILL} (Pilot), eta ${defaultFit().eta.tower}, exposure 1 (every live attacker shoots the guards from arrival). Labels: **checked** = ran or read; **inferred** = no sim rule or no run; **assumed** = a convention of the model.`, "",
    "## Inputs", "",
    `- Start scrap ${o.bank0} (checked: level params). Guards bought at the start: ${o.g0} (checked: the guards_first runs peak at ${o.g0}); then S4's right-counter build (towers for raider waves, drone bay for swarm waves; **assumed**: S4's \`needOf\` is used for guards and drones although S4 marks them sim-only (S7)).`,
    `- Hire pad to commander spawn ${ch.padDistU} u (checked: chain runs). Gateless level: gated states are **n/a (gateless)**; the gated path is modelled and unit-tested only.`,
    `- Chain legs (checked: \`rates-s5-chain.ts\` fit, 24 runs within 3 ticks): walk-up inside: settler inside the wall at ${ch.settlerInsideTicks} ticks (${f1(ch.settlerInsideTicks / TPS)} s), hired just inside, ${ch.chain.walkupInside.walkupInside.operational - ch.chain.walkupInside.walkupInside.hired} ticks to the post; walk-up asap: ${ch.chain.walkupAsap.walkupAsap.operational - ch.chain.walkupAsap.walkupAsap.hired} ticks from the hire to the post (at the measured price).`,
    `- Income: the one rule in \`income-rule.md\`: lag ${f1(POOLED_LAG)} s, share ${SHARE} (checked: computed from the bot runs; one value for all levels). Drops per kill creature 3, raider 4, swarmling 1, warlord 12, boss 36 (checked: enemies.json:2-6).`, "",
    "## Q1 options, walk-up inside (the path the bots take: they wait for the settler to be inside the wall)", "",
    "| option | refills hired | scrap spent on refills | build cost | defence count q at end | next tower price | guards peak / min after peak / end | spiral waves |", "|---|---|---|---|---|---|---|---|");
  for (const op of OPTIONS) {
    const r = o.runs.walkupInside![op.key]!, g = gSummary(r), sp = spiralWaves(o, op.key);
    md.push(`| ${op.label}${op.inferred ? " (inferred, no sim rule)" : ""} | ${r.waves.reduce((s, w) => s + w.refillsHired, 0)} | ${r.spentRefillsTotal} | ${r.buildCostTotal} | ${r.qEnd} | ${r.nextTower} | ${g.peak} / ${g.minAfter} / ${g.end} | ${sp.length ? sp.join(", ") : "-"} |`);
  }
  for (const path of PATHS2) {
    const r = o.runs[path]!["a"]!, t = deathToOp(r), h = deathToHired(r);
    md.push("", `## Waves under (a), path ${path}`, "", `Replacements: ${r.settlers.length} settlers created, ${r.settlers.filter((s) => Number.isFinite(s.hired)).length} hired, ${t.n} operational. Death to hired median ${f1(h.med)} s worst ${f1(h.worst)} s (includes waiting for scrap and the commander); death to operational median ${f1(t.med)} s worst ${f1(t.worst)} s (**inferred** for waits; the chain legs are checked).`, "",
      "| wave | start s | g start / min / end | deaths (s) | refills hired | scrap at start | collected so far | income in wave | kills | commander busy s / window s | flags |", "|---|---|---|---|---|---|---|---|---|---|---|");
    for (const w of r.waves) md.push(`| ${w.wave} | ${w.start} | ${w.gStart} / ${w.gMin} / ${w.gEnd} | ${w.deaths.length ? w.deaths.map((d) => f0(d)).join(", ") : "-"} | ${w.refillsHired} | ${f0(w.scrapAtStart)} | ${f0(w.collected)} | ${f0(w.income)} | ${w.kills} | ${f0(w.busyS)} / ${f0(w.windowS)} | ${w.flags.join(", ") || "-"} |`);
    const peakAvail = Math.max(0, ...r.settlers.flatMap((s) => [s.created, s.hired].map((tt) => (Number.isFinite(tt) ? settlerCounts(r.settlers, tt + 1e-6).available : 0))));
    md.push("", `Settler states (peak at any time): waiting for admission n/a (gateless); waiting for housing 0 (a death frees its slot at once, \`stepHousing\`; **inferred** from S2 §11); available to hire ${peakAvail}; hired and walking ${Math.max(0, ...r.settlers.map((s) => settlerCounts(r.settlers, Number.isFinite(s.hired) ? s.hired + 1e-6 : 0).hired))}.`);
  }
  for (const key of ["a", "b-auto"]) {
    const r = o.runs.walkupInside![key]!;
    md.push("", `## Purchases under ${key === "a" ? "(a)" : "(b), automation count advances (inferred, no sim rule)"}, walk-up inside (purchase number, count before, price)`, "", "| n | kind | item | wave | q before | price | asked s | bought s | needed by s | flag |", "|---|---|---|---|---|---|---|---|---|---|");
    for (const p of r.ledger) md.push(`| ${p.n} | ${p.kind} | ${p.item} | ${p.wave} | ${p.qBefore} | ${p.price} | ${f1(p.asked)} | ${f1(p.bought)} | ${p.kind === "refill" ? "-" : f1(p.needBy)} | ${p.kind === "refill" ? "(death to hired, not afford)" : p.afford + (p.shortfall > 0 ? ` +${f1(p.shortfall)} s` : "")} |`);
  }
  md.push("", "## Flags", "", "`deaths`: a guard fell in the wave. `shrinks`: guards at wave start fall across waves while the plan's guard need does not. `commander-busy`: his trips (pads at T_pad + dwell + pay, pickups) exceed the wave window (first arrival to last kill); **assumed** pickup trip 2 x 90 u / 155 u/s per 20 kills (not the measured 3-10 big trips; see S5-REPORT.md). `spiral`: under (a) the wave's replacements plus build exceed the scrap at its start where (b) would not.");
  return md.join("\n");
}
/** `spiral` per wave (sheet section 4): needA = refills + build asked in the wave under (a), against the scrap at the wave start; needOther the same under option `key`. */
function spiralWaves(o: LevelOut, key: string): number[] {
  const a = o.runs.walkupInside!["a"]!, x = o.runs.walkupInside![key]!, need = (r: LevelRun, wi: number): number => r.ledger.filter((p) => p.wave === wi).reduce((s, p) => s + p.price, 0);
  return a.waves.filter((w) => key !== "a" && spiralFlag(need(a, w.wave), need(x, w.wave), w.scrapAtStart)).map((w) => w.wave);
}

// ---------- q1-options.md (what Doug reads) ----------
function q1Md(outs: LevelOut[]): string {
  const md = ["# Q1: what do guard refills cost? Levels 10, 15, 21 (S5, outpost-ops#520)", "",
    "**Doug chose (b): a refill does not advance the shared count.** All three options are shown with the same deaths. Labels: (a) is the sim's rule today (checked: a run of the model on the pack levels, chain legs and lag measured); **(b) and (c) are inferred, no sim rule.** Walk-up inside path (what the bots do), Pilot skill, the S4 build (towers, drone bay) plus the guards. Scrap collected uses the income rule in `income-rule.md` (lag " + `${f1(POOLED_LAG)} s, share ${SHARE}, checked from the bot runs).`, ""];
  const gline = (r: LevelRun): string => { const g = gSummary(r); return `${g.peak} / ${g.minAfter} / ${g.end}`; };
  for (const o of outs) {
    const L = Number(o.lv), A = o.runs.walkupInside!;
    md.push(`## Level ${L}`, "", `Start scrap ${o.bank0}. ${o.g0} guards bought first. Rows: refills = replacement guards hired after a death; guards = most at once / lowest after that / at the end of the level.`, "",
      "| option | refills hired | scrap spent on refills | next tower price (end) | guards peak / lowest / end | guards per wave (start/min/end) | spiral |", "|---|---|---|---|---|---|---|");
    const show: [string, string, string][] = [["a", "(a) every refill advances the count (sim today)", ""], ["b-auto", "**(b) refill does not advance the shared count** (Doug's pick; inferred, no sim rule)", ""], ["c-q-auto", "(c) refill costs what the dead guard cost, advances the count (inferred, no sim rule)", ""], ["c-auto", "(c) as above, does not advance the defence count (inferred, no sim rule)", ""]];
    for (const [key, label] of show) { const r = A[key]!, sp = spiralWaves(o, key); md.push(`| ${label} | ${r.waves.reduce((s, w) => s + w.refillsHired, 0)} | ${r.spentRefillsTotal} | ${r.nextTower} | ${gline(r)} | ${gStr(r)} | ${key === "a" ? (spiralWaves(o, "b-auto").length ? `waves ${spiralWaves(o, "b-auto").join(", ")} (b would not)` : "no") : "-"} |`); void sp; }
    // income vs price
    const a = A["a"]!, b = A["b-auto"]!;
    md.push("", `Does the price keep up with income? Scrap collected so far (after the haircut) against the first tower pad's price at that wave's start (${o.towerPad}), per option:`, "",
      "| wave start | collected so far | tower price (a) | collected / price (a) | tower price (b) | collected / price (b) |", "|---|---|---|---|---|---|");
    a.waves.forEach((w, i) => { const wb = b.waves[i]!, pa = priceAt(o.m, o.towerPad, w.qStart), pb = priceAt(o.m, o.towerPad, wb.qStart); md.push(`| wave ${w.wave} (${w.start} s) | (a) ${f0(w.collected)} / (b) ${f0(wb.collected)} (on hand after spending: (a) ${f0(w.scrapAtStart)} / (b) ${f0(wb.scrapAtStart)}) | ${pa} | ${(w.collected / pa).toFixed(1)}x | ${pb} | ${(wb.collected / pb).toFixed(1)}x |`); });
    md.push("", verdict(o, a, b), "");
  }
  return md.join("\n");
}
/** One plain-words line per level: do prices outrun income? (rule-based from the table, then read by hand) */
function verdict(o: LevelOut, a: LevelRun, b: LevelRun): string {
  const ratio = (r: LevelRun): number[] => r.waves.map((w) => w.collected / Math.max(1, priceAt(o.m, o.towerPad, w.qStart))).slice(1);
  const ra = ratio(a), rb = ratio(b), grow = (x: number[]): string => (x.length < 2 ? "flat" : x[x.length - 1]! > x[0]! ? "rises" : "falls");
  const qa = a.waves[a.waves.length - 1]!.qStart, qb = b.waves[b.waves.length - 1]!.qStart;
  return `**Prices vs income, Level ${Number(o.lv)} (inferred from the table above):** the price of the next tower grows with the number of buys (x1.15 per buy, Level 15 x1.02, floor-stepped: S2 section 3, read; q at the last wave start ${qa} under (a), ${qb} under (b)), but scrap collected so far, wave start by wave start, runs ${ra.map((x) => x.toFixed(1) + "x").join(", ")} of that price under (a) (${grow(ra)}) and ${rb.map((x) => x.toFixed(1) + "x").join(", ")} under (b) (${grow(rb)}). ${Math.min(...ra.slice(1), ...rb.slice(1)) >= 1 ? "Income stays ahead of the price from wave 2 on, under both." : "Income is behind the price at some wave start (a ratio under 1x)."}`;
}

// ---------- soft check ----------
function softMd(outs: LevelOut[]): string {
  const md = ["# S5 soft check (report only, no fit): predicted vs measured deaths per wave and death to operational", "",
    "Measured: 45 runs of the bots (`S5/raw/lag-rows.jsonl`, checked: ran), mean over 5 seeds. Predicted: `runLevel` at walk-up inside (the bots wait inside the wall), option (a) (the sim's rule today, the only one soft-checked), the income rule of `income-rule.md`, deaths counted up to the arm's median measured end time (a lost run stops when the base falls; the model has no base hp). Deaths are assigned to the latest wave start at or before the death tick. Cell = measured mean -> predicted; * = miss over 30% of max(measured, 1) death. Model arms: **guards-only** = guards bought, no towers or drones (the guards_first plan); **S4 build** = the right-counter build (towers, drone bay) plus guards. Neither is the drones_mix bot exactly (the bot buys a drone bay and guards; the model's S4 build buys towers for raider waves and drones are only in its kill rate as the bay).", ""];
  for (const o of outs) {
    const L = Number(o.lv), nW = (o.m.cp.manifest.waves as unknown[]).length, shapes = (o.m.cp.manifest.waves as any[]).map((_, i) => waveOf(o.m, i).shape);
    md.push(`## Level ${L} (waves: ${shapes.map((s, i) => `${i} ${s}`).join(", ")})`, "", "| measured arm vs model arm | " + shapes.map((_, i) => `wave ${i}`).join(" | ") + " | total | death to operational: measured median s (op12) / model median s |", "|---|" + shapes.map(() => "---|").join("") + "---|---|");
    const cfgOf = (build: boolean): RunCfg => ({ ...o.cfgs["walkupInside/a"]!, build }), preds: Record<string, LevelRun> = { "guards-only": runLevel(cfgOf(false)), "S4 build": runLevel(cfgOf(true)) };
    const pairs: [string, string, string][] = [["guards_first", "guards_first", "guards-only"], ["drones_mix", "drones_mix", "guards-only"], ["drones_mix", "drones_mix", "S4 build"], ["full", "full", "S4 build"]];
    for (const [name, bot, pk] of pairs) {
      const rs = rows.filter((r) => r.arm === `L${L}` && r.bot === bot), perW = Array.from({ length: nW }, () => 0), endS = med(rs.map((r) => r.ticks / TPS));
      for (const r of rs) for (const d of r.deaths) { let w = -1; r.waveStart.forEach((s, i) => { if (s[1] <= d) w = i; }); if (w >= 0) perW[w]! += 1 / rs.length; }
      const ops: number[] = []; for (const r of rs) { const rep = r.hires.filter((h) => r.deaths.length && h.tick > r.deaths[0]!).sort((x, y) => x.tick - y.tick), ds = [...r.deaths].sort((x, y) => x - y); rep.forEach((h, i) => { if (h.op12 !== undefined && ds[i] !== undefined) ops.push((h.op12 - ds[i]!) / TPS); }); }
      const p = preds[pk]!, pw = p.waves.map((w) => w.deaths.filter((d) => d <= endS).length), d2o = deathToOp(p);
      const cell = (i: number): string => { const e = pw[i]! - perW[i]!, big = Math.abs(e) > 0.3 * Math.max(perW[i]!, 1) + 1e-9; return `${perW[i]!.toFixed(1)} -> ${pw[i]}${big ? " *" : ""}`; };
      md.push(`| ${name} (end ${f0(endS)} s) vs ${pk} | ${perW.map((_, i) => cell(i)).join(" | ")} | ${perW.reduce((x, y) => x + y, 0).toFixed(1)} -> ${pw.reduce((x, y) => x + y, 0)} | ${f1(med(ops))} (n=${ops.length}) / ${f1(d2o.med)} |`);
    }
    md.push("");
  }
  return md.join("\n");
}

// ---------- afford flags into the S4 windows ----------
interface Aff { flag: "afford-ok" | "afford-late"; lambdaHigh: number | null; lambdaHighAfford: number | null; shortfallS: number | "never"; needBy: number; rule: string }
function affordFor(o: LevelOut, optKey: string, cell: WindowCell): Aff {
  const cfg = o.cfgs[`walkupInside/${optKey}`]!, run = o.runs.walkupInside![optKey]!, wi = cell.wave, fit = defaultFit();
  const wants = run.ledger.filter((p) => p.kind === "tower" && p.wave === wi), w0 = (o.m.cp.manifest.waves as { t: number }[])[wi]!.t, wave = waveOf(o.m, wi);
  const q0 = wants.length ? wants[0]!.qBefore : run.waves[wi]!.qStart, have = run.ledger.filter((p) => p.kind === "tower" && p.wave < wi).length;
  const tiers = o.m.towers.map(() => 0); run.ledger.filter((p) => p.kind === "tower" && p.wave <= wi).forEach((p) => { const k = o.m.towers.findIndex((tp) => tp.ids.includes(p.item)); if (k >= 0) tiers[k]! += 1; });
  const head = wave.counts[0]?.[0] ?? "raider_humanoid", needBy = wants.length ? Math.min(...wants.map((p) => p.needBy)) : w0 + approachS(o.m, tiers, wave, head);
  const order = towerOrder(o.m, fit, wave, q0);
  const ok = cell.rows.filter((r) => r.feasible && r.lPeak < 200);
  let best: number | null = null, worstShort = 0, any = false;
  for (const r of ok) {
    const steps = r.units - have, af = affordSteps(o.m, run, cfg, wi, order, have, steps, q0, needBy);
    if (steps > 0 && r.extra > 0) any = true;
    if (af.flag === "afford-ok") best = Math.max(best ?? 0, r.lambda); else if (r.lambda === cell.lambdaHigh) worstShort = af.shortfall;
  }
  const hi = cell.lambdaHigh, late = hi !== null && any && (best === null || best < hi - 1e-9);
  return { flag: late ? "afford-late" : "afford-ok", lambdaHigh: hi, lambdaHighAfford: hi === null ? null : late ? best : hi, shortfallS: late ? (Number.isFinite(worstShort) && worstShort > 0 ? Number(worstShort.toFixed(1)) : "never") : 0, needBy: Number(needBy.toFixed(1)), rule: optKey };
}
function patchWindows(o: LevelOut): string[] {
  const path = `${BASE}/S4/S4-windows-L${o.lv}.json`, cells = JSON.parse(readFileSync(path, "utf8"), (_k, v) => (v === "inf" ? Infinity : v)) as (WindowCell & { afford?: Record<string, Aff> })[];
  const note: string[] = [], seen: Record<string, { a: Aff; b: Aff }> = {};
  for (const c of cells) {
    c.flags = c.flags.filter((f) => (f as string) !== "afford-unchecked" && (f as string) !== "afford-ok" && (f as string) !== "afford-late");
    if (c.cls !== "tower") continue;
    const a = affordFor(o, "a", c), b = affordFor(o, "b-auto", c);
    if (c.rows.some((r) => r.extra > 0 && r.feasible)) { (c.flags as string[]).push(a.flag); (c as any).afford = { a, b }; seen[`${c.wave}|${c.basis}`] = { a, b }; }
    else (c as any).afford = { a, b, note: "no extra purchase beyond the forced ones in the scan: nothing to afford" };
  }
  if (patch) writeFileSync(path, JSON.stringify(cells, (_k, v) => (v === Infinity ? "inf" : v), 1));
  // the md: replace `afford-unchecked` in the flags cell of each tower row by the flag of that wave and basis (a; (b) in brackets when it differs)
  const mdPath = `${BASE}/S4/S4-windows-L${o.lv}.md`, lines = readFileSync(mdPath, "utf8").split("\n");
  let wave = -1;
  const out = lines.map((ln) => {
    const wm = ln.match(/^## Wave (\d+):/); if (wm) wave = Number(wm[1]);
    if (!ln.includes("afford-unchecked") && !/afford-(ok|late)/.test(ln)) return ln;
    const basis = ln.includes("duration fixed") ? "duration" : "counts", s = seen[`${wave}|${basis}`]; if (!s) return ln.replace(/(,\s*)?afford-unchecked/g, "").replace(/\|\s*\|$/, "| - |");
    const txt = (x: Aff): string => (x.flag === "afford-late" ? `afford-late (cap ${x.lambdaHighAfford === null ? "none" : f1(x.lambdaHighAfford)}/s, ${x.shortfallS === "never" ? "never" : x.shortfallS + " s late"})` : "afford-ok");
    const label = s.a.flag === s.b.flag && s.a.lambdaHighAfford === s.b.lambdaHighAfford ? txt(s.a) : `${txt(s.a)}; under (b): ${txt(s.b)}`;
    return ln.replace(/afford-(unchecked|ok|late)( \([^)]*\))?(; under \(b\): afford-\w+( \([^)]*\))?)?/, label);
  });
  if (patch) writeFileSync(mdPath, out.join("\n").replace("`afford-unchecked`: scrap on hand is not modelled (S5 owns the ramp).", "`afford-ok` / `afford-late` (S5, outpost-ops#520): scrap on hand from `tools/rates-s5-tables.ts` (income rule in S5/income-rule.md, walk-up inside, option (a); (b) shown when it differs); lambda_high above is the S4 value, the afford cap is in the flags column."));
  for (const k of Object.keys(seen)) { const s = seen[k]!; note.push(`L${Number(o.lv)} wave ${k.replace("|", " ")}: (a) ${s.a.flag}${s.a.flag === "afford-late" ? ` cap ${s.a.lambdaHighAfford === null ? "none" : f1(s.a.lambdaHighAfford)}/s of ${s.a.lambdaHigh}/s, ${s.a.shortfallS} s late` : ""}; (b) ${s.b.flag}${s.b.flag === "afford-late" ? ` cap ${s.b.lambdaHighAfford === null ? "none" : f1(s.b.lambdaHighAfford)}/s` : ""}; need by ${s.a.needBy} s`); }
  return note;
}

// ---------- main ----------
const outs: LevelOut[] = [];
for (const lv of LEVELS) { const o = runAll(lv); outs.push(o); const g = o.m.pt.rows.filter((r) => r.unit === "guard").map((r) => (r as any).absorbed.fall); console.log(`L${lv}: traits ${o.m.traits}, guard fall ${[...new Set(g)].join("/")}, caps ${JSON.stringify(o.m.caps)}, g0 ${o.g0}, bank ${o.bank0}, pad ${o.ch.padDistU} u, tPad ${tPad(o.ch.padDistU)} ticks, towers ${o.m.towers.length}, guard pad ${o.m.guardPadId}`); }
writeFileSync(`${OUT}/income-rule.md`, incomeRuleMd());
for (const o of outs) writeFileSync(`${OUT}/replacement-L${o.lv}.md`, levelMd(o));
writeFileSync(`${OUT}/q1-options.md`, q1Md(outs));
writeFileSync(`${OUT}/soft-check.md`, softMd(outs));
const affNotes: string[] = [];
for (const o of outs) affNotes.push(...patchWindows(o));
writeFileSync(`${OUT}/afford-summary.txt`, affNotes.join("\n") + "\n");
console.log(affNotes.join("\n"));
console.log(`pooled lag ${f1(POOLED_LAG)} s, share ${SHARE}; wrote ${OUT}`);
