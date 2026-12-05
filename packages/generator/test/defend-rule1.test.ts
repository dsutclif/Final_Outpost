import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { content } from "@fo/content";
import { GEN } from "../src/build.js";
import { COUNTER_PAD_MARGIN_S, leverDenser, LEVERS_CADET, LEVERS_SATURATED, RULE1, openingAfford, openingFloor, bossGoal, counterPads, floorFirst, measuredCounter, fullKitCounters, ladderBots, lossReason, postTuneGate, preTuneGate, unscoredCounterWave, type R1Play } from "../src/defendTune.js";

// Defend rule 1 (floor-first), the counter-pad rule and rule 4 as code (DEFEND-LEVEL-RULES.md revision 2026-12-04 / 2026-12-04 b).
type Loose = Record<string, any>;
const RAIDER = "hostile.raider_humanoid";

/** A small defend level: a mite opening, a raider wave (the measured one), a warlord wave; two open tower pads, four that open with wave 1. */
function level(): Loose {
  const tower = (id: string, wave?: number): Loose => ({ id, type: "pad.build", build: "struct.ranged_defense", cost: { "res.salvage": 5 }, at: [0, 0], ...(wave ? { requires: { wave } } : {}) });
  return {
    id: "t-rule1", family: "defend", params: { "pads.defenceGrowth": 1.15 },
    entities: [
      { id: "pile", type: "node.salvage_pile", at: [0, 0], stock: 80 },
      { id: "train", type: "pad.hire", role: { role: "role.defender" }, cost: { "res.salvage": 3 }, at: [0, 0] },
      tower("t1"), tower("t2"), tower("t3", 1), tower("t4", 1), tower("t5", 1), tower("t6", 1),
      { id: "bay", type: "pad.build", build: "struct.barracks.t2", cost: { "res.salvage": 25 }, at: [0, 0] },
    ],
    waves: [
      { t: 20, gap: 0.7, shape: "swarm", counts: { "hostile.swarmling": 70 } },
      { t: 80, gap: 0.2, shape: "raider", counts: { [RAIDER]: 10 } },
      { t: 200, gap: 0.3, shape: "warlord", counts: { "hostile.boss_armoured": 3, "hostile.creature": 100 } },
    ],
    goal: { type: "turret_level", n: 3 },
    objectives: [{ id: "main", kind: "turret_level", params: { n: 3 } }],
  };
}

/** Stub bots: the run's size is the measured wave's raiders over the base 10; each bot wins up to its own limit (stand-ins: per seed). */
function stub(limits: Record<string, number | ((seed: number) => number)>): R1Play {
  return (x, bot, seed) => {
    const ws = x["waves"] as Loose[];
    const size = (ws[ws.length - 1]!.counts[RAIDER] ?? 0) / 10;
    const l = limits[bot];
    const lim = typeof l === "function" ? l(seed) : l ?? 0;
    const won = size <= lim + 1e-9;
    return { won, peakLive: 50, capS: 0, death: won ? -1 : ws.length - 1, goalUnmet: false };
  };
}

describe("rule 1: floor-first sizing per mode", () => {
  const ladder = { turrets_first: 16, without_turrets: 3, guards_first: 3, drones_first: 1 };
  it("ladder bots: the counter, everything-but-counter and the other only-X bots", () => {
    expect(ladderBots("raider")).toEqual({ counter: "turrets_first", without: "without_turrets", others: ["without_turrets", "guards_first", "drones_first"] });
    expect(ladderBots("swarm")!.counter).toBe("drones_first");
    expect(ladderBots("warlord")).toBeUndefined();
  });
  it("Cadet <= 0.9 x H_other (weak 30/30), Pilot <= H_other (average 27/30), Captain = S_floor between S_sep and 1.5 x H_other", () => {
    const r = floorFirst(level(), 1, content, stub({ ...ladder, weak: 2.5, average: 3, human: 5 }));
    expect(r.H_ctr).toBe(16);
    expect(r.H_other).toBe(3);
    expect(r.S_sep).toBe(4); // smallest ladder size >= 1.25 x 3 where everything-but-towers loses
    expect(r.sizes).toEqual({ cadet: 2, pilot: 3, captain: 4.5 }); // 2.7 fails weak; Captain capped at 1.5 x 3
    expect(r.veteranTrial).toBe(false);
    expect(r.pool).toBeNull();
    expect(r.levers).toEqual([]);
  });
  it("S_floor < S_sep: levers in order, one per try, then Veteran trial at S_sep when the human clears >= 12/30 there", () => {
    const r = floorFirst(level(), 1, content, stub({ ...ladder, weak: 2.5, average: 3, human: (sd) => (sd <= 15 ? 4 : 3) }));
    expect(r.tries.map((t) => t.lever)).toEqual(["base", "prep", "stock", "composition"]);
    expect(r.sizes.captain).toBe(4);
    expect(r.veteranTrial).toBe(true);
    expect(r.flags.some((f) => f.startsWith("Captain stand-in below floor: human 15/30"))).toBe(true);
    expect(r.pool).toBeNull();
  });
  it("below the floor of floors at S_sep the wave is not shipped: pool", () => {
    // rule C (panel 2026-12-04 raider counter): the human also misses the floor of floors at every size below S_sep (down to Pilot)
    const r = floorFirst(level(), 1, content, stub({ ...ladder, weak: 2.5, average: 3, human: (sd) => (sd < RULE1.floorOfFloors ? 4 : 2) }));
    expect(r.pool).toMatch(/floor of floors 12\/30.*at no size from 3 below S_sep/);
    expect(r.veteranTrial).toBe(false);
  });
  it("a wave that separates at no size never ships tied (rule 5 retired): pool after the rule 2 levers", () => {
    const r = floorFirst(level(), 1, content, stub({ turrets_first: 3, without_turrets: 3, guards_first: 3, drones_first: 1, weak: 2.5, average: 3, human: 5 }));
    expect(r.S_sep).toBeNull();
    expect(r.pool).toMatch(/not separated/);
  });
  it("panel 2026-12-05: a counter bot that holds less than the best other bot pools as 'counter bot fails: fix the bot' without trying a lever", () => {
    for (const ctr of [0, 1]) {
      const phases: string[] = [];
      // rule A (panel 2026-12-04 raider counter): no other class beats the claim here (a class that did would become the counter); the everything-but-towers bot does
      const inner = stub({ turrets_first: ctr, without_turrets: 3, guards_first: ctr, drones_first: ctr, weak: 2.5, average: 3, human: 5 });
      const r = floorFirst(level(), 1, content, (x, b, sd, ph) => { phases.push(ph); return inner(x, b, sd, ph); });
      expect(r.pool).toMatch(/^counter bot fails: fix the bot [(]turrets_first holds [01], the best other bot holds 3/);
      expect(r.H_ctr).toBeLessThan(r.H_other);
      expect(r.tries).toEqual([]);
      expect(r.levers).toEqual([]);
      expect(phases.every((p) => p.startsWith("r1-ladder"))).toBe(true);
    }
  });
  it("panel 2026-12-05: a counter that ties the best other bot is still the generic 'not separated' (the bot is not the fault)", () => {
    const r = floorFirst(level(), 1, content, stub({ turrets_first: 3, without_turrets: 3, guards_first: 3, drones_first: 1, weak: 2.5, average: 3, human: 5 }));
    expect(r.pool).not.toMatch(/counter bot fails/);
  });
  it("Cadet below 30/30 at every size: levers (a), (b), composition, later, then pool, never shipped", () => {
    const r = floorFirst(level(), 1, content, stub({ ...ladder, weak: 0.1, average: 3, human: 5 }));
    expect(r.pool).toMatch(/^Cadet/);
    expect(r.tries.map((t) => t.lever)).toEqual(["base", "prep", "stock", "composition", "later"]);
    expect(r.pool).toContain("won 0/30: lost the measured wave 1 on 30 seeds (1,2,3,4,5,...) even at the lowest size: a bot or level defect, not the size");
  });
  it("a Captain run over the peak-live allowance fails the floor (amended rule 3)", () => {
    const play = stub({ ...ladder, weak: 2.5, average: 3, human: 5 });
    const r = floorFirst(level(), 1, content, (x, b, sd, ph) => ({ ...play(x, b, sd, ph), capS: b === "human" && ((x["waves"] as Loose[])[1]!.counts[RAIDER] ?? 0) > 40 ? 9 : 0 }));
    expect(r.sizes.captain).toBe(4);
  });
});

describe("counter pads open before the first counter wave", () => {
  it("Level 10 evidence: tower pads that open only with the raider wave are opened earlier, and the rule then holds", () => {
    const m = level();
    expect(counterPads(m, content, { 1: 6 }, false)[0]!.ok).toBe(false);
    const [row] = counterPads(m, content, { 1: 6 });
    expect(row!.opened.sort()).toEqual(["t3", "t4", "t5", "t6"]);
    expect(counterPads(m, content, { 1: 6 }, false)[0]!.ok).toBe(true);
    expect(Math.max(0, row!.afford) + COUNTER_PAD_MARGIN_S).toBeLessThanOrEqual(Number(m.waves[1].t));
  });
  it("when the salvage comes too late, the wave and every later wave start later by the shortfall", () => {
    const m = level();
    m.entities[0].stock = 0;
    const t0 = m.waves.map((w: Loose) => w.t);
    const [row] = counterPads(m, content, { 1: 6 });
    expect(row!.shifted).toBeGreaterThan(0);
    expect(m.waves.map((w: Loose) => w.t)).toEqual([t0[0], t0[1] + row!.shifted, t0[2] + row!.shifted]);
    expect(counterPads(m, content, { 1: 6 }, false)[0]!.ok).toBe(true);
  });
  it("every shipped defend level obeys it (need measured with the full-kit ladder bot)", () => {
    const dir = join(__dirname, "..", "..", "..", "levels", "packs", "s1");
    const lv = readdirSync(dir).filter((f) => /^s1-L\d+\.json$/.test(f)).map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as Loose)
      .filter((l) => l.family === "defend" && Array.isArray(l.waves) && l.waves.length > 0);
    expect(lv.length).toBeGreaterThanOrEqual(3);
    for (const l of lv) {
      const rows = counterPads(JSON.parse(JSON.stringify(l)), content, fullKitCounters(l, content), false);
      for (const r of rows) expect(r.ok, `${l.id} wave ${r.k}: ${r.need} pads, afford ${r.afford} s, wave ${r.t} s`).toBe(true);
    }
  }, 600_000);
});

describe("panel 2026-12-04 items 1, 6, 7", () => {
  const ladder = { turrets_first: 16, without_turrets: 3, guards_first: 3, drones_first: 1 };
  it("item 1: Captain is never below S_sep when 1.5 x H_other < S_sep (Captain = S_sep, it must separate)", () => {
    // everything-but-towers wins up to 6 on seeds 1-4 and up to 3 on seeds 5-6: hold 3 (H_other 3), but it loses 5/6 only from 8 up, so S_sep 8 > 1.5 x 3
    const r = floorFirst(level(), 1, content, stub({ ...ladder, without_turrets: (sd) => (sd <= 4 ? 6 : 3), weak: 2.5, average: 3, human: 10 }));
    expect(r.H_other).toBe(3);
    expect(r.S_sep).toBe(8);
    expect(RULE1.ceil.captain * r.H_other).toBeLessThan(r.S_sep!);
    expect(r.sizes.captain).toBe(8);
    expect(r.veteranTrial).toBe(false);
    expect(r.pool).toBeNull();
  });
  it("item 7: N is the counters the counter bot owned at S_sep (not the full-kit count), capped by the pads the map offers; first-wave pads open at level start before the ladder", () => {
    let padsSeen = -1;
    const base = stub({ ...ladder, weak: 2.5, average: 3, human: 5 });
    const play: R1Play = (x, b, sd, ph) => {
      if (padsSeen < 0) padsSeen = (x["entities"] as Loose[]).filter((e) => e.build === "struct.ranged_defense" && !e.requires).length;
      const size = ((x["waves"] as Loose[])[1]!.counts[RAIDER] ?? 0) / 10;
      return { ...base(x, b, sd, ph), counters: b === "turrets_first" ? (size === 4 ? 3 + (sd % 2) : 9) : 0 };
    };
    const r = floorFirst(level(), 1, content, play);
    expect(padsSeen).toBe(6); // t3-t6 (wave 1 unlock) already open at the first ladder run
    expect(r.S_sep).toBe(4);
    expect(r.pads!.need).toBe(4); // most over the ladder seeds at S_sep 4; the 9 owned at bigger sizes do not count
    expect(r.pads!.first).toBe(true);
    expect(r.pads!.opened.sort()).toEqual(["t3", "t4", "t5", "t6"]);
    expect((r.manifest["entities"] as Loose[]).filter((e) => e.build === "struct.ranged_defense" && e.requires).length).toBe(0);
    // the stand-ins get the counter target (N at S_sep) with every floor run; the ladder bots get none
    const targets: Record<string, Set<number | undefined>> = {};
    floorFirst(level(), 1, content, (x, b, sd, ph, ct) => { (targets[b] ??= new Set()).add(ct); return play(x, b, sd, ph); });
    expect([...targets["human"]!]).toEqual([4]);
    expect([...targets["turrets_first"]!]).toEqual([undefined]);
    const capped = floorFirst(level(), 1, content, (x, b, sd, ph) => ({ ...base(x, b, sd, ph), counters: 50 }));
    expect(capped.pads!.need).toBe(6); // six tower pads on the map
  });
  it("item 7: the wave start shifts by income so GOAL_GUARDS guards + N counters are affordable 15 s ahead; the floors play the shifted level", () => {
    const m = level();
    m.entities[0].stock = 0;
    const tFloor: number[] = [];
    const base = stub({ ...ladder, weak: 2.5, average: 3, human: 5 });
    const r = floorFirst(m, 1, content, (x, b, sd, ph) => {
      if (ph.startsWith("r1-floor")) tFloor.push(Number((x["waves"] as Loose[])[1]!.t));
      return { ...base(x, b, sd, ph), counters: b === "turrets_first" ? 6 : 0 };
    });
    expect(r.pads!.shifted).toBeGreaterThan(0);
    expect(r.pads!.ok).toBe(true);
    expect(r.levers).toContain("prep");
    expect(Number((r.manifest["waves"] as Loose[])[1]!.t)).toBe(80 + r.pads!.shifted);
    expect(r.pads!.afford + COUNTER_PAD_MARGIN_S).toBeLessThanOrEqual(r.pads!.t);
    expect(new Set(tFloor)).toEqual(new Set([80 + r.pads!.shifted]));
    expect(m.waves[1].t).toBe(80); // the input level is not changed
  });
  it("item 7: when the money never comes the wave cannot be moved far enough: pool", () => {
    const m = level();
    m.entities[0].stock = 0;
    m.waves[0].counts = { "hostile.creature": 1 };
    const base = stub({ ...ladder, weak: 2.5, average: 3, human: 5 });
    const r = floorFirst(m, 1, content, (x, b, sd, ph) => ({ ...base(x, b, sd, ph), counters: b === "turrets_first" ? 6 : 0 }));
    expect(r.pool).toMatch(/^counter pads/);
  });
  it("item 6: an unscored hard-counter wave is named (it pools; no margin sizing), scored or non-counter waves are not", () => {
    const m = level();
    expect(unscoredCounterWave(m, 1, content)).toBeNull();
    m.entities[0].stock = 0;
    m.waves[0].counts = { "hostile.creature": 1 };
    expect(unscoredCounterWave(m, 1, content)).toMatch(/^unscored hard-counter wave: .*needs/);
    expect(unscoredCounterWave(m, 0, content)).toBeNull(); // the opening
    expect(unscoredCounterWave(m, 2, content)).toBeNull(); // warlord wave: margin sizing stays for non-counter waves
  });
});

describe("rule 4 computed: boss goal n = warlords on the last wave", () => {
  it("sets the goal and the main objective from the waves", () => {
    const m = level();
    expect(bossGoal(m)).toBe(3);
    expect(m.goal).toEqual({ type: "boss", n: 3 });
    expect(m.objectives[0]).toEqual({ id: "main", kind: "boss", params: { n: 3 } });
  });
});

describe("panel 2026-12-04 build failures: rules A, B, C", () => {
  const ladder = { turrets_first: 16, without_turrets: 3, guards_first: 3, drones_first: 1 };
  it("rule A: a defend slot passes the pre-tune screen at any D (feasible only); the D gate judges it after tuning; non-defend slots keep the pre-tune gate", () => {
    expect(preTuneGate(true, 0.489, 0.219, 0.1)).toBeNull(); // Level 10's pre-tune D no longer kills the recipe
    expect(preTuneGate(true, null, 0.219, 0.1)).toBe("feasibility");
    expect(preTuneGate(false, 0.489, 0.219, 0.1)).toBe("D gate (pre-tune)");
    expect(preTuneGate(false, 0.25, 0.219, 0.1)).toBeNull();
    expect(postTuneGate(0.25, 0.219, 0.1)).toBeNull();
    expect(postTuneGate(0.489, 0.219, 0.1)).toBe("D gate (post-tune)");
  });
  it("rule B: a saturated ladder (counter and H_other at the top) is extended above 16 and then separates", () => {
    const r = floorFirst(level(), 1, content, stub({ turrets_first: 1000, without_turrets: 16, guards_first: 16, drones_first: 1, weak: 12, average: 16, human: 30 }));
    expect(r.extended).toEqual([20]);
    expect(r.saturated).toBeUndefined();
    expect(r.H_other).toBe(16);
    expect(r.S_sep).toBe(20);
    expect(r.sizes).toEqual({ cadet: 12, pilot: 16, captain: 24 });
    expect(r.pool).toBeNull();
  });
  it("rule B: saturated with no room above (live cap) pools fast as 'saturated' after the composition lever, before any floor runs", () => {
    const phases: string[] = [];
    const base = stub({ turrets_first: 1000, without_turrets: 16, guards_first: 16, drones_first: 1, weak: 12, average: 16, human: 30 });
    const r = floorFirst(level(), 1, content, (x, b, sd, ph) => {
      phases.push(ph);
      const size = ((x["waves"] as Loose[])[1]!.counts[RAIDER] ?? 0) / 10;
      return { ...base(x, b, sd, ph), peakLive: size > 16 ? RULE1.peakLive + 1 : 50 };
    });
    expect(r.saturated).toBe(true);
    expect(r.pool).toMatch(/^saturated: .*ladder top 16.*no room above: 20 is over the 200 live cap.*levers denser, composition tried/);
    expect(phases.some((p) => p.startsWith("r1-floor"))).toBe(false);
  });
  it("rule B: an unsaturated ladder that separates nowhere pools as 'not separated', not 'saturated'", () => {
    const r = floorFirst(level(), 1, content, stub({ turrets_first: 3, without_turrets: 3, guards_first: 3, drones_first: 1, weak: 2.5, average: 3, human: 5 }));
    expect(r.saturated).toBeUndefined();
    expect(r.pool).toMatch(/^not separated \(ladder not saturated\)/);
  });
  it("rule C: Cadet levers include composition and a later wave start; the pool names the loss reason at the lowest size", () => {
    expect(LEVERS_CADET).toEqual(["prep", "stock", "composition", "later"]);
    // the weak stand-in loses the opening (wave 0) on seed 1 at every size of wave 1: not a sizing problem
    const base = stub({ ...ladder, weak: 2.5, average: 3, human: 5 });
    const r = floorFirst(level(), 1, content, (x, b, sd, ph) => (b === "weak" && sd === 1 ? { won: false, peakLive: 50, capS: 0, death: 0, goalUnmet: false } : base(x, b, sd, ph)));
    expect(r.cadetLoss).toMatch(/at the lowest size 0.25 the weak stand-in won 29\/30: lost an earlier wave \(wave 0\) on seed 1: a bot or level defect, not the size/);
    expect(r.pool).toMatch(/^Cadet: .*levers prep, stock, composition, later tried; at the lowest size 0.25/);
  });
  it("rule C: the later lever moves the lost wave (and every later one) RULE1.laterStartS later; a stand-in that needed the time then clears", () => {
    const base = stub({ ...ladder, weak: 2.5, average: 3, human: 5 });
    const t0 = level().waves[0].t;
    const r = floorFirst(level(), 1, content, (x, b, sd, ph) => {
      const late = Number((x["waves"] as Loose[])[0]!.t) >= t0 + RULE1.laterStartS;
      return b === "weak" && sd === 1 && !late ? { won: false, peakLive: 50, capS: 0, death: 0, goalUnmet: false } : base(x, b, sd, ph);
    });
    expect(r.pool).toBeNull();
    expect(r.levers).toContain("later");
    expect((r.manifest["waves"] as Loose[]).map((w) => w.t)).toEqual(level().waves.map((w: Loose) => w.t + RULE1.laterStartS));
  });
  it("rule C: lossReason classifies earlier-wave, measured-wave, goal and peak-live losses", () => {
    expect(lossReason([{ seed: 3, death: 1, over: false, goalUnmet: false }], 1)).toMatch(/measured wave 1 on seed 3/);
    expect(lossReason([{ seed: 2, death: -1, over: false, goalUnmet: true }], 1)).toMatch(/missed the goal on seed 2/);
    expect(lossReason([{ seed: 4, death: 1, over: true, goalUnmet: false }], 1)).toMatch(/peak-live bound on seed 4/);
  });
});

describe("panel 2026-12-04 opening and saturation", () => {
  const SW = "hostile.swarmling";
  /** Opening stub: the run cut to wave 0 has size = its mites over the base 70; each stand-in wins up to its limit (a function of the wave 0 start time). */
  const opening = (limits: Record<string, (t0: number) => number>): R1Play => (x, bot) => {
    const ws = x["waves"] as Loose[];
    const size = (ws[0]!.counts[SW] ?? 0) / 70, lim = limits[bot]?.(Number(ws[0]!.t)) ?? 0;
    const won = size <= lim + 1e-9;
    return { won, peakLive: 50, capS: 0, death: won ? -1 : 0, goalUnmet: false };
  };
  it("opening: an opening the weak stand-in loses is cut to the largest ladder size each stand-in meets its floor at, never above 0.8 x full hold", () => {
    const r = openingFloor(level(), content, opening({ weak: () => 0.5, average: () => 1, human: () => 1.5 }), { cap: 4 });
    expect(r.pool).toBeNull();
    expect(r.delay).toBe(0);
    expect(r.sizes).toEqual({ cadet: 0.5, pilot: 1, captain: 1.5 });
    const capped = openingFloor(level(), content, opening({ weak: () => 9, average: () => 9, human: () => 9 }), { cap: 1.25 });
    expect(capped.sizes).toEqual({ cadet: 1.25, pilot: 1.25, captain: 1.25 });
  });
  it("opening: the first required purchase is afforded from start salvage + piles at the content pile rate", () => {
    const lv = level();
    lv.entities = lv.entities.filter((e: Loose) => e.build === "struct.ranged_defense" || e.type === "node.salvage_pile").map((e: Loose) => (e.cost ? { ...e, cost: { "res.salvage": 20 } } : e));
    const rate = Number((content.nodes["node.salvage_pile"] as Loose).rate);
    expect(openingAfford(lv, content)).toBe(Math.ceil(20 / rate));
    lv.params["start.salvage"] = 25;
    expect(openingAfford(lv, content)).toBe(0);
  });
  it("opening: a weak stand-in that loses at the lowest size gets the opening delayed (>= laterStartS, income-derived), then clears", () => {
    const lv = level();
    lv.entities = lv.entities.filter((e: Loose) => e.build === "struct.ranged_defense" || e.type === "node.salvage_pile").map((e: Loose) => (e.cost ? { ...e, cost: { "res.salvage": 20 } } : e));
    const afford = openingAfford(lv, content)!;
    const t1 = Math.max(lv.waves[0].t + RULE1.laterStartS, afford + COUNTER_PAD_MARGIN_S);
    const r = openingFloor(lv, content, opening({ weak: (t) => (t >= t1 ? 1 : 0.1), average: () => 2, human: () => 3 }), { cap: 4 });
    expect(r.pool).toBeNull();
    expect(r.delay).toBe(t1 - lv.waves[0].t);
    expect((r.manifest["waves"] as Loose[]).map((w) => w.t)).toEqual(lv.waves.map((w: Loose) => w.t + r.delay));
    expect(r.sizes.cadet).toBe(1);
    expect(r.flags[0]).toMatch(/^lever later \(opening\)/);
  });
  it("opening: still lost at the lowest size after the delay: pool", () => {
    const r = openingFloor(level(), content, opening({ weak: () => 0.1, average: () => 2, human: () => 3 }), { cap: 4 });
    expect(r.pool).toMatch(/^opening: .*at the lowest size 0.25 the weak stand-in won 0\/30.*\(after lever later \(opening\)/);
  });
  it("saturation: denser spawns first, then composition (ladder re-run at the shorter gap), then (rule B, raider tie at the spawn bound) a pressure wave", () => {
    const lv0 = level(); (lv0["waves"] as Loose[])[1]!.gap = 0.3; // above minGap, so denser has room

    expect(LEVERS_SATURATED).toEqual(["denser", "composition"]);
    const r = floorFirst(lv0, 1, content, stub({ turrets_first: 1000, without_turrets: 1000, guards_first: 1000, drones_first: 1, weak: 12, average: 16, human: 30 }));
    expect(r.saturated).toBe(true);
    expect(r.spawnBound).toBe(48); // 10 raiders x 48 x 0.3 s = 144 s > 120
    expect(r.tries.map((t) => t.lever).filter((l) => l !== "base")).toEqual(["denser", "composition"]);
    expect(r.pool).toBeNull();
    expect(r.flags.some((f) => /^raider-saturated: .*after levers denser, composition/.test(f))).toBe(true);
  });
  it("saturation: a base that separates after denser but then fails a floor pools with the floor reason, not the saturated text", () => {
    const sat = stub({ turrets_first: 1000, without_turrets: 1000, guards_first: 1000, drones_first: 1, weak: 12, average: 16, human: 30 });
    const dense = stub({ turrets_first: 1000, without_turrets: 16, guards_first: 16, drones_first: 1, weak: 0, average: 16, human: 30 }); // the weak stand-in never clears
    const lv0 = level(); (lv0["waves"] as Loose[])[1]!.gap = 0.3;
    const r = floorFirst(lv0, 1, content, (x, b, sd, ph) => (Number((x["waves"] as Loose[])[1]!.gap) < 0.3 ? dense : sat)(x, b, sd, ph));
    expect(r.pool).not.toBeNull();
    expect(r.pool).not.toMatch(/^saturated:/);
    expect(r.pool).toMatch(/^after the denser lever the ladder separates but: .*weak stand-in/);
  });
  it("saturation: denser spawns that make the wave threaten the other bots separate it; the shorter gap ships, peak live within the cap", () => {
    const sat = stub({ turrets_first: 1000, without_turrets: 1000, guards_first: 1000, drones_first: 1, weak: 12, average: 16, human: 30 });
    const dense = stub({ turrets_first: 1000, without_turrets: 16, guards_first: 16, drones_first: 1, weak: 12, average: 16, human: 30 });
    const lv0 = level(); (lv0["waves"] as Loose[])[1]!.gap = 0.3;
    const r = floorFirst(lv0, 1, content, (x, b, sd, ph) => (Number((x["waves"] as Loose[])[1]!.gap) < 0.3 ? dense : sat)(x, b, sd, ph));
    expect(r.pool).toBeNull();
    expect(r.levers).toContain("denser");
    const gap = Number((r.manifest["waves"] as Loose[])[1]!.gap);
    expect(gap).toBe(GEN.defendWaves.minGap);
    expect(10 * Math.max(...(r.extended ?? [0])) * gap).toBeLessThanOrEqual(RULE1.spawnSecondsMax);
    expect(r.S_sep).toBe(20);
  });
  it("ladder gap 1: the counter holds the top and no size separates (not saturated by the old test): the ladder extends and stops at the first separation", () => {
    const wo = (sd: number): number => (sd <= 3 ? 3 : 40);
    const r = floorFirst(level(), 1, content, stub({ turrets_first: 1000, without_turrets: wo, guards_first: wo, drones_first: 1, weak: 12, average: 16, human: 30 }));
    expect(r.saturated).toBeUndefined();
    expect(r.extended).toEqual([20, 24, 32, 40, 48]);
    expect(r.S_sep).toBe(48);
  });
  it("ladder gap 1: still no separation after the whole extension: saturated", () => {
    const wo = (sd: number): number => (sd <= 3 ? 3 : 1000);
    const r = floorFirst(level(), 1, content, stub({ turrets_first: 1000, without_turrets: wo, guards_first: wo, drones_first: 1, weak: 12, average: 16, human: 30 }));
    expect(r.saturated).toBe(true);
    expect(r.S_sep).toBeNull();
    expect(r.extended).toEqual([20, 24, 32, 40, 48]);
  });
  it("ladder gap 2: denser never goes under the generator's minGap", () => {
    const m = level();
    (m["waves"] as Loose[])[1]!.gap = 0.3;
    const note = leverDenser(m, 1, content, 64);
    expect(note).toMatch(/^denser: wave 1 gap 0.3 -> /);
    expect(Number((m["waves"] as Loose[])[1]!.gap)).toBe(GEN.defendWaves.minGap); // 120 / (10 x 64) = 0.1875 s is clamped up
    expect(leverDenser(m, 1, content, 64)).toBeNull(); // already at the floor
  });
  it("ladder gap 3: a stand-in that still fails after the afford delay gets fixed later steps, re-measured, shortfall logged", () => {
    const lv = level();
    lv.entities = lv.entities.filter((e: Loose) => e.build === "struct.ranged_defense" || e.type === "node.salvage_pile").map((e: Loose) => (e.cost ? { ...e, cost: { "res.salvage": 20 } } : e));
    const t1 = Math.max(lv.waves[0].t + RULE1.laterStartS, openingAfford(lv, content)! + COUNTER_PAD_MARGIN_S);
    const logs: string[] = [];
    const r = openingFloor(lv, content, opening({ weak: (t) => (t >= t1 + RULE1.laterStartS ? 1 : 0.1), average: () => 2, human: () => 3 }), { cap: 4, log: (x) => logs.push(x) });
    expect(r.pool).toBeNull();
    expect(r.delay).toBe(t1 - lv.waves[0].t + RULE1.laterStartS);
    expect(r.flags[0]).toMatch(/later step 1/);
    expect(logs.some((x) => /shortfall/.test(x))).toBe(true);
    const never = openingFloor(level(), content, opening({ weak: () => 0.1, average: () => 2, human: () => 3 }), { cap: 4 });
    expect(never.pool).toMatch(new RegExp(`later step ${RULE1.openingLaterSteps}`));
  });
});

describe("panel 2026-12-05 mite counter: swarm-saturated pressure wave (interim rule b)", () => {
  const SW = "hostile.swarmling";
  /** The measured wave (index 1) as a swarm of 10 base mites; the stub's size is its mites over 10. */
  const swarmLevel = (): Loose => { const m = level(); (m["waves"] as Loose[])[1] = { t: 80, gap: 0.3, shape: "swarm", counts: { [SW]: 10 } }; return m; };
  const swarmStub = (limits: Record<string, number>): R1Play => (x, bot, seed) => {
    const ws = x["waves"] as Loose[];
    const size = (ws[1]!.counts[SW] ?? 0) / 10;
    const won = size <= (limits[bot] ?? 0) + 1e-9;
    return { won, peakLive: 50, capS: 0, death: won ? -1 : 1, goalUnmet: false };
  };
  const tie = { drones_first: 1000, turrets_first: 1000, without_drones: 1000, guards_first: 1000, weak: 12, average: 16, human: 30 };
  it("a swarm tie at the saturated top is flagged swarm-saturated and not pooled; sized by the floors only", () => {
    const r = floorFirst(swarmLevel(), 1, content, swarmStub(tie));
    expect(r.saturated).toBe(true);
    expect(r.pool).toBeNull();
    expect(r.flags.some((f) => f.startsWith("swarm-saturated"))).toBe(true);
    expect(r.sizes.cadet).toBe(12);
    expect(r.sizes.pilot).toBe(16);
    expect(r.sizes.captain).toBeGreaterThan(0);
  });
  it("a raider tie at the saturated top stopped by the live cap still pools (rule B, panel 2026-12-04 raider counter, covers only a spawn-bound stop)", () => {
    const base = stub({ turrets_first: 1000, without_turrets: 1000, guards_first: 1000, drones_first: 1000, weak: 12, average: 16, human: 30 });
    const r = floorFirst(level(), 1, content, (x, b, sd, ph) => ({ ...base(x, b, sd, ph), peakLive: ((x["waves"] as Loose[])[1]!.counts[RAIDER] ?? 0) / 10 > 16 ? RULE1.peakLive + 1 : 50 }));
    expect(r.saturated).toBe(true);
    expect(r.pool).toMatch(/^saturated: /);
    expect(r.flags.some((f) => f.startsWith("swarm-saturated"))).toBe(false);
  });
});

describe("panel 2026-12-04 raider counter: rules A, B, C", () => {
  const h = (x: number, hi = false): { hold: number; hi: boolean } => ({ hold: x, hi });
  it("rule A: the measured counter is the class bot that holds the most; ties keep the fixed mapping; swarm and warlord claims stay", () => {
    expect(measuredCounter("raider", { turrets_first: h(0.75), guards_first: h(12), drones_first: h(2) })).toBe("guards_first");
    expect(measuredCounter("raider", { turrets_first: h(6, true), guards_first: h(6, true), drones_first: h(6, true) })).toBe("turrets_first");
    expect(measuredCounter("raider", { turrets_first: h(3), without_turrets: h(12), guards_first: h(2), drones_first: h(1) })).toBe("turrets_first"); // a without-bot is no class
    expect(measuredCounter("swarm", { drones_first: h(0), turrets_first: h(5), guards_first: h(5) })).toBe("drones_first");
    expect(measuredCounter("warlord", { turrets_first: h(20), guards_first: h(1) })).toBe("guards_first");
    expect(ladderBots("raider", "guards_first")).toEqual({ counter: "guards_first", without: "without_guards", others: ["without_guards", "turrets_first", "drones_first"] });
    expect(ladderBots("warlord", "guards_first")).toBeUndefined();
  });
  it("rule A: ladder turrets 0.75, guards 12 -> the counter is re-mapped to guards_first and the wave is not pooled as 'counter bot fails'", () => {
    const logs: string[] = [];
    const r = floorFirst(level(), 1, content, stub({ turrets_first: 0.8, guards_first: 12, without_guards: 3, drones_first: 2, without_turrets: 3, weak: 2.5, average: 3, human: 5 }), { log: (x) => logs.push(x) });
    expect(r.counter).toBe("guards_first");
    expect(r.H_ctr).toBe(12);
    expect(r.H_other).toBe(3);
    expect(r.S_sep).toBe(4);
    expect(r.pool).toBeNull();
    expect(r.sizes).toEqual({ cadet: 2, pilot: 3, captain: 4.5 });
    expect(r.flags.some((f) => f.startsWith("counter re-mapped: turrets_first holds 0.75, guards_first holds 12"))).toBe(true);
    expect(logs.some((x) => /counter re-mapped/.test(x))).toBe(true);
    expect(r.pads?.need ?? 0).toBe(0); // guards are hired, no counter pads
  });
  it("rule A: 'counter bot fails' still pools when the best class bot is below the best other bot", () => {
    const r = floorFirst(level(), 1, content, stub({ turrets_first: 1, guards_first: 2, drones_first: 1, without_guards: 6, without_turrets: 6, weak: 2.5, average: 3, human: 5 }));
    expect(r.counter).toBe("guards_first");
    expect(r.pool).toMatch(/^counter bot fails: fix the bot \(guards_first holds 2, the best other bot holds 6/);
  });
  it("rule A: the warlord keeps guards_first (it never reaches the raider ladder)", () => {
    const m = level(); (m["waves"] as Loose[])[1]!.shape = "warlord";
    expect(() => floorFirst(m, 1, content, stub({}))).toThrow(/not a hard-counter wave/);
  });
  const tieTop = { turrets_first: 1000, without_turrets: 1000, guards_first: 1000, drones_first: 1000, weak: 12, average: 16, human: 30 };
  /** Wave 1 at gap 0.3: the ladder extension stops at 48 on the 120 s spawn bound (10 raiders x 48 x 0.3 s = 144 s). */
  const boundLevel = (): Loose => { const m = level(); (m["waves"] as Loose[])[1]!.gap = 0.3; return m; };
  it("rule B: a raider tie at the top with the next size over the spawn bound is an unscored pressure wave, flagged raider-saturated, not pooled", () => {
    const r = floorFirst(boundLevel(), 1, content, stub(tieTop));
    expect(r.saturated).toBe(true);
    expect(r.spawnBound).toBe(48);
    expect(r.pool).toBeNull();
    expect(r.flags.some((f) => f.startsWith("raider-saturated") && f.includes("48 is over the 120 s spawn bound"))).toBe(true);
    expect(r.sizes.cadet).toBe(12);
    expect(r.sizes.pilot).toBe(16);
    expect(r.sizes.captain).toBeGreaterThan(0);
  });
  it("rule B: a raider tie stopped by the live cap (not the spawn bound) still pools", () => {
    const base = stub(tieTop);
    const r = floorFirst(level(), 1, content, (x, b, sd, ph) => ({ ...base(x, b, sd, ph), peakLive: ((x["waves"] as Loose[])[1]!.counts[RAIDER] ?? 0) / 10 > 16 ? RULE1.peakLive + 1 : 50 }));
    expect(r.saturated).toBe(true);
    expect(r.spawnBound).toBeUndefined();
    expect(r.pool).toMatch(/^saturated: /);
    expect(r.flags.some((f) => f.startsWith("raider-saturated"))).toBe(false);
  });
  it("rule B: a raider wave whose counter holds the top but the other bots do not still pools (no tie)", () => {
    const r = floorFirst(boundLevel(), 1, content, stub({ ...tieTop, without_turrets: (sd) => (sd <= 3 ? 3 : 1000), guards_first: (sd) => (sd <= 3 ? 3 : 1000), drones_first: 1 }));
    expect(r.saturated).toBe(true);
    expect(r.pool).toMatch(/^saturated: /);
  });
  it("rule C: Captain 1/30 at S_sep (20 here; 24 on Level 10), 13/30 at 12 -> Captain at 12 (below S_sep), not pooled", () => {
    // ladder: the counter holds 1000, everything-but-towers 16 on every seed -> H_other 16, S_sep 20 (the first extension size)
    const human = (sd: number): number => (sd === 1 ? 24 : sd <= 13 ? 12 : 0);
    const r = floorFirst(level(), 1, content, stub({ turrets_first: 1000, without_turrets: 16, guards_first: 16, drones_first: 1, weak: 8, average: 12, human }));
    expect(r.H_other).toBe(16);
    expect(r.S_sep).toBe(20);
    expect(r.floors.captain?.wins).toBe(13);
    expect(r.sizes.captain).toBe(12);
    expect(r.sizes.pilot).toBe(12);
    expect(r.pool).toBeNull();
    expect(r.veteranTrial).toBe(true);
    expect(r.flags.some((f) => f.startsWith("Captain below S_sep (rule C): human 1/30 at S_sep 20"))).toBe(true);
  });
  it("rule C: a size below S_sep that meets the full Captain floor ships without the Veteran trial flag", () => {
    const r = floorFirst(level(), 1, content, stub({ turrets_first: 1000, without_turrets: 16, guards_first: 16, drones_first: 1, weak: 8, average: 12, human: (sd) => (sd === 1 ? 20 : 16) }));
    expect(r.S_sep).toBe(20);
    expect(r.sizes.captain).toBe(16);
    expect(r.veteranTrial).toBe(false);
    expect(r.pool).toBeNull();
  });
});
