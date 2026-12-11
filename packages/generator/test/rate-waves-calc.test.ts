import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { compile, interleaveTypes, waveSpawnTicks } from "@fo/sim";
import { repin } from "@fo/rater";
import { content, checkManifest, Manifest } from "@fo/content";
// the bots package index does not export these two helpers: read them from its source, as its own tests do
import { beliefWaves } from "../../bots/src/judgment.js";
import { meanSpacing, rateOffsets } from "../../bots/src/defendModel.js";
import { DEFEND_FIT, defendInput, predictRho } from "../src/defendModel.js";
import { pairingTable } from "../src/pairing.js";
import { defaultFit, emptyPlan, kReq, levelModel, runWave, spawnWindow, waveOf, waveSeq } from "../src/windows.js";
import { densityOf, rateCap, scaleDensity, scaleRate, spawnSecondsOf } from "../src/defendProbe.js";
import { GEN } from "../src/build.js";
import { RULE1, leverDenser, scaleShaped } from "../src/defendTune.js";

// S8 part B (outpost-ops#524): the calculators read a rate wave (arrival rate, ramp, interleave). Fixture: s1-L015 wave 1 (21 raiders) with its `gap` deleted and
// `rate: 6, ramp: 5` set. Every expectation is the S8 decision (one schedule, the sim's waveSpawnTicks, read the same way everywhere), not a recorded output.
type Loose = any;
const base = JSON.parse(readFileSync(new URL("../../../levels/packs/s1/s1-L015.json", import.meta.url), "utf8")) as Loose;
const RAIDER = "hostile.raider_humanoid", MITE = "hostile.swarmling";

/** s1-L015 with its wave 1 turned into a rate wave; `only` keeps just that wave. */
function fixture(o: { counts?: Record<string, number>; rate?: number; ramp?: number | undefined; only?: boolean; extra?: Loose } = {}): Loose {
  const m = JSON.parse(JSON.stringify(base)) as Loose;
  const w = { ...m.waves[1] };
  delete w.gap;
  w.rate = o.rate ?? 6;
  if (o.ramp !== undefined || !("ramp" in o)) w.ramp = o.ramp ?? 5;
  if (o.counts) w.counts = o.counts;
  m.waves = o.only ? [w] : [m.waves[0], w, ...m.waves.slice(2)];
  return { ...m, ...(o.extra ?? {}) };
}
const MIX = { [RAIDER]: 21, [MITE]: 10 };

describe("defendInput reads a rate wave", () => {
  const m = fixture({ counts: MIX });
  const inp = defendInput(m, content);
  const w = inp.waves[1]!;
  it("carries rate / ramp, one body per spawn, in the game's interleave order", () => {
    expect(w.rate).toBe(6);
    expect(w.ramp).toBe(5);
    expect(w.bodies.length).toBe(31);
    expect(w.bodies.map((b) => b.type)).toEqual(interleaveTypes(MIX));
    expect(new Set(w.bodies.slice(0, 3).map((b) => b.type)).size).toBeGreaterThan(1); // mixed from the start, not blocks
  });
  it("`at` is the sim's waveSpawnTicks / 30; `gap` is the mean spacing, never the manifest gap", () => {
    const ticks = waveSpawnTicks({ n: 31, gapTicks: 0, rate: 6, ramp: 5, rampFrom: undefined });
    expect(w.at).toEqual(ticks.map((x) => x / 30));
    expect(w.at).toEqual(rateOffsets({ rate: 6, ramp: 5 }, 31));
    expect(w.at![0]).toBe(0);
    for (let j = 1; j < w.at!.length; j++) expect(w.at![j]!).toBeGreaterThan(w.at![j - 1]!);
    expect(w.gap).toBeCloseTo(w.at![30]! / 30, 12);
    expect(w.gap).toBe(meanSpacing(w.at!, 6));
  });
  it("a gap wave is untouched: no rate / at, its own gap", () => {
    const g = inp.waves[0]!;
    expect(g.rate).toBeUndefined();
    expect(g.at).toBeUndefined();
    expect(g.gap).toBe(0.12);
  });
  it("rampFrom is carried and moves the schedule", () => {
    const f = defendInput(fixture({ counts: MIX, extra: {} }), content);
    const m2 = fixture({ counts: MIX }); m2.waves[1].rampFrom = 0.5;
    const g = defendInput(m2, content).waves[1]!;
    expect(g.rampFrom).toBe(0.5);
    expect(g.at![10]!).toBeLessThan(f.waves[1]!.at![10]!); // a faster start reaches spawn 10 sooner
  });
});

describe("predictRho on a rate wave", () => {
  it("a 300-body rate-30 wave: every body is sent (hpTotal exact) though the live cap holds some back", () => {
    const m = fixture({ counts: { [MITE]: 300 }, rate: 30, ramp: undefined, only: true });
    const inp = defendInput(m, content);
    const hp = inp.waves[0]!.bodies[0]!.hp;
    expect(inp.waves[0]!.bodies.length).toBe(300);
    const r = predictRho(inp, DEFEND_FIT, 1);
    expect(r.hpTotal).toBe(300 * hp);
    expect(r.hpDealt).toBeLessThanOrEqual(r.hpTotal + 1e-9);
    const fight = predictRho(inp, DEFEND_FIT, 1, { fight: true });
    expect(fight.hpTotal).toBe(300 * hp);
    // the volume probe in the fight model scales the rate (x vol, at most 30) and the copies: 2 x the bodies
    expect(predictRho(inp, DEFEND_FIT, 1, { fight: true, volume: 2 }).hpTotal).toBe(600 * hp);
  });
  it("is deterministic and bounded on the mixed ramped wave", () => {
    const inp = defendInput(fixture({ counts: MIX }), content);
    const a = predictRho(inp, DEFEND_FIT, 1), b = predictRho(inp, DEFEND_FIT, 1);
    expect(a.rho).toBe(b.rho);
    expect(a.rho).toBeGreaterThanOrEqual(0);
    expect(a.hpTotal).toBeGreaterThan(0);
  });
});

describe("beliefWaves carries a seen rate wave's rate", () => {
  const inp = defendInput(fixture({ counts: MIX }), content);
  it("waves to come after a rate wave stream the same way: its rate, ramp, an interleaved mix and their own schedule", () => {
    const b = beliefWaves(inp.waves, 2, ["e"], null, false, content);
    for (const k of [2, 3]) {
      const w = b[k]!;
      expect(w.rate).toBe(6);
      expect(w.ramp).toBe(5);
      expect(w.at).toHaveLength(w.bodies.length);
      expect(w.at).toEqual(rateOffsets({ rate: 6, ramp: 5 }, w.bodies.length));
      expect(w.gap).toBe(meanSpacing(w.at!, 6));
    }
    expect(b[1]).toBe(inp.waves[1]); // waves already seen are as they were
  });
  it("after gap waves only, the believed waves stay gap waves", () => {
    const b = beliefWaves(inp.waves, 1, ["e"], null, false, content);
    expect(b.slice(1).every((w) => w.rate === undefined && w.at === undefined)).toBe(true);
  });
});

describe("windows: waveOf / waveSeq / spawnWindow / runWave", () => {
  const m0 = repin(fixture({ counts: MIX })) as Loose;
  const cp = compile(m0);
  const lm = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: "s1-L015-rate" }), "s1-L015-rate");
  const short = (c: Record<string, number>): Record<string, number> => c;

  it("waveOf: offsets are waveSpawnTicks, order is interleaveTypes, no wave `gap` involved", () => {
    const w = waveOf(lm, 1);
    expect(w.offsets).toEqual(waveSpawnTicks({ n: 31, gapTicks: 0, rate: 6, ramp: 5, rampFrom: undefined }));
    expect(w.order).toEqual(interleaveTypes(short(Object.fromEntries(w.counts))));
    expect(w.order).toHaveLength(31);
    expect(w.counts.reduce((a, [, n]) => a + n, 0)).toBe(31);
    expect(waveOf(lm, 0).offsets).toBeUndefined(); // a gap wave keeps its gap schedule
  });
  it("waveOf scan row: gapTicks g sets the peak rate 30 / g, the ramp is kept (row 1 = rate 30)", () => {
    for (const g of [1, 3, 10]) {
      const w = waveOf(lm, 1, 1, g);
      expect(w.gapTicks).toBe(g);
      expect(w.offsets).toEqual(waveSpawnTicks({ n: 31, gapTicks: 0, rate: 30 / g, ramp: 5, rampFrom: undefined }));
    }
    const flat = fixture({ counts: { [RAIDER]: 40 }, ramp: undefined });
    const cp2 = compile(repin(flat) as Loose);
    const lm2 = levelModel(cp2, defendInput(flat, content), pairingTable(cp2, { level: "s1-L015-flat" }), "s1-L015-flat");
    expect(waveOf(lm2, 1, 1, 1).offsets).toEqual(Array.from({ length: 40 }, (_, j) => j)); // one per tick
  });
  it("waveOf scales the counts and rebuilds the schedule for them", () => {
    const w = waveOf(lm, 1, 2);
    expect(w.counts.reduce((a, [, n]) => a + n, 0)).toBe(62);
    expect(w.offsets).toHaveLength(62);
    expect(w.order).toHaveLength(62);
  });
  it("waveSeq: the seq is the order, at(j) = offset / 30, the span is the last offset; it throws when counts were edited after waveOf", () => {
    const w = waveOf(lm, 1), S = waveSeq(w);
    expect(S.seq).toEqual(w.order);
    expect(S.at(5)).toBe(w.offsets![5]! / 30);
    expect(S.spanS).toBe(w.offsets![30]! / 30);
    const edited = waveOf(lm, 1);
    edited.counts[0]![1] += 1;
    expect(() => waveSeq(edited)).toThrow(/does not match its counts/);
    const gapW = waveSeq(waveOf(lm, 0));
    expect(gapW.at(2)).toBeCloseTo((2 * 4) / 30, 12); // gap waves: j x gapTicks / 30 (0.12 s = 4 ticks)
  });
  it("spawnWindow / kReq take the offsets: the window is the last offset / 30", () => {
    const off = [0, 3, 7, 30];
    expect(spawnWindow(4, 999, off)).toBeCloseTo(1, 12);
    expect(spawnWindow(4, 3)).toBeCloseTo(9 / 30, 12); // no offsets: (n-1) x gap / 30
    expect(kReq(4, 999, 2, off)).toBeCloseTo(4 / (1 + 2), 12);
    expect(kReq(4, 999, 0.5, off)).toBeCloseTo(Math.max(4 / 1.5, 2), 12); // the 1 / dwell floor
  });
  for (const decoys of [true, false]) {
    it(`runWave (fit.decoys ${decoys}): spawnS is the last offset / 30`, () => {
      const fit = { ...defaultFit(), decoys };
      const w = waveOf(lm, 1);
      const o = runWave(lm, fit, 1, emptyPlan(lm), w);
      expect(o.spawnS).toBeCloseTo(w.offsets![w.offsets!.length - 1]! / 30, 12);
      expect(o.spawnS).toBeGreaterThan(waveOf(lm, 1, 1, 1).offsets!.at(-1)! / 30); // slower than the cap rate
    });
  }
});

describe("defendProbe density helpers", () => {
  it("rateCap: 30 / the largest mode rateScale for the wave (rateScale 2 -> 15, per-wave array honoured)", () => {
    expect(rateCap({}, 0)).toBe(30);
    expect(rateCap({ modes: { cadet: { rateScale: 2 } } }, 1)).toBe(15);
    expect(rateCap({ modes: { cadet: { rateScale: 2 }, captain: { rateScale: 3 } } }, 1)).toBe(10);
    expect(rateCap({ modes: { captain: { rateScale: [1, 2] } } }, 0)).toBe(30);
    expect(rateCap({ modes: { captain: { rateScale: [1, 2] } } }, 1)).toBe(15);
    expect(rateCap({ modes: { captain: { rateScale: 0.5 } } }, 1)).toBe(30); // a slower mode never lifts the cap
  });
  it("scaleRate / scaleDensity: a rate wave scales `rate` (x m, to 1/1000, capped) and never gets a `gap`", () => {
    expect(scaleRate(6, 2)).toBe(12);
    expect(scaleRate(6, 10)).toBe(30);
    expect(scaleRate(6, 10, 15)).toBe(15);
    expect(scaleRate(1 / 3, 1)).toBe(0.333);
    const w: Loose = { rate: 6, ramp: 5, counts: {} };
    scaleDensity(w, densityOf(w), 2);
    expect(w.rate).toBe(12);
    expect(w.ramp).toBe(5);
    expect("gap" in w).toBe(false);
    scaleDensity(w, { rate: 6 }, 10, rateCap({ modes: { cadet: { rateScale: 2 } } }, 0));
    expect(w.rate).toBe(15);
    expect("gap" in w).toBe(false);
  });
  it("scaleDensity on a gap wave divides `gap` and never writes `rate`", () => {
    const w: Loose = { gap: 0.5, counts: {} };
    scaleDensity(w, densityOf(w), 2);
    expect(w.gap).toBe(0.25);
    expect("rate" in w).toBe(false);
    expect(densityOf({})).toEqual({});
  });
  it("spawnSecondsOf: a rate wave's schedule (last offset / 30), a gap wave n x gap", () => {
    const counts = MIX;
    const last = waveSpawnTicks({ n: 31, gapTicks: 0, rate: 6, ramp: 5, rampFrom: undefined }).at(-1)! / 30;
    expect(spawnSecondsOf({ rate: 6, ramp: 5 }, counts)).toBe(last);
    expect(spawnSecondsOf({ gap: 0.5 }, counts)).toBeCloseTo(15.5, 12);
    expect(spawnSecondsOf({ rate: 12, ramp: 5 }, counts)).toBeLessThan(last);
  });
  it("checkManifest passes after scaleDensity on a rate wave (rate x rateScale stays within 30)", () => {
    const m = fixture({ counts: MIX, extra: { modes: { cadet: { rateScale: 2 } } } });
    expect(() => checkManifest(Manifest.parse(m), content)).not.toThrow();
    const w = m.waves[1];
    scaleDensity(w, densityOf(w), 50, rateCap(m, 1)); // far past the cap: stops at 15
    expect(w.rate).toBe(15);
    expect("gap" in w).toBe(false);
    expect(() => checkManifest(Manifest.parse(m), content)).not.toThrow();
    // the same product without the cap is what the validator rejects
    w.rate = 16;
    expect(() => checkManifest(Manifest.parse(m), content)).toThrow(/rateScale/);
  });
});

describe("leverDenser on a rate wave", () => {
  it("raises `rate` until the largest ladder size fits the spawn bound, writes no `gap`, stays valid", () => {
    const m = fixture({ counts: { [RAIDER]: 5 }, rate: 0.3 });
    const w = m.waves[1];
    const note = leverDenser(m, 1, content, 20);
    expect(note).toMatch(/denser: wave 1 rate 0\.3 ->/);
    expect(w.rate).toBeGreaterThan(0.3);
    expect(w.rate).toBeLessThanOrEqual(30);
    expect("gap" in w).toBe(false);
    expect(w.ramp).toBe(5);
    // the written rate fits the bound at the top size, a thousandth lower does not (bisection to 1/1000)
    const top = Math.max(20, ...RULE1.ladderExtend);
    const counts = scaleShaped({ [RAIDER]: 5 }, top, content);
    expect(spawnSecondsOf(w, counts)).toBeLessThanOrEqual(RULE1.spawnSecondsMax);
    expect(spawnSecondsOf({ ...w, rate: w.rate - 0.001 }, counts)).toBeGreaterThan(RULE1.spawnSecondsMax);
    expect(() => checkManifest(Manifest.parse(m), content)).not.toThrow();
  });
  it("stops at 1 / minGap when the top size cannot fit the bound (as a gap wave stops at minGap), and says so", () => {
    const m = fixture({ counts: { [RAIDER]: 21 }, rate: 0.3 }); // 21 x 64 = 1344 attackers: 270 s even at the fastest allowed rate
    const note = leverDenser(m, 1, content, 20);
    expect(m.waves[1].rate).toBe(1 / GEN.defendWaves.minGap);
    expect(note).toMatch(/the closest to the 120 s spawn bound/);
    expect("gap" in m.waves[1]).toBe(false);
  });
  it("stays within the mode rate cap (rateScale 10 -> rate at most 3, below 1 / minGap)", () => {
    const m = fixture({ counts: { [RAIDER]: 21 }, rate: 0.01, extra: { modes: { cadet: { rateScale: 10 } } } });
    leverDenser(m, 1, content, 20);
    expect(m.waves[1].rate).toBe(3);
    expect("gap" in m.waves[1]).toBe(false);
    expect(() => checkManifest(Manifest.parse(m), content)).not.toThrow();
  });
  it("returns null when the wave already fits (no change)", () => {
    const m = fixture({ counts: { [RAIDER]: 21 }, rate: 20, ramp: undefined });
    expect(leverDenser(m, 1, content, 20)).toBeNull();
    expect(m.waves[1].rate).toBe(20);
  });
});
