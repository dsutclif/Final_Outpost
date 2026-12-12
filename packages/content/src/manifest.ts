import { z } from "zod";
import {
  CaptureId, ConvId, DecorId, EventId, Family, HostileId, MeterId, NodeId, ResId, RoleId, SinkId, StructId, STORE_DEPOT,
  type Content,
} from "./schema.js";

const Point = z.tuple([z.number(), z.number()]);
const Rect = z.tuple([z.number(), z.number(), z.number().positive(), z.number().positive()]);
const EntityRef = z.string().min(1);
const Cost = z.record(ResId, z.number().int().positive());

// Where a worker takes from and delivers to. Nodes and animals share the node.* namespace.
export const SourceRef = z.union([NodeId, ConvId, z.literal(STORE_DEPOT)]);
export const TargetRef = z.union([SinkId, ConvId, z.literal(STORE_DEPOT)]);

// A pad can require another pad to be done, a minimum core level, and/or that many attack waves to
// have started (turret sockets that open as the waves grow, Batch 3).
export const Requirement = z.object({
  pad: EntityRef.optional(),
  // Opt-in alternative to `pad`: either one done is enough (a parts works' operator after its input worker or its belt).
  orPad: EntityRef.optional(),
  coreLevel: z.number().int().positive().optional(),
  wave: z.number().int().positive().optional(),
  // Opt-in: the pad stays out of sight until this objective is done (story level 3: Tam's pad appears once protein has sold).
  objective: z.string().min(1).optional(),
});

const base = { id: EntityRef.optional(), at: Point };

export const CoreEntity = z.object({
  ...base,
  type: z.literal("sink.core"),
  // lit: false starts the core dark: no burn and no reactor-out countdown until its first fuel lights it.
  params: z.object({ fuel: z.number().int().nonnegative(), level: z.number().int().positive().default(1), lit: z.boolean().optional() }),
});
export const NodeEntity = z.object({
  ...base,
  type: NodeId,
  // Disabled nodes exist on the map but cannot be gathered until a pad enables them (source gating).
  enabled: z.boolean().default(true),
  // Not on the map (nothing can see or gather it) until this objective id is done, or a built-in cue: `@lit:S` (S seconds
  // after the reactor is first lit) or `@storm` (the first hazard starts). Story level 1: the gust and the storm uncover ore.
  hiddenUntil: z.string().min(1).optional(),
  // How many items this node holds before it is spent (default: its type's stock). Story level 1: each cell crate holds a few cells.
  stock: z.number().int().positive().optional(),
  // Which scrap heap model to draw (1 ship scrap, 2 flat scrap field, 3 fuselage tube); render-only. Absent: the models take turns by place in the node list.
  look: z.number().int().min(1).max(3).optional(),
});
export const SalesPointEntity = z.object({
  ...base,
  type: z.literal("sink.sales_point"),
  sells: z.array(ResId).min(1),
  // Waypoints from the map edge to the back of the line, around structures and through a gate (generator).
  route: z.array(Point).optional(),
  // Opt-in: the queue's slots in order, slot 0 at the window (generator; the line bends round what stands in the
  // way: plot plan). Without it the line is straight (content queueOffset/queueStep).
  queue: z.array(Point).min(1).optional(),
  // No customer arrives until this objective id is done or this built-in cue holds: `@reach:x,y,r` (the player has walked
  // within r of the point), `@lit:S`, `@storm`. Story level 3: Sela comes after the kiosk is found.
  openAfter: z.string().min(1).optional(),
});
export const RoleBinding = z.object({
  role: RoleId,
  from: SourceRef.optional(),
  to: TargetRef.optional(),
  // Bind the worker to one specific node entity (a fisher for pond 2).
  node: EntityRef.optional(),
});
export const HirePad = z.object({
  ...base,
  id: EntityRef,
  type: z.literal("pad.hire"),
  // First hire of its job kind: hidden until the player has done that job by hand (docs/ECONOMY-PLAN.md).
  manual: z.boolean().optional(),
  cost: Cost,
  role: RoleBinding,
  requires: Requirement.optional(),
  // Opt-in: the pad is withdrawn once this pad is done, unless the player has already paid into it
  // (the parts works' input worker once its belt is built first: plot plan Q7).
  dropWhen: z.object({ pad: EntityRef }).optional(),
  repeatable: z.boolean().default(false),
});
export const BuildPad = z.object({
  ...base,
  id: EntityRef,
  type: z.literal("pad.build"),
  cost: Cost,
  // What paying the pad does. struct.* places a structure or applies an upgrade, conv.* places a
  // converter; the others are data operations on a target entity.
  // "conv.level" raises the targeted converter one level (content `upgradeRates`).
  build: z.union([StructId, ConvId, z.enum(["node.enable", "sink.core.level", "zone.clear", "conv.level"])]),
  target: EntityRef.optional(),
  requires: Requirement.optional(),
  repeatable: z.boolean().default(false),
  big: z.boolean().default(false),
  // Where the structure stands once built, when not on the pad itself: a wall tower's site is a
  // post on its barrier line while the pad sits just inside the wall (R3 item 18).
  site: Point.optional(),
  // struct.conveyor: the belt's source (a converter type or store.depot) and target (a converter
  // type, sink.sales_point, sink.core or store.depot), looked up by type like worker roles.
  link: z.object({ from: z.string(), to: z.string() }).optional(),
  // Opt-in (story level 4): once built, every worker whose delivery target is `from` (a sink or converter
  // type) is re-pointed to `to`, with no pad and no cost. Off by default.
  repoint: z.object({ from: z.string(), to: z.string() }).optional(),
});
// A pre-placed converter or structure.
export const ConverterEntity = z.object({ ...base, type: ConvId });
export const StructureEntity = z.object({
  ...base,
  type: StructId,
  // struct.gate only: recruits arrive here on a timer and queue until the player admits them.
  // `after` (optional): an objective id; the arrival timer starts only once that objective is done, and each recruit
  // appears only while no hostile is alive (story Level 5: settlers come after the turret, between waves).
  arrivals: z.object({ every: z.number().positive(), total: z.number().int().positive(), after: z.string().optional() }).optional(),
});
export const CaptureEntity = z.object({
  ...base,
  type: CaptureId,
  // Seconds before it freezes over and is lost; overrides the lassoable's freezeTime (0 = never).
  freeze: z.number().nonnegative().optional(),
  // Story pods: the recruit starts this job on release (no hire pad), or the pod opens empty and
  // never counts as a rescue. Recruit lassoables only.
  joins: RoleBinding.optional(),
  decoy: z.boolean().optional(),
  // Not on the map (nothing can see, tow or count it) until this objective id is done.
  hiddenUntil: z.string().min(1).optional(),
  // A boss carries it: it moves to where the first boss breaks off or dies (still hidden until `hiddenUntil`).
  heldBy: z.literal("boss").optional(),
  // Picked up by hand (story level 5's helmet): once idle, walking up to it takes it at once,
  // with no loop, tow or trip home. An item lassoable only; it counts as delivered (a crates goal). Default off.
  pickup: z.literal(true).optional(),
  // Renderer only (the sim keeps it on the ground at `at`): drawn lodged `h` art metres up, offset `from` (world units),
  // until the hero comes within `r`; then it rattles loose and falls to `at` (story level 4's recorder in the hull).
  drop: z.object({ h: z.number().positive(), r: z.number().positive(), from: z.tuple([z.number(), z.number()]).optional() }).optional(),
});
// Static dressing placed at a world position (the Halcyon wreck): no sim state, never blocks.
export const DecorEntity = z.object({
  ...base,
  type: DecorId,
  /** Degrees about the vertical axis. */
  yaw: z.number().optional(),
  /** World units the base sits above (+) or below (-) the ground: a pod sunk into its deck. */
  lift: z.number().optional(),
  /** Degrees about its own sideways axis after the yaw: a lid swung open on its hinge. */
  roll: z.number().optional(),
  /** Multiplier on the model's catalogue size. */
  scale: z.number().positive().optional(),
  /** decor.deck_plate only: width, depth and thickness in world units, built in code. */
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]).optional(),
  /** decor.deck_plate only: surface colour (default deck steel). */
  color: z.string().optional(),
  /** decor.deck_plate only: the crash film's plate grid, panels across the width and depth (seams through the centre). */
  panels: z.tuple([z.number().positive(), z.number().positive()]).optional(),
  /** decor.road only: the centre line (two or more points) of a packed-dirt road, `width` world units across (`at` is its first point). */
  points: z.array(Point).min(2).optional(),
  width: z.number().positive().optional(),
});
// Barrier lines: contiguous sections, each built by walking along it with the line's resource.
export const BarrierSection = z.object({
  a: Point,
  b: Point,
  gate: z.boolean().default(false),
  prebuilt: z.boolean().default(false),
});
/**
 * A ring or open polyline given as points instead of sections: `points` are the vertices, a
 * section joins each consecutive pair (and the last back to the first when `closed`), and
 * `gates` / `prebuilt` list section indices. Normalised to `sections` before validation.
 */
function ringToSections(v: unknown): unknown {
  if (!v || typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  if (o.type !== "barrier.line" || o.sections !== undefined || !Array.isArray(o.points)) return v;
  const pts = o.points as unknown[];
  const closed = o.closed === true;
  const gates = new Set(Array.isArray(o.gates) ? o.gates as unknown[] : []);
  const pre = new Set(Array.isArray(o.prebuilt) ? o.prebuilt as unknown[] : []);
  const n = closed ? pts.length : pts.length - 1;
  const sections = [];
  for (let i = 0; i < n; i++) sections.push({ a: pts[i], b: pts[(i + 1) % pts.length], gate: gates.has(i), prebuilt: pre.has(i) });
  return { ...o, sections };
}
export const BarrierLineEntity = z.preprocess(ringToSections, z.object({
  id: EntityRef,
  type: z.literal("barrier.line"),
  res: ResId,
  // Defaults to the content param barrier.costPerSection.
  costPerSection: z.number().int().positive().optional(),
  sections: z.array(BarrierSection).min(1),
  // A closed line is a ring: the last section ends where the first begins, and "outside" means outside the polygon.
  closed: z.boolean().optional(),
  points: z.array(Point).optional(),
  gates: z.array(z.number().int().nonnegative()).optional(),
  prebuilt: z.array(z.number().int().nonnegative()).optional(),
}));
export const ZoneEntity = z.object({
  id: EntityRef,
  type: z.enum(["zone.blocked", "zone.waiting"]),
  rect: Rect,
  /** zone.blocked only: a static piece cleared together with the named zone.blocked (the rest of a gate rockfall's band, outpost-ops#202). */
  clearsWith: EntityRef.optional(),
  /**
   * zone.blocked dug by hand, opt-in (no engine bump): the commander cannot dig it until a sale of `sold` has happened after
   * objective `after` is done, plus `delay` seconds (the story cue that explains the slide is playing). Story level 3.
   */
  digAfter: z.object({ sold: z.string().min(1), after: z.string().min(1), delay: z.number().min(0).default(0) }).optional(),
});
/** Impassable ground that never clears (a ridge, rock outcrop or chasm): routes bend around it. One rect per entity; an L-shaped ridge is two. */
export const TERRAIN_KINDS = ["ridge", "outcrop", "chasm"] as const;
export const TerrainEntity = z.object({
  id: EntityRef,
  type: z.literal("zone.terrain"),
  kind: z.enum(TERRAIN_KINDS).default("ridge"),
  rect: Rect,
});
export const PreyZoneEntity = z.object({
  id: EntityRef,
  type: z.literal("zone.prey"),
  rect: Rect,
  animal: NodeId,
  n: z.number().int().positive(),
});

export const Entity = z.union([
  CoreEntity, NodeEntity, SalesPointEntity, HirePad, BuildPad, ConverterEntity, StructureEntity,
  CaptureEntity, BarrierLineEntity, ZoneEntity, TerrainEntity, PreyZoneEntity, DecorEntity,
]);
export type Entity = z.infer<typeof Entity>;

export const Person = z.object({
  role: z.union([z.literal("idle"), RoleId]),
  from: SourceRef.optional(),
  to: TargetRef.optional(),
  node: EntityRef.optional(),
  // Opt-in (story level 4: Tam once the crew is trained): after this objective is done the worker carries `carry` per trip and
  // alternates its deliveries between the two targets. Absent on every other person, so other levels play as before.
  boost: z.object({ after: EntityRef, carry: z.number().int().positive(), alternate: z.tuple([TargetRef, TargetRef]) }).optional(),
});

export const SIDES = ["n", "e", "s", "w"] as const;
export const Side = z.enum(SIDES);
export type Side = z.infer<typeof Side>;
export const Wave = z.object({
  t: z.number().nonnegative(),
  counts: z.record(HostileId, z.number().int().positive()),
  // Map edge(s) the wave attacks from; with a list, spawn k comes from side k mod length. Default "n".
  side: z.union([Side, z.array(Side).min(1)]).optional(),
  // Seconds between spawns; defaults to defense.spawnGap.
  gap: z.number().positive().optional(),
  // Boss-flag hostiles of this wave break off at this percent of their hp and walk back to their edge.
  bossRetreat: z.number().int().min(1).max(99).optional(),
  // Boss-flag hostiles of this wave stop walking while a guard, drone or the commander is within this many world
  // units, and their shots reach that far (they fight from there rather than walking up to the defenders).
  bossStandoff: z.number().positive().optional(),
  // Defend counters (outpost-ops#474): the wave's shape, set by the generator and named by its incoming hint. swarm: a big
  // pack of swarmlings; raider: few tough raiders and creatures; long: a mixed wave that keeps coming at a wider gap.
  shape: z.enum(["swarm", "raider", "warlord", "long"]).optional(),
  // Defend rates S8 (opt-in; absent = the gap schedule above, unchanged). Peak arrival rate in spawns per second, at most
  // MAX_SPAWN_RATE (one spawn per tick). Spawn k comes at the first tick where the arrivals reach k; the types interleave by
  // largest deficit. Not with `gap`. The sim expands it with waveSpawnTicks (packages/sim/src/schedule.ts).
  rate: z.number().positive().max(30).optional(),
  // Seconds from the first spawn to the peak rate; 0 or absent = flat. Needs `rate`.
  ramp: z.number().nonnegative().optional(),
  // The rate at the first spawn as a fraction of `rate` (default 0.25). Needs `rate`.
  rampFrom: z.number().positive().max(1).optional(),
  // Defend rates S9b (opt-in; absent = no reward, unchanged). Scrap paid out when this wave is beaten: the whole amount falls at
  // once as scrap pickups spread along the route the wave walked (its lane, from the map edge to its gate), like the old pack
  // spill, and the commander collects it like any loot. Income only: it counts toward no star and no goal card (Doug 2026-12-11).
  reward: z.number().int().positive().optional(),
});
/** One spawn per tick at TPS 30: the most a wave `rate` may be, after any mode `rateScale`. */
export const MAX_SPAWN_RATE = 30;
export const LevelEvent = z.object({
  type: EventId,
  warnAt: z.number().nonnegative(),
  start: z.number().nonnegative(),
  end: z.number().positive(),
});

/** Goal types added for the level families; each is a main objective kind in content/data/objectives.json. */
export const FAMILY_GOAL_TYPES = [
  "core_lit", "core_level", "build_count", "hazard_survive", "heat_hold", "fuel_full", "admit", "clear_zones", "house_all", "survive",
  "rescue", "rescue_all", "tow_trip", "rescue_before_freeze", "hunt", "protein", "rescue_housed", "tow_full_trip", "crates",
  "sell", "earn", "unlock", "sales_opened", "shelves_full", "streak", "sell_each", "hire", "earn_within", "bulk_order",
  "produce", "converters_running", "haul", "chain", "automate", "stockpile", "converter_level",
  "waves_survived", "kills", "boss", "turret_level", "salvage", "perimeter_before_wave1",
] as const;
const PosInt = z.number().int().positive();
/** Params an objective or family goal may carry; which ones a kind needs is data (objectives.json). */
export const GoalParams = {
  n: PosInt.optional(),
  k: PosInt.optional(),
  target: EntityRef.optional(),
  res: ResId.optional(),
  role: RoleId.optional(),
  build: StructId.optional(),
  pct: z.number().min(0).max(100).optional(),
  seconds: z.number().positive().optional(),
  machines: PosInt.optional(),
  fromLit: z.literal(1).optional(),
  sources: z.literal(1).optional(),
  decoys: z.literal(1).optional(),
};
export const Goal = z.union([
  z.discriminatedUnion("type", [
    z.object({ type: z.literal("build"), target: EntityRef }),
    z.object({ type: z.literal("population"), n: PosInt }),
    z.object({ type: z.literal("currency"), n: PosInt }),
    z.object({ type: z.literal("waves") }),
    z.object({ type: z.literal("serve_premium"), n: PosInt }),
  ]),
  z.object({ type: z.enum(FAMILY_GOAL_TYPES), ...GoalParams }),
]);
export type Goal = z.infer<typeof Goal>;

/** A named star objective. The first one of a level is its main goal and mirrors `goal`. */
export const Objective = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  params: z.record(z.string(), z.union([z.number(), z.string()])).default({}),
  label: z.string().optional(),
});
export type Objective = z.infer<typeof Objective>;

/** A goal as objective params: every field but `type`. */
export function goalParams(g: Goal): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const [k, v] of Object.entries(g)) if (k !== "type" && v !== undefined) out[k] = v as number | string;
  return out;
}

export const Rating = z.object({
  difficulty: z.number().min(0).max(1),
  botMargin: z.number(),
  botsPassed: z.array(z.string()),
});

export const SkinText = z.object({
  title: z.string(),
  goal: z.string(),
  tips: z.array(z.string()).default([]),
});

// Per-mode versions of a level (defend framework Phase 4): an overlay each of Cadet, Pilot and Captain applies on top of the level
// by applyModeOverlay. Absent on every level that has no per-mode versions, and on every story level.
export const MODE_NAMES = ["cadet", "pilot", "captain"] as const;
export type ModeKey = (typeof MODE_NAMES)[number];
/**
 * Game-wide settings a level may not carry (panel 2026-12-04, Doug approved): combat.traits is one content value (defaults.json, 31; story
 * levels 0 via legacyStats combatTraits). A level or mode param with one of these keys fails Manifest parsing (LevelParams below), and the
 * LevelParams type makes code that writes one fail typecheck.
 */
export const GAME_WIDE_PARAMS = ["combat.traits"] as const;
export type LevelParams = Record<string, number> & { [K in (typeof GAME_WIDE_PARAMS)[number]]?: never };
const levelParams = z.record(z.string(), z.number()).superRefine((p, ctx) => {
  for (const k of GAME_WIDE_PARAMS) if (k in p) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "param " + k + " is a game-wide content value; a level may not set it", path: [k] });
}) as unknown as z.ZodType<LevelParams, z.ZodTypeDef, LevelParams>;

export const ModeOverlay = z.object({
  // Attacker size scale: one number for every wave, or one per wave index (missing = 1). Warlords are never scaled.
  waveScale: z.union([z.number().positive(), z.array(z.number().positive())]).optional(),
  // Arrival rate scale for waves with `rate` (S8): one number for every wave, or one per wave index (missing = 1).
  rateScale: z.union([z.number().positive(), z.array(z.number().positive())]).optional(),
  // How many colonists (idle people) the mode starts with.
  colonists: z.number().int().nonnegative().optional(),
  // Level params for this mode: same keys as the level `params`, checked against the content defaults.
  params: levelParams.optional(),
  // Captain only: true marks this level's Captain mode as below the stand-in floor. The client shows a "Veteran trial" notice before the goal card. Not applied by the overlay.
  veteranTrial: z.boolean().optional(),
}).strict();
export type ModeOverlay = z.infer<typeof ModeOverlay>;
export const Modes = z.object({ cadet: ModeOverlay.optional(), pilot: ModeOverlay.optional(), captain: ModeOverlay.optional() }).strict();
export type Modes = z.infer<typeof Modes>;

export const Manifest = z.object({
  id: z.string().min(1),
  seed: z.number().int().nonnegative(),
  engineVersion: z.string(),
  contentVersion: z.string(),
  map: z.object({ w: z.number().positive(), h: z.number().positive(), zones: z.array(z.string()).default([]) }),
  modules: z.array(z.string()).min(1),
  start: Point,
  entities: z.array(Entity),
  people: z.array(Person).default([]),
  waves: z.array(Wave).default([]),
  events: z.array(LevelEvent).default([]),
  params: levelParams.default({}),
  modes: Modes.optional(),
  goal: Goal,
  // Level family (REDESIGN-R2 §5) and three star objectives; the first mirrors `goal`.
  family: Family.optional(),
  objectives: z.array(Objective).optional(),
  fail: z.array(MeterId).min(1),
  // Hazard warn, start and end ticks count from the dark core being lit; an unlit core has no hazards.
  hazardsFromLit: z.boolean().optional(),
  // Training levels only (story): these module exclusions are lifted, e.g. ["lasso+defense"] for story level 5,
  // which tows a dropped helmet home once the last wave has broken.
  allowExcluded: z.array(z.string()).optional(),
  rating: Rating.optional(),
  // Client only, never read by the sim: "always" shows the guide arrow from the first tick (story
  // levels); "night" lighting for the 3D renderer.
  guide: z.literal("always").optional(),
  lighting: z.enum(["day", "night"]).optional(),
  // Player-facing text per skin id. Never read by the sim.
  text: z.record(z.string(), SkinText).default({}),
});
export type Manifest = z.infer<typeof Manifest>;

const isHire = (e: Entity): e is z.infer<typeof HirePad> => e.type === "pad.hire";
const isBuild = (e: Entity): e is z.infer<typeof BuildPad> => e.type === "pad.build";

/** Validate references between a manifest and the content set. Throws on the first failure. */
export function checkManifest(m: Manifest, c: Content): void {
  const fail = (msg: string): never => { throw new Error(`${m.id}: ${msg}`); };
  const darkCore = (): boolean => m.entities.some((e) => e.type === "sink.core" && "params" in e && (e.params as { lit?: boolean }).lit === false);
  // Objective kinds and their params are data (objectives.json); main goals must be main-capable kinds.
  const checkObjective = (where: string, kind: string, params: Record<string, number | string>, main: boolean): void => {
    const def = c.objectives[kind];
    if (!def) return fail(`${where}: unknown objective kind ${kind}`);
    if (main && !def.main) fail(`${where}: ${kind} cannot be a main goal`);
    for (const k of Object.keys(params)) if (!(k in def.params)) fail(`${where}: ${kind} takes no param ${k}`);
    for (const [k, spec] of Object.entries(def.params)) {
      const v = params[k];
      if (v === undefined) { if (!spec.endsWith("?")) fail(`${where}: ${kind} needs param ${k}`); continue; }
      const t = spec.replace("?", "");
      const ok = typeof v === "number"
        ? (t === "int" && Number.isInteger(v) && v > 0) || (t === "seconds" && v > 0) || (t === "pct" && v >= 0 && v <= 100) || (t === "flag" && v === 1)
        : (t === "res" && c.resources[v] !== undefined) || (t === "role" && c.roles[v] !== undefined)
          || (t === "struct" && c.structures[v] !== undefined) || (t === "pad" && m.entities.some((e) => isBuild(e) && e.id === v));
      if (!ok) fail(`${where}: param ${k} of ${kind} must be a valid ${t}`);
    }
    // Waiting on a core that is never dark would wait for ever.
    if ((kind === "core_lit" || params["fromLit"] !== undefined) && !darkCore()) fail(`${where}: ${kind} needs a dark core (lit: false)`);
  };
  for (const mod of m.modules) if (!c.modules[mod]) fail(`unknown module ${mod}`);
  const active = new Set(m.modules);
  for (const [id, def] of Object.entries(c.modules)) {
    if (def.alwaysOn && !active.has(id)) fail(`module ${id} is always on but missing`);
    if (!active.has(id)) continue;
    for (const r of def.requires) if (!active.has(r)) fail(`module ${id} requires ${r}`);
    for (const e of def.excludes) if (active.has(e) && !m.allowExcluded?.includes(`${id}+${e}`)) fail(`module ${id} excludes ${e}`);
  }

  const ids = new Map<string, Entity>();
  for (const e of m.entities) {
    const id = "id" in e ? e.id : undefined;
    if (id !== undefined) {
      if (ids.has(id)) fail(`duplicate entity id ${id}`);
      ids.set(id, e);
    }
  }
  const padBuilds = new Map<string, string>(); // pad id -> what it builds
  const checkBinding = (where: string, b: z.infer<typeof RoleBinding> | z.infer<typeof Person>) => {
    if (b.role === "idle") return;
    const role = c.roles[b.role];
    if (!role) return fail(`${where} has unknown role ${b.role}`);
    if (b.from !== undefined) {
      if (b.from === STORE_DEPOT) { /* haulers take from the depot */ }
      else if (b.from.startsWith("node.")) { if (!c.nodes[b.from] && !c.animals[b.from]) fail(`${where} takes from unknown ${b.from}`); }
      else if (!c.converters[b.from]) fail(`${where} takes from unknown ${b.from}`);
    }
    if (b.to !== undefined && b.to !== STORE_DEPOT && !c.sinks[b.to] && !c.converters[b.to]) fail(`${where} delivers to unknown ${b.to}`);
    if (b.node !== undefined) {
      const n = ids.get(b.node);
      if (!n || !n.type.startsWith("node.")) fail(`${where} binds unknown node ${b.node}`);
    }
    if (role.behavior === "gather_deliver" && (b.from === undefined || b.to === undefined)) fail(`${where}: gather_deliver roles need from and to`);
    if (role.behavior === "collect_deliver" && (b.from === undefined || b.to === undefined)) fail(`${where}: collect_deliver roles need from and to`);
    if (role.behavior === "hunt" && (b.from === undefined || !c.animals[b.from])) fail(`${where}: hunt roles need an animal in from`);
    if (role.behavior === "haul" && b.from !== STORE_DEPOT) fail(`${where}: haul roles take from ${STORE_DEPOT}`);
    if (b.to === STORE_DEPOT && !m.entities.some((e) => isBuild(e) && e.build === "struct.depot") && !m.entities.some((e) => e.type === "struct.depot")) fail(`${where} delivers to a depot the level never builds`);
  };

  let barrierLines = 0;
  for (const e of m.entities) {
    switch (e.type) {
      case "sink.core": break;
      case "sink.sales_point":
        for (const r of e.sells) if (!c.resources[r]) fail(`sells unknown ${r}`);
        break;
      case "pad.hire":
        for (const r of Object.keys(e.cost)) if (!c.resources[r]) fail(`pad ${e.id} costs unknown ${r}`);
        checkBinding(`pad ${e.id}`, e.role);
        break;
      case "pad.build": {
        for (const r of Object.keys(e.cost)) if (!c.resources[r]) fail(`pad ${e.id} costs unknown ${r}`);
        const b = e.build;
        padBuilds.set(e.id, b);
        if (b === "conv.level") {
          const t = e.target !== undefined ? ids.get(e.target) : undefined;
          const conv: string | undefined = t && isBuild(t) ? t.build : t?.type;
          if (!conv || !conv.startsWith("conv.") || conv === "conv.level" || !c.converters[conv]) fail(`pad ${e.id} must target a converter or a pad that builds one`);
          else if (c.converters[conv]!.upgradeRates.length === 0) fail(`pad ${e.id}: ${conv} has no upgrade levels`);
        } else if (b === "node.enable") {
          const t = e.target !== undefined ? ids.get(e.target) : undefined;
          if (!t || !t.type.startsWith("node.") || !c.nodes[t.type]) fail(`pad ${e.id} must target a node to enable`);
        } else if (b === "zone.clear") {
          const t = e.target !== undefined ? ids.get(e.target) : undefined;
          if (!t || t.type !== "zone.blocked") fail(`pad ${e.id} must target a zone.blocked`);
        } else if (b === "sink.core.level") {
          // nothing to target
        } else if (b.startsWith("conv.")) {
          if (!c.converters[b]) fail(`pad ${e.id} builds unknown converter ${b}`);
        } else if (c.upgrades[b]) {
          const up = c.upgrades[b]!;
          if (up.target !== undefined) {
            const t = e.target !== undefined ? ids.get(e.target) : undefined;
            const builds = t && isBuild(t) ? t.build : t?.type;
            if (builds !== up.target) fail(`pad ${e.id} upgrade ${b} must target a pad or entity of type ${up.target}`);
          }
        } else if (!c.structures[b]) fail(`pad ${e.id} builds unknown ${b}`);
        if (e.repeatable && b !== "sink.core.level" && b !== "conv.level" && !c.structures[b] && !c.upgrades[b]) fail(`pad ${e.id} cannot repeat ${b}`);
        break;
      }
      case "barrier.line": {
        barrierLines++;
        if (!c.resources[e.res]) fail(`barrier ${e.id} uses unknown resource ${e.res}`);
        if (!e.sections.some((s) => s.gate)) fail(`barrier ${e.id} needs at least one gate section`);
        for (let i = 1; i < e.sections.length; i++) {
          const prev = e.sections[i - 1]!, cur = e.sections[i]!;
          if (prev.b[0] !== cur.a[0] || prev.b[1] !== cur.a[1]) fail(`barrier ${e.id} section ${i} is not contiguous`);
        }
        for (const s of e.sections) if (s.a[0] === s.b[0] && s.a[1] === s.b[1]) fail(`barrier ${e.id} has a zero-length section`);
        if (e.closed) {
          const first = e.sections[0]!, last = e.sections[e.sections.length - 1]!;
          if (e.sections.length < 3 || last.b[0] !== first.a[0] || last.b[1] !== first.a[1]) fail(`barrier ${e.id} is closed but does not form a ring`);
        }
        for (const i of [...(e.gates ?? []), ...(e.prebuilt ?? [])]) if (i >= e.sections.length) fail(`barrier ${e.id} names section ${i}, which does not exist`);
        break;
      }
      case "zone.blocked":
      case "zone.waiting":
        if (e.clearsWith !== undefined) {
          const t = ids.get(e.clearsWith);
          if (e.type !== "zone.blocked" || !t || t.type !== "zone.blocked" || t.id === e.id) fail(`zone ${e.id} clears with ${e.clearsWith}, which is not another zone.blocked`);
        }
        break;
      case "zone.terrain":
        break;
      case "zone.prey":
        if (!c.animals[e.animal]) fail(`zone ${e.id} roams unknown animal ${e.animal}`);
        break;
      default: {
        const t: string = e.type;
        if (t.startsWith("node.")) { if (!c.nodes[t]) fail(`unknown node type ${t}`); }
        else if (t.startsWith("conv.")) { if (!c.converters[t]) fail(`unknown converter type ${t}`); }
        else if (t.startsWith("struct.")) {
          if (!c.structures[t]) fail(`unknown structure type ${t}`);
          if ("arrivals" in e && e.arrivals && t !== "struct.gate") fail(`only struct.gate takes arrivals`);
        }
        else if (t.startsWith("capture.")) {
          if (!c.lassoables[t]) fail(`unknown lassoable ${t}`);
          const cap = e as z.infer<typeof CaptureEntity>;
          if ((cap.joins || cap.decoy) && c.lassoables[t]!.result !== "recruit") fail(`${t}: joins and decoy need a recruit lassoable`);
          if (cap.pickup && c.lassoables[t]!.result !== "item") fail(`${t}: pickup needs an item lassoable`);
          if (cap.joins && cap.decoy) fail(`${t}: a decoy pod has nobody to join`);
          if (cap.joins) checkBinding(`capture ${cap.id ?? t}`, cap.joins);
        }
        else if (t.startsWith("decor.")) { /* dressing: the renderer shows what it has */ }
        else fail(`unknown entity type ${t}`);
      }
    }
  }
  const cores = m.entities.filter((e) => e.type === "sink.core");
  if (cores.length !== 1) fail(`exactly one sink.core required, found ${cores.length}`);
  const waiting = m.entities.filter((e) => e.type === "zone.waiting");
  if (waiting.length > 1) fail(`at most one zone.waiting`);
  const gates = m.entities.filter((e) => e.type === "struct.gate" && "arrivals" in e && e.arrivals);
  if (gates.length > 1) fail(`at most one arrivals gate`);
  for (const g of gates) {
    const after = g.type === "struct.gate" ? g.arrivals?.after : undefined;
    if (after !== undefined && !m.objectives?.some((o) => o.id === after)) fail(`gate arrivals after unknown objective ${after}`);
  }

  for (const e of m.entities) {
    if (!isHire(e) && !isBuild(e)) continue;
    for (const req of [e.requires?.pad, e.requires?.orPad, isHire(e) ? e.dropWhen?.pad : undefined]) {
      if (req !== undefined && !padBuilds.has(req) && !m.entities.some((x) => isHire(x) && x.id === req)) fail(`pad ${e.id} requires unknown pad ${req}`);
    }
    const reqObj = e.requires?.objective;
    if (reqObj !== undefined && !m.objectives?.some((o) => o.id === reqObj)) fail(`pad ${e.id} requires unknown objective ${reqObj}`);
    if (isBuild(e) && e.target !== undefined && !ids.has(e.target)) fail(`pad ${e.id} targets unknown entity ${e.target}`);
  }
  for (const [k, p] of m.people.entries()) checkBinding(`person ${k}`, p);
  for (const w of m.waves) for (const h of Object.keys(w.counts)) if (!c.hostiles[h]) fail(`wave spawns unknown hostile ${h}`);
  for (const w of m.waves) if (w.bossRetreat !== undefined && !Object.keys(w.counts).some((h) => c.hostiles[h]?.boss)) fail(`bossRetreat needs a boss in its wave`);
  m.waves.forEach((w, k) => {
    if (w.rate === undefined) {
      if (w.ramp !== undefined || w.rampFrom !== undefined) fail(`wave ${k}: ramp and rampFrom need rate`);
      return;
    }
    if (w.gap !== undefined) fail(`wave ${k}: rate and gap cannot both be set`);
    // the live-cap shift is one offset for the running wave, so rate waves never overlap
    for (const mode of [undefined, ...MODE_NAMES]) {
      const ml = (mode ? m.modes?.[mode]?.params?.["defense.maxLive"] : undefined) ?? m.params["defense.maxLive"];
      if (ml !== undefined && ml > 1) fail(`wave ${k}: rate needs defense.maxLive 1${mode ? ` (modes.${mode})` : ""}`);
    }
    for (const mode of MODE_NAMES) {
      const f = rateScaleOf(m.modes?.[mode], k);
      if (w.rate * f > MAX_SPAWN_RATE) fail(`wave ${k}: rate ${w.rate} x modes.${mode}.rateScale ${f} is above ${MAX_SPAWN_RATE} spawns per second (one per tick)`);
    }
  });
  for (const w of m.waves) if (w.bossStandoff !== undefined && !Object.keys(w.counts).some((h) => c.hostiles[h]?.boss)) fail(`bossStandoff needs a boss in its wave`);
  for (const ev of m.events) {
    if (!c.events[ev.type]) fail(`unknown event ${ev.type}`);
    if (!(ev.warnAt <= ev.start && ev.start < ev.end)) fail(`event ${ev.type} must have warnAt <= start < end`);
  }
  if (active.has("defense") && m.waves.length === 0) fail(`defense needs waves`);
  if (active.has("hazard_events") && m.events.length === 0) fail(`hazard_events needs at least one event`);
  if (m.hazardsFromLit && !darkCore()) fail(`hazardsFromLit needs a dark core (lit: false)`);
  if (active.has("hunting") && !m.entities.some((e) => e.type === "zone.prey")) fail(`hunting needs a zone.prey`);
  if (active.has("lasso") && !m.entities.some((e) => e.type.startsWith("capture."))) fail(`lasso needs a lassoable`);
  if (!active.has("barrier_lines") && barrierLines > 0) fail(`barrier.line entities need the barrier_lines module`);
  if (m.fail.includes("meter.base_health") && !active.has("defense")) fail(`meter.base_health only fails with defense`);
  if (m.goal.type === "build") {
    const t = ids.get(m.goal.target);
    if (!t || !isBuild(t)) fail(`goal targets unknown pad ${m.goal.target}`);
  }
  if (m.goal.type === "waves" && m.waves.length === 0) fail(`waves goal needs waves`);
  checkObjective("goal", m.goal.type, goalParams(m.goal), true);
  // Main goals that count something only a hazard or a wave produces need one scheduled.
  if (m.goal.type === "hazard_survive" && m.events.length === 0) fail(`hazard_survive goal needs events`);
  if (["waves_survived", "kills", "boss", "perimeter_before_wave1"].includes(m.goal.type) && m.waves.length === 0) fail(`${m.goal.type} goal needs waves`);
  if (m.goal.type === "boss" && !m.waves.some((w) => Object.keys(w.counts).some((h) => c.hostiles[h]?.boss || (c.hostiles[h]?.armour ?? 0) > 0))) fail(`boss goal needs a boss or warlord in a wave`);
  if (m.objectives !== undefined) {
    // Generated levels have exactly three; story levels get one star per goal (outpost-ops#123), up to eight.
    const most = m.id.startsWith("story-") ? 8 : 3;
    if (m.objectives.length < 3 || m.objectives.length > most) fail(`objectives must list exactly three (main goal first)${most > 3 ? `, or up to ${most} in a story level` : ""}, found ${m.objectives.length}`);
    const seen = new Set<string>();
    m.objectives.forEach((o, i) => {
      if (seen.has(o.id)) fail(`duplicate objective id ${o.id}`);
      seen.add(o.id);
      checkObjective(`objective ${o.id}`, o.kind, o.params, i === 0);
    });
    const main = m.objectives[0];
    if (main) {
      const gp = goalParams(m.goal);
      const same = main.kind === m.goal.type && Object.keys(gp).length === Object.keys(main.params).length
        && Object.entries(gp).every(([k, v]) => main.params[k] === v);
      if (!same) fail(`objective ${main.id} must mirror the goal (${m.goal.type})`);
    }
  }
  for (const e of m.entities) {
    if (!e.type.startsWith("node.")) continue;
    const until = (e as z.infer<typeof NodeEntity>).hiddenUntil;
    if (until === undefined) continue;
    // `@lit:S` (S seconds after the reactor is first lit) and `@storm` (the first hazard starts) are built-in cues, not objectives
    if (until.startsWith("@")) {
      if (!/^@(lit:\d+(\.\d+)?|storm)$/.test(until)) fail(`${e.type}: hiddenUntil cue ${until} is not @lit:<seconds> or @storm`);
      continue;
    }
    const o = (m.objectives ?? []).find((x) => x.id === until);
    if (!o) fail(`${e.type}: hiddenUntil names unknown objective ${until}`);
    else if (c.objectives[o.kind]?.guard) fail(`${e.type}: hiddenUntil cannot wait on guard objective ${until}`);
  }
  for (const e of m.entities) {
    if (!e.type.startsWith("capture.")) continue;
    const until = (e as z.infer<typeof CaptureEntity>).hiddenUntil;
    // a carried capture would be seen at its start spot and then jump to the boss, and needs a boss to carry it
    if ((e as z.infer<typeof CaptureEntity>).heldBy) {
      if (until === undefined) fail(`${e.type}: heldBy needs hiddenUntil`);
      if (!m.waves.some((w) => Object.keys(w.counts).some((h) => c.hostiles[h]?.boss))) fail(`${e.type}: heldBy needs a boss in a wave`);
    }
    if (until === undefined) continue;
    // A guard only settles when the level ends, so it could never reveal anything in play.
    const o = (m.objectives ?? []).find((x) => x.id === until);
    if (!o) fail(`${e.type}: hiddenUntil names unknown objective ${until}`);
    else if (c.objectives[o.kind]?.guard) fail(`${e.type}: hiddenUntil cannot wait on guard objective ${until}`);
  }
  for (const k of Object.keys(m.params)) if (!(k in c.defaults)) fail(`param ${k} has no content default`);
  for (const mode of MODE_NAMES) {
    const o = m.modes?.[mode];
    if (!o) continue;
    for (const k of Object.keys(o.params ?? {})) if (!(k in c.defaults)) fail(`modes.${mode}: param ${k} has no content default`);
    if (Array.isArray(o.waveScale) && o.waveScale.length > m.waves.length) fail(`modes.${mode}: waveScale has ${o.waveScale.length} entries for ${m.waves.length} waves`);
    if (Array.isArray(o.rateScale) && o.rateScale.length > m.waves.length) fail(`modes.${mode}: rateScale has ${o.rateScale.length} entries for ${m.waves.length} waves`);
  }
}

/** The `rate` multiplier of wave k in a mode overlay (absent = 1). */
export function rateScaleOf(o: { rateScale?: number | number[] | undefined } | undefined, k: number): number {
  const r = o?.rateScale;
  return r === undefined ? 1 : typeof r === "number" ? r : r[k] ?? 1;
}

/** The one shared apply function: the level as played in `mode`. Pure; returns the level itself when it has no `modes`
 * (so a mode-less or story level is untouched), otherwise a copy without `modes` (so applying twice changes nothing).
 * waveScale multiplies each wave's attacker counts (rounded, at least 1); counts of a warlord (isWarlord) are never scaled.
 * rateScale multiplies the `rate` of rate waves (capped at MAX_SPAWN_RATE).
 * colonists sets the number of idle people; params overlay the level params. */
export function applyModeOverlay<L extends object>(level: L, mode: ModeKey, isWarlord: (hostile: string) => boolean = (h) => h === "hostile.boss_armoured"): L {
  const lv = level as unknown as { modes?: Modes; waves?: { counts: Record<string, number> }[]; people?: { role: string }[]; params?: Record<string, number> };
  if (lv.modes === undefined) return level;
  const x = JSON.parse(JSON.stringify(level)) as typeof lv;
  const o = x.modes?.[mode];
  delete x.modes;
  if (o) {
    if (o.waveScale !== undefined) (x.waves ?? []).forEach((w, k) => {
      const f = typeof o.waveScale === "number" ? o.waveScale : (o.waveScale as number[])[k] ?? 1;
      for (const [h, n] of Object.entries(w.counts)) if (!isWarlord(h)) w.counts[h] = Math.max(1, Math.round(n * f));
    });
    // rateScale multiplies the rate of the waves that have one. Validation rejects a product above the cap; this clamp is a last
    // resort so a level never fails to load at play time.
    if (o.rateScale !== undefined) ((x.waves ?? []) as { rate?: number }[]).forEach((w, k) => {
      if (w.rate !== undefined) w.rate = Math.min(MAX_SPAWN_RATE, w.rate * rateScaleOf(o, k));
    });
    if (o.colonists !== undefined) {
      const people = x.people ?? [];
      let idle = people.filter((p) => p.role === "idle").length;
      while (idle > o.colonists) { people.splice(people.map((p) => p.role).lastIndexOf("idle"), 1); idle--; }
      while (idle < o.colonists) { people.push({ role: "idle" }); idle++; }
      x.people = people;
    }
    if (o.params) x.params = { ...(x.params ?? {}), ...o.params };
  }
  return x as unknown as L;
}
