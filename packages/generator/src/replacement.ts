// Calculator C (defend rates plan S5, outpost-ops#520): guard replacement chain, guard count over time, replacement pricing (Q1 options a/b/c) and
// the hire-kill-collect scrap lag. Pure: no sim run inside (the tools in tools/rates-s5-*.ts run the sim for geometry, the lag and the soft check).
// Formula sheet: side-session-notes S5-brief.md. Where the code differs from the sheet the code wins; each case is cited here and in S5-REPORT.md.
//
// Engine facts used (checked in the sim at trunk b00052fb, see S5-REPORT.md section 0 for file:line):
//  - fire: every hostile shoots the NEAREST guard or drone in reach, the commander only when none is (defense.ts pickPerson, :484-497) => one front guard takes it all.
//  - hp carry: under trait bit 16 nothing heals a guard (guards.ts:52-56, :128, :221); a new resident has no hp so it starts full (guards.ts:53 `g.hp ?? hpMax`).
//  - a death sends one settler at once (settler_sent, housing.ts:64/:70); the pad hires the idle resident nearest the pad (pads.ts:101); only the commander admits,
//    hires and collects (housing.ts:94, pads.ts:60, player.ts:202).
//  - every guard hire advances the defence count (pads.ts:123) and the automation count (pads.ts:109); price = base x growth^n floor-stepped (economy.ts:48-63) via the sim's padCost.
//  - a replacement takes the lowest free post of its role (common.ts freePost), not necessarily the dead guard's.
//  - drops per kill: creature 3, raider 4, swarmling 1, warlord 12, boss 36 (enemies.json:2-6); only the commander collects, by walking within 90 u (player.ts:202-209).
import { padCost, TPS, type State } from "@fo/sim";
import { needOf, priceAt, rightOf, runWave, towerOn, towerOrder, waveOf, waveSeq, type Fit, type LevelModel, type Wave } from "./windows.js";

type PadEnt = Parameters<typeof padCost>[2];

// ---------- 1. the chain (S2 section 8, refit on the merged trunk in S5 section 1) ----------
/** All per tick (30/s); parameters from S2 chain.txt header (checked there): commander 155 u/s, pad range 22 u, dwell 15 ticks, 3 ticks per scrap, idle 50 u/s, guard 80 u/s, body gap 12 u. */
export const CHAIN = { cmdUPerTick: 155 / TPS, padRangeU: 22, dwellTicks: 15, ticksPerScrap: 3, idleUPerTick: 50 / TPS, guardUPerTick: 80 / TPS, bodyGapU: 12 } as const;
export type Path = "spare" | "walkupAsap" | "walkupInside" | "gatedAsap" | "gatedInside";
export const PATHS: readonly Path[] = ["spare", "walkupAsap", "walkupInside", "gatedAsap", "gatedInside"];
/** T_pad: ticks until the commander is in pad range, D = straight line from where he stands to the pad centre. */
export const tPad = (distU: number): number => Math.max(0, Math.ceil((distU - CHAIN.padRangeU) / CHAIN.cmdUPerTick));
/** Ticks the pad takes from range to hired: dwell + 3 ticks per scrap after the first. */
export const payTicks = (price: number): number => CHAIN.dwellTicks + CHAIN.ticksPerScrap * Math.max(0, price - 1);
/** T_hire = T_pad + 15 + 3 (price - 1). */
export const tHire = (pad: number, price: number): number => pad + payTicks(price);
/** Ticks to walk `distU` to within one body gap of the post at guard speed. */
export const legTicks = (distU: number): number => Math.max(0, Math.ceil((distU - CHAIN.bodyGapU) / CHAIN.guardUPerTick));
export interface ChainIn {
  padDistU: number; price: number;
  /** death -> the settler is inside the wall, walking at idle speed along the gated route (route length / 50 u/s; the tool measures it with the sim's gatedMove) */
  settlerInsideTicks: number;
  /** death -> admitted: `moved_in` for a walk-up level (1 tick), `recruit_arrived` for a gated level (the commander's next gate visit) */
  admitTicks: number;
  /** gated paths only: death -> the commander is in pad range, when he first walks to the admit spot and then to the pad (S5 gate 1: the gated hire waits for this, not for the straight line to the pad). Default: tPad(padDistU). */
  gatedPadTicks?: number;
  /** asap path: tick of the hire -> at the post (the new guard walks from where the settler stands, at guard speed, through the gate; the tool steps the route) */
  asapLegTicks: (hireTick: number) => number;
  /** inside path: hired just inside the wall -> at the post */
  insideLegTicks: number;
  /** spare idle resident: hired where it stands (inside, nearest the pad) -> at the post */
  spareLegTicks: number;
}
export interface ChainOut { hired: number; operational: number }
/** Death -> hired and death -> operational in ticks, per path. asap = the commander pays the moment the pad takes it (post-fix: the guard then walks in); inside = he waits until the settler is inside the wall (+1 tick to step up). */
export function chainTimes(c: ChainIn): Record<Path, ChainOut> {
  const tp = tPad(c.padDistU), pay = payTicks(c.price);
  const hired = (from: number, atPad: number = tp): number => Math.max(atPad, from) + pay;
  const tpG = c.gatedPadTicks ?? tp;
  const mk = (h: number, leg: number): ChainOut => ({ hired: h, operational: h + leg });
  const asapW = hired(1), asapG = hired(c.admitTicks, tpG), inW = hired(c.settlerInsideTicks + 1), inG = hired(Math.max(c.admitTicks, c.settlerInsideTicks + 1), tpG);
  return { spare: mk(hired(0), c.spareLegTicks), walkupAsap: mk(asapW, c.asapLegTicks(asapW)), walkupInside: mk(inW, c.insideLegTicks), gatedAsap: mk(asapG, c.asapLegTicks(asapG)), gatedInside: mk(inG, c.insideLegTicks) };
}

// ---------- 2. guard lifetime and the hp pool ----------
/** Seconds from the first hit to the hit that fells a guard of `hp` against ONE attacker landing `landed` every `periodS` seconds (first hit at t = 0). Raider on a Level 10 guard: hp 15, landed 2, 1.5 s -> 8 hits, 7 x 1.5 = 10.5 s (S3 handoff:45). */
export const guardLifetimeSec = (hp: number, landed: number, periodS: number): number => (Math.ceil(hp / landed) - 1) * periodS;
/** The same life as continuous damage: the damage dealt before the felling hit. dps x lifetime = this (raider: 14, which is the "about 14" the pre-mortem inferred). */
export const poolHp = (hp: number, landed: number): number => (Math.ceil(hp / landed) - 1) * landed;
/** A guard on a post. `price` is what was paid for it (Q1 option c). */
export interface Guard { hp: number; price: number }
/** Front-to-back drain (pickPerson nearest wins): `dmg` goes to the lowest-index guard first, the overflow to the next. Mutates `posts` (null = empty); returns the post indices that fell, in order. */
export function drain(posts: (Guard | null)[], dmg: number): number[] {
  const fell: number[] = [];
  for (let i = 0; i < posts.length && dmg > 1e-12; i++) {
    const g = posts[i]; if (!g) continue;
    if (dmg >= g.hp - 1e-9) { dmg -= g.hp; posts[i] = null; fell.push(i); } else { g.hp -= dmg; dmg = 0; }
  }
  return fell;
}
/** One attacker's shot on the front guard (pickPerson: the nearest guard takes it; a shot hits one guard and the overkill is lost, unlike `drain`'s overflow).
 * Mutates `posts`; returns the post index that fell, if any. S7 fix D. */
export function hitFront(posts: (Guard | null)[], landed: number): number[] {
  const i = posts.findIndex((p) => p !== null);
  if (i < 0 || !(landed > 0)) return [];
  const g = posts[i]!; g.hp -= landed;
  if (g.hp <= 1e-9) { posts[i] = null; return [i]; }
  return [];
}
/** S7 fix D, per attacker type against the guards (pairing row guard x type, all checked sim rules, no fitted number):
 *  - `period`, `landed`: one shot every 1/shotsPerSec seconds landing shotLanded (lunges are left out, as `guardDps`);
 *  - the first shot is fired the moment a guard is in reach: an attacker's shot timer runs down every tick and is reset only when it fires (defense.ts:248, :266, :552),
 *    so one that walked up with nobody to shoot arrives loaded; a guard's timer runs only while a foe is in its reach (residents.ts:72-75, :219), so it never arrives loaded;
 *  - reach lead: an attacker that outranges the guards (attackerRange > guard reach) fires for (attackerRange - guard reach) / speed before any guard can answer
 *    (`serveDelay`); one the guards outrange is shot at for (guard reach - attackerRange) / speed before it can fire (`fireDelay`).
 *    Measured, Level 10 wave 1 (raiders), guards-first bot, traits 31, 6 seeds: first guard shot at the first raider 0.73 s after it had a guard in reach; this rule says 0.69 s. */
export interface GuardFire { period: number; landed: number; fireDelay: number; serveDelay: number }
export function guardFireOf(m: LevelModel, type: string): GuardFire {
  const a = m.attackers[type], ab = m.pt.rows.find((r) => r.unit === "guard" && r.attacker === a?.id)?.absorbed;
  if (!a || !ab || !ab.targeted || !(ab.shotsPerSec > 0)) return { period: Infinity, landed: 0, fireDelay: 0, serveDelay: 0 };
  const dr = ab.attackerRange - ab.unitRange, v = a.speed > 0 ? a.speed : Infinity;
  return { period: 1 / ab.shotsPerSec, landed: ab.shotLanded, fireDelay: dr < 0 ? -dr / v : 0, serveDelay: dr > 0 ? dr / v : 0 };
}
/** The lowest free post (common.ts freePost: lowest free index of the role, not the dead guard's own). */
export function freePostIdx(posts: (Guard | null)[]): number { const i = posts.findIndex((p) => p === null); return i < 0 ? posts.length : i; }

// ---------- 3. settlers ----------
export interface Settler { /** gated level: waits for the commander at the gate; walk-up: no admission step */ gated?: boolean; created: number; admitted: number; housed: number; inside: number; hired: number; operational: number }
export type SettlerState = "created" | "waitAdmission" | "waitHousing" | "available" | "hired" | "operational";
/** The state of a settler at time t (seconds): created, waiting for admission (gated), waiting for housing, available to hire (housed and idle), hired (walking to the post), operational. */
export function settlerState(s: Settler, t: number): SettlerState | null {
  if (t < s.created) return null;
  if (t >= s.operational) return "operational";
  if (t >= s.hired) return "hired";
  if (t >= s.housed) return "available";
  if (t >= s.admitted) return "waitHousing";
  return s.gated ? "waitAdmission" : "created";
}
export function settlerCounts(ss: Settler[], t: number): Record<SettlerState, number> {
  const c: Record<SettlerState, number> = { created: 0, waitAdmission: 0, waitHousing: 0, available: 0, hired: 0, operational: 0 };
  for (const s of ss) { const k = settlerState(s, t); if (k) c[k]++; }
  return c;
}

// ---------- 4. pricing and the Q1 options ----------
export type Option = { opt: "a" } | { opt: "b"; autoAdv: boolean } | { opt: "c"; qAdv: boolean; autoAdv: boolean };
export const OPTIONS: { key: string; label: string; o: Option; inferred: boolean }[] = [
  { key: "a", label: "(a) keep: every refill advances both counts (the sim's rule today)", o: { opt: "a" }, inferred: false },
  { key: "b-auto", label: "(b) refill does not advance the defence count; automation count advances", o: { opt: "b", autoAdv: true }, inferred: true },
  { key: "b-none", label: "(b) refill advances neither count", o: { opt: "b", autoAdv: false }, inferred: true },
  { key: "c-q-auto", label: "(c) refill costs what the dead guard cost; advances both counts", o: { opt: "c", qAdv: true, autoAdv: true }, inferred: true },
  { key: "c-q", label: "(c) refill costs what the dead guard cost; advances the defence count only", o: { opt: "c", qAdv: true, autoAdv: false }, inferred: true },
  { key: "c-auto", label: "(c) refill costs what the dead guard cost; advances the automation count only", o: { opt: "c", qAdv: false, autoAdv: true }, inferred: true },
  { key: "c-none", label: "(c) refill costs what the dead guard cost; advances neither count", o: { opt: "c", qAdv: false, autoAdv: false }, inferred: true },
];
/** Scrap of a pad at defence count q and automation count a, through the sim's own padCost (medic and hauler prices move with `a`, defence pads with `q`). */
export function padPrice(m: LevelModel, padId: string, q: number, a: number): number {
  return padCost({ defenceBought: q, automation: a } as unknown as State, m.cp, m.cp.entityById[padId] as PadEnt)["res.salvage"] ?? 0;
}
/** Q1 table row (S2 section 5/10): after B defence buys, k refills. `deadFirst`: option (c) with the dead guards bought first (counts 0..k-1; the realistic row: guards are hired first) or last (B-k..B-1). */
export function refillCost(m: LevelModel, B: number, k: number, o: Option, deadFirst = true): { scrap: number; nextTower: number; q: number; a: number } {
  const g = m.guardPadId!, tw = m.towers.find((t) => t.ids[0])?.ids[0] ?? "", dead = (i: number): number => priceAt(m, g, deadFirst ? i : B - k + i);
  let q = B, scrap = 0, a = B;
  for (let i = 0; i < k; i++) {
    if (o.opt === "a") { scrap += priceAt(m, g, q); q++; a++; }
    else if (o.opt === "b") { scrap += priceAt(m, g, q); if (o.autoAdv) a++; }
    else { scrap += dead(i); if (o.qAdv) q++; if (o.autoAdv) a++; }
  }
  return { scrap, nextTower: tw ? priceAt(m, tw, q) : 0, q, a };
}

// ---------- 5. affordability and flags ----------
export type AffordFlag = "afford-ok" | "afford-late";
/** Time to afford vs the time the wave needs the unit: late when bought after `needBy`; shortfall in seconds (0 when ok). Replaces S4's `afford-unchecked`. */
export function affordRow(needBy: number, boughtAt: number): { flag: AffordFlag; shortfall: number } {
  const s = boughtAt - needBy;
  return s > 1e-9 ? { flag: "afford-late", shortfall: s } : { flag: "afford-ok", shortfall: 0 };
}
/** `spiral` (sheet section 4): under (a) the replacements a wave needs plus the build exceed the scrap on hand at its start, where another option would not. */
export const spiralFlag = (needA: number, needOther: number, scrapAtStart: number): boolean => needA > scrapAtStart + 1e-9 && needOther <= scrapAtStart + 1e-9;
/** `commander-busy`: the one actor's trips in a wave (gate visits, pad trips plus dwell and pay, pickups) exceed the time between the first arrival and the breach/last kill. */
export const busyFlag = (tripSeconds: number, windowSeconds: number): boolean => tripSeconds > windowSeconds + 1e-9;

// ---------- 6. the level run (sections 2-5 together) ----------
/** Seconds one pickup trip adds to the commander's day: ONE game-wide value, the pooled median of measured trips (S7 audit row 21; tools/rates-s7-trip.ts logs, rates-s7-trip-analyze.ts counts).
 * Measured: drones_mix and full bots on Levels 10, 15, 21, 3 seeds (18 runs), the commander's position logged every tick. A trip = the delayed picks (pick tick after the drop tick) split at
 * gaps over 5 s, the row 22 definition, so killsPerTrip and this share one trip count: 124 trips. Cost of a trip = seconds from his leaving where he stood until he stops at his next spot,
 * less the straight walk between those two spots, i.e. the extra walking the pickup adds (the walk on to the next task is charged there, by the pad and buy times).
 * Median 1.32 s (p25 0.15, p75 2.79, mean 1.95; by level 1.51 / 1.10 / 2.67, by bot 1.19 / 1.46). Check on the same runs: the model's 1.32 s per 48 kills = 0.0275 s a kill; measured trip
 * seconds / kills = 242 s / 8772 kills = 0.0275 s a kill.
 * Why it is not derived from the level: the walk itself is mechanical (out to within drops.pickupRange 90 u, player.ts pickDrops, at player.speed 155 u/s: out-walk seconds follow
 * (straight distance from where he left to the first drop - 90 u) / 155 at r = 0.99 over the 97 stretches where the bot's task was "collect a drop"), but where he leaves from is not a level
 * distance. 60 of those 97 start at the pad he just paid at: heap-to-gate r = 0.33, and over all 97 the heap's distance from the core r = -0.17 and from the nearest tower pad r = -0.20, so a
 * level-derived estimate (heap from the core: mean error 2.2 s) misses by more than the median does (1.8 s). The 37 that start from his fight spot at the gate do follow the heap's distance
 * from the gate (r = 0.82), but the calculator holds no commander position to say which start applies. The old 2 x 90 / 155 = 1.161 s was an assumed round trip of 90 u. With killsPerTrip 48
 * no commander-busy flag moves anywhere from 1.161 s to 4.64 s (sweep, P3 configs of Levels 10, 15, 21). */
export const PICKUP_TRIP_S = 1.32;
/** S9b: a wave's clear reward in scrap (manifest `waves[i].reward`, content manifest.ts; compiled to CompiledWave.reward); 0 when unset. Income only: the game never counts it for salvage goals or stars. */
export const rewardOf = (m: LevelModel, wi: number): number => Math.max(0, Math.floor((m.cp.manifest.waves as { reward?: number }[])[wi]?.reward ?? 0));
/** Scrap dropped per kill (enemies.json:2-6, checked there). Keys are the short hostile ids of windows.ts. */
export const DROPS: Record<string, number> = { creature: 3, raider_humanoid: 4, swarmling: 1, boss_armoured: 12, boss: 36 };
export interface RunCfg {
  m: LevelModel; fit: Fit; skill: number; option: Option;
  /** guards bought at level start (stand-in: guards first) */ g0: number;
  /** S9d, passed to buildWants: the first wave whose counter build is wanted (default 0), and the guards every guard wave wants at least (default 0). */
  buildFrom?: number; minGuards?: number;
  bank0: number; path: Path; chain: Record<Path, ChainOut>; padDistU: number; settlerInsideTicks: number; admitTicks: number;
  /** kill -> pickup lag in seconds: ONE value for all levels (pooled median of the measured lags, tools/rates-s5-tables.ts incomeRule) */ lagS: number;
  /** share of the drops the commander collects (default 1): the income haircut. One value for all levels; the measured 42-76% never-picked are the last wave's drops (the run ends first), see S5-REPORT.md */ pickShare?: number;
  /** commander pickup trips: seconds per trip and kills collected per trip. The sim takes every drop within 90 u in one tick (player.ts pickDrops), so a trip costs its walk, not its kill count.
   * killsPerTrip default 48: measured (S7 fixed-input audit, S5 raw runs, 45 runs, 227 trips = delayed picks split at gaps over 5 s; kills = picked scrap / scrap per kill;
   * 46-61 for split gaps of 2-10 s). S5's "66 a trip" was scrap per trip, not kills. pickupTripS default PICKUP_TRIP_S: measured (S7 audit row 21), see its comment. */ pickupTripS?: number; killsPerTrip?: number;
  /** also buy the right counter's build (towers, drone bay, guards) from S4's need; false = guards and refills only (the guards_first arm) */ build?: boolean; tailS?: number;
  /** how the attackers' fire lands on the guards (S7 fix D). "shots" (default): each live attacker fires a shot at its arrival (loaded) and then every shot period,
   * on the front guard, which falls at its hp; the guards cannot kill an attacker that outranges them until its reach lead has passed (`guardFireOf`).
   * "continuous": the S5 rule (every live attacker x guardDps x exposure from its arrival, pool hp `poolHp`), kept for the before/after only. */
  fire?: "shots" | "continuous";
  /** when a dead guard is replaced (S7 fix D, the input Doug approved). "atDeath" (default; S5's bots and the guards-first bot): as soon as the settler is ready and
   * the commander is free. "jit" (the S7 stand-ins): just in time, asked so that the replacement reaches its post at the start of the next wave after the death
   * (death to operational = that wave start - death time); a death after the last wave start is not replaced. */
  rehire?: "atDeath" | "jit";
}
export interface Purchase2 { n: number; kind: "guard" | "refill" | "tower" | "drone"; item: string; wave: number; qBefore: number; aBefore: number; price: number; asked: number; bought: number; needBy: number; afford: AffordFlag; shortfall: number }
export interface WaveRun { wave: number; start: number; /** shared defence count at the wave start */ qStart: number; /** scrap collected (arrived after lag and haircut) up to the wave start */ collected: number; gStart: number; gMin: number; gEnd: number; deaths: number[]; refillsHired: number; scrapAtStart: number; spentRefills: number; income: number; kills: number; busyS: number; windowS: number; flags: string[];
  /** #523: the gate pool of the wave's lane at its start (carried: the game never repairs a gate, barriers.ts:38-52) and at its end (0 = broken), from windows.ts runWave on the plan standing at the wave start */ gateStart: number; gateEnd: number;
  /** fit2: the base health at the wave start and end (carried: never restored, defense.ts:536), from the same wave run */ baseStart: number; baseEnd: number }
export interface LevelRun { option: string; waves: WaveRun[]; ledger: Purchase2[]; settlers: Settler[]; gTimeline: { t: number; g: number }[]; kills: { t: number; type: string; wave: number }[];
  /** S9b: wave-clear rewards (manifest `waves[i].reward`), one per rewarded wave that clears inside the run: `t` = the clear (the wave's last kill), `v` = the scrap dropped. Empty when no wave has one. */
  rewards: { t: number; wave: number; v: number }[]; peak: number; spentRefillsTotal: number; buildCostTotal: number; qEnd: number; aEnd: number; nextTower: number; nextMedic: number }
const kpsOf = (m: LevelModel, unit: string, att: string): number => m.pt.rows.find((r) => r.unit === unit && r.attacker === m.attackers[att]?.id)?.killsPerSec ?? 0;

/** Seconds from the wave's spawn to its first attacker being inside the coverage of what stands. Towers: any tower whose range meets the path, whatever lane its pad is
 * tagged with (windows.ts towerOn; defense.ts: a tower shoots the nearest attacker in range). s runs from the gate outward, so an attacker walking in from the spawn
 * first meets a chord at its spawn-side end `hi`: walk = len - hi (S7 audit: the old `lo` was the gate-side end, 0 u on every wave of Levels 10/15/21 against 204-388 u).
 * A tower that reaches only the gate or the walk in meets it at the gate (the whole lane). None: the whole lane at the attacker's speed. */
export function approachS(m: LevelModel, tiers: number[], wave: Wave, att: string): number {
  const a = m.attackers[att]!, ranges = m.inp.towerRange ?? [], lane = m.paths?.[wave.lane]?.len || (m.inp.laneLen[wave.lane] ?? 600);
  let start = lane;
  m.towers.forEach((tp, i) => { const tier = tiers[i] ?? 0; if (tier === 0) return; const g = towerOn(m, tp, wave.lane, ranges[tier - 1] ?? 0); if (g.hi > g.lo) start = Math.min(start, Math.max(0, lane - Math.min(lane, g.hi))); });
  return start / a.speed;
}
const gateArrivalS = (m: LevelModel, wave: Wave, att: string): number => (m.inp.laneLen[wave.lane] ?? 600) / m.attackers[att]!.speed;

export interface Want { kind: "guard" | "tower" | "drone"; item: string; padId: string; wave: number; needBy: number }
/** The build under the right-counter plan, wave by wave (S4's need): towers by prefix of towerOrder for raider waves, the drone bay for swarm waves, guards (beyond the `g0` bought at the start) for warlord waves. */
export function buildWants(m: LevelModel, fit: Fit, skill: number, g0 = 0, o: { buildFrom?: number; minGuards?: number } = {}): { wants: Want[]; guardNeed: number[] } {
  const wants: Want[] = [], guardNeed: number[] = [], tiers = m.towers.map(() => 0); let bay = false, planned = g0, guards = g0;
  const ws = m.cp.manifest.waves as { t: number }[];
  ws.forEach((w0, wi) => {
    const wave = waveOf(m, wi), right = rightOf(wave), t0 = w0.t, head = wave.counts[0]?.[0] ?? "raider_humanoid";
    guardNeed[wi] = 0;
    if (wi < (o.buildFrom ?? 0)) return;
    if (right === "tower") {
      const need = needOf(m, fit, skill, wave, "tower", planned);
      for (const pu of towerOrder(m, fit, wave, planned).slice(0, need.units)) {
        if ((tiers[pu.pad] ?? 0) >= pu.tier) continue;
        tiers[pu.pad] = pu.tier; planned++;
        wants.push({ kind: "tower", item: pu.padId, padId: pu.padId, wave: wi, needBy: t0 + approachS(m, tiers, wave, head) });
      }
    } else if (right === "drone" && m.dronePadId && !bay) {
      if (needOf(m, fit, skill, wave, "drone", planned).feasible) { bay = true; planned++; wants.push({ kind: "drone", item: m.dronePadId, padId: m.dronePadId, wave: wi, needBy: t0 + gateArrivalS(m, wave, head) }); }
    } else if (right === "guard" && m.guardPadId) {
      const need = Math.min(Math.max(needOf(m, fit, skill, wave, "guard", planned).units, o.minGuards ?? 0), m.caps.guard); guardNeed[wi] = need;
      for (; guards < need; guards++) { planned++; wants.push({ kind: "guard", item: m.guardPadId, padId: m.guardPadId, wave: wi, needBy: t0 + gateArrivalS(m, wave, head) }); }
    }
  });
  return { wants, guardNeed };
}

/** One continuous run of the whole level at dt = 0.05 s: every wave's arrivals in one FIFO queue, the plan changing as purchases complete, the guard pool drained front to back
 * with hp kept between waves, each death starting a settler through the chosen path, scrap arriving at kill + lag, and one commander buying one thing at a time
 * (settler hires first, then the build in wave order). Deterministic, no randomness. Assumptions in the open (each repeated in S5-REPORT.md): post order = distance order
 * (lowest index nearest the attackers); every live attacker fires on the guards (S4's `exposure` 1; with `fire` "shots" in discrete shots, see RunCfg.fire);
 * the hire price is paid in full from scrap on hand before the trip. */
export function runLevel(cfg: RunCfg): LevelRun {
  const { m, fit, skill } = cfg, dt = 0.05, ws = m.cp.manifest.waves as { t: number }[], waves = ws.map((_, i) => waveOf(m, i));
  const { wants, guardNeed } = cfg.build === false ? { wants: [] as Want[], guardNeed: ws.map(() => 0) } : buildWants(m, fit, skill, cfg.g0, cfg);
  const gpad = m.guardPadId!, hpFull = m.pt.units.find((u) => u.kind === "guard")?.hp ?? 15, shots = cfg.fire !== "continuous";
  // continuous fire drains a pool (the damage before the felling hit); discrete shots fell a guard at its hp
  const hp0 = shots ? hpFull : poolHp(hpFull, Math.max(1, ...m.pt.rows.filter((r) => r.unit === "guard" && r.absorbed.targeted).map((r) => r.absorbed.shotLanded)));
  const arr: { t: number; type: string; wave: number }[] = [];
  // S8: a rate wave arrives on its schedule, interleaved (waveSeq); other waves in blocks at j * gapTicks (unchanged)
  waves.forEach((w, wi) => { if (w.offsets) { waveSeq(w).seq.forEach((ty, j) => arr.push({ t: ws[wi]!.t + w.offsets![j]! / TPS, type: ty, wave: wi })); return; } let j = 0; for (const [ty, n] of w.counts) for (let i = 0; i < n; i++, j++) arr.push({ t: ws[wi]!.t + (j * w.gapTicks) / TPS, type: ty, wave: wi }); });
  arr.sort((x, y) => x.t - y.t);
  const waveSize = waves.map((_, wi) => arr.filter((x) => x.wave === wi).length);
  const horizon = (ws[ws.length - 1]?.t ?? 0) + (cfg.tailS ?? 240), types = Object.keys(m.attackers);
  const gf: Record<string, GuardFire> = Object.fromEntries(types.map((ty) => [ty, guardFireOf(m, ty)]));
  // discrete fire: the next shot time of each live attacker (arrival + fireDelay, then every period); `alive` = arrived and not killed (rate-0 types stay alive)
  const nextShot: number[] = arr.map((x) => x.t + (gf[x.type]?.fireDelay ?? 0)), alive: number[] = [];
  const posts: (Guard | null)[] = [], tiers = m.towers.map(() => 0), liveBy: Record<string, number> = {};
  const ledger: Purchase2[] = [], settlers: Settler[] = [], gTimeline: { t: number; g: number }[] = [], kills: { t: number; type: string; wave: number }[] = [];
  const income: { t: number; v: number }[] = [], rewards: LevelRun["rewards"] = [], hireQ: { s: Settler; dead: number }[] = [], walking: { t: number; g: Guard }[] = [];
  let bay = false, q = 0, a = 0, got = 0, scrap = cfg.bank0, next = 0, head = 0, prog = 0, incIdx = 0, wcur = -1, busyUntil = 0, nWant = 0, initLeft = cfg.g0, peak = 0;
  let pending = null as { t: number; done: () => void } | null;
  const wr: WaveRun[] = waves.map((_, i) => ({ wave: i, start: ws[i]!.t, qStart: 0, collected: 0, gStart: 0, gMin: 0, gEnd: 0, deaths: [], refillsHired: 0, scrapAtStart: 0, spentRefills: 0, income: 0, kills: 0, busyS: 0, windowS: 0, flags: [], gateStart: 0, gateEnd: 0, baseStart: 0, baseEnd: 0 }));
  const gatePool: Record<string, number> = {}; // #523: one pool per lane, carried from wave to wave (no repair)
  let basePool = m.baseHp; // fit2: one base for the level, never restored (defense.ts:536)
  const live = (): number => posts.filter(Boolean).length, op = cfg.option, leg = cfg.chain[cfg.path].operational - cfg.chain[cfg.path].hired;
  const asap = cfg.path === "walkupAsap" || cfg.path === "gatedAsap";
  const sample = (t: number): void => { const g = live(); if (!gTimeline.length || gTimeline[gTimeline.length - 1]!.g !== g) gTimeline.push({ t, g }); peak = Math.max(peak, g); if (wcur >= 0) wr[wcur]!.gMin = Math.min(wr[wcur]!.gMin, g); };
  const rateNow = (type: string, tw: number, guardsReach = true): number => {
    let r = 0; m.towers.forEach((_, i) => { const tier = tiers[i] ?? 0; if (tier > 0) r += fit.eta.tower * kpsOf(m, `tower.t${tier}`, type); });
    if (guardsReach) r += fit.eta.guard * live() * kpsOf(m, "guard", type);
    if (bay) r += fit.eta.drone * Math.min(m.droneMax, m.droneEveryS > 0 ? Math.floor(tw / m.droneEveryS) : 0) * kpsOf(m, "drone.l2", type);
    return (r + fit.presence * kpsOf(m, "commander", type)) * skill;
  };
  const buy = (t: number, kind: Purchase2["kind"], item: string, price: number, wave: number, needBy: number, done: () => void): void => {
    const bought = t + (tPad(cfg.padDistU) + payTicks(price)) / TPS, af = affordRow(needBy, bought);
    ledger.push({ n: ledger.length + 1, kind, item, wave, qBefore: q, aBefore: a, price, asked: t, bought, needBy, afford: af.flag, shortfall: af.shortfall });
    scrap -= price; busyUntil = bought; pending = { t: bought, done };
  };
  for (let t = 0; t <= horizon; t += dt) {
    while (wcur + 1 < ws.length && ws[wcur + 1]!.t <= t + 1e-9) { if (wcur >= 0) wr[wcur]!.gEnd = live(); wcur++; const w = wr[wcur]!; w.gStart = live(); w.gMin = live(); w.scrapAtStart = scrap; w.qStart = q; w.collected = got;
      // #523: the wave meets its lane's gate as the earlier waves left it; its own pool at the end comes from the wave run on what stands now (towers, guards on posts, the bay)
      const wv = waves[wcur]!, g0 = gatePool[wv.lane] ?? m.gateHp;
      const ow = runWave(bay ? m : { ...m, droneMax: 0 }, fit, skill, { towers: [...tiers], guards: live(), drones0: 0, commander: true }, { ...wv, gate0: g0, base0: basePool });
      w.gateStart = g0; w.gateEnd = ow.gateLeft; gatePool[wv.lane] = w.gateEnd; w.baseStart = basePool; w.baseEnd = ow.baseLeft ?? basePool; if (fit.baseCarry === true) basePool = w.baseEnd;
      if (w.baseEnd <= 0) w.flags.push("base-lost");
      if (g0 <= 0) w.flags.push("gate-open"); }
    while (incIdx < income.length && income[incIdx]!.t <= t) { scrap += income[incIdx]!.v; got += income[incIdx]!.v; if (wcur >= 0) wr[wcur]!.income += income[incIdx]!.v; incIdx++; }
    for (let i = walking.length - 1; i >= 0; i--) if (walking[i]!.t <= t) { const j = freePostIdx(posts); posts[j] = walking[i]!.g; walking.splice(i, 1); sample(t); }
    if (pending && pending.t <= t) { const p = pending; pending = null; p.done(); }
    while (next < arr.length && arr[next]!.t <= t + 1e-9) { liveBy[arr[next]!.type] = (liveBy[arr[next]!.type] ?? 0) + 1; alive.push(next); next++; }
    if (live() > 0 || shots) {
      const price = posts.map((p) => p?.price ?? 0), fell: number[] = [];
      if (shots) {
        // every live attacker fires on its own schedule; with no guard standing the shot goes elsewhere (the commander, the gate) and its timer still resets
        for (const j of alive) { const f = gf[arr[j]!.type]!; while (nextShot[j]! < t + dt - 1e-9) { fell.push(...hitFront(posts, f.landed * fit.exposure)); nextShot[j]! += f.period; } }
      } else {
        let dps = 0; for (const ty of types) dps += (liveBy[ty] ?? 0) * (m.guardDps[ty] ?? 0) * fit.exposure;
        fell.push(...drain(posts, dps * dt));
      }
      for (const i of fell) {
        const w = wr[Math.max(0, wcur)]!; w.deaths.push(t); sample(t);
        const s: Settler = { gated: cfg.path.startsWith("gated"), created: t, admitted: t + cfg.admitTicks / TPS, housed: t + cfg.admitTicks / TPS, inside: t + cfg.settlerInsideTicks / TPS, hired: Infinity, operational: Infinity };
        settlers.push(s); hireQ.push({ s, dead: price[i]! });
      }
    }
    let left = dt;
    while (left > 1e-12 && head < next) {
      const x = arr[head]!, tw = t - ws[x.wave]!.t, r0 = rateNow(x.type, tw);
      if (r0 <= 0) { head++; continue; }                                 // nothing the plan owns can hurt it: it stays alive (as windows.ts runWave)
      // reach lead (shots rule): the guards cannot answer until it has walked the range difference; the rest of the plan can. Nobody else: it waits.
      const r = shots && t < x.t + gf[x.type]!.serveDelay - 1e-9 ? rateNow(x.type, tw, false) : r0;
      if (r <= 0) break;
      const need = (1 - prog) / r;
      if (need > left) { prog += r * left; left = 0; break; }
      left -= need; prog = 0; alive.splice(alive.indexOf(head), 1); head++; liveBy[x.type]!--; kills.push({ t: t + dt - left, type: x.type, wave: x.wave }); wr[x.wave]!.kills++;
      income.push({ t: t + dt - left + cfg.lagS, v: (DROPS[x.type] ?? 0) * (cfg.pickShare ?? 1) });
      // S9b: the game drops the wave's reward the tick its last attacker dies (defense.ts dropReward after wave_cleared) as the same pickups as kill drops (salvage drop records,
      // picked by pickDrops), so it arrives the same way: clear + lagS, x pickShare. A wave never cleared (something alive at the end) pays nothing, as in the game.
      const rw = rewardOf(m, x.wave);
      if (rw > 0 && wr[x.wave]!.kills === waveSize[x.wave]) { const tc = t + dt - left; rewards.push({ t: tc, wave: x.wave, v: rw }); income.push({ t: tc + cfg.lagS, v: rw * (cfg.pickShare ?? 1) }); }
    }
    if (t >= busyUntil && !pending) {
      // jit: ask at (next wave start after the death) - (trip + pay + leg), so the replacement is on its post at that start; none after the last wave start
      const jitAsk = (x: { s: Settler; dead: number }): number => {
        if (cfg.rehire !== "jit") return -Infinity;
        const W = ws.find((w) => w.t > x.s.created + 1e-9)?.t ?? Infinity, pr = op.opt === "c" ? x.dead : priceAt(m, gpad, q);
        return W - (tPad(cfg.padDistU) + payTicks(pr) + leg) / TPS;
      };
      const wi = Math.max(0, wcur), h = hireQ.find((x) => (asap ? x.s.admitted + 1 / TPS : x.s.inside + 1 / TPS) <= t && jitAsk(x) <= t + 1e-9);
      if (h) {
        const pr = op.opt === "c" ? h.dead : priceAt(m, gpad, q);
        if (scrap >= pr) {
          hireQ.splice(hireQ.indexOf(h), 1);
          buy(t, "refill", gpad, pr, wi, h.s.created + 0, () => {
            h.s.hired = t + (tPad(cfg.padDistU) + payTicks(pr)) / TPS; h.s.operational = h.s.hired + leg / TPS; wr[wi]!.refillsHired++; wr[wi]!.spentRefills += pr;
            if (op.opt === "a" || (op.opt === "c" && op.qAdv)) q++; if (op.opt === "a" || op.autoAdv) a++;
            walking.push({ t: h.s.operational, g: { hp: hp0, price: pr } });
          });
        }
      } else if (initLeft > 0) {
        const pr = priceAt(m, gpad, q);
        if (scrap >= pr) buy(t, "guard", gpad, pr, 0, ws[0]!.t, () => { initLeft--; q++; a++; walking.push({ t, g: { hp: hp0, price: pr } }); });
      } else if (nWant < wants.length) {
        const w = wants[nWant]!, pr = priceAt(m, w.padId, q);
        if (scrap >= pr) { nWant++; buy(t, w.kind, w.item, pr, w.wave, w.needBy, () => { q++; if (w.kind !== "drone") a++; if (w.kind === "guard") walking.push({ t, g: { hp: hp0, price: pr } }); else if (w.kind === "drone") bay = true; else { const k = m.towers.findIndex((tp) => tp.ids.includes(w.padId)); tiers[k] = (tiers[k] ?? 0) + 1; } }); }
      }
    }
  }
  wr[Math.max(0, wcur)]!.gEnd = live();
  // wave summaries: refills spent by asked-in-wave, busy seconds, flags
  const tripS = cfg.pickupTripS ?? PICKUP_TRIP_S, perTrip = cfg.killsPerTrip ?? 48;
  wr.forEach((w, i) => {
    const end = ws[i + 1]?.t ?? horizon, mine = ledger.filter((p) => p.asked >= w.start && p.asked < end), ks = kills.filter((k) => k.wave === i);
    w.windowS = Math.max(0, (ks.length ? Math.max(...ks.map((k) => k.t)) : w.start) - w.start);
    w.busyS = mine.reduce((s, p) => s + (p.bought - p.asked), 0) + Math.ceil(ks.length / perTrip) * tripS + (cfg.path.startsWith("gated") ? w.deaths.length * 2 * (cfg.padDistU / (155)) : 0);
    if (w.deaths.length) w.flags.push("deaths");
    if (busyFlag(w.busyS, w.windowS)) w.flags.push("commander-busy");
    if (ledger.some((p) => p.wave === i && p.kind !== "refill" && p.afford === "afford-late")) w.flags.push("afford-late");
    if (i > 0 && wr[i - 1]!.gStart > w.gStart && guardNeed[i]! >= (guardNeed[i - 1] ?? 0)) w.flags.push("shrinks");
  });
  const medic = m.cp.entityById["medic_hire"] ? padPrice(m, "medic_hire", q, a) : 0, tw = m.towers.find((t) => t.ids[0])?.ids[0];
  return { option: JSON.stringify(op), waves: wr, ledger, settlers, gTimeline, kills, rewards, peak, spentRefillsTotal: ledger.filter((p) => p.kind === "refill").reduce((s, p) => s + p.price, 0),
    buildCostTotal: ledger.filter((p) => p.kind !== "refill").reduce((s, p) => s + p.price, 0), qEnd: q, aEnd: a, nextTower: tw ? priceAt(m, tw, q) : 0, nextMedic: medic };
}

// ---------- 7. afford flags for the S4 tower windows (replaces S4's `afford-unchecked`) ----------
/** Scrap on hand at time t, rebuilt from a finished run: bank + income that has arrived (kill + lag, x haircut) - every purchase asked by t, except those `skip` names (the counterfactual "this wave's build had not been bought yet"). */
export function scrapAt(run: LevelRun, cfg: Pick<RunCfg, "bank0" | "lagS" | "pickShare">, t: number, skip: (p: Purchase2) => boolean = () => false): number {
  let s = cfg.bank0;
  for (const k of run.kills) if (k.t + cfg.lagS <= t + 1e-9) s += (DROPS[k.type] ?? 0) * (cfg.pickShare ?? 1);
  for (const r of run.rewards ?? []) if (r.t + cfg.lagS <= t + 1e-9) s += r.v * (cfg.pickShare ?? 1);
  for (const p of run.ledger) if (p.asked <= t + 1e-9 && !skip(p)) s -= p.price;
  return s;
}
/** The first time `budget(t)` covers `cost` (scan over the moments income arrives or a purchase is asked); Infinity when it never does inside the run. */
export function timeToCover(run: LevelRun, cfg: Pick<RunCfg, "bank0" | "lagS" | "pickShare">, skip: (p: Purchase2) => boolean, cost: number, from = 0): number {
  const ts = [from, ...run.kills.map((k) => k.t + cfg.lagS), ...(run.rewards ?? []).map((r) => r.t + cfg.lagS), ...run.ledger.map((p) => p.asked)].filter((t) => t >= from).sort((x, y) => x - y);
  for (const t of ts) if (scrapAt(run, cfg, t, skip) >= cost - 1e-9) return t;
  return Infinity;
}
/** Afford check of one wave's tower build: `steps` further tower steps (price at the shared count the wave's own purchases start from), all bought one trip each (runLevel's one-leg-per-purchase assumption), against the wave's `needBy`.
 * Budget = scrap if no build want of this wave or a later one had been bought (refills and earlier waves' build stay spent). Returns the bought-at time and the shortfall in seconds (Infinity: never inside the run). */
export function affordSteps(m: LevelModel, run: LevelRun, cfg: RunCfg, wi: number, order: { padId: string }[], have: number, steps: number, q0: number, needBy: number): { flag: AffordFlag; shortfall: number; boughtAt: number; cost: number } {
  if (steps <= 0) return { flag: "afford-ok", shortfall: 0, boughtAt: 0, cost: 0 };
  let cost = 0, pay = 0;
  for (let j = 0; j < steps; j++) { const pr = priceAt(m, order[have + j]?.padId ?? order[order.length - 1]!.padId, q0 + j); cost += pr; pay += (tPad(cfg.padDistU) + payTicks(pr)) / TPS; }
  const t = timeToCover(run, cfg, (p) => p.kind !== "refill" && p.kind !== "guard" && p.wave >= wi, cost), boughtAt = t + pay, af = affordRow(needBy, boughtAt);
  return { flag: af.flag, shortfall: af.shortfall, boughtAt, cost };
}
