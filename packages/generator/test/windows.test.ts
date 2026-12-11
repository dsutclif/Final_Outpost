import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile } from "@fo/sim";
import { repin } from "@fo/rater";
import { content } from "@fo/content";
import { defendInput } from "../src/defendModel.js";
import { pairingTable } from "../src/pairing.js";
import { baseChain, defaultFit, emptyPlan, forcedUnits, gateChain, holds, kReq, levelModel, marginOf, nMax, needOf, rightOf, runWave, scanRow, skillBand, spawnWindow, towerOrder, unionLength, waveOf, windowOf, type LevelModel } from "../src/windows.js";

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
  it("guard attrition (S4/S5 model, Fit.decoys false: exposure is that model's knob): no exposure -> no guard falls; full exposure on the warlord wave -> guards fall and the count left drops", () => {
    const fit = { ...defaultFit(), decoys: false }, g5 = { ...emptyPlan(m), guards: 5 }, wave = waveOf(m, 3, 1, 7, ["boss_armoured"]);
    const calm = runWave(m, { ...fit, exposure: 0 }, 1, g5, wave, "guard"), hot = runWave(m, fit, 1, g5, wave, "guard");
    expect([calm.guardsLost, calm.guardsLeft]).toEqual([0, 5]);
    expect(hot.guardsLost).toBeGreaterThanOrEqual(1);
    expect(hot.guardsLost + hot.guardsLeft).toBe(5);
    expect(holds(m, calm)).toBe(true);
    expect(hot.damage).toBeGreaterThanOrEqual(calm.damage);
  });
});

// ---------- S4 step 3-4: the window scan, flags, margin, the guard cycle, the known-answer rows (exp-guards REPORT section 5) ----------
/** A model of an s1 level. `traits` sets the content default for this build only (the exp-guards Level 10 file carried "combat.traits": 15, bit 16 off; the trunk has 31). */
function build(lv: string, traits?: number): LevelModel {
  const m0 = repin(JSON.parse(readFileSync(new URL(`../../../levels/packs/s1/s1-L${lv}.json`, import.meta.url), "utf8"))) as any;
  const defaults = (content as any).defaults as Record<string, unknown>, prev = defaults["combat.traits"];
  if (traits !== undefined) defaults["combat.traits"] = traits;
  try { const cp = compile(m0); return levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`); } finally { if (traits !== undefined) { if (prev === undefined) delete defaults["combat.traits"]; else defaults["combat.traits"] = prev; } }
}

describe("margin and the wave's counter", () => {
  it("M = best finite wrong cost / right cost; null when the right counter is free or no wrong class has a finite cost", () => {
    expect(marginOf(10, [25, 40])).toBeCloseTo(2.5, 10);
    expect(marginOf(8, [Infinity, 10])).toBeCloseTo(1.25, 10);
    expect(marginOf(0, [5])).toBeNull();
    expect(marginOf(10, [Infinity])).toBeNull();
    expect(marginOf(10, [])).toBeNull();
  });
  it("rightOf: swarm -> drone, raider -> tower, warlord -> guard (defendTune COUNTER_OF)", () => {
    expect(["swarm", "raider", "warlord"].map((shape) => rightOf({ counts: [], gapTicks: 1, lane: "n", shape, index: 0 }))).toEqual(["drone", "tower", "guard"]);
  });
});

describe("Level 10 at traits 15 (the exp-guards file), S4/S5 model (Fit.decoys false, kept to reproduce old rows): known-answer rows and the guard cycle", () => {
  const m = build("010", 15), fit = { ...defaultFit(), decoys: false }, PIN = ["boss_armoured"];
  const full = (cls: "tower" | "guard" | "drone", wi: number, gap: number) => {
    const p = emptyPlan(m); if (cls === "tower") for (const pu of towerOrder(m, fit, waveOf(m, wi, 1, gap), 0)) p.towers[pu.pad] = pu.tier; if (cls === "guard") p.guards = 3; return p;
  };
  const nm = (cls: "tower" | "guard" | "drone", wi: number, gap: number, pin: string[] = []) => nMax(m, fit, 1, full(cls, wi, gap), wi, gap, cls, 256, pin);
  it("the build really ran at traits 15 and found the medic: bit 16 off, a heal time of 5.5 s", () => {
    expect(m.traits).toBe(15);
    expect(m.guardHealS).toBeCloseTo(5.5, 6);
  });
  it("raider wave (exp rows): towers >= 32x (pass; no upper bound), guards 1.35 (bar 2-5: FAIL, so sim-only), drones 1.35 (bar 1.5-5: FAIL, sim-only)", () => {
    expect(nm("tower", 1, 3)).toBeGreaterThanOrEqual(32);
    expect(nm("guard", 1, 3)).toBeCloseTo(1.35, 2);
    expect(nm("drone", 1, 3)).toBeCloseTo(1.35, 2);
    expect(nm("guard", 1, 3)).toBeLessThan(2);
    expect(nm("drone", 1, 3)).toBeLessThan(1.5);
  });
  it("the drone raider row IS the commander: drone damage 1 - raider troop armour 1 lands 0, so no eta moves it and it equals the commander-only plan", () => {
    const alone = nMax(m, fit, 1, emptyPlan(m), 1, 3, "drone", 256, []);
    expect(alone).toBeCloseTo(nm("drone", 1, 3), 10);
    for (const eta of [0.3, 0.608, 1, 2]) expect(nMax(m, { ...fit, eta: { ...fit.eta, drone: eta } }, 1, full("drone", 1, 3), 1, 3, "drone", 256, [])).toBeCloseTo(alone, 10);
    expect(m.pt.rows.find((r) => r.unit === "drone.l2" && r.attacker === "hostile.raider_humanoid")?.killsPerSec).toBe(0);
  });
  it("warlord wave (exp rows, warlords pinned): towers 0, drones 0 (pass); guards 0.52 (bar 0.6-1.2: FAIL, sim-only)", () => {
    expect(nm("tower", 3, 7, PIN)).toBe(0);
    expect(nm("drone", 3, 7, PIN)).toBe(0);
    expect(nm("guard", 3, 7, PIN)).toBeCloseTo(0.52, 2);
  });
  it("the cycle: with a medic and bit 16 off a guard that falls goes DOWN and comes back (downs counted, none lost); the same fire under bit 16 kills them", () => {
    const wave = waveOf(m, 1, 3, 3), g3 = { ...emptyPlan(m), guards: 3 };
    const cyc = runWave(m, fit, 1, g3, wave, "guard");
    expect(cyc.guardDowns).toBeGreaterThanOrEqual(1);
    expect(cyc.guardsLost).toBe(0);
    const m31 = build("010"), dead = runWave(m31, fit, 1, g3, waveOf(m31, 1, 3, 3), "guard");
    expect(m31.guardHealS).toBe(0);
    expect(dead.guardDowns).toBe(0);
    expect(dead.guardsLost).toBeGreaterThanOrEqual(1); // bit 16 keeps attrition
  });
  it("guardHealS > 0 changes the guard downs: the same wave with the heal time forced to 0 (no medic) kills the guards the cycle only downs", () => {
    const wave = waveOf(m, 1, 3, 3), g3 = { ...emptyPlan(m), guards: 3 }, noHeal = { ...m, guardHealS: 0 };
    expect(runWave(noHeal, fit, 1, g3, wave, "guard").guardsLost).toBeGreaterThanOrEqual(1);
    expect(runWave(m, fit, 1, g3, wave, "guard").guardsLost).toBe(0);
  });
  it("needOf towers: the bisection returns the same step count as a linear prefix scan", () => {
    for (const [wi, gap] of [[0, 21], [1, 3], [2, 8], [1, 1]] as [number, number][]) {
      const wave = waveOf(m, wi, 1, gap), n = needOf(m, fit, 0.982, wave, "tower", 0), order = towerOrder(m, fit, wave, 0);
      const base = emptyPlan(m); let lin = -1;
      for (let i = 0; i <= order.length; i++) { const p = { ...base, towers: [...base.towers] }; for (let j = 0; j < i; j++) p.towers[order[j]!.pad] = order[j]!.tier; if (holds(m, runWave(m, fit, 0.982, p, wave, "tower"))) { lin = i; break; } }
      expect(n.feasible ? n.units : -1).toBe(lin);
    }
  });
});

describe("window scan flags (Levels 10 and 15, traits 15)", () => {
  const m = build("010", 15), fit = defaultFit(), m15 = build("015", 15);
  it("guard and drone cells are `sim-only (S7)`: no rows, no window", () => {
    for (const cls of ["guard", "drone"] as const) for (let wi = 0; wi < 4; wi++) { const c = windowOf(m, fit, 1, wi, cls); expect(c.flags).toEqual(["sim-only (S7)"]); expect(c.rows).toEqual([]); expect(c.lambdaHigh).toBeNull(); expect(c.margin).toBeNull(); }
  }, 60000);
  it("S4/S5 model (Fit.decoys false): raider wave 1 (towers are the counter): lambda_low about 1.15/s at Pilot, lambda_high the 30/s spawn cap, tower-saturated, afford-unchecked, not free; Cadet needs towers earlier", () => {
    const old = { ...fit, decoys: false }, pilot = windowOf(m, old, 0.982, 1, "tower"), cadet = windowOf(m, old, 0.914, 1, "tower");
    expect(pilot.right).toBe(true);
    expect(pilot.lambdaLow).toBeGreaterThan(1);
    expect(pilot.lambdaLow).toBeLessThan(1.3);
    expect(pilot.lambdaHigh).toBe(30);
    expect(pilot.highBy).toBe("spawn-cap");
    expect(pilot.flags).toEqual(expect.arrayContaining(["tower-saturated", "afford-unchecked"]));
    expect(pilot.flags).not.toContain("free");
    expect(cadet.lambdaLow!).toBeLessThanOrEqual(pilot.lambdaLow!);
    expect(pilot.margin).toBeNull(); // guards and drones are sim-only: no wrong counter priced
  }, 60000);
  it("tower steps never fall as the rate rises (raider wave 1)", () => {
    const rows = windowOf(m, fit, 0.982, 1, "tower").rows.slice().sort((a, b) => b.gapTicks - a.gapTicks);
    for (let i = 1; i < rows.length; i++) expect(rows[i]!.units).toBeGreaterThanOrEqual(rows[i - 1]!.units);
  }, 60000);
  it("warlord wave: towers land 0 on the boss, so `no-window` (the right counter, guards, is sim-only)", () => {
    const c = windowOf(m, fit, 1, 3, "tower");
    expect(c.flags).toContain("no-window");
    expect(c.lambdaHigh).toBeNull();
    expect(c.lambdaLow).toBeNull();
  }, 60000);
  it("`live-cap` and T_cap: the 263-swarmling wave puts 200 on the field inside the scan; T_cap is finite there and Infinity when kills keep up", () => {
    const c = windowOf(m, fit, 1, 2, "tower"), hot = c.rows.find((r) => r.lPeak >= 200)!;
    expect(c.flags).toContain("live-cap");
    expect(Number.isFinite(hot.tCap)).toBe(true);
    expect(c.rows.some((r) => r.tCap === Infinity)).toBe(true);
  }, 60000);
  it("`free`: Level 15's 21-raider wave is held by the 2 tower steps its 250-raider wave already forces on the lane", () => {
    expect(forcedUnits(m15, fit, 0.982, 1, "tower")).toBeGreaterThanOrEqual(2);
    const c = windowOf(m15, fit, 0.982, 1, "tower");
    expect(c.flags).toContain("free");
    expect(c.lambdaLow).toBeNull();
    expect(c.rows.every((r) => r.extra === 0)).toBe(true);
  }, 60000);
  it("`deaths`: a forced guard cell on a bit-16 level (traits 31) loses a guard on the warlord wave", () => {
    const m31 = build("010"), c = windowOf(m31, fit, 1, 3, "guard", "counts", true);
    expect(c.flags).toContain("deaths");
    expect(c.flags).not.toContain("sim-only (S7)");
  }, 60000);
  it("one scan row: attackers, units, the live count (road + queue) and T_cap add up", () => {
    // old model (decoys off): lPeak = road peak + zone peak. Decoys on (S7 drones step 6): lPeak = hostiles alive at the same instant, as the game
    // counts its cap (play.ts:482), so it can never exceed the wave's own size and is at most the old sum (L010w1 at 15/s: 211 -> 158 = the wave).
    const old = scanRow(m, { ...fit, decoys: false }, 0.982, 1, "tower", 1, 0), r = scanRow(m, { ...fit, decoys: true }, 0.982, 1, "tower", 1, 0);
    expect(old.counts).toBe(15);
    expect(old.lPeak).toBeCloseTo(old.lWalk + old.peakLive, 10);
    expect(old.lambda).toBe(30);
    expect(r.lPeak).toBeLessThanOrEqual(r.counts);
    expect(r.lPeak).toBeLessThanOrEqual(r.lWalk + r.peakLive);
  });
});

describe("fix B path (Fit.decoys): the guard shot rules of S7 fix D", () => {
  const m31 = build("010", 31), m15 = build("010", 15), on = { ...defaultFit(), decoys: true }, off = { ...defaultFit(), decoys: false };
  const g3 = (m: LevelModel) => ({ ...emptyPlan(m), guards: 3 });
  it("the flag is on by default (S7 21-claim tally: 11 hits on vs 7 off)", () => {
    expect(defaultFit().decoys).toBe(true);
  });
  it("reach lead: the guards cannot hit a lone raider for (100 - 75) / 36 = 0.69 s after it can hit them (no commander, so only the guards serve)", () => {
    const p = { ...g3(m31), commander: false }, w = { ...waveOf(m31, 1, 1, 3), counts: [["raider_humanoid", 1]] as [string, number][] };
    const lead = runWave(m31, on, 1, p, w, "guard").lastKillS - runWave(m31, off, 1, p, w, "guard").lastKillS;
    expect(lead).toBeGreaterThan(0.69 - 0.06);
    expect(lead).toBeLessThan(0.69 + 0.06);
  });
  it("Level 10 wave 1 (raiders) at gap 3, traits 31: 10 raiders arrive loaded and fire 2 a shot on the front guard, so all 3 guards (15 hp) fall, as in the sim", () => {
    expect(runWave(m31, on, 1, g3(m31), waveOf(m31, 1, 1, 3), "guard").guardsLost).toBe(3);
  });
  it("traits 15 (down and heal): the size search to x256 finishes (steps with no guard standing skip the shot clocks) and gives the S7 fix B/D value", () => {
    expect(nMax(m15, on, 1, g3(m15), 1, 3, "guard", 256)).toBeCloseTo(1.85, 1); // drones step 5, arrival by lane speed: the 2 swarmlings and 3 creatures reach the gate 7.4 s and 3.2 s before the raiders (lane 635: 10.2 / 14.4 / 17.6 s) and meet the guards first, as in the sim (swarmlings 9.5-10.4 s, creatures 12.6-14.6 s); 1.55 before it; 1.65 before the volley at the commander's rise (drones step 3), 1.55 before the drones step 2 (commander at the base while attackers are inside), 2.35 before the one gate pool; sim 3.51
  });
  it("on by default, Level 10 raider wave 1, traits 31 (S7 P1-a): the tower window opens at 0.54 / 0.63 / 0.65 spawns/s (fit4: the rise volley by the swarmlings' 2 s shot clock; 0.56 / 0.65 / 0.68 before) (Cadet / Pilot / Captain), so [Cadet / 1.25, Captain x 1.25] holds the sim's 0.63", () => {
    const fit = defaultFit(), [cadet, pilot, cap] = [0.914, 0.982, 1].map((sk) => windowOf(m31, fit, sk, 1, "tower").lambdaLow ?? NaN) as [number, number, number];
    expect([cadet, pilot, cap].map((x) => Math.round(x * 100) / 100)).toEqual([0.54, 0.63, 0.65]); // Cadet 0.58 before drones step 5 (arrival by lane speed: the swarmlings and creatures reach the commander 3-7 s before the raiders instead of waiting behind them in manifest order)
    expect(cadet / 1.25).toBeLessThan(0.63);
    expect(cap * 1.25).toBeGreaterThan(0.63);
  });
  it("#523 gate carried across waves (no repair, barriers.ts:38-52): a wave that starts with a broken gate ends with it broken, a whole one is the default, and the chain starts whole", () => {
    const p = { ...emptyPlan(m31), commander: false }, w = waveOf(m31, 1, 1, 3);
    for (const fit of [on, off]) {
      expect(runWave(m31, fit, 1, p, { ...w, gate0: 0 }, "tower").gateLeft).toBe(0);
      expect(runWave(m31, fit, 1, g3(m31), { ...w, counts: [["raider_humanoid", 1]] }, "guard").gateLeft).toBe(m31.gateHp); // one raider, three guards: the gate is never shot
    }
    expect(gateChain(m31, on, 1, "tower")[0]).toBe(m31.gateHp);
  });
  it("fit2 tower duty: on the towers-first bot's Level 10 wave 1 build (n1-n4 tier 1) at 10/s the towers are busy, nobody is left unserved while none is, and it holds as the sim does", () => {
    const p = { ...emptyPlan(m31), commander: true }, at = (id: string) => m31.towers.findIndex((t) => t.ids.some((x) => x.endsWith(`_${id}`)));
    for (const id of ["n1", "n2", "n3", "n4"]) p.towers[at(id)] = 1;
    const w = { ...waveOf(m31, 1, 120 / waveOf(m31, 1).counts.reduce((a, [, n]) => a + n, 0), 3), trace: true }, o = runWave(m31, { ...on, towerDuty: true }, 0.982, p, w, "tower");
    expect(o.unserved).toBe(0);
    expect(holds(m31, o)).toBe(true); // sim (rates-s7-fix-towers.ts seed 1): won, 0 reached the core
    for (const id of ["n1", "n2", "n3", "n4"]) expect(o.trace!.busyS[at(id)]! / o.lastKillS).toBeGreaterThan(0.5);
    expect(defaultFit().towerDuty).toBe(true);
  });
  it("fit2 base carried across waves (never restored, defense.ts:536): a wave that starts with no base cannot hold; the chain starts whole and only falls with baseCarry", () => {
    const w = { ...waveOf(m31, 1), counts: [["raider_humanoid", 1]] as [string, number][] };
    expect(holds(m31, runWave(m31, on, 1, g3(m31), w, "guard"))).toBe(true);
    expect(holds(m31, runWave(m31, on, 1, g3(m31), { ...w, base0: 0 }, "guard"))).toBe(false);
    expect(baseChain(m31, on, 1, "tower").every((b) => b === m31.baseHp)).toBe(true); // default off
    const c = baseChain(m31, { ...on, baseCarry: true }, 1, "tower");
    expect(c[0]).toBe(m31.baseHp);
    for (let i = 1; i < c.length; i++) expect(c[i]!).toBeLessThanOrEqual(c[i - 1]!);
  });
});
