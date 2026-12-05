// The skill ladder. Every bot shares the planner and the controller; they differ only in
// human-like imprecision (Isaksen & Nealen 2015): reaction delay, input timing noise, route
// wander and priority mistakes, plus whether they notice a second demand while busy.

export interface BotProfile {
  name: string;
  /** Ticks between deciding on a new task and acting on it. */
  reactionTicks: number;
  /** Route wander: the perpendicular share of each step (0 = straight lines). Also scales input timing noise. */
  routeNoise: number;
  /** Probability that a decision takes the second-best task instead of the best. */
  priorityErr: number;
  /** True: re-checks every demand while busy. False: only looks up when the current task ends or times out. */
  multitask: boolean;
  /** Per-attempt shrink of all noise terms: noise × (1 − learn)^attempt. */
  learn: number;
  /** Ticks between re-evaluations of the task list. */
  evalTicks: number;
  /** Sees only the screen around the hero and the HUD (src/view.ts) instead of the whole State. */
  view?: boolean;
  /**
   * Opt-in fixed defence strategy (defend redesign S0): a buy order over the same pads. Absent = today's mixed order, so the
   * ladder's results are unchanged. turrets_first: first guards, towers, more guards, barracks Lv2 ("drones");
   * guards_first: all guards, towers, drones; drones_first: first guards, drones as early as affordable, guards, towers.
   */
  strategy?: Strategy;
  /** Counter gate (outpost-ops#273): with a strategy, buy ONLY this defence class (no other tower/guard/drone purchases). */
  only?: "turrets" | "guards" | "drones" | "none";
  /** Commander policy (structural counter tests, bot-only): "worker" never fights; "surge" fights only while an attacker is past the defence line or a guard is down. Absent = fights whenever a hostile is out (today). */
  commander?: "worker" | "surge";
  /** Drop-one test (outpost-ops#273): buy everything EXCEPT this defence class (tower pads, guard hires or the drone barracks). */
  without?: "turrets" | "guards" | "drones";
  /** Reads the incoming wave and buys its counter first (mites: drones, raiders: towers, armoured warlords: guards); the defend tuner's full bot (outpost-ops#273). */
  counterAware?: boolean;
  /**
   * Defend S3 (outpost-ops#273): 0..1 quality of the bot's defence choices (strategy, site, coins on towers; carry hook for S6). At each decision point it
   * picks argmax(model margin + noise, sigma 0.5(1-j)) over a horizon of 1+round(2j) waves, from its own seeded noise. Absent (a fixed `strategy`
   * profile, hand-built profiles) = today's behaviour. Every ladder rung has one; none keeps a fixed order.
   */
  judgment?: number;
  /**
   * Stand-in bot rule 1b (docs/process/DEFEND-LEVEL-RULES.md, outpost-ops): a player who reads the goal card and the new-wave warning. Buys guards only up to
   * what the card needs, then puts every counter (towers, and the drone bay once mites have been seen) ahead of every other defence buy until it owns all the
   * level's tower pads minus this many purchases (weak 2, average 1, human 0). Only on defend levels (not the story levels); absent = off.
   */
  standInLag?: number;
  /** Stand-in counter target (rule 1b): the counters the ladder counter bot owned at wave arrival at S_sep; the stand-in wants max(1, this - lag) towers. Absent = all tower pads minus lag. */
  counterTarget?: number;
}

export type Strategy = "turrets_first" | "guards_first" | "drones_first";
export const STRATEGIES: readonly Strategy[] = ["turrets_first", "guards_first", "drones_first"];

/** The good bot locked to one strategy: what the generator's breaking-volume probe and `strategyGap` play. */
export const strategyProfile = (s: Strategy): BotProfile => { const { judgment: _j, ...rest } = LADDER[0]!; return { ...rest, name: `good:${s}`, strategy: s }; };

/** The same bot buying only one defence class: tower pads only, guard hires only, or the drone barracks only. */
/** The commander alone: buys no defence at all. */
export const commanderOnlyProfile = (): BotProfile => ({ ...strategyProfile("turrets_first"), name: "good:commander-only", only: "none" });

export const onlyProfile = (o: "turrets" | "guards" | "drones"): BotProfile => ({ ...strategyProfile(o === "turrets" ? "turrets_first" : o === "guards" ? "guards_first" : "drones_first"), name: `good:only-${o}`, only: o });

/** The full planner bot with one defence class removed (drop-one test). */
export const withoutProfile = (o: "turrets" | "guards" | "drones"): BotProfile => ({ ...FULL_BOT, name: `good:without-${o}`, without: o });

/** The full planner bot the defend tuner plays: the good bot, counter-aware. */
export const FULL_BOT: BotProfile = { name: "good:full", reactionTicks: 3, routeNoise: 0, priorityErr: 0, multitask: true, learn: 0.3, evalTicks: 4, judgment: 1, counterAware: true };

export const LADDER: readonly BotProfile[] = [
  { name: "good", reactionTicks: 3, routeNoise: 0, priorityErr: 0, multitask: true, learn: 0.3, evalTicks: 4, judgment: 1 },
  { name: "average", reactionTicks: 10, routeNoise: 0.2, priorityErr: 0.06, multitask: true, learn: 0.3, evalTicks: 6, judgment: 0.8, standInLag: 1 },
  { name: "weak", reactionTicks: 20, routeNoise: 0.4, priorityErr: 0.15, multitask: false, learn: 0.3, evalTicks: 8, judgment: 0.6, standInLag: 2 },
  { name: "novice", reactionTicks: 40, routeNoise: 0.6, priorityErr: 0.28, multitask: false, learn: 0.3, evalTicks: 12, judgment: 0.4 },
  { name: "floor", reactionTicks: 70, routeNoise: 0.8, priorityErr: 0.42, multitask: false, learn: 0.3, evalTicks: 16, judgment: 0.2 },
];

/**
 * The human-view bot (BACKLOG-R4 Batch 2): plays like a careful person, not a rung of the ladder.
 * Half a second to react, a little wander and misjudgement, and it perceives only what a player can
 * (src/view.ts). Star challenges must be earned by this bot, not by the omniscient good bot.
 */
export const HUMAN: BotProfile = { name: "human", reactionTicks: 15, routeNoise: 0.15, priorityErr: 0.05, multitask: true, learn: 0.3, evalTicks: 6, view: true, judgment: 0.85, standInLag: 0 };

export const PROFILES: Readonly<Record<string, BotProfile>> = Object.fromEntries([...LADDER, HUMAN].map((p) => [p.name, p]));

/** The profile after `attempt` previous tries: every noise term shrinks by the learn factor. */
export function withLearning(p: BotProfile, attempt: number): BotProfile {
  if (attempt <= 0 || p.learn <= 0) return p;
  const k = Math.pow(1 - p.learn, attempt);
  return {
    ...p,
    reactionTicks: Math.max(1, Math.round(p.reactionTicks * k)),
    routeNoise: p.routeNoise * k,
    priorityErr: p.priorityErr * k,
  };
}
