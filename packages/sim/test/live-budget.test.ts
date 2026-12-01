import { describe, expect, it } from "vitest";
import { TPS, createSim } from "../src/index.js";
import { LIVE_HOSTILE_BUDGET } from "../src/systems/defense.js";
import { LEVEL_4, idle } from "./helpers.js";

// outpost-ops#273: spawns wait in a queue while LIVE_HOSTILE_BUDGET hostiles are alive; the wave still counts in full.
describe("live hostile budget", () => {
  it("never has more than the budget alive, and the rest of the wave is still queued", () => {
    const n = LIVE_HOSTILE_BUDGET * 2;
    const sim = createSim({ ...(LEVEL_4 as Record<string, any>), id: "budget", waves: [{ t: 1, counts: { "hostile.creature": n }, gap: 0.05 }] });
    let peak = 0;
    for (let i = 0; i < 20 * TPS; i++) { idle(sim, 1); peak = Math.max(peak, sim.state.hostiles.length); }
    expect(peak).toBeLessThanOrEqual(LIVE_HOSTILE_BUDGET);
    expect(sim.state.hostiles.length + sim.state.waves.pending.length).toBeGreaterThan(LIVE_HOSTILE_BUDGET);
  });
});
