import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile } from "@fo/sim";
import { repin } from "@fo/rater";
import { content } from "@fo/content";
import { defendInput } from "../src/defendModel.js";
import { pairingTable } from "../src/pairing.js";
import { defaultFit, emptyPlan, holds, kReq, levelModel, nMax, runWave, skillBand, spawnWindow, unionLength, waveOf } from "../src/windows.js";

// Calculator B (defend rates plan S4, outpost-ops#519): hand-computed closed forms first, then Level 10 of the pack (the level the known-answer check uses).
describe("closed forms (sheet section 2)", () => {
  it("spawn window: (N-1) x gapTicks / 30", () => {
    expect(spawnWindow(100, 3)).toBeCloseTo(9.9, 10);
    expect(spawnWindow(1, 3)).toBe(0);
  });
  it("K_req, long wave: N=100, gap 3 ticks, D=10 s -> Ts 9.9 s, K = 100 / 19.9", () => {
    expect(kReq(100, 3, 10)).toBeCloseTo(5.0251, 4);
  });
  it("K_req, burst: N=5, gap 3, D=2 s -> Ts 0.4 s, K = 5 / 2.4", () => {
    expect(kReq(5, 3, 2)).toBeCloseTo(2.0833, 4);
  });
  it("K_req floor 1 / D: two attackers 10 s apart still need one kill a second when D = 1 s", () => {
    // Ts = 1 x 300 / 30 = 10 s; N / (Ts + D) = 2 / 11 = 0.18 < 1 / D = 1
    expect(kReq(2, 300, 1)).toBe(1);
  });
  it("union of chords: overlaps counted once, clipped to [0, cap]", () => {
    expect(unionLength([[0, 10], [5, 20], [30, 40]])).toBe(30);
    expect(unionLength([[0, 10], [5, 20], [30, 40]], 35)).toBe(25);
    expect(unionLength([[-5, 5]], 100)).toBe(5);
    expect(unionLength([])).toBe(0);
  });
  it("skill band: Cadet = weak, Pilot = average, Captain = [average, good] (no `human` rung in DEFEND_FIT)", () => {
    expect(skillBand("cadet")).toEqual([0.914, 0.914]);
    expect(skillBand("pilot")).toEqual([0.982, 0.982]);
    expect(skillBand("captain")).toEqual([0.982, 1]);
  });
});

describe("Level 10 model", () => {
  const m0 = repin(JSON.parse(readFileSync(new URL("../../../levels/packs/s1/s1-L010.json", import.meta.url), "utf8"))) as any;
  const cp = compile(m0);
  const m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: "s1-L010" }), "s1-L010");
  const fit = defaultFit();

  it("caps: 8 tower pads x 3 steps, 5 idle colonists, 40 drones (read from the manifest and structures.json)", () => {
    expect(m.caps).toEqual({ tower: 24, guard: 5, drone: 40 });
  });
  it("waveOf: block order as the manifest, `pin` keeps the 3 warlords while the creatures scale", () => {
    const w1 = Object.fromEntries(waveOf(m, 3, 1, 7).counts), w2 = Object.fromEntries(waveOf(m, 3, 2, 7, ["boss_armoured"]).counts), w3 = Object.fromEntries(waveOf(m, 3, 2, 7).counts);
    expect([w1["boss_armoured"], w1["creature"]]).toEqual([3, 113]);
    expect([w2["boss_armoured"], w2["creature"]]).toEqual([3, 226]);
    expect([w3["boss_armoured"], w3["creature"]]).toEqual([6, 226]);
    expect(waveOf(m, 3, 1, 7).gapTicks).toBe(7);
  });
  it("towers and drones cannot hurt the warlord: the wave is unserved and N_max is 0", () => {
    const towers = { ...emptyPlan(m), towers: m.towers.map(() => 3) };
    expect(nMax(m, fit, 1, towers, 3, 7, "tower", 8, ["boss_armoured"])).toBe(0);
    expect(nMax(m, fit, 1, { ...emptyPlan(m), drones0: m.droneMax }, 3, 7, "drone", 8, ["boss_armoured"])).toBe(0);
  });
  it("guard attrition: no exposure -> no guard falls; full exposure on the warlord wave -> guards fall and the count left drops", () => {
    const g5 = { ...emptyPlan(m), guards: 5 }, wave = waveOf(m, 3, 1, 7, ["boss_armoured"]);
    const calm = runWave(m, { ...fit, exposure: 0 }, 1, g5, wave, "guard"), hot = runWave(m, fit, 1, g5, wave, "guard");
    expect([calm.guardsLost, calm.guardsLeft]).toEqual([0, 5]);
    expect(hot.guardsLost).toBeGreaterThanOrEqual(1);
    expect(hot.guardsLost + hot.guardsLeft).toBe(5);
    expect(holds(m, calm)).toBe(true);
    expect(hot.damage).toBeGreaterThanOrEqual(calm.damage);
  });
});
