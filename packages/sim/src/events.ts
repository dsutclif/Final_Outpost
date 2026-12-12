import type { Vec } from "./fixed.js";

// Events are the only thing renderers animate from. Positions are fixed point.
// `by` is a resident id when a worker, not the player, caused the event.
export type SimEvent =
  | { t: "gathered"; res: string; node: number; at: Vec; by?: number }
  | { t: "deposited"; res: string; to: string; at: Vec; by?: number }
  | { t: "sold"; res: string; n: number; pay: number; premium: boolean; at: Vec; customer: number; kind: string }
  | { t: "customer_arrived"; kind: string; res: string; want: number; customer: number }
  | { t: "customer_left"; angry: boolean; at: Vec; customer: number }
  | { t: "collected"; res: string; n: number; at: Vec }
  | { t: "core_fuel_out" }
  | { t: "core_fuel_restored" }
  // a dormant core took its first fuel and lit
  | { t: "core_lit"; at: Vec }
  | { t: "hint"; key: HintKey }
  | { t: "level_end"; won: boolean; reason: string }
  // build pads
  | { t: "pad_paid"; pad: string; res: string; n: number }
  | { t: "hired"; pad: string; resident: number; role: string }
  | { t: "built"; pad: string; build: string; at: Vec }
  | { t: "unlocked"; pad: string; target: string }
  | { t: "core_upgraded"; level: number }
  | { t: "zone_dug"; zone: string; /** Centre of the square that just sank. */ at: Vec }
  | { t: "zone_cleared"; zone: string; /** Band pieces cleared with it (zones whose clearsWith names it). */ also?: string[] }
  // lasso, housing, gate
  | { t: "captured"; capture: number; at: Vec }
  | { t: "released"; capture: number; resident: number; at: Vec }
  | { t: "gate_arrival"; resident: number }
  | { t: "recruit_arrived"; resident: number; at: Vec }
  | { t: "moved_in"; resident: number }
  | { t: "pod_lost"; capture: number; at: Vec }
  | { t: "tow_dropped"; capture: number; at: Vec; reason: "hit" }
  | { t: "crate_delivered"; capture: number; at: Vec; bundle: Record<string, number>; item?: true }
  | { t: "capture_revealed"; capture: number; at: Vec }
  // a buried ore node whose objective is done: it is on the map and gatherable from now
  | { t: "node_revealed"; node: number; at: Vec }
  // story pods: a crew member who starts work on release, an empty pod
  | { t: "joined"; capture: number; resident: number; role: string }
  | { t: "decoy_opened"; capture: number; at: Vec }
  // a towed pod reached the heat and starts to open (story staging: it is still there while lines play)
  | { t: "pod_home"; capture: number; at: Vec; decoy: boolean }
  // reactor-out countdown
  | { t: "froze"; resident: number; at: Vec }
  // objectives: emitted when one becomes done or failed
  | { t: "objective"; id: string; kind: string; done: boolean; failed: boolean }
  // combat
  | { t: "downed"; at: Vec }
  | { t: "hit"; target: "hostile" | "prey" | "base" | "barrier" | "player" | "resident" | "troop"; id: number; at: Vec; by: "player" | "resident" | "structure" | "troop" | "hostile" | "animal"; /** a guard hit trimmed by guardArmour: the renderer shows a clink spark */ clink?: boolean }
  // `by` absent = the commander. kind = the shooter's hostile type, so skins can colour each species' bolt (#19).
  | { t: "shot"; from: Vec; to: Vec; id: number; by?: "hostile" | "structure" | "troop" | "resident"; kind?: string }
  | { t: "lunge"; id: number; at: Vec; to: Vec; windup: boolean }
  | { t: "troop_docked"; id: number; home: string }
  | { t: "died"; kind: string; id: number; at: Vec; by?: "player" | "resident" | "structure" | "troop" }
  | { t: "troop_spawned"; id: number; at: Vec; home: string }
  | { t: "drop"; res: string; at: Vec }
  | { t: "picked"; res: string; at: Vec; by?: number; reward?: true }
  | { t: "wave_started"; idx: number }
  | { t: "wave_warning"; idx: number; side: "n" | "e" | "s" | "w"; inTicks: number }
  | { t: "boss_spawned"; id: number; kind: string; at: Vec }
  | { t: "wave_cleared"; idx: number }
  | { t: "retreated"; kind: string; id: number; at: Vec }
  | { t: "barrier_progress"; line: string; section: number; paid: number; cost: number }
  | { t: "barrier_built"; line: string; section: number }
  | { t: "barrier_broken"; line: string; section: number }
  | { t: "injured"; resident: number }
  | { t: "animal_charge"; id: number; at: Vec }
  | { t: "healed"; resident: number }
  // R5 #26: a guard at downPct health stops fighting (not an injury); a guard hit again while down, or with no way to heal, dies
  | { t: "guard_down"; resident: number; at: Vec }
  | { t: "guard_died"; resident: number; at: Vec }
  // combat.traits bit 16: a guard death sent this settler (to the arrivals gate queue, or on foot past the map edge where the level has no gate)
  | { t: "settler_sent"; resident: number; guard: number; at: Vec; walkUp: boolean }
  | { t: "medic_heal"; resident: number; by: number; at: Vec }
  // hazards
  | { t: "hazard_warning"; start: number }
  | { t: "hazard_start"; end: number }
  | { t: "hazard_end" }
  // converters
  | { t: "converted"; conv: string; res: string }
  | { t: "conveyed"; belt: string; res: string; at: Vec }
  | { t: "converter_upgraded"; conv: string; level: number };

export type HintKey =
  | "carry_max"
  | "core_full"
  | "stand_at_register"
  | "not_enough_currency"
  | "need_resource"
  | "needs_core_level"
  | "no_idle_resident"
  | "input_full"
  | "operate_converter"
  | "wave_incoming"
  | "wave_swarm"
  | "wave_raider"
  | "wave_long"
  | "wave_warlord"
  | "wave_side"
  | "barrier_broken"
  | "hazard_warning";

/** Event types that count as the player doing something (for the idle-time stat). */
export const ACTION_EVENTS: ReadonlySet<SimEvent["t"]> = new Set<SimEvent["t"]>([
  "gathered", "deposited", "collected", "pad_paid", "picked", "hit", "barrier_progress", "captured",
]);

/** Event types the rater treats as rewards. */
export const REWARD_EVENTS: ReadonlySet<SimEvent["t"]> = new Set<SimEvent["t"]>([
  "sold", "built", "hired", "unlocked", "core_upgraded", "zone_cleared", "released", "recruit_arrived", "barrier_built", "wave_cleared",
  "crate_delivered", "core_lit", "joined", "decoy_opened", "retreated",
]);
