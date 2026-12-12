import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile } from "@fo/sim";
import { repin } from "@fo/rater";
import { content } from "@fo/content";
import { defendInput } from "../src/defendModel.js";
import { pairingTable } from "../src/pairing.js";
import { defaultFit, levelModel, type LevelModel } from "../src/windows.js";
import { PICKUP_TRIP_S, affordRow, affordSteps, scrapAt, timeToCover, busyFlag, chainTimes, drain, freePostIdx, guardFireOf, guardLifetimeSec, hitFront, legTicks, OPTIONS, payTicks, poolHp, refillCost, runLevel, settlerCounts, spiralFlag, tHire, tPad, type ChainIn, type Guard, type Settler } from "../src/replacement.js";

// Calculator C (defend rates plan S5, outpost-ops#520): hand-computed values first, then Level 10 of the pack.
const L10 = (): LevelModel => {
  const m0 = repin(JSON.parse(readFileSync("packages/generator/test/fixtures/merge17-s1-L010.json", "utf8"))) as any, cp = compile(m0);
  return levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: "s1-L010" }), "s1-L010");
};
const chainIn = (o: Partial<ChainIn> = {}): ChainIn => ({ padDistU: 100, price: 7, settlerInsideTicks: 462, admitTicks: 1, asapLegTicks: () => 335, insideLegTicks: 79, spareLegTicks: 92, ...o });

describe("guard lifetime (sheet section 2)", () => {
  it("one raider on a guard: hp 15, landed 2, every 1.5 s -> 8 hits, 7 x 1.5 = 10.5 s (S3 handoff:45)", () => {
    expect(guardLifetimeSec(15, 2, 1.5)).toBe(10.5);
    expect(poolHp(15, 2)).toBe(14);                                   // dps 1.3333 x 10.5 s = 14
  });
  it("front-to-back pool: the nearest guard takes all of the fire, the overflow goes to the next, hp is kept", () => {
    const posts: (Guard | null)[] = [{ hp: 14, price: 3 }, { hp: 14, price: 4 }, { hp: 14, price: 4 }];
    expect(drain(posts, 10)).toEqual([]);
    expect(posts.map((p) => p?.hp)).toEqual([4, 14, 14]);
    expect(drain(posts, 5)).toEqual([0]);                             // front dies with 1 left over to the second
    expect(posts.map((p) => p?.hp)).toEqual([undefined, 13, 14]);
  });
  it("two waves: the front guard survives wave 1 damaged and dies early in wave 2; a replacement starts at full hp in the lowest free post", () => {
    const posts: (Guard | null)[] = [{ hp: 14, price: 3 }, { hp: 14, price: 4 }];
    expect(drain(posts, 9)).toEqual([]);                              // wave 1: 9 damage, front guard at 5 hp
    expect(posts[0]!.hp).toBe(5);
    expect(drain(posts, 5)).toEqual([0]);                             // wave 2: dies after 5 (a full-hp model would need 14)
    posts[freePostIdx(posts)] = { hp: 14, price: 7 };
    expect(posts.map((p) => p?.hp)).toEqual([14, 14]);                // the replacement took post 0, the gap
  });
});

describe("chain formulas (S2 section 8)", () => {
  it("T_pad = ceil((D - 22) / 5.1667); T_hire = T_pad + 15 + 3 (price - 1)", () => {
    expect(tPad(100)).toBe(16);                                       // 78 / 5.1667 = 15.1
    expect(payTicks(7)).toBe(33);
    expect(tHire(tPad(100), 7)).toBe(49);
    expect(legTicks(112)).toBe(38);                                   // 100 u / 2.6667
  });
  it("walk-up inside: hired at the settler's arrival + 1 + pay, operational after the inside leg", () => {
    const c = chainTimes(chainIn());
    expect(c.walkupInside).toEqual({ hired: 463 + 33, operational: 463 + 33 + 79 });
  });
  it("spare idle resident: the pad hires it first (nearest the pad), fast path", () => {
    const c = chainTimes(chainIn());
    expect(c.spare.hired).toBe(49);
    expect(c.spare.operational).toBe(49 + 92);
    expect(c.spare.operational).toBeLessThan(c.walkupInside.operational / 3);
  });
  it("gated: the hire waits for the admission (the commander's gate visit) as well as the settler", () => {
    const g = chainTimes(chainIn({ admitTicks: 600 })), w = chainTimes(chainIn());
    expect(g.gatedAsap.hired).toBe(600 + 33);
    expect(w.walkupAsap.hired).toBe(49);
    expect(g.gatedInside.hired).toBe(600 + 33);
  });
  it("gated: the commander walks to the admit spot first, so he reaches the pad later than the straight line (gate 1 fit: Level 10 gated asap, on pad 37 ticks, hired 69)", () => {
    const g = chainTimes(chainIn({ admitTicks: 16, gatedPadTicks: 37 })), w = chainTimes(chainIn({ admitTicks: 16 }));
    expect(g.gatedAsap.hired).toBe(37 + 33);          // waits for the trip, not for the 16 ticks of the straight line
    expect(w.gatedAsap.hired).toBe(16 + 33);          // without gatedPadTicks: tPad(100) = 16, the old behaviour
    expect(g.walkupAsap.hired).toBe(49);              // the walk-up path ignores it
    expect(g.gatedInside.hired).toBe(462 + 1 + 33);   // inside: the settler's walk (+1) is longer than both
  });
});

describe("settler states (sheet section 3)", () => {
  const walk: Settler = { created: 100, admitted: 100.03, housed: 100.03, inside: 115.4, hired: 116.5, operational: 120.5 };
  const gated: Settler = { gated: true, created: 100, admitted: 102.47, housed: 102.47, inside: 115, hired: 116, operational: 120 };
  it("one death, walk-up: no admission wait; available to hire from housed to hired; hired until the post", () => {
    expect(settlerCounts([walk], 99)).toMatchObject({ created: 0, available: 0 });
    expect(settlerCounts([walk], 100.01).created).toBe(1);
    expect(settlerCounts([walk], 110).available).toBe(1);
    expect(settlerCounts([walk], 118).hired).toBe(1);
    expect(settlerCounts([walk], 121).operational).toBe(1);
  });
  it("one death, gated: waits for admission until the commander is within the admit range", () => {
    expect(settlerCounts([gated], 101).waitAdmission).toBe(1);
    expect(settlerCounts([gated], 103).available).toBe(1);
  });
});

describe("Q1 price sequence on Level 10 (S2 sections 5 and 10)", () => {
  const m = L10();
  it("B = 10 buys, k = 3 refills: (a) 44, (b) 39, (c) 11 with the dead guards bought first", () => {
    const by = Object.fromEntries(OPTIONS.map((o) => [o.key, refillCost(m, 10, 3, o.o, true)]));
    expect(by["a"]!.scrap).toBe(44);
    expect(by["b-none"]!.scrap).toBe(39);
    expect(by["c-none"]!.scrap).toBe(11);
  });
  it("next tower after the refills: (a) 31, (b) 21; (c) follows whether it advances the count", () => {
    expect(refillCost(m, 10, 3, OPTIONS[0]!.o).nextTower).toBe(31);
    expect(refillCost(m, 10, 3, OPTIONS[2]!.o).nextTower).toBe(21);
    expect(refillCost(m, 10, 3, OPTIONS[4]!.o, true).nextTower).toBe(31);   // (c) advancing the defence count, as (a)
    expect(refillCost(m, 10, 3, OPTIONS[6]!.o, true).nextTower).toBe(21);   // (c) advancing neither, as (b)
  });
  it("k = 5, B = 20: (a) 333, (b) 250, (c) first-k 22 and last-k 168", () => {
    expect(refillCost(m, 20, 5, OPTIONS[0]!.o).scrap).toBe(333);
    expect(refillCost(m, 20, 5, OPTIONS[2]!.o).scrap).toBe(250);
    expect(refillCost(m, 20, 5, OPTIONS[6]!.o, true).scrap).toBe(22);
    expect(refillCost(m, 20, 5, OPTIONS[6]!.o, false).scrap).toBe(168);
  });
});

describe("flags (sheet sections 3, 4, 5)", () => {
  it("afford-late carries the shortfall in seconds; afford-ok none", () => {
    expect(affordRow(100, 112.5)).toEqual({ flag: "afford-late", shortfall: 12.5 });
    expect(affordRow(100, 99)).toEqual({ flag: "afford-ok", shortfall: 0 });
  });
  it("spiral: the refills plus the build cost more than the scrap on hand under (a), where another option would fit", () => {
    expect(spiralFlag(120, 80, 100)).toBe(true);
    expect(spiralFlag(120, 110, 100)).toBe(false);                    // both do not fit: not a spiral of (a)
    expect(spiralFlag(90, 60, 100)).toBe(false);                      // (a) fits
  });
  it("commander-busy when the trips exceed the window", () => {
    expect(busyFlag(30, 20)).toBe(true);
    expect(busyFlag(10, 20)).toBe(false);
  });
});

describe("runLevel on Level 10 (smoke: deterministic, deaths cost scrap, option (a) is the sim's rule)", () => {
  const m = L10(), fit = defaultFit(), chain = chainTimes(chainIn());
  const cfg = (o: (typeof OPTIONS)[number]["o"]) => ({ m, fit, skill: 0.982, option: o, g0: 3, bank0: 10, path: "walkupInside" as const, chain, padDistU: 100, settlerInsideTicks: 462, admitTicks: 1, lagS: 2 });
  it("same input, same output; the ledger prices are the sim's padCost on the running count", () => {
    const a1 = runLevel(cfg(OPTIONS[0]!.o)), a2 = runLevel(cfg(OPTIONS[0]!.o));
    expect(JSON.stringify(a1)).toBe(JSON.stringify(a2));
    const g = a1.ledger.filter((p) => p.kind === "guard" || p.kind === "refill");
    expect(g.length).toBeGreaterThanOrEqual(3);
    expect(a1.qEnd).toBeGreaterThanOrEqual(3);
  });
  it("(c) never charges more than (a) for the same refills", () => {
    const a = runLevel(cfg(OPTIONS[0]!.o)), c = runLevel(cfg(OPTIONS[6]!.o));
    if (a.spentRefillsTotal > 0) expect(c.spentRefillsTotal).toBeLessThanOrEqual(a.spentRefillsTotal);
  });
});

describe("income haircut and afford flags on Level 10 (S5 tables)", () => {
  const m = L10(), fit = defaultFit(), chain = chainTimes(chainIn());
  const cfg = (extra: object = {}) => ({ m, fit, skill: 0.982, option: OPTIONS[0]!.o, g0: 3, bank0: 10, path: "walkupInside" as const, chain, padDistU: 100, settlerInsideTicks: 462, admitTicks: 1, lagS: 34.3, ...extra });
  it("pickShare scales the income: half the share, half the collected scrap by the last wave start", () => {
    const full = runLevel(cfg()), half = runLevel(cfg({ pickShare: 0.5 })), last = (r: ReturnType<typeof runLevel>) => r.waves[r.waves.length - 1]!.collected;
    expect(last(full)).toBeGreaterThan(0);
    expect(last(half)).toBeLessThan(last(full) * 0.75);
    expect(full.waves.every((w, i) => i === 0 || w.collected >= full.waves[i - 1]!.collected)).toBe(true);
  });
  it("scrapAt rebuilds bank + arrived income - asked purchases; timeToCover is monotone in the cost", () => {
    const c = cfg(), r = runLevel(c);
    expect(scrapAt(r, c, 0)).toBe(10 - r.ledger.filter((p) => p.asked <= 0).reduce((s, p) => s + p.price, 0));
    const t5 = timeToCover(r, c, () => false, 5), t60 = timeToCover(r, c, () => false, 60);
    expect(t60).toBeGreaterThanOrEqual(t5);
  });
  it("affordSteps: zero steps is afford-ok; a cost beyond all income is afford-late with an infinite shortfall", () => {
    const c = cfg(), r = runLevel(c), order = [{ padId: m.towers[0]!.ids[0]! }];
    expect(affordSteps(m, r, c, 1, order, 0, 0, 0, 80).flag).toBe("afford-ok");
    const huge = affordSteps(m, r, { ...c, bank0: 0, lagS: 34.3 }, 1, order, 0, 400, 0, 80);
    expect(huge.flag).toBe("afford-late");
    expect(huge.shortfall).toBe(Infinity);
  });
});

describe("S7 fix D: guard fire in shots, reach lead, rehire schedule (Level 10)", () => {
  const m = L10(), fit = defaultFit(), chain = chainTimes(chainIn());
  const cfg = (o: Record<string, unknown> = {}) => ({ m, fit, skill: 0.982, option: OPTIONS[0]!.o, g0: 3, bank0: 10, path: "walkupInside" as const, chain, padDistU: 100, settlerInsideTicks: 462, admitTicks: 1, lagS: 2, build: false, ...o });
  it("a shot hits the front guard only; the overkill is lost (15 hp guard: 8 raider shots of 2)", () => {
    const posts: (Guard | null)[] = [{ hp: 15, price: 1 }, { hp: 15, price: 1 }];
    for (let i = 0; i < 7; i++) expect(hitFront(posts, 2)).toEqual([]);
    expect(hitFront(posts, 2)).toEqual([0]);
    expect(posts[1]!.hp).toBe(15);
  });
  it("raider vs guard: one shot every 1.5 s landing 2; outranges the guards by 25 u at 36 u/s -> 0.69 s lead (sim: 0.73 s)", () => {
    const r = guardFireOf(m, "raider_humanoid");
    expect(r.period).toBeCloseTo(1.5, 2); expect(r.landed).toBe(2); expect(r.fireDelay).toBe(0); expect(r.serveDelay).toBeCloseTo(25 / 36, 2);
    expect(guardFireOf(m, "creature").serveDelay).toBe(0);                // the guards outrange a creature: it is shot first
  });
  it("guards only, wave 1 (raiders): shots lose all 3 guards (sim 3 in 6 of 6), continuous fire loses 1 (the S5 rule)", () => {
    expect(runLevel(cfg()).waves[1]!.deaths.length).toBe(3);
    expect(runLevel(cfg({ fire: "continuous" })).waves[1]!.deaths.length).toBe(1);
  });
  it("jit rehire: the replacement is on its post at the next wave start; at death it is not", () => {
    const ws = m.cp.manifest.waves as { t: number }[], j = runLevel(cfg({ rehire: "jit" })), d = runLevel(cfg());
    const s = j.settlers.find((x) => x.created > ws[1]!.t && x.created < ws[2]!.t && Number.isFinite(x.operational))!;
    expect(Math.abs(s.operational - ws[2]!.t)).toBeLessThan(0.1);
    const s2 = d.settlers.find((x) => x.created > ws[1]!.t && x.created < ws[2]!.t && Number.isFinite(x.operational))!;
    expect(s2.operational).toBeLessThan(ws[2]!.t - 5);
  });
});

describe("S7 audit row 21: the pickup trip seconds (Level 10)", () => {
  const m = L10(), fit = defaultFit(), chain = chainTimes(chainIn());
  const cfg = { m, fit, skill: 0.982, option: OPTIONS[0]!.o, g0: 3, bank0: 10, path: "walkupInside" as const, chain, padDistU: 100, settlerInsideTicks: 462, admitTicks: 1, lagS: 2 };
  it("the default is the measured pooled median 1.32 s (18 bot runs, 124 trips), not the assumed 2 x 90 / 155", () => {
    expect(PICKUP_TRIP_S).toBe(1.32);
    expect(PICKUP_TRIP_S).not.toBeCloseTo((2 * 90) / 155, 2);
  });
  it("a wave's busy seconds carry ceil(kills / killsPerTrip) trips of that length: +1 s a trip moves each wave by its trip count", () => {
    const a = runLevel(cfg), b = runLevel({ ...cfg, pickupTripS: PICKUP_TRIP_S + 1 }), c = runLevel({ ...cfg, pickupTripS: PICKUP_TRIP_S, killsPerTrip: 48 });
    expect(JSON.stringify(c)).toBe(JSON.stringify(a));              // the default is the explicit 1.32 s with 48 kills a trip
    a.waves.forEach((w, i) => {
      const trips = Math.ceil(a.kills.filter((k) => k.wave === i).length / 48);
      expect(b.waves[i]!.busyS - w.busyS).toBeCloseTo(trips, 6);
    });
    expect(a.waves.some((w, i) => Math.ceil(a.kills.filter((k) => k.wave === i).length / 48) > 0)).toBe(true);
  });
});

describe("S9b: wave-clear reward is income like the game's (Level 10)", () => {
  const m = L10(), fit = defaultFit(), chain = chainTimes(chainIn());
  const withReward = (n: number): LevelModel => ({ ...m, cp: { ...m.cp, manifest: { ...m.cp.manifest, waves: (m.cp.manifest.waves as object[]).map((w, i) => (i === 0 ? { ...w, reward: n } : w)) } } as typeof m.cp });
  const cfg = (mm: LevelModel) => ({ m: mm, fit, skill: 0.982, option: OPTIONS[0]!.o, bank0: 10, path: "walkupInside" as const, chain, padDistU: 100, settlerInsideTicks: 462, admitTicks: 1, lagS: 2, pickShare: 0.8, build: false, g0: 0 }); // nothing to buy: the fight cannot move, only the income
  it("no reward: no reward rows; reward 14: one row at wave 1's last kill, arriving clear + lag x pickShare, in the run and in scrapAt", () => {
    const a = runLevel(cfg(m)), b = runLevel(cfg(withReward(14)));
    expect(a.rewards).toEqual([]);
    expect(b.rewards.length).toBe(1);
    const last = Math.max(...b.kills.filter((k) => k.wave === 0).map((k) => k.t));
    expect(b.rewards[0]!.wave).toBe(0);
    expect(b.rewards[0]!.t).toBeCloseTo(last, 9);
    expect(b.rewards[0]!.v).toBe(14);
    expect(b.kills).toEqual(a.kills);
    expect(b.ledger).toEqual([]);
    expect(b.waves[1]!.collected - a.waves[1]!.collected).toBeCloseTo(14 * 0.8, 9);
    const c = cfg(withReward(14)), t = b.rewards[0]!.t + c.lagS;
    expect(scrapAt(b, c, t) - scrapAt(a, cfg(m), t)).toBeCloseTo(14 * 0.8, 9);
    expect(scrapAt(b, c, t - 0.01) - scrapAt(a, cfg(m), t - 0.01)).toBeCloseTo(0, 9);
  });
});
