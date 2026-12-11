// Calculator B (defend rates plan S4, outpost-ops#519): wave arrival-rate windows. Pure and game-wide: a function of the compiled level, the unit
// pairing table (pairing.ts, S3) and the geometry `defendInput` reads. No sim run, no per-level numbers; the one fitted value per class is `eta`.
// Formula sheet: side-session-notes S4-brief.md (sections 0-6). Where the code differs from the sheet the code wins; each case is cited below.
//
// Engine facts used (each checked in the sim, trunk 68130b18; see S4-REPORT.md):
//  - spawn: one entry per `gapTicks` = max(1, round(gap*30)) ticks (fixed.ts:20, compile.ts:574, defense.ts:213) => at most 30/s on schedule;
//    a stalled queue catches up several per tick (defense.ts:231, a while loop).
//  - live cap: LIVE_HOSTILE_BUDGET 200 (defense.ts:199); a spawn WAITS in the queue (stall, not drop) while 200 hostiles are alive (defense.ts:231).
//  - order: a wave spawns in BLOCKS by type, in manifest key order (compile.ts:571-572), not interleaved.
//  - S8 rate waves (`rate`/`ramp`/`rampFrom`): spawn ticks from the sim's waveSpawnTicks, types in interleaveTypes order (compile.ts, schedule.ts); a
//    stall at the live cap shifts the rest instead of bursting (defense.ts `waves.shift`). `Wave.offsets`/`Wave.order` carry them; other waves are unchanged.
//  - unit caps: drones alive + docked < structures.json struct.barracks.troops.max (40), one per everyTicks (18) only while a wave is active
//    (defense.ts:389-393); guards need an idle resident (pads.ts:68, common.ts:157); towers: the level's tower pads, three tiers each.
import { interleaveTypes, LIVE_HOSTILE_BUDGET, padCost, TPS, waveSpawnTicks, type Compiled, type State } from "@fo/sim";
import { DEFEND_FIT, type DefendInput } from "./defendModel.js";
import { type PairingTable } from "./pairing.js";
import { guardFireOf, hitFront, type Guard, type GuardFire } from "./replacement.js";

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
export interface Fit { eta: Record<DefenceClass, number>; presence: number; margin: number; /** multiplier on the fire that lands on guards; 1 = the rule (with `decoys` the rule splits the fire, S7 fix B) */ exposure: number;
  /** S7 fix B (outpost-ops#522): split the attackers' fire by the sim's target rule (guards and drones in reach, else the commander, else the base or gate) so a unit that draws
   * fire slows the gate break and the base damage. On by default since S7 drones step 4 (21-claim tally: 11 hits on vs 7 off, `S7-fix/RESCORE-21.md`). false = the S4/S5 model (every shot at the gate or base; guards take every live attacker's fire), kept to reproduce old rows. */
  decoys?: boolean;
  /** S7 fit step 2 (outpost-ops#523, decoys path): a tower fires at its full pairing rate while an attacker it can hurt is inside its own reach (on its road chord, standing at the
   * gate it covers, or past the gate when it reaches the walk in), and not at all otherwise, in place of eta.tower on every built tower. Checked rules: hitscan, the shot clock
   * waits loaded with no target (defense.ts:336-346), and the pairing rate is TPS / (ceil(hp / landed) x period) (pairing.ts:303-314), so idle time out of range is the only
   * loss and a crowd along the path removes it. Unset or false = eta.tower on every tower (the S7 model); only `true` turns it on. */
  towerDuty?: boolean;
  /** fit2 step 2: carry the base health across waves (`baseChain`, runLevel), the game's rule (never restored, defense.ts:536). Default off: with it on, 14 P4 cells
   * fall to 0, likely because P4's fixed-plan chain lets earlier waves on other lanes leak into the shared base (inferred, not yet checked; S7-fix/FIT-REPORT.md fit2). */
  baseCarry?: boolean;
  /** fit5 (outpost-ops#523, decoys path with towerDuty): the sortie front. Sortie guards march out to the nearest attacker and stop at the leash line (guards.ts:186
   * leashLine: the farthest tower pad past the wall, built or not; residents.ts:224-236), so while one stands the column of a type it can hurt dies at the leash plus
   * that type's shot range, and a tower whose road chord ends inside that front has nothing of that type in reach (checked on Level 10 good wave 3: the inner tier-2
   * tower fired 0 shots before 19 s, guard deaths 3 = sim; FIT-REPORT fit5b item 2). Unset or false = off. */
  sortieFront?: boolean }
export const defaultFit = (): Fit => ({ eta: { tower: DEFEND_FIT.eta, guard: DEFEND_FIT.eta, drone: DEFEND_FIT.eta }, presence: DEFEND_FIT.presence, margin: DEFAULT_MARGIN, exposure: 1, decoys: true, towerDuty: true }); // towerDuty on (fit2 step 1): with the bot's own builds the busy mask gives the sim's crowd kill rates within 6% (L15w1, L10w1, L010w2, L021w2; S7-fix/FIT-REPORT.md)

// ---------- B1/B2 closed forms (sections 1-2) ----------
/** Spawn window of one wave in seconds: (N-1) * gapTicks / 30; a rate wave (S8, `offsets` = its spawn ticks): the last offset / 30. */
export const spawnWindow = (n: number, gapTicks: number, offsets?: number[]): number => (offsets ? (offsets[n - 1] ?? 0) / TPS : ((n - 1) * gapTicks) / TPS);
/** Required kill rate (kills/s) so the last attacker is dead within the dwell D: max(N / (Ts + D), 1 / D). */
export const kReq = (n: number, gapTicks: number, dwell: number, offsets?: number[]): number => Math.max(n / (spawnWindow(n, gapTicks, offsets) + dwell), 1 / dwell);
/** Union length of intervals [lo, hi] clipped to [0, cap]. */
export function unionLength(iv: [number, number][], cap = Infinity): number {
  const s = iv.map(([a, b]) => [Math.max(0, a), Math.min(cap, b)] as [number, number]).filter(([a, b]) => b > a).sort((p, q) => p[0] - q[0]);
  let len = 0, hi = -Infinity;
  for (const [a, b] of s) { if (b > hi) { len += b - Math.max(a, hi); hi = b; } }
  return len;
}

// ---------- level model ----------
export interface Att { id: string; hp: number; speed: number; /** damage per second at the gate and base (shots; inferred: shot damage / interval x barrierDamage) */ dps: number }
export interface TowerPad { idx: number; lane: string; s0: number; d: number; gate: number; ids: string[]; waveReq: number; /** where the tower stands (the pad's site), for its reach on any lane */ at?: [number, number] }
export interface LevelModel {
  level: string; traits: number; cp: Compiled; pt: PairingTable; inp: DefendInput;
  attackers: Record<string, Att>;
  towers: TowerPad[];
  guardReach: number; /** commander ranged reach in world units (cp.player.rangedRange is fixed-point thousandths) */ commanderReach: number; guardPadId: string | null; dronePadId: string | null;
  baseHp: number; gateHp: number; gateHitters: number;
  /** unit caps U_d: towers = pad steps (pads x 3), guards = idle residents, drones = barracks max */
  caps: Record<DefenceClass, number>;
  droneEveryS: number; droneMax: number;
  /** guard exposure (B3): damage that fells one guard (bit 16 on: its hp, death; off: hp down to downPct, "down"), and the damage per second each
   * attacker type lands on a guard in reach (shots: landed x shots/s; pairing absorbed, inferred that every live attacker in the zone shoots the guards) */
  guardFallHp: number; guardDps: Record<string, number>;
  /** bit 16 off and a medic or med bay on the level: a guard that reaches downPct goes DOWN, draws fire without dying (guards.ts hitGuard: a guard lying where it fell cannot be killed by fire) and is back after guardHealS; 0 = no heal (it dies) */
  guardHealS: number;
  /** S7 fix B decoy inputs (checked rules): damage per second each attacker type lands on a person it shoots (shots only, as guardDps: pairing absorbed shotLanded x shotsPerSec;
   * people take shot damage whole), the commander's hp and stun after he falls (legacy: player.hp, player.downTicks; he is not targeted while stunned, defense.ts:494, and keeps
   * fighting, player.ts:169 stops only on the medic-mode `down`), and a drone's hp (barracks troops.hp; it dies at 0, a new one trains every droneEveryS while fewer than droneMax) */
  peopleDps: Record<string, number>; cmdHp: number; cmdDownS: number; cmdFightsDown: boolean; droneHp: number;
  /** fix B geometry (read from the level): each lane's gate to the core, the drones' home (barracks) to the core and to each lane's gate, and the base range
   * (attackers shoot the base from within it). Fourth session (reach): idle drones ring their home at up to `ring` (defense.ts:423 ringPoint radii 2 and 1.5
   * postOffset), attackers at a gate stand `stand` outside it (defense.ts:145, barrierStop), guards stand `postOffset` inside the wall (barriers.ts:292) and,
   * with `sortie`, march out to the nearest attacker they can hurt and follow it inside the wall (residents.ts:224-236). */
  geo: { gateCore: Record<string, number>; barracksCore: number; barracksGate: Record<string, number>; baseRange: number; ring: number; stand: number; postOffset: number; sortie: boolean;
    /** world positions (S7 drones step 2): the core, each lane's gate midpoint, the drones' home (the barracks nearest the core), and the ring's y radius (1.5 postOffset;
     * x radius = `ring`, 2 postOffset: common.ts ringPoint, defense.ts:423) */
    coreAt?: [number, number] | null; gateAt?: Record<string, [number, number]>; homeAt?: [number, number] | null; ringY?: number };
  /** Each lane's path (checked rules): a wave comes down a straight lane to its gate, spread laneHalfWidth either way (defense.ts:18-27; `u` points out from the gate,
   * `len` = laneLen, lanes keyed as defendInput's), stands at the gate, and once in heads straight for the core (defense.ts:100-101). Read by `towerOn`. */
  paths: Record<string, { gate: [number, number]; u: [number, number]; len: number }>; core: [number, number] | null; laneHalf: number;
}
/** Fix B geometry from the manifest: gate midpoints of the wall ring (side by direction from the core, as defendModel's lanes), the drones' home to the core and the gates, the base range.
 * The drones' home is the barracks building their pad trains from: a pad with a `target` (an upgrade pad) stands apart from it (Level 10: the upgrade pad is 157 from
 * the core, the barracks 92; drones idle round the barracks, defense.ts:423), and a build pad's structure stands at the pad. */
function geoOf(cp: Compiled, barracksPads: string[]): LevelModel["geo"] {
  type E = { id?: string; type?: string; at?: number[]; site?: number[]; points?: number[][]; gates?: number[]; target?: string };
  const ents = cp.manifest.entities as unknown as E[];
  const core = ents.find((e) => e.id === "core")?.at, ring = ents.find((e) => Array.isArray(e.gates)), gateCore: Record<string, number> = {}, gateAt: Record<string, [number, number]> = {};
  if (core && ring?.points) for (const gi of ring.gates!) {
    const a: number[] = ring.points[gi]!, b: number[] = ring.points[(gi + 1) % ring.points.length]!, mx: number = (a[0]! + b[0]!) / 2, my: number = (a[1]! + b[1]!) / 2, x = mx - core[0]!, y = my - core[1]!;
    const side = Math.abs(y) >= Math.abs(x) ? (y < 0 ? "n" : "s") : x < 0 ? "w" : "e";
    gateCore[side] = Math.hypot(x, y); gateAt[side] = [mx, my];
  }
  const homes: number[][] = [];
  for (const e of ents) if (e.type && cp.structures[e.type]?.troops && e.at) homes.push(e.at);
  for (const id of barracksPads) {
    const e = cp.entityById[id] as unknown as E | undefined, t = e?.target ? (cp.entityById[e.target] as unknown as E | undefined) : e, at = t?.at ?? t?.site;
    if (at) homes.push(at);
  }
  const near = (p: number[] | undefined): number => (p ? Math.min(Infinity, ...homes.map((h) => Math.hypot(h[0]! - p[0]!, h[1]! - p[1]!))) : Infinity);
  const PO = cp.defense.postOffset / 1000;
  let homeAt: [number, number] | null = null, hd = Infinity;
  if (core) for (const h of homes) { const d = Math.hypot(h[0]! - core[0]!, h[1]! - core[1]!); if (d < hd) { hd = d; homeAt = [h[0]!, h[1]!]; } }
  return { gateCore, barracksCore: near(core), barracksGate: Object.fromEntries(Object.entries(gateAt).map(([s, g]) => [s, near(g)])), baseRange: cp.defense.baseRange / 1000,
    ring: 2 * PO, stand: cp.defense.barrierStop / 1000, postOffset: PO, sortie: Object.values(cp.roles).some((r) => r.behavior === "guard" && r.hp > 0 && r.sortie),
    coreAt: core ? [core[0]!, core[1]!] : null, gateAt, homeAt, ringY: 1.5 * PO };
}
/** Lane paths from the manifest, keyed and measured as defendInput's laneLen and towerGeo (gate midpoints of the wall ring, side by the map centre). */
function pathsOf(cp: Compiled, inp: DefendInput): Pick<LevelModel, "paths" | "core" | "laneHalf"> {
  type E = { type?: string; at?: number[]; points?: number[][]; gates?: number[] };
  const ents = cp.manifest.entities as unknown as E[], mp = (cp.manifest as unknown as { map?: { w?: number; h?: number } }).map;
  const W = Number(mp?.w ?? 1200), H = Number(mp?.h ?? 1600), ring = ents.find((e) => e.type === "barrier.line"), c = ents.find((e) => e.type === "sink.core")?.at;
  const OUT: Record<string, [number, number]> = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] }, paths: LevelModel["paths"] = {};
  if (ring?.points) for (const gi of ring.gates ?? []) {
    const a: number[] = ring.points[gi]!, b: number[] = ring.points[(gi + 1) % ring.points.length]!, x: number = (a[0]! + b[0]!) / 2, y: number = (a[1]! + b[1]!) / 2;
    const side = Math.abs(y - H / 2) >= Math.abs(x - W / 2) ? (y < H / 2 ? "n" : "s") : x < W / 2 ? "w" : "e";
    paths[side] = { gate: [x, y], u: OUT[side]!, len: inp.laneLen[side] ?? 0 };
  }
  return { paths, core: c ? [c[0]!, c[1]!] : null, laneHalf: cp.defense.laneHalfWidth / 1000 };
}
const segDist = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
  const vx = bx - ax, vy = by - ay, L2 = vx * vx + vy * vy, t = L2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / L2)) : 0;
  return Math.hypot(px - ax - t * vx, py - ay - t * vy);
};
/** Where a tower of range r meets a wave's path, whatever lane its pad is tagged with (checked rule, defense.ts:341: a tower shoots the nearest attacker within its
 * range). [lo, hi]: the chord of the lane's centreline within range (s from the gate outward, as towerGeo; empty when lo >= hi); gate: the gate is within range;
 * reach: some part of the path is: the lane band (centreline +- laneHalfWidth, out to the spawn line), the gate, or the walk in from the gate to the core.
 * No level geometry for the lane (no wall ring or no pad site): the pad's own towerGeo on its own lane, and no reach elsewhere. */
export function towerOn(m: LevelModel, tp: TowerPad, lane: string, r: number, band = false): { lo: number; hi: number; gate: boolean; reach: boolean; /** reaches the walk in from the gate to the core */ inner?: boolean } {
  const P = m.paths?.[lane];
  let s0: number, d: number, gd: number, inner = Infinity, len = m.inp.laneLen[lane] ?? 600;
  if (P && tp.at) {
    const vx = tp.at[0] - P.gate[0], vy = tp.at[1] - P.gate[1];
    s0 = vx * P.u[0] + vy * P.u[1]; d = Math.hypot(vx - s0 * P.u[0], vy - s0 * P.u[1]); gd = Math.hypot(vx, vy); len = P.len || len;
    if (m.core) inner = segDist(tp.at[0], tp.at[1], P.gate[0], P.gate[1], m.core[0], m.core[1]);
  } else if (tp.lane === lane) { s0 = tp.s0; d = tp.d; gd = tp.gate; } else return { lo: 0, hi: 0, gate: false, reach: false };
  const de = band ? Math.max(0, d - (m.laneHalf ?? 0)) : d, h2 = r * r - de * de, h = h2 > 0 ? Math.sqrt(h2) : 0, gate = gd < r;
  const inBand = Math.hypot(s0 - Math.max(0, Math.min(len, s0)), Math.max(0, d - (m.laneHalf ?? 0))) < r;
  return { lo: h2 > 0 ? s0 - h : 0, hi: h2 > 0 ? s0 + h : 0, gate, reach: inBand || gate || inner < r, inner: inner < r };
}
const REACH = new WeakMap<LevelModel, Map<string, boolean>>();
/** towerOn(...).reach, cached per level model, pad, lane and range. */
export function towerReaches(m: LevelModel, tp: TowerPad, lane: string, r: number): boolean {
  let c = REACH.get(m); if (!c) REACH.set(m, (c = new Map()));
  const k = `${tp.idx}|${lane}|${r}`; let v = c.get(k);
  if (v === undefined) c.set(k, (v = towerOn(m, tp, lane, r).reach));
  return v;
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
    if ((b.tier ?? 1) === 1) { const e = cp.entityById[b.id] as unknown as { site?: number[]; at?: number[] } | undefined, at = e?.site ?? e?.at; if (at) tp.at = [at[0]!, at[1]!]; }
    tp.ids[(b.tier ?? 1) - 1] = b.id;
    if ((b.tier ?? 1) === 1) tp.waveReq = b.wave;
  });
  const gu = pt.units.find((u) => u.kind === "guard"), dr = pt.units.find((u) => u.kind === "drone");
  const guardReach = gu?.hits[0]?.range ?? 75;
  const guardHp = gu?.hp ?? 15, bit16 = (pt.traits & 16) !== 0;
  const guardDps: Record<string, number> = {};
  for (const r of pt.rows) if (r.unit === "guard") guardDps[short(r.attacker)] = r.absorbed.targeted ? r.absorbed.shotLanded * r.absorbed.shotsPerSec : 0;
  const peopleDps: Record<string, number> = {};
  for (const r of pt.rows) if (r.unit === "commander") peopleDps[short(r.attacker)] = r.absorbed.shotLanded * r.absorbed.shotsPerSec;
  const tw = towers.filter(Boolean);
  return { level, traits: pt.traits, cp, pt, inp, attackers, towers: tw, guardReach, commanderReach: cp.player.rangedRange / 1000, guardPadId: gu?.pads[0]?.padId ?? null, dronePadId: dr?.pads[dr.pads.length - 1]?.padId ?? null,
    baseHp: inp.baseHp, gateHp: inp.gateHp, gateHitters: inp.gateHitters ?? 2,
    caps: { tower: tw.length * 3, guard: inp.colonists ?? DEFEND_FIT.guardsMax, drone: inp.drone?.max ?? 0 }, droneEveryS: inp.drone?.every ?? 0.6, droneMax: inp.drone?.max ?? 0,
    // S7 fix C: bit 16 off = down-and-heal: a downed guard draws fire and cannot be killed by it (guards.ts hitGuard), and is back after the fall plus the medic's heal, or
    // with no medic the commander's revive (#92, guards.ts commanderRevive: no medic needed; inferred that he stands within reviveRange at the gate). Bit 16 on: death, no heal.
    guardHealS: !bit16 ? (cp.guards.fallTicks + (healable(cp) ? cp.roles["role.medic"]?.healTicks ?? 0 : cp.guards.reviveTicks ?? 0)) / TPS : 0,
    guardFallHp: bit16 ? guardHp : Math.max(1, guardHp * (1 - cp.guards.downPct / 100)), guardDps,
    peopleDps, cmdHp: cp.player.hp, cmdDownS: cp.player.downTicks / TPS, cmdFightsDown: cp.player.mode === "legacy", droneHp: dr?.hp ?? 0, geo: geoOf(cp, (dr?.pads ?? []).map((q) => q.padId).filter((id): id is string => !!id)), ...pathsOf(cp, inp) };
}
/** Pad scrap at shared defence count q, through the sim's own padCost (as pairing.ts priceAt). */
export function priceAt(m: LevelModel, padId: string, q: number): number {
  return padCost({ defenceBought: q, automation: 0 } as unknown as State, m.cp, m.cp.entityById[padId] as PadEnt)["res.salvage"] ?? 0;
}
const kps = (m: LevelModel, unit: string, att: string): number => m.pt.rows.find((r) => r.unit === unit && r.attacker === m.attackers[att]?.id)?.killsPerSec ?? 0;

// ---------- a wave and a defence plan ----------
export interface Wave { /** counts in manifest (spawn block) order */ counts: [string, number][]; gapTicks: number; lane: string; shape?: string; index: number;
  /** outpost-ops#523: the gate pool of the wave's lane at the wave start, carried from the earlier waves (`gateChain`); unset = whole (gateHp); 0 = broken. The game never
   * repairs a gate: damage stays and a broken gate stays broken for the rest of the level (barriers.ts:38-52, breakSection; stepBarrierBuild skips `broken`; the only
   * hp reset is buildSection, barriers.ts:16-17). */ gate0?: number | undefined;
  /** fit2: the base health at the wave start, carried from the earlier waves (`baseChain`); unset = whole (baseHp). The game never restores it: the only write is
   * hitBase, a decrement (defense.ts:536). */ base0?: number | undefined;
  /** diagnostics (decoys path): return `Outcome.trace` with each kill time and each tower's busy seconds (fit.towerDuty) */ trace?: boolean;
  /** S8 rate wave: spawn j's tick offset from the wave start (the sim's waveSpawnTicks), one per spawn; unset = j * gapTicks. */ offsets?: number[];
  /** S8 rate wave: the spawn order of the types (interleaveTypes on `counts`); unset = blocks in `counts` order. */ order?: string[] }
type ManifestWave = { counts: Record<string, number>; gap?: number; rate?: number; ramp?: number; rampFrom?: number; side?: string | string[]; shape?: string };
/** S8: a manifest wave's peak arrival rate in spawns per second (`rate`, else 30 / gapTicks of its gap). */
export const waveRate = (m: LevelModel, index: number): number => { const w = (m.cp.manifest.waves as ManifestWave[])[index]!; return w.rate ?? TPS / Math.max(1, Math.round((w.gap ?? 1.1) * TPS)); };
/** `pin`: types whose count stays at the manifest value when the rest scale (the exp-guards warlord arm pinned the 3 warlords and scaled the creatures).
 * A rate wave (S8) keeps its ramp; `gapTicks` given (a scan row) sets its peak rate to 30 / gapTicks, so the scan reads `rate` directly (row 1 = rate 30, the spawn cap). */
export function waveOf(m: LevelModel, index: number, scale = 1, gapTicks?: number, pin: string[] = []): Wave {
  const w = (m.cp.manifest.waves as ManifestWave[])[index]!;
  const side = Array.isArray(w.side) ? w.side[0]! : w.side ?? "n";
  const counts = Object.entries(w.counts).map(([k, n]) => [short(k), pin.includes(short(k)) ? n : Math.max(0, Math.round(n * scale))] as [string, number]);
  if (w.rate === undefined) return { counts, gapTicks: gapTicks ?? Math.max(1, Math.round((w.gap ?? 1.1) * TPS)), lane: side, ...(w.shape !== undefined ? { shape: w.shape } : {}), index };
  const rate = gapTicks !== undefined ? TPS / gapTicks : w.rate, order = interleaveTypes(Object.fromEntries(counts));
  const offsets = waveSpawnTicks({ n: order.length, gapTicks: 0, rate, ramp: w.ramp, rampFrom: w.rampFrom });
  return { counts, gapTicks: gapTicks ?? Math.max(1, Math.round(TPS / w.rate)), lane: side, ...(w.shape !== undefined ? { shape: w.shape } : {}), index, offsets, order };
}
/** The spawn sequence of a wave (types, in spawn order) and spawn j's time from the wave start in seconds: the schedule the game plays (S8). */
export function waveSeq(wave: Wave): { seq: string[]; at: (j: number) => number; spanS: number } {
  const gap = wave.gapTicks / TPS;
  if (!wave.offsets) {
    const seq: string[] = []; for (const [t, n] of wave.counts) for (let i = 0; i < n; i++) seq.push(t);
    return { seq, at: (j) => j * gap, spanS: (seq.length - 1) * gap };
  }
  const seq = wave.order ?? [], offs = wave.offsets;
  // a caller that edits `counts` after waveOf must rebuild the schedule (waveOf), never reuse a stale one
  if (seq.length !== offs.length || seq.length !== wave.counts.reduce((s, [, n]) => s + n, 0)) throw new Error(`wave ${wave.index}: rate schedule (${offs.length}) does not match its counts`);
  return { seq: [...seq], at: (j) => offs[j]! / TPS, spanS: (offs[offs.length - 1] ?? 0) / TPS };
}
/** What stands: tower pads at a tier (0 = not built), guards, drones docked at the wave start. */
export interface Plan { towers: number[]; guards: number; drones0: number; commander: boolean; /** drones alive now (fix B tracks deaths under fire); unset = drones0 plus training */ dronesNow?: number }
export const emptyPlan = (m: LevelModel): Plan => ({ towers: m.towers.map(() => 0), guards: 0, drones0: 0, commander: true });

/** Kill rate (kills/s) of the plan on one attacker type at time t after the wave start. `only` restricts to one class (the others are zero).
 * `lane` (the wave's): a built tower counts only when its range reaches that lane's path (`towerOn`), whatever lane its pad is tagged with; unset = every built tower. */
/** `busy` (fit.towerDuty, decoys path): per tower index, whether it has a target in its reach this step; a busy tower counts its whole pairing rate, an idle one none (in place of eta.tower). */
export function rate(m: LevelModel, fit: Fit, skill: number, p: Plan, att: string, t: number, only?: DefenceClass, lane?: string, busy?: boolean[]): number {
  let r = 0;
  const ranges = m.inp.towerRange ?? [];
  if (!only || only === "tower") m.towers.forEach((tp, i) => { const tier = p.towers[i] ?? 0; if (tier > 0 && (lane === undefined || towerReaches(m, tp, lane, ranges[tier - 1] ?? 0))) r += (busy ? (busy[i] ? 1 : 0) : fit.eta.tower) * kps(m, `tower.t${tier}`, att); });
  if (!only || only === "guard") r += fit.eta.guard * p.guards * kps(m, "guard", att);
  if (!only || only === "drone") { const du = p.dronesNow ?? Math.min(m.droneMax, p.drones0 + (m.droneEveryS > 0 ? Math.floor(t / m.droneEveryS) : 0)); r += fit.eta.drone * du * kps(m, "drone.l2", att); }
  if (p.commander) r += fit.presence * kps(m, "commander", att);
  return r * skill;
}

/** Dwell D[type] in seconds for a plan: coverage length / speed + barrier break time (section 2). Tower coverage is the union of road chords of the
 * built towers on the wave's lane path, whatever lane their pad is tagged with (|s - s0| <= sqrt(r^2 - d^2) in the lane's frame, `towerOn`; clipped to the lane),
 * and the gate counts as covered when a built tower stands within range of it. Guards: their reach. Drones: the lane (they march out to the nearest attacker: inferred). */
export function dwell(m: LevelModel, p: Plan, wave: Wave, att: string, only?: DefenceClass, hurtOnly = false): number {
  const d = dwellParts(m, p, wave, att, only, hurtOnly);
  return d.walk + d.brk;
}
/** The winning dwell candidate split into its walk (coverage length / speed) and its gate-break time (fix B runs the break on the time the gate is shot).
 * `hurtOnly` (fix B): a class's coverage counts only when that class can hurt the type (kills/s > 0). Drones chase only what they can hurt (defense.ts bit 1,
 * raiders are `engage false`), so the lane is no dwell for a raider; the old model let the drone lane stand in for the commander's reach (S7-FIX-REPORT Step A). */
export function dwellParts(m: LevelModel, p: Plan, wave: Wave, att: string, only?: DefenceClass, hurtOnly = false): { walk: number; brk: number } {
  const a = m.attackers[att]!, lane = m.inp.laneLen[wave.lane] ?? 600, ranges = m.inp.towerRange ?? [];
  const tBreak = Math.max(0, wave.gate0 ?? m.gateHp) / (m.gateHitters * Math.max(a.dps, 1e-9)); // #523: the carried pool (0 = broken: no break time)
  const hurts = (unit: string): boolean => !hurtOnly || kps(m, unit, att) > 0;
  const cands: { len: number; gate: boolean }[] = [];
  if (!only || only === "tower") {
    const iv: [number, number][] = []; let gate = false;
    m.towers.forEach((tp, i) => { const tier = p.towers[i] ?? 0; if (tier === 0 || !hurts(`tower.t${tier}`)) return; const g = towerOn(m, tp, wave.lane, ranges[tier - 1] ?? 0); if (g.hi > g.lo) iv.push([g.lo, g.hi]); if (g.gate) gate = true; });
    if (iv.length || gate) cands.push({ len: unionLength(iv, lane), gate });
  }
  if ((!only || only === "guard") && p.guards > 0 && hurts("guard")) cands.push({ len: m.guardReach, gate: true });
  if ((!only || only === "drone") && (p.drones0 > 0 || m.droneMax > 0) && hurts("drone.l2")) cands.push({ len: lane, gate: true });
  // the commander is in every plan (p.commander) and stands at the gate like a guard, so his reach plus the barrier break time is a dwell candidate too (inferred; before S4's
  // step-1 lead a plan with no tower, guard or drone had a stub dwell of 0.5 s, so a tower-only scan said even a lone raider needs a tower)
  if (p.commander && hurts("commander")) cands.push({ len: m.commanderReach, gate: true });
  if (cands.length === 0) return hurtOnly ? dwellParts(m, p, wave, att, only, false) : { walk: 0.5, brk: 0 }; // nothing stands (or nothing can hurt it: the old candidates)
  let best = cands[0]!;
  for (const c of cands) if (c.len / a.speed + (c.gate ? tBreak : 0) > best.len / a.speed + (best.gate ? tBreak : 0)) best = c;
  return { walk: best.len / a.speed, brk: best.gate ? tBreak : 0 };
}

// ---------- the FIFO fluid queue (section 2), one attacker at a time ----------
export interface Outcome {
  /** attackers alive more than D after entering the zone */ breached: number;
  /** attacker-seconds past the dwell x its dps at the base: compared with the base health (the part that can be lost) */ damage: number;
  /** attackers that nothing the plan owns can hurt (rate 0): they never die */ unserved: number;
  peakLive: number; /** decoys model only: peak hostiles alive at once from spawn to death (road + zone), the game's live-cap count */ liveAll?: number; lastKillS: number; spawnS: number;
  /** guards felled during the wave (no replacement inside the wave: S5 owns that), and the guards left standing at the end */
  guardsLost: number; guardsLeft: number; /** times a guard went down (traits with a heal: it comes back after guardHealS) */ guardDowns: number;
  /** fix B only: times the commander fell, seconds the gate or base was the target (structure time), drones lost */ cmdDowns?: number; structS?: number; dronesLost?: number;
  /** #523: the gate pool left at the end (0 = broken), carried into the next wave on the lane. Decoys off (no pool): 0 when any attacker breached, else the pool it started with. */ gateLeft: number;
  /** fit2: the base health at the wave start (Wave.base0, else baseHp) and what is left at the end (0 when lost); `holds` compares damage with base0 */ base0?: number; baseLeft?: number;
  /** `Wave.trace` only: kill times (s, entry clock) and per tower index the seconds it was busy (towerDuty on; else 0) */ trace?: { killT: number[]; busyS: number[]; gateBreakS?: number; baseGoneS?: number; /** per kill (same order as killT): its type and zone entry (s, entry clock) */ killTy?: string[]; killIn?: number[]; /** times a guard fell (s, entry clock) */ guardOut?: number[] };
}
/** Run one wave through the plan: arrivals in block order at one per gapTicks (a rate wave: on its schedule, interleaved; `waveSeq`), a single FIFO queue served
 * at the plan's rate on the head type. */
export function runWave(m: LevelModel, fit: Fit, skill: number, p: Plan, wave: Wave, only?: DefenceClass, dt = 0.05, attrition = true): Outcome {
  if (fit.decoys) return runWaveDecoys(m, fit, skill, p, wave, only, dt, attrition);
  const S = waveSeq(wave), seq = S.seq;
  const gap = wave.gapTicks / TPS, N = seq.length, D: Record<string, number> = {};
  for (const [t] of wave.counts) D[t] = dwell(m, p, wave, t, only);
  let breached = 0, damage = 0, unserved = 0, peakLive = 0, t = 0, head = 0, prog = 0, lastKill = 0;
  const liveBy: Record<string, number> = {}; let gDmg = 0, pc = p, up = p.guards, downs = 0; const downAt: number[] = [];
  const guardsStand = (): number => Math.max(0, p.guards - Math.floor(gDmg / m.guardFallHp + 1e-9));
  const arrive = S.at, fin: number[] = new Array(N).fill(0);
  let next = 0, live = 0;
  const horizon = (wave.offsets ? S.spanS + gap : N * gap) + 4000;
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
      const r = rate(m, fit, skill, pc, seq[head]!, t, only, wave.lane);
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
  const g0 = Math.max(0, wave.gate0 ?? m.gateHp);
  const b0 = Math.max(0, wave.base0 ?? m.baseHp), dmg = unserved > 0 ? Infinity : damage;
  return { base0: b0, baseLeft: Math.max(0, b0 - dmg), breached, damage: dmg, unserved, peakLive, lastKillS: lastKill, spawnS: S.spanS, guardsLost: m.guardHealS > 0 ? 0 : p.guards - pc.guards, guardsLeft: pc.guards, guardDowns: downs, gateLeft: breached > 0 ? 0 : g0 };
}
/** The sim's twelve ring directions (common.ts RING: cos/sin of 30k degrees in thousandths). */
const RING_U: readonly [number, number][] = Array.from({ length: 12 }, (_, k) => [Math.round(Math.cos((k * Math.PI) / 6) * 1000) / 1000, Math.round(Math.sin((k * Math.PI) / 6) * 1000) / 1000]);
/** S7 drones step 2 (DRONES-REPORT design item 3): where breached attackers stand and which ring points each can shoot. Checked rules: a breached attacker walks
 * straight to the core and stops on reaching baseRange (defense.ts:317), separation packs the crowd (defense.ts:606: bodies of radius `radius` keep apart); an idle
 * drone holds ring point `id mod 12` round its home at radii 2 and 1.5 postOffset (defense.ts:423, common.ts ringPoint); an attacker shoots the nearest drone
 * strictly within its shot range (defense.ts pickPerson). Slots: a hex lattice of spacing 2 x the largest body radius of the wave's types, from
 * S0 = core + baseRange toward the gate, those within baseRange of the core first, each group by distance from S0 (a breaching attacker takes the lowest free
 * slot). lists[ty] = the distinct reach lists (ring points within that type's shot range, nearest first), listOf[ty][slot] = the slot's list. */
export interface BaseGeo { slots: [number, number][]; listOf: Record<string, number[]>; lists: Record<string, number[][]> }
const BASEGEO = new WeakMap<LevelModel, Map<string, BaseGeo>>();
export function baseGeoOf(m: LevelModel, lane: string, types: string[], n: number): BaseGeo | null {
  const G = m.geo, c = G.coreAt, h = G.homeAt, g = G.gateAt?.[lane];
  if (!c || !h || !g || n <= 0) return null;
  const want = Math.max(64, 2 ** Math.ceil(Math.log2(n))), key = `${lane}|${types.join(",")}|${want}`;
  let cache = BASEGEO.get(m); if (!cache) BASEGEO.set(m, (cache = new Map()));
  const hit = cache.get(key); if (hit) return hit;
  const s = 2 * Math.max(1e-3, ...types.map((ty) => (m.cp.hostiles[m.attackers[ty]!.id]?.radius ?? 0) / 1000)), R = G.baseRange;
  const gx = g[0] - c[0], gy = g[1] - c[1], gl = Math.hypot(gx, gy) || 1, ux = gx / gl, uy = gy / gl, sx = c[0] + R * ux, sy = c[1] + R * uy;
  const K = Math.ceil(Math.sqrt(want)) + Math.ceil((2 * R) / s) + 1, cand: { p: [number, number]; inside: boolean; d: number }[] = [];
  for (let j = -K; j <= K; j++) for (let i = -K; i <= K; i++) {
    const a = (i + (j & 1 ? 0.5 : 0)) * s, b = (j * s * Math.sqrt(3)) / 2, x = sx - uy * a + ux * b, y = sy + ux * a + uy * b;
    cand.push({ p: [x, y], inside: Math.hypot(x - c[0], y - c[1]) <= R + 1e-9, d: Math.hypot(a, b) });
  }
  cand.sort((p, q) => (p.inside === q.inside ? p.d - q.d : p.inside ? -1 : 1));
  const slots = cand.slice(0, want).map((q) => q.p);
  const ringAt = RING_U.map(([x, y]) => [h[0] + x * G.ring, h[1] + y * (G.ringY ?? 0.75 * G.ring)] as [number, number]);
  const listOf: Record<string, number[]> = {}, lists: Record<string, number[][]> = {};
  for (const ty of types) {
    const sr = (m.cp.hostiles[m.attackers[ty]!.id]?.shotRange ?? 0) / 1000, ids = new Map<string, number>(), L: number[][] = (lists[ty] = []);
    listOf[ty] = slots.map(([x, y]) => {
      const r = ringAt.map((q, k) => ({ k, d: Math.hypot(q[0] - x, q[1] - y) })).filter((e) => e.d < sr).sort((u, v) => u.d - v.d).map((e) => e.k), id0 = r.join(",");
      let id = ids.get(id0); if (id === undefined) { id = L.length; ids.set(id0, id); L.push(r); }
      return id;
    });
  }
  const out = { slots, listOf, lists }; cache.set(key, out);
  return out;
}
/** S7 fix B (outpost-ops#522): the same FIFO queue, with the attackers' fire split by the sim's target rule (defense.ts pickPerson / fireShot):
 * an attacker within its shot range of the gate shoots a guard or drone if one stands (split by count), else the commander unless he is stunned,
 * else the gate (then the base). So the gate breaks, and the base is hit, only on the time no person draws the fire (cumulative structure time S).
 * Drones die per droneHp of fire and train back every droneEveryS; guards fall (bit 16 on) or go down and soak (bit 16 off); the commander soaks
 * cmdHp, then is untargetable for cmdDownS (legacy mode: he keeps fighting). Every number is read from the level; no fitted share.
 * Fire on the guards follows the two shot rules of S7 fix D (replacement.ts `guardFireOf`, `hitFront`): each attacker fires on its own clock, loaded the moment
 * it has a target in reach (its timer ran while it walked), then every shot period; a shot lands whole on the front guard (overkill lost), which falls at
 * guardFallHp (bit 16 on: its hp, 15). And the guards cannot serve an attacker that outranges them until its reach lead (attackerRange - guard reach) / speed
 * has passed (the commander, towers and drones still can).
 * The gate is one pool of the gate's hp for the whole wave (checked rules, barriers.ts / defense.ts gateStand): only the first gateHitters bodies standing at it
 * (in body order) hit it, each with its own gate damage, when its fire is not drawn by a person; once broken it stays broken (never rebuilt), and every attacker
 * at it or reaching it later goes in. (Before: each attacker needed its own break time of gate fire, so the gate in effect grew back for each one.)
 * S7 drones step 2 (DRONES-REPORT design items 1-6): idle drones sit on twelve ring points round their home, filled round-robin as they train; breached attackers
 * stand on slots round the base-range point toward the gate and shoot only the ring points in their reach, so the points facing the crowd empty and stay empty
 * (replacements go round the ring); then their fire goes to the commander, who is at the base while any attacker is in the base zone (bot rule), and to the base
 * while he is stunned. Not modelled: the walk in from the gate (raiders shooting him at the gate on the way, about 10 shots a run, none can reach the base). */
function runWaveDecoys(m: LevelModel, fit: Fit, skill: number, p: Plan, wave: Wave, only: DefenceClass | undefined, dt: number, attrition: boolean): Outcome {
  const SQ = waveSeq(wave), seq = SQ.seq;
  const gap = wave.gapTicks / TPS, N = seq.length, types = wave.counts.map(([t]) => t);
  const P: Record<string, { walk: number; brk: number; fire: number; cmdAtBase: boolean; dronesAtGate: boolean; dronesAtBase: boolean; guardsAtBase: boolean; dronesChase: boolean; shoots: boolean }> = {};
  const G = m.geo, gc = G.gateCore[wave.lane] ?? Infinity, bg = G.barracksGate[wave.lane] ?? Infinity;
  for (const ty of types) {
    const d = dwellParts(m, p, wave, ty, only, true), a = m.attackers[ty]!, sr = (m.cp.hostiles[a.id]?.shotRange ?? 0) / 1000;
    // checked rule (defense.ts fireShot): the nearest person in shot range, else the base (within baseRange of the core), else the gate. Reach from the level's geometry
    // (S7-FIX-REPORT "Step B, fourth session"): an attacker at the gate stands `stand` outside it, a breached one walks to the core (defense.ts:104, measured 27-118 from it);
    // an idle drone rings its barracks at up to `ring`, so some idle drone is in reach of a zone when home-to-zone minus ring is within shot range; the commander stands at the
    // gate (inferred); guards hold posts postOffset inside the wall, or with sortie follow the nearest attacker inside the wall (residents.ts:224-236)
    P[ty] = { ...d, fire: Math.min(d.walk, sr / a.speed), cmdAtBase: gc - G.baseRange <= sr, dronesAtGate: bg + G.stand - G.ring <= sr, dronesAtBase: G.barracksCore - G.ring <= sr,
      guardsAtBase: G.sortie || gc - G.postOffset <= sr, dronesChase: kps(m, "drone.l2", ty) > 0, shoots: sr > 0 };
  }
  // S7 fit step 2 (fit.towerDuty): each built tower that reaches the lane, its road chord (s from the gate, clipped to the lane), whether it covers the gate stand and the
  // walk in, and the types it can hurt (nearestHostile skips the rest, pairing.ts:297). busy[i]: an attacker it can hurt is in its reach this step. Positions: on the road
  // s = speed x (gateT - t); at the gate once there (until it breaks); inside once breached.
  const duty = fit.towerDuty === true && (!only || only === "tower"), rgT = m.inp.towerRange ?? [];
  // the leash line in the lane frame: the farthest pad out along its own lane (pad s0; the sim's line is its distance past the wall, guards.ts:186)
  const sortieOn = fit.sortieFront === true && G.sortie && !only && p.guards > 0;
  const leash = m.towers.reduce((a, tp) => Math.max(a, tp.s0), 0);
  const TW = duty ? m.towers.flatMap((tp, i) => {
    const tier = p.towers[i] ?? 0; if (tier === 0) return [];
    const g = towerOn(m, tp, wave.lane, rgT[tier - 1] ?? 0, true), hurt = types.filter((ty) => kps(m, `tower.t${tier}`, ty) > 0);
    const hi = Math.min(m.inp.laneLen[wave.lane] ?? 600, g.hi);
    // fit.sortieFront: the types whose front (leash + shot range) lies past this tower's chord while a sortie guard stands (only types a guard can hurt: it marches out at those)
    const front = sortieOn ? hurt.filter((ty) => kps(m, "guard", ty) > 0 && hi < leash + (m.cp.hostiles[m.attackers[ty]!.id]?.shotRange ?? 0) / 1000) : [];
    return g.reach && hurt.length ? [{ i, lo: Math.max(0, g.lo), hi, gate: g.gate, inner: !!g.inner, hurt, front }] : [];
  }) : [];
  // the queue zone covers every busy tower's reach (fit2: else a queued attacker sits where no busy tower is, and an outer tower fires while its target is not yet queued)
  if (duty) for (const ty of types) { let hi = 0; for (const w of TW) if (w.hurt.includes(ty)) hi = Math.max(hi, w.hi, w.gate ? G.stand : 0); P[ty]!.walk = Math.max(P[ty]!.walk, hi / m.attackers[ty]!.speed); }
  // S7 drones step 5, arrival by lane speed (checked rule: every attacker walks the lane from the spawn line at its own speed; Level 10 lane 635: swarmling 10.2 s,
  // creature 14.4 s, raider 17.6 s to the gate, DRONES-REPORT Step 3): zone entry = spawn + laneLen / speed - walk, so gateT = spawn + laneLen / speed (the real
  // gate time), shifted so the first entry is 0 (a single-type wave is unchanged). The queue is served in entry order (`ord`); the gate keeps body order by spawn index.
  const laneL = m.inp.laneLen[wave.lane] ?? 600, E = seq.map((ty, j) => SQ.at(j) + laneL / m.attackers[ty]!.speed - P[ty]!.walk);
  let e0 = Infinity; for (const e of E) e0 = Math.min(e0, e);
  const arrive = (j: number) => E[j]! - e0, gateT = (j: number) => arrive(j) + P[seq[j]!]!.walk, fireT = (j: number) => gateT(j) - P[seq[j]!]!.fire;
  const ord = [...Array(N).keys()].sort((x, y) => arrive(x) - arrive(y) || x - y);
  const byFire = [...Array(N).keys()].sort((x, y) => fireT(x) - fireT(y));
  const atGate: Record<string, number[]> = Object.fromEntries(types.map((ty) => [ty, [...Array(N).keys()].filter((j) => seq[j] === ty).sort((x, y) => gateT(x) - gateT(y))]));
  const busy: boolean[] | undefined = duty ? m.towers.map(() => false) : undefined, allBusy = duty ? m.towers.map(() => true) : undefined;
  const firstAt = (L: number[], x: number): number => { let a = 0, b = L.length; while (a < b) { const c = (a + b) >> 1; if (gateT(L[c]!) < x) a = c + 1; else b = c; } return a; };
  const gp: Record<string, number> = Object.fromEntries(types.map((ty) => [ty, 0])), bp: Record<string, number> = Object.fromEntries(types.map((ty) => [ty, 0]));
  const state = new Array<0 | 1 | 2 | 3>(N).fill(0); // 0 walking, 1 firing at the gate zone, 2 breached (base zone), 3 dead
  const nGate: Record<string, number> = {}, nBase: Record<string, number> = {}, liveBy: Record<string, number> = {};
  for (const ty of types) { nGate[ty] = 0; nBase[ty] = 0; liveBy[ty] = 0; }
  const guardsOn = !only || only === "guard", dronesOn = (!only || only === "drone") && (p.drones0 > 0 || m.droneMax > 0);
  // S7 drones step 2 (DRONES-REPORT design items 2-4, 6): drones per ring point (each present or trained drone takes point nextId++ mod 12, defense.ts:384/394/423),
  // breached attackers on base-zone slots with their reach lists; BG null (no level geometry): the one-pool rule (`dronesAtBase`)
  const BG = dronesOn ? baseGeoOf(m, wave.lane, types, N) : null;
  const pts = new Array<number>(12).fill(0), ptDmg = new Array<number>(12).fill(0), ptFire = new Array<number>(12).fill(0); let nextId = 0;
  const addDrone = (): void => { pts[nextId++ % 12]!++; };
  const loseFullest = (): void => { let k = 0; for (let i = 1; i < 12; i++) if (pts[i]! > pts[k]!) k = i; if (pts[k]! > 0) pts[k]!--; };
  const slotOf = new Array<number>(N).fill(-1), used: boolean[] = BG ? new Array<boolean>(BG.slots.length).fill(false) : [];
  const nList: Record<string, number[]> = BG ? Object.fromEntries(types.map((ty) => [ty, new Array<number>(BG.lists[ty]!.length).fill(0)])) : {};
  const takeSlot = (j: number): void => { if (!BG) return; let s = 0; while (s < used.length && used[s]) s++; if (s >= used.length) return; used[s] = true; slotOf[j] = s; nList[seq[j]!]![BG.listOf[seq[j]!]![s]!]!++; };
  const freeSlot = (j: number): void => { const s = slotOf[j]!; if (!BG || s < 0) return; used[s] = false; slotOf[j] = -1; nList[seq[j]!]![BG.listOf[seq[j]!]![s]!]!--; };
  let t = 0, head = 0, prog = 0, lastKill = 0, unserved = 0, live = 0, peakLive = 0, peakAll = 0, next = 0, fi = 0, S = 0, breached = 0, damage = 0;
  // the gate: one hp pool; `stand` = attackers at the gate, in body order (spawn index); toGate = a type's fire at the gate goes to the gate this step
  let pool = Math.max(0, wave.gate0 ?? m.gateHp), gateBroken = !(pool > 1e-9); const stand: number[] = [], toGate: Record<string, boolean> = {};
  // guards on posts (lowest index = the front, pickPerson nearest), each with guardFallHp left; a downed one (bit 16 off) is back on its post after guardHealS
  const gf: Record<string, GuardFire> = Object.fromEntries(types.map((ty) => [ty, guardFireOf(m, ty)]));
  const posts: (Guard | null)[] = Array.from({ length: guardsOn ? p.guards : 0 }, () => ({ hp: m.guardFallHp, price: 0 }));
  let up = p.guards, downs = 0; const downAt: { t: number; i: number }[] = [];
  // each attacker's shot clock: its first shot when it starts firing (fireT, loaded), then every period, whoever it shoots
  const nextShot = new Array<number>(N).fill(NaN), shotSet = new Array<number>(N).fill(NaN); let shooters: number[] = [];
  const sg: Record<string, number> = {}, sb: Record<string, number> = {}; // the guards' share of a type's targets in the gate zone / the base zone
  let cDowns = 0, dLost = 0, dA = dronesOn ? p.drones0 : 0, dDmg = 0, nextTrain = m.droneEveryS, cHp = m.cmdHp, cDownUntil = -1, cWasDown = false;
  // the shot each type lands on the commander (pairing row "commander", absorbed: as peopleDps) and its period, for the volley at his rise. fit4: the period is the
  // hostile's own shot clock (shotTicks / TPS: it counts down every tick and waits loaded with no target, defense.ts:248/266), not 1 / the row's shotsPerSec, which
  // interleaves lunges (swarmling: 2.30 s vs its 2.00 s clock); the row's rate when the hostile has no clock
  const cmdShot: Record<string, { landed: number; period: number }> = {};
  for (const ty of types) { const ab = m.pt.rows.find((r) => r.unit === "commander" && r.attacker === m.attackers[ty]?.id)?.absorbed, h = m.cp.hostiles[m.attackers[ty]?.id ?? ""]; if (ab && ab.shotsPerSec > 0) cmdShot[ty] = { landed: ab.shotLanded, period: h && h.shotTicks > 0 ? h.shotTicks / TPS : 1 / ab.shotsPerSec }; }
  for (let i = 0; i < dA; i++) addDrone();
  const prey = ord.filter((j) => P[seq[j]!]!.dronesChase); let preyIn = 0, preyHead = 0, preyProg = 0;
  const killT: number[] | undefined = wave.trace ? [] : undefined, killTy: string[] = [], killIn: number[] = [], guardOut: number[] = [], busyS: number[] | undefined = wave.trace ? m.towers.map(() => 0) : undefined;
  let gateBreakS: number | undefined, baseGoneS: number | undefined; const baseAll = Math.max(0, wave.base0 ?? m.baseHp); // trace only: when the gate broke / the base was gone (s, entry clock)
  const kill = (j: number, at: number): void => { const ty = seq[j]!; if (state[j] === 1) nGate[ty]!--; else if (state[j] === 2) { nBase[ty]!--; freeSlot(j); } state[j] = 3; live--; liveBy[ty]!--; lastKill = Math.max(lastKill, at); if (killT) { killT.push(at); killTy.push(ty); killIn.push(arrive(j)); } };
  const horizon = (wave.offsets ? SQ.spanS + gap : N * gap) + 4000;
  // S8: spawns made by time s from the wave start (a rate wave counts its schedule; t only grows, so one pointer)
  let sp = 0;
  const spawnedBy = wave.offsets ? (s: number): number => { while (sp < N && SQ.at(sp) <= s + 1e-9) sp++; return sp; } : (s: number): number => Math.floor(s / gap + 1e-9) + 1;
  while (head < N && t < horizon) {
    while (next < N && arrive(ord[next]!) <= t + 1e-9) { liveBy[seq[ord[next]!]!]!++; next++; live++; }
    peakLive = Math.max(peakLive, live);
    // S7 drones step 6, the live cap as the game counts it (checked: play.ts:482 `st.hostiles.length`, defense.ts:199/231): every hostile alive at the same instant,
    // road + zone. Spawn j is at j*gap - e0 on this clock; killed = arrived - still live. Replaces lWalk + peakLive (two peaks that, with arrival by lane speed,
    // no longer coincide: L010w1 at 15/s, 5 units: lWalk 105 + peakLive 106 = 211, but the zone peak comes at the wave tail when the road is empty).
    peakAll = Math.max(peakAll, Math.min(N, Math.max(0, spawnedBy(t + e0))) - next + live);
    while (fi < N && fireT(byFire[fi]!) <= t + 1e-9) { const j = byFire[fi++]!; if (state[j] === 0) { state[j] = 1; nGate[seq[j]!]!++; nextShot[j] = fireT(j); shotSet[j] = t; shooters.push(j); } }
    for (const ty of types) {
      const L = atGate[ty]!;
      while (gp[ty]! < L.length && gateT(L[gp[ty]!]!) <= t + 1e-9) { const j = L[gp[ty]!++]!; if (state[j] !== 3 && !gateBroken) { let k = stand.length; while (k > 0 && stand[k - 1]! > j) k--; stand.splice(k, 0, j); } }
      // once the gate is broken every attacker at it goes in (in gate order within a type)
      if (gateBroken) while (bp[ty]! < gp[ty]!) { const j = L[bp[ty]!++]!; if (state[j] === 1) { state[j] = 2; nGate[ty]!--; nBase[ty]!++; breached++; takeSlot(j); } }
    }
    // training (defense.ts:389-393): the timer counts down every tick and trains when it is out and fewer than droneMax are alive, so at the cap it waits at 0 and a
    // dead drone is replaced on the next tick (S7 drones step 2; before, the model restarted the full period at the cap)
    if (dronesOn && m.droneEveryS > 0 && dA < m.droneMax && t >= nextTrain - 1e-9) { dA++; nextTrain = t + m.droneEveryS; addDrone(); }
    if (guardsOn && m.guardHealS > 0) while (downAt.length > 0 && downAt[0]!.t <= t) { const d = downAt.shift()!; posts[d.i] = { hp: m.guardFallHp, price: 0 }; up++; }
    // drones chase only what they can hurt (defense.ts:415-420, bit 1) and kill it at their own rate, whatever the queue's head; they idle round the barracks once it is dead.
    // Their prey is served by its own clock (arrival order, kills/s = eta x drones alive x the drone pairing rate): in the single queue it waited behind the raiders, so the
    // drones "chased" for the whole fight (Level 10, 1.9x: the model's gate never broke; the sim's chase lasts 9-10 s and its gate breaks).
    while (preyIn < prey.length && arrive(prey[preyIn]!) <= t + 1e-9) preyIn++;
    while (preyHead < preyIn && state[prey[preyHead]!] === 3) { preyHead++; preyProg = 0; }
    if (dronesOn && dA > 0 && preyHead < preyIn) {
      let left = dt;
      while (left > 1e-12 && preyHead < preyIn) {
        const j = prey[preyHead]!; if (state[j] === 3) { preyHead++; preyProg = 0; continue; }
        const r = fit.eta.drone * dA * kps(m, "drone.l2", seq[j]!) * skill, need = (1 - preyProg) / r;
        if (need <= left) { left -= need; preyProg = 0; preyHead++; kill(j, t + (dt - left)); } else { preyProg += r * left; left = 0; }
      }
    }
    const chase = dronesOn && preyHead < preyIn;
    let cmdUp = p.commander && t >= cDownUntil;
    const gT = guardsOn ? up : 0; // downed guards are not targeted (guards.ts:42 nearestGuard: ok or injured only)
    let onDrones = 0, onCmd = 0, gateFire = false;
    // the commander's place (design item 5, bot rule brain.ts:1214-1217: fight targets attackers at the base first; measured on the drones, guards and commander-alone
    // arms: 199-210 from the core until the first attacker reaches the base zone, then 79-90): at the base while any attacker is in the base zone, else at the gate
    let cmdBase = false; for (const ty of types) if (nBase[ty]! > 0) cmdBase = true;
    // the volley at his rise (checked rules, defense.ts:248/266 and 548-566: a shot clock counts down every tick and waits loaded while the shooter has no target; a stunned
    // or downed commander is no target, pickPerson defense.ts:494): while he is down, the first gateHitters bodies at the gate shoot it and every other attacker whose fire
    // would land on him holds a loaded shot, so all of them fire the tick he is up again. Measured, Level 10 wave 1 commander alone x0.82, 3 seeds: downs 2.0 s apart from
    // the first fall (16.7-16.9 s) to the gate break (28.1-30.3 s), 5 raider hits on the rise tick (8 raiders - 2 hitters = 6 loaded x 2 = 12 >= his 10 hp), all 47 gate hits
    // (3 seeds) landed while he was down. A shooter is loaded again at the next rise when its period is at most the down time (all hostiles now: 0.5-2 s vs 2 s).
    if (cmdUp && cWasDown) {
      const hitters: Record<string, number> = {}; let k = 0;
      for (const j of stand) { if (state[j] !== 1) continue; if (k++ >= m.gateHitters) break; hitters[seq[j]!] = (hitters[seq[j]!] ?? 0) + 1; }
      let v = 0;
      for (const ty of types) {
        const Q = P[ty]!, cs = cmdShot[ty], dG = chase || Q.dronesAtGate ? dA : 0;
        if (!Q.shoots || !cs || cs.period > m.cmdDownS + 1e-9 || gT + dG > 0 || (cmdBase && !Q.cmdAtBase)) continue;
        v += Math.max(0, nGate[ty]! - (hitters[ty] ?? 0)) * cs.landed;
      }
      if (v >= cHp) { cDownUntil = t + m.cmdDownS; cHp = m.cmdHp; cDowns++; cmdUp = false; } else cHp -= v;
    }
    cWasDown = p.commander && !cmdUp;
    for (const ty of types) {
      const pd = m.peopleDps[ty] ?? 0, Q = P[ty]!;
      sg[ty] = 0; sb[ty] = 0; toGate[ty] = false;
      // gate zone: guards (at their posts by the gate, or out with the attackers) and drones in reach (chasing, or idle when the barracks ring is within reach of
      // the gate stand), split by count; else the commander (at the gate, or at the base when the gate stand reaches him there: `cmdAtBase`); else the gate
      const g = nGate[ty]!, dG = chase || Q.dronesAtGate ? dA : 0;
      if (g > 0) {
        if (gT + dG > 0) { sg[ty] = gT / (gT + dG); onDrones += g * pd * (dG / (gT + dG)); }
        else if (cmdUp && (!cmdBase || Q.cmdAtBase)) onCmd += g * pd; else { gateFire = true; toGate[ty] = true; }
      }
      // base zone: guards that follow attackers inside (sortie) or whose posts are in reach, and drones in reach, split by count; else the commander (he is at the base
      // now; an attacker that does not shoot hits the base, defense.ts:320); else the base. Drones in reach: chasing, all of them (item 6); idle, with the level's
      // geometry, the drones on the ring points of each attacker's slot, whose fire lands on the nearest stocked point (item 4); without it, all when the ring reaches the core
      const b = nBase[ty]!, gB = Q.guardsAtBase ? gT : 0;
      if (b > 0) {
        const cmdHere = cmdUp && (Q.shoots ? cmdBase : Q.cmdAtBase);
        if (BG && !chase) {
          const Ls = BG.lists[ty]!, cnt = nList[ty]!; let gs = 0;
          for (let li = 0; li < Ls.length; li++) {
            const c = cnt[li]!; if (c === 0) continue;
            let stock = 0, near = -1; for (const k of Ls[li]!) if (pts[k]! > 0) { stock += pts[k]!; if (near < 0) near = k; }
            if (gB + stock > 0) { gs += (c * gB) / (gB + stock); if (stock > 0) ptFire[near] = ptFire[near]! + c * pd * (stock / (gB + stock)); }
            else if (cmdHere) onCmd += c * pd; else damage += c * m.attackers[ty]!.dps * dt;
          }
          sb[ty] = gs / b; // the type's mean guard share (the shot clocks are per type)
        } else {
          const dB = chase || Q.dronesAtBase ? dA : 0;
          if (gB + dB > 0) { sb[ty] = gB / (gB + dB); onDrones += b * pd * (dB / (gB + dB)); }
          else if (cmdHere) onCmd += b * pd; else damage += b * m.attackers[ty]!.dps * dt;
        }
      }
    }
    if (gateFire) S += dt;
    // the gate pool: the first gateHitters bodies at the gate hit it, each when its type's fire goes to the gate
    if (gateFire && !gateBroken) {
      let n = 0, w = 0;
      for (let k = 0; k < stand.length; k++) { const j = stand[k]!; if (state[j] !== 1) continue; stand[w++] = j; if (n < m.gateHitters) { n++; if (toGate[seq[j]!]) pool -= m.attackers[seq[j]!]!.dps * dt; } }
      stand.length = w;
      if (pool <= 1e-9) { gateBroken = true; stand.length = 0; if (killT) gateBreakS = t + dt; }
    }
    // shots on the guards (S7 fix D rules): every attacker in a zone fires on its own clock; a shot on the guards (its zone's guard share, 1 when no drone is
    // in reach) lands whole on the front guard. Steps with no guard standing are skipped: the shots fired then went elsewhere (the commander, the gate) and
    // reset the clock, so they are dropped when a guard is back, except the loaded first shot of an attacker that started firing this step.
    if (guardsOn && attrition && up > 0) {
      const keep: number[] = [];
      for (const j of shooters) {
        if (state[j] === 3) continue;
        const ty = seq[j]!, f = gf[ty]!;
        if (!(f.landed > 0) || !Number.isFinite(f.period)) continue; // this type never hurts a guard
        keep.push(j);
        const lo = shotSet[j] === t ? -Infinity : t - 1e-9;
        if (nextShot[j]! < lo) nextShot[j] = nextShot[j]! + Math.ceil((lo - nextShot[j]!) / f.period) * f.period;
        const sh = state[j] === 1 ? sg[ty]! : sb[ty]!;
        while (nextShot[j]! < t + dt - 1e-9) {
          if (sh > 0 && up > 0) for (const i of hitFront(posts, f.landed * sh * fit.exposure)) { up--; if (killT) guardOut.push(t); if (m.guardHealS > 0) { downs++; downAt.push({ t: t + m.guardHealS, i }); } }
          nextShot[j] = nextShot[j]! + f.period;
        }
      }
      shooters = keep;
    }
    // drone deaths: one pool for chasing drones and gate-zone fire, a death off the fullest ring point (item 6); per ring point for base-zone fire (item 4)
    if (onDrones > 0 && m.droneHp > 0) { dDmg += onDrones * dt; while (dDmg >= m.droneHp && dA > 0) { dDmg -= m.droneHp; dA--; dLost++; loseFullest(); } }
    if (BG && m.droneHp > 0) for (let k = 0; k < 12; k++) {
      if (ptFire[k]! > 0) { ptDmg[k] = ptDmg[k]! + ptFire[k]! * dt; while (ptDmg[k]! >= m.droneHp && pts[k]! > 0) { ptDmg[k] = ptDmg[k]! - m.droneHp; pts[k]!--; dA--; dLost++; } if (pts[k] === 0) ptDmg[k] = 0; }
      ptFire[k] = 0;
    }
    if (onCmd > 0) { cHp -= onCmd * dt; if (cHp <= 0) { cDownUntil = t + m.cmdDownS; cHp = m.cmdHp; cDowns++; } }
    if (busy) for (const w of TW) {
      let b = false;
      const hurt = up > 0 && w.front.length ? w.hurt.filter((ty) => !w.front.includes(ty)) : w.hurt; // fit.sortieFront: idle for the front's types while a guard stands
      if ((w.gate || (w.lo <= G.stand && G.stand <= w.hi)) && !gateBroken) for (const j of stand) if (state[j] === 1 && hurt.includes(seq[j]!)) { b = true; break; }
      if (!b && w.inner) for (const ty of hurt) if (nBase[ty]! > 0) { b = true; break; }
      if (!b && w.hi > w.lo) for (const ty of hurt) {
        const v = m.attackers[ty]!.speed, L = atGate[ty]!, x1 = t + w.hi / v;
        for (let k = firstAt(L, t + w.lo / v); k < L.length && gateT(L[k]!) <= x1 + 1e-9; k++) { const st = state[L[k]!]; if (st === 0 || st === 1) { b = true; break; } }
        if (b) break;
      }
      busy[w.i] = b; if (b && busyS) busyS[w.i] = busyS[w.i]! + dt;
    }
    const cmdOn = p.commander && (m.cmdFightsDown || t >= cDownUntil);
    const pc: Plan = { ...p, guards: guardsOn ? up : p.guards, commander: cmdOn, ...(dronesOn ? { dronesNow: dA } : {}) };
    let left = dt;
    while (left > 1e-12 && head < N && arrive(ord[head]!) <= t + dt) {
      const j = ord[head]!; // the queue head in entry order
      if (state[j] === 3) { head++; prog = 0; continue; } // killed by the drones' prey clock
      // reach lead (S7 fix D): the guards cannot hit an attacker that outranges them until leadEnd; the rest of the plan serves it meanwhile (or it waits)
      const ty = seq[j]!, now = t + (dt - left), leadEnd = arrive(j) + gf[ty]!.serveDelay;
      if (guardsOn && pc.guards > 0 && now < leadEnd - 1e-9) {
        const rl = rate(m, fit, skill, { ...pc, guards: 0 }, ty, t, only, wave.lane, busy), span = Math.min(left, leadEnd - now);
        if (rl > 0 && (1 - prog) / rl <= span) { left -= (1 - prog) / rl; prog = 0; kill(j, t + (dt - left)); head++; continue; }
        if (rl > 0) prog += rl * span;
        left -= span; continue;
      }
      const r = rate(m, fit, skill, pc, ty, t, only, wave.lane, busy);
      // towerDuty: no tower busy and nothing else firing is a wait (the head walks on into a tower's reach), not an attacker the plan cannot hurt
      if (r <= 0 && busy && rate(m, fit, skill, pc, ty, t, only, wave.lane, allBusy!) > 0) break;
      if (r <= 0) { unserved++; head++; continue; }
      const need = (1 - prog) / r;
      if (need <= left) { left -= need; prog = 0; kill(j, t + (dt - left)); head++; } else { prog += r * left; left = 0; }
    }
    if (killT && baseGoneS === undefined && damage >= baseAll) baseGoneS = t + dt;
    t += dt;
  }
  const lost = head < N, b0 = Math.max(0, wave.base0 ?? m.baseHp), dmg = unserved > 0 || lost ? Infinity : damage;
  return { base0: b0, baseLeft: Math.max(0, b0 - dmg), breached, damage: dmg, unserved, peakLive, liveAll: peakAll, lastKillS: lastKill, spawnS: SQ.spanS,
    guardsLost: guardsOn && m.guardHealS === 0 ? p.guards - up : 0, guardsLeft: guardsOn ? up : p.guards, guardDowns: downs, cmdDowns: cDowns, structS: S, dronesLost: dLost, gateLeft: gateBroken ? 0 : pool,
    ...(killT && busyS ? { trace: { killT, busyS, killTy, killIn, guardOut, ...(gateBreakS !== undefined ? { gateBreakS } : {}), ...(baseGoneS !== undefined ? { baseGoneS } : {}) } } : {}) };
}
/** A plan holds a wave when what leaks does less than the base health (the part that can be lost; the gate hp is the time in D). */
export const holds = (m: LevelModel, o: Outcome): boolean => o.damage < (o.base0 ?? m.baseHp) && o.unserved === 0; // fit2: the base the wave starts with (carried, never restored)

/** Largest scale (x the wave's counts, 0.05 steps of log-size bisection) the plan holds; 0 = holds nothing, Infinity = holds the top of the search.
 * The wave starts with the gate pool `gate0`; default (#523): as the earlier waves at manifest size leave it with the same plan standing (`gateChain` fixed `p`), as a sized sim arm plays them. */
export function nMax(m: LevelModel, fit: Fit, skill: number, p: Plan, index: number, gapTicks: number, only?: DefenceClass, hi = 256, pin: string[] = [], gate0?: number, base0?: number): number {
  const g0 = gate0 ?? gateChain(m, fit, skill, only, p)[index], b0 = base0 ?? baseChain(m, fit, skill, only, p)[index];
  const ok = (s: number) => holds(m, runWave(m, fit, skill, p, { ...waveOf(m, index, s, gapTicks, pin), gate0: g0, base0: b0 }, only));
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
  // pads whose tower reaches the wave's path at the top tier, whatever lane they are tagged with (towerOn)
  const rTop = Math.max(0, ...(m.inp.towerRange ?? [])), pads = m.towers.filter((tp) => tp.waveReq <= wave.index && towerReaches(m, tp, wave.lane, rTop));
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
    // towers only: each added purchase adds kill rate and never shortens the dwell (the chord union only grows), so the prefix test is monotone and bisects (no guard attrition here)
    const prefix = (n: number): Plan => { const q = { ...base, towers: [...base.towers] }; for (let i = 0; i < n; i++) q.towers[order[i]!.pad] = order[i]!.tier; return q; };
    if (!test(prefix(order.length))) return { cls, units: order.length, feasible: false, plan: prefix(order.length), reason: "all tower pads on the lane at tier 3 do not hold it" };
    let lo = 0, hi = order.length; // test(prefix(lo)) false, test(prefix(hi)) true
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (test(prefix(mid))) hi = mid; else lo = mid; }
    return { cls, units: hi, feasible: true, plan: prefix(hi) };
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

// ---------- B5: the window scan (S4, outpost-ops#519) ----------
/** Classes whose cells are `sim-only (S7)`: the code can still run them (`force`), the tables do not. Guards: the down-and-heal fight and the guard cap are not modelled
 * game-wide (S4 report s2-s3). Drones: their one known-answer row (Level 10 raider wave) is the commander alone (drone damage 1 - raider troop armour 1 = 0 landed, so
 * `eta.drone` has no leverage on it) and it misses its bar; no swarm row exists to test them where they are the counter. */
export const SIM_ONLY: readonly DefenceClass[] = ["guard", "drone"];
export const SIM_ONLY_FLAG = "sim-only (S7)";
export type Flag = typeof SIM_ONLY_FLAG | "tower-saturated" | "no-window" | "free" | "live-cap" | "afford-unchecked" | "deaths";
/** Gap ticks scanned: 1 (30 spawns/s, the cap) to 60 (0.5/s). */
export const GAP_SCAN: readonly number[] = Array.from({ length: 60 }, (_, i) => i + 1);
/** The class that is the wave's intended counter (wave `shape`; the three Levels 10, 15 and 21 all carry one). */
export const rightOf = (w: Wave): DefenceClass | null => (w.shape !== undefined ? COUNTER[w.shape] ?? null : null);

/** Margin M = dC_bestwrong / dC_right (sheet B4). null when the right counter costs nothing (`free`) or no wrong class has a finite cost. `wrong` holds the in-scan classes only. */
export function marginOf(costRight: number, wrong: number[]): number | null {
  const best = Math.min(...wrong.filter((c) => Number.isFinite(c)));
  return costRight > 0 && Number.isFinite(best) ? best / costRight : null;
}

export interface ScanRow {
  gapTicks: number; /** spawns per second 30 / gapTicks */ lambda: number; counts: number;
  /** purchase units the class needs to hold the wave (towers: steps of towerOrder), whether it can, and the units beyond what the other waves on the lane force */
  units: number; feasible: boolean; extra: number; /** scrap of the extra units (shared count q0 = 0 plus the forced units; no income model) */ cost: number;
  peakLive: number; /** attackers on the road before coverage, lambda x approach time (capped by the block) */ lWalk: number; /** live count checked against the cap: decoys off, lWalk + queue backlog (inferred: no carry from the previous wave); decoys on, hostiles alive at the same instant (the game's count) */ lPeak: number;
  /** seconds until 200 live (sheet B2): (200 - lWalk) / (lambda - K); Infinity when kills keep up */ tCap: number; guardsLost: number;
}
/** Approach time (s) of attacker type `att` to the first coverage of the plan on the wave's lane (towers on its path; no tower: the whole lane). s runs from the gate
 * outward, so an attacker walking in from the spawn (s = lane length) first meets a chord at its spawn-side end `hi`: the walk is lane - hi (audit row 58, as
 * replacement.ts approachS since 7f55979c; the old `max(0, lo)` was 0 u on every wave, against a real walk of 204-388 u). */
function approachS(m: LevelModel, p: Plan, wave: Wave, att: string): number {
  const a = m.attackers[att]!, ranges = m.inp.towerRange ?? [], lane = m.paths?.[wave.lane]?.len || (m.inp.laneLen[wave.lane] ?? 600);
  let start = lane;
  m.towers.forEach((tp, i) => { const tier = p.towers[i] ?? 0; if (tier === 0) return; const g = towerOn(m, tp, wave.lane, ranges[tier - 1] ?? 0); if (g.hi > g.lo) start = Math.min(start, Math.max(0, lane - Math.min(lane, g.hi))); });
  return start / a.speed;
}
/** The class at its cap, for the live-count estimate when it cannot hold the wave. */
function fullPlan(m: LevelModel, fit: Fit, wave: Wave, cls: DefenceClass): Plan {
  const p = emptyPlan(m);
  if (cls === "tower") for (const pu of towerOrder(m, fit, wave, 0)) p.towers[pu.pad] = pu.tier;
  if (cls === "guard") p.guards = m.caps.guard;
  if (cls === "drone") p.drones0 = m.droneMax;
  return p;
}
/** outpost-ops#523: the gate pool of each wave's lane at the wave's start, carried through the level (the game never repairs a gate, `Wave.gate0`). The earlier waves run
 * at their manifest counts and gap, as the sims play them (`cutToWave` keeps waves 0..k, defendProbe.ts:99-105), each defended by `fixed` when given (an arm's standing
 * plan), else by the class's cheapest plan that holds it from the pool it starts with (its cap plan when none does). One pool per lane, from gateHp. Cached per model. */
/** fit2: the base health is carried the same way, one pool for the level (the game never restores it, defense.ts:536).
 * fit4 (variant B): `buys` = the earlier waves run the plan the bot would stand. It starts from nothing and before each wave buys the class's cheapest plan that holds it
 * (its cap plan when none does), merged over what already stands (per pad the higher tier, the most guards and drones); `fixed` is then ignored. One chain feeds gate and base. */
const chainCache = new WeakMap<LevelModel, Map<string, { gate: number[]; base: number[] }>>();
const mergePlan = (a: Plan, b: Plan): Plan => ({ ...a, towers: a.towers.map((t, i) => Math.max(t, b.towers[i] ?? 0)), guards: Math.max(a.guards, b.guards), drones0: Math.max(a.drones0, b.drones0) });
function chainOf(m: LevelModel, fit: Fit, skill: number, cls: DefenceClass | undefined, fixed?: Plan, buys = false): { gate: number[]; base: number[] } {
  const key = JSON.stringify([fit, skill, cls, buys ? "buys" : fixed ?? null]), c = chainCache.get(m) ?? new Map<string, { gate: number[]; base: number[] }>(); chainCache.set(m, c);
  const hit = c.get(key); if (hit) return hit;
  const ws = m.cp.manifest.waves as unknown[], pool: Record<string, number> = {}, out = { gate: [] as number[], base: [] as number[] };
  let base = m.baseHp, cur = emptyPlan(m);
  for (let j = 0; j < ws.length; j++) {
    const w0 = waveOf(m, j), g = pool[w0.lane] ?? m.gateHp, w = { ...w0, gate0: g, base0: base };
    out.gate.push(g); out.base.push(base);
    let plan = buys ? undefined : fixed;
    if (!plan) { const k = cls ?? "tower", need = needOf(m, fit, skill, w, k, 0); plan = need.feasible ? need.plan : fullPlan(m, fit, w, k); if (buys) plan = cur = mergePlan(cur, plan); }
    const o = runWave(m, fit, skill, plan, w, cls);
    pool[w.lane] = o.gateLeft; if (fit.baseCarry === true) base = o.baseLeft ?? base;
  }
  c.set(key, out);
  return out;
}
export function gateChain(m: LevelModel, fit: Fit, skill: number, cls: DefenceClass | undefined, fixed?: Plan, buys = false): number[] { return chainOf(m, fit, skill, cls, fixed, buys).gate; }
export function baseChain(m: LevelModel, fit: Fit, skill: number, cls: DefenceClass | undefined, fixed?: Plan, buys = false): number[] { return chainOf(m, fit, skill, cls, fixed, buys).base;
}
/** One scan row: wave `wi` at `gapTicks` (counts x `scale`, warlords (boss types) pinned as in the exp-guards warlord arm), the class alone plus the commander. `forced` = units the other waves already force.
 * The wave starts with its lane's gate as the earlier waves left it (#523, `gateChain`). */
export function scanRow(m: LevelModel, fit: Fit, skill: number, wi: number, cls: DefenceClass, gapTicks: number, forced = 0, scale = 1): ScanRow {
  const wave = { ...waveOf(m, wi, scale, gapTicks, Object.keys(m.attackers).filter((t) => t.startsWith("boss"))), gate0: gateChain(m, fit, skill, cls)[wi], base0: baseChain(m, fit, skill, cls)[wi] }, need = needOf(m, fit, skill, wave, cls, 0);
  const plan = need.feasible ? need.plan : fullPlan(m, fit, wave, cls), lambda = TPS / gapTicks;
  const o = runWave(m, fit, skill, plan, wave, cls), head = wave.counts[0]?.[0] ?? "raider_humanoid";
  let lWalk = 0; for (const [t, n] of wave.counts) lWalk = Math.max(lWalk, Math.min(n, lambda * approachS(m, plan, wave, t)));
  const K = rate(m, fit, skill, plan, head, 0, cls, wave.lane), extra = Math.max(0, need.units - forced);
  const cost = need.feasible && extra > 0 ? costOf(m, wave, cls, need.units, 0, fit) - costOf(m, wave, cls, Math.min(forced, need.units), 0, fit) : need.feasible ? 0 : Infinity;
  return { gapTicks, lambda, counts: wave.counts.reduce((s, [, n]) => s + n, 0), units: need.units, feasible: need.feasible, extra, cost, peakLive: o.peakLive, lWalk, lPeak: o.liveAll ?? lWalk + o.peakLive,
    tCap: lambda > K ? Math.max(0, LIVE_CAP - lWalk) / (lambda - K) : Infinity, guardsLost: o.guardsLost };
}
/** Units of `cls` that the other waves force under the right-counter plan (sheet B4 F_-w): the largest Need_R among them. Towers: only the purchase steps whose tower
 * reaches this wave's path at its tier count (`towerReaches`, as `rate` and `towerOrder`; audit row 59: the old test matched the other wave's lane tag). Guards: 0 (replacements are S5's). */
export function forcedUnits(m: LevelModel, fit: Fit, skill: number, wi: number, cls: DefenceClass): number {
  if (cls === "guard") return 0;
  const lane = waveOf(m, wi).lane, ws = m.cp.manifest.waves as unknown[], ranges = m.inp.towerRange ?? [];
  let f = 0;
  for (let j = 0; j < ws.length; j++) {
    if (j === wi) continue; const w = { ...waveOf(m, j), gate0: gateChain(m, fit, skill, cls)[j], base0: baseChain(m, fit, skill, cls)[j] }; if (rightOf(w) !== cls) continue; // #523: from the gate as the earlier waves leave it
    const need = needOf(m, fit, skill, w, cls, 0);
    if (cls !== "tower") { f = Math.max(f, need.units); continue; }
    let u = 0; m.towers.forEach((tp, i) => { const tier = need.plan.towers[i] ?? 0; if (tier > 0 && towerReaches(m, tp, lane, ranges[tier - 1] ?? 0)) u += tier; });
    f = Math.max(f, u);
  }
  return f;
}

export interface WindowCell {
  level: string; wave: number; shape: string; lane: string; cls: DefenceClass; /** this class is the wave's intended counter */ right: boolean; skill: number; /** counts fixed (the window) or duration fixed (counts follow the rate) */ basis: "counts" | "duration";
  rows: ScanRow[]; forced: number;
  /** smallest rate (spawns/s) where the right counter has to buy more than the other waves force; null = never in the scan (`free`) or not the right counter */ lambdaLow: number | null;
  /** largest rate the class holds inside the caps (<= 30/s, lPeak < 200); null = holds nowhere */ lambdaHigh: number | null; highBy: "spawn-cap" | "unit-limit" | "live-cap" | "none";
  /** M needs the right counter and every wrong class priced; null while guards or drones (sim-only) are on either side */ margin: number | null; flags: Flag[];
}
const simOnlyCell = (m: LevelModel, wi: number, cls: DefenceClass, skill: number, basis: "counts" | "duration"): WindowCell => {
  const w = waveOf(m, wi);
  return { level: m.level, wave: wi, shape: w.shape ?? "-", lane: w.lane, cls, right: rightOf(w) === cls, skill, basis, rows: [], forced: 0, lambdaLow: null, lambdaHigh: null, highBy: "none", margin: null, flags: [SIM_ONLY_FLAG] };
};
/** The window of one class on one wave: scan gap ticks 1..60 (a rate wave: its peak rate 30 / g, ramp kept; waveOf) with the counts fixed (or the duration fixed: counts x manifest gap / gap), then read lambda_low / lambda_high and the flags. `force` runs a sim-only class. */
export function windowOf(m: LevelModel, fit: Fit, skill: number, wi: number, cls: DefenceClass, basis: "counts" | "duration" = "counts", force = false): WindowCell {
  if (SIM_ONLY.includes(cls) && !force) return simOnlyCell(m, wi, cls, skill, basis);
  const w0 = waveOf(m, wi), g0 = (m.cp.manifest.waves as ManifestWave[])[wi]!.rate !== undefined ? TPS / waveRate(m, wi) : Math.max(1, Math.round(((m.cp.manifest.waves as { gap?: number }[])[wi]!.gap ?? 1.1) * TPS)), forced = forcedUnits(m, fit, skill, wi, cls);
  const rows = GAP_SCAN.map((g) => scanRow(m, fit, skill, wi, cls, g, forced, basis === "duration" ? g0 / g : 1));
  const ok = rows.filter((r) => r.feasible && r.lPeak < LIVE_CAP), right = rightOf(w0) === cls, flags: Flag[] = [];
  const hi = ok.length ? ok.reduce((a, r) => (r.lambda > a.lambda ? r : a)) : null, top = rows[0]!;
  const lambdaHigh = hi ? hi.lambda : null;
  const highBy = !hi ? "none" : hi.gapTicks === 1 ? "spawn-cap" : (rows.find((r) => r.gapTicks === hi.gapTicks - 1)!.feasible ? "live-cap" : "unit-limit");
  const first = rows.filter((r) => r.feasible && r.extra > 0).reduce<ScanRow | null>((a, r) => (!a || r.lambda < a.lambda ? r : a), null);
  if (cls === "tower" && top.feasible) flags.push("tower-saturated");
  if (!hi) flags.push("no-window");
  if (right && hi && !first) flags.push("free");
  if (rows.some((r) => r.lPeak >= LIVE_CAP)) flags.push("live-cap");
  if (rows.some((r) => r.extra > 0 && r.feasible)) flags.push("afford-unchecked");
  if (cls === "guard" && rows.some((r) => r.guardsLost >= 1)) flags.push("deaths");
  return { level: m.level, wave: wi, shape: w0.shape ?? "-", lane: w0.lane, cls, right, skill, basis, rows, forced, lambdaLow: right && first ? first.lambda : null, lambdaHigh, highBy, margin: null, flags };
}
