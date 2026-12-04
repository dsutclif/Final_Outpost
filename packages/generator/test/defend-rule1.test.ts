import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { content } from "@fo/content";
import { COUNTER_PAD_MARGIN_S, LEVERS_CADET, RULE1, bossGoal, counterPads, floorFirst, fullKitCounters, ladderBots, lossReason, postTuneGate, preTuneGate, unscoredCounterWave, type R1Play } from "../src/defendTune.js";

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
    const r = floorFirst(level(), 1, content, stub({ ...ladder, weak: 2.5, average: 3, human: (sd) => (sd < RULE1.floorOfFloors ? 4 : 3) }));
    expect(r.pool).toMatch(/floor of floors 12\/30/);
    expect(r.veteranTrial).toBe(false);
  });
  it("a wave that separates at no size never ships tied (rule 5 retired): pool after the rule 2 levers", () => {
    const r = floorFirst(level(), 1, content, stub({ turrets_first: 3, without_turrets: 3, guards_first: 3, drones_first: 1, weak: 2.5, average: 3, human: 5 }));
    expect(r.S_sep).toBeNull();
    expect(r.pool).toMatch(/not separated/);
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
    expect(r.pool).toMatch(/^saturated: .*ladder top 16.*no room above: 20 is over the 200 live cap.*levers composition tried/);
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
