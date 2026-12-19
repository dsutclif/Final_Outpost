import { describe, expect, it } from "vitest";
import { createSim } from "../src/index.js";
import { LEVEL_1, at } from "./helpers.js";

// A fuel crate is used up: the default node def holds 3 fuel cells and never regrows (outpost-ops#379).
describe("fuel crate", () => {
  it("gives exactly 3 cells with the default node def, then stays at 0", () => {
    const m = structuredClone(LEVEL_1) as unknown as { entities: Record<string, unknown>[] };
    m.entities = m.entities.filter((e) => e.type !== "node.fuel_deposit");
    m.entities.push({ type: "node.fuel_deposit", id: "crate_test", at: [60, 60] });
    const sim = createSim({ ...(LEVEL_1 as Record<string, unknown>), entities: m.entities });
    const st = sim.state, i = st.nodes.findIndex((n) => n.id === "crate_test");
    expect(st.nodes[i]!.stock).toBe(3);
    st.player.pos = at(60, 60);
    let got = 0;
    for (let t = 0; t < 30 * 60; t++) {
      for (const ev of sim.step({ dx: 0, dy: 0 })) if (ev.t === "gathered" && ev.node === i) got++;
      if (st.player.stack.length >= 6) st.player.stack.length = 0;
    }
    expect(got).toBe(3);
    expect(st.nodes[i]!.stock).toBe(0);
  });
});
