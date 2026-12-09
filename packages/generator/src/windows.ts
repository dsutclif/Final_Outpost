// Calculator B (defend rates plan S4, outpost-ops#519): wave arrival-rate windows. Pure and game-wide: a function of the compiled level, the unit
// pairing table (pairing.ts, S3) and the geometry `defendInput` reads. No sim run, no per-level numbers; the one fitted value per class is `eta`.
// Formula sheet: side-session-notes S4-brief.md (sections 0-6). Where the code differs from the sheet the code wins; each case is cited below.
//
// Engine facts used (each checked in the sim, trunk 68130b18; see S4-REPORT.md):
//  - spawn: one entry per `gapTicks` = max(1, round(gap*30)) ticks (fixed.ts:20, compile.ts:574, defense.ts:213) => at most 30/s on schedule;
//    a stalled queue catches up several per tick (defense.ts:231, a while loop).
//  - live cap: LIVE_HOSTILE_BUDGET 200 (defense.ts:199); a spawn WAITS in the queue (stall, not drop) while 200 hostiles are alive (defense.ts:231).
//  - order: a wave spawns in BLOCKS by type, in manifest key order (compile.ts:571-572), not interleaved.
//  - unit caps: drones alive + docked < structures.json struct.barracks.troops.max (40), one per everyTicks (18) only while a wave is active
//    (defense.ts:389-393); guards need an idle resident (pads.ts:68, common.ts:157); towers: the level's tower pads, three tiers each.
import { LIVE_HOSTILE_BUDGET, padCost, TPS, type Compiled, type State } from "@fo/sim";
import { DEFEND_FIT, type DefendInput } from "./defendModel.js";
import { type PairingTable } from "./pairing.js";

type PadEnt = Parameters<typeof padCost>[2];
export type DefenceClass = "tower" | "guard" | "drone";
export const CLASSES: readonly DefenceClass[] = ["tower", "guard", "drone"];
/** Mirror of defendTune.ts:76 COUNTER_OF (shape -> strategy), as classes. The generator's own map is not exported. */
export const COUNTER: Record<string, DefenceClass> = { swarm: "drone", raider: "tower", warlord: "guard" };
/** Spawn schedule bound (fixed.ts:20: gapTicks >= 1) and the live cap (defense.ts:199). */
export const SPAWN_PER_SEC_MAX = TPS;
export const LIVE_CAP = LIVE_HOSTILE_BUDGET;
export const DEFAULT_MARGIN = 1.25;

/** Skill band. DEFEND_FIT.skill has rungs good, average, weak, novice, floor and NO `human`; the Captain stand-in is the `human` bot profile
 * (defendTune.ts:754 STAND_IN, bots profiles.ts:82). Captain is a band: lower edge `average`, upper edge `good` (inferred, not fitted). */
export type Mode = "cadet" | "pilot" | "captain";
export function skillBand(mode: Mode): [number, number] {
  const s = DEFEND_FIT.skill;
  return mode === "cadet" ? [s["weak"]!, s["weak"]!] : mode === "pilot" ? [s["average"]!, s["average"]!] : [s["average"]!, s["good"]!];
}

/** One utilisation value per class (section 0), the commander's presence, and the margin. Game-wide, never per level. */
export interface Fit { eta: Record<DefenceClass, number>; presence: number; margin: number; /** share of the live attackers' fire that lands on guards (the rest goes to the commander, drones, the gate); 1 = all of it */ exposure: number }
export const defaultFit = (): Fit => ({ eta: { tower: DEFEND_FIT.eta, guard: DEFEND_FIT.eta, drone: DEFEND_FIT.eta }, presence: DEFEND_FIT.presence, margin: DEFAULT_MARGIN, exposure: 1 });

// ---------- B1/B2 closed forms (sections 1-2) ----------
/** Spawn window of one wave in seconds: (N-1) * gapTicks / 30. */
export const spawnWindow = (n: number, gapTicks: number): number => ((n - 1) * gapTicks) / TPS;
/** Required kill rate (kills/s) so the last attacker is dead within the dwell D: max(N / (Ts + D), 1 / D). */
export const kReq = (n: number, gapTicks: number, dwell: number): number => Math.max(n / (spawnWindow(n, gapTicks) + dwell), 1 / dwell);
/** Union length of intervals [lo, hi] clipped to [0, cap]. */
export function unionLength(iv: [number, number][], cap = Infinity): number {
  const s = iv.map(([a, b]) => [Math.max(0, a), Math.min(cap, b)] as [number, number]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  let len = 0, hi = -Infinity;
  for (const [a, b] of s) { if (b > hi) { len += b - Math.max(a, hi); hi = b; } }
  return len;
}

// ---------- level model ----------
export interface Att { id: string; hp: number; speed: number; /** damage per second at the gate and base (shots; inferred: shot damage / interval x barrierDamage) */ dps: number }
export interface TowerPad { idx: number; lane: string; s0: number; d: number; gate: number; ids: string[]; waveReq: number }
export interface LevelModel {
  level: string; traits: number; cp: Compiled; pt: PairingTable; inp: DefendInput;
  attackers: Record<string, Att>;
  towers: TowerPad[];
  guardReach: number; guardPadId: string | null; dronePadId: string | null;
  baseHp: number; gateHp: number; gateHitters: number;
  /** unit caps U_d: towers = pad steps (pads x 3), guards = idle residents, drones = barracks max */
  caps: Record<DefenceClass, number>;
  droneEveryS: number; droneMax: number;
  /** guard exposure (B3): damage that fells one guard (bit 16 on: its hp, death; off: hp down to downPct, "down"), and the damage per second each
   * attacker type lands on a guard in reach (shots: landed x shots/s; pairing absorbed, inferred that every live attacker in the zone shoots the guards) */
  guardFallHp: number; guardDps: Record<string, number>;
  /** bit 16 off and a medic or med bay on the level: a guard that reaches downPct goes DOWN, draws fire without dying (guards.ts hitGuard: a guard lying where it fell cannot be killed by fire) and is back after guardHealS; 0 = no heal (it dies) */
  guardHealS: number;
}
/** The level has a medic hire pad or a med bay (compile.ts:317 "healable"). */
const healable = (cp: Compiled): boolean => (JSON.stringify(cp.manifest.entities).includes("role.medic") || JSON.stringify(cp.manifest.entities).includes("struct.medical"));
const short = (id: string): string => id.replace(/^hostile\./, "");
export function levelModel(cp: Compiled, inp: DefendInput, pt: PairingTable, level = ""): LevelModel {
  const attackers: Record<string, Att> = {};
  for (const [id, h] of Object.entries(cp.hostiles)) attackers[short(id)] = { id, hp: h.hp, speed: (h.speed * TPS) / 1000, dps: h.shotRange > 0 ? ((h.shotDamage * TPS) / h.shotTicks) * cp.defense.barrierDamage : h.damage / (cp.defense.barrierHitTicks / TPS) };
  const towers: TowerPad[] = [];
  inp.buys.filter((b) => b.kind === "tower").forEach((b) => {
    const idx = b.tower!, g = inp.towerGeo?.[idx];
    if (!g) return;
    const tp = (towers[idx] ??= { idx, lane: g.lane, s0: g.s0, d: g.d, gate: g.gate, ids: [], waveReq: 0 });
    tp.ids[(b.tier ?? 1) - 1] = b.id;
    if ((b.tier ?? 1) === 1) tp.waveReq = b.wave;
  });
  const gu = pt.units.find((u) => u.kind === "guard"), dr = pt.units.find((u) => u.kind === "drone");
  const guardReach = gu?.hits[0]?.range ?? 75;
  const guardHp = gu?.hp ?? 15, bit16 = (pt.traits & 16) !== 0;
  const guardDps: Record<string, number> = {};
  for (const r of pt.rows) if (r.unit === "guard") guardDps[short(r.attacker)] = r.absorbed.targeted ? r.absorbed.shotLanded * r.absorbed.shotsPerSec : 0;
  const tw = towers.filter(Boolean);
  return { level, traits: pt.traits, cp, pt, inp, attackers, towers: tw, guardReach, guardPadId: gu?.pads[0]?.padId ?? null, dronePadId: dr?.pads[dr.pads.length - 1]?.padId ?? null,
    baseHp: inp.baseHp, gateHp: inp.gateHp, gateHitters: inp.gateHitters ?? 2,
    caps: { tower: tw.length * 3, guard: inp.colonists ?? DEFEND_FIT.guardsMax, drone: inp.drone?.max ?? 0 }, droneEveryS: inp.drone?.every ?? 0.6, droneMax: inp.drone?.max ?? 0,
    guardHealS: !bit16 && healable(cp) ? (cp.guards.fallTicks + (cp.roles["role.medic"]?.healTicks ?? 0)) / TPS : 0,
    guardFallHp: bit16 ? guardHp : Math.max(1, guardHp * (1 - cp.guards.downPct / 100)), guardDps };
}
/** Pad scrap at shared defence count q, through the sim's own padCost (as pairing.ts priceAt). */
export function priceAt(m: LevelModel, padId: string, q: number): number {
  return padCost({ defenceBought: q, automation: 0 } as unknown as State, m.cp, m.cp.entityById[padId] as PadEnt)["res.salvage"] ?? 0;
}
const kps = (m: LevelModel, unit: string, att: string): number => m.pt.rows.find((r) => r.unit === unit && r.attacker === m.attackers[att]?.id)?.killsPerSec ?? 0;

// ---------- a wave and a defence plan ----------
export interface Wave { /** counts in manifest (spawn block) order */ counts: [string, number][]; gapTicks: number; lane: string; shape?: string; index: number }
/** `pin`: types whose count stays at the manifest value when the rest scale (the exp-guards warlord arm pinned the 3 warlords and scaled the creatures). */
export function waveOf(m: LevelModel, index: number, scale = 1, gapTicks?: number, pin: string[] = []): Wave {
  const w = (m.cp.manifest.waves as { counts: Record<string, number>; gap?: number; side?: string | string[]; shape?: string }[])[index]!;
  const side = Array.isArray(w.side) ? w.side[0]! : w.side ?? "n";
  return { counts: Object.entries(w.counts).map(([k, n]) => [short(k), pin.includes(short(k)) ? n : Math.max(0, Math.round(n * scale))] as [string, number]), gapTicks: gapTicks ?? Math.max(1, Math.round((w.gap ?? 1.1) * TPS)), lane: side, ...(w.shape !== undefined ? { shape: w.shape } : {}), index };
}
/** What stands: tower pads at a tier (0 = not built), guards, drones docked at the wave start. */
export interface Plan { towers: number[]; guards: number; drones0: number; commander: boolean }
export const emptyPlan = (m: LevelModel): Plan => ({ towers: m.towers.map(() => 0), guards: 0, drones0: 0, commander: true });

/** Kill rate (kills/s) of the plan on one attacker type at time t after the wave start. `only` restricts to one class (the others are zero). */
export function rate(m: LevelModel, fit: Fit, skill: number, p: Plan, att: string, t: number, only?: DefenceClass): number {
  let r = 0;
  if (!only || only === "tower") m.towers.forEach((tp, i) => { const tier = p.towers[i] ?? 0; if (tier > 0) r += fit.eta.tower * kps(m, `tower.t${tier}`, att); });
  if (!only || only === "guard") r += fit.eta.guard * p.guards * kps(m, "guard", att);
  if (!only || only === "drone") { const du = Math.min(m.droneMax, p.drones0 + (m.droneEveryS > 0 ? Math.floor(t / m.droneEveryS) : 0)); r += fit.eta.drone * du * kps(m, "drone.l2", att); }
  if (p.commander) r += fit.presence * kps(m, "commander", att);
  return r * skill;
}

/** Dwell D[type] in seconds for a plan: coverage length / speed + barrier break time (section 2). Tower coverage is the union of road chords of the
 * built pads on the wave's lane (|s - s0| <= sqrt(r^2 - d^2), defendInput towerGeo; clipped to the lane), and the gate counts as covered when a built
 * tower stands within range of it. Guards: their reach. Drones: the lane (they march out to the nearest attacker: inferred). */
export function dwell(m: LevelModel, p: Plan, wave: Wave, att: string, only?: DefenceClass): number {
  const a = m.attackers[att]!, lane = m.inp.laneLen[wave.lane] ?? 600, ranges = m.inp.towerRange ?? [];
  const tBreak = m.gateHp / (m.gateHitters * Math.max(a.dps, 1e-9));
  const cands: { len: number; gate: boolean }[] = [];
  if (!only || only === "tower") {
    const iv: [number, number][] = []; let gate = false;
    m.towers.forEach((tp, i) => { const tier = p.towers[i] ?? 0; if (tier === 0 || tp.lane !== wave.lane) return; const r = ranges[tier - 1] ?? 0, h2 = r * r - tp.d * tp.d; if (h2 > 0) iv.push([tp.s0 - Math.sqrt(h2), tp.s0 + Math.sqrt(h2)]); if (tp.gate < r) gate = true; });
    if (iv.length || gate) cands.push({ len: unionLength(iv, lane), gate });
  }
  if ((!only || only === "guard") && p.guards > 0) cands.push({ len: m.guardReach, gate: true });
  if ((!only || only === "drone") && (p.drones0 > 0 || m.droneMax > 0)) cands.push({ len: lane, gate: true });
  if (cands.length === 0) return 0.5; // only the commander
  return Math.max(...cands.map((c) => c.len / a.speed + (c.gate ? tBreak : 0)));
}

// ---------- the FIFO fluid queue (section 2), one attacker at a time ----------
export interface Outcome {
  /** attackers alive more than D after entering the zone */ breached: number;
  /** attacker-seconds past the dwell x its dps at the base: compared with the base health (the part that can be lost) */ damage: number;
  /** attackers that nothing the plan owns can hurt (rate 0): they never die */ unserved: number;
  peakLive: number; lastKillS: number; spawnS: number;
  /** guards felled during the wave (no replacement inside the wave: S5 owns that), and the guards left standing at the end */
  guardsLost: number; guardsLeft: number; /** times a guard went down (traits with a heal: it comes back after guardHealS) */ guardDowns: number;
}
/** Run one wave through the plan: arrivals in block order at one per gapTicks, a single FIFO queue served at the plan's rate on the head type. */
export function runWave(m: LevelModel, fit: Fit, skill: number, p: Plan, wave: Wave, only?: DefenceClass, dt = 0.05, attrition = true): Outcome {
  const seq: string[] = []; for (const [t, n] of wave.counts) for (let i = 0; i < n; i++) seq.push(t);
  const gap = wave.gapTicks / TPS, N = seq.length, D: Record<string, number> = {};
  for (const [t] of wave.counts) D[t] = dwell(m, p, wave, t, only);
  let breached = 0, damage = 0, unserved = 0, peakLive = 0, t = 0, head = 0, prog = 0, lastKill = 0;
  const liveBy: Record<string, number> = {}; let gDmg = 0, pc = p, up = p.guards, downs = 0; const downAt: number[] = [];
  const guardsStand = (): number => Math.max(0, p.guards - Math.floor(gDmg / m.guardFallHp + 1e-9));
  const arrive = (j: number) => j * gap, fin: number[] = new Array(N).fill(0);
  let next = 0, live = 0;
  const horizon = N * gap + 4000;
  while (head < N && t < horizon) {
    while (next < N && arrive(next) <= t + 1e-9) { liveBy[seq[next]!] = (liveBy[seq[next]!] ?? 0) + 1; next++; live++; }
    peakLive = Math.max(peakLive, live);
    // guard attrition: every attacker alive in the zone shoots the guards; a guard falls each time the damage reaches its fall hp (focus fire, no overkill split)
    if (attrition && p.guards > 0 && (!only || only === "guard")) {
      let dps = 0; for (const [ty, c] of Object.entries(liveBy)) dps += c * (m.guardDps[ty] ?? 0) * fit.exposure;
      if (m.guardHealS > 0) {
        // down-and-heal cycle (bit 16 off, a medic or med bay): fire spreads over the guards in reach; the downed ones draw their share and cannot be killed
        while (downAt.length > 0 && downAt[0]! <= t) { downAt.shift(); up++; }
        if (up > 0) { gDmg += dps * (up / (up + downAt.length)) * dt; while (gDmg >= m.guardFallHp && up > 0) { gDmg -= m.guardFallHp; up--; downs++; downAt.push(t + m.guardHealS); } }
        if (up !== pc.guards) pc = { ...p, guards: up };
      } else { gDmg += dps * dt; const g = guardsStand(); if (g !== pc.guards) pc = { ...p, guards: g }; }
    }
    // serve: the head attacker (arrived), skipping types with rate 0 (they stay alive, never served)
    let left = dt;
    while (left > 1e-12 && head < N && arrive(head) <= t + dt) {
      const r = rate(m, fit, skill, pc, seq[head]!, t, only);
      if (r <= 0) { fin[head] = Infinity; unserved++; head++; live = Math.max(0, live); continue; }
      const need = (1 - prog) / r;
      if (need <= left) { left -= need; fin[head] = t + (dt - left); prog = 0; lastKill = fin[head]!; liveBy[seq[head]!]!--; head++; live--; } else { prog += r * left; left = 0; }
    }
    t += dt;
  }
  for (let j = 0; j < N; j++) {
    const a = m.attackers[seq[j]!]!, over = (fin[j] === 0 ? Infinity : fin[j]!) - arrive(j) - D[seq[j]!]!;
    if (over > 0) { breached++; damage += Math.min(over, 1e6) * a.dps; }
  }
  return { breached, damage: unserved > 0 ? Infinity : damage, unserved, peakLive, lastKillS: lastKill, spawnS: (N - 1) * gap, guardsLost: m.guardHealS > 0 ? 0 : p.guards - pc.guards, guardsLeft: pc.guards, guardDowns: downs };
}
/** A plan holds a wave when what leaks does less than the base health (the part that can be lost; the gate hp is the time in D). */
export const holds = (m: LevelModel, o: Outcome): boolean => o.damage < m.baseHp && o.unserved === 0;

/** Largest scale (x the wave's counts, 0.05 steps of log-size bisection) the plan holds; 0 = holds nothing, Infinity = holds the top of the search. */
export function nMax(m: LevelModel, fit: Fit, skill: number, p: Plan, index: number, gapTicks: number, only?: DefenceClass, hi = 256, pin: string[] = []): number {
  const ok = (s: number) => holds(m, runWave(m, fit, skill, p, waveOf(m, index, s, gapTicks, pin), only));
  if (!ok(0.25)) return 0;
  if (ok(hi)) return Infinity;
  let lo = 0.25, up = hi;
  for (let i = 0; i < 18; i++) { const mid = Math.sqrt(lo * up); if (ok(mid)) lo = mid; else up = mid; }
  return lo;
}

// ---------- B3/B4: units, cost, margin ----------
export interface Purchase { cls: DefenceClass; pad: number; tier: number; padId: string }
/** Tower purchases in the order the plan buys them: cheapest scrap per added kill rate first on the wave's key type; prerequisites kept (a tier needs the one below). */
export function towerOrder(m: LevelModel, fit: Fit, wave: Wave, q0: number): Purchase[] {
  const key = wave.counts.slice().sort((a, b) => b[1] * (m.attackers[b[0]]?.hp ?? 1) - a[1] * (m.attackers[a[0]]?.hp ?? 1))[0]?.[0] ?? "raider_humanoid";
  const tier = m.towers.map(() => 0), out: Purchase[] = [];
  let q = q0;
  const pads = m.towers.filter((tp) => tp.lane === wave.lane && tp.waveReq <= wave.index);
  for (;;) {
    let best: { tp: TowerPad; ratio: number } | null = null;
    for (const tp of pads) {
      const nt = tier[tp.idx]! + 1; if (nt > 3 || !tp.ids[nt - 1]) continue;
      const dk = Math.max(1e-9, kps(m, `tower.t${nt}`, key) - (nt > 1 ? kps(m, `tower.t${nt - 1}`, key) : 0));
      const ratio = priceAt(m, tp.ids[nt - 1]!, q) / dk;
      if (!best || ratio < best.ratio - 1e-9) best = { tp, ratio };
    }
    if (!best) break;
    const nt = tier[best.tp.idx]! + 1; tier[best.tp.idx] = nt; q++;
    out.push({ cls: "tower", pad: best.tp.idx, tier: nt, padId: best.tp.ids[nt - 1]! });
  }
  return out;
}
export interface Need { cls: DefenceClass; /** units: tower purchase steps, guards, drones barracks purchase (1 = the t2 pad; units fill by training) */ units: number; feasible: boolean; plan: Plan; reason?: string }
/** Smallest purchase count of one class that holds the wave (the class alone plus the commander): towers by prefix of towerOrder, guards by count, drones by the pad. */
export function needOf(m: LevelModel, fit: Fit, skill: number, wave: Wave, cls: DefenceClass, q0 = 0): Need {
  const base = emptyPlan(m);
  const test = (p: Plan) => holds(m, runWave(m, fit, skill, p, wave, cls));
  if (cls === "tower") {
    const order = towerOrder(m, fit, wave, q0), p = { ...base, towers: [...base.towers] };
    if (test(p)) return { cls, units: 0, feasible: true, plan: p };
    for (let i = 0; i < order.length; i++) { p.towers[order[i]!.pad] = order[i]!.tier; if (test(p)) return { cls, units: i + 1, feasible: true, plan: { ...p, towers: [...p.towers] } }; }
    return { cls, units: order.length, feasible: false, plan: p, reason: "all tower pads on the lane at tier 3 do not hold it" };
  }
  if (cls === "guard") {
    for (let g = 0; g <= m.caps.guard; g++) { const p = { ...base, guards: g }; if (test(p)) return { cls, units: g, feasible: true, plan: p }; }
    return { cls, units: m.caps.guard, feasible: false, plan: { ...base, guards: m.caps.guard }, reason: "guard cap" };
  }
  const p = { ...base, drones0: 0 };
  if (test({ ...p, drones0: m.droneMax })) return { cls, units: m.droneMax > 0 ? 1 : 0, feasible: m.droneMax > 0, plan: p };
  return { cls, units: 1, feasible: false, plan: p, reason: "drones cannot hurt it or too slow" };
}
/** Scrap for the first `n` purchases of a class from shared count q0 (towers: the order list; guards: hires; drones: the barracks pad). */
export function costOf(m: LevelModel, wave: Wave, cls: DefenceClass, n: number, q0: number, fit: Fit): number {
  if (n <= 0) return 0;
  if (cls === "tower") { let q = q0, c = 0; for (const pu of towerOrder(m, fit, wave, q0).slice(0, n)) { c += priceAt(m, pu.padId, q); q++; } return c; }
  if (cls === "guard") { if (!m.guardPadId) return Infinity; let q = q0, c = 0; for (let i = 0; i < n; i++, q++) c += priceAt(m, m.guardPadId, q); return c; }
  return m.dronePadId ? priceAt(m, m.dronePadId, q0) : Infinity;
}
