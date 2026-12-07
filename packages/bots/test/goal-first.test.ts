import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROFILES, playBot } from "../src/index.js";
import { TPS } from "@fo/sim";
import { content } from "@fo/content";

// Defend Phase 1 (outpost-ops#273): a judgment bot (the mode stand-ins weak / average / human) used its chosen defence strategy to skip the
// goal path, as only the fixed-strategy probes should. On Level 10 (goal: a turret at Lv3; price rise 1.15 on every defence purchase) the
// Cadet stand-in bought every tower and Lv2 first; the Lv3 then cost 188 salvage (9x its base 20) after the last wave's drops, and the run
// timed out with every wave cleared and the base standing (fixture: tuned Level 10 at dial 0.25, Cadet sizes; seeds 1-3 all lost that way).
const m = JSON.parse(readFileSync(new URL("./fixtures/goal-first-L10.json", import.meta.url), "utf8"));
// rule 1b (stand-ins buy no guards on a turret goal): the fixture waves are cut to 30% so the goal-path check still isolates buy order, not the old guard-first sizing
for (const w of m.waves as { counts: Record<string, number> }[]) for (const k of Object.keys(w.counts)) w.counts[k] = Math.max(1, Math.round(w.counts[k]! * 0.3));
const last = Math.max(...(m.waves as { t?: number }[]).map((w) => Number(w.t ?? 0)));

describe("goal path first for judgment bots", () => {
  it("the Cadet stand-in reaches the Lv3 turret goal on tuned Level 10 (dial 0.25, seed 2)", () => {
    const y = playBot(m, PROFILES["weak"]!, 2, { maxTicks: Math.round((last + 300) * TPS) });
    expect(y.defend?.goalUnmet).toBe(false);
    expect(y.won).toBe(true);
    // the goal comes before the last wave, not after the drops run out
    expect(y.goalTicks / TPS).toBeLessThan(last);
  }, 120_000);

  // A survive goal has no goal pad: the plan marks every tower as the goal path (its anchor). Putting those first starved the guards on tuned
  // Level 21 (waves_survived, dial 0.386, Cadet sizes): seed 2 met the warlord with 1 guard. Only purchase goals jump the strategy's order.
  it("on a survive goal the Cadet stand-in still fields 2+ guards at the warlord (tuned Level 21, seed 2)", () => {
    const m21 = JSON.parse(readFileSync(new URL("./fixtures/goal-first-L21.json", import.meta.url), "utf8"));
    const last21 = Math.max(...(m21.waves as { t?: number }[]).map((w) => Number(w.t ?? 0)));
    // pins the buy order, not the death rule: this fixture was tuned with downed, healable guards (combat.traits 15). Under bit 16 (guards die outright, 31) its
    // guards die in the early waves and Level 21 has no arrivals gate, so none reach the warlord (checked: traits 15 gives 2 at the warlord, 0 died; 31 gives 0, 2 died).
    const traits = content.defaults["combat.traits"] ?? 15;
    content.defaults["combat.traits"] = 15;
    try {
      const y = playBot(m21, { ...PROFILES["weak"]!, counterTarget: 3 }, 2, { maxTicks: Math.round((last21 + 300) * TPS) });
      expect(y.defend?.guardsAtWarlord).toBeGreaterThanOrEqual(2);
    } finally { content.defaults["combat.traits"] = traits; }
  }, 120_000);

  // Rule 1b (stand-ins only): guards only up to the boss goal (none on a turret goal), counters first while short.
  it("a stand-in buys a tower before a third guard on a raider wave (tuned Level 10, Pilot stand-in)", () => {
    let tower = -1, thirdGuard = -1;
    playBot(m, PROFILES["average"]!, 2, { maxTicks: Math.round((last + 300) * TPS), onTick: (st, brain) => {
      if (tower < 0 && st.pads.some((p) => p.done && p.id.startsWith("tower_"))) tower = st.tick;
      if (thirdGuard < 0 && (brain.hiresByPad["train"] ?? 0) >= 3) thirdGuard = st.tick;
    } });
    expect(tower).toBeGreaterThanOrEqual(0);
    expect(thirdGuard < 0 || tower < thirdGuard).toBe(true);
  }, 120_000);
});
