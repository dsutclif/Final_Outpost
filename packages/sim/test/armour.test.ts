import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSim, type HostileState } from "../src/index.js";
import { hitHostile } from "../src/systems/combat.js";
import { LEVEL_4 } from "./helpers.js";

// Defend counter gate (outpost-ops#273): armour applies on EVERY damage path. Armour 9 (hostile.boss_armoured, content 0.24.0) cuts each hit by 9, minimum 0.
// Towers (damage 4), drones (1) and a guard (3) do nothing to it; only a hit of 10 or more gets through. Pinned for each attacker kind that hits hostiles.

const make = (type: string) => {
  const sim = createSim({ ...(LEVEL_4 as Record<string, unknown>), id: "armour-test", waves: [{ t: 9999, counts: { "hostile.swarmling": 1 } }] });
  const h = { id: 9001, type, hp: 12, pos: { x: 0, y: 0 }, side: "n" } as unknown as HostileState;
  sim.state.hostiles.push(h);
  return { sim, h };
};

describe("armour on every damage path", () => {
  for (const by of ["player", "structure", "troop", "resident"] as const) {
    it(`${by}: damage at or below armour does nothing, above it loses the difference`, () => {
      const { sim, h } = make("hostile.boss_armoured");
      for (const dmg of [1, 2, 4, 9]) hitHostile(sim.state, sim.compiled, h, dmg, by, []);
      expect(h.hp).toBe(12);
      hitHostile(sim.state, sim.compiled, h, 10, by, []); // a hit above the plating
      expect(h.hp).toBe(11);
    });
    it(`${by}: an unarmoured hostile takes the full hit`, () => {
      const { sim, h } = make("hostile.swarmling");
      h.hp = 5;
      hitHostile(sim.state, sim.compiled, h, 2, by, []);
      expect(h.hp).toBe(3);
    });
  }

  it("no sim system lowers a hostile's hp except hitHostile", () => {
    const dir = new URL("../src/systems/", import.meta.url);
    const bad: string[] = [];
    for (const f of readdirSync(dir)) {
      readFileSync(new URL(f, dir), "utf8").split("\n").forEach((line, i) => {
        if (f === "combat.ts" && line.includes("h.hp -= landed(cp, h.type, dmg, by)")) return;
        if (/\b(h|hostile)\.hp\s*(-=|=\s*(Math\.\w+\()?[^=]*-)/.test(line) && !/troop|guard|prey/i.test(line)) bad.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
