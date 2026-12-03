// Threat-vs-defence ledger (panel 2026-12-02), Test 2: predict each only-X bot's hold on each scored core wave from unit stats alone, with one
// fitted factor per (defence, wave shape) pair, and compare with the per-seed probe holds measured by tools/rps-traits.ts.
//   kill rate = fire rate / shots-to-kill, shots-to-kill = ceil(hp / (damage - armour)); no kill when damage <= armour
//   a wave of size g holds when sum_t g * N_t * shots_t / time-in-range_t <= factor * fire rate * (1 - share of the defence lost while outranged)
// Commander term (step D, 2026-12-02): the commander is a unit of his own (damage 1 at his swing rate, hp work against hostile hp, armour counted): the
// commander-alone bot fits one factor per wave shape (his damage per second x the share of the wave he spends fighting); every defended bot then adds that
// commander supply (in its own shots) to its fire. Only when the step has a commander slow ("D@x").
// Fit on Levels 10 and 21, Level 15 held out. Go: median error <= 15%, no wave over 25%, right counter named on every wave, Level 15 within 20%.
// Usage: vite-node tools/rps-ledger.ts -- <dir> <step>
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { applyStep } from "./rps-steps.js";

type J = any;
const [dir, stemIn] = process.argv.slice(2).filter((a) => a !== "--");
const step = stemIn!.split("@")[0]; // files are L<level>-<step>.jsonl; the commander slow is per level (L10 x3, L15 x3, L21 x2) and set on `swing` per row
const SLOW: Record<string, number> = { "10": 3, "15": 3, "21": 2 };
applyStep(content, step!);
const c = content as J;
const traits = Number(c.defaults["combat.traits"] ?? 0);
const HAS_CMD = step!.startsWith("D");
const DEF = ["turrets_first", "drones_first", "guards_first"] as const;
const BOTS = HAS_CMD ? ([...DEF, "commander"] as const) : DEF;
const COUNTER: Record<string, string> = { swarm: "drones_first", raider: "turrets_first", warlord: "guards_first" };
const tower = c.structures["struct.ranged_defense"], troops = c.structures["struct.barracks"].troops, guard = c.roles["role.defender"];
const growth = Number(c.defaults["pads.defenceGrowth"] ?? 1);
const swing0 = Number(c.defaults["player.attackInterval"]);
let swing = swing0;
const unit: Record<string, { dmg: number; range: number; hp: number; by: string }> = {
  commander: { dmg: Number(c.defaults["player.attackDamage"] ?? 1), range: Number(c.defaults["player.rangedRange"] ?? 90), hp: Infinity, by: "commander" },
  turrets_first: { dmg: tower.damage, range: tower.tiers[0].range, hp: Infinity, by: "structure" },
  drones_first: { dmg: troops.damage, range: troops.attackRange, hp: troops.hp, by: "troop" },
  guards_first: { dmg: guard.damage, range: guard.attackRange, hp: guard.hp, by: "resident" },
};
const shots = (s: string, t: string): number => {
  const h = c.hostiles[t], u = unit[s]!;
  const eff = u.dmg - (u.by === "commander" ? 0 : 0) - (u.by === "resident" && traits & 2 ? 0 : h.armour ?? 0) - (u.by === "troop" ? h.troopArmour ?? 0 : 0);
  return eff <= 0 ? Infinity : Math.ceil(h.hp / eff);
};
const cost = (e: J): number => Number(e.cost?.["res.salvage"] ?? Infinity);

/** What the only-X bot can field with this budget before wave k: shots per second and its health pool (towers are out of reach). */
function fielded(m: J, s: string, k: number, budget: number): { fire: number; pool: number; n: number } {
  const pads = (m.entities as J[]).filter((e) => Number(e.requires?.wave ?? 0) <= k);
  if (s === "turrets_first") {
    const t1 = pads.filter((e) => e.build === "struct.ranged_defense").map(cost).sort((a, b) => a - b);
    const t2 = pads.filter((e) => e.build === "struct.ranged_defense.t2").map(cost).sort((a, b) => a - b);
    let b = budget, n = 0, up = 0;
    for (const x of t1) if (b >= x) { b -= x; n++; }
    for (const x of t2) if (up < n && b >= x) { b -= x; up++; }
    return { fire: (n - up) / tower.tiers[0].rate + up / tower.tiers[1].rate, pool: Infinity, n };
  }
  if (s === "commander") return { fire: 1 / swing, pool: Infinity, n: 0 };
  if (s === "guards_first") {
    const hire = pads.find((e) => e.type === "pad.hire" && e.role?.role === "role.defender");
    const cap = Math.max(0, (m.people?.length ?? 1) - 1);
    let b = budget, n = 0;
    while (hire && n < cap && b >= Math.ceil(cost(hire) * growth ** n)) { b -= Math.ceil(cost(hire) * growth ** n); n++; }
    return { fire: n / guard.attackInterval, pool: n * guard.hp, n };
  }
  const bay = pads.find((e) => e.build === "struct.barracks.t2");
  const ok = bay && budget >= cost(bay);
  return { fire: ok ? troops.max / troops.attackInterval : 0, pool: ok ? troops.max * troops.hp : 0, n: ok ? troops.max : 0 };
}

/** Raw hold (factor 1) of bot s on a wave with per-unit-size counts N, by bisection on the size g; 0 when a type cannot be killed. */
function rawHold(s: string, N: Record<string, number>, f: { fire: number; pool: number }, factor: number, kappa = 0): number {
  if (f.fire <= 0 && !(kappa > 0)) return 0;
  const u = unit[s]!;
  // commander supply for a defended bot: his hp per second on the hurtable share of the wave, in this defence's shots
  let hpAll = 0, hpHurt = 0;
  for (const [t, n] of Object.entries(N)) { if (!(n > 0)) continue; const h = c.hostiles[t]; hpAll += n * h.hp; if (unit.commander!.dmg - (h.armour ?? 0) > 0) hpHurt += n * h.hp; }
  const cmd = s === "commander" || !HAS_CMD || !(hpAll > 0) ? 0 : (kappa * (hpHurt / hpAll)) / swing / Math.max(1, u.dmg);
  let need1 = 0, close1 = 0;
  for (const [t, n] of Object.entries(N)) {
    if (!(n > 0)) continue;
    const sh = shots(s, t);
    if (!Number.isFinite(sh)) return 0;
    const h = c.hostiles[t], speed = h.speed;
    need1 += (n * sh) / ((2 * u.range) / speed); // shots needed per second of each body's time in range
    const out = (h.shot?.range ?? 0) - u.range; // outranged: the attacker shoots while the defence closes
    if (out > 0 && Number.isFinite(f.pool)) close1 += n * (h.shot.damage / h.shot.interval) * (out / speed);
  }
  const holds = (g: number) => g * need1 <= factor * f.fire * Math.max(0, 1 - (g * close1) / f.pool) + cmd;
  let lo = 0, hi = 1;
  while (holds(hi) && hi < 1e4) hi *= 2;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (holds(mid)) lo = mid; else hi = mid; }
  return lo;
}

const rawRow = (r: Row, factor: number, kappa = 0): number => { swing = r.sw; return rawHold(r.s, r.N, r.f, factor, kappa); };
interface Row { sw: number; L: string; k: number; shape: string; s: string; meas: number; cens: string | null; N: Record<string, number>; f: { fire: number; pool: number; n: number } }
const rows: Row[] = [];
for (const L of ["10", "21", "15"]) {
  const m = JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8"));
  for (const line of readFileSync(`${dir}/L${L}-${step}.jsonl`, "utf8").trim().split("\n")) {
    const w = JSON.parse(line);
    if (!w.scored || !w.perSeed || !COUNTER[w.shape]) continue;
    const N = Object.fromEntries(Object.entries(w.counts as Record<string, number>).map(([t, n]) => [t, n / w.final]));
    for (const s of BOTS) {
      const hs = w.perSeed.map((r: J) => r.holds[s]);
      const lo = hs.every((h: J) => h.censored === "lo");
      rows.push({ sw: swing0 * SLOW[L]!, L, k: w.k, shape: w.shape, s, meas: lo ? 0 : hs.reduce((a: number, h: J) => a + h.hold, 0) / hs.length, cens: lo ? "lo" : hs.some((h: J) => h.censored === "hi") ? "hi" : null, N, f: (swing = swing0 * SLOW[L]!, fielded(m, s, w.k, w.budget)) });
    }
  }
}
// fit: one factor per (defence, shape) on Levels 10 and 21, least squares in log error over the uncensored-or-capped holds
const factor: Record<string, number> = {};
const kap = (shape: string): number => (HAS_CMD ? factor[`commander|${shape}`] ?? 0 : 0);
for (const s of ["commander", ...DEF].filter((x) => (BOTS as readonly string[]).includes(x))) for (const shape of ["raider", "swarm", "warlord"]) {
  const fit = rows.filter((r) => r.s === s && r.shape === shape && r.L !== "15" && r.meas > 0);
  if (!fit.length) { factor[`${s}|${shape}`] = s === "commander" ? 0 : 1; continue; }
  const err = (lf: number) => fit.reduce((a, r) => a + Math.log(Math.max(1e-6, rawRow(r, Math.exp(lf), kap(shape))) / r.meas) ** 2, 0);
  let a = -12, b = 12;
  for (let i = 0; i < 100; i++) { const m1 = a + (b - a) / 3, m2 = b - (b - a) / 3; if (err(m1) < err(m2)) b = m2; else a = m1; }
  factor[`${s}|${shape}`] = Math.exp((a + b) / 2);
}
console.log(`## Ledger, step ${step} (factors: ${Object.entries(factor).map(([k, v]) => `${k.replace("_first", "")} ${v.toPrecision(3)}`).join(", ")})`);
console.log(`| level | wave | shape | bot | measured (4-seed mean) | predicted | error | fielded |`);
console.log(`|---|---|---|---|---|---|---|---|`);
const errs: { L: string; e: number; counter: boolean }[] = [];
for (const r of rows) {
  const pred = rawRow(r, factor[`${r.s}|${r.shape}`]!, kap(r.shape));
  const e = r.meas > 0 ? Math.abs(pred - r.meas) / r.meas : pred > 0 ? Infinity : 0;
  const isC = COUNTER[r.shape] === r.s;
  if (r.s === "commander" && r.meas === 0 && pred === 0) { console.log(`| ${r.L} | ${r.k} | ${r.shape} | commander | 0 | 0 | 0 = 0 | - |`); continue; }
  if (r.meas > 0 && r.cens !== "hi") errs.push({ L: r.L, e, counter: isC });
  console.log(`| ${r.L} | ${r.k} | ${r.shape} | ${r.s.replace("_first", "")}${isC ? " (counter)" : ""} | ${r.meas.toFixed(2)}${r.cens ? ` ${r.cens}` : ""} | ${pred.toFixed(2)} | ${r.meas > 0 ? `${(e * 100).toFixed(0)}%` : pred > 0 ? "predicts a hold" : "0 = 0"} | ${r.f.n} |`);
}
// named counter per wave: the bot with the highest predicted hold must be the measured best
let named = 0, waves = 0;
const bad: string[] = [];
for (const key of [...new Set(rows.map((r) => `${r.L}|${r.k}`))]) {
  const ws = rows.filter((r) => `${r.L}|${r.k}` === key && r.s !== "commander");
  const pb = ws.reduce((a, r) => (rawRow(r, factor[`${r.s}|${r.shape}`]!, kap(r.shape)) > rawRow(a, factor[`${a.s}|${a.shape}`]!, kap(a.shape)) ? r : a));
  const mb = ws.reduce((a, r) => (r.meas > a.meas ? r : a));
  waves++;
  if (pb.s === mb.s) named++; else bad.push(`L${key.replace("|", " w")}: predicts ${pb.s}, measured ${mb.s}`);
}
const med = (x: number[]) => { const y = [...x].sort((a, b) => a - b); return y.length ? (y[(y.length - 1) >> 1]! + y[y.length >> 1]!) / 2 : NaN; };
const all = errs.map((x) => x.e), l15 = errs.filter((x) => x.L === "15").map((x) => x.e);
const maxE = Math.max(...all), medE = med(all), maxL15 = Math.max(...l15);
const go = medE <= 0.15 && maxE <= 0.25 && named === waves && maxL15 <= 0.2;
console.log(`\nmedian error ${(medE * 100).toFixed(0)}% (n ${all.length}, uncensored holds), max ${(maxE * 100).toFixed(0)}%, Level 15 max ${(maxL15 * 100).toFixed(0)}%, counter named ${named}/${waves}${bad.length ? ` (${bad.join("; ")})` : ""}`);
console.log(`counter-only errors: median ${(med(errs.filter((x) => x.counter).map((x) => x.e)) * 100).toFixed(0)}%, max ${(Math.max(...errs.filter((x) => x.counter).map((x) => x.e)) * 100).toFixed(0)}%`);
console.log(`Ledger step ${step}: ${go ? "GO" : "NO-GO"}`);
