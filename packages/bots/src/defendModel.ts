import type { Content, Manifest } from "@fo/content";
import { combatTraits, interleaveTypes, LIVE_HOSTILE_BUDGET, padCost, waveSpawnTicks, type Compiled, type State } from "@fo/sim";

// P9 attack-defence model, v0 (BACKLOG #16). A pure function of a defend manifest and the content tables:
// a small per-lane simulation of defender damage per second against attackers in flight, reinvesting the
// scrap the kills drop. Output is the pressure ratio rho = damage dealt to what can be lost (gate hp, then
// base health) / that total; rho < 1 is a win. No sim imports: floats are fine here (generator, not sim).
//
// Fitted numbers (see DEFEND_FIT and docs/RELEASE-2.md): eta (overkill/pickup loss on bought dps), presence
// (share of time the commander is shooting), and one skill discount per bot rung. Efficiency e_k per tier
// is not fitted: it comes straight from the price list (dps gained / scrap) in the manifest's pads.

export interface DefendFit {
  /** Multiplier on tower and guard dps (overkill, out-of-range shots, leashing). */
  eta: number;
  /** Commander's average share of time shooting at the lane. */
  presence: number;
  /** Per rung: share of eta and presence a bot of that skill realises (good = 1). */
  skill: Record<string, number>;
  /** Guards the buyer can field (idle residents are the limit in play). */
  guardsMax: number;
  /** Distance attackers walk under fire before contact (tower range less stand-off, plus guard sorties). */
  reach: number;
}

/** Fitted 2026-11-08 on 13 defend levels x 5 rungs of engine 0.21.0 (tools/fit-defend-model.ts): RMSE 0.27 in-sample, 0.32 leave-one-level-out, r 0.76. */
export const DEFEND_FIT: DefendFit = {
  eta: 0.608, presence: 0.962, guardsMax: 4, reach: 102,
  skill: { good: 1, average: 0.982, weak: 0.914, novice: 0.793, floor: 0.756 },
};

/**
 * Traits bit 16 (guards die; S6 outpost-ops#521), fight model only. Seconds from a guard's death until its replacement settler can be hired (the settler
 * is sent from the spawn at the core's south edge and walks round the wall to a wall gate: inside the wall 13.6-15.4 s after the death; gated levels add
 * the wait for the commander to admit it, which overlaps the walk), and from that moment until the new guard is operational (pad dwell and payment
 * about 1.1 s, then the walk to its post, 3.4-4.0 s). Sources (fo-tune-data/defend-rates, S6-REPORT.md):
 *   walkUp 14.4: S2-audit section 6, settler inside the wall on Levels 10/15/21 (15.40, 14.43, 13.57), median. Measured, commander waiting for it.
 *   gated 15.6: 13.0 s walk after admission (S2-audit section 9, median of 14.74, 12.5, 12.97) + 2.6 s queue wait (S6 after.jsonl, Level 10 gated arm, median
 *     for all three bots, 5 seeds). The two overlap in play, so this is the upper side; the wait has a tail (p90 31.5 s for the guards-only bot).
 *   post 4.6: S2-audit section 6, inside the wall to operational (5.13, 4.34, 4.63), median.
 * Not measured: a commander far from the gate or the pad (the wait grows by his walk).
 */
export const GUARD_DEATH_LAGS = { walkUp: 14.4, gated: 15.6, post: 4.6 };

type Json = Record<string, any>;
interface Buy { id: string; cost: number; dps: number; kind: "tower" | "guard"; tower?: number; tier?: number; wave: number; /** the pad's own cost (salvage, coin), priced by the sim's padCost under bit 16 */ base?: Record<string, number> }
interface Body { hp0?: number; shot?: number; gun?: number; type?: string; hp: number; enter: number; speed: number; dmg: number; drop: number; contactAt: number; armour: number; troopArmour: number; guardArmour?: number }

export interface DefendInput {
  /** S8 rate waves: `rate`/`ramp`/`rampFrom` as in the manifest, `at` = each body's spawn offset from the wave start in seconds (the sim's waveSpawnTicks / 30, bodies in
   * interleaveTypes order) and `gap` = their mean spacing. Without `rate`, body k spawns at k * gap (the old expression). */
  waves: { t: number; gap: number; side: string; rate?: number; ramp?: number; rampFrom?: number; at?: number[]; bodies: { hp: number; speed: number; dmg: number; drop: number; armour: number; troopArmour: number; guardArmour?: number; /** attacker type and its shots per second at people (fight model) */ type?: string; shot?: number; /** its shot alone (damage per second at a gate or the base; no lunge), fight model */ gun?: number }[] }[];
  /** Damage per hit of each defence class; the sim takes armour (and, for troops, troopArmour) off every hit (combat.ts hitHostile). */
  hit: { tower: number; guard: number; drone: number; player: number };
  /** Counter traits under test (sim compile.ts defense.traits): 1 = units ignore attackers they cannot hurt, 2 = guards pierce armour. */
  traits?: number;
  buys: Buy[];
  /** Guard price list entry (repeatable). */
  guard: { cost: number; growth: number; dps: number; base?: Record<string, number> } | null;
  start: number;
  gateHp: number;
  baseHp: number;
  baseHit: number;
  gateHit: number;
  quiet: number;
  reach: number;
  laneLen: Record<string, number>;
  playerDps: number;
  innerWalk: number;
  /** defense.maxLive and defense.overlapMin (S1): waves on the field at once, and the least seconds between two starts. 1 = one at a time. */
  maxLive: number;
  /** Idle colonists the level starts with: the guards a buyer can train (fight model; the fit's fixed guardsMax is the old rule). */
  colonists?: number;
  /** Damage a guard takes before it goes down (role hp less the down share, content guards.downPct) and the hit points of a barracks troop (fight model). */
  guardDown?: number;
  troopHp?: number;
  overlapMin: number;
  /** defense.gateHitters: bodies that work one gate at once (fight model). */
  gateHitters?: number;
  /** Fight model: where each tower stands against its lane (by tower index): the lane it serves (nearest gate), s0 = its distance out along the lane
   *  from the gate, d = its distance off the lane line, gate = its distance to the gate; and the range of each tier. A tower hits a body only inside
   *  its range: on the road while |s - s0| <= sqrt(r^2 - d^2), at the gate while gate < r (sim defense.ts: nearestHostile within tier.range). */
  towerGeo?: { lane: string; s0: number; d: number; gate: number }[];
  towerRange?: number[];
  /** The barracks Lv2 pad (S0 "drones"): price and the troops it trains (one per `every` s, up to `max`, `dps` each). */
  drone: { id: string; cost: number; every: number; max: number; dps: number; base?: Record<string, number> } | null;
  /** Bit 16 (S6): a guard's whole health pool (role hp): it dies at 0, with no down line, heal or revive. */
  guardHp?: number;
  /** Bit 16: the level has an arrivals gate (death settlers queue there for admission) rather than walk-up settlers. */
  gated?: boolean;
  /** Bit 16: pads.defenceGrowth in per-mille (as compile.ts) and the coin rate, for the sim's padCost on the shared defence count. */
  defenceGrowthPm?: number;
  coinRate?: number;
}

/** The fixed defence strategies the generator probes (spec section 2): the order the model buys in. */
export type ModelStrategy = "turrets_first" | "guards_first" | "drones_first";
/** Start the run from a live state (defend S3): time, wallet, pads already built (by pad id), guards fielded, drone upgrade built, waves already started; `waves` stops after that many more waves have cleared. */
export interface ModelFrom { t: number; scrap: number; bought: ReadonlySet<string>; guards: number; drone: boolean; waveIdx: number; waves?: number; /** fight model: guards hired so far (the price steps), hires left (idle colonists), live drone troops, a medic is hired */ hires?: number; hiresLeft?: number; troops?: number; medic?: boolean; /** bit 16: the sim's shared defence count (st.defenceBought); else hires + pads bought + drone */ defenceBought?: number }
export interface PredictOptions { from?: ModelFrom; dt?: number; strategy?: ModelStrategy | undefined; /** Multiplies every wave's attacker count (breaking-volume probe). */ volume?: number; /** Per-wave multipliers (wave index from 0; missing = `volume`), the defend gap placement (S4). */ volumes?: number[]; /** Replaces fit.eta (per-strategy fit). */ eta?: number;
  /**
   * The fight model (Phase 0 A, 2026-12-01; off = the fitted v0 model the generator and its fixtures use). Armour and overkill together set the share of a hit
   * that lands (a 3-damage guard hit on a 1-hp mite lands 1/3); attackers within reach shoot the defenders' people (guards and drone troops share the fire by
   * head count): a guard goes down after `guardDown` damage and is lost without a medic (back after 15 s with one), a troop dies at `troopHp`; guards can be
   * hired only while colonists are left (inp.colonists, not a fixed 4); troops start from the live count and grow one per `every` s while the barracks stands.
   */
  fight?: boolean;
  /** Buy only this defence class (the counter check: which class holds a wave). */
  only?: "tower" | "guard" | "drone";
  /** Bit 16, fight model: seconds from a death to its settler being hireable, and from a hire to the guard being operational (default GUARD_DEATH_LAGS). */
  replaceLag?: number; postLag?: number }

/** Outward direction of each lane from its gate (map y grows south). */
const SIDE_OUT: Record<string, [number, number]> = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };

const towerDps = (c: Content, tier: number): number => {
  const t = c.structures["struct.ranged_defense"]?.tiers as { rate: number }[] | undefined;
  const dmg = Number((c.structures["struct.ranged_defense"] as Json | undefined)?.["damage"] ?? 1);
  return t && t[tier - 1] ? dmg / t[tier - 1]!.rate : 0;
};

/** Read what the model needs from a manifest (the price list comes from its pads, not a level-wide counter). */
/** S8: a rate wave's spawn offsets from its start in seconds for `n` spawns, through the sim's one schedule (waveSpawnTicks / 30). */
export function rateOffsets(w: { rate: number; ramp?: number | undefined; rampFrom?: number | undefined }, n: number): number[] {
  return waveSpawnTicks({ n, gapTicks: 0, rate: w.rate, ramp: w.ramp, rampFrom: w.rampFrom }).map((x) => x / 30);
}
/** S8: the mean spacing of a schedule in seconds (a single spawn: 1 / rate). */
export const meanSpacing = (at: number[], rate: number): number => (at.length > 1 ? at[at.length - 1]! / (at.length - 1) : 1 / rate);

export function defendInput(m: Manifest, c: Content, coinRate = 0): DefendInput {
  const mm = m as unknown as Json;
  const ents: Json[] = mm["entities"] ?? [];
  const D = (k: string, d: number) => Number(mm["params"]?.[k] ?? c.defaults[k] ?? d);
  const ring = ents.find((e) => e["type"] === "barrier.line");
  const W = Number(mm["map"]?.w ?? 1200), H = Number(mm["map"]?.h ?? 1600);
  const core = ents.find((e) => e["type"] === "sink.core");
  const gates: number[] = ring?.["gates"] ?? [];
  const laneLen: Record<string, number> = {};
  const gatePt: Record<string, [number, number]> = {};
  const pts: number[][] = ring?.["points"] ?? [];
  for (const gi of gates) {
    const a = pts[gi]!, b = pts[(gi + 1) % pts.length]!;
    const x = (a[0]! + b[0]!) / 2, y = (a[1]! + b[1]!) / 2;
    const side = Math.abs(y - H / 2) >= Math.abs(x - W / 2) ? (y < H / 2 ? "n" : "s") : (x < W / 2 ? "w" : "e");
    laneLen[side] = side === "n" ? y : side === "s" ? H - y : side === "w" ? x : W - x;
    gatePt[side] = [x, y];
  }
  const buys: Buy[] = [];
  const towerGeo: NonNullable<DefendInput["towerGeo"]> = [];
  const towers = new Map<string, number>();
  let guard: DefendInput["guard"] = null;
  let drone: DefendInput["drone"] = null;
  const hunt = c.roles["role.defender"] as Json | undefined;
  for (const e of ents) {
    // coinRate > 0 (the bots, S3): coin-priced towers count as salvage at that rate; the generator leaves it 0 and sees them as free, as before
    const cost = Number(e["cost"]?.["res.salvage"] ?? 0) + (coinRate > 0 ? Number(e["cost"]?.["res.currency"] ?? 0) / coinRate : 0);
    const base: Record<string, number> = { "res.salvage": Number(e["cost"]?.["res.salvage"] ?? 0), ...(coinRate > 0 ? { "res.currency": Number(e["cost"]?.["res.currency"] ?? 0) } : {}) };
    if (e["type"] === "pad.hire" && c.roles[e["role"]?.role]?.behavior === "guard" && cost > 0) {
      const dps = hunt ? Number(hunt["damage"] ?? 1) / Number(hunt["attackInterval"] ?? 0.7) : 1.4;
      guard = { cost, growth: D("pads.defenceGrowth", 1), dps, base };
    } else if (e["type"] === "pad.build" && e["build"] === "struct.barracks.t2" && cost > 0) {
      // barracks troops (content structures.struct.barracks.troops: every 5 s, at most 16, 1 damage per second each)
      const bs = c.structures["struct.barracks"] as Json | undefined, tr = bs?.["troops"] as Json | undefined;
      drone = { id: String(e["id"]), cost, base, every: Number(tr?.["every"] ?? 5), max: Number(tr?.["max"] ?? 16), dps: Number(tr?.["damage"] ?? 1) / Number(tr?.["attackInterval"] ?? 1) };
    } else if (e["type"] === "pad.build" && String(e["build"] ?? "").startsWith("struct.ranged_defense") && cost > 0) {
      const tier = e["build"] === "struct.ranged_defense" ? 1 : Number(String(e["build"]).slice(-1));
      const id = String(e["target"] ?? e["id"]);
      const idx = tier === 1 ? towers.size : (towers.get(id) ?? 0);
      if (tier === 1) {
        towers.set(String(e["id"]), idx);
        const at = (e["site"] ?? e["at"]) as number[] | undefined;
        const near = at ? Object.entries(gatePt).sort(([, a], [, b]) => Math.hypot(a[0] - at[0]!, a[1] - at[1]!) - Math.hypot(b[0] - at[0]!, b[1] - at[1]!))[0] : undefined;
        if (at && near) {
          const [side, g] = near, u = SIDE_OUT[side] ?? [0, -1], vx = at[0]! - g[0], vy = at[1]! - g[1], s0 = vx * u[0] + vy * u[1];
          towerGeo[idx] = { lane: side, s0, d: Math.hypot(vx - s0 * u[0], vy - s0 * u[1]), gate: Math.hypot(vx, vy) };
        }
      }
      const gain = towerDps(c, tier) - (tier > 1 ? towerDps(c, tier - 1) : 0);
      buys.push({ id: String(e["id"]), cost, dps: gain, kind: "tower", tower: idx, tier, wave: Number(e["requires"]?.wave ?? 0), base });
    }
  }
  const bodyOf = (k: string) => {
    const h = c.hostiles[k] as Json;
    const drop = Number(h["drops"]?.["res.salvage"] ?? 0);
    const shot = (h["shot"] ? Number(h["shot"].damage ?? 0) / Math.max(0.05, Number(h["shot"].interval ?? 1)) : 0) + (h["lunge"] ? Number(h["damage"] ?? 1) / Math.max(0.05, Number(h["lunge"].cooldown ?? 2)) : 0);
    const gun = h["shot"] ? Number(h["shot"].damage ?? 0) / Math.max(0.05, Number(h["shot"].interval ?? 1)) : undefined;
    return { hp: Number(h["hp"]), speed: Number(h["speed"]), dmg: Number(h["damage"] ?? 1), drop, armour: Number(h["armour"] ?? 0), troopArmour: Number(h["troopArmour"] ?? 0), guardArmour: Number(h["guardArmour"] ?? 0), type: k, shot, ...(gun !== undefined ? { gun } : {}) };
  };
  const waves = ((mm["waves"] ?? []) as Json[]).map((w): DefendInput["waves"][number] => {
    const counts = w["counts"] as Record<string, number>;
    if (w["rate"] === undefined) return { t: Number(w["t"]), gap: Number(w["gap"] ?? 0.5), side: String(w["side"] ?? "n"), bodies: Object.entries(counts).flatMap(([k, n]) => Array.from({ length: n }, () => bodyOf(k))) };
    // S8 rate wave: the game's spawn order and offsets (compile.ts builds the same table with the same two helpers)
    const sched = { rate: Number(w["rate"]), ...(w["ramp"] !== undefined ? { ramp: Number(w["ramp"]) } : {}), ...(w["rampFrom"] !== undefined ? { rampFrom: Number(w["rampFrom"]) } : {}) };
    const order = interleaveTypes(counts), at = rateOffsets(sched, order.length);
    return { t: Number(w["t"]), gap: meanSpacing(at, sched.rate), side: String(w["side"] ?? "n"), ...sched, at, bodies: order.map(bodyOf) };
  });
  const pr = D("player.rangedInterval", 0.6);
  return {
    waves, buys, guard,
    traits: combatTraits(String(mm["id"] ?? ""), mm["params"] as Record<string, number> | undefined, c),
    hit: { tower: Number((c.structures["struct.ranged_defense"] as Json | undefined)?.["damage"] ?? 1), guard: Number(hunt?.["damage"] ?? 1), drone: Number(((c.structures["struct.barracks"] as Json | undefined)?.["troops"] as Json | undefined)?.["damage"] ?? 1), player: Number(c.defaults["player.attackDamage"] ?? 1) },
    start: D("start.currency", 0),
    gateHp: gates.length ? Number((c.structures["struct.gate"] as Json)["hp"]) * 1 : 0,
    baseHp: D("meters.baseHealth", 15), baseHit: D("defense.baseHitInterval", 1.6), gateHit: D("defense.barrierHitInterval", 1),
    quiet: D("defense.waveQuiet", 8), reach: 100, laneLen: Object.keys(laneLen).length ? laneLen : { n: core ? Number(core["at"][1]) : 600 },
    playerDps: 1 / pr, innerWalk: 4, colonists: ((mm["people"] ?? []) as Json[]).filter((p) => p["role"] === "idle").length,
    guardDown: hunt ? Math.ceil(Number(hunt["hp"] ?? 15) * (1 - Number(c.defaults["guards.downPct"] ?? 25) / 100)) : 12, troopHp: Number(((c.structures["struct.barracks"] as Json | undefined)?.["troops"] as Json | undefined)?.["hp"] ?? 14),
    guardHp: Number(hunt?.["hp"] ?? 15), gated: ents.some((e) => e["type"] === "struct.gate"), defenceGrowthPm: Math.round(D("pads.defenceGrowth", 1) * 1000), coinRate,
    maxLive: Math.max(1, D("defense.maxLive", 1)), overlapMin: D("defense.overlapMin", 6), gateHitters: D("defense.gateHitters", 2), drone,
    ...(towerGeo.length && towerGeo.every(Boolean) ? { towerGeo, towerRange: ((c.structures["struct.ranged_defense"]?.tiers ?? []) as { range: number }[]).map((x) => Number(x.range)) } : {}),
  };
}

export interface DefendResult { rho: number; damage: number; budget: number; perWave: { start: number; leak: number; dps: number }[]; lost: boolean; /** Attacker hit points the defenders dealt, and sent at them in all (breaking-volume probe). */ hpDealt: number; hpTotal: number }

/**
 * rho for one skill rung. `skill` scales eta and presence; everything else is the level's own numbers.
 * `opts.strategy` fixes the buy order (S0): turrets_first buys the first guards, then every tower pad, then guards, then the
 * barracks; guards_first all guards, towers, barracks; drones_first the first guards, the barracks as soon as it is affordable,
 * guards, towers. Under a strategy the order is strict (an unaffordable better-ranked purchase is waited for). Without a
 * strategy the buy is by dps per scrap, as before.
 */
export function predictRho(inp: DefendInput, fit: DefendFit, skill: number, dtOrOpts: number | PredictOptions = 0.25): DefendResult {
  const o: PredictOptions = typeof dtOrOpts === "number" ? { dt: dtOrOpts } : dtOrOpts;
  const dt = o.dt ?? 0.25, strategy = o.strategy, eta = o.eta ?? fit.eta, fight = !!o.fight, only = o.only;
  const sides = [...new Set(inp.waves.map((w) => w.side))];
  const lanes = Math.max(1, sides.length);
  const budget = inp.gateHp + inp.baseHp;
  let scrap = inp.start, t = 0, damage = 0, gate = inp.gateHp, base = inp.baseHp, hpDealt = 0, hpTotal = 0;
  const bought = new Set<number>();
  let towerDpsSum = 0, guardDpsSum = 0, guards = 0, waveIdx = 0, active = false, quietUntil = 0, lastStart = -1e9, droneAt = -1;
  let hires = 0, hiresLeft = inp.colonists ?? fit.guardsMax, troops = 0, troopClock = 0, gDmg = 0, tDmg = 0, medic = false;
  const back: number[] = [];
  // bit 16 (guards die, S6), fight model only: a guard fights its whole pool to 0 hp and dies (no medic return); its settler is hireable replaceLag s later,
  // a hired guard stands postLag s after the hire, and every defence purchase is priced by the sim's own padCost on the shared count (towers too)
  const dies = fight && ((inp.traits ?? 0) & 16) !== 0;
  const gDown = dies ? inp.guardHp ?? 15 : inp.guardDown ?? 12, tHp = inp.troopHp ?? 14, gDpsOne = inp.guard?.dps ?? 0;
  const lagIn = o.replaceLag ?? (inp.gated ? GUARD_DEATH_LAGS.gated : GUARD_DEATH_LAGS.walkUp), lagPost = o.postLag ?? GUARD_DEATH_LAGS.post;
  const refill: number[] = [];
  let shared = 0;
  const priceStub = { pads: { defenceGrowthPm: inp.defenceGrowthPm ?? 1000, automationGrowthPm: 1000 } } as unknown as Compiled;
  const priced = (b: { cost: number; base?: Record<string, number> }): number => {
    if (!dies || !b.base) return b.cost;
    const p = padCost({ defenceBought: shared } as unknown as State, priceStub, { type: "pad.build", build: "struct.ranged_defense", cost: b.base } as never);
    return (p["res.salvage"] ?? 0) + ((inp.coinRate ?? 0) > 0 ? (p["res.currency"] ?? 0) / inp.coinRate! : 0);
  };
  const pending: (Body & { at: number; lane: string; w: number })[] = [];
  const live: (Body & { lane: string; w: number })[] = [];
  const perWave: DefendResult["perWave"] = [];
  const towerOwned = new Set<number>();
  // fight model with tower geometry: each tower's own dps and tier
  const geo = fight && inp.towerGeo && inp.towerRange ? inp.towerGeo : null;
  const tOne: number[] = [], tTier: number[] = [];
  const ownTower = (b: Buy) => { if (b.tower === undefined) return; tOne[b.tower] = (tOne[b.tower] ?? 0) + b.dps; tTier[b.tower] = Math.max(tTier[b.tower] ?? 0, b.tier ?? 1); };
  const covers = (i: number, b: { contactAt: number; speed: number }): boolean => {
    const g = geo![i]!, r = inp.towerRange![(tTier[i] ?? 1) - 1] ?? 0;
    if (t >= b.contactAt) return g.gate < r;
    const s = (b.contactAt - t) * b.speed, h2 = r * r - g.d * g.d;
    return h2 > 0 && Math.abs(s - g.s0) <= Math.sqrt(h2);
  };
  const FIRST = 2;
  const droneDps = (): number => (droneAt < 0 || !inp.drone ? 0 : fight ? troops * inp.drone.dps : Math.min(inp.drone.max, Math.floor((t - droneAt) / inp.drone.every)) * inp.drone.dps);
  // share of a hit that lands: armour (and troop armour); in the fight model also overkill (a 3-damage hit on a 1-hp body lands 1/3)
  const pierce = ((inp.traits ?? 0) & 2) !== 0;
  const gArm = ((inp.traits ?? 0) & 4) !== 0; // Test A: a hostile's guardArmour comes off guard hits
  const land = (hit: number, x: { hp: number; hp0?: number; armour: number; troopArmour: number; guardArmour?: number }, troop: boolean, guard = false): number => {
    const eff = hit - (guard && pierce ? 0 : x.armour) - (troop ? x.troopArmour : 0) - (guard && gArm ? x.guardArmour ?? 0 : 0);
    if (eff <= 0) return 0;
    if (!fight) return eff / Math.max(hit, 1e-9);
    const hp0 = x.hp0 ?? x.hp;
    return hp0 / (Math.ceil(hp0 / eff - 1e-9) * hit);
  };
  // rank of a purchase class under the strategy (lower buys first); the default has no ranks
  const rank = (cls: "tower" | "guard" | "drone"): number => {
    if (!strategy) return 0;
    if (cls === "guard" && guards + (dies ? back.length : 0) < FIRST) return 0;
    return strategy === "turrets_first" ? (cls === "tower" ? 1 : cls === "guard" ? 2 : 3)
      : strategy === "guards_first" ? (cls === "guard" ? 1 : cls === "tower" ? 2 : 3)
      : cls === "drone" ? 1 : cls === "guard" ? 2 : 3;
  };
  // dps standing at a wave start, after armour: the wave's hit points over the time the whole defence needs to kill its bodies one after another
  // (a body's time = its hp / the dps that still lands on it), so a mixed wave is only as fast as its armoured part
  const waveDps = (w: DefendInput["waves"][number]): number => {
    const H = inp.hit, hp = w.bodies.reduce((a, x) => a + x.hp, 0);
    if (hp <= 0) return 0;
    let time = 0;
    for (const x of w.bodies) {
      const d = ((towerDpsSum * land(H.tower, x, false) + guardDpsSum * land(H.guard, x, false, true)) * eta + droneDps() * land(H.drone, x, true)) * skill;
      time += x.hp / Math.max(d, 1e-6);
    }
    return hp / time;
  };
  const buyNext = () => {
    for (;;) {
      let best = -1, be = 0, bg = false, br = Infinity, bd = false, blocked = Infinity;
      const consider = (idx: number, e: number, r: number, g: boolean, d: boolean) => {
        if (r < br || (r === br && e > be)) { br = r; be = e; best = idx; bg = g; bd = d; }
      };
      inp.buys.forEach((b, i) => {
        if (bought.has(i) || b.wave > waveIdx) return;
        if (b.tier! > 1 && !towerOwned.has(b.tower!)) return;
        if (only && only !== "tower") return;
        const bc = priced(b);
        if (bc > scrap) { blocked = Math.min(blocked, rank("tower")); return; }
        consider(i, b.dps / bc, rank("tower"), false, false);
      });
      if (inp.guard && (!only || only === "guard") && (fight ? hiresLeft > 0 : guards < fit.guardsMax)) {
        const gc = dies && inp.guard.base ? priced(inp.guard) : Math.ceil(inp.guard.cost * inp.guard.growth ** (fight ? hires : guards));
        if (gc <= scrap) consider(-2, inp.guard.dps / gc, rank("guard"), true, false); else blocked = Math.min(blocked, rank("guard"));
      }
      if ((strategy || only) && inp.drone && droneAt < 0 && (!only || only === "drone")) {
        const dc = priced(inp.drone);
        if (dc <= scrap) consider(-3, (inp.drone.dps * inp.drone.max) / dc, rank("drone"), false, true); else blocked = Math.min(blocked, rank("drone"));
      }
      if (best === -1 || (strategy && blocked < br)) return;
      if (bd) { scrap -= priced(inp.drone!); droneAt = t; troopClock = 0; }
      else if (bg && dies) { scrap -= priced(inp.guard!); hires++; hiresLeft--; back.push(t + lagPost); }
      else if (bg) { scrap -= Math.ceil(inp.guard!.cost * inp.guard!.growth ** (fight ? hires : guards)); guards++; hires++; hiresLeft--; guardDpsSum += inp.guard!.dps; }
      else { const b = inp.buys[best]!; scrap -= priced(b); bought.add(best); towerDpsSum += b.dps; ownTower(b); if (b.tier === 1) towerOwned.add(b.tower!); }
      if (dies) shared++;
    }
  };
  let stopAt = Infinity;
  if (o.from) {
    const f = o.from;
    t = f.t; scrap = f.scrap; waveIdx = f.waveIdx; guards = f.guards; guardDpsSum += guards * (inp.guard?.dps ?? 0);
    inp.buys.forEach((b, i) => { if (f.bought.has(b.id)) { bought.add(i); towerDpsSum += b.dps; ownTower(b); if (b.tier === 1) towerOwned.add(b.tower!); } });
    hires = f.hires ?? f.guards; hiresLeft = fight ? (f.hiresLeft ?? Math.max(0, (inp.colonists ?? fit.guardsMax) - f.guards)) : hiresLeft; medic = !!f.medic;
    if (f.drone && inp.drone) { droneAt = t; troops = fight ? Math.min(inp.drone.max, f.troops ?? 0) : 0; }
    if (f.waves !== undefined) stopAt = f.waveIdx + f.waves;
    if (dies) shared = f.defenceBought ?? hires + bought.size + (f.drone ? 1 : 0);
  }
  // the run ends 600 s after the last wave starts, longer when scaled-up waves are still spawning then (breaking-volume probes)
  // S8 rate waves: the schedule of `n` spawns at volume `vol`. The fight model scales the rate as the sim's volume probe does (defendProbe: rate x m, at most 30/s).
  const rateAt = (w: DefendInput["waves"][number], n: number, vol: number): number[] => {
    const r = fight ? Math.min(30, w.rate! * vol) : w.rate!;
    return r === w.rate && n === w.at?.length ? w.at : rateOffsets({ rate: r, ramp: w.ramp, rampFrom: w.rampFrom }, n);
  };
  const spawnSpan = Math.max(0, ...inp.waves.map((w, i) => {
    const vol = o.volumes?.[i] ?? o.volume ?? 1;
    return w.rate === undefined ? w.bodies.length * vol * w.gap : (rateAt(w, Math.ceil(w.bodies.length * vol - 1e-9), vol).at(-1) ?? 0) + w.gap;
  }));
  const horizon = (inp.waves.at(-1)?.t ?? 0) + 600 + spawnSpan + t;
  let lost = false;
  const liveWaves = new Set<number>();
  for (; t < horizon && !lost; t += dt) {
    buyNext();
    const w = inp.waves[waveIdx];
    // one wave at a time (maxLive 1, today's rule), or another while fewer than maxLive are on the field, overlapMin after the last start
    const startOk = inp.maxLive > 1 && liveWaves.size > 0 ? liveWaves.size < inp.maxLive && t >= lastStart + inp.overlapMin : !active && t >= quietUntil;
    if (w && t >= w.t && startOk) {
      active = true; waveIdx++; lastStart = t; liveWaves.add(waveIdx);
      perWave.push({ start: t, leak: 0, dps: waveDps(w) });
      const walkLen = inp.laneLen[w.side] ?? 600;
      const vol = o.volumes?.[waveIdx - 1] ?? o.volume ?? 1;
      // volume probe: vol sends floor(vol) copies of every body, plus one more for the fraction of them (evenly spread)
      let k = 0, carry = 0;
      // fight model: the sim's volume probe squeezes the spawn gap too (generator defendProbe scaleGap: gap / m, one tick at least)
      const gap = fight ? Math.max(1 / 30, w.gap / Math.max(vol, 1e-9)) : w.gap;
      if (w.rate === undefined) for (const b of w.bodies) {
        carry += vol % 1;
        const copies = Math.floor(vol) + (carry >= 1 - 1e-9 ? 1 : 0);
        if (carry >= 1 - 1e-9) carry -= 1;
        for (let c = 0; c < copies; c++, k++) {
          const walk = Math.max(0, walkLen - fit.reach) / b.speed;
          hpTotal += b.hp;
          pending.push({ ...b, hp0: b.hp, at: t + k * gap, lane: w.side, w: waveIdx, enter: t + k * gap + walk, contactAt: t + k * gap + walk + fit.reach / b.speed });
        }
      } else {
        // S8 rate wave: the same copies (each body's copies next to it), spawned on the wave's schedule instead of k * gap
        const bs: DefendInput["waves"][number]["bodies"] = [];
        for (const b of w.bodies) {
          carry += vol % 1;
          const copies = Math.floor(vol) + (carry >= 1 - 1e-9 ? 1 : 0);
          if (carry >= 1 - 1e-9) carry -= 1;
          for (let c = 0; c < copies; c++) bs.push(b);
        }
        const at = rateAt(w, bs.length, vol);
        bs.forEach((b, j) => {
          const walk = Math.max(0, walkLen - fit.reach) / b.speed, a = t + at[j]!;
          hpTotal += b.hp;
          pending.push({ ...b, hp0: b.hp, at: a, lane: w.side, w: waveIdx, enter: a + walk, contactAt: a + walk + fit.reach / b.speed });
        });
      }
    }
    let due = 0;
    for (const p of pending) if (t >= p.at) due++;
    if (live.length + due <= LIVE_HOSTILE_BUDGET) { for (let i = pending.length - 1; i >= 0; i--) if (t >= pending[i]!.at) { live.push(pending[i]!); pending.splice(i, 1); } }
    else {
      // S8: the live cap as the game counts it (defense.ts stepDefense: no spawn while LIVE_HOSTILE_BUDGET hostiles are alive). The earliest due spawn first; what
      // the cap holds waits. A rate wave (one wave at a time) slips its rest by the held step, so it resumes at its scheduled spacing (the sim's `waves.shift`);
      // any other wave keeps its due spawns and bursts them when room frees, as the game does. Once the cap binds, arrivals follow the kills.
      const room = Math.max(0, LIVE_HOSTILE_BUDGET - live.length);
      const ready = pending.map((p, i) => ({ p, i })).filter((x) => t >= x.p.at).sort((a, b) => a.p.at - b.p.at || a.i - b.i);
      const go = new Set(ready.slice(0, room).map((x) => x.p));
      for (const x of ready.slice(0, room)) live.push(x.p);
      for (let i = pending.length - 1; i >= 0; i--) if (go.has(pending[i]!)) pending.splice(i, 1);
      const held = new Set(ready.slice(room).map((x) => x.p.w).filter((wi) => inp.maxLive <= 1 && inp.waves[wi - 1]?.rate !== undefined));
      for (const p of pending) if (held.has(p.w)) { p.at += dt; p.enter += dt; p.contactAt += dt; }
    }
    if (fight) {
      if (droneAt >= 0 && inp.drone && troops < inp.drone.max) { troopClock += dt; while (troopClock >= inp.drone.every && troops < inp.drone.max) { troops++; troopClock -= inp.drone.every; } }
      while (back.length && back[0]! <= t) { back.shift(); guards++; guardDpsSum += gDpsOne; }
      while (refill.length && refill[0]! <= t) { refill.shift(); hiresLeft++; }
    }
    // defender damage this step, spread over the lanes; first in, first killed
    // per class: raw dps (before armour) and the per-hit damage the sim takes armour off
    const H = inp.hit;
    const raw = [towerDpsSum * eta * skill, guardDpsSum * eta * skill, inp.playerDps * fit.presence * skill, droneDps()].map((x) => x / lanes);
    const hits = [H.tower, H.guard, H.player, H.drone];
    for (const lane of sides.length ? sides : ["n"]) {
      const cap = raw.map((x) => x * dt);
      // fight model with geometry: towers are not pooled; each tower spends its own shots on the bodies inside its range on its lane
      const capT = geo ? tOne.map((x, i) => (geo[i]!.lane === lane ? (x ?? 0) * eta * skill * dt : 0)) : [];
      if (geo) cap[0] = 0;
      // fight model: a troop shoots the nearest attacker in reach even when its hits do nothing (sim stepTroops: nearestHostile, then stay), so
      // bodies the troops cannot hurt (raiders' troop armour) soak the drones' fire by head count
      if (fight && cap[3]! > 0 && ((inp.traits ?? 0) & 1) === 0) {
        let all = 0, soft = 0;
        for (const b of live) if (b.lane === lane && t >= b.enter) { all++; if (land(hits[3]!, b, true) > 0) soft++; }
        if (all > 0) cap[3] = cap[3]! * soft / all;
      }
      for (let i = 0; i < live.length; i++) {
        if (cap.every((c) => c <= 0) && capT.every((c) => !(c > 0))) break;
        const b = live[i]!;
        if (b.lane !== lane) continue;
        if (geo && b.hp > 1e-9) {
          const ratio = land(hits[0]!, b, false);
          if (ratio > 0) for (let k = 0; k < capT.length && b.hp > 1e-9; k++) {
            if (!(capT[k]! > 0) || !covers(k, b)) continue;
            const take = Math.min(capT[k]! * ratio, b.hp);
            b.hp -= take; capT[k]! -= take / ratio; hpDealt += take;
          }
        }
        if (t < b.enter) { if (b.hp <= 1e-9) { scrap += b.drop; live.splice(i, 1); i--; } continue; }
        for (let c = 0; c < 4 && b.hp > 1e-9; c++) {
          if (cap[c]! <= 0) continue;
          // share of each hit that lands: max(0, hit - armour - troopArmour for drone troops) / hit
          const ratio = land(hits[c]!, b, c === 3, c === 1);
          if (ratio <= 0) continue;
          const take = Math.min(cap[c]! * ratio, b.hp);
          b.hp -= take; cap[c]! -= take / ratio; hpDealt += take;
        }
        if (b.hp <= 1e-9) { scrap += b.drop; live.splice(i, 1); i--; }
      }
    }
    if (fight) {
      // attackers within reach shoot the nearest people: guards and troops share the fire by head count (the commander is the last choice: ignored)
      let fire = 0;
      for (const b of live) if (t >= b.enter) fire += b.shot ?? 0;
      const people = guards + troops;
      if (fire > 0 && people > 0) {
        gDmg += (fire * guards / people) * dt; tDmg += (fire * troops / people) * dt;
        while (gDmg >= gDown && guards > 0) { guards--; guardDpsSum -= gDpsOne; gDmg -= gDown; if (dies) refill.push(t + lagIn); else if (medic) back.push(t + 15); }
        while (tDmg >= tHp && troops > 0) { troops--; tDmg -= tHp; }
        if (guards === 0) gDmg = 0;
        if (troops === 0) tDmg = 0;
      }
    }
    // attackers in contact hit the gate, then the base. Fight model (the sim's rules, defense.ts fireShot/gateStand): every attacker is a shooter;
    // it shoots a guard or troop in reach before the gate or the base (so people at the front soak it all), at most gateHitters bodies work
    // a gate at once, and a hit is the attacker's shot (damage per interval), not its melee damage
    let hitters = 0;
    for (const b of live) {
      if (t < b.contactAt) continue;
      if (fight && b.gun !== undefined) {
        if (guards + troops > 0) continue;
        if (gate > 0) { if (hitters++ >= (inp.gateHitters ?? 2)) continue; const hit = Math.min(b.gun * dt, gate); gate -= hit; damage += hit; if (perWave.length) perWave.at(-1)!.leak += hit; }
        else if (t >= b.contactAt + inp.innerWalk || inp.gateHp === 0) { const hit = Math.min(b.gun * dt, base); base -= hit; damage += hit; if (perWave.length) perWave.at(-1)!.leak += hit; }
        continue;
      }
      let d: number;
      if (gate > 0) { d = (b.dmg * dt) / inp.gateHit; const hit = Math.min(d, gate); gate -= hit; damage += hit; if (perWave.length) perWave.at(-1)!.leak += hit; }
      else if (t >= b.contactAt + inp.innerWalk || inp.gateHp === 0) { d = (b.dmg * dt) / inp.baseHit; const hit = Math.min(d, base); base -= hit; damage += hit; if (perWave.length) perWave.at(-1)!.leak += hit; }
    }
    if (base <= 1e-9) lost = true;
    if (waveIdx >= stopAt && !active) break;
    if (inp.maxLive > 1) {
      for (const idx of [...liveWaves]) if (!pending.some((p) => p.w === idx) && !live.some((b) => b.w === idx)) liveWaves.delete(idx);
      if (active && liveWaves.size === 0) { active = false; quietUntil = t + inp.quiet; }
    } else if (active && live.length === 0 && pending.length === 0) { active = false; quietUntil = t + inp.quiet; }
  }
  // fight model: a wave still on the field when the run ends was never cleared (an attacker nothing can hurt): the sim counts that a loss
  if (fight && !lost && (live.length > 0 || pending.length > 0)) lost = true;
  return { rho: budget > 0 ? damage / budget : 0, damage, budget, perWave, lost, hpDealt, hpTotal };
}

export interface ModelBreak { multiplier: number; /** Attacker hp per budget point leaked at the breaking volume (spec 3: h). */ h: number }

/** Largest wave-volume multiplier the model's strategy still holds (base standing), by geometric bisection. */
export function modelBreak(inp: DefendInput, fit: DefendFit, strategy: ModelStrategy | undefined, eta: number, lo = 0.25, hi = 60, iterations = 14, extra: Partial<PredictOptions> = {}): ModelBreak {
  const run = (m: number) => predictRho(inp, fit, 1, { ...extra, strategy, eta, volume: m });
  if (run(lo).lost) return { multiplier: 0, h: 0 };
  if (!run(hi).lost) return { multiplier: hi, h: 0 };
  for (let i = 0; i < iterations; i++) { const mid = Math.sqrt(lo * hi); if (run(mid).lost) hi = mid; else lo = mid; }
  const r = run(hi);
  return { multiplier: lo, h: r.budget > 0 ? Math.max(0, r.hpTotal - r.hpDealt) / r.budget : 0 };
}

/** Fit one strategy's eta so the model breaks at the multiplier the sim measured (bisection over eta; the model's break rises with eta). */
export function fitEta(inp: DefendInput, fit: DefendFit, strategy: ModelStrategy, simMultiplier: number, lo = 0.05, hi = 4): { eta: number; h: number; multiplier: number } {
  let a = lo, b = hi;
  for (let i = 0; i < 18; i++) { const mid = (a + b) / 2; if (modelBreak(inp, fit, strategy, mid, 0.25, 60, 8).multiplier < simMultiplier) a = mid; else b = mid; }
  const eta = (a + b) / 2, mb = modelBreak(inp, fit, strategy, eta);
  return { eta, h: mb.h, multiplier: mb.multiplier };
}
