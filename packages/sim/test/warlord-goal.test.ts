import { describe, expect, it } from "vitest";
import { createSim, type HostileState, type SimEvent } from "../src/index.js";
import { hitHostile } from "../src/systems/combat.js";
import { stepStats } from "../src/systems/stats.js";
import { stepObjectives } from "../src/systems/objectives.js";
import { LEVEL_4 } from "./helpers.js";

// Defend Phase 2 (Doug's call 7): "Defeat the warlord" is the main goal on warlord levels (the existing boss kind). The warlord
// (hostile.boss_armoured, plating 9 since content 0.24.0) is not flagged boss, so it keeps no boss behaviour; its kill still counts toward the boss goal.

const WARLORD = "hostile.boss_armoured";
const level = (waveCounts: Record<string, number>) => ({
  ...(LEVEL_4 as Record<string, unknown>), id: "warlord-goal-test",
  goal: { type: "boss", n: 1 },
  objectives: [{ id: "main", kind: "boss", params: { n: 1 } }, { id: "hull", kind: "hp_floor", params: { pct: 10 } }, { id: "safe", kind: "gate_held", params: {} }],
  waves: [{ t: 9999, counts: waveCounts }],
});

function kill(type: string) {
  const sim = createSim(level({ [WARLORD]: 1, "hostile.raider_humanoid": 1 }));
  const h = { id: 9001, type, hp: 3, pos: { x: 0, y: 0 }, side: "n" } as unknown as HostileState;
  sim.state.hostiles.push(h);
  const out: SimEvent[] = [];
  // A guard's hit big enough to kill after everything that trims it: plating (guards pierce it under combat.traits bit 2, the game-wide 15, so this is
  // generous for the warlord) and the guard-armour trim (bit 4: raider 2). The old hit of 3 + plating left a raider alive once guardArmour existed.
  const d = sim.compiled.hostiles[type];
  hitHostile(sim.state, sim.compiled, h, 3 + (d?.armour ?? 0) + (d?.guardArmour ?? 0), "resident", out);
  stepStats(sim.state, sim.compiled, out);
  stepObjectives(sim.state, sim.compiled, out);
  return sim;
}

describe("Defeat the warlord (boss goal counts the warlord)", () => {
  it("the warlord is not flagged boss", () => {
    const sim = createSim(level({ [WARLORD]: 1 }));
    expect(sim.compiled.hostiles[WARLORD]!.boss).toBe(false);
    expect(sim.compiled.hostiles[WARLORD]!.armour).toBeGreaterThan(0);
  });

  it("a warlord kill counts and finishes the main goal (the level still runs until its last wave is cleared)", () => {
    const sim = kill(WARLORD);
    expect(sim.state.stats.kills).toBe(1);
    expect(sim.state.stats.bossKills).toBe(1);
    expect(sim.state.objectives[0]!.done).toBe(true);
    sim.step({ dx: 0, dy: 0 });
    expect(sim.state.over).toBeFalsy();
  });

  it("a raider kill does not count", () => {
    const sim = kill("hostile.raider_humanoid");
    expect(sim.state.stats.kills).toBe(1);
    expect(sim.state.stats.bossKills).toBe(0);
    expect(sim.state.objectives[0]!.done).toBe(false);
  });

  it("a boss goal needs a boss or a warlord in a wave", () => {
    expect(() => createSim(level({ [WARLORD]: 1 }))).not.toThrow();
    expect(() => createSim(level({ "hostile.raider_humanoid": 1 }))).toThrow(/boss goal needs/);
  });
});

describe("Defeat the warlord with n = 3 (every warlord counts)", () => {
  it("finishes only after the third warlord dies", () => {
    const sim = createSim({ ...level({ [WARLORD]: 3 }), goal: { type: "boss", n: 3 }, objectives: [{ id: "main", kind: "boss", params: { n: 3 } }, { id: "hull", kind: "hp_floor", params: { pct: 10 } }, { id: "safe", kind: "gate_held", params: {} }] } as never);
    for (let i = 1; i <= 3; i++) {
      const out: SimEvent[] = [];
      const h = { id: 9000 + i, type: WARLORD, hp: 3, pos: { x: 0, y: 0 }, side: "n" } as unknown as HostileState;
      sim.state.hostiles.push(h);
      hitHostile(sim.state, sim.compiled, h, 3 + (sim.compiled.hostiles[WARLORD]?.armour ?? 0), "resident", out);
      stepStats(sim.state, sim.compiled, out);
      stepObjectives(sim.state, sim.compiled, out);
      expect(sim.state.stats.bossKills).toBe(i);
      expect(sim.state.objectives[0]!.done).toBe(i === 3);
    }
  });
});
