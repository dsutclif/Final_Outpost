import { TPS } from "../../packages/sim/src/index.js";
import { round } from "./lib.js";

// Arrow audit (outpost-ops#346): does the guide arrow point at the thing the goal names, and when does it start?
// The walker (guide-walk.ts) records goals and where the arrow rests; this file judges the record. Warnings only for now.

/** `activeTick`: when a story released a held goal (the goal cannot start before it). */
export interface GoalRec { id: string; kind: string; target: string; doneTick: number; activeTick?: number }
/** One change of the arrow's target: what the nearest entity to the arrow's point is. */
export interface ArrowChange {
  tick: number; key: string; entityId: string; entityType: string;
  /** Story walks only: where the arrow points and what the sim was doing (wave index, raiders alive, commander hp, settlers let in). */
  at?: { x: number; y: number } | null; wave?: number; raiders?: number; hp?: number; settlers?: boolean;
}
/** Story walks: ticks the arrow rested on the gate while raiders were alive (a defend phase), and the first such tick. */
export interface ArrowRecord { levelId: string; ticks: number; goals: GoalRec[]; arrows: ArrowChange[]; defendGate?: { firstTick: number; ticks: number } }
export interface ArrowWarning { level: string; rule: "arrow-wrong-target" | "arrow-early" | "arrow-late" | "arrow-missing" | "arrow-unaudited" | "arrow-defend-gate"; goal: string; message: string }

/** Entity types a goal's arrow may sit on (ore, the reactor, the kiosk, a rockslide to dig and prey to hunt excepted: any goal may need those on the way). */
const GOAL_TARGET: Record<string, (type: string, id: string, goalTarget: string) => boolean> = {
  build: (t, id, g) => t === "pad.build" && (g === "" || id === g),
  unlock: (t) => t === "pad.build",
  hire: (t) => t === "pad.hire",
  crates: (t) => t.startsWith("capture."),
  rescue: (t) => t.startsWith("capture."),
  rescue_all: (t) => t.startsWith("capture."),
  tow_trip: (t) => t.startsWith("capture."),
  admit: (t) => t === "struct.gate",
  clear_zones: (t) => t === "pad.build" || t.startsWith("zone."),
  sales_opened: (t) => t === "sink.sales_point" || t === "pad.build",
  earn: (t) => t === "sink.sales_point" || t.startsWith("node.") || t === "pad.hire",
  core_lit: (t) => t === "sink.core" || t.startsWith("node."),
  perimeter_before_wave1: (t) => t === "pad.build" || t.startsWith("zone."),
  converters_running: (t) => t.startsWith("capture.") || t.startsWith("conv.") || t.startsWith("node."),
  sell: (t) => t === "sink.sales_point" || t.startsWith("node.") || t.startsWith("conv."),
};
/** Goals that tell the player to follow or walk to something: the arrow must show soon after they start. */
const FOLLOWS = new Set(["core_lit", "build", "unlock", "hire", "crates", "rescue", "admit", "clear_zones", "sales_opened"]);
/** Goals that name no place (survive a timer, fill a store, hold off waves): any arrow is fine, but they are listed so none is skipped unseen. */
const NO_ARROW = new Set(["survive", "fuel_full", "waves", "waves_survived"]);
const ALWAYS_OK = (t: string): boolean => t.startsWith("node.") || t === "sink.core" || t.startsWith("store.") || t === "sink.sales_point" || t === "zone.blocked" || t === "zone.prey";

/**
 * Goals activate in order: goal k starts when goal k-1 is done (the first when the level starts).
 *  wrong-target: while a goal is active, an arrow rests for `wrongS` on an entity that goal does not name
 *  early: the arrow already points at the named pad before the goal is active
 *  late / missing: no arrow on the named entity within `lateS` after a follow or walk goal activates
 */
export function auditArrows(r: ArrowRecord, lateS = 10, wrongS = 5): ArrowWarning[] {
  const out: ArrowWarning[] = [];
  // defend phases (outpost-ops#483): raiders alive, the arrow must never rest on the gate (the road beside the turret, the guard pad, scrap or Rhee are all fine)
  if (r.defendGate && r.defendGate.ticks > 0) out.push({ level: r.levelId, rule: "arrow-defend-gate", goal: "", message: `the arrow pointed at the gate or showed no story arrow for ${round(r.defendGate.ticks / TPS, 1)} s during a defend phase (raiders, a wave or its countdown; from tick ${r.defendGate.firstTick})` });
  // every goal is audited, the level goal ("main") included. It is listed first but plays last, so it activates when the others are done
  const goals = [...r.goals.filter((g) => g.id !== "main"), ...r.goals.filter((g) => g.id === "main")];
  const ok = (g: GoalRec, type: string, id: string): boolean => GOAL_TARGET[g.kind]?.(type, id, g.target) === true;
  const held = r.arrows.map((a, k) => ({ a, from: a.tick, to: r.arrows[k + 1]?.tick ?? r.ticks })).filter((h) => h.a.key !== "none");
  goals.forEach((g, i) => {
    if (!GOAL_TARGET[g.kind]) {
      if (!NO_ARROW.has(g.kind)) out.push({ level: r.levelId, rule: "arrow-unaudited", goal: g.id, message: `goal "${g.id}" has kind "${g.kind}", which the arrow audit does not know: add it to GOAL_TARGET or NO_ARROW` });
      return;
    }
    const chained = i === 0 ? 0 : goals[i - 1]!.doneTick;
    const from = chained < 0 ? chained : Math.max(chained, g.activeTick ?? 0);
    if (from < 0) return; // an earlier goal never finished: this one never activated
    const to = g.doneTick >= 0 ? g.doneTick : r.ticks;
    for (const h of held) {
      const s = Math.min(h.to, to) - Math.max(h.from, from);
      if (s >= wrongS * TPS && !ok(g, h.a.entityType, h.a.entityId) && !ALWAYS_OK(h.a.entityType)) {
        out.push({ level: r.levelId, rule: "arrow-wrong-target", goal: g.id, message: `goal "${g.id}" (${g.kind}) is active but the arrow rests on ${h.a.entityId} (${h.a.entityType}) for ${round(s / TPS, 0)} s` });
        break;
      }
    }
    if (g.kind === "build" && g.target) {
      const early = held.find((h) => h.a.entityId === g.target && h.from < from - TPS);
      if (early) out.push({ level: r.levelId, rule: "arrow-early", goal: g.id, message: `arrow points at ${g.target} at ${round(early.from / TPS, 0)} s, before goal "${g.id}" is active (${round(from / TPS, 0)} s)` });
    }
    if (FOLLOWS.has(g.kind) && to > from) {
      const first = held.find((h) => h.to > from && h.from < to && ok(g, h.a.entityType, h.a.entityId));
      if (!first) out.push({ level: r.levelId, rule: "arrow-missing", goal: g.id, message: `goal "${g.id}" (${g.kind}) never gets an arrow on what it names` });
      else {
        // a pad that costs goods is led to by the arrow to the goods first (scrap piles for the dome): that arrow counts as the start
        const lead = held.find((h) => h.to > from && h.from < to && (ok(g, h.a.entityType, h.a.entityId) || ((g.kind === "unlock" || g.kind === "build") && h.a.entityType.startsWith("node."))))!;
        const late = (Math.max(lead.from, from) - from) / TPS;
        if (late > lateS) out.push({ level: r.levelId, rule: "arrow-late", goal: g.id, message: `arrow for goal "${g.id}" starts ${round(late, 0)} s after it activates (limit ${lateS} s)` });
      }
    }
  });
  return out;
}
