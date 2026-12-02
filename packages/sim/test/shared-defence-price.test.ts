import { describe, expect, it } from "vitest";
import { createSim, padCost } from "../src/index.js";
import { LEVEL_4 } from "./helpers.js";

// outpost-ops#273: towers, guard hires and the drone barracks climb on one shared defenceBought count.
describe("shared defence price rise", () => {
  it("a defence buy raises the drone barracks and tower prices alike; the drone buy does not count as automation", () => {
    const sim = createSim({ ...(LEVEL_4 as Record<string, any>), params: { ...(LEVEL_4 as any).params, "pads.defenceGrowth": 1.15 } });
    const cp = sim.compiled, st = sim.state;
    const tower: any = { type: "pad.build", build: "struct.ranged_defense", cost: { "res.salvage": 10 } };
    const drone: any = { type: "pad.build", build: "struct.barracks.t2", cost: { "res.salvage": 40 } };
    expect(padCost(st, cp, drone)["res.salvage"]).toBe(40);
    st.defenceBought = 1;
    expect(padCost(st, cp, drone)["res.salvage"]).toBe(46);
    expect(padCost(st, cp, tower)["res.salvage"]).toBe(12);
    st.automation = 3;
    expect(padCost(st, cp, drone)["res.salvage"]).toBe(46); // the automation tax no longer applies to it
  });
  // Defend Phase 1 (Level 10): growth exactly 1 used to drop defence pads onto the 1.2 automation tax (a level-3 turret at 52, not 20, after nine hires).
  it("pads.defenceGrowth 1 is flat: tower levels and guard hires never take the automation tax", () => {
    const sim = createSim({ ...(LEVEL_4 as Record<string, any>), params: { ...(LEVEL_4 as any).params, "pads.defenceGrowth": 1 } });
    const cp = sim.compiled, st = sim.state;
    const level3: any = { type: "pad.build", build: "struct.ranged_defense.t3", cost: { "res.salvage": 20 } };
    const role = Object.keys(cp.roles).find((r) => cp.roles[r]!.behavior === "guard")!;
    const guard: any = { type: "pad.hire", role: { role }, cost: { "res.salvage": 3 } };
    const worker: any = { type: "pad.hire", role: { role: "role.supplier" }, cost: { "res.salvage": 3 } };
    st.automation = 9; st.defenceBought = 16;
    expect(padCost(st, cp, level3)["res.salvage"]).toBe(20);
    expect(padCost(st, cp, guard)["res.salvage"]).toBe(3);
    expect(padCost(st, cp, worker)["res.salvage"]).toBeGreaterThan(3); // workers still pay the automation tax
  });
});
