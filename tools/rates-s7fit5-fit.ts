// fit5 (outpost-ops#523 refit, phase 1): fit the defend calculator's game-wide numbers on `runWave` (windows.ts), against the eval sim traces.
// Read-only: no calculator file and no DEFEND_FIT value is changed; outputs go to fo-tune-data/defend-rates/S7-fix/fit5/.
//
// DATA. levels/eval/s1/*.json defendTraceByProfile (engine 0.38.0, one run per ladder profile, seed 1): per wave the gate hp (all gates) and base hp at the
// wave start, gate/wall/base damage during the wave. The plan the bot stands is NOT in the trace (only tower/guard counts at the wave start), so
// tools/rates-s7fit5-replay.ts replays the same runs (hash-checked against the trace) and records the stand at the wave start, at first contact (the wave's
// first hostile shot) and at the wave end: each tower (mapped to its pad by the nearest pad site, tier = structure level), guards, drones, barracks level.
// PLAN per wave (default `--at contact`; `start` and `end` are the sensitivity runs): towers at their pads and tiers, guards, commander on; drones on only
// when the barracks is upgraded (level >= 2: troops appear only then in every replay), drones0 = drones alive at the wave start; with the barracks at
// level 1 the model's droneMax is set to 0 for that wave (else runWave trains drones nobody bought, windows.ts:413).
// START STATE: base0 = the trace's baseHp at the wave start; gate0 = the wave's lane pool, carried per lane from m.gateHp minus each earlier wave's traced gate
// damage on that lane (the game never repairs a gate). The sum of the lane pools is checked against the trace's gateHp (column gateChk).
// OUTCOME compared: leak = gate damage + base damage (sim: gateDamage + wallDamage + baseDamage; calc: gate0 - gateLeft + min(damage, base0)) and lost
// (sim: baseDamage >= baseHp at the start; calc: !holds). Waves the run never started are skipped.
// OBJECTIVE (per wave, every wave weight 1, mean over the fitted waves):
//   e = ln((1 + leakCalc) / (1 + leakSim))^2 + LAMBDA x [lostCalc != lostSim],  LAMBDA = 1
// Fitted waves: profiles good / average / weak (Captain upper edge, Pilot, Cadet: windows.ts skillBand). novice / floor are scored at their current skills
// (0.793 / 0.756) for information only. good's skill is the anchor (1); the free numbers are eta.guard, eta.drone, presence, skill.average, skill.weak.
// eta.tower is not fitted: towerDuty is on in defaultFit for every level (windows.ts:48), so it is unused.
// SEARCH: deterministic coordinate descent on each number (steps x0.5 from 0.2 down to 0.0125, bounds [0.05, 2] for eta/presence, [0.5, 1] for skills),
// first improvement order eta.guard, eta.drone, presence, skill.average, skill.weak; no randomness. Leave-one-level-out score printed for the proposal.
// pnpm exec vite-node tools/rates-s7fit5-fit.ts [--at contact|start|end] [--plans <replay json>] [--out <dir>] [--nofit]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { defaultFit, emptyPlan, holds, levelModel, rate, runWave, waveOf, type Fit, type LevelModel, type Plan } from "../packages/generator/src/windows.js";
import type { ReplayRow, Snap } from "./rates-s7fit5-replay.js";

const argv = process.argv.slice(2), arg = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const AT = (arg("at") ?? "contact") as "contact" | "start" | "end";
const OUT = arg("out") ?? "C:/Users/dougl/fo-tune-data/defend-rates/S7-fix/fit5";
const PLANS = arg("plans") ?? `${OUT}/plans.json`;
const LAMBDA = 1;
// --c <hp> (fit5b, scrum 2026-12-11): the leak term is ln((C + calc) / (C + sim))^2; C = 1 is the phase 1 objective, C = 5 stops 3-5 hp leaks from dominating.
const C = Number(arg("c") ?? 1);
const FITTED = ["good", "average", "weak"];
mkdirSync(OUT, { recursive: true });

const cache = new Map<string, LevelModel>();
function model(id: string): LevelModel {
  if (cache.has(id)) return cache.get(id)!;
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/${id}.json`, "utf8"))) as any;
  const cp = compile(m0); const m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: id }), id); cache.set(id, m); return m;
}

interface Row { id: string; profile: string; wave: number; lane: string; m: LevelModel; plan: Plan; gate0: number; base0: number; simLeak: number; simGate: number; simBase: number; simLost: boolean; gateChk: string; padErr: number; planTxt: string }
const rows: Row[] = [];
const replay = JSON.parse(readFileSync(PLANS, "utf8")) as ReplayRow[];
let skipped = 0;
for (const rr of replay) {
  if (!rr.match) { skipped++; continue; }
  const m = model(rr.id), noDrones: LevelModel = { ...m, droneMax: 0 };
  const ev = JSON.parse(readFileSync(`levels/eval/s1/${rr.id}.json`, "utf8")) as { defendTraceByProfile: { profile: string; waves: { wave: number; started: boolean; gateHp: number; baseHp: number; gateDamage: number; wallDamage: number; baseDamage: number }[] }[] };
  const tw = ev.defendTraceByProfile.find((t) => t.profile === rr.profile)!.waves;
  const pool: Record<string, number> = {};
  const lanes = [...new Set((m.cp.manifest.waves as unknown[]).map((_, j) => waveOf(m, j).lane))];
  for (const st of rr.stands) {
    const w = tw[st.wave]!; if (!w.started) continue;
    const wv = waveOf(m, st.wave), g0 = pool[wv.lane] ?? m.gateHp;
    const poolSum = lanes.reduce((a, l) => a + (pool[l] ?? m.gateHp), 0);
    const s: Snap = (AT === "contact" ? st.contact ?? st.start : AT === "end" ? st.end ?? st.start : st.start);
    const plan = emptyPlan(m); let padErr = 0;
    for (const t of s.towers) {
      const x = t.pos[0] / 1000, y = t.pos[1] / 1000;
      let best = -1, bd = Infinity;
      m.towers.forEach((tp, i) => { if (!tp.at) return; const d = Math.hypot(tp.at[0] - x, tp.at[1] - y); if (d < bd) { bd = d; best = i; } });
      if (best >= 0) { plan.towers[best] = Math.max(plan.towers[best]!, t.level); padErr = Math.max(padErr, bd); }
    }
    plan.guards = s.guards;
    const drones = s.barracks >= 2;
    plan.drones0 = drones ? st.start.troops : 0;
    const simLeak = w.gateDamage + w.wallDamage + w.baseDamage;
    rows.push({ id: rr.id, profile: rr.profile, wave: st.wave, lane: wv.lane, m: drones ? m : noDrones, plan, gate0: g0, base0: w.baseHp, simLeak, simGate: w.gateDamage, simBase: w.baseDamage,
      simLost: w.baseHp > 0 && w.baseDamage >= w.baseHp, gateChk: poolSum === w.gateHp ? "ok" : `${poolSum}vs${w.gateHp}`, padErr,
      planTxt: `T${plan.towers.map((v) => v).join("")} G${plan.guards} D${drones ? `${plan.drones0}+/${m.droneMax}` : "-"}` });
    pool[wv.lane] = Math.max(0, g0 - w.gateDamage);
  }
}

type P = { etaG: number; etaD: number; pres: number; avg: number; weak: number };
// --free <names> (fit5c): only these numbers move in the search (e.g. etaG,pres); the rest stay at the current set
const NAMES: (keyof P)[] = (arg("free")?.split(",") as (keyof P)[] | undefined) ?? ["etaG", "etaD", "pres", "avg", "weak"];
const CUR: P = { etaG: 0.608, etaD: 0.608, pres: 0.962, avg: 0.982, weak: 0.914 };
const skillOf = (p: P, prof: string) => (prof === "good" ? 1 : prof === "average" ? p.avg : prof === "weak" ? p.weak : prof === "novice" ? 0.793 : 0.756);
// --sortie (fit5c): Fit.sortieFront on
const SORTIE = argv.includes("--sortie");
const fitOf = (p: P): Fit => { const f = defaultFit(); return { ...f, eta: { tower: f.eta.tower, guard: p.etaG, drone: p.etaD }, presence: p.pres, ...(SORTIE ? { sortieFront: true } : {}) }; };
interface Res { r: Row; leak: number; gate: number; base: number; lost: boolean; e: number; cmdDowns: number; structS: number }
function evalRow(r: Row, p: P): Res {
  const o = runWave(r.m, fitOf(p), skillOf(p, r.profile), r.plan, { ...waveOf(r.m, r.wave), gate0: r.gate0, base0: r.base0 });
  const gate = Math.max(0, r.gate0 - o.gateLeft), base = Math.min(Number.isFinite(o.damage) ? o.damage : r.base0, r.base0), leak = gate + base, lost = !holds(r.m, o);
  const e = Math.log((C + leak) / (C + r.simLeak)) ** 2 + LAMBDA * (lost !== r.simLost ? 1 : 0);
  return { r, leak, gate, base, lost, e, cmdDowns: o.cmdDowns ?? 0, structS: o.structS ?? 0 };
}
const inFit = (r: Row, hold?: string) => FITTED.includes(r.profile) && r.id !== hold;
const score = (p: P, hold?: string) => { const rs = rows.filter((r) => inFit(r, hold)); return rs.reduce((a, r) => a + evalRow(r, p).e, 0) / rs.length; };
const lo: P = { etaG: 0.05, etaD: 0.05, pres: 0.05, avg: 0.5, weak: 0.5 }, hi: P = { etaG: 2, etaD: 2, pres: 2, avg: 1, weak: 1 };
function search(start: P, hold?: string): { p: P; s: number } {
  let p = { ...start }, s = score(p, hold);
  for (let step = 0.2; step >= 0.0125 - 1e-12; step /= 2) {
    for (let moved = true, it = 0; moved && it < 40; it++) {
      moved = false;
      for (const k of NAMES) for (const d of [-step, step]) {
        const q = { ...p, [k]: Math.min(hi[k], Math.max(lo[k], +(p[k] + d).toFixed(6))) };
        if (q[k] === p[k]) continue;
        const sq = score(q, hold); if (sq < s - 1e-9) { p = q; s = sq; moved = true; }
      }
    }
  }
  return { p, s };
}
const fmtP = (p: P) => `eta.guard ${p.etaG.toFixed(3)} eta.drone ${p.etaD.toFixed(3)} presence ${p.pres.toFixed(3)} skill average ${p.avg.toFixed(3)} weak ${p.weak.toFixed(3)} (good 1)`;
function table(p: P): string {
  const head = "level\tprofile\twave\tlane\tplan\tgate0\tbase0\tgateChk\tsimGate\tcalcGate\tsimBase\tcalcBase\tsimLeak\tcalcLeak\tsimLost\tcalcLost\tlogRatio\terr\tcmdDowns\tstructS\tfitted";
  return [head, ...rows.map((r) => { const x = evalRow(r, p); return [r.id, r.profile, r.wave, r.lane, r.planTxt, r.gate0, r.base0, r.gateChk, r.simGate, x.gate.toFixed(1), r.simBase, x.base.toFixed(1), r.simLeak, x.leak.toFixed(1), r.simLost ? "LOST" : "held", x.lost ? "LOST" : "held", Math.log((C + x.leak) / (C + r.simLeak)).toFixed(2), x.e.toFixed(3), x.cmdDowns, x.structS.toFixed(1), inFit(r) ? "y" : "info"].join("\t"); })].join("\n");
}
const lostAgree = (p: P) => { const rs = rows.filter((r) => inFit(r)); return `${rs.filter((r) => evalRow(r, p).lost === r.simLost).length}/${rs.length}`; };

const t0 = Date.now();
const base = score(CUR);
const lines: string[] = [];
const log = (s: string) => { lines.push(s); console.log(s); };
log(`fit5 phase 1, plan at ${AT}, leak constant C ${C}; rows ${rows.length} (fitted ${rows.filter((r) => inFit(r)).length}, info ${rows.filter((r) => !inFit(r)).length}); replay rows skipped (hash mismatch) ${skipped}; max pad-map distance ${Math.max(...rows.map((r) => r.padErr)).toFixed(1)}; gate pool check ${rows.filter((r) => r.gateChk === "ok").length}/${rows.length} ok`);
log(`droneMax per level: ${[...cache.values()].map((m) => `${m.level} ${m.droneMax} every ${m.droneEveryS}s gateHp ${m.gateHp}`).join("; ")}`);
log(`BASELINE (current set) ${fmtP(CUR)}: score ${base.toFixed(4)}, lost agreement ${lostAgree(CUR)}`);
writeFileSync(`${OUT}/residuals-baseline-${AT}${C === 1 ? "" : `-c${C}`}.tsv`, table(CUR));
if (!argv.includes("--nofit")) {
  const { p, s } = search(CUR);
  log(`PROPOSED ${fmtP(p)}: score ${s.toFixed(4)}, lost agreement ${lostAgree(p)}  (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  writeFileSync(`${OUT}/residuals-proposed-${AT}${C === 1 ? "" : `-c${C}`}.tsv`, table(p));
  // sensitivity: each number alone moved +-0.1 from the proposal
  for (const k of NAMES) log(`  d score / ${k}: -0.1 -> ${score({ ...p, [k]: Math.max(lo[k], p[k] - 0.1) }).toFixed(4)}, +0.1 -> ${score({ ...p, [k]: Math.min(hi[k], p[k] + 0.1) }).toFixed(4)}`);
  // leave one level out
  for (const id of [...cache.keys()]) { const q = search(CUR, id).p, held = rows.filter((r) => FITTED.includes(r.profile) && r.id === id); const e = held.reduce((a, r) => a + evalRow(r, q).e, 0) / Math.max(1, held.length);
    log(`  LOLO hold ${id}: fit on the others ${fmtP(q)}; held-out mean err ${e.toFixed(4)} (current set ${(held.reduce((a, r) => a + evalRow(r, CUR).e, 0) / Math.max(1, held.length)).toFixed(4)})`); }
  // worst waves
  const worst = rows.filter((r) => inFit(r)).map((r) => evalRow(r, p)).sort((a, b) => b.e - a.e).slice(0, 10);
  log(`WORST fitted waves under the proposal (err = logRatio^2 + lost mismatch):`);
  for (const x of worst) log(`  ${x.r.id} ${x.r.profile} w${x.r.wave} ${x.r.planTxt} gate0 ${x.r.gate0} base0 ${x.r.base0}: sim gate ${x.r.simGate} base ${x.r.simBase} ${x.r.simLost ? "LOST" : "held"} | calc gate ${x.gate.toFixed(1)} base ${x.base.toFixed(1)} ${x.lost ? "LOST" : "held"} | err ${x.e.toFixed(3)}`);
}
writeFileSync(`${OUT}/summary-${AT}${C === 1 ? "" : `-c${C}`}.txt`, lines.join("\n") + "\n");
// --show <level>,<profile>,<wave>: the calculator's run of one row at the current set (decoys path, Wave.trace): outcome and kill times
{
  const sh = arg("show");
  if (sh) { const [id, pr, wv] = sh.split(","); const r = rows.find((x) => x.id === id && x.profile === pr && x.wave === Number(wv))!;
    const o = runWave(r.m, fitOf(CUR), skillOf(CUR, pr!), r.plan, { ...waveOf(r.m, r.wave), gate0: r.gate0, base0: r.base0, trace: true });
    const { trace, ...rest } = o; console.log(`SHOW ${sh} plan ${r.planTxt} gate0 ${r.gate0} base0 ${r.base0}: ${JSON.stringify(rest)}`);
    if (trace) { const k = trace.killT.map((t) => Math.round(t)); const hist: Record<number, number> = {}; for (const t of k) hist[Math.floor(t / 5) * 5] = (hist[Math.floor(t / 5) * 5] ?? 0) + 1; console.log(`  kills per 5 s (entry clock): ${JSON.stringify(hist)}; busyS ${trace.busyS.map((b) => b.toFixed(0)).join(",")}`);
      // fit5c: per type, entry -> kill times of the first few and the last of that type (boss timing check)
      const byTy: Record<string, string[]> = {}; (trace.killTy ?? []).forEach((ty, i) => { (byTy[ty] ??= []).push(`${trace.killIn![i]!.toFixed(1)}->${trace.killT[i]!.toFixed(1)}`); });
      for (const [ty, l] of Object.entries(byTy)) console.log(`  ${ty} killed ${l.length}: ${l.length > 8 ? [...l.slice(0, 6), "...", l[l.length - 1]].join(" ") : l.join(" ")}`);
      console.log(`  guards fell at ${(trace.guardOut ?? []).map((x) => x.toFixed(1)).join(", ") || "-"}; gate broke ${trace.gateBreakS?.toFixed(1) ?? "-"}`); } }
}
{ // --show: the calculator's per-type rates for that row (commander alone, the plan) and the people-fire inputs
  const sh = arg("show");
  if (sh) { const [id, pr, wv] = sh.split(","); const r = rows.find((x) => x.id === id && x.profile === pr && x.wave === Number(wv))!, f = fitOf(CUR), sk = skillOf(CUR, pr!);
    const w = waveOf(r.m, r.wave), cmd = { ...emptyPlan(r.m) };
    for (const [ty, n] of w.counts) console.log(`  ${ty} x${n}: hp ${r.m.attackers[ty]!.hp} speed ${r.m.attackers[ty]!.speed.toFixed(1)}; kill rate commander alone ${rate(r.m, f, sk, cmd, ty, 0, undefined, w.lane).toFixed(3)}/s, plan (all towers busy) ${rate(r.m, f, sk, r.plan, ty, 0, undefined, w.lane, r.plan.towers.map((t) => t > 0)).toFixed(3)}/s; guardDps ${(r.m.guardDps[ty] ?? 0).toFixed(3)} peopleDps ${(r.m.peopleDps[ty] ?? 0).toFixed(3)}`);
    console.log(`  guardFallHp ${r.m.guardFallHp} guardHealS ${r.m.guardHealS} cmdHp ${r.m.cmdHp} cmdDownS ${r.m.cmdDownS} traits ${r.m.traits}`); }
}
