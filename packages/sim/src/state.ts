import type { Vec } from "./fixed.js";
import type { Rng } from "./rng.js";

// All of this is plain data: no classes, no functions, no references between
// objects (indices and ids only), so it can be hashed, cloned and replayed.
// Field names follow Contract 1 in docs/PLAN.md; other packages code against them.

export interface PlayerState {
  pos: Vec;
  face: 1 | -1;
  /** Carried items in pickup order; the top of the stack is the last entry. */
  stack: string[];
  /** Ticks until the next automatic action check. */
  actCd: number;
  /** Ticks until the next auto-attack. */
  atkCd: number;
  /** Ticks until the next barrier build payment. */
  buildCd: number;
  /** Capture ids being towed, in chain order. */
  tow: number[];
  /** True on ticks where the input vector was non-zero. */
  moving: boolean;
  /** Pad the player is standing on (first visible, unfinished pad in range), or null. */
  padId: string | null;
  /** Ticks the player has stood on `padId` without leaving; payment starts at `pads.dwell`. */
  padDwell: number;
  /** Set when a purchase completes: no pad takes payment until the player has stepped off every pad (Batch 3: no spillover into the next upgrade). */
  padLeave?: boolean;
  /** Ticks until a hostile in contact can hit the player again. */
  hitCd: number;
  /** Ticks until the ranged shot is ready again. */
  shotCd: number;
  /** Ticks of slowed walking left after an animal bite, and the FP share of speed kept meanwhile. */
  stun: number;
  stunSlow: number;
  /** Health; animal bites take it, it heals back after a quiet spell, and at 0 the player is knocked down. */
  hp: number;
  /** Ticks until the next point of healing (restarts at player.healDelay on every hit). */
  healCd: number;
  /** Knocked down (medic levels): ticks lying so far; absent while up. */
  down?: number;
  /** Ticks left of a medic patching the downed commander up (absent when none is at work). */
  healT?: number;
  /** Ticks stood at a med bay healing (bay and medic levels). */
  bayT?: number;
  /** Id of the medic a standing, hurt commander is being healed by (medic levels); absent when none is. */
  healBy?: number;
}

export interface NodeState {
  id: string | null;
  type: string;
  pos: Vec;
  /** Items left; null for infinite nodes. */
  stock: number | null;
  regrowAcc: number;
  enabled: boolean;
  /** Set while the node is buried: disabled and not drawn until this objective is done (then cleared). */
  hiddenUntil?: string;
}

export interface CoreState {
  pos: Vec;
  fuel: number;
  level: number;
  /** Burn accumulator in FP per tick, so a hazard can speed the burn by a ratio. */
  burnAcc: number;
  /** meter.lifeline in parts per million of full. */
  lifeline: number;
  /** Set (true) while a manifest-dark core waits for its first fuel: no burn, no countdown. */
  dormant?: boolean;
}

export interface CustomerState {
  /** Unique per level, in arrival order. */
  id: number;
  kind: string;
  res: string;
  want: number;
  patience: number;
  patienceMax: number;
  pos: Vec;
  angry: boolean;
  /** Next route waypoint: counts up on the way in (route length = in line), down on the way out. */
  leg: number;
}

export interface SalesState {
  pos: Vec;
  register: Vec;
  pile: Vec;
  /** Currency waiting at the register for the player to collect. */
  pileN: number;
  shelf: Record<string, number>;
  sells: string[];
  queue: CustomerState[];
  leaving: CustomerState[];
  spawnAcc: number;
  /** Opt-in: no customer spawns until this cue holds (see manifest `openAfter`); `opened` latches once it does. */
  openAfter?: string;
  opened?: boolean;
  premiumServed: number;
  nextCustomerId: number;
  /** Queue slot 0 (beside the stall, on the side facing the map interior); slot k = queueAt + k × queueStep. */
  queueAt: Vec;
  queueStep: Vec;
  /** Explicit queue slots (slot 0 first) when the level gives them; slots past the last continue in a straight line. */
  queueSlots?: Vec[];
  /** x of the map edge customers arrive from and leave to (the edge on the stall's side), fixed point. */
  edgeX: number;
  /** Waypoints from the map edge (first) to the back of the line (last), fixed point. */
  route: Vec[];
  /** Customer at the window, ticks spent and ticks needed; present only while a timed sale is under way. */
  serving?: { customer: number; ticks: number; of: number };
}

export type ResidentStatus = "ok" | "injured" | "healing" | "frozen" | "towed" | "releasing" | "waiting" | "arriving" | "dead";

export interface Assignment {
  /** Node type, animal type, converter type or store.depot the worker takes from. */
  from: string | null;
  /** Sink, converter type or store.depot the worker delivers to. */
  to: string | null;
  /** Bound node entity id, when the worker serves one specific node. */
  node: string | null;
  /** Guard post index along the first barrier line. */
  post: number | null;
}

export interface ResidentState {
  id: number;
  pos: Vec;
  /** "idle" or a role id. */
  role: string;
  /** "ok" residents live in the base and count toward population, as do injured and healing ones. */
  status: ResidentStatus;
  carry: string | null;
  n: number;
  mode: "gather" | "deliver";
  /** Entity id (node, converter, structure) the worker is heading for, or null. */
  target: string | null;
  assign: Assignment;
  /** Opt-in per manifest person (see Person.boost): bigger load and alternating delivery targets once `after` is done. */
  boost?: { after: string; carry: number; alternate: [string, string] };
  /** Ticks until the worker's next work action (gather, deliver, attack). */
  acc: number;
  /** Ticks left in a timed status (healing). */
  timer: number;
  /** Slot on the idle ring around the core. */
  slot: number;
  /** Frost while the reactor is out, per mille (0..1000); 1000 means frozen to death. */
  frost: number;
  /** How the resident joined: in the manifest's people, released from a pod, admitted at the gate, or (bit 16, no gate) walked up after a guard died. */
  origin: "start" | "rescue" | "gate" | "walkup";
  /** Guards only, once first hit: health left (absent = full, the role's hp). */
  hp?: number;
  /** Downed guard: ticks since it fell (#92); at guards.downTicks it dies. */
  downAge?: number;
}

export interface PadState {
  /** Where the built structure stands, when not on the pad (wall towers). */
  site?: Vec;
  id: string;
  type: "pad.hire" | "pad.build";
  pos: Vec;
  done: boolean;
  paid: Record<string, number>;
  /** Hidden while a required pad is undone. */
  visible: boolean;
  /** Visible but unusable: core level too low, or no idle resident for a hire pad. */
  locked: boolean;
}

export interface StructureState {
  id: string;
  type: string;
  pos: Vec;
  level: number;
  hp?: number;
  hpMax?: number;
  /** Ticks until the structure's next action (ranged defense shot). */
  acc: number;
  /** Guard posts: hp of the drones docked in the post between waves (#28); they keep their hp and launch with the next wave. */
  docked?: number[];
}

export interface BarrierSectionState {
  a: Vec;
  b: Vec;
  built: boolean;
  hp: number;
  hpMax: number;
  gate: boolean;
  /** Resource units paid toward building this section. */
  paid: number;
  /** Set when a hostile destroyed this section while repair is enabled; rebuilding then costs the repair price. */
  broken?: boolean;
}

export interface BarrierState {
  id: string;
  a: Vec;
  b: Vec;
  res: string;
  costPerSection: number;
  sections: BarrierSectionState[];
  /** A ring: the last section ends at the first section's start; "outside" is outside the polygon. */
  closed: boolean;
}

export interface Rect { x: number; y: number; w: number; h: number }

export interface ZoneState {
  id: string;
  type: "zone.blocked" | "zone.waiting" | "zone.terrain";
  rect: Rect;
  /** Terrain only: the look (ridge, outcrop, chasm). */
  kind?: string;
  /** Never set on terrain: nothing clears it. */
  cleared: boolean;
  /** zone.blocked: a static band piece cleared together with this zone.blocked id (a gate rockfall's band). */
  clearsWith?: string;
  /** zone.blocked dug by hand (zones.digSeconds > 0): ticks spent on the square at the edge being dug; absent until digging starts. */
  dig?: number;
  /** The edge being dug (the side the commander stands on): its square is the one the ring fills over. */
  digEdge?: "w" | "e" | "n" | "s";
  /** zone.blocked with a manifest `digAfter`: the lock. `unlockTick` is when digging opens (-1 until the qualifying sale happens). */
  digLock?: { sold: string; after: string; delay: number; unlockTick: number };
}

export interface PreyZoneState {
  id: string;
  rect: Rect;
  animal: string;
}

export interface CaptureState {
  id: number;
  type: string;
  pos: Vec;
  /** hidden: off the map until the `hiddenUntil` objective is done, then idle. */
  state: "hidden" | "idle" | "towed" | "releasing";
  timer: number;
  /** Ticks left before it freezes over and is lost (while idle or towed); 0 = no freeze timer. */
  freezeTicks: number;
  /** The recruit's job on release (a crew member who starts work at once); absent = idle colonist. */
  joins?: { role: string; from: string | null; to: string | null; node: string | null };
  /** An empty pod: towed like any other, opens with nobody inside, never counts as a rescue. */
  decoy?: boolean;
  /** Objective id that reveals a hidden capture. */
  hiddenUntil?: string;
  /** Carried by a boss until it breaks off or dies, then left where that happened (cleared once dropped). */
  heldBy?: "boss";
  /** Taken by walking up to it (manifest `pickup`): never looped or towed. */
  pickup?: true;
  /** A pickup capture cannot be taken before this tick: revealed, it is seen and spoken of first (level 5 helmet). */
  takeAt?: number;
  /** A pickup capture the story holds back (director action `pickupHold`): it cannot be taken until the story lets go, whoever stands on it. */
  hold?: true;
}

export interface PreyState {
  id: number;
  pos: Vec;
  hp: number;
  alive: boolean;
  /** Ticks until respawn while dead. */
  respawn: number;
  /** Index into state.preyZones. */
  zone: number;
  vel: Vec;
  /** Ticks until the next heading change. */
  turn: number;
  /** Dangerous animals: ticks until the next bite, and whether it is charging someone. */
  atk: number;
  charging: boolean;
}

export interface HostileState {
  id: number;
  type: string;
  pos: Vec;
  hp: number;
  hpMax: number;
  /** Map edge it attacked from. */
  side: "n" | "e" | "s" | "w";
  /** "core" while walking in, "barrier" while hitting a section, "base" while attacking the core, "troop" while fighting a soldier. */
  target: "core" | "barrier" | "base" | "troop";
  acc: number;
  /** Only with defense.maxLive > 1: the wave (1-based) it belongs to. */
  w?: number;
  /** Hp at or below which it breaks off and retreats (a wave's bossRetreat); absent = fights to the end. */
  retreatHp?: number;
  /** Stops walking while a defender is this close, and shoots this far (a wave's bossStandoff); absent = walks on. */
  standoff?: number;
  /** Ticks until the next shot / lunge wind-up left (stands still while > 0) / lunge cooldown. */
  shotCd?: number; windup?: number; lungeCd?: number;
}

/** A soldier trained by a guard post (Batch 3): fights hostiles hand to hand and can die. */
export interface TroopState {
  id: number;
  pos: Vec;
  hp: number;
  hpMax: number;
  /** Ticks until its next blow. */
  acc: number;
  /** Id of the guard post that trained it (it returns there when the field is clear). */
  home: string;
}

export interface DropState {
  id: number;
  res: string;
  pos: Vec;
  /** S9b: wave-completion reward scrap. Income only: picking it up counts toward no salvage goal. Absent on every other drop. */
  reward?: true;
}

export interface ConverterState {
  id: string;
  type: string;
  pos: Vec;
  inQ: string[];
  out: number;
  acc: number;
  operatorPos: Vec;
  pickupPos: Vec;
  /** 1-based; a conv.level pad raises it up to 1 + upgradeRates.length. */
  level: number;
}

export interface DepotState {
  pos: Vec;
  stock: Record<string, number>;
  /** Stored resources in order of first arrival; the k-th has the k-th pickup pad. */
  stores: string[];
}

export interface MetersState {
  /** Mirrors core.lifeline for readers of the meters block. */
  lifeline: number;
  baseHealth: number;
  baseHealthMax: number;
}

export interface WavesState {
  idx: number;
  pending: { tick: number; type: string; side: "n" | "e" | "s" | "w"; retreatPct?: number; standoff?: number; w?: number }[];
  /** True once a wave has spawned until every hostile is dead. */
  active: boolean;
  /** No wave starts before this tick (a quiet spell after the last one was cleared). */
  quietUntil: number;
  /** Only with defense.maxLive > 1: the waves (1-based start order) with attackers still to spawn or alive, and when the last one started. */
  live?: number[];
  lastStart?: number;
  /** Only with defense.sideMode 1 (random): the next wave's drawn side and the earliest tick it may start; set at the warning, cleared when the wave starts. */
  nextSide?: { idx: number; side: "n" | "e" | "s" | "w"; start: number };
  /** S9b, only on waves with a reward: the sides each started, not yet beaten, wave attacks from (its reward falls along those routes). */
  rewardSides?: { idx: number; sides: ("n" | "e" | "s" | "w")[] }[];
  /**
   * Rate waves only (S8 decision 5): ticks the running wave's remaining spawns have slipped while the live cap held the next one.
   * A pending spawn is due at its tick + shift, so after a stall the rest come at their scheduled spacing (no catch-up burst).
   * Absent until a rate wave stalls; removed when its last spawn leaves the queue.
   */
  shift?: number;
}

export interface HazardState {
  phase: "none" | "warning" | "active";
  /** Tick at which the current phase ends. */
  until: number;
  /** Index of the next event to warn about. */
  idx: number;
}

export interface LassoState {
  trail: Vec[];
  towing: number[];
  engaged: boolean;
  /** The current tow trip: lassoables delivered into the safe radius and lost (dropped or frozen over). */
  trip: { delivered: number; lost: number };
}

/** Reactor-out countdown. `ticksTotal` is core.grace; the lifeline is ticksLeft / ticksTotal while active. */
export interface FreezeState {
  active: boolean;
  ticksLeft: number;
  ticksTotal: number;
  /** ticksLeft value at which the current victim freezes; -1 while none is scheduled. */
  lossAt: number;
}

/** One star objective, evaluated every tick from state and stats. */
export interface ObjectiveState {
  id: string;
  kind: string;
  progress: number;
  target: number;
  done: boolean;
  /** Can no longer be achieved (a guard was breached or a deadline passed). */
  failed: boolean;
  /** Tick it was done; -1 while not. */
  doneTick: number;
}

export interface TimersState {
  gateAcc: number;
  gateLeft: number;
}

export interface Stats {
  sold: number;
  built: number;
  rescued: number;
  injured: number;
  /** Gates broken (walls cannot break since Batch 3). */
  barriersLost: number;
  lifelineLowTicks: number;
  concurrentDemandTicks: number;
  idleTicks: number;
  /**
   * Ticks on which a reward event (sale, build, unlock, release) fired: a ring of the most
   * recent REWARD_RING entries, so the state stays bounded on long runs. Totals live in the
   * optional fields below, which stats.ts initialises on the first reward.
   */
  rewardTicks: number[];
  /** Total reward events so far. */
  rewardCount?: number;
  /** Units conveyor belts delivered (set on the first delivery). */
  conveyed?: number;
  /** Units the player took back out of the warehouse (set on the first pickup). */
  depotPicked?: number;
  /** Tick of the most recent reward event. */
  rewardLastTick?: number;
  /** Longest gap between consecutive reward events, in ticks (the first gap counts from tick 0). */
  rewardGapMax?: number;
  /** Histogram of reward gaps; bucket edges in seconds are REWARD_GAP_EDGES in stats.ts. */
  rewardGapHist?: number[];
  // Objective counters (0.5.0).
  /** Times the core ran out of fuel. */
  fuelOuts: number;
  /** Residents frozen to death. */
  froze: number;
  /** Lowest heat seen (fuel / fuel cap), per mille. */
  heatMin: number;
  customersSpawned: number;
  customersAngry: number;
  /** Credits paid at the register in total. */
  earned: number;
  /** Units sold per good. */
  soldUnits: Record<string, number>;
  /** Customers served since the last angry one, and the best such run. */
  streak: number;
  streakMax: number;
  bulkServed: number;
  unlocked: number;
  hired: number;
  hiredBy: Record<string, number>;
  converted: number;
  convertedBy: Record<string, number>;
  /** Outputs of converters fed by other converters' outputs. */
  tier2Made: number;
  /** Goods delivered by haulers. */
  hauled: number;
  kills: number;
  /** Hostile kills by who landed the last hit (player, resident, structure); created on the first kill (Batch 3). */
  killsBy?: Record<string, number>;
  bossKills: number;
  /** Story mechanics (rater metrics), created on first use: tick the dormant core was lit, crew who joined straight into a job, empty pods opened, hostiles that retreated. */
  litTick?: number;
  joined?: number;
  decoysOpened?: number;
  /** Item lassoables brought home (they also count in `crates`). */
  itemsFetched?: number;
  retreats?: number;
  /** Guards that went down, and guards lost (R5 #26), created on first use. */
  guardsDown?: number;
  guardsLost?: number;
  /** Downed guards a medic healed where they fell. */
  medicHeals?: number;
  /** Downed guards the commander healed (#92). */
  commanderHeals?: number;
  preyKilled: number;
  /** Bites taken from dangerous animals, by the player or a worker. */
  animalHits: number;
  /** Hunted food (animal drops) delivered to a sink, converter or depot. */
  protein: number;
  /** Salvage picked up. */
  salvage: number;
  crates: number;
  podsLost: number;
  wavesCleared: number;
  admitted: number;
  zonesCleared: number;
  hazardsSurvived: number;
  /** Most lassoables delivered in one tow trip, and the most in a trip that lost none. */
  tripBest: number;
  tripBestClean: number;
  /** Tick of the last deposit the player made by hand, and sales since then. */
  /** Last tick the player kept the base running by hand: deposited, worked a machine or served at the register. */
  lastPlayerDeposit: number;
  /** Times the player was knocked down by animal bites. */
  downs: number;
  salesSinceDeposit: number;
}

export interface HintState {
  key: string;
  tick: number;
}

/** A belt laid by a struct.conveyor pad; items are front first, d = distance along the belt (FP). */
export interface ConveyorState {
  id: string;
  from: string;
  to: string;
  items: { res: string; d: number }[];
  acc: number;
}

export interface State {
  tick: number;
  rng: Rng;
  currency: number;
  /** Runtime overlay of integer params that upgrades change (barrier.hpMax ...). */
  params: Record<string, number>;
  player: PlayerState;
  core: CoreState;
  nodes: NodeState[];
  sales: SalesState | null;
  residents: ResidentState[];
  nextResidentId: number;
  pads: PadState[];
  /** Ids of pads whose build has completed. */
  built: string[];
  structures: StructureState[];
  barriers: BarrierState[];
  zones: ZoneState[];
  preyZones: PreyZoneState[];
  captures: CaptureState[];
  prey: PreyState[];
  hostiles: HostileState[];
  /** Hostiles that broke off (bossRetreat), walking back to their edge: out of the fight, drawn until they leave. Created on first use. */
  fleeing?: HostileState[];
  /**
   * #83: attackers still walking in from beyond the camera's view to the spawn line, each with the id it will take and
   * the tick it is due there (`due`). Out of the fight (nothing sees or hits them), drawn only; on its due tick each
   * becomes the real hostile, spawned as before. Created on first use.
   */
  approaching?: (HostileState & { due: number; to: Vec })[];
  nextHostileId: number;
  /** Soldiers from guard posts (Batch 3); created with the first one. */
  troops?: TroopState[];
  nextTroopId?: number;
  drops: DropState[];
  nextDropId: number;
  converters: ConverterState[];
  depot: DepotState | null;
  meters: MetersState;
  waves: WavesState;
  hazard: HazardState;
  lasso: LassoState;
  /** Resident ids queued at the arrivals gate, front first. */
  gateQueue: number[];
  timers: TimersState;
  freeze: FreezeState;
  objectives: ObjectiveState[];
  stats: Stats;
  /** Jobs the player has done by hand (and where each carried resource came from); created on first need. */
  manual?: { src: Record<string, string>; done: string[] };
  /** Defence purchases made (guards, towers, tower levels): the exponent of pads.defenceGrowth; created on the first. */
  defenceBought?: number;
  /** Workers, belts and upgrades bought this level (the automation tax's exponent); created on the first. */
  automation?: number;
  /** Conveyor belts, created with the first one built (absent before, so older levels hash as they did). */
  conveyors?: ConveyorState[];
  lastHint: HintState | null;
  over: boolean;
  won: boolean | null;
  reason: string | null;
}
