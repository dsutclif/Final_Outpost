import { describe, expect, it } from "vitest";
import type { BotResult } from "@fo/bots";
import type { Manifest } from "@fo/content";
import { GEN, settleObjectives } from "../src/index.js";

// Wall-free defend levels (outpost-ops#209): the first star is a survive star (waves cleared or attackers defeated) and no
// star depends on walls; a level with a wall ring keeps today's stars.

const run = (won: boolean, wavesCleared = 5, kills = 12, hpMin = 100): BotResult => ({
  won, goalTicks: 300 * 30, stars: 3, objectives: [],
  runStats: { fuelOuts: 0, froze: 0, heatMin: 800, admitted: 0, hpMin, injured: 0, barriersLost: 0, customersAngry: 0, overload: false,
    tripBest: 0, tripBestClean: 0, podsLost: 0, podsLeft: 0, rescued: 0, streakMax: 0, hired: 2, heatMean: 0.8, kills, salvage: 20, turretMax: 2, wavesCleared },
}) as unknown as BotResult;

const manifest = (ring: boolean): Manifest => ({
  family: "defend", goal: { type: "waves" }, objectives: [{ id: "main", kind: "waves", params: {} }],
  entities: ring ? [{ type: "barrier.line", id: "ring" }] : [{ type: "pad.build", id: "p1" }],
}) as unknown as Manifest;

// the ladder: the good and human-view bots win every seed; a weak rung loses (so no star is trivially earned)
const ms = { runs: { good: [run(true), run(true), run(true)], floor: [run(false, 1, 2, 40)] } } as never;
const human = Array.from({ length: 6 }, () => run(true));
const FAMILY_CHALLENGES = ["hp_floor", "no_injuries", "gate_held", "hire", "heat_floor"];

describe("wall-free defend star goals", () => {
  it("a wall-free defend level carries a survive star, not a wall star", () => {
    const m = manifest(false);
    expect(settleObjectives(m, ms, FAMILY_CHALLENGES, 1, false, human)).toBeNull();
    const chal = m.objectives!.find((o) => o.id === "challenge")!;
    expect(GEN.defendFree.surviveStars).toContain(chal.kind);
    expect(m.objectives!.some((o) => GEN.defendFree.wallDependentStars.includes(o.kind))).toBe(false);
  });

  it("the survive star is counted from the run: a run that clears fewer waves does not earn it", () => {
    const m = manifest(false);
    // waves_survived is the first survive kind; sized from the human-view runs (5 waves cleared)
    expect(GEN.defendFree.surviveStars[0]).toBe("waves_survived");
    expect(settleObjectives(m, ms, FAMILY_CHALLENGES, 1, false, human)).toBeNull();
    const chal = m.objectives!.find((o) => o.id === "challenge")!;
    expect(chal.kind).toBe("waves_survived");
    expect(chal.params["n"]).toBe(5);
  });

  it("a walled defend level keeps today's stars: no survive kind is added", () => {
    const m = manifest(true);
    expect(settleObjectives(m, ms, ["gate_held", "hp_floor"], 1, false, human)).toBeNull();
    const kinds = m.objectives!.map((o) => o.kind);
    expect(kinds).not.toContain("waves_survived");
    expect(kinds).not.toContain("kills");
  });
});
