import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSim, seedRng, type State } from "@fo/sim";
import { content } from "@fo/content";
import { Brain, DEFEND_FIT, defendInput, onlyProfile, planBot, predictRho } from "../src/index.js";
import { ADMIT_REPLACEMENT } from "../src/brain.js";

// S6 (outpost-ops#521), traits bit 16 (guards die, one settler per death). Before the fix, on Level 10 with an arrivals gate, the guards-only bot lost
// 25 guards over 5 seeds and admitted 7 of their settlers: admit scored 62 and lost to any fight (66 with a hostile on the map), and the guard hire step
// stayed done once the plan's count was hired, so even admitted or walk-up settlers were never trained (guard hires = the plan's repeat in every run).
// Fixture: tuned Level 10 (6 colonists, housing 8, repeatable guard pad "train", no gate); the gate is added here as tools/guard-death-smoke.ts adds it.
const level = (gate: boolean) => {
  const m = JSON.parse(readFileSync(new URL("./fixtures/goal-first-L10.json", import.meta.url), "utf8"));
  if (gate) m.entities.push({ type: "struct.gate", id: "gate", at: [600, 1100], arrivals: { every: 9999, total: 1 } });
  return m;
};
const withTraits = <T>(traits: number, fn: () => T): T => {
  const was = content.defaults["combat.traits"];
  content.defaults["combat.traits"] = traits;
  try { return fn(); } finally { content.defaults["combat.traits"] = was; }
};
/** A brain on the gated level once its scheduled settler stands in the gate queue. */
const queued = () => {
  const m = level(true), sim = createSim(m, { content });
  for (let i = 0; i < 900 && sim.state.gateQueue.length === 0; i++) sim.step({ dx: 0, dy: 0 } as never);
  expect(sim.state.gateQueue.length).toBeGreaterThan(0);
  return { sim, st: sim.state as State, brain: new Brain(sim.compiled, planBot(m), onlyProfile("guards"), seedRng(1), content) };
};
const admitScore = (brain: Brain, st: State): number | undefined => brain.score(st).find((t) => t.kind === "admit")?.score;

describe("S6 bots under guard death (traits bit 16)", () => {
  it("admits a waiting settler over a far-off fight when a slot is free and a guard hire is open (gated death settlers sat in the queue)", () => {
    withTraits(31, () => { const { st, brain } = queued(); expect(admitScore(brain, st)).toBe(ADMIT_REPLACEMENT); expect(ADMIT_REPLACEMENT).toBeGreaterThan(70); expect(ADMIT_REPLACEMENT).toBeLessThan(85); });
    withTraits(15, () => { const { st, brain } = queued(); expect(admitScore(brain, st)).toBe(62); });
  });

  it("never walks to the gate with no free housing slot under bit 16 (exp-guards: the stock bot kept walking there); bit off keeps the old trip", () => {
    for (const [traits, want] of [[31, undefined], [15, 62]] as const) withTraits(traits, () => {
      const { sim, st, brain } = queued();
      (sim.compiled.housing as { base: number }).base = st.residents.filter((r) => r.status === "ok").length; // full
      expect(admitScore(brain, st)).toBe(want);
    });
  });

  it("a guard death reopens the hire step so the bot rehires (the step stayed done at the plan's count)", () => {
    for (const [traits, reopened] of [[31, true], [15, false]] as const) withTraits(traits, () => {
      const m = level(false), sim = createSim(m, { content }), plan = planBot(m);
      const brain = new Brain(sim.compiled, plan, onlyProfile("guards"), seedRng(1), content);
      const step = plan.steps.find((s) => s.pad === "train")!;
      for (let i = 0; i < step.repeat; i++) brain.noteEvent({ t: "hired", pad: "train", resident: 100 + i, role: "role.defender" });
      expect(brain.stepDone(sim.state, step)).toBe(true);
      brain.noteEvent({ t: "guard_died", resident: 100, at: { x: 0, y: 0 } });
      expect(brain.stepDone(sim.state, step)).toBe(!reopened);
    });
  });

  it("defendModel: bit 16 off gives exactly the old fight model; bit 16 on loses guards for good, refills after the lag and prices on the shared count", () => {
    const m = level(false);
    const base = defendInput(m, content);
    const opts = { fight: true, dt: 0.5, strategy: "guards_first" as const };
    // bit off: the new fields change nothing
    const off = { ...base, traits: 15 };
    const stripped = { ...off, guardHp: undefined, gated: undefined, defenceGrowthPm: undefined, coinRate: undefined };
    expect(predictRho(off, DEFEND_FIT, 1, opts)).toEqual(predictRho(stripped, DEFEND_FIT, 1, opts));
    // bit on: a quick refill fields more defence than one that never comes; flat prices buy more than the 1.15 rise
    const on = { ...base, traits: 31 };
    const fast = predictRho(on, DEFEND_FIT, 1, { ...opts, replaceLag: 0, postLag: 0 }), never = predictRho(on, DEFEND_FIT, 1, { ...opts, replaceLag: 1e9 });
    expect(fast.hpDealt).toBeGreaterThan(never.hpDealt);
    const flat = predictRho({ ...on, defenceGrowthPm: 1000 }, DEFEND_FIT, 1, opts), rise = predictRho(on, DEFEND_FIT, 1, opts);
    expect(flat.hpDealt).toBeGreaterThanOrEqual(rise.hpDealt);
    // and it is not the old model: the bit changes the result
    expect(predictRho(on, DEFEND_FIT, 1, opts)).not.toEqual(predictRho(off, DEFEND_FIT, 1, opts));
  });
});
