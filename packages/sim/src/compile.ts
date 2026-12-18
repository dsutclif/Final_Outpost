import {
  applyModeOverlay,
  type ModeKey,
  content as defaultContent,
  checkManifest,
  goalParams,
  Manifest as ManifestSchema,
  type Content,
  type Effect,
  type Manifest,
} from "@fo/content";
import { FP, METER_MAX, TPS, fp, perTick, ratio, ticks, type Vec } from "./fixed.js";
import { interleaveTypes, waveSpawnTicks } from "./schedule.js";
import { combatTraits, isLegacyLevel, legacyContent } from "./legacyStats.js";

// Compilation turns the human-unit content (seconds, world units, decimal
// ratios) plus a manifest into integer constants the sim reads every tick.
// Nothing after this step touches a decimal.

export interface CompiledResource {
  cap: number | null;
  price: number;
  category: string;
}

export interface CompiledNodeDef {
  yields: string;
  range: number;
  rateTicks: number;
  workerRateTicks: number | null;
  stock: number | null;
  regrowTicks: number | null;
}

export interface CompiledAnimal {
  hp: number;
  speedMin: number;
  speedMax: number;
  turnMin: number;
  turnMax: number;
  drops: Record<string, number>;
  respawnTicks: number;
  margin: number;
  /** The plain animal hunters take this one for (dangerous variants), or null. */
  variantOf: string | null;
  /** 0 = passive prey; otherwise it charges anyone within this range (FP). */
  aggroRange: number;
  chargeSpeed: number;
  attackRange: number;
  attackTicks: number;
  knockDistance: number;
  stunTicks: number;
  /** FP share of walking speed kept while stunned. */
  stunSlow: number;
  /** Player hp taken per bite. */
  damage: number;
  injuresWorkers: boolean;
}

export interface CompiledHostile {
  hp: number;
  speed: number;
  drops: Record<string, number>;
  damage: number;
  boss: boolean;
  armour: number;
  troopArmour: number;
  /** Test only (traits bit 4): taken off every guard (resident) hit on this hostile; set at run time by tools/rps-testa.ts, 0 = none. */
  guardArmour: number;
  radius: number;
  /** Ranged attack (range 0 = none): fired while walking. */
  shotRange: number; shotDamage: number; shotTicks: number;
  /** Lunge (range 0 = none). */
  lungeRange: number; lungeWindTicks: number; lungeCoolTicks: number;
}

export interface CompiledLassoable {
  releaseTicks: number;
  towSpacing: number;
  result: "recruit" | "bundle" | "item";
  bundle: Record<string, number>;
  /** 0 = never freezes over. */
  freezeTicks: number;
}

export interface CompiledObjective {
  id: string;
  kind: string;
  params: Record<string, number | string>;
}

/** An effect with its value resolved to an integer (ratios in FP for multiply). */
export interface CompiledEffect {
  op: "set" | "add" | "multiply";
  scope: "params" | "target" | "barriers";
  param: string | null;
  field: "level" | "hp" | "hpMax" | null;
  value: number;
  gate: boolean | null;
}

export interface CompiledStructure {
  hp: number | null;
  tiers: { range: number; rateTicks: number }[] | null;
  damage: number;
  healTicks: number;
  healOffset: Vec;
  range: number;
  padRange: number;
  dropOffset: Vec;
  pickupOffsets: Vec[];
  troops: { fromLevel: number; everyTicks: number; max: number; hp: number; damage: number; attackTicks: number; attackRange: number; speed: number } | null;
  effects: CompiledEffect[];
}

export interface CompiledUpgrade {
  target: string | null;
  effects: CompiledEffect[];
}

export interface CompiledConverter {
  inputs: string[];
  output: string;
  rateTicks: number;
  /** Ticks per output at level 1, 2, ...; the max level is the length. */
  rateTicksByLevel: number[];
  /** 1 for raw inputs; 1 + the highest tier among converters making its inputs otherwise. */
  tier: number;
  inCap: number;
  outCap: number;
  role: string;
  range: number;
  operatorOffset: Vec;
  pickupOffset: Vec;
}

export interface CompiledRole {
  behavior: string;
  speed: number;
  carry: number;
  gatherTicks: number;
  deliverTicks: number;
  attackTicks: number;
  attackRange: number;
  damage: number;
  rally: boolean;
  sortie: boolean;
  /** Guards: full health (0 = cannot be hurt). */
  hp: number;
  /** Medics: ticks to heal a downed guard in place. */
  healTicks: number;
}

export interface CompiledCustomerDef {
  patienceTicks: number;
  orderSize: "range" | "max_plus" | "fixed";
  orderExtra: number;
  pay: number;
}

export interface CompiledConsumer {
  /** FP-scaled priority. */
  priority: number;
  /** FP ratio of capacity. */
  targetFill: number;
  critical: number;
}

export interface CompiledSales {
  range: number;
  shelfCap: number;
  depositTicks: number;
  registerOffset: Vec;
  /** Which side of the stall the clerk spot is on: 0 south (camera side), 1 east, 2 west. */
  clerkSide: number;
  registerRange: number;
  pileOffset: Vec;
  pileRange: number;
  queueOffset: Vec;
  queueStep: Vec;
  queueMax: number;
  /** Spawn interval while the queue is shorter than refillBelow, so the line stays stocked. */
  refillTicks: number;
  refillBelow: number;
  bulkShare: number;
  cashierRange: number;
  /** Ticks the front customer stands at the window before paying; 0 = instant sale. */
  serveTicks: number;
  spawnTicks: number;
  jitterMin: number;
  jitterMax: number;
  initialDelayTicks: number;
  orderMin: number;
  orderMax: number;
  baseWeight: number;
  impatientShare: number;
  premiumShare: number;
  /** Fraction of the remaining distance closed per tick, out of FP. */
  approach: number;
  /** Walking speed along the route, per tick. */
  walk: number;
  /** Walking speed of the first customer only (id 0; 0 = off): a story level slows its named trader to her clip's stride so her feet plant (outpost-ops#458). */
  walkFirst: number;
  customers: Record<string, CompiledCustomerDef>;
}

export interface CompiledWave {
  tick: number;
  /** Spawn list in order: hostile type per spawn. */
  types: string[];
  /** Attack sides; spawn k comes from sides[k % length]. */
  sides: ("n" | "e" | "s" | "w")[];
  gapTicks: number;
  /** Rate waves only (manifest `rate`, S8): spawn k's tick offset from the wave start, built once by waveSpawnTicks. Absent = k * gapTicks. */
  offsets?: number[];
  /** Boss-flag hostiles break off at this percent of their hp (manifest bossRetreat). */
  retreatPct?: number;
  /** Boss-flag hostiles hold this far from the nearest defender (manifest bossStandoff, fixed point). */
  standoff?: number;
  /** The wave's shape (manifest shape), named by its incoming hint. */
  shape?: "swarm" | "raider" | "warlord" | "long";
  /** S9b: scrap scattered along the wave's route when it is beaten (manifest reward); absent = none. */
  reward?: number;
}

export interface CompiledEvent {
  type: string;
  warnTick: number;
  startTick: number;
  endTick: number;
}

export type ManifestEntity = Manifest["entities"][number];

/**
 * The settlement is every placed entity except the hunting flats and terrain (which roam outside it):
 * the box around their points, grown by `margin` on every side and kept inside the map.
 */
/** How the commander is healed on this level: a medic (present or hireable) beats a med bay beats self-healing. */
function commanderMode(manifest: Manifest, roles: Record<string, CompiledRole>): "self" | "bay" | "medic" {
  const medic = manifest.people.some((p) => roles[p.role]?.behavior === "medic") || manifest.entities.some((e) => e.type === "pad.hire" && roles[e.role.role]?.behavior === "medic");
  if (medic) return "medic";
  return manifest.entities.some((e) => (e.type === "pad.build" && e.build === "struct.medical") || e.type === "struct.medical") ? "bay" : "self";
}

export function walkBox(manifest: Manifest, margin: number): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x: number, y: number, w = 0, h = 0): void => {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x + w); y1 = Math.max(y1, y + h);
  };
  const pt = (v: unknown): void => { if (Array.isArray(v) && typeof v[0] === "number" && typeof v[1] === "number") add(v[0], v[1]); };
  for (const e of manifest.entities as unknown as Record<string, unknown>[]) {
    if (e["type"] === "zone.prey" || e["type"] === "zone.terrain" || String(e["type"]).startsWith("decor.")) continue;
    pt(e["at"]); pt(e["site"]);
    if (Array.isArray(e["points"])) e["points"].forEach(pt);
    const r = e["rect"];
    if (Array.isArray(r) && r.length === 4) add(r[0] as number, r[1] as number, r[2] as number, r[3] as number);
  }
  pt(manifest.start);
  const W = fp(manifest.map.w), H = fp(manifest.map.h);
  if (x0 === Infinity) return { x0: 0, y0: 0, x1: W, y1: H };
  return { x0: Math.max(0, fp(x0) - margin), y0: Math.max(0, fp(y0) - margin), x1: Math.min(W, fp(x1) + margin), y1: Math.min(H, fp(y1) + margin) };
}

export interface Compiled {
  manifest: Manifest;
  content: Content;
  /** Manifest entities that carry an id, for pads and targets. */
  entityById: Record<string, ManifestEntity>;
  map: { w: number; h: number };
  modules: Set<string>;
  resources: Record<string, CompiledResource>;
  player: { speed: number; radius: number; actTicks: number; attackTicks: number; attackRange: number; attackDamage: number; rangedRange: number; rangedTicks: number; hp: number; healDelayTicks: number; healTicks: number; downTicks: number;
    /** Commander knock-down rules: self = heals itself, hp 0 fails; bay = only a med bay heals, hp 0 fails; medic = knocked down at downPct of hp, lies knockTicks until a medic heals, else fails. */
    mode: "legacy" | "self" | "bay" | "medic"; knockTicks: number; downPct: number;
    /** outpost-ops#482: in legacy mode (Levels 6+) a hurt commander standing beside a free medic heals to full like at a med bay.
     *  The param player.medicHeal (default on); always off on legacy-combat levels (story Levels 1-5, golden), which keep their rules. */
    medicHeal: boolean;
    /** Loadout (backlog R4): gathering speed in percent of each node's rate, and extra carry per resource. */
    gatherSpeed: number; carryBonus: number;
    /** true: the player walks through buildings (core included); walls, gates and turrets stay solid. false: the core keeps its exclusion radius. */
    walkThrough: boolean;
    /** Walkable box: the settlement's bounding box grown by player.walkMargin, kept inside the map (a fixed design setting, not per level). */
    walkBox: { x0: number; y0: number; x1: number; y1: number } };
  core: {
    range: number;
    accepts: Record<string, number>;
    depositTicks: number;
    exclusion: number;
    levels: { fuelCap: number; safeRadius: number }[];
    burnTicks: number;
    drainPerTick: number;
    recoverPerTick: number;
    noFuelScale: number;
    upgradeFuelBonus: number;
  };
  nodes: Record<string, CompiledNodeDef>;
  animals: Record<string, CompiledAnimal>;
  hostiles: Record<string, CompiledHostile>;
  lassoables: Record<string, CompiledLassoable>;
  structures: Record<string, CompiledStructure>;
  upgrades: Record<string, CompiledUpgrade>;
  converters: Record<string, CompiledConverter>;
  roles: Record<string, CompiledRole>;
  consumers: Record<string, CompiledConsumer>;
  sales: CompiledSales;
  housing: { base: number; perBuilding: number };
  lasso: { maxTowed: number; speedPenalty: number; pointSpacing: number; trailMax: number; closeDist: number; minLoopPoints: number };
  /** Reactor-out countdown and frost (per mille). */
  freeze: { graceTicks: number; decayPerTick: number; othersRate: number; othersCap: number };
  hazard: { burnMul: number; radiusScale: number };
  pads: { range: number; bigRange: number; payItemTicks: number; payCurrencyTicks: number; dwellTicks: number; automationGrowthPm: number;
    /** Per-mille price rise per defence purchase made (1000 = off). */
    defenceGrowthPm: number };
  /** Some hire pad waits for its job to be done by hand (track the player's jobs). */
  manualJobs: boolean;
  /** Rating-only time budget (never a fail condition; `timer.seconds` is the fail timer). */
  level: { budgetSeconds: number; budgetTicks: number };
  residents: {
    idleSpeed: number; idleRadiusX: number; idleRadiusY: number; waitingSpeed: number; gateSpeed: number; injuredSpeed: number; selfHealTicks: number;
    arrive: number; workRange: number; coreDeliverRange: number; seekDropRange: number;
    /** Where a guard-death settler enters on a level with no arrivals gate (bit 16): spread either side of the core's x, and the offset past the map's bottom edge (the gate's spawn params). */
    walkUpSpread: number; walkUpOffsetY: number;
  };
  /** R5 #26: guards stop fighting at downPct of their health; healable = the level has a med bay or a medic (else a downed guard dies). */
  /** #92: a downed guard has downTicks to be healed before it dies; for the first fallTicks (the fall) no one can start healing it; the commander heals within reviveRange in reviveTicks. */
  guards: { downPct: number; leash: number | null; downTicks: number; fallTicks: number; reviveTicks: number; reviveRange: number; radius: number };
  waiting: Vec;
  gate: { pos: Vec; everyTicks: number; total: number; after: string | null; initialTicks: number; queueMax: number; queueSpacing: number; queueOffsetY: number; admitOffsetY: number; admitRange: number; spawnSpread: number; spawnOffsetY: number; walkIn: boolean; sideX: number } | null;
  /** digTicks: seconds to dig one square of a rockslide (0 = rockslides are bought with a pad, the default); digSquare: its side. */
  zones: { blockMargin: number; digTicks: number; digSquare: number };
  barrier: { thickness: number; buildRange: number; buildTicks: number; hp: number; gateHp: number; costPerSection: number };
  drops: { pickupRange: number; scatterX: number; scatterY: number };
  convParams: { playerOperateRange: number; operatorRange: number; pickupRange: number; hintRange: number };
  defense: {
    /** Structural counter traits under test (panel 2026-12-02), a bit set from the game-wide content value `combat.traits` (combatTraits: legacy story levels 0; a level param is never read).
     * 1 = units never engage an attacker they cannot hurt; 2 = guards pierce plating (armour does not apply to their hits); 4 = a hostile guardArmour comes off guard hits (Test A); 8 = counter-aware bots counter the live wave first (Test A buy-order fix);
     * 16 = guards die outright (Doug 2026-12-07): no downed state, no medic/med bay/commander heal or revive of a guard, and each guard death sends one settler to the arrivals gate (combat.ts guardsDie, housing.ts guardDeathSettler). */
    traits: number;
    spawnGapTicks: number; spawnY: number; fleeSpeed: number; spawnMarginX: number; barrierStop: number; barrierHitTicks: number; barrierDamage: number;
    /**
     * #83: attackers appear spawnDist beyond the map edge (the family's defense.spawnDistance, real metres), out of the
     * camera's view, and walk in to the spawn line (spawnY) by their spawn tick; `approach` is that extra walk.
     */
    spawnDist: number; approach: number;
    baseRange: number; baseHitTicks: number; baseDamage: number;
    /** Half the width of the lane a wave comes down toward its side's gate (Batch 3). */
    laneHalfWidth: number;
    /** #91: attackers at a gate stand in fanSlots columns fanStep apart; the first gateHitters of them hit the gate. */
    gateHitters: number; fanSlots: number; fanStep: number;
    /** Reach at which an attacker stops to fight a soldier (Batch 3). */
    troopContact: number;
    postOffset: number;
    /** Quiet ticks after a wave is cleared before the next may start. */
    waveQuietTicks: number;
    /** Waves that may be on the field at once (1 = one at a time) and the least time between two wave starts while another is live (S1, spec 1.2). */
    maxLive: number; overlapMinTicks: number;
    /** defense.sideMode 1: each wave attacks from one side drawn from its sides at a warning (0 = rotate through them). warnTicks: the warning length. */
    sideRandom: boolean; warnTicks: number;
    playerHitRange: number; troopRadius: number; playerHitTicks: number;
  };
  waves: CompiledWave[];
  /** Main goal first; synthesised from `goal` when the manifest lists no objectives. */
  objectives: CompiledObjective[];
  /** Resources animals drop (hunted food, for the protein counter). */
  proteinRes: string[];
  events: CompiledEvent[];
  baseHealth: number;
  conveyor: { speed: number; everyTicks: number; capacity: number; gap: number };
  routing: { hintFill: number };
  stats: { lifelineLow: number; coreLowFill: number };
  timerTicks: number;
  /** After the main goal: how long open star objectives stay live before the level ends anyway. */
  overtimeTicks: number;
}

const vec = ([x, y]: readonly [number, number]): Vec => ({ x: fp(x), y: fp(y) });

export function compile(manifestIn: unknown, c: Content = defaultContent, mode?: ModeKey): Compiled {
  let manifest = ManifestSchema.parse(manifestIn);
  checkManifest(manifest, c);
  // the level as played in that mode; a level without `modes` comes through untouched
  if (mode) manifest = applyModeOverlay(manifest, mode, (h) => !!(c.hostiles[h]?.boss || (c.hostiles[h]?.armour ?? 0) > 0));
  if (manifest.contentVersion !== c.version) {
    throw new Error(`${manifest.id}: pinned to content ${manifest.contentVersion}, loaded ${c.version}`);
  }
  // story levels (and any level with combat.legacy 1) keep the defence stats they were built on
  if (isLegacyLevel(manifest.id, manifest.params as Record<string, number>)) c = legacyContent(c);
  const param = (key: string): number => {
    const v = manifest.params[key] ?? c.defaults[key];
    if (v === undefined) throw new Error(`${manifest.id}: no value for param ${key}`);
    return v;
  };
  const int = (key: string): number => Math.round(param(key));
  // #83: the family's spawn distance (defense.spawnDistance.<family>, else defense.spawnDistance), metres to world units
  const famKey = `defense.spawnDistance.${manifest.family ?? ""}`;
  const spawnDist = fp(param(famKey in manifest.params || famKey in c.defaults ? famKey : "defense.spawnDistance") * param("world.metre"));

  const resources: Record<string, CompiledResource> = {};
  for (const [id, r] of Object.entries(c.resources)) resources[id] = { cap: r.cap, price: r.price, category: r.category };

  const nodes: Record<string, CompiledNodeDef> = {};
  for (const [id, n] of Object.entries(c.nodes)) {
    nodes[id] = {
      yields: n.yields,
      range: fp(n.range),
      rateTicks: ticks(n.rate),
      workerRateTicks: n.workerRate === undefined ? null : ticks(n.workerRate),
      stock: n.stock,
      regrowTicks: n.regrow === null ? null : ticks(n.regrow),
    };
  }
  const animals: Record<string, CompiledAnimal> = {};
  for (const [id, a] of Object.entries(c.animals)) {
    animals[id] = {
      hp: a.hp, speedMin: perTick(a.speedMin), speedMax: perTick(a.speedMax),
      turnMin: ticks(a.turnMin), turnMax: ticks(a.turnMax), drops: { ...a.drops },
      respawnTicks: ticks(a.respawn), margin: fp(a.margin),
      variantOf: a.variantOf ?? null, aggroRange: fp(a.aggroRange), chargeSpeed: perTick(a.chargeSpeed), attackRange: fp(a.attackRange),
      attackTicks: ticks(a.attackInterval), knockDistance: fp(a.knockDistance), stunTicks: a.stun > 0 ? ticks(a.stun) : 0,
      stunSlow: ratio(a.stunSlow), damage: a.damage, injuresWorkers: a.injuresWorkers,
    };
  }
  const hostiles: Record<string, CompiledHostile> = {};
  for (const [id, h] of Object.entries(c.hostiles)) hostiles[id] = { hp: h.hp, speed: perTick(h.speed), drops: { ...h.drops }, damage: h.damage, boss: h.boss, armour: h.armour, troopArmour: h.troopArmour, guardArmour: Number((h as { guardArmour?: number }).guardArmour ?? 0),
    radius: fp(h.radius), shotRange: fp(h.shot?.range ?? 0), shotDamage: h.shot?.damage ?? 0, shotTicks: ticks(h.shot?.interval ?? 0),
    lungeRange: fp(h.lunge?.range ?? 0), lungeWindTicks: ticks(h.lunge?.windup ?? 0), lungeCoolTicks: ticks(h.lunge?.cooldown ?? 0) };
  const lassoables: Record<string, CompiledLassoable> = {};
  for (const [id, l] of Object.entries(c.lassoables)) {
    lassoables[id] = {
      releaseTicks: ticks(l.releaseTime), towSpacing: fp(l.towSpacing), result: l.result, bundle: { ...(l.bundle ?? {}) },
      freezeTicks: l.freezeTime > 0 ? ticks(l.freezeTime) : 0,
    };
  }

  const effect = (e: Effect): CompiledEffect => {
    const raw = typeof e.value === "string" ? param(e.value) : e.value;
    // Multiplies are ratios in FP; sets and adds are plain integers (hp, levels).
    const value = e.op === "multiply" ? ratio(raw) : Math.round(raw);
    return { op: e.op, scope: e.scope, param: e.param ?? null, field: e.field ?? null, value, gate: e.gate ?? null };
  };
  const structures: Record<string, CompiledStructure> = {};
  for (const [id, s] of Object.entries(c.structures)) {
    structures[id] = {
      hp: s.hp ?? null,
      tiers: s.tiers ? s.tiers.map((t) => ({ range: fp(t.range), rateTicks: ticks(t.rate) })) : null,
      damage: s.damage ?? 1,
      healTicks: ticks(s.healTime ?? 0),
      healOffset: s.healOffset ? vec(s.healOffset) : { x: 0, y: 0 },
      range: fp(s.range ?? 0),
      padRange: fp(s.padRange ?? 0),
      dropOffset: s.dropOffset ? vec(s.dropOffset) : { x: 0, y: 0 },
      pickupOffsets: (s.pickupOffsets ?? []).map(vec),
      troops: s.troops ? {
        fromLevel: s.troops.fromLevel, everyTicks: ticks(s.troops.every), max: s.troops.max, hp: s.troops.hp, damage: s.troops.damage,
        attackTicks: ticks(s.troops.attackInterval), attackRange: fp(s.troops.attackRange), speed: perTick(s.troops.speed),
      } : null,
      effects: s.effects.map(effect),
    };
  }
  const upgrades: Record<string, CompiledUpgrade> = {};
  for (const [id, u] of Object.entries(c.upgrades)) upgrades[id] = { target: u.target ?? null, effects: u.effects.map(effect) };

  const converters: Record<string, CompiledConverter> = {};
  for (const [id, cv] of Object.entries(c.converters)) {
    converters[id] = {
      inputs: [...cv.inputs], output: cv.output, rateTicks: ticks(cv.rate),
      rateTicksByLevel: [ticks(cv.rate), ...cv.upgradeRates.map(ticks)], tier: 1, inCap: cv.inCap, outCap: cv.outCap,
      role: cv.role, range: fp(cv.range), operatorOffset: vec(cv.operatorOffset), pickupOffset: vec(cv.pickupOffset),
    };
  }
  // Tiers: a converter fed by another converter's output sits one tier above it (content chains are acyclic).
  for (let pass = 0; pass < Object.keys(converters).length; pass++) {
    for (const cv of Object.values(converters)) {
      for (const other of Object.values(converters)) {
        if (other !== cv && cv.inputs.includes(other.output)) cv.tier = Math.max(cv.tier, other.tier + 1);
      }
    }
  }
  const roles: Record<string, CompiledRole> = {};
  for (const [id, r] of Object.entries(c.roles)) {
    roles[id] = {
      behavior: r.behavior, speed: perTick(r.speed), carry: r.carry ?? 1,
      gatherTicks: ticks(r.gatherInterval ?? 0), deliverTicks: ticks(r.deliverInterval ?? 0),
      attackTicks: ticks(r.attackInterval ?? 0), attackRange: fp(r.attackRange ?? 0), damage: r.damage ?? 1, rally: r.rally, sortie: r.sortie,
      hp: r.hp ?? 0, healTicks: r.healInterval === undefined ? 0 : ticks(r.healInterval),
    };
  }
  const consumers: Record<string, CompiledConsumer> = {};
  for (const [id, k] of Object.entries(c.consumers)) consumers[id] = { priority: ratio(k.priority), targetFill: ratio(k.targetFill), critical: ratio(k.critical) };

  const coreDef = c.sinks["sink.core"];
  if (!coreDef || coreDef.kind !== "core") throw new Error("content has no sink.core");
  const graceTicks = ticks(param("core.grace"));
  const core: Compiled["core"] = {
    range: fp(coreDef.range),
    accepts: { ...coreDef.accepts },
    depositTicks: ticks(coreDef.depositInterval),
    exclusion: fp(coreDef.exclusionRadius),
    levels: coreDef.levels.map((l) => ({ fuelCap: l.fuelCap, safeRadius: fp(l.safeRadius) })),
    burnTicks: ticks(param("core.burn")),
    drainPerTick: Math.max(1, Math.floor(METER_MAX / graceTicks)),
    recoverPerTick: Math.max(1, Math.round((METER_MAX * param("core.lifelineRecover")) / TPS)),
    noFuelScale: ratio(param("core.noFuelRadiusScale")),
    upgradeFuelBonus: coreDef.upgradeFuelBonus,
  };

  const salesDef = c.sinks["sink.sales_point"];
  if (!salesDef || salesDef.kind !== "sales_point") throw new Error("content has no sink.sales_point");
  const customers: Record<string, CompiledCustomerDef> = {};
  for (const [id, cu] of Object.entries(c.customers)) {
    customers[id] = { patienceTicks: ticks(cu.patience), orderSize: cu.orderSize, orderExtra: cu.orderExtra, pay: cu.pay };
  }
  const sales: CompiledSales = {
    range: fp(salesDef.range),
    shelfCap: salesDef.shelfCap,
    depositTicks: ticks(salesDef.depositInterval),
    registerOffset: vec(salesDef.registerOffset),
    clerkSide: int("sales.clerkSide"),
    registerRange: fp(salesDef.registerRange),
    pileOffset: vec(salesDef.pileOffset),
    pileRange: fp(salesDef.pileRange),
    queueOffset: vec(salesDef.queueOffset),
    queueStep: vec(salesDef.queueStep),
    queueMax: salesDef.queueMax,
    refillTicks: ticks(param("customers.refillSpawn")),
    refillBelow: int("customers.refillBelow"),
    bulkShare: ratio(param("customers.bulkShare")),
    cashierRange: fp(param("sales.cashierRange")),
    serveTicks: param("sales.serveSeconds") > 0 ? ticks(param("sales.serveSeconds")) : 0,
    spawnTicks: ticks(param("customers.spawn")),
    jitterMin: ratio(param("customers.jitterMin")),
    jitterMax: ratio(param("customers.jitterMax")),
    initialDelayTicks: ticks(param("customers.initialDelay")),
    orderMin: int("customers.orderMin"),
    orderMax: int("customers.orderMax"),
    baseWeight: ratio(param("customers.baseWeight")),
    impatientShare: ratio(param("customers.impatientShare")),
    premiumShare: ratio(param("customers.premiumShare")),
    approach: Math.min(FP, Math.round((param("customers.approach") * FP) / TPS)),
    walk: perTick(param("customers.walkSpeed")),
    walkFirst: perTick(param("customers.walkFirst")),
    customers,
  };

  // The hazard event's effects name which core parameters it scales. Only those two are meaningful today.
  let burnMul = FP, radiusScale = FP;
  const hazardDef = c.events["event.hazard"];
  if (hazardDef) {
    for (const e of hazardDef.effects.map(effect)) {
      if (e.op !== "multiply" || e.scope !== "params") throw new Error("event.hazard supports multiply/params effects only");
      if (e.param === "core.burnSpeed") burnMul = e.value;
      else if (e.param === "core.safeRadiusScale") radiusScale = e.value;
      else throw new Error(`event.hazard: unsupported param ${e.param}`);
    }
  }

  const coreEnt = manifest.entities.find((e) => e.type === "sink.core");
  if (!coreEnt || coreEnt.type !== "sink.core") throw new Error("manifest has no core");
  const corePos = vec(coreEnt.at);
  const waitingZone = manifest.entities.find((e) => e.type === "zone.waiting");
  const waiting: Vec = waitingZone && waitingZone.type === "zone.waiting"
    ? { x: fp(waitingZone.rect[0] + waitingZone.rect[2] / 2), y: fp(waitingZone.rect[1] + waitingZone.rect[3] / 2) }
    : { x: corePos.x + fp(param("waiting.offsetX")), y: corePos.y + fp(param("waiting.offsetY")) };

  const gateEnt = manifest.entities.find((e) => e.type === "struct.gate" && "arrivals" in e && e.arrivals);
  const gate: Compiled["gate"] = gateEnt && gateEnt.type === "struct.gate" && gateEnt.arrivals
    ? {
      pos: vec(gateEnt.at), everyTicks: ticks(gateEnt.arrivals.every), total: gateEnt.arrivals.total, after: gateEnt.arrivals.after ?? null,
      initialTicks: ticks(param("gate.initialDelay")), queueMax: int("gate.queueMax"), queueSpacing: fp(param("gate.queueSpacing")),
      queueOffsetY: fp(param("gate.queueOffsetY")), admitOffsetY: fp(param("gate.admitOffsetY")), admitRange: fp(param("gate.admitRange")),
      spawnSpread: fp(param("gate.spawnSpread")), spawnOffsetY: fp(param("gate.spawnOffsetY")),
      // opt-in (story levels only; absent = old behaviour): settlers walk through the gate before they count; sideX puts the queue east of a gate in a vertical wall
      walkIn: (manifest.params["gate.walkIn"] ?? 0) !== 0, sideX: fp(manifest.params["gate.sideX"] ?? 0),
    }
    : null;

  const waves: CompiledWave[] = manifest.waves.map((w) => {
    // a rate wave (S8) interleaves its types; a wave without rate keeps its blocks by type, in key order
    const types: string[] = w.rate !== undefined ? interleaveTypes(w.counts) : [];
    if (w.rate === undefined) for (const [type, n] of Object.entries(w.counts)) for (let i = 0; i < n; i++) types.push(type);
    const sides: CompiledWave["sides"] = w.side === undefined ? ["n"] : Array.isArray(w.side) ? [...w.side] : [w.side];
    const cw: CompiledWave = { tick: ticks(w.t), types, sides, gapTicks: ticks(w.gap ?? param("defense.spawnGap")) };
    if (w.rate !== undefined) {
      cw.offsets = waveSpawnTicks({ n: types.length, gapTicks: cw.gapTicks, rate: w.rate, ramp: w.ramp, rampFrom: w.rampFrom });
      for (let k = 1; k < cw.offsets.length; k++) if (cw.offsets[k]! <= cw.offsets[k - 1]!) throw new Error(`${manifest.id}: wave rate schedule puts two spawns in one tick`);
    }
    if (w.bossRetreat !== undefined) cw.retreatPct = w.bossRetreat;
    if (w.bossStandoff !== undefined) cw.standoff = fp(w.bossStandoff);
    if (w.shape !== undefined) cw.shape = w.shape;
    if (w.reward !== undefined) cw.reward = w.reward;
    return cw;
  });
  const objectives: CompiledObjective[] = manifest.objectives && manifest.objectives.length > 0
    ? manifest.objectives.map((o) => ({ id: o.id, kind: o.kind, params: { ...o.params } }))
    : [{ id: "main", kind: manifest.goal.type, params: goalParams(manifest.goal) }];
  const proteinRes = [...new Set(Object.values(c.animals).flatMap((a) => Object.keys(a.drops)))].sort();
  const events: CompiledEvent[] = manifest.events.map((e) => ({
    type: e.type, warnTick: ticks(e.warnAt), startTick: ticks(e.start), endTick: ticks(e.end),
  }));

  const entityById: Record<string, ManifestEntity> = {};
  for (const e of manifest.entities) if ("id" in e && e.id !== undefined) entityById[e.id] = e;

  const timerSeconds = param("timer.seconds");
  return {
    manifest,
    content: c,
    entityById,
    map: { w: fp(manifest.map.w), h: fp(manifest.map.h) },
    modules: new Set(manifest.modules),
    resources,
    player: {
      speed: perTick(param("player.speed")),
      radius: fp(param("player.radius")),
      actTicks: ticks(param("player.actInterval")),
      attackTicks: ticks(param("player.attackInterval")),
      attackRange: fp(param("player.attackRange")),
      attackDamage: int("player.attackDamage"),
      rangedRange: fp(param("player.rangedRange")),
      rangedTicks: ticks(param("player.rangedInterval")),
      hp: int("player.hp"),
      healDelayTicks: ticks(param("player.healDelay")),
      healTicks: ticks(param("player.healInterval")),
      downTicks: ticks(param("player.downSeconds")),
      mode: int("player.commanderRules") === 0 ? "legacy" : commanderMode(manifest, roles), knockTicks: ticks(param("player.knockSeconds")), downPct: int("player.downPct"),
      medicHeal: int("player.medicHeal") !== 0 && !isLegacyLevel(manifest.id, manifest.params as Record<string, number>),
      gatherSpeed: Math.max(1, int("player.gatherSpeed")),
      carryBonus: int("player.carryBonus"),
      walkThrough: int("player.walkThrough") !== 0,
      walkBox: walkBox(manifest, fp(param("player.walkMargin"))),
    },
    core,
    nodes,
    animals,
    hostiles,
    lassoables,
    structures,
    upgrades,
    converters,
    roles,
    consumers,
    sales,
    housing: { base: int("housing.base"), perBuilding: int("housing.perBuilding") },
    lasso: {
      maxTowed: int("lasso.maxTowed"), speedPenalty: ratio(param("lasso.speedPenalty")), pointSpacing: fp(param("lasso.pointSpacing")),
      trailMax: int("lasso.trailMax"), closeDist: fp(param("lasso.closeDist")), minLoopPoints: int("lasso.minLoopPoints"),
    },
    freeze: {
      graceTicks,
      decayPerTick: Math.max(1, Math.ceil(1000 / ticks(param("freeze.frostDecay")))),
      othersRate: ratio(param("freeze.othersRate")),
      othersCap: Math.round(param("freeze.othersCap") * 1000),
    },
    hazard: { burnMul, radiusScale },
    pads: {
      range: fp(param("pads.range")), bigRange: fp(param("pads.bigRange")),
      payItemTicks: ticks(param("pads.payItemInterval")), payCurrencyTicks: ticks(param("pads.payCurrencyInterval")),
      // Zero is allowed here (instant payment), unlike ticks(), which never goes below one.
      dwellTicks: Math.max(0, Math.round(param("pads.dwell") * TPS)),
      automationGrowthPm: Math.round(param("pads.automationGrowth") * 1000),
      defenceGrowthPm: Math.round(param("pads.defenceGrowth") * 1000),
    },
    manualJobs: manifest.entities.some((e) => e.type === "pad.hire" && e.manual === true),
    level: { budgetSeconds: param("level.budgetSeconds"), budgetTicks: Math.max(1, Math.round(param("level.budgetSeconds") * TPS)) },
    residents: {
      idleSpeed: perTick(param("residents.idleSpeed")), idleRadiusX: fp(param("residents.idleRadiusX")), idleRadiusY: fp(param("residents.idleRadiusY")),
      waitingSpeed: perTick(param("residents.waitingSpeed")), gateSpeed: perTick(param("residents.gateSpeed")), injuredSpeed: perTick(param("residents.injuredSpeed")), // injured colonists mend on their own only where no med bay can be built
      selfHealTicks: manifest.entities.some((e) => (e.type === "pad.build" && e.build === "struct.medical") || e.type === "struct.medical") ? 0 : ticks(param("residents.selfHealSeconds")),
      arrive: fp(param("residents.arrive")), workRange: fp(param("residents.workRange")), coreDeliverRange: fp(param("residents.coreDeliverRange")),
      seekDropRange: fp(param("residents.seekDropRange")),
      walkUpSpread: fp(param("gate.spawnSpread")), walkUpOffsetY: fp(param("gate.spawnOffsetY")),
    },
    guards: {
      downPct: int("guards.downPct"), radius: fp(param("guards.radius")),
      downTicks: ticks(param("guards.downSeconds")), fallTicks: ticks(param("guards.fallSeconds")),
      reviveTicks: ticks(param("guards.commanderHealSeconds")), reviveRange: fp(param("guards.commanderHealRange")),
      leash: null, // set by createSim, which has the wall geometry (systems/guards.ts leashLine)
    },
    waiting,
    gate,
    zones: { blockMargin: fp(param("zones.blockMargin")), digTicks: Math.max(0, Math.round(param("zones.digSeconds") * TPS)), digSquare: fp(param("zones.digSquare")) },
    barrier: {
      thickness: fp(param("barrier.thickness")), buildRange: fp(param("barrier.buildRange")), buildTicks: ticks(param("barrier.buildInterval")),
      hp: c.structures["struct.barrier"]!.hp!, gateHp: c.structures["struct.gate"]!.hp!, costPerSection: int("barrier.costPerSection"),
    },
    drops: { pickupRange: fp(param("drops.pickupRange")), scatterX: fp(param("drops.scatterX")), scatterY: fp(param("drops.scatterY")) },
    convParams: {
      playerOperateRange: fp(param("converters.playerOperateRange")), operatorRange: fp(param("converters.operatorRange")),
      pickupRange: fp(param("converters.pickupRange")), hintRange: fp(param("converters.hintRange")),
    },
    defense: {
      traits: combatTraits(manifest.id, manifest.params as Record<string, number>, c),
      spawnGapTicks: ticks(param("defense.spawnGap")), spawnY: fp(param("defense.spawnY")), fleeSpeed: perTick(param("defense.fleeSpeed")), spawnMarginX: fp(param("defense.spawnMarginX")),
      spawnDist, approach: Math.max(0, spawnDist - Math.abs(fp(param("defense.spawnY")))),
      barrierStop: fp(param("defense.barrierStop")), barrierHitTicks: ticks(param("defense.barrierHitInterval")), barrierDamage: int("defense.barrierDamage"),
      baseRange: fp(param("defense.baseRange")), baseHitTicks: ticks(param("defense.baseHitInterval")), baseDamage: int("defense.baseDamage"),
      laneHalfWidth: fp(param("defense.laneHalfWidth")),
      gateHitters: Math.max(1, int("defense.gateHitters")), fanSlots: Math.max(1, int("defense.fanSlots")), fanStep: fp(param("defense.fanStep")), troopContact: fp(param("defense.troopContact")),
      postOffset: fp(param("defense.postOffset")), waveQuietTicks: ticks(param("defense.waveQuiet")),
      maxLive: Math.max(1, int("defense.maxLive")), overlapMinTicks: ticks(param("defense.overlapMin")),
      sideRandom: int("defense.sideMode") === 1, warnTicks: ticks(param("defense.warnSeconds")),
      playerHitRange: fp(param("defense.playerHitRange")), troopRadius: fp(param("defense.troopRadius")), playerHitTicks: ticks(param("defense.playerHitInterval")),
    },
    waves,
    objectives,
    proteinRes,
    events,
    baseHealth: int("meters.baseHealth"),
    conveyor: { speed: perTick(param("conveyor.speed")), everyTicks: ticks(param("conveyor.everySeconds")), capacity: int("conveyor.capacity"), gap: fp(param("conveyor.gap")) },
    routing: { hintFill: ratio(param("routing.hintFill")) },
    stats: { lifelineLow: ratio(param("stats.lifelineLow")), coreLowFill: ratio(param("stats.coreLowFill")) },
    timerTicks: timerSeconds > 0 ? ticks(timerSeconds) : 0,
    overtimeTicks: ticks(param("level.overtimeSeconds")),
  };
}
