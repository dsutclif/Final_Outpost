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
});
