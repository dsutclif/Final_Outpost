import { FP, TPS, digLocked, blockedAt, downLeft, depotDrop, gatherTicks, converterRunnable, operated,playerCap, jobDone, jobOf, nextU32, outsideLines, outsidePerimeter, freeSlots, padCost, pointInPoly, safeRadius, type Compiled, type PadState, type Rng, type SimEvent, type State, type Vec } from "@fo/sim";
import { Nav, type Circle } from "./nav.js";
import { DEFAULT_POLICIES, warlordCard, type Plan, type PlanStep, type Policies } from "./plan.js";
import type { BotProfile, Strategy } from "./profiles.js";
import type { Content, Manifest } from "@fo/content";
import { Judge } from "./judgment.js";
import type { Decision, DecisionSink } from "./decisionLog.js";

// Utility controller. Every few ticks it scores the tasks the state offers, picks the best
// (the profile's priority error sometimes takes the runner-up), and after the reaction delay
// steers toward that task's target. Targets are resolved from the live state every tick, so a
// task can follow a moving hostile or move on to the next node without a new decision.

export type TaskKind =
  | "feed" | "fuel" | "gather" | "stock" | "register" | "pile" | "pay" | "barrier" | "operate" | "deposit"
  | "fetch" | "drop" | "admit" | "fight" | "revive" | "lasso" | "hunt" | "depot" | "wait" | "dig" | "retreat" | "post";

export interface Task {
  kind: TaskKind;
  score: number;
  /** Task-specific key: resource, pad id, node index, converter id, drop id ... */
  key: string;
  /** How many items to collect for gather tasks. */
  want: number;
  /** Gather from nodes only, never the warehouse (a load on its way into the warehouse). */
  nodeOnly?: boolean;
}

export interface Target { pos: Vec; r: number }

/** A task's explanation, kept beside the task only while a decision log is attached. */
type Why = Pick<Decision, "rule" | "planStep" | "reason" | "usedLevelData">;

/** Step kinds the client's guide arrows name. "gate" means: leave the ring through a gate first; "gateIn": come back in through one. */
export type SuggestKind = "gather" | "feed" | "stock" | "register" | "pile" | "pay" | "tow" | "gate" | "gateIn" | "barrier" | "operate"
  | "deposit" | "fetch" | "drop" | "admit" | "fight" | "hunt";
/** `path`: the walk from the player to the step's final spot (through the gate on a "gate" step), corner points only. */
export interface Suggestion { kind: SuggestKind; target: Vec; key: string; path: Vec[] }

const U = FP;
const d2 = (a: Vec, b: Vec): number => (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y);
const dist = (a: Vec, b: Vec): number => Math.sqrt(d2(a, b));
const near = (a: Vec, b: Vec, r: number): boolean => d2(a, b) < r * r;
const isDangerousAnimal = (cp: Compiled, kind: string): boolean => (cp.animals[kind]?.aggroRange ?? 0) > 0;
/** The map side a point lies toward, seen from the core (as the sim tells wall sections apart). */
const sideOf = (st: State, p: Vec): "n" | "e" | "s" | "w" => {
  const dx = p.x - st.core.pos.x, dy = p.y - st.core.pos.y;
  return Math.abs(dy) >= Math.abs(dx) ? (dy < 0 ? "n" : "s") : dx < 0 ? "w" : "e";
};
/** Guards bought before any tower (Batch 3: the guard post stands, hiring is the first purchase). */
const FIRST_GUARDS = 2;
/**
 * Bit 16 (S6 option a, outpost-ops#521): a class bot that plays drones_first finishes its counter build before replacements. While the drone bay is unbought
 * a replacement guard hire (a hire past the plan's quota) waits, because each purchase raises the bay's price on the shared defence count (+15%).
 * Release: the bay is bought, no guard is standing, or the hold has run HOLD_MAX_S since the first replacement it held (the bay is out of reach: the bot
 * must not leave the post empty for good). Medic and goal hires are not held.
 */
export const HOLD_MAX_S = 90;
/**
 * Bit 16 commitment (S6 option a): a judgment bot that has picked drones_first with the bay due and unbought keeps drones_first until the bay is bought, however
 * the judge's later picks fall (the judge's model credits kill drops only, so at the next wave it rates the saving for the bay far below a tower buy: L21 judgment 5,
 * gap 0.9). Released when the bay is bought or COMMIT_MAX_S after the commitment began (then the judge's pick rules again, and it is not renewed).
 */
export const COMMIT_MAX_S = 150;
/** Bit 16: score of the trip to the gate for a dead guard's replacement (see score(), "Gate arrivals"). */
export const ADMIT_REPLACEMENT = 76;
/** Main goals that name a purchase (the plan marks its goal pad and chain as the goal path): a judgment bot buys toward them first. */
const PURCHASE_GOALS: ReadonlySet<string> = new Set(["turret_level", "hire", "build"]);
const count = (stack: readonly string[], res: string): number => { let n = 0; for (const s of stack) if (s === res) n++; return n; };

interface LassoMem { capture: number; loop: Vec[]; idx: number; phase: "loop" | "return"; flip: number }

export class Brain {
  readonly nav: Nav;
  current: Task = { kind: "wait", score: 0, key: "", want: 0 };
  /** Decision waiting out the reaction delay. */
  private pending: { task: Task; at: number; tick: number; why?: Decision | undefined } | null = null;
  /** Decision log sink (decisionLog.ts). Off by default; the bot builds no explanation without it. */
  onDecision?: DecisionSink;
  /** Explanations of the last score() call's tasks; null while no sink is attached. */
  private whys: Map<Task, Why> | null = null;
  private since = 0;
  private lasso: LassoMem | null = null;
  /** Commander pulled out of the fight to heal (#171): sticks until he is healed, so he doesn't dither at the threshold. */
  private retreating = false;
  /** The step suggest() last named while idle: kept until it is done, so the guide never swaps tasks midway. */
  private held: Task | null = null;
  /** Hires bought per repeatable pad. */
  readonly hiresByPad: Record<string, number> = {};
  /**
   * Traits bit 16 (guards die, S6 outpost-ops#521): guards hired at each pad that have since died. A hire step counts the guards still standing
   * (hires less these), so a death reopens the step and the bot hires a replacement. Stays empty with the bit off (a downed guard whose timer runs
   * out also dies there, but the old rule never rehired it).
   */
  readonly lostByPad: Record<string, number> = {};
  private readonly padOfHire = new Map<number, string>();
  /** Tick of the first replacement hire held for the drone bay (see HOLD_MAX_S); null until one is. */
  private holdSince: number | null = null;
  /** Bit 16 commitment to the drone bay (COMMIT_MAX_S): the strategy kept over the judge's pick; commitDone once released, so it is not renewed. */
  private commit: Strategy | undefined = undefined;
  private commitSince = 0;
  private commitDone = false;
  /** combat.traits bit 16: guards die at 0 hp and each death sends one settler (sim combat.ts guardsDie). */
  readonly guardsDie: boolean;
  private skip = new Set<string>();
  private wanderTick = 0;
  private wander = 0;
  private lastInput = { dx: 0, dy: 0 };
  private lastPos: Vec = { x: 0, y: 0 };
  private stuck = 0;
  private holdLeft = 0;

  constructor(
    private readonly cp: Compiled,
    private readonly plan: Plan,
    private readonly prof: BotProfile,
    private readonly rng: Rng,
    content?: Content,
  ) {
    this.hostileHp = (t) => content?.hostiles[t]?.hp ?? 1;
    // defend S3: a profile with judgment (and no fixed strategy) chooses its strategy by the defend model; needs the content tables
    this.judge = content && prof.judgment !== undefined && prof.strategy === undefined && cp.waves.length > 0 ? new Judge(cp, content, prof.judgment, rng.state, prof.counterAware === true) : null;
    this.standIn = prof.standInLag !== undefined && !prof.counterAware && prof.strategy === undefined && !prof.only && !prof.without
      && cp.waves.length > 0 && (cp.manifest as { family?: string }).family === "defend" && !String(cp.manifest.id).startsWith("story");
    this.towerPads = cp.manifest.entities.filter((e) => e.type === "pad.build" && e.build === "struct.ranged_defense").length;
    this.card = content ? warlordCard(cp.manifest as unknown as Manifest, content) : false;
    this.nav = new Nav(cp);
    this.pol = plan.policies ?? DEFAULT_POLICIES;
    this.guardsDie = (cp.defense.traits & 16) !== 0;
    this.judge?.attach({ plan, hiresByPad: this.hiresByPad, lostByPad: this.lostByPad });
    this.usesCapped = plan.steps.some((s) => Object.keys(s.cost).some((r) => cp.resources[r]?.cap !== null))
      || plan.barriers.some((b) => cp.resources[b.res]?.cap !== null);
    this.rings = cp.manifest.entities.flatMap((e) => (e.type === "barrier.line" && e.closed ? [e.sections.map((s) => ({ x: s.a[0] * FP, y: s.a[1] * FP }))] : []));
  }

  readonly judge: Judge | null;
  /** Stand-in bot rule 1b is on (profile.standInLag, a defend level that is not a story level). */
  private readonly standIn: boolean;
  private readonly towerPads: number;

  /** Rule 1b, from what a player sees: counters still short of the target (towers below all-pads minus lag; the drone bay once a swarm wave has been seen). */
  private counterShort(st: State): { towers: boolean; drone: boolean; owned: number } {
    if (!this.standIn) return { towers: false, drone: false, owned: 0 };
    const owned = st.pads.filter((p) => p.done && (this.cp.entityById[p.id] as { build?: string } | undefined)?.build === "struct.ranged_defense").length;
    const hasDrone = this.cp.manifest.entities.some((e) => e.type === "pad.build" && e.build === "struct.barracks.t2");
    return { towers: owned < (this.prof.counterTarget !== undefined ? Math.max(1, this.prof.counterTarget - (this.prof.standInLag ?? 0)) : this.towerPads - (this.prof.standInLag ?? 0)), drone: hasDrone && this.swarmSeen(st) && !this.counterOwned(st, "drones_first"), owned };
  }
  /** A swarm wave has already started (the types of waves seen are on screen; the waves to come are not read). */
  private swarmSeen(st: State): boolean { return this.cp.waves.slice(0, st.waves.idx).some((w) => w.types.includes("hostile.swarmling")); }
  /** The strategy in force: a fixed profile strategy, else the judgment bot's current pick, else none (today's order). */
  private hostileHp: (t: string) => number;
  /**
   * Counter-aware bots (outpost-ops#273, profile.counterAware): the defence class that counters the incoming wave by hp (mites -> drones, raiders -> towers,
   * armoured warlords -> guards), like a player reading the incoming-wave hint; undefined when no wave is left or none of them dominates.
   */
  private counterNow(st: State): Strategy | undefined {
    if (!this.prof.counterAware) return undefined;
    // Traits bit 8 (Test A buy-order fix): while a wave is still spawning or alive, its counter comes first, not the counter of the wave after it
    // (the bot used to buy a drone for the mites while the raiders were already attacking).
    const w = this.cp.waves[this.focusWave(st)];
    if (!w) return undefined;
    const by: Record<string, number> = {};
    for (const t of w.types) by[t] = (by[t] ?? 0) + this.hostileHp(t);
    const hp = (t: string): number => by[t] ?? 0;
    const cand: [Strategy, number][] = [["drones_first", hp("hostile.swarmling")], ["turrets_first", hp("hostile.raider_humanoid")], ["guards_first", hp("hostile.boss_armoured")]];
    cand.sort((a, b) => b[1] - a[1]);
    return cand[0]![1] > 0 ? cand[0]![0] : undefined;
  }

  /** Index of the wave the counter-aware bot is buying for: the next one, or (traits bit 8) the one still spawning or alive. */
  private focusWave(st: State): number {
    const live = (this.cp.defense.traits & 8) !== 0 && st.waves.idx > 0 && (st.hostiles.length > 0 || st.waves.pending.length > 0);
    return live ? st.waves.idx - 1 : st.waves.idx;
  }

  private counterOwned(st: State, c: Strategy): boolean {
    if (c === "guards_first") return st.residents.some((r) => this.cp.roles[r.role]?.behavior === "guard");
    const want = (b: string): boolean => c === "turrets_first" ? b.startsWith("struct.ranged_defense") : b === "struct.barracks.t2";
    return st.pads.some((p) => p.done && want((this.cp.entityById[p.id] as { build?: string } | undefined)?.build ?? ""));
  }

  private strat(): Strategy | undefined { return this.prof.strategy ?? (this.guardsDie && !this.prof.counterAware ? this.commit : undefined) ?? this.judge?.chosen; }

  /** The drone bay's pad state. */
  private bayPad(st: State): PadState | undefined { return st.pads.find((p) => (this.cp.entityById[p.id] as { build?: string } | undefined)?.build === "struct.barracks.t2"); }

  /** Bit 16 commitment (COMMIT_MAX_S): latch when the judge picks drones_first with the bay due, unbought and buyable; release when it is bought or the time is up. */
  private updateCommit(st: State): void {
    if (!this.guardsDie || !this.judge || this.prof.counterAware || this.prof.strategy !== undefined || this.commitDone) return;
    const bay = this.bayPad(st);
    if (this.commit) {
      if (!bay || bay.done || st.tick - this.commitSince > COMMIT_MAX_S * TPS) { this.commit = undefined; this.commitDone = true; }
    } else if (this.judge.chosen === "drones_first" && bay && !bay.done && bay.visible && !bay.locked && this.droneDue(st)) { this.commit = "drones_first"; this.commitSince = st.tick; }
  }

  private readonly pol: Policies;
  private readonly card: boolean;
  /** Closed barrier rings as polygons (fixed point). */
  private readonly rings: Vec[][];

  private rand(): number { return nextU32(this.rng) / 4294967296; }

  // ---------- plan bookkeeping ----------

  stepDone(st: State, s: PlanStep): boolean {
    const pad = st.pads.find((p) => p.id === s.pad);
    if (!pad) return true;
    if (s.repeat > 1 || this.cp.entityById[s.pad]?.type === "pad.hire" && (this.cp.entityById[s.pad] as { repeatable?: boolean }).repeatable) {
      return this.liveHires(s.pad) >= s.repeat;
    }
    return pad.done;
  }

  /** Hires at a pad still standing: every hire, less (bit 16 only) the guards from it that died. */
  liveHires(pad: string): number { return (this.hiresByPad[pad] ?? 0) - (this.guardsDie ? this.lostByPad[pad] ?? 0 : 0); }

  /** The run loop feeds each sim event here: hires per pad, and (bit 16) guard deaths per pad. */
  noteEvent(e: SimEvent): void {
    if (e.t === "hired") { this.hiresByPad[e.pad] = (this.hiresByPad[e.pad] ?? 0) + 1; this.padOfHire.set(e.resident, e.pad); }
    else if (e.t === "guard_died" && this.guardsDie) { const pad = this.padOfHire.get(e.resident); if (pad !== undefined) this.lostByPad[pad] = (this.lostByPad[pad] ?? 0) + 1; }
  }

  /** Bit 16: a guard hire on the plan that this profile may buy is open (a settler admitted now would be trained as a guard). */
  private replacementWanted(st: State): boolean {
    return this.plan.steps.some((s) => s.kind === "hire" && this.cp.roles[(this.cp.entityById[s.pad] as { role?: { role: string } } | undefined)?.role?.role ?? ""]?.behavior === "guard"
      && !this.stepDone(st, s) && !this.excludedByOnly(s) && !this.heldForBay(st, s));
  }

  /** Bit 16 (HOLD_MAX_S): this guard hire is a replacement that waits for the drone bay (class bots on drones_first; the tuner's counter-aware bot buys the counter first anyway). */
  private heldForBay(st: State, s: PlanStep): boolean {
    if (!this.guardsDie || this.prof.counterAware || this.strat() !== "drones_first") return false;
    const e = this.cp.entityById[s.pad] as { type?: string; role?: { role: string } } | undefined;
    if (e?.type !== "pad.hire" || this.cp.roles[e.role?.role ?? ""]?.behavior !== "guard") return false;
    if ((this.hiresByPad[s.pad] ?? 0) < s.repeat) return false; // the plan's own hires are not replacements
    if (this.prof.only !== undefined && this.prof.only !== "drones") return false;
    if (this.prof.without === "drones") return false;
    const bay = this.bayPad(st);
    if (!bay || bay.done || !bay.visible || bay.locked) return false;
    if (!st.residents.some((r) => r.status === "ok" && this.cp.roles[r.role]?.behavior === "guard")) return false;
    this.holdSince ??= st.tick;
    return st.tick - this.holdSince <= HOLD_MAX_S * TPS;
  }

  private whenHolds(st: State, s: PlanStep): boolean {
    // a guard going down is not an injury, but it needs the med bay (or a medic) just the same (R5 #26)
    if (s.when === "injuries") return st.stats.injured > 0 || (st.stats.guardsDown ?? 0) > 0;
    if (s.when === "guards") return st.residents.some((r) => this.cp.roles[r.role]?.behavior === "guard");
    if (s.when === "waiting") return st.residents.some((r) => r.status === "waiting");
    return true;
  }

  private recruitsPending(st: State): boolean {
    return st.timers.gateLeft > 0 || st.gateQueue.length > 0 || st.captures.some((c) => !c.decoy && c.state !== "hidden") || st.residents.some((r) => r.status === "waiting");
  }

  /** `only` profiles (counter gate) never buy a defence of another class. */
  private excludedByOnly(s: PlanStep): boolean {
    const only = this.prof.only, without = this.prof.without;
    if (!only && !without) return false;
    const e = this.cp.entityById[s.pad];
    if (!e) return false;
    const bad = (cls: "turrets" | "guards" | "drones"): boolean => (only ? only !== cls : without === cls);
    if (e.type === "pad.hire") return this.cp.roles[e.role.role]?.behavior === "guard" && bad("guards");
    if (e.type !== "pad.build") return false;
    if (e.build.startsWith("struct.ranged_defense")) return bad("turrets");
    if (e.build === "struct.barracks.t2") return bad("drones");
    return false;
  }

  /** The first plan step that can take a payment now. */
  nextStep(st: State): { step: PlanStep; pad: PadState } | null {
    this.judge?.refresh(st);
    this.updateCommit(st);
    let first: { step: PlanStep; pad: PadState } | null = null, best: { step: PlanStep; pad: PadState } | null = null, bk = Infinity;
    for (const s of this.plan.steps) {
      if (this.stepDone(st, s) || !this.whenHolds(st, s) || this.skip.has(s.pad)) continue;
      if (this.excludedByOnly(s)) continue;
      const pad = st.pads.find((p) => p.id === s.pad)!;
      if (!pad.visible || pad.locked) continue;
      // Help for the hurt jumps the defence ladder (R5 #26): a medic or med bay after every tower would never come.
      if (s.reason === "medical") return { step: s, pad };
      if (this.heldForBay(st, s)) continue;
      first ??= { step: s, pad };
      if (this.ladderRank(s, st) < 0) { if (first.step === s) return first; continue; }
      const k = this.ladderKey(st, s, pad);
      if (k < bk) { bk = k; best = { step: s, pad }; }
    }
    return best ?? first;
  }

  /**
   * The defence spend policy (Batch 3): with the next purchase a defence one, buy the first guards (the
   * guard post stands from the start, so they are the first purchase), then towers, tower levels and more
   * guards by price (a tower level's price divided by the level it brings); after the first guards, steps on the goal path before the rest, and within a rank the socket on the side the
   * next wave comes from, then the cheapest.
   * -1 for steps that are not defence purchases (plan order holds for those).
   */
  private ladderRank(s: PlanStep, st?: State): number {
    const e = this.cp.entityById[s.pad];
    if (!e) return -1;
    const cn = st ? this.counterNow(st) : undefined;
    const strat = cn ?? this.strat();
    // tuner full bot only (#273 option A): while the incoming wave's counter is not yet owned, its purchase comes before every other buy (so it is paid at base price)
    if (cn !== undefined && st && !this.counterOwned(st, cn)) {
      const guardHire = e.type === "pad.hire" && this.cp.roles[e.role.role]?.behavior === "guard";
      const tow = e.type === "pad.build" && e.build.startsWith("struct.ranged_defense"), dr = e.type === "pad.build" && e.build === "struct.barracks.t2";
      if ((cn === "guards_first" && guardHire) || (cn === "turrets_first" && tow) || (cn === "drones_first" && dr)) return 0;
      if (guardHire || tow || dr) return 2;
    }
    if (this.standIn && st) {
      const r = this.standInRank(e, st, s.goalPath === true);
      if (r !== undefined) return r;
    }
    if (e.type === "pad.hire") {
      if (this.cp.roles[e.role.role]?.behavior !== "guard") return -1;
      if (this.liveHires(s.pad) < FIRST_GUARDS && strat !== undefined) return 0;
      return strat === undefined ? (this.liveHires(s.pad) < FIRST_GUARDS ? 0 : 1) : strat === "guards_first" ? 1 : 2;
    }
    if (e.type !== "pad.build") return -1;
    const tower = e.build.startsWith("struct.ranged_defense"), drones = e.build === "struct.barracks.t2";
    if (!tower && !drones) return -1;
    if (strat === undefined) return 1;
    // after the first guards: the strategy's own purchase first, then the others in its order
    return strat === "turrets_first" ? (tower ? 1 : 3) : strat === "guards_first" ? (tower ? 2 : 3) : drones ? (this.droneDue(st) ? 1 : 4) : 3;
  }

  /**
   * drones_first: the barracks Lv2 is bought ahead of the towers only while it is due. A strict wait for it starved the bot (Level 15: raiders were killing the
   * guards-only bot while it saved for the 40 salvage upgrade, so it never reached the mite wave a drone troop beats): until a swarm wave has started (S6: only waves
   * already on screen are read, never the manifest's waves to come: the ruler leak test), the towers and further guards are bought meanwhile and the barracks
   * comes after them. No state (the guide's arrow) keeps today's order.
   */
  private droneDue(st?: State): boolean {
    return !st || this.swarmSeen(st);
  }

  /**
   * Stand-in bot rule 1b. Guards come first only up to what the goal card needs (a warlord on the card: as many as it names, at least 2; else 1); then the counters short of their target
   * (towers, the drone bay once mites were seen) before any other defence buy, and while one is short nothing else is bought (the coin is held for it).
   * Only the goal card, the warlord bit, the waves seen and the new-wave warning are read, never the attacker type of a wave to come.
   */
  private standInRank(e: { type: string; build?: string; role?: { role: string } }, st: State, goalPath: boolean): number | undefined {
    const guardHire = e.type === "pad.hire" && this.cp.roles[e.role?.role ?? ""]?.behavior === "guard";
    const tower = e.type === "pad.build" && e.build === "struct.ranged_defense", drone = e.type === "pad.build" && e.build === "struct.barracks.t2";
    // a purchase goal (a tower level, N guards, a building) on the card is bought toward first, as for every judgment bot
    if (goalPath && PURCHASE_GOALS.has(this.cp.manifest.goal.type) && e.type === "pad.build") return 1;
    const cs = this.counterShort(st), short = cs.towers || cs.drone;
    if (guardHire) {
      const g = this.cp.manifest.goal as { type: string; n?: number }, bossN = g.type === "boss" ? Number(g.n ?? 1) : 0;
      const cap = g.type === "boss" ? bossN : 0; // the card's boss count is the guards it asks for; none otherwise (the counters come first)
      const hired = Object.keys(this.hiresByPad).reduce((a, p) => a + ((this.cp.entityById[p] as { type?: string; role?: { role: string } } | undefined)?.type === "pad.hire" && this.cp.roles[(this.cp.entityById[p] as { role: { role: string } }).role.role]?.behavior === "guard" ? this.liveHires(p) : 0), 0);
      if (hired < cap) return short ? 4 : 0;
      // a warlord on the card: the guards that kill it come right after the counters, before tower upgrades
      return short ? 4 : this.card ? 1 : undefined;
    }
    // the first two towers come before the drone bay (it costs five times as much); once a swarm wave has been seen the bay comes before the rest of the towers
    if (tower) return cs.towers ? (cs.drone && cs.owned >= 2 ? 2 : 1) : undefined;
    if (drone) return cs.drone ? (cs.towers && cs.owned < 2 ? 2 : 1) : undefined;
    if (e.type === "pad.build" && e.build?.startsWith("struct.ranged_defense")) return short ? 4 : undefined;
    return undefined;
  }

  /**
   * Sides worth defending now. One wave at a time (maxLive 1): the next wave's side, as before (null when none is left).
   * With overlapping waves (S1): every side a live wave attacks from, its unspawned attackers' sides, and the next wave's,
   * so a stacked load buys for the lane that is about to carry both.
   */
  private stackedSides(st: State, next: string | null): Set<string> | null {
    if (this.cp.defense.maxLive <= 1) return next === null ? null : new Set([next]);
    const out = new Set<string>();
    if (next !== null) out.add(next);
    for (const h of st.hostiles) out.add(h.side);
    for (const p of st.waves.pending) out.add(p.side);
    return out.size === 0 ? null : out;
  }

  private ladderKey(st: State, s: PlanStep, pad: PadState): number {
    const e = this.cp.entityById[s.pad] as { site?: readonly [number, number]; target?: string };
    // The side is known only from the new-wave warning's arrow (waves.nextSide), before it unknown. Never the manifest's future sides (Phase 0b).
    // The tuner's counter-aware full bot is no player stand-in: it keeps reading the level.
    const next = this.prof.counterAware ? (this.cp.defense.sideRandom ? (st.waves.nextSide?.side ?? null) : this.cp.waves[Math.min(this.focusWave(st), this.cp.waves.length - 1)]?.sides[0] ?? null) : st.waves.nextSide?.side ?? null;
    const site = e.site ?? (e.target ? (this.cp.entityById[e.target] as { site?: readonly [number, number] } | undefined)?.site : undefined);
    const side = site ? sideOf(st, { x: site[0] * FP, y: site[1] * FP }) : null;
    // price per level gained: a tower level (Lv2, Lv3) weighs its price by the level it brings, so upgrades mix in with new towers
    const e2 = this.cp.entityById[s.pad] as { build?: string };
    // the Lv2 guard post trains soldiers for the rest of the level: worth several towers
    const per = e2.build === "struct.ranged_defense.t2" ? 2 : e2.build === "struct.ranged_defense.t3" ? 3 : e2.build === "struct.barracks.t2" ? 5 : 1;
    const cost = Object.values(this.remaining(st, pad, s)).reduce((a, n) => a + n, 0) / per;
    // a goal on the ladder (a tower level, N guards) is bought toward first
    const rank = this.ladderRank(s, st);
    // the first guards come first of all (the guard post stands: hiring is the first purchase)
    // a fixed-strategy probe (and the tuner's counter-aware full bot) follows its own order even where the goal path names a purchase: the probe
    // measures defence, not goal speed. A judgment bot (the mode stand-ins) is a player with the goal card: its chosen strategy orders the defence
    // buys, but the goal path still comes first (defend Phase 1, Level 10: with the 1.15 price rise a stand-in that bought every tower and Lv2
    // before the Lv3 goal found it at 188 salvage, 9x its base, after the last wave's drops, and timed out with the base standing).
    // Only a purchase goal (a tower level, N guards, a building) counts here: on a survive goal every tower is the goal path as the plan's anchor,
    // not a goal pad, and putting all of them first would starve the guards (Level 21, waves_survived: 2+ guards at the warlord fell to 24/30).
    const cn = this.counterNow(st);
    const goalFirst = s.goalPath && ((cn ?? this.strat()) === undefined || (PURCHASE_GOALS.has(this.cp.manifest.goal.type) && (cn ?? this.prof.strategy) === undefined));
    const sides = this.stackedSides(st, next);
    return (rank === 0 || goalFirst ? 0 : 1e7) + rank * 1e6 + (sides !== null && side !== null && !sides.has(side) ? 1e5 : 0) + (this.judge ? this.judge.siteKey(s.pad, side, cost) : cost);
  }

  /** Remaining cost of a pad at its current (automation-taxed) price, per resource. */
  remaining(st: State, pad: PadState, s: PlanStep): Record<string, number> {
    const e = this.cp.entityById[s.pad];
    const cost = e && (e.type === "pad.hire" || e.type === "pad.build") ? padCost(st, this.cp, e) : s.cost;
    const out: Record<string, number> = {};
    for (const [r, n] of Object.entries(cost)) { const left = n - (pad.paid[r] ?? 0); if (left > 0) out[r] = left; }
    return out;
  }

  /** Capped resources (refined, salvage) still needed by unfinished unconditional steps, minus what is carried. */
  cappedNeed(st: State): Record<string, number> {
    // Called several times a tick (scoring, hunting, the stall detector); the answer cannot change within one.
    if (this.needMemo && this.needMemo.tick === st.tick && this.needMemo.stack === st.player.stack.length) return this.needMemo.v;
    const v = this.cappedNeedUncached(st);
    this.needMemo = { tick: st.tick, stack: st.player.stack.length, v };
    return v;
  }

  /** True when some plan step costs a capped good (refined material, salvage). */
  readonly usesCapped: boolean = false;

  private needMemo: { tick: number; stack: number; v: Record<string, number> } | null = null;

  private cappedNeedUncached(st: State): Record<string, number> {
    const need: Record<string, number> = {};
    for (const s of this.plan.steps) {
      if (s.when !== "always" && !this.whenHolds(st, s)) continue;
      if (this.stepDone(st, s) || this.skip.has(s.pad)) continue;
      const pad = st.pads.find((p) => p.id === s.pad)!;
      for (const [r, n] of Object.entries(this.remaining(st, pad, s))) if (this.cp.resources[r]?.cap !== null) need[r] = (need[r] ?? 0) + n;
    }
    for (const t of this.plan.barriers) {
      if (this.cp.resources[t.res]?.cap === null) continue;
      const sec = st.barriers.find((l) => l.id === t.line)?.sections[t.section];
      if (sec && !sec.built) need[t.res] = (need[t.res] ?? 0) + Math.max(0, t.cost - sec.paid);
    }
    for (const r of Object.keys(need)) need[r] = Math.max(0, need[r]! - count(st.player.stack, r));
    return need;
  }

  currencyNeedNext(st: State): number {
    const nx = this.nextStep(st);
    if (nx) return this.remaining(st, nx.pad, nx.step)["res.currency"] ?? 0;
    const b = this.nextBarrier(st);
    if (b) return b.cost - b.paid;
    // No plan step left: a currency goal still needs goal.n in hand, so sales keep counting as progress.
    const g = this.cp.manifest.goal;
    return g.type === "currency" ? Math.max(0, g.n) : 0;
  }

  /** Mark hire pads that can never be staffed (locked, nobody coming) as skipped so the plan moves on. */
  private refreshSkips(st: State): void {
    const pending = this.recruitsPending(st);
    for (const s of this.plan.steps) {
      if (s.kind !== "hire" || this.stepDone(st, s)) continue;
      const pad = st.pads.find((p) => p.id === s.pad)!;
      const idleNow = st.residents.some((r) => r.status === "ok" && r.role === "idle");
      if (!idleNow && !pending && pad.visible) this.skip.add(s.pad);
      else this.skip.delete(s.pad);
    }
  }

  nextBarrier(st: State): { line: string; section: number; cost: number; paid: number; res: string; a: Vec; b: Vec } | null {
    for (const t of this.plan.barriers) {
      const line = st.barriers.find((l) => l.id === t.line);
      const s = line?.sections[t.section];
      if (!line || !s || s.built) continue;
      return { line: t.line, section: t.section, cost: line.costPerSection, paid: s.paid, res: line.res, a: s.a, b: s.b };
    }
    return null;
  }

  // ---------- task scoring ----------

  private fuelValueCarried(st: State): number {
    let v = 0;
    for (const s of st.player.stack) v += this.cp.core.accepts[s] ?? 0;
    return v;
  }

  private coreCap(st: State): number {
    return this.cp.core.levels[Math.min(st.core.level, this.cp.core.levels.length) - 1]!.fuelCap;
  }

  private burnTicks(st: State): number {
    const b = this.cp.core.burnTicks;
    return st.hazard.phase === "active" ? Math.floor((b * FP) / this.cp.hazard.burnMul) : b;
  }

  private speed(st: State): number {
    return Math.max(1, Math.floor((this.cp.player.speed * Math.max(100, FP - this.cp.lasso.speedPenalty * st.player.tow.length)) / FP));
  }

  private travel(st: State, a: Vec, b: Vec): number { return dist(a, b) / this.speed(st); }

  private coreSupplied(st: State): boolean {
    return st.residents.some((r) => r.status === "ok" && this.cp.roles[r.role]?.behavior === "gather_deliver" && r.assign.to === "sink.core")
      || st.residents.some((r) => r.status === "ok" && this.cp.roles[r.role]?.behavior === "haul");
  }

  private cashier(st: State): boolean {
    return st.residents.some((r) => r.status === "ok" && this.cp.roles[r.role]?.behavior === "stand_at" && (r.assign.to === "sink.sales_point" || r.assign.to === null));
  }

  private supplied(st: State, res: string): boolean {
    for (const r of st.residents) {
      if (r.status !== "ok") continue;
      const b = this.cp.roles[r.role]?.behavior;
      if (b === "gather_deliver" && r.assign.to === "sink.sales_point") {
        const node = r.assign.from ? this.cp.nodes[r.assign.from] : undefined;
        if (node?.yields === res) return true;
      }
      if (b === "collect_deliver" && r.assign.to === "sink.sales_point" && r.assign.from && this.cp.converters[r.assign.from]?.output === res) return true;
    }
    return false;
  }

  /** Best node for a resource by items per tick including the walk there. */
  private bestNode(st: State, res: string, want: number, value = 1): number {
    let best = -1, bs = -1;
    st.nodes.forEach((n, i) => {
      const def = this.cp.nodes[n.type]!;
      if (!n.enabled || n.stock === 0 || def.yields !== res) return;
      // a node still under rubble cannot be reached until its pad clears it
      if (blockedAt(st, this.cp, n.pos.x, n.pos.y)) return;
      const get = n.stock === null ? want : Math.min(want, n.stock + 1);
      const t = this.travel(st, st.player.pos, n.pos) + get * gatherTicks(this.cp, n.type) + 10;
      const s = (get * value) / t;
      if (s > bs) { bs = s; best = i; }
    });
    return best;
  }

  private sellable(st: State): string[] { return st.sales ? st.sales.sells : []; }

  /** A converter that takes `res` and makes something the plan needs or the shop sells. */
  private converterFor(st: State, res: string): State["converters"][number] | null {
    const capped = this.cappedNeed(st);
    for (const cv of st.converters) {
      const def = this.cp.converters[cv.type]!;
      if (!def.inputs.includes(res)) continue;
      if ((capped[def.output] ?? 0) > 0 || this.sellable(st).includes(def.output)) return cv;
    }
    return null;
  }

  /** Raw goods worth carrying: needed by the plan, sold directly, or fed to a converter whose output counts. */
  private wantRaw(st: State, res: string): boolean {
    return (this.cappedNeed(st)[res] ?? 0) > 0 || this.sellable(st).includes(res) || this.converterFor(st, res) !== null;
  }

  /** The prey zone's drop, when hunting is active and the drop is worth having. */
  private huntRes(st: State): string | null {
    if (!this.cp.manifest.modules.includes("hunting")) return null;
    for (const z of st.preyZones) {
      for (const r of Object.keys(this.cp.animals[z.animal]!.drops)) if (this.wantRaw(st, r)) return r;
    }
    return null;
  }

  /** A star that asks for a sale of this good is still open (story level 3: protein sold at the kiosk). */
  private starNeedsSale(st: State, res: string): boolean {
    return (this.cp.manifest.objectives ?? []).some((d) => d.kind === "sell" && d.params.res === res && !st.objectives.find((o) => o.id === d.id)?.done);
  }

  private huntedBy(st: State, res: string): boolean {
    return st.residents.some((r) => r.status === "ok" && this.cp.roles[r.role]?.behavior === "gather_deliver"
      && r.assign.from != null && this.cp.animals[r.assign.from]?.drops[res] !== undefined);
  }

  /** Automate goals: once suppliers, a cashier and a core supplier run the economy, the player stops depositing. */
  private handsOff(st: State): boolean {
    if (!this.pol.handsOff || !st.sales || this.nextStep(st) !== null) return false;
    if (this.pol.handsOffMachines > 0
      && st.converters.filter((cv) => converterRunnable(this.cp, cv) && operated(st, this.cp, cv)).length < this.pol.handsOffMachines) return false;
    return this.coreSupplied(st) && this.cashier(st) && st.sales.sells.some((r) => this.supplied(st, r));
  }

  /** Inside every closed ring (or no rings). */
  private insideRings(p: Vec): boolean {
    return this.rings.every((poly) => pointInPoly(p, poly));
  }

  /** Converter outputs worth making: plan needs, the shelf, goal resources, or the input of such a converter. */
  private wantedOut(st: State, res: string, depth = 0): boolean {
    if ((this.cappedNeed(st)[res] ?? 0) > 0 || this.sellable(st).includes(res)) return true;
    const g = this.cp.manifest.goal as { type: string; res?: string };
    if ((g.type === "produce" || g.type === "stockpile") && (g.res === undefined || g.res === res)) return true;
    if (depth >= 2) return false;
    for (const cv of st.converters) {
      const d = this.cp.converters[cv.type]!;
      if (d.inputs.includes(res) && d.output !== res && this.wantedOut(st, d.output, depth + 1)) return true;
    }
    return false;
  }

  score(st: State): Task[] {
    const cp = this.cp, p = st.player, tasks: Task[] = [];
    const T = (kind: TaskKind, score: number, key = "", want = 0, nodeOnly = false) => tasks.push({ kind, score, key, want, ...(nodeOnly ? { nodeOnly } : {}) });
    this.refreshSkips(st);
    // Decision log: every log?.(...) explains the task pushed just before it. With no sink the arguments are never evaluated.
    const whys = this.onDecision ? new Map<Task, Why>() : null;
    this.whys = whys;
    const log = whys ? (rule: string, reason: string, usedLevelData = false, planStep?: string): void => {
      whys.set(tasks[tasks.length - 1]!, { rule, reason, usedLevelData, ...(planStep !== undefined ? { planStep } : {}) });
    } : undefined;

    // Lasso in progress: finish it.
    if (this.lasso || p.tow.length > 0) {
      T("lasso", p.tow.length > 0 ? 78 : 60, "cont");
      log?.("finish the lasso trip", p.tow.length > 0 ? `${p.tow.length} captive(s) are on the rope and must be brought home` : "a lasso loop is already under way");
    }

    // #171: a hurt commander leaves the fight. Self mode: out of reach until his own regen has run; bay mode: to the med bay;
    // medic mode: back toward the medic (or the core) before the down line, where the medic patches him up.
    {
      const K = cp.player;
      // medic mode: his only heal is the medic's, after a fall, so pulling back gains nothing; he fights on
      if (K.mode === "medic" || K.mode === "legacy") this.retreating = false;
      const hurtMax = K.mode === "self" ? 35 : K.mode === "bay" ? 40 : K.downPct + 20;
      const full = K.mode === "self" ? 70 : 100;
      if (this.retreating && (p.hp * 100 >= full * K.hp || (K.mode === "self" && !st.hostiles.some((h) => near(h.pos, p.pos, 330 * U))))) this.retreating = false;
      else if (K.mode !== "medic" && K.mode !== "legacy" && !this.retreating && p.down === undefined && p.hp * 100 < hurtMax * K.hp && st.hostiles.some((h) => near(h.pos, p.pos, 260 * U))) this.retreating = true;
      if (this.retreating && p.down === undefined && p.hp < K.hp) {
        T("retreat", 97);
        log?.("pull back to heal", `the commander is hurt (${Math.round((p.hp * 100) / K.hp)}% health) with attackers close by or not healed yet`);
      }
    }
    // Fight hostiles that threaten the base.
    // Any hostile on the map: hostiles hitting walls or the base are urgent, the rest are met at the line.
    const threat = st.hostiles.filter((h) => h.target !== "core" || near(h.pos, st.core.pos, 330 * U));
    const cmd = this.prof.commander;
    const surgeOn = cmd !== "surge" || st.hostiles.some((h) => h.target === "base" || h.target === "barrier" || (h.target === "core" && !this.beyondLines(st, h.pos)))
      || st.residents.some((g) => this.cp.roles[g.role]?.behavior === "guard" && downLeft(this.cp, g) !== null);
    // worker: fights only until the first defence is owned (a tower, a guard or the drone bay), then never; surge: see surgeOn
    const owned = cmd === "worker" && (st.structures.some((x) => x.type.startsWith("struct.ranged_defense") || x.type === "struct.barracks.t2") || st.residents.some((g) => g.status === "ok" && this.cp.roles[g.role]?.behavior === "guard"));
    if (!owned && surgeOn) {
      if (threat.length > 0) { T("fight", 85); log?.("fight attackers at the base", `${threat.length} attacker(s) are on the base, a wall or close to the core`); }
      else if (st.hostiles.length > 0) { T("fight", 66); log?.("meet attackers on the way in", `${st.hostiles.length} attacker(s) are on the map, none at the base yet`); }
    }
    // random sides: after wave_warning, stand on the warned side (nothing else is urgent: no attacker is on the field yet)
    if (cp.defense.sideRandom && st.waves.nextSide && st.hostiles.length === 0) {
      T("post", 70, st.waves.nextSide.side);
      log?.("wait on the warned side", `the wave warning points ${st.waves.nextSide.side} and no attacker is out yet`);
    }
    // #92: a guard shot down has 15 s; stand beside it (no medic, or the medic will be late) while no attacker is near it
    const down = this.reviveTarget(st);
    if (down) { T("revive", 88, String(down.id)); log?.("revive a downed guard", "a guard is down, no attacker is next to it, and no medic will be there in time"); }

    // Fuel.
    const cap = this.coreCap(st), fuel = st.core.fuel, frac = fuel / cap;
    const ttl = fuel * this.burnTicks(st) - st.core.burnAcc / FP;
    const carriedFuel = this.fuelValueCarried(st);
    const hazard = st.hazard.phase !== "none";
    const toCore = this.travel(st, p.pos, st.core.pos);
    if (carriedFuel > 0 && fuel < cap) {
      const room = cap - fuel;
      let sc = frac < 0.75 || carriedFuel <= room ? 30 + (1 - frac) * 50 : 10;
      if (ttl < toCore + 6 * TPS) sc = 96;
      if (hazard && frac < 0.9) sc = Math.max(sc, 84);
      // Heat challenges and heat goals: keep the core above the floor; fill goals: top it up.
      if (this.pol.heatFloor > 0 && frac < this.pol.heatFloor + 0.2) sc = Math.max(sc, 76);
      if (this.pol.fillCore) sc = Math.max(sc, 72);
      if (this.handsOff(st) && ttl > toCore + 10 * TPS) sc = 0;
      if (sc > 0) {
        T("feed", sc);
        log?.("put carried fuel in the reactor", `the commander carries fuel and the reactor is at ${Math.round(frac * 100)}%${ttl < toCore + 6 * TPS ? ", about to go out" : hazard && frac < 0.9 ? ", with a storm on" : ""}`);
      }
    }
    {
      const fuels = Object.entries(cp.core.accepts).sort((a, b) => b[1] - a[1]);
      let bi = -1, bres = "", bval = 0, bsc = -1;
      for (const [res, val] of fuels) {
        const want = Math.min(playerCap(cp, res) ?? 6, Math.max(2, Math.ceil((cap - fuel - carriedFuel) / val)));
        const i = this.bestNode(st, res, want, val);
        if (i < 0) continue;
        const n = st.nodes[i]!;
        const t = this.travel(st, p.pos, n.pos) + this.travel(st, n.pos, st.core.pos) + want * gatherTicks(cp, n.type);
        const s = (want * val) / (t + 1);
        if (s > bsc) { bsc = s; bi = i; bres = res; bval = val; }
      }
      if (bi >= 0) {
        const n = st.nodes[bi]!;
        const trip = this.travel(st, p.pos, n.pos) + this.travel(st, n.pos, st.core.pos) + 6 * gatherTicks(cp, n.type);
        const want = Math.min(playerCap(cp, bres) ?? 6, Math.max(2, Math.ceil((cap - fuel - carriedFuel) / bval)));
        const roomForMore = count(p.stack, bres) < (playerCap(cp, bres) ?? 6);
        let sc = 0;
        if (carriedFuel < cap - fuel && roomForMore) {
          if (fuel + carriedFuel <= 0 || ttl + carriedFuel * this.burnTicks(st) < trip + 8 * TPS) sc = 92;
          else if (hazard && fuel + carriedFuel < cap) sc = 82;
          else if (!this.coreSupplied(st) && frac < 0.55) sc = 44 + (0.55 - frac) * 60;
          else if (this.coreSupplied(st) && frac < 0.3) sc = 50;
          const after = (fuel + carriedFuel) / cap;
          if (this.pol.heatFloor > 0 && after < this.pol.heatFloor + 0.15) sc = Math.max(sc, 74 + (this.pol.heatFloor + 0.15 - after) * 40);
          if (this.pol.fillCore && fuel + carriedFuel < cap) sc = Math.max(sc, 62);
          if (this.handsOff(st) && sc < 92) sc = 0;
        }
        if (sc > 0) {
          T("fuel", sc, String(bi), want);
          log?.("fetch fuel for the reactor", `the reactor is at ${Math.round(frac * 100)}%${sc >= 92 ? " and would go out before a trip could finish" : hazard ? " with a storm on" : this.pol.heatFloor > 0 && frac < this.pol.heatFloor + 0.15 ? " and the level wants it kept warm" : !this.coreSupplied(st) ? " and no worker feeds it" : ""}`);
        }
      }
    }

    // Gate arrivals.
    if (st.gateQueue.length > 0 && cp.gate) {
      const base = cp.manifest.goal.type === "population" ? 70 : 62;
      if (!this.guardsDie) { T("admit", base); log?.("let arrivals in at the gate", `${st.gateQueue.length} settler(s) wait at the gate`); }
      else {
        // Bit 16 (S6): a settler admitted with no free slot only waits inside, so the trip waits for room (a roof still to buy or a population goal
        // keeps the old rule). With room and a guard hire open, the settler is the dead guard's replacement: worth leaving a far-off fight for
        // (over fight 66, pay 70 and post 70; under fight 85, the attackers at the base).
        const room = freeSlots(st, cp) - st.residents.filter((r) => r.status === "waiting").length > 0;
        const roof = cp.manifest.goal.type === "population" || this.plan.steps.some((s) => s.reason === "housing" && !this.stepDone(st, s));
        if (room && this.replacementWanted(st)) { T("admit", ADMIT_REPLACEMENT); log?.("let in a replacement guard", "a guard post has a free place and a settler waits at the gate"); }
        else if (room || roof) { T("admit", base); log?.("let arrivals in at the gate", `${st.gateQueue.length} settler(s) wait at the gate${room ? " and there is room" : ", and a roof or a population goal still needs them"}`); }
      }
    }

    // Barrier sections before and between waves.
    const nb = this.nextBarrier(st);
    if (nb) {
      const have = cp.resources[nb.res]?.cap === null ? st.currency : count(p.stack, nb.res);
      // A section behind rubble or another wall cannot be walked to yet; the plan moves on meanwhile.
      if (have >= Math.min(nb.cost - nb.paid, 1) && have >= nb.cost - nb.paid && this.nav.reachable(p.pos, this.barrierSpot(st, nb).pos)) {
        T("barrier", st.waves.idx < cp.waves.length ? 80 : 55);
        const byWaveSide = log !== undefined && this.wallsOrderedByWaves();
        log?.("build the next wall section", `the cost is in hand${st.waves.idx < cp.waves.length ? " and waves are still to come" : ""}${byWaveSide ? "; sections facing the level's attack sides are built first" : ""}`, byWaveSide, `wall ${nb.line} section ${nb.section}`);
      }
    }

    // Pads on the plan.
    const nx = this.nextStep(st);
    const currencyNeed = this.currencyNeedNext(st);
    if (nx) {
      const rem = this.remaining(st, nx.pad, nx.step);
      // Pay when the whole remainder is in hand, or when a full backpack of a capped cost can go in
      // (a cost larger than the backpack cap is paid in installments).
      let all = true, items = false;
      for (const [r, n] of Object.entries(rem)) {
        const capR = playerCap(cp, r);
        const have = capR === null ? st.currency : count(p.stack, r);
        if (have < n) all = false;
        if (capR !== null && have >= Math.min(n, capR)) items = true;
      }
      // The med bay is urgent once someone is hurt.
      if (all || items) {
        T("pay", nx.step.reason === "medical" ? 84 : 70, nx.step.pad);
        if (log) {
          const e = this.explainPay(st, nx.step);
          log("pay for the next step on the build plan", `${all ? "the full cost" : "a full load of it"} is in hand and ${e.reason}`, e.usedLevelData, this.stepName(nx.step));
        }
      }
    }

    // Currency at the register.
    const sales = st.sales;
    if (sales && sales.pileN > 0) {
      const needIt = currencyNeed > st.currency && currencyNeed <= st.currency + sales.pileN;
      T("pile", needIt ? 72 : 20 + Math.min(30, sales.pileN));
      log?.("collect coins at the register", needIt ? "the coins there complete the price of the next purchase" : `${sales.pileN} coin(s) lie there`,
        needIt && nx !== null && log !== undefined && this.explainPay(st, nx.step).usedLevelData, needIt && nx ? this.stepName(nx.step) : undefined);
    }

    // Selling.
    if (sales) {
      const servable = sales.queue.some((q) => (sales.shelf[q.res] ?? 0) >= q.want);
      const shelfLimit = (_r: string) => cp.sales.shelfCap;
      const stockable = this.sellable(st).filter((r) => count(p.stack, r) > 0 && (sales.shelf[r] ?? 0) < shelfLimit(r));
      if (stockable.length > 0 && !this.handsOff(st)) {
        // A worthwhile load: a full backpack of it, or enough to fill every order waiting for it.
        const load = stockable.some((r) => {
          const have = count(p.stack, r), capR = playerCap(cp, r) ?? 6;
          const asked = sales.queue.filter((q) => q.res === r).reduce((a, q) => a + q.want, 0) - (sales.shelf[r] ?? 0);
          return have >= capR || have >= Math.max(1, asked) || this.current.kind !== "gather";
        });
        const wanted = stockable.some((r) => sales.queue.some((q) => q.res === r && (sales.shelf[r] ?? 0) < q.want));
        T("stock", !load ? 25 : wanted ? (this.pol.serveFirst ? 68 : 58) : this.pol.holdShelf ? 60 : 48);
        log?.("stock the shop shelf", !load ? "goods are in the backpack, less than a full load" : wanted ? "a waiting customer asks for goods in the backpack" : "the backpack holds a load the shelf has room for");
      }
      if (!this.cashier(st) && !this.pol.holdShelf) {
        const urgent = this.pol.serveFirst && sales.queue.some((q) => q.patience < q.patienceMax / 2);
        if (servable) { T("register", this.pol.serveFirst ? (urgent ? 79 : 66) : 55); log?.("serve at the register", `no cashier, and a customer can be served${urgent ? " who is losing patience" : ""}`); }
        else if (sales.queue.length > 0 && stockable.length === 0) { T("register", 12); log?.("stand at the register", "no cashier, customers queue, and there is nothing to stock"); }
      }
      for (const r of this.sellable(st)) {
        const onShelf = (sales.shelf[r] ?? 0) + count(p.stack, r);
        const asked = sales.queue.some((q) => q.res === r);
        const supplied = this.supplied(st, r);
        const full = this.pol.holdShelf ? onShelf >= cp.sales.shelfCap : onShelf >= (supplied ? 2 : 4) && !(asked && onShelf < 3);
        if (full || this.handsOff(st)) continue;
        if (count(p.stack, r) >= (cp.resources[r]?.cap ?? 6)) continue;
        const i = this.bestNode(st, r, 6);
        let sc = supplied ? (asked ? 30 : 15) : (asked || onShelf === 0 ? 46 : 36);
        if (this.pol.holdShelf || (this.pol.serveFirst && asked)) sc += 10;
        const whyShop = asked ? `a customer asks for ${r}` : onShelf === 0 ? `the shelf has no ${r}` : `the shelf wants more ${r}`;
        if (i >= 0) { T("gather", sc, `${i}`, Math.min(6, (cp.resources[r]?.cap ?? 6))); log?.("gather goods to sell", whyShop); }
        for (const cv of st.converters) {
          if (cp.converters[cv.type]!.output === r && cv.out > 0 && count(p.stack, r) < (cp.resources[r]?.cap ?? 6)) { T("fetch", sc + 2, cv.id); log?.("fetch goods to sell from a machine", `${whyShop} and the machine tray has some`); }
        }
      }
    }

    const capped = this.cappedNeed(st);
    // Plan costs a node yields directly (scrap heaps, Batch 3): go and pick them over.
    for (const [r, n] of Object.entries(capped)) {
      if (n <= 0 || Object.values(cp.converters).some((d) => d.output === r)) continue;
      const want = Math.min(n, playerCap(cp, r) ?? n);
      const i = this.bestNode(st, r, want);
      if (i >= 0) {
        T("gather", 47, `${i}`, want);
        const hidden = log !== undefined && this.needOnlyHidden(st, r);
        log?.("gather a resource the build plan costs", `the plan still needs ${n} ${r}${hidden ? ", all of it for pads not yet shown" : ""}`, hidden);
      }
    }
    // Converters: operate, feed and fetch for plan costs or sales.
    for (const cv of st.converters) {
      const def = cp.converters[cv.type]!;
      const forPlan = capped[def.output] ?? 0;
      const tidy = this.pol.noOverload;
      const sells = this.sellable(st).includes(def.output);
      const forSale = sells || this.wantedOut(st, def.output);
      // Keep a tray from sitting full: collect from a nearly full pile first, even an unwanted one, and stop operating one short of the cap.
      if (tidy && cv.out >= def.outCap - 2 && count(p.stack, def.output) < (cp.resources[def.output]?.cap ?? 6)) { T("fetch", 85, cv.id); log?.("empty a nearly full machine tray", `${cv.id} holds ${cv.out} of ${def.outCap} and would stop`); }
      // Decision log: the plan cost behind this machine's work, and whether only pads not yet shown ask for it.
      const hid = log !== undefined && forPlan > 0 && this.needOnlyHidden(st, def.output);
      const forWhy = log === undefined ? "" : forPlan > 0 ? `the plan needs ${forPlan} ${def.output}${hid ? " (only for pads not yet shown)" : ""}` : sells ? `the shop sells ${def.output}` : `${def.output} is wanted further down the chain`;
      if (forPlan <= 0 && !forSale) continue;
      const opByWorker = st.residents.some((r) => r.status === "ok" && r.role === def.role && r.assign.to === cv.type && near(r.pos, cv.operatorPos, cp.convParams.operatorRange));
      // Working a machine by hand restarts the hands-off clock.
      if (cv.inQ.length > 0 && cv.out < (tidy ? def.outCap - 1 : def.outCap) && !opByWorker && !this.handsOff(st)) { T("operate", forPlan > 0 ? 45 : 38, cv.id); log?.("work a machine by hand", `it is loaded, no worker runs it, and ${forWhy}`, hid); }
      const served = st.residents.some((r) => r.status === "ok" && r.assign.from === cv.type && this.cp.roles[r.role]?.behavior === "collect_deliver");
      // Intermediate goods (refined material for a tier-2 converter) and outputs about to overflow.
      if (forPlan <= 0 && cv.out > 0 && !served && count(p.stack, def.output) < (cp.resources[def.output]?.cap ?? 6)) {
        if (!sells) { T("fetch", 50, cv.id); log?.("carry an in-between good onward", `${cv.id} has output waiting and no worker carries it`); }
        else if (this.pol.noOverload && cv.out >= def.outCap - 4) { T("fetch", 72, cv.id); log?.("empty a filling machine tray", `${cv.id} is filling up with goods the shop sells`); }
      }
      if (forPlan <= 0 && !sells && !this.handsOff(st)) {
        const pipeline = cv.inQ.length + cv.out;
        const carryIn = def.inputs.find((r) => count(p.stack, r) > 0);
        const fed = st.residents.some((r) => r.status === "ok" && r.assign.to === cv.type && this.cp.roles[r.role]?.behavior !== "stand_at");
        if (carryIn && cv.inQ.length < def.inCap) { T("deposit", 46, cv.id); log?.("load a machine", `the backpack holds ${carryIn} and ${forWhy}`); }
        else if (!carryIn && !fed && pipeline < 3) {
          for (const r of def.inputs) {
            const i = this.bestNode(st, r, 6);
            if (i >= 0) { T("gather", 40, `${i}`, 6); log?.("gather input for an idle machine", `${cv.id} is running low and ${forWhy}`); break; }
          }
        }
      }
      if (forPlan > 0) {
        const pipeline = cv.inQ.length + cv.out;
        if (cv.out > 0 && count(p.stack, def.output) < (cp.resources[def.output]?.cap ?? 6)) { T("fetch", 52, cv.id); log?.("fetch a resource the build plan costs", forWhy, hid); }
        const carryIn = def.inputs.find((r) => count(p.stack, r) > 0 && !(r in cp.core.accepts && false));
        if (carryIn && cv.inQ.length < def.inCap && pipeline < forPlan) { T("deposit", 47, cv.id); log?.("load a machine for the build plan", `the backpack holds ${carryIn} and ${forWhy}`, hid); }
        else if (!carryIn && pipeline < forPlan) {
          for (const r of def.inputs) {
            const i = this.bestNode(st, r, 6);
            if (i >= 0) { T("gather", 43, `${i}`, Math.min(6, forPlan - pipeline)); log?.("gather input for the build plan", forWhy, hid); break; }
          }
        }
      }
    }

    // Drops worth picking up.
    if (st.drops.length > 0) {
      for (const d of st.drops) {
        if (count(p.stack, d.res) >= (cp.resources[d.res]?.cap ?? 6)) continue;
        const need = (capped[d.res] ?? 0) > 0 || this.pol.collect.includes(d.res);
        const sell = this.sellable(st).includes(d.res) || this.converterFor(st, d.res) !== null;
        if (!need && !sell) continue;
        T("drop", need ? 60 : 47, String(d.id));
        const hid = log !== undefined && need && !this.pol.collect.includes(d.res) && this.needOnlyHidden(st, d.res);
        log?.("pick up a dropped item", `${d.res} lies on the ground and ${need ? "the plan or a star needs it" : "it can be sold"}`, hid);
        break;
      }
    }

    // Hunting: when nothing more urgent is on, take prey whose drop feeds a converter or the shelf.
    const hres = this.huntRes(st);
    let huntWanted = false;
    // Hurt and something out there bites: let health come back first.
    // Attackers can shoot the commander now (Release 2), so hurt under fire also means: no hunting trips until the wave is over.
    const hurt = st.player.hp * 2 < cp.player.hp && (st.hostiles.length > 0 || st.prey.some((d) => d.alive && isDangerousAnimal(cp, st.preyZones[d.zone]!.animal)));
    if (hurt) {
      // stay out of reach until healed
    } else if (this.pol.hunt && st.prey.some((d) => d.alive) && (hres === null || count(p.stack, hres) < (cp.resources[hres]?.cap ?? 6))) { T("hunt", 50); log?.("hunt for the goal", "the goal asks for hunting and prey is out"); huntWanted = true; }
    else if (hres !== null && (!this.huntedBy(st, hres) || this.starNeedsSale(st, hres)) && count(p.stack, hres) < Math.min(cp.resources[hres]?.cap ?? 6, 4)
      && st.prey.some((d) => d.alive)) {
      // an open star that asks for this good sells it first, once the shop is open and the reactor is not low (story level 3: protein)
      T("hunt", this.starNeedsSale(st, hres) && st.sales?.opened && frac >= 0.6 && st.prey.some((d) => d.alive && this.nav.reachable(p.pos, d.pos)) ? 56 : 34);
      log?.("hunt for something to sell or make", `${hres} is wanted and prey is out`);
      huntWanted = true;
    }
    // rock lying over a node (level 1: the fuel cells under rock, outpost-ops#352) is dug first: nothing else can reach it
    if (cp.zones.digTicks > 0) {
      const over = st.zones.find((z) => z.type === "zone.blocked" && !z.cleared && !digLocked(st, z) && st.nodes.some((n) => n.enabled && n.pos.x >= z.rect.x && n.pos.x <= z.rect.x + z.rect.w && n.pos.y >= z.rect.y && n.pos.y <= z.rect.y + z.rect.h));
      if (over) { T("dig", 90, over.id); log?.("dig out a buried source", `rock ${over.id} covers a resource the bot knows is underneath`, true); }
    }
    // Rockslides dug by hand (zones.digSeconds): stand against one a clear-zones goal or star names until it is gone.
    // Right after the hunt's own rank when the prey wait behind it, otherwise at the bottom of the list (spare minutes only).
    if (cp.zones.digTicks > 0 && [cp.manifest.goal.type, ...(cp.manifest.objectives ?? []).map((o) => o.kind)].includes("clear_zones")) {
      const slide = st.zones.find((z) => z.type === "zone.blocked" && !z.cleared && !digLocked(st, z));
      if (slide) { T("dig", huntWanted ? 52 : 22, slide.id); log?.("clear a rockslide", huntWanted ? "a goal or star asks for it and the prey are behind it" : "a goal or star asks for it and there is spare time"); }
    }

    // Raw inputs in the backpack go into the converter that turns them into something sold.
    for (const cv of st.converters) {
      const def = cp.converters[cv.type]!;
      if ((capped[def.output] ?? 0) > 0 || !this.sellable(st).includes(def.output) || this.handsOff(st)) continue;
      const carryIn = def.inputs.find((r) => !this.sellable(st).includes(r) && count(p.stack, r) > 0);
      const room = this.pol.noOverload ? def.outCap - 4 : def.outCap + 2;
      if (carryIn && cv.inQ.length < def.inCap && cv.inQ.length + cv.out < room) { T("deposit", 41, cv.id); log?.("load raw goods into a machine", `the backpack holds ${carryIn} and the shop sells ${def.output}`); }
    }

    // Lasso: rescue reachable containers when someone can house them.
    if (this.plan.lasso && !this.lasso && p.tow.length === 0) {
      // Rescued recruits wait for a roof, and a housing pad still to buy is what the "waiting" step is for.
      const room = cp.manifest.goal.type === "population" || freeSlots(st, cp) > 0 || this.plan.lasso
        || this.plan.steps.some((s) => s.reason === "housing" && !this.stepDone(st, s));
      // An empty decoy pod is worth nothing to a goal (unless rescue_all counts decoys): the bot never makes a trip for one.
      const idle = st.captures.filter((c) => c.state === "idle" && (!c.decoy || this.decoysCount()) && this.nav.reachable(p.pos, c.pos)
        && (room || cp.lassoables[c.type]?.result !== "recruit"));
      const timed = idle.some((c) => c.freezeTicks > 0);
      // on a crates goal with only items left out there (no pods waiting), the fetch is all that remains to do:
      // it outranks routine serving at the register (the story's flight recorder)
      const fetch = cp.manifest.goal.type === "crates" && idle.every((c) => cp.lassoables[c.type]?.result === "item");
      if (idle.length > 0) {
        T("lasso", fetch ? 70 : timed || this.pol.rescueAll ? 64 : 52, "start");
        const skippedDecoy = log !== undefined && !this.decoysCount() && st.captures.some((c) => c.state === "idle" && c.decoy);
        log?.("go and lasso a captive or crate", `${idle.length} can be brought home${timed ? ", one is freezing" : ""}${skippedDecoy ? "; it already knows which pod is empty and leaves it" : ""}`, skippedDecoy);
      }
    }

    // Manual first (docs/ECONOMY-PLAN.md): a planned hire pad that waits only for its job to be done by
    // hand gets that job done once, the way a player learns a job before automating it.
    for (const s of this.plan.steps) {
      const e = cp.entityById[s.pad];
      if (!e || e.type !== "pad.hire" || !e.manual) continue;
      const job = jobOf(cp, e);
      if (!job || jobDone(st, job)) continue;
      const pad = st.pads.find((x) => x.id === s.pad);
      const done = (id: string) => st.pads.some((x) => x.id === id && x.done) || st.built.includes(id);
      if (!pad || pad.done || (e.requires?.pad !== undefined && !done(e.requires.pad) && !(e.requires.orPad !== undefined && done(e.requires.orPad)))) continue;
      // The first such job with something to do now (another may wait on a full hopper or an empty tray).
      const n = tasks.length;
      this.manualTask(st, job, T);
      if (tasks.length > n) {
        const unseen = !pad.visible || pad.locked === true;
        for (let i = n; i < tasks.length; i++) whys?.set(tasks[i]!, {
          rule: "do a job by hand before hiring for it", usedLevelData: unseen, planStep: `${e.id} (hire, needs the job done once)`,
          reason: `the hire pad ${e.id} opens after the job "${job}" is done once${unseen ? ", and that pad is not shown yet" : ""}`,
        });
        break;
      }
    }

    T("wait", 1);
    log?.("wait", "no task scores higher than doing nothing");
    return tasks;
  }

  /** Tasks that do one job by hand: carry S to T, or operate a machine (feeding it first if empty). */
  private manualTask(st: State, job: string, T: (kind: TaskKind, score: number, key?: string, want?: number, nodeOnly?: boolean) => void): void {
    const cp = this.cp, p = st.player;
    const conv = (type: string) => st.converters.find((c) => c.type === type);
    const SC = 70;
    const carry = (from: string, to: string): void => {
      const res = cp.nodes[from]?.yields ?? cp.converters[from]?.output;
      if (!res) return;
      if (count(p.stack, res) > 0) {
        const target = conv(to);
        // A full hopper nobody works yet: work it down by hand to make room for the load.
        if (target && target.inQ.length >= cp.converters[target.type]!.inCap) T(target.out < cp.converters[target.type]!.outCap ? "operate" : "fetch", SC, target.id);
        else if (target) T("deposit", SC, target.id);
        else if (to === "store.depot" && st.depot) T("depot", SC);
        // core and kiosk deliveries are covered by the fuel and stock tasks once carrying
        return;
      }
      if (cp.nodes[from]) { const i = this.bestNode(st, res, 6); if (i >= 0) T("gather", SC, `${i}`, 2, to === "store.depot"); return; }
      const src = conv(from);
      if (src && src.out > 0) T("fetch", SC, src.id);
    };
    if (job.startsWith("carry:")) { const [from, to] = job.slice(6).split(">"); carry(from!, to!); return; }
    if (job.startsWith("operate:")) {
      const cv = conv(job.slice(8));
      if (!cv) return;
      if (cv.inQ.length > 0) T("operate", SC, cv.id);
      else { const input = cp.converters[cv.type]!.inputs[0]; const src = input ? Object.keys(cp.nodes).find((n) => cp.nodes[n]!.yields === input) ?? Object.keys(cp.converters).find((k) => cp.converters[k]!.output === input) : undefined; if (src) carry(src, cv.type); }
    }
  }

  /** On the far side of some barrier line from the core. */
  /** Nearest downed guard the commander should heal now: past its fall, no attacker close, and no medic or the clock low. */
  private reviveTarget(st: State): State["residents"][number] | null {
    const cp = this.cp, medic = st.residents.some((m) => m.status === "ok" && cp.roles[m.role]?.behavior === "medic");
    let best: State["residents"][number] | null = null, bd = Infinity;
    for (const g of st.residents) {
      const left = downLeft(cp, g);
      if (left === null || (g.downAge ?? 0) < cp.guards.fallTicks) continue;
      if (medic && left > 6 * TPS) continue;
      if (st.hostiles.some((h) => near(h.pos, g.pos, 60 * U))) continue;
      const d = d2(g.pos, st.player.pos);
      if (d < bd) { bd = d; best = g; }
    }
    return best;
  }

  private beyondLines(st: State, h: Vec): boolean { return outsidePerimeter(st, this.cp, h); }

  /** Where to meet a hostile still walking in from outside a ring: just inside the ring on its line to the core. */
  private intercept(st: State, h: Vec): Vec | null {
    if (this.rings.length === 0 || this.insideRings(h)) return null;
    const c = st.core.pos;
    let lo = 0, hi = 1;
    for (let k = 0; k < 14; k++) {
      const mid = (lo + hi) / 2;
      const q = { x: Math.round(c.x + (h.x - c.x) * mid), y: Math.round(c.y + (h.y - c.y) * mid) };
      if (this.insideRings(q)) lo = mid; else hi = mid;
    }
    const L = Math.sqrt(d2(c, h)) || 1, back = Math.max(0, lo - (24 * U) / L);
    return this.nav.free({ x: Math.round(c.x + (h.x - c.x) * back), y: Math.round(c.y + (h.y - c.y) * back) });
  }

  /** Choose among scored tasks: best, or with priority error the runner-up. */
  private choose(tasks: Task[]): Task {
    const sorted = [...tasks].sort((a, b) => b.score - a.score || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0));
    if (sorted.length > 1 && this.prof.priorityErr > 0 && this.rand() < this.prof.priorityErr && sorted[1]!.kind !== "wait") return sorted[1]!;
    return sorted[0]!;
  }

  // ---------- decision log (read only; never call from the scoring or steering path) ----------

  private explainPick(tasks: Task[], pick: Task): Decision | undefined {
    const why = this.whys?.get(pick);
    if (!why) return undefined;
    let next: Task | undefined, best = 0;
    for (const t of tasks) {
      best = Math.max(best, t.score);
      if (t !== pick && t.kind !== "wait" && (!next || t.score > next.score)) next = t;
    }
    const slip = pick.score < best ? "; the profile's deliberate priority mistake: it took the second-best task" : "";
    const other = next && this.whys?.get(next);
    return { ...why, reason: why.reason + slip, score: pick.score, ...(next && other ? { runnerUp: { rule: other.rule, score: next.score } } : {}) };
  }

  private actionName(st: State, t: Task): string {
    if (t.kind === "gather" || t.kind === "fuel") {
      const n = st.nodes[Number(t.key)];
      return n ? `${t.kind} ${this.cp.nodes[n.type]!.yields} from node ${t.key}` : t.kind;
    }
    if (t.kind === "drop") return `drop ${st.drops.find((d) => String(d.id) === t.key)?.res ?? "item"} #${t.key}`;
    return t.key ? `${t.kind} ${t.key}` : t.kind;
  }

  private stepName(s: PlanStep): string {
    const e = this.cp.entityById[s.pad] as { build?: string; role?: { role: string } } | undefined;
    const what = s.kind === "hire" ? `hire ${e?.role?.role ?? "worker"}` : `build ${e?.build ?? "structure"}`;
    return `${s.pad}: ${what} (${s.reason})`;
  }

  /** The level's wave sides ordered the wall sections (plan.ts "Barrier sections"): a player does not know them. */
  private wallsOrderedByWaves(): boolean {
    return this.cp.waves.some((w) => w.sides.length > 0);
  }

  /** No pad on screen asks for this resource: the whole need comes from pads not yet shown. */
  private needOnlyHidden(st: State, res: string): boolean {
    if (this.plan.barriers.some((b) => b.res === res && !st.barriers.find((l) => l.id === b.line)?.sections[b.section]?.built)) return false;
    return !this.plan.steps.some((s) => {
      if ((s.when !== "always" && !this.whenHolds(st, s)) || this.stepDone(st, s) || this.skip.has(s.pad)) return false;
      const pad = st.pads.find((p) => p.id === s.pad)!;
      return pad.visible && !pad.locked && (this.remaining(st, pad, s)[res] ?? 0) > 0;
    });
  }

  /** Why nextStep() put this step first, and whether that order needed knowledge a player does not have. */
  private explainPay(st: State, s: PlanStep): { reason: string; usedLevelData: boolean } {
    if (s.reason === "medical") return { reason: "someone needs care, so the medical purchase jumps the queue", usedLevelData: false };
    const e = this.cp.entityById[s.pad] as { build?: string } | undefined;
    const upgrade = s.reason === "upgrade" && e?.build !== "conv.level" && this.cp.waves.length > 0;
    const rank = this.ladderRank(s, st);
    if (rank < 0) return { reason: `it is next in plan order (${s.reason})`, usedLevelData: upgrade };
    const reasons: string[] = [];
    let data = upgrade;
    const counter = this.counterNow(st);
    const cardFromWaves = this.card && this.cp.manifest.goal.type !== "boss" && !(this.cp.manifest.objectives ?? []).some((o) => o.kind === "boss");
    if (counter !== undefined) {
      reasons.push(`it is picked against the incoming wave's attacker types (${counter})`);
      data = true;
    } else if (this.standIn) {
      reasons.push("it follows the stand-in player's order: the goal card, then towers and the drone bay, then the rest");
      const hiddenPads = this.prof.counterTarget !== undefined || st.pads.some((p) => !p.visible && (this.cp.entityById[p.id] as { build?: string } | undefined)?.build?.startsWith("struct.ranged_defense"));
      if (hiddenPads || cardFromWaves) data = true;
    } else {
      const strat = this.strat();
      reasons.push(strat === undefined ? "it is next on the defence list (cheapest first)" : `it is next for the ${strat} defence strategy (${this.judge ? "ordered by price and attack side" : "cheapest first"})`);
      if (this.judge && this.prof.strategy === undefined && (cardFromWaves || this.prof.counterAware)) data = true;
    }
    if (s.goalPath) reasons.push("it is on the path to the goal");
    if (st.waves.nextSide) reasons.push(`pads on the warned side (${st.waves.nextSide.side}) come first`);
    return { reason: reasons.join(", "), usedLevelData: data };
  }

  // ---------- per tick ----------

  /** One input per tick. */
  tick(st: State): { dx: number; dy: number } {
    this.nav.refresh(st);
    const P = this.prof;
    const fuelKinds: TaskKind[] = ["feed", "fuel"];
    // Re-evaluate on the profile's cadence, or at once when the task has run out.
    const target0 = this.resolve(st, this.current);
    const finished = target0 === null;
    this.since++;
    if (finished || st.tick % P.evalTicks === 0) {
      let tasks = this.score(st);
      const busy = !finished && this.since < 10 * TPS && this.current.kind !== "wait";
      if (!P.multitask && busy) tasks = tasks.filter((t) => !fuelKinds.includes(t.kind) || fuelKinds.includes(this.current.kind));
      const pick = this.choose(tasks);
      const same = pick.kind === this.current.kind && pick.key === this.current.key;
      const better = finished || pick.score > this.current.score + 8 || (pick.kind === this.current.kind && !same && pick.kind !== "lasso");
      if (same) this.current.score = pick.score;
      else if (better && (!this.pending || pick.score > this.pending.task.score + 15)) {
        // A decision already waiting out the reaction delay is kept unless something clearly more urgent appears.
        const jitter = P.reactionTicks > 1 ? Math.floor(this.rand() * (P.reactionTicks / 2 + 1)) : 0;
        this.pending = { task: pick, at: st.tick + (finished && P.reactionTicks <= 3 ? 0 : P.reactionTicks + jitter), tick: st.tick };
        if (this.onDecision) this.pending.why = this.explainPick(tasks, pick);
      }
    }
    if (this.pending && st.tick >= this.pending.at) {
      if (this.pending.task.kind === "lasso" && this.pending.task.key === "start") this.startLasso(st);
      this.current = this.pending.task;
      if (this.onDecision && this.pending.why) this.onDecision({ tick: this.pending.tick, action: this.actionName(st, this.current), decision: this.pending.why });
      this.pending = null;
      this.since = 0;
    }
    const tgt = this.resolve(st, this.current);
    return this.steer(st, tgt);
  }

  get isIdle(): boolean { return this.current.kind === "wait"; }

  /**
   * The distinct kinds of task on offer in this state that score at least `min` ("wait" never counts).
   * For review tools (tools/review/pulse.ts: stretches with one sensible task, or none). Read-only:
   * score() refreshes the skip set and the capped-need memo, so both are put back, and a run sampled
   * this way plays exactly as it does unsampled.
   */
  taskKinds(st: State, min: number): TaskKind[] {
    const skip = new Set(this.skip), memo = this.needMemo;
    try {
      const kinds = new Set<TaskKind>();
      for (const t of this.score(st)) if (t.kind !== "wait" && t.score >= min) kinds.add(t.kind);
      return [...kinds].sort();
    } finally {
      this.skip = skip;
      this.needMemo = memo;
    }
  }

  /**
   * The next step for a guide arrow: the current task (or, while idle, the best-scored one) and its
   * target, read from the live state without advancing the controller. When the target lies on the
   * other side of a closed ring from the player, the step is "gate" (out) or "gateIn" (back in) and
   * points at the gate the walk goes through. While idle (the client's guide never ticks this brain)
   * a step once named is held until it is done; only feeding the reactor or a fight cuts in.
   */
  suggest(st: State, _cp?: Compiled): Suggestion | null {
    this.nav.refresh(st);
    const p = st.player.pos;
    const urgent = (k: TaskKind) => k === "feed" || k === "fight" || k === "revive" || k === "retreat";
    let task = this.current;
    let tgt = task.kind === "wait" ? null : this.resolveQuiet(st, task);
    if (!tgt) {
      const best = [...this.score(st)].filter((t) => t.kind !== "wait").sort((a, b) => b.score - a.score)[0];
      const held = this.held;
      // out past the walls, a gather step stays with the source out there (no turning back for the warehouse)
      // a pad the player can pay right now is the current goal: it replaces an older held step (a register pile, a gather)
      const stale = held && best?.kind === "pay" && held.kind !== "pay" && !urgent(held.kind);
      const heldTgt = held && !stale && (!best || !urgent(best.kind) || urgent(held.kind))
        ? this.resolveQuiet(st, (held.kind === "gather" || held.kind === "fuel") && !this.insideRings(p) ? { ...held, nodeOnly: true } : held)
        : null;
      if (held && heldTgt) { task = held; tgt = heldTgt; }
      else {
        this.held = null;
        if (!best) return null;
        task = best;
        if (best.kind === "lasso" && best.key === "start") {
          const c = this.pickCapture(st, p, null);
          tgt = c ? { pos: c.pos, r: 0 } : null;
        } else tgt = this.resolveQuiet(st, best);
        if (tgt) this.held = { ...best };
      }
    } else this.held = null;
    if (!tgt) return null;
    const map: Partial<Record<TaskKind, SuggestKind>> = { fuel: "gather", lasso: "tow" };
    let kind = (map[task.kind] ?? task.kind) as SuggestKind;
    let target = tgt.pos;
    // the bot works a machine from a spot that also reaches the hopper; a player is shown the operator plate itself
    if (task.kind === "operate") { const cv = st.converters.find((c) => c.id === task.key); if (cv) target = cv.operatorPos; }
    const path = this.nav.route(p, target);
    const inside = this.insideRings(p);
    // a ring that is not complete blocks nobody, so there is no gate to leave by (level 2 keeps its ring only for the tow rules; outpost-ops#300)
    const walled = st.barriers.some((l) => l.sections.length > 0 && l.sections.every((x) => x.built) && l.sections.some((x) => x.gate));
    if (walled && this.rings.length > 0 && inside !== this.insideRings(target) && task.kind !== "fight") {
      // the gate the walk crosses: nearest to where the route first changes sides of the ring
      let cross = p;
      for (const q of path) { if (this.insideRings(q) !== inside) break; cross = q; }
      const g = this.nearestGate(st, cross);
      if (g) { kind = inside ? "gate" : "gateIn"; target = g; }
    }
    return { kind, target: { ...target }, key: `${kind}:${task.key}`, path };
  }

  /** resolve() without disturbing the lasso memory. */
  private resolveQuiet(st: State, t: Task): Target | null {
    const mem = this.lasso ? { ...this.lasso, loop: [...this.lasso.loop] } : null;
    const r = this.resolve(st, { ...t });
    this.lasso = mem;
    return r;
  }

  private nearestGate(st: State, from: Vec): Vec | null {
    let best: Vec | null = null, bd = Infinity;
    for (const l of st.barriers) for (const s of l.sections) {
      if (!s.gate) continue;
      const m = { x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 };
      const dd = d2(m, from);
      if (dd < bd) { bd = dd; best = m; }
    }
    return best;
  }

  /** Target for a task, or null when the task is done or impossible now. */
  private resolve(st: State, t: Task): Target | null {
    const cp = this.cp, p = st.player;
    switch (t.kind) {
      case "wait": return null;
      case "post": {
        const d = ({ n: [0, -1], s: [0, 1], w: [-1, 0], e: [1, 0] } as Record<string, [number, number]>)[t.key]!;
        const off = 3 * cp.defense.postOffset;
        return { pos: this.nav.free({ x: Math.round(st.core.pos.x + d[0] * off), y: Math.round(st.core.pos.y + d[1] * off) }), r: 8 * U };
      }
      case "feed": {
        if (this.fuelValueCarried(st) === 0 || st.core.fuel >= this.coreCap(st)) return null;
        return this.ringSpot(st, st.core.pos, cp.core.range - 16 * U);
      }
      case "fuel": case "gather": {
        let n = st.nodes[Number(t.key)];
        if (!n) return null;
        const res = cp.nodes[n.type]!.yields;
        const capN = cp.resources[res]?.cap ?? 6;
        if (count(p.stack, res) >= Math.min(capN, Math.max(1, t.want))) return null;
        if (!n.enabled || n.stock === 0) {
          const i = this.bestNode(st, res, t.want);
          if (i < 0) return null;
          t.key = String(i);
          n = st.nodes[i]!;
        }
        return this.ringSpot(st, n.pos, cp.nodes[n.type]!.range - 12 * U);
      }
      case "stock": {
        const s = st.sales;
        if (!s || !s.sells.some((r) => count(p.stack, r) > 0 && (s.shelf[r] ?? 0) < cp.sales.shelfCap)) return null;
        if (this.pol.holdShelf) {
          // Stock from the far side of the shelf, out of the clerk pad's reach, so nobody gets served.
          const dx = s.pos.x - s.register.x, dy = s.pos.y - s.register.y, L = Math.sqrt(dx * dx + dy * dy) || 1;
          const d = cp.sales.range - 12 * U;
          return { pos: this.nav.free({ x: Math.round(s.pos.x + (dx / L) * d), y: Math.round(s.pos.y + (dy / L) * d) }), r: 4 * U };
        }
        return { pos: this.shopSpot(st), r: 6 * U };
      }
      case "register": {
        const s = st.sales;
        if (!s || this.cashier(st)) return null;
        if (!s.queue.some((q) => (s.shelf[q.res] ?? 0) >= q.want) && this.since > 2 * TPS) return null;
        return { pos: this.shopSpot(st), r: 6 * U };
      }
      case "pile": {
        const s = st.sales;
        if (!s || s.pileN <= 0) return null;
        return { pos: s.pile, r: 14 * U };
      }
      case "pay": {
        const pad = st.pads.find((x) => x.id === t.key);
        const step = this.plan.steps.find((s) => s.pad === t.key);
        if (!pad || !step || this.stepDone(st, step) || !pad.visible || pad.locked) return null;
        if (pad.done) return null;
        const rem = this.remaining(st, pad, step);
        const payable = Object.entries(rem).some(([r]) => (cp.resources[r]?.cap === null ? st.currency > 0 : count(p.stack, r) > 0));
        if (!payable && Object.keys(rem).length > 0) return null;
        // just bought something here: step off the pad first (the sim takes no payment until then)
        if (p.padLeave && near(p.pos, pad.pos, cp.pads.range + 6 * U)) {
          const dx = p.pos.x - pad.pos.x, dy = p.pos.y - pad.pos.y, d = Math.hypot(dx, dy) || 1, k = (cp.pads.range + 20 * U) / d;
          const off = { x: Math.round(pad.pos.x + (d < U ? cp.pads.range + 20 * U : dx * k)), y: Math.round(pad.pos.y + (d < U ? 0 : dy * k)) };
          // the sim clears padLeave only off every pad: if that spot sits on a neighbour pad (the hire pad just used), take the nearest clear one
          const live = st.pads.filter((q) => !q.done && q.visible), clearR = cp.pads.bigRange + 8 * U;
          if (live.some((q) => near(off, q.pos, clearR))) {
            let best: Vec | null = null, bd = Infinity;
            for (let ring = 1; ring <= 4 && !best; ring++) for (let a = 0; a < 16; a++) {
              const c = { x: Math.round(p.pos.x + Math.cos((a * Math.PI) / 8) * ring * 20 * U), y: Math.round(p.pos.y + Math.sin((a * Math.PI) / 8) * ring * 20 * U) };
              if (live.some((q) => near(c, q.pos, clearR)) || !this.nav.reachable(p.pos, c)) continue;
              if (d2(c, pad.pos) < bd) { bd = d2(c, pad.pos); best = c; }
            }
            if (best) return { pos: best, r: 4 * U };
          }
          return { pos: off, r: 4 * U };
        }
        return { pos: pad.pos, r: 14 * U };
      }
      case "barrier": {
        const b = this.nextBarrier(st);
        if (!b) return null;
        const have = cp.resources[b.res]?.cap === null ? st.currency : count(p.stack, b.res);
        if (have <= 0) return null;
        return this.barrierSpot(st, b);
      }
      case "operate": case "deposit": {
        const cv = st.converters.find((c) => c.id === t.key);
        if (!cv) return null;
        const def = cp.converters[cv.type]!;
        if (t.kind === "operate" && (cv.inQ.length === 0 || cv.out >= def.outCap)) return null;
        if (t.kind === "deposit" && (!def.inputs.some((r) => count(p.stack, r) > 0) || cv.inQ.length >= def.inCap)) return null;
        if (t.kind === "deposit") return this.ringSpot(st, cv.pos, def.range - 10 * U);
        // Operating from the spot that also reaches the input hopper, so one stop does both.
        return { pos: this.convSpot(cv.pos, cv.operatorPos, def.range, cp.convParams.playerOperateRange), r: 1 * U };
      }
      case "depot": {
        const d = st.depot;
        if (!d || !p.stack.some((r) => cp.resources[r]?.category !== "currency")) return null;
        return { pos: depotDrop(d, cp), r: 6 * U };
      }
      case "fetch": {
        const cv = st.converters.find((c) => c.id === t.key);
        if (!cv) return null;
        const out = cp.converters[cv.type]!.output;
        if (cv.out <= 0 || count(p.stack, out) >= (cp.resources[out]?.cap ?? 6)) return null;
        return { pos: cv.pickupPos, r: 12 * U };
      }
      case "drop": {
        const d = st.drops.find((x) => String(x.id) === t.key);
        if (!d || count(p.stack, d.res) >= (cp.resources[d.res]?.cap ?? 6)) return null;
        return { pos: d.pos, r: 6 * U };
      }
      case "admit": {
        const g = cp.gate;
        if (!g || st.gateQueue.length === 0) return null;
        return { pos: { x: g.pos.x, y: g.pos.y + g.admitOffsetY }, r: g.admitRange - 20 * U };
      }
      case "fight": {
        // Base attackers first, then walkers already past the line, then hostiles hitting a wall.
        let best = null as Vec | null, bd = Infinity;
        for (const h of st.hostiles) {
          const rank = h.target === "base" ? 0 : h.target === "core" && !this.beyondLines(st, h.pos) ? 1 : h.target === "barrier" ? 2 : 3;
          const dd = rank * 1e14 + d2(h.pos, p.pos);
          if (dd < bd) { bd = dd; best = h.pos; }
        }
        if (!best) return null;
        if (near(p.pos, best, cp.player.attackRange - 8 * U)) return { pos: p.pos, r: 1 };
        const bh = st.hostiles.find((h) => h.pos === best)!;
        if (bh.target === "core") { const ip = this.intercept(st, best); if (ip) return { pos: ip, r: 6 * U }; }
        // Approach from the core side so a wall between us never blocks the swing.
        const dx = st.core.pos.x - best.x, dy = st.core.pos.y - best.y, L = Math.sqrt(dx * dx + dy * dy) || 1;
        const off = Math.min(30 * U, L);
        const spot = this.nav.free({ x: Math.round(best.x + (dx / L) * off), y: Math.round(best.y + (dy / L) * off) });
        return { pos: spot, r: 3 * U };
      }
      case "retreat": {
        if (!this.retreating || p.down !== undefined) return null;
        const bay = cp.player.mode === "medic" ? undefined : st.structures.find((x) => x.type === "struct.medical");
        if (bay) { const d = cp.structures[bay.type]!; return { pos: { x: bay.pos.x + d.healOffset.x, y: bay.pos.y + d.healOffset.y }, r: Math.max(4 * U, cp.guards.reviveRange - 8 * U) }; }
        if (cp.player.mode === "medic") {
          const m = st.residents.find((r) => r.status === "ok" && cp.roles[r.role]?.behavior === "medic");
          if (m) return { pos: m.pos, r: 30 * U };
        }
        // away from the nearest hostile, on the core side, at least 220 units clear
        let nh = null as Vec | null, nd = Infinity;
        for (const h of st.hostiles) { const dd = d2(h.pos, p.pos); if (dd < nd) { nd = dd; nh = h.pos; } }
        if (!nh) return { pos: p.pos, r: 1 };
        if (nd > (220 * U) * (220 * U)) return { pos: p.pos, r: 1 };
        const dx = p.pos.x - nh.x, dy = p.pos.y - nh.y, L = Math.sqrt(dx * dx + dy * dy) || 1;
        return { pos: this.nav.free({ x: Math.round(p.pos.x + (dx / L) * 260 * U), y: Math.round(p.pos.y + (dy / L) * 260 * U) }), r: 6 * U };
      }
      case "revive": {
        const g = st.residents.find((r) => String(r.id) === t.key && downLeft(cp, r) !== null);
        return g ? { pos: g.pos, r: cp.guards.reviveRange - 4 * U } : null;
      }
      case "lasso": return this.lassoTarget(st);
      case "dig": {
        const z = st.zones.find((q) => q.id === t.key && !q.cleared);
        if (!z) return null;
        // against the side of the rock nearest the bot that is open ground: clear of the nav grid's probe margin, inside digging reach
        const gap = cp.zones.blockMargin + 9 * U, r = z.rect, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
        const spots: Vec[] = [{ x: r.x - gap, y: cy }, { x: r.x + r.w + gap, y: cy }, { x: cx, y: r.y - gap }, { x: cx, y: r.y + r.h + gap }];
        let best: Vec | null = null, bd = Infinity;
        for (const sp of spots) {
          if (blockedAt(st, cp, sp.x, sp.y)) continue;
          const dd = d2(sp, p.pos);
          if (dd < bd) { bd = dd; best = sp; }
        }
        return best ? { pos: best, r: 3 * U } : null;
      }
      case "hunt": {
        const res = this.huntRes(st);
        if (!this.pol.hunt && (res === null || count(p.stack, res) >= Math.min(cp.resources[res]?.cap ?? 6, 4))) return null;
        if (this.pol.hunt && res !== null && count(p.stack, res) >= (cp.resources[res]?.cap ?? 6)) return null;
        let best: Vec | null = null, bd = Infinity, beast = false;
        for (const d of st.prey) {
          if (!d.alive) continue;
          const dd = d2(d.pos, p.pos);
          if (dd < bd) { bd = dd; best = d.pos; beast = cp.animals[st.preyZones[d.zone]!.animal]!.aggroRange > 0; }
        }
        if (!best) return null;
        // A dangerous animal is softened up from range: the player auto-fires at it inside rangedRange, so hold
        // there (it charges onto the swing) instead of walking into its bite.
        if (beast && cp.player.rangedRange > 0) {
          if (near(p.pos, best, cp.player.rangedRange - 8 * U)) return { pos: p.pos, r: 1 };
          return { pos: best, r: cp.player.rangedRange - 15 * U };
        }
        // Close enough for the auto-attack; stand still while the swing lands.
        if (near(p.pos, best, cp.player.attackRange - 10 * U)) return { pos: p.pos, r: 1 };
        return { pos: best, r: cp.player.attackRange - 14 * U };
      }
    }
  }

  /** Just on the core side of the section so the finished wall pushes us inward. */
  private barrierSpot(st: State, b: { a: Vec; b: Vec }): Target {
    const mid = { x: (b.a.x + b.b.x) / 2, y: (b.a.y + b.b.y) / 2 };
    const dx = st.core.pos.x - mid.x, dy = st.core.pos.y - mid.y, L = Math.sqrt(dx * dx + dy * dy) || 1;
    return { pos: { x: Math.round(mid.x + (dx / L) * 10 * U), y: Math.round(mid.y + (dy / L) * 10 * U) }, r: 5 * U };
  }

  private shopSpot(st: State): Vec {
    const s = st.sales!;
    const dx = s.register.x - s.pos.x, dy = s.register.y - s.pos.y, L = Math.sqrt(dx * dx + dy * dy) || 1;
    // Between the shelf and the register: inside the shelf range and the register range.
    const t = Math.max(L - this.cp.sales.registerRange + 10 * U, Math.min(L, this.cp.sales.range - 14 * U));
    return { x: Math.round(s.pos.x + (dx / L) * t), y: Math.round(s.pos.y + (dy / L) * t) };
  }

  private convSpot(pos: Vec, op: Vec, range: number, opRange: number): Vec {
    const dx = op.x - pos.x, dy = op.y - pos.y, L = Math.sqrt(dx * dx + dy * dy) || 1;
    const lo = L - opRange, hi = range;
    if (lo >= hi) return op;
    const t = (lo + hi) / 2;
    return { x: Math.round(pos.x + (dx / L) * t), y: Math.round(pos.y + (dy / L) * t) };
  }

  /** A standing point within r of center, on the side nearest the player, clear of walls and unwanted pads. */
  private ringSpot(st: State, center: Vec, r: number): Target {
    const p = st.player.pos;
    if (near(p, center, r) && !this.inAvoid(st, p)) return { pos: p, r: r };
    let best: Vec | null = null, bd = Infinity;
    for (const [cx, cy] of DIRS) {
      const q = { x: Math.round(center.x + (cx * r) / 1000), y: Math.round(center.y + (cy * r) / 1000) };
      if (this.nav.isBlocked(q) || this.inAvoid(st, q)) continue;
      const dd = d2(q, p);
      if (dd < bd) { bd = dd; best = q; }
    }
    return { pos: best ?? center, r: 6 * U };
  }

  private avoidCircles(st: State): Circle[] {
    const want = this.current.kind === "pay" ? this.current.key : null;
    const out: Circle[] = [];
    for (const pad of st.pads) {
      if (pad.done || !pad.visible || pad.id === want) continue;
      const e = this.cp.entityById[pad.id] as { big?: boolean } | undefined;
      const r = (e?.big ? this.cp.pads.bigRange : this.cp.pads.range) + 8 * U;
      out.push({ x: pad.pos.x, y: pad.pos.y, r });
    }
    return out;
  }

  private inAvoid(st: State, q: Vec): boolean {
    for (const c of this.avoidCircles(st)) if (near(q, { x: c.x, y: c.y }, c.r)) return true;
    return false;
  }

  // ---------- lasso ----------

  private startLasso(st: State): void {
    const p = st.player.pos;
    const best = this.pickCapture(st, p, null);
    if (!best) { this.lasso = null; return; }
    this.lasso = { capture: best.id, loop: this.loopAround(best.pos), idx: -1, phase: "loop", flip: 0 };
  }

  /**
   * The next captive to loop: pods on a freeze timer first, most urgent that can still be reached in
   * time, else the nearest. `within` limits the search (chaining another captive onto a tow).
   */
  /** rescue_all with `decoys` (story level 2): the empty old pods must come home too. */
  private decoysCount(): boolean {
    return (this.cp.manifest.objectives ?? []).some((o) => o.kind === "rescue_all" && Number(o.params?.["decoys"] ?? 0) > 0);
  }

  private pickCapture(st: State, from: Vec, within: number | null): State["captures"][number] | null {
    let best: State["captures"][number] | null = null, bs = Infinity;
    const sp = this.speed(st);
    for (const c of st.captures) {
      if (c.state !== "idle" || (c.decoy && !this.decoysCount()) || !this.nav.reachable(from, c.pos)) continue;
      const dd = Math.sqrt(d2(c.pos, from));
      if (within !== null && dd > within) continue;
      const trip = (dd + Math.sqrt(d2(c.pos, st.core.pos))) / sp + 6 * TPS;
      let sc = dd;
      if (c.freezeTicks > 0) sc = c.freezeTicks > trip ? c.freezeTicks * sp * 0.25 - 1e9 : dd + 1e7;
      if (sc < bs) { bs = sc; best = c; }
    }
    return best;
  }

  private loopAround(c: Vec): Vec[] {
    for (const R of [40, 34, 28, 24]) {
      const pts = DIRS.map(([x, y]) => ({ x: Math.round(c.x + (x * R * U) / 1000), y: Math.round(c.y + (y * R * U) / 1000) }));
      if (pts.every((q) => !this.nav.isBlocked(q))) return pts;
    }
    const R = 24;
    const cand = DIRS.map(([x, y]) => this.nav.free({ x: Math.round(c.x + (x * R * U) / 1000), y: Math.round(c.y + (y * R * U) / 1000) }));
    // Keep a point only if it is free and walkable from the previous kept one, so the loop never jumps a wall.
    const keep: Vec[] = [];
    for (const q of cand) {
      if (this.nav.isBlocked(q)) continue;
      const prev = keep[keep.length - 1];
      if (prev && !this.nav.los(prev, q, [])) continue;
      keep.push(q);
    }
    while (keep.length >= 3 && !this.nav.los(keep[keep.length - 1]!, keep[0]!, [])) keep.pop();
    return keep.length >= 3 ? keep : cand;
  }

  private lassoTarget(st: State): Target | null {
    const p = st.player;
    const L = this.lasso;
    if (!L) {
      if (p.tow.length === 0) return null;
      this.lasso = { capture: -1, loop: [], idx: 0, phase: "return", flip: 0 };
      return this.lassoTarget(st);
    }
    if (L.phase === "loop") {
      const cap = st.captures.find((c) => c.id === L.capture);
      if (!cap || cap.state !== "idle") {
        // Captured (or gone): grab another nearby one if the chain has room, else head home.
        // Keep chaining while the chain has room: nearby captives always, farther ones until the tow target.
        const urgent = st.captures.some((c) => c.state === "towed" && c.freezeTicks > 0 && c.freezeTicks < 20 * TPS);
        const reach = p.tow.length < this.pol.towWant ? 420 * U : 260 * U;
        const more = urgent ? null : this.pickCapture(st, p.pos, reach);
        if (more && p.tow.length < this.cp.lasso.maxTowed && p.tow.length > 0) {
          this.lasso = { capture: more.id, loop: this.loopAround(more.pos), idx: -1, phase: "loop", flip: 0 };
          return this.lassoTarget(st);
        }
        if (p.tow.length === 0) { this.lasso = null; return null; }
        L.phase = "return";
        return this.lassoTarget(st);
      }
      // picked up by hand (manifest pickup): stop about the kneel distance away (inside the sim range, 15; the bot stops within r of the target, so r must be under 15). No loop
      if (cap.pickup) return { pos: cap.pos, r: 13 * U };
      if (L.idx < 0) {
        // Not outside yet or not at the loop: walk to the nearest loop point first.
        let bi = 0, bd = Infinity;
        L.loop.forEach((q, i) => { const dd = d2(q, p.pos); if (dd < bd) { bd = dd; bi = i; } });
        const q = L.loop[bi]!;
        if (near(p.pos, q, 8 * U) && outsidePerimeter(st, this.cp, p.pos)) {
          L.loop = [...L.loop.slice(bi), ...L.loop.slice(0, bi), ...L.loop.slice(bi, bi + 3)];
          L.idx = 1;
        }
        return { pos: q, r: 4 * U };
      }
      if (L.idx >= L.loop.length) {
        // Loop walked but no capture: try again from where we stand.
        L.idx = -1;
        L.loop = this.loopAround(cap.pos);
        return this.lassoTarget(st);
      }
      const q = L.loop[L.idx]!;
      if (near(p.pos, q, 7 * U)) L.idx++;
      return { pos: q, r: 2 * U };
    }
    // Return: pull the chain through the safe radius until every captive is releasing.
    if (p.tow.length === 0) { this.lasso = null; return null; }
    const core = st.core.pos;
    const side = L.flip % 2 === 0 ? 1 : -1;
    const dx = core.x - p.pos.x, dy = core.y - p.pos.y, Ld = Math.sqrt(dx * dx + dy * dy) || 1;
    const insideR = near(p.pos, core, 70 * U);
    let tgt: Vec;
    if (!insideR) tgt = { x: core.x - Math.round((dx / Ld) * 40 * U), y: core.y - Math.round((dy / Ld) * 40 * U) };
    else tgt = { x: core.x + side * 60 * U, y: core.y + Math.round((dy / Ld) * 50 * U) };
    if (insideR && near(p.pos, tgt, 10 * U)) L.flip++;
    return { pos: this.nav.free(tgt), r: 6 * U };
  }

  // ---------- steering ----------

  /** Last target and waypoint, for debugging and stall reports. */
  debug: { target: Target | null; waypoint: Vec | null } = { target: null, waypoint: null };

  private steer(st: State, tgt: Target | null): { dx: number; dy: number } {
    const p = st.player.pos;
    this.debug.target = tgt;
    const moved = d2(p, this.lastPos) > 0;
    this.lastPos = { ...p };
    if (!tgt || near(p, tgt.pos, tgt.r)) {
      this.stuck = 0;
      return this.emit({ dx: 0, dy: 0 });
    }
    if (!moved && (this.lastInput.dx !== 0 || this.lastInput.dy !== 0)) this.stuck++; else this.stuck = 0;
    const w = this.nav.waypoint(p, tgt.pos, this.avoidCircles(st));
    this.debug.waypoint = w;
    const dx = w.x - p.x, dy = w.y - p.y;
    const L = Math.sqrt(dx * dx + dy * dy);
    if (L === 0) return this.emit({ dx: 0, dy: 0 });
    const sp = this.speed(st);
    let ux = (dx / L) * FP, uy = (dy / L) * FP;
    if (L < sp) { ux = (dx / sp) * FP; uy = (dy / sp) * FP; }
    // Route wander: a slowly changing perpendicular push.
    const noise = this.prof.routeNoise;
    if (noise > 0) {
      if (st.tick >= this.wanderTick) { this.wander = (this.rand() * 2 - 1) * noise; this.wanderTick = st.tick + 8 + Math.floor(this.rand() * 16); }
      const k = L < 30 * U ? this.wander * (L / (30 * U)) : this.wander;
      const px = -uy, py = ux;
      ux += px * k; uy += py * k;
    }
    if (this.stuck > 6) {
      // Wedged against something: sidestep perpendicular for a moment.
      const side = (Math.floor(st.tick / 20) % 2 === 0 ? 1 : -1);
      const ox = ux;
      ux = -uy * side; uy = ox * side;
    }
    return this.emit({ dx: Math.round(ux), dy: Math.round(uy) });
  }

  /** Input timing noise: occasionally the previous input is held a few ticks longer. */
  private emit(inp: { dx: number; dy: number }): { dx: number; dy: number } {
    const n = this.prof.routeNoise;
    if (this.holdLeft > 0) { this.holdLeft--; return this.lastInput; }
    if (n > 0 && this.rand() < n * 0.08) this.holdLeft = 1 + Math.floor(this.rand() * (2 + n * 4));
    this.lastInput = inp;
    return inp;
  }
}

/** Sixteen unit directions in thousandths, so no trig runs in the bot. */
const DIRS: readonly (readonly [number, number])[] = [
  [1000, 0], [924, 383], [707, 707], [383, 924], [0, 1000], [-383, 924], [-707, 707], [-924, 383],
  [-1000, 0], [-924, -383], [-707, -707], [-383, -924], [0, -1000], [383, -924], [707, -707], [924, -383],
];
