import { describe, expect, it } from "vitest";
import { createSim, type HostileState, type SimEvent } from "../src/index.js";
import { hitHostile, landed } from "../src/systems/combat.js";
import { LEVEL_4 } from "./helpers.js";

// Defend armour rule (traits bit 4): hostile.raider_humanoid has guardArmour 2, so a guard's 3-damage hit lands exactly 1.
// With the flag off nothing changes, and no clink event is emitted.

const make = (traits: number) => {
  const sim = createSim({ ...(LEVEL_4 as Record<string, unknown>), id: "guard-armour-test", waves: [{ t: 9999, counts: { "hostile.swarmling": 1 } }] });
  (sim.compiled.defense as { traits: number }).traits = traits;
  const h = { id: 9001, type: "hostile.raider_humanoid", hp: 4, pos: { x: 0, y: 0 }, side: "n" } as unknown as HostileState;
  sim.state.hostiles.push(h);
  return { sim, h };
};

describe("guardArmour (traits bit 4)", () => {
  it("flag on: a guard hit of 3 lands 1 on a raider; other attackers are untouched", () => {
    const { sim } = make(4);
    expect(landed(sim.compiled, "hostile.raider_humanoid", 3, "resident")).toBe(1);
    expect(landed(sim.compiled, "hostile.raider_humanoid", 3, "structure")).toBe(3);
    expect(landed(sim.compiled, "hostile.raider_humanoid", 3, "player")).toBe(3);
  });
  it("flag off: a guard hit still lands 3", () => {
    const { sim } = make(0);
    expect(landed(sim.compiled, "hostile.raider_humanoid", 3, "resident")).toBe(3);
  });
  it("flag on: guard hit emits clink; flag off and other attackers do not", () => {
    for (const [traits, by, want] of [[4, "resident", true], [0, "resident", false], [4, "structure", false]] as const) {
      const { sim, h } = make(traits);
      const out: SimEvent[] = [];
      hitHostile(sim.state, sim.compiled, h, 3, by, out);
      const ev = out.find((e) => e.t === "hit") as { clink?: boolean } | undefined;
      expect(ev?.clink === true).toBe(want);
      if (!want) expect(ev && "clink" in ev).toBe(false);
    }
  });
  it("flag on: the raider takes 1 hp per guard hit", () => {
    const { sim, h } = make(4);
    hitHostile(sim.state, sim.compiled, h, 3, "resident", []);
    expect(h.hp).toBe(3);
  });
});
