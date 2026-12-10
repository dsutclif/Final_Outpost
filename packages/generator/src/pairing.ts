// Calculator A (defend rates plan S3, outpost-ops#518): the unit pairing table. A pure, game-wide function of the compiled
// content (the sim's own `compile`, so per-level pad costs and price growth flow through) and the combat trait bits.
// No randomness and no sim run: every rule below mirrors a sim line, cited, and tools/rates-s3-spot.ts runs the real sim
// to confirm the kill rates. Not wired into the level build path.
import { isDefence, padCost, TPS, type Compiled, type State } from "@fo/sim";

type PadEnt = Parameters<typeof padCost>[2];
type Hostile = Compiled["hostiles"][string];
/** Who fires the hit, as the sim's combat.ts `Attacker` names it: armour rules differ per kind. */
export type HitBy = "structure" | "resident" | "troop" | "player";
export type UnitKind = "tower" | "guard" | "drone" | "commander";

export interface PairingHit { damage: number; periodTicks: number; range: number }

export interface PadStep {
  /** The pad's `build` (or the hired role for a hire pad). */
  build: string;
  padId: string | null;
  /** Base cost in scrap on this level (null: the level has no such pad). */
  base: number | null;
  /** Advances the shared defence count (sim economy.ts isDefence). */
  defence: boolean;
}

export interface PairingUnit {
  id: string;
  kind: UnitKind;
  /** Content id it comes from: the structure, the guard role, or "player". */
  source: string;
  /** Tower tier or barracks level; null for guards and the commander. */
  level: number | null;
  by: HitBy;
  /** One entry per independent attack (the commander has melee and a ranged shot). */
  hits: PairingHit[];
  /** Health (null: it has none and cannot be attacked). */
  hp: number | null;
  targeted: boolean;
  notTargetedWhy: string | null;
  /** Bit 1 (never engage what it cannot hurt) applies to this unit; the commander fires at anything in reach. */
  engageRule: boolean;
  /** Units one purchase chain yields (a barracks keeps up to `max` drones). */
  perPurchase: number;
  /** Drones: ticks between new drones while a wave is live. */
  trainTicks: number | null;
  /** Pads bought in order to field this unit from nothing (tower tier 3 = tower, level 2, level 3). Empty: not bought. */
  pads: PadStep[];
}

export interface PairingAttacker {
  id: string;
  hp: number;
  armour: number;
  troopArmour: number;
  guardArmour: number;
  boss: boolean;
  shot: { range: number; damage: number; periodTicks: number } | null;
  lunge: { range: number; damage: number; windTicks: number; coolTicks: number } | null;
}

export interface Absorbed {
  targeted: boolean;
  why: string | null;
  /** World units (FP / 1000): the attacker's reach at people and the unit's own reach. */
  attackerRange: number;
  unitRange: number;
  /** The attacker hits this unit from beyond the unit's own reach. */
  outranged: boolean;
  shotsPerSec: number;
  shotLanded: number;
  /** Lunges per second while the unit stays inside lunge range (0 for attackers with no lunge). */
  lungesPerSec: number;
  lungeLanded: number;
  /** Damage per second at the unit inside lunge range (shots and lunges). */
  dps: number;
  /** "death" (guards under bit 16, drones) or "down" (guards without bit 16, the commander). */
  fall: "death" | "down" | null;
  hitsToFall: number | null;
  /** Seconds from the attacker's first action at contact (t = 0) to the hit that fells the unit, against one attacker. */
  timeToFallSec: number | null;
  /** The same outside lunge range (shots only). */
  timeToFallShotsOnlySec: number | null;
}

export interface CostAt {
  k: number;
  /** This unit's own (last) pad at count k. */
  stepScrap: number | null;
  /** The whole chain bought from count k on (k, k+1, ... for defence pads). */
  chainScrap: number | null;
}

export interface PairingRow {
  unit: string;
  attacker: string;
  /** Damage one hit lands after armour (the first hit kind for the commander; both of its hits land the same). */
  landed: number;
  /** Bit 1: the unit targets this attacker at all. */
  engage: boolean;
  /** Engages but lands 0 (bit 1 off): its fire is wasted. */
  wastesFire: boolean;
  shotsToKill: number | null;
  /** Ticks per kill in a steady stream of targets (each new target's first hit comes one period after the last kill). */
  killPeriodTicks: number | null;
  /** Kills per second per unit against a steady stream inside its reach. */
  killsPerSec: number;
  /** Seconds from the first hit to the kill on one attacker (first hit at t = 0). */
  timeToKillOneSec: number | null;
  absorbed: Absorbed;
  /** Scrap per unit of kill rate at each step k (null: no pad, or no kill rate). Uses kill rate per purchase (x perPurchase). */
  scrapPerKps: { k: number; step: number | null; chain: number | null }[];
}

export interface PairingTable {
  level: string;
  traits: number;
  defenceGrowthPm: number;
  units: PairingUnit[];
  attackers: PairingAttacker[];
  rows: PairingRow[];
  costs: Record<string, CostAt[]>;
  /** Waves that set a boss break-off percent (bossRetreat): boss rows assume full hp, so these waves need less. */
  bossRetreat: { wave: number; pct: number }[];
}

export interface PairingOptions {
  /** A label for the table (the compiled params carry no level id). */
  level?: string;
  /** Trait bits to evaluate (default: the compiled `defense.traits`, i.e. `combat.traits` through combatTraits). */
  traits?: number;
  /** Purchase steps k on the shared count to price (default 0..20). */
  steps?: number[];
}

const W = (fp: number): number => fp / 1000;
const round = (x: number, d = 4): number => Math.round(x * 10 ** d) / 10 ** d;

/** Mirror of sim combat.ts `landed` (lines 10-16): armour off every hit except a piercing guard's (bit 2); troop armour off drone
 * hits; guardArmour off guard hits (bit 4). Never below 0. Pinned against the sim's own function in test/pairing.test.ts. */
export function landedHit(h: Pick<Hostile, "armour" | "troopArmour" | "guardArmour">, dmg: number, by: HitBy, traits: number): number {
  const pierce = by === "resident" && (traits & 2) !== 0;
  const gA = by === "resident" && (traits & 4) !== 0 ? h.guardArmour : 0;
  return Math.max(0, dmg - (pierce ? 0 : h.armour) - (by === "troop" ? h.troopArmour : 0) - gA);
}

const NOT_TARGETED_STRUCTURE =
  "hostiles only pick people: pickPerson (sim defense.ts:484-497) looks at guards, drones and then the commander; fireShot (548-585) and lungeDash (587-601) hit only those, the gate or the base; structures have no hp (compile.ts:437)";

function padsFor(cp: Compiled, chain: { build: string; hire?: boolean }[]): PadStep[] {
  const ents = Object.values(cp.entityById) as PadEnt[];
  return chain.map(({ build, hire }) => {
    const e = ents.find((x) => (hire ? x.type === "pad.hire" && x.role.role === build : x.type === "pad.build" && x.build === build));
    return { build, padId: e ? String((e as { id?: string }).id ?? "") : null, base: e ? e.cost["res.salvage"] ?? 0 : null, defence: e ? isDefence(cp, e) : false };
  });
}

/** Scrap of one pad at shared count n, through the sim's own padCost (economy.ts:48-63). The automation count is 0: every
 * defence pad prices on defenceBought, and a pad that is neither (a barracks base build) is flat. */
function priceAt(cp: Compiled, padId: string, n: number): number {
  const e = cp.entityById[padId] as PadEnt;
  return padCost({ defenceBought: n, automation: 0 } as unknown as State, cp, e)["res.salvage"] ?? 0;
}

/** Scrap for a unit at step k: its own last pad at count k, and the whole chain bought from k (each defence pad advances the count). */
export function costAt(cp: Compiled, u: PairingUnit, k: number): CostAt {
  if (u.pads.length === 0 || u.pads.some((p) => p.padId === null)) return { k, stepScrap: null, chainScrap: null };
  let n = k, chain = 0;
  for (const p of u.pads) {
    chain += priceAt(cp, p.padId!, n);
    if (p.defence) n++;
  }
  return { k, stepScrap: priceAt(cp, u.pads[u.pads.length - 1]!.padId!, k), chainScrap: chain };
}

function unitsOf(cp: Compiled): PairingUnit[] {
  const units: PairingUnit[] = [];
  const placed = new Set<string>(Object.values(cp.entityById).map((e) => e.type));
  for (const [id, s] of Object.entries(cp.structures)) {
    // Towers: one row per tier. Fire period = tier.rateTicks exactly: the shot resets s.acc to it and stepDown counts it to 0 (defense.ts:336-347).
    if (s.tiers) s.tiers.forEach((t, i) => {
      const chain = [{ build: id }, ...Array.from({ length: i }, (_, j) => ({ build: `${id}.t${j + 2}` }))];
      units.push({ id: `tower.t${i + 1}`, kind: "tower", source: id, level: i + 1, by: "structure", hits: [{ damage: s.damage, periodTicks: t.rateTicks, range: W(t.range) }],
        hp: null, targeted: false, notTargetedWhy: NOT_TARGETED_STRUCTURE, engageRule: true, perPurchase: 1, trainTicks: null, pads: padsFor(cp, chain) });
    });
    // Drones: one row per barracks level that changes drone stats; content has one set of troop stats, live from fromLevel on (defense.ts:380).
    // Fire period = attackTicks (t.acc reset on each shot, defense.ts:403-406). A pre-placed barracks needs only its upgrades.
    if (s.troops) {
      const T = s.troops;
      const ups = Array.from({ length: Math.max(0, T.fromLevel - 1) }, (_, j) => ({ build: `${id}.t${j + 2}` }));
      const chain = placed.has(id) ? ups : [{ build: id }, ...ups];
      units.push({ id: `drone.l${T.fromLevel}`, kind: "drone", source: id, level: T.fromLevel, by: "troop", hits: [{ damage: T.damage, periodTicks: T.attackTicks, range: W(T.attackRange) }],
        hp: T.hp, targeted: true, notTargetedWhy: null, engageRule: true, perPurchase: T.max, trainTicks: T.everyTicks, pads: padsFor(cp, chain) });
    }
  }
  // Guards: every guard role with health. Fire period = attackTicks: ready() resets r.acc on each shot while a foe is in reach (residents.ts:72-77, 219).
  const guardRoles = Object.entries(cp.roles).filter(([, r]) => r.behavior === "guard" && r.hp > 0);
  for (const [id, r] of guardRoles) {
    units.push({ id: guardRoles.length > 1 ? `guard.${id}` : "guard", kind: "guard", source: id, level: null, by: "resident", hits: [{ damage: r.damage, periodTicks: r.attackTicks, range: W(r.attackRange) }],
      hp: r.hp, targeted: true, notTargetedWhy: null, engageRule: true, perPurchase: 1, trainTicks: null, pads: padsFor(cp, [{ build: id, hire: true }]) });
  }
  // The commander (reference row): melee and a ranged shot on their own cooldowns (player.ts:167-199); targets anything in reach
  // (nearestHostile without the bit-1 filter, player.ts:173 and 186). Hit only when no guard or drone is in the attacker's reach (pickPerson).
  const P = cp.player;
  units.push({ id: "commander", kind: "commander", source: "player", level: null, by: "player",
    hits: [{ damage: P.attackDamage, periodTicks: P.attackTicks, range: W(P.attackRange) }, ...(P.rangedRange > 0 ? [{ damage: P.attackDamage, periodTicks: P.rangedTicks, range: W(P.rangedRange) }] : [])],
    hp: P.hp, targeted: true, notTargetedWhy: null, engageRule: false, perPurchase: 1, trainTicks: null, pads: [] });
  return units;
}

function attackersOf(cp: Compiled): PairingAttacker[] {
  return Object.entries(cp.hostiles).map(([id, h]) => ({
    id, hp: h.hp, armour: h.armour, troopArmour: h.troopArmour, guardArmour: h.guardArmour, boss: h.boss,
    shot: h.shotRange > 0 ? { range: W(h.shotRange), damage: h.shotDamage, periodTicks: h.shotTicks } : null,
    // A lunge hits for the hostile's own damage (lungeDash -> hurt, defense.ts:587-601).
    lunge: h.lungeRange > 0 ? { range: W(h.lungeRange), damage: h.damage, windTicks: h.lungeWindTicks, coolTicks: h.lungeCoolTicks } : null,
  }));
}

/** Hit ticks of the commander's two attacks on a target that stays in reach (player.ts:167-199): a melee hit on a hostile ends
 * the tick, so a ranged shot due that tick slips one tick. Returns hit ticks in [0, n). */
function commanderHitTicks(cp: Compiled, inMelee: boolean, n: number): number[] {
  const P = cp.player, out: number[] = [];
  let atk = 0, shot = 0;
  for (let t = 0; t < n; t++) {
    atk = atk > 0 ? atk - 1 : 0;
    shot = shot > 0 ? shot - 1 : 0;
    if (inMelee && atk <= 0) { out.push(t); atk = P.attackTicks; continue; }
    if (shot > 0 || P.rangedRange <= 0) continue;
    out.push(t); shot = P.rangedTicks;
  }
  return out;
}

/** Hit ticks of one hostile at a person who stays in reach, following the per-hostile order in stepDefense (defense.ts:247-266):
 * both cooldowns step down; a wind-up (and the dash tick) skips the shot; a lunge starts when its cooldown is 0 and the person is in
 * lunge range; otherwise a ready shot fires. Returns the hits in [0, n). */
function hostileHits(a: PairingAttacker, inLunge: boolean, n: number): { t: number; d: number; lunge: boolean }[] {
  const out: { t: number; d: number; lunge: boolean }[] = [];
  let shotCd = 0, lungeCd = 0, windup = 0;
  for (let t = 0; t < n; t++) {
    shotCd = shotCd > 0 ? shotCd - 1 : 0;
    lungeCd = lungeCd > 0 ? lungeCd - 1 : 0;
    if (a.lunge) {
      if (windup > 0) { windup--; if (windup === 0) { lungeCd = a.lunge.coolTicks; out.push({ t, d: a.lunge.damage, lunge: true }); } continue; }
      if (inLunge && lungeCd <= 0) { windup = Math.max(1, a.lunge.windTicks); continue; }
    }
    if (a.shot && shotCd <= 0) { shotCd = a.shot.periodTicks; out.push({ t, d: a.shot.damage, lunge: false }); }
  }
  return out;
}

/** Hits until the unit falls, and its fall kind, following hitGuard (guards.ts:49-72), hurt for drones (defense.ts:502-515) and
 * damagePlayer/afterHpLoss for the commander (defense.ts:517-533, commander.ts:29-45). Null: it never falls to these hits. */
function fallAfter(cp: Compiled, u: PairingUnit, traits: number, dmgs: number[]): { hits: number; fall: "death" | "down" } | null {
  if (u.hp === null) return null;
  const hpMax = u.hp;
  let hp = hpMax;
  for (let i = 0; i < dmgs.length; i++) {
    const d = dmgs[i]!;
    if (u.kind === "guard") {
      if ((traits & 16) !== 0) { hp -= d; if (hp <= 0) return { hits: i + 1, fall: "death" }; continue; }
      hp = Math.max(1, hp - d);
      if (hp * 100 <= cp.guards.downPct * hpMax) return { hits: i + 1, fall: "down" };
    } else if (u.kind === "drone") {
      hp -= d; if (hp <= 0) return { hits: i + 1, fall: "death" };
    } else {
      hp = Math.max(0, hp - d);
      const down = cp.player.mode === "medic" ? hp * 100 <= cp.player.downPct * hpMax : hp <= 0;
      if (down) return { hits: i + 1, fall: "down" };
    }
  }
  return null;
}

const WINDOW = 30 * TPS * 20; // 18,000 ticks = 600 s (10 minutes, not 20): a periodic count over it is off by at most one event, <= 1/600 per s (about 0.3% of a 1.5 s shot rate), so start-up is noise in the cadence rates

function absorbedBy(cp: Compiled, u: PairingUnit, a: PairingAttacker, traits: number): Absorbed {
  const unitRange = Math.max(...u.hits.map((h) => h.range));
  const attackerRange = a.shot?.range ?? 0;
  const base: Absorbed = { targeted: u.targeted, why: u.notTargetedWhy, attackerRange, unitRange, outranged: attackerRange > unitRange,
    shotsPerSec: 0, shotLanded: a.shot?.damage ?? 0, lungesPerSec: 0, lungeLanded: a.lunge?.damage ?? 0, dps: 0, fall: null, hitsToFall: null, timeToFallSec: null, timeToFallShotsOnlySec: null };
  if (!u.targeted) return { ...base, outranged: false };
  // People take a hostile's shot and lunge damage whole: no armour on guards, drones or the commander (hitGuard, hurt, damagePlayer).
  const both = hostileHits(a, true, WINDOW), shots = hostileHits(a, false, WINDOW);
  const sec = WINDOW / TPS;
  const lungeN = both.filter((h) => h.lunge).length;
  const fallBoth = fallAfter(cp, u, traits, both.map((h) => h.d));
  const fallShots = fallAfter(cp, u, traits, shots.map((h) => h.d));
  return { ...base, shotsPerSec: round((both.length - lungeN) / sec), lungesPerSec: round(lungeN / sec), dps: round(both.reduce((s, h) => s + h.d, 0) / sec),
    fall: fallBoth?.fall ?? fallShots?.fall ?? null, hitsToFall: fallBoth?.hits ?? null,
    timeToFallSec: fallBoth ? round(both[fallBoth.hits - 1]!.t / TPS, 3) : null,
    timeToFallShotsOnlySec: fallShots ? round(shots[fallShots.hits - 1]!.t / TPS, 3) : null };
}

function rowOf(cp: Compiled, u: PairingUnit, a: PairingAttacker, traits: number, costs: CostAt[]): PairingRow {
  const hit = u.hits[0]!;
  const landed = landedHit(a, hit.damage, u.by, traits);
  // Bit 1 (combat.ts:24-25 engages, used by nearestHostile for towers, guards and drones): no target it cannot hurt.
  const engage = !u.engageRule || (traits & 1) === 0 || landed > 0;
  const absorbed = absorbedBy(cp, u, a, traits);
  const none = { landed, engage, wastesFire: engage && landed === 0, shotsToKill: null, killPeriodTicks: null, killsPerSec: 0, timeToKillOneSec: null, absorbed,
    scrapPerKps: costs.map((c) => ({ k: c.k, step: null, chain: null })) };
  if (!engage || landed === 0) return { unit: u.id, attacker: a.id, ...none };
  const shotsToKill = Math.ceil(a.hp / landed);
  let killPeriodTicks: number, oneTicks: number;
  if (u.kind === "commander") {
    // Two cadences: kills = hits / shotsToKill over a long window (both hits land the same, attackDamage).
    const ticksIn = commanderHitTicks(cp, true, WINDOW);
    killPeriodTicks = (WINDOW * shotsToKill) / ticksIn.length;
    oneTicks = ticksIn[shotsToKill - 1]! - ticksIn[0]!;
  } else {
    killPeriodTicks = shotsToKill * hit.periodTicks;
    oneTicks = (shotsToKill - 1) * hit.periodTicks;
  }
  const killsPerSec = TPS / killPeriodTicks;
  const perPurchase = killsPerSec * u.perPurchase;
  return { unit: u.id, attacker: a.id, landed, engage, wastesFire: false, shotsToKill, killPeriodTicks: round(killPeriodTicks, 3), killsPerSec: round(killsPerSec), timeToKillOneSec: round(oneTicks / TPS, 3), absorbed,
    scrapPerKps: costs.map((c) => ({ k: c.k, step: c.stepScrap === null ? null : round(c.stepScrap / perPurchase, 3), chain: c.chainScrap === null ? null : round(c.chainScrap / perPurchase, 3) })) };
}

/** The pairing table for one compiled level (or compiled defaults): every defence unit against every hostile type. */
export function pairingTable(cp: Compiled, opts: PairingOptions = {}): PairingTable {
  const traits = opts.traits ?? cp.defense.traits;
  const steps = opts.steps ?? Array.from({ length: 21 }, (_, i) => i);
  const units = unitsOf(cp), attackers = attackersOf(cp);
  const costs: Record<string, CostAt[]> = {};
  for (const u of units) costs[u.id] = steps.map((k) => costAt(cp, u, k));
  const rows: PairingRow[] = [];
  for (const u of units) for (const a of attackers) rows.push(rowOf(cp, u, a, traits, costs[u.id]!));
  const bossRetreat = cp.waves.flatMap((w, i) => (w.retreatPct !== undefined ? [{ wave: i + 1, pct: w.retreatPct }] : []));
  return { level: opts.level ?? "", traits, defenceGrowthPm: cp.pads.defenceGrowthPm, units, attackers, rows, costs, bossRetreat };
}

/** The commander's kill rate when the target is beyond melee reach (ranged shot only), for the reference notes. */
export function commanderRangedKps(cp: Compiled, a: PairingAttacker, traits: number): number {
  const landed = landedHit(a, cp.player.attackDamage, "player", traits);
  if (landed === 0 || cp.player.rangedRange <= 0) return 0;
  return round(TPS / (Math.ceil(a.hp / landed) * cp.player.rangedTicks));
}
