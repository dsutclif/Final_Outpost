import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { content } from "@fo/content";
import { CAP_SECONDS, COUNTER_PAD_MARGIN_S, FLAT_PEAK_LIVE, MODE_GRID, PAD_ROUNDS, PREP_MAX_S, PREP_STEP_S, STOCK_MAX_ADD, budgetBefore, counterPads, modeManifest, rewardShortfalls, spawnEnd, tuneDefend, type StandInRun } from "../src/defendTune.js";
import { calcOf, calcRewardRuns, dropOf, mixStep, modeScaleSeed, modeSkill, seedRate, type RewardRun, type SeedCell } from "../src/rateSeed.js";
import { buildWants } from "../src/replacement.js";
import type { SoftCounter } from "../src/counterCheck.js";

// S9a (outpost-ops#525, plan S9-plan.md sections 3, 5, 7): the rate tuner's units. Every sim and calculator call is injected: nothing is played here.
type Loose = Record<string, any>;
const MITE = "hostile.swarmling", RAIDER = "hostile.raider_humanoid", WARLORD = "hostile.boss_armoured";
const drop = (t: string): number => Number(content.hostiles[t]?.drops?.["res.salvage"] ?? 0);

/** A 4-wave defend level whose last wave is a scored swarm wave (the drone counter), then a warlord wave; gap waves (the tuner must replace the gap by a rate). */
function level(): Loose {
  const tower = (id: string, wave?: number): Loose => ({ id, type: "pad.build", build: "struct.ranged_defense", cost: { "res.salvage": 5 }, at: [0, 0], ...(wave ? { requires: { wave } } : {}) });
  return {
    id: "t-rates", family: "defend", params: { "pads.defenceGrowth": 1.15 },
    entities: [
      { id: "pile", type: "node.salvage_pile", at: [0, 0], stock: 80 },
      { id: "train", type: "pad.hire", role: { role: "role.defender" }, cost: { "res.salvage": 3 }, at: [0, 0] },
      tower("t1"), tower("t2"), tower("t3", 1), tower("t4", 1), tower("t5", 1), tower("t6", 1),
      { id: "bay", type: "pad.build", build: "struct.barracks.t2", cost: { "res.salvage": 25 }, at: [0, 0] },
    ],
    waves: [
      { t: 20, gap: 0.7, shape: "swarm", counts: { [MITE]: 70 } },
      { t: 80, gap: 0.2, shape: "raider", counts: { [RAIDER]: 10 } },
      { t: 200, gap: 0.3, shape: "swarm", counts: { [MITE]: 80, [RAIDER]: 20 } },
      { t: 320, gap: 0.3, shape: "warlord", counts: { [WARLORD]: 3, "hostile.creature": 100 } },
    ],
    modes: { cadet: { waveScale: 2 } },
    goal: { type: "turret_level", n: 3 },
    objectives: [{ id: "main", kind: "turret_level", params: { n: 3 } }],
  };
}
const soft = (k: number, ratio: number, o: Partial<SoftCounter> = {}): SoftCounter => ({
  k, shape: "swarm", axis: "s7", counter: "drones_first", baseRate: 3,
  holds: { drones_first: { s: 4, rate: 8, censored: null, points: [] }, turrets_first: { s: 4 / ratio, rate: 8 / ratio, censored: null, points: [] }, guards_first: { s: 1, rate: 2, censored: null, points: [] } },
  bestWrong: "turrets_first", ratio, pass: ratio >= 1.25, untestable: false, runs: 12, ...o,
});
const base = { repin: false, gate: false, modes: false, need: () => undefined } as const;
const win = (stars = 3): StandInRun => ({ won: true, stars, scorable: true });

describe("seedRate: the rate seed from the calculator window and the counter's hold", () => {
  const cell = (lo: number | null, hi: number | null, flags: string[] = []): SeedCell => ({ lambdaLow: lo, lambdaHigh: hi, flags });
  it("window: the geometric middle of [lambdaLow, lambdaHigh]", () => {
    const s = seedRate(cell(2, 8), { gapRate: 5 });
    expect(s.by).toBe("window");
    expect(s.r0).toBeCloseTo(4, 12);
    expect(s.calc).toBeCloseTo(4, 12);
  });
  it("free wave (the counter never has to buy): lambdaHigh / 1.25", () => {
    const s = seedRate(cell(null, 10, ["free"]), { gapRate: 5 });
    expect(s.by).toBe("free");
    expect(s.r0).toBeCloseTo(8, 12);
    expect(s.flags).toContain("free");
  });
  it("the hold bounds the seed: min(calc, H(counter) / 1.25)", () => {
    const s = seedRate(cell(2, 8), { hCtr: 4, gapRate: 5 });
    expect(s.r0).toBeCloseTo(3.2, 12);
    expect(s.by).toBe("hold");
    expect(s.holdBound).toBeCloseTo(3.2, 12);
    expect(seedRate(cell(2, 8), { hCtr: 20, gapRate: 5 }).by).toBe("window");
  });
  it("sim-only (no window): the hold / 1.25 when measured, else the file's own rate", () => {
    const sim = cell(null, null, ["sim-only: drones", "no-window"]);
    const a = seedRate(sim, { hCtr: 10, gapRate: 5 });
    expect(a.by).toBe("hold");
    expect(a.r0).toBeCloseTo(8, 12);
    expect(a.flags).toContain("no-window");
    const b = seedRate(sim, { gapRate: 5 });
    expect(b.by).toBe("gap");
    expect(b.r0).toBe(5);
    expect(seedRate(null, { gapRate: 4.2 }).r0).toBe(4.2);
  });
  it("clamped to [0.5, 30]", () => {
    expect(seedRate(cell(100, 400), { gapRate: 5 }).r0).toBe(30);
    expect(seedRate(cell(0.01, 0.04), { gapRate: 5 }).r0).toBe(0.5);
    expect(seedRate(cell(100, 400), { gapRate: 5 }).flags.some((f) => f.startsWith("clamped"))).toBe(true);
  });
  it("modeScaleSeed: the median ratio over waves that have both seeds; 1 when none does", () => {
    expect(modeScaleSeed([{ mode: 2, pilot: 4 }, { mode: 9, pilot: 3 }, { mode: 3, pilot: 4 }])).toBeCloseTo(0.75, 12);
    expect(modeScaleSeed([{ mode: null, pilot: 4 }, { mode: 3, pilot: null }])).toBe(1);
  });
});

describe("mix dial: drop value is kept, warlords are never touched", () => {
  it("moves 10% of the drop value toward the preferred type and keeps the drop total within one drop", () => {
    const counts = { [MITE]: 80, [RAIDER]: 20, [WARLORD]: 3 };
    const after = mixStep(counts, RAIDER, drop, 0.1);
    expect(after[RAIDER]!).toBeGreaterThan(20);
    expect(after[MITE]!).toBeLessThan(80);
    expect(after[WARLORD]).toBe(3);
    const d0 = dropOf(counts, content), d1 = dropOf(after, content);
    expect(Math.abs(d1 - d0)).toBeLessThanOrEqual(drop(RAIDER) / 2 + 1e-9);
    expect(counts[MITE]).toBe(80); // the input is not mutated
  });
  it("a warlord is never the preferred type; a type with no drop value is not moved toward", () => {
    const counts = { [MITE]: 10, [WARLORD]: 2 };
    expect(mixStep(counts, WARLORD, drop)).toEqual(counts);
    expect(mixStep(counts, "hostile.nope", drop)).toEqual(counts);
  });
});

describe("tuneDefend (rates): the seeded rates are written, never a gap, never new counts", () => {
  const fakeCell = (_m: Loose, _k: number, mode: string): SeedCell => (mode === "pilot" ? { lambdaLow: 2, lambdaHigh: 8, flags: [] } : { lambdaLow: 1, lambdaHigh: 4, flags: [] });
  it("writes `rate` on every wave, deletes `gap`, keeps every count (the warlord count included), and removes modes.*.waveScale", () => {
    const m0 = level();
    const r = tuneDefend(m0, content, { ...base, seedCell: fakeCell, soft: (_m, k) => soft(k, 2) });
    const ws = r.manifest["waves"] as Loose[];
    ws.forEach((w, k) => {
      expect("gap" in w, `wave ${k} gap`).toBe(false);
      expect(w["rate"], `wave ${k} rate`).toBeGreaterThan(0);
      expect(w["rate"], `wave ${k} rate`).toBeLessThanOrEqual(30);
      expect(w["counts"], `wave ${k} counts`).toEqual(m0.waves[k].counts);
    });
    expect(ws[3]!["counts"][WARLORD]).toBe(3);
    expect(r.manifest["modes"]?.cadet?.waveScale).toBeUndefined();
    expect(r.calls.some((c) => c.includes("waveScale removed"))).toBe(true);
    expect(r.pool).toBeUndefined();
  });
  it("the scored wave's rate is the window's middle (4/s) bounded by H(counter) / 1.25 (8 / 1.25 = 6.4: not binding), then never above the hold", () => {
    const r = tuneDefend(level(), content, { ...base, seedCell: fakeCell, soft: (_m, k) => soft(k, 2) });
    const sw = r.waves.filter((w) => w.scored);
    expect(sw.length).toBeGreaterThan(0);
    for (const w of sw) { expect(w.seed.by).toBe("window"); expect(w.rate).toBeCloseTo(4, 3); expect(w.cap).toBeCloseTo(8, 12); }
    // a hold of 2/s binds the seed to 1.6/s and the cap to 2/s
    const lo = tuneDefend(level(), content, { ...base, seedCell: fakeCell, soft: (_m, k) => soft(k, 2, { holds: { ...soft(k, 2).holds, drones_first: { s: 1, rate: 2, censored: null, points: [] } } }) });
    for (const w of lo.waves.filter((x) => x.scored)) { expect(w.seed.by).toBe("hold"); expect(w.rate).toBeCloseTo(1.6, 3); expect(w.cap).toBeCloseTo(2, 12); }
  });
  it("a soft-counter failure that no mix step repairs pools the slot and restores the counts", () => {
    const m0 = level();
    const r = tuneDefend(m0, content, { ...base, seedCell: fakeCell, soft: (_m, k) => soft(k, k === 2 ? 1.0 : 2), prefer: () => RAIDER });
    expect(r.pool).toMatch(/^rates pool: wave 2 \(swarm\): ratio 1.00 < 1.25 after 3 mix steps/);
    const w = r.waves.find((x) => x.pool)!;
    expect(w.k).toBe(2);
    expect(w.mix).toHaveLength(3);
    expect((r.manifest["waves"] as Loose[])[w.k]!["counts"]).toEqual(m0.waves[w.k].counts);
  });
  it("a mix step that repairs the ratio ships: counts moved toward the preferred type, drop within one drop, no pool", () => {
    const m0 = level();
    let calls = 0;
    const r = tuneDefend(m0, content, { ...base, seedCell: fakeCell, prefer: () => RAIDER, soft: (x, k) => { const n = (x["waves"][k].counts[RAIDER] ?? 0); calls++; return soft(k, k !== 2 || n > 20 ? 1.5 : 1.0); } });
    expect(calls).toBeGreaterThan(1);
    expect(r.pool).toBeUndefined();
    const w = r.waves.find((x) => x.mix.length > 0)!;
    expect(w.mix.length).toBeLessThanOrEqual(3);
    const after = (r.manifest["waves"] as Loose[])[w.k]!["counts"] as Record<string, number>;
    expect(after[RAIDER]!).toBeGreaterThan(20);
    expect(after[WARLORD]).toBeUndefined();
    expect(Math.abs(dropOf(after, content) - dropOf(m0.waves[w.k].counts, content))).toBeLessThanOrEqual(drop(RAIDER) / 2 + 1e-9);
  });
});

describe("tuneDefend (rates): the mode rows and rateScale", () => {
  const cell = (_m: Loose, _k: number, _mode: string): SeedCell => ({ lambdaLow: 2, lambdaHigh: 8, flags: [] });
  /** A stand-in that clears while the level's highest effective rate (on the mode's overlay) is within a per-mode limit. */
  const byRate = (limit: Record<string, number>, stars = 3) => (x: Loose, mode: string): StandInRun => {
    const top = Math.max(...(modeManifest(x, mode as any)["waves"] as Loose[]).map((w) => Number(w["rate"])));
    return top <= limit[mode]! + 1e-9 ? win(stars) : { won: false, stars: 0, scorable: true };
  };
  it("the Cadet row is 0.95 clear, 0.90 two stars, 0.80 three stars", () => {
    expect(MODE_GRID.cadet).toMatchObject({ bot: "weak", clear: 0.95, star2: 0.9, star3: 0.8 });
    expect(MODE_GRID.pilot).toMatchObject({ clear: 0.9, star2: 0.7, star3: 0.5 });
    expect(MODE_GRID.captain).toMatchObject({ clear: 0.8, star2: 0.5, star3: 0.3 });
  });
  it("searches the Pilot f and a rateScale per mode; every mode's effective rate stays <= 30 (the bound is 30 / max rate)", () => {
    const r = tuneDefend(level(), content, { ...base, modes: true, seedCell: cell, soft: (_m, k) => soft(k, 2), modeMinRuns: 2, modeMaxRuns: 2, standIn: byRate({ cadet: 3, pilot: 6, captain: 10 }) });
    const rates = (r.manifest["waves"] as Loose[]).map((w) => Number(w["rate"]));
    const mx = Math.max(...rates);
    expect(r.scale.pilot!.value).toBeGreaterThan(0);
    for (const md of ["cadet", "captain"] as const) {
      const s = r.scale[md]!;
      expect(s.max).toBeLessThanOrEqual(30 / mx + 1e-9);
      expect(s.value).toBeLessThanOrEqual(s.max + 1e-9);
      expect(Number(r.manifest["modes"][md].rateScale) * mx).toBeLessThanOrEqual(30 + 1e-6);
    }
    // each mode's final rate is within its stand-in's limit and the row passes
    expect(Number(r.manifest["modes"].cadet.rateScale)).toBeLessThan(Number(r.manifest["modes"].captain.rateScale));
    expect(r.modes!.map((x) => x.pass)).toEqual([true, true, true]);
    expect(r.modes!.every((x) => x.rowPass)).toBe(true);
    // counts and gaps are untouched by the search
    expect((r.manifest["waves"] as Loose[]).every((w) => !("gap" in w))).toBe(true);
    expect((r.manifest["waves"] as Loose[])[3]!["counts"][WARLORD]).toBe(3);
  });
  it("star rows gate a mode: a stand-in that clears with 1 star fails every row, the search bottoms out and the slot warns", () => {
    const r = tuneDefend(level(), content, { ...base, modes: true, seedCell: cell, soft: (_m, k) => soft(k, 2), modeMinRuns: 2, modeMaxRuns: 2, standIn: (_x, _mode) => win(1) });
    expect(r.modes!.every((x) => x.starPass === false && !x.rowPass)).toBe(true);
    expect(r.scale.pilot!.censored).toBe("lo");
    expect(r.warnings.some((w) => w.startsWith("MODE pilot: row not met") && w.includes("stars"))).toBe(true);
    // with the star rows off the same stand-in passes the clear row
    const off = tuneDefend(level(), content, { ...base, modes: true, starRows: false, seedCell: cell, soft: (_m, k) => soft(k, 2), modeMinRuns: 2, modeMaxRuns: 2, standIn: (_x, _mode) => win(1) });
    expect(off.modes!.every((x) => x.starPass === null && x.rowPass)).toBe(true);
  });
  it("the live-cap seconds and peak-live allowances gate a row (Captain 5 s; peak 200)", () => {
    expect(CAP_SECONDS).toEqual({ cadet: 0, pilot: 0, captain: 5 });
    const capped = (_x: Loose, _mode: string): StandInRun => ({ ...win(3), d: { peakLive: 250, capSeconds: 0, waveOfDeath: -1, goalUnmet: false, guardsAtWarlord: 2, econ: [], buys: [] } as any });
    const r = tuneDefend(level(), content, { ...base, modes: true, seedCell: cell, soft: (_m, k) => soft(k, 2), modeMinRuns: 2, modeMaxRuns: 2, standIn: capped });
    expect(r.modes!.every((x) => !x.peakOk && !x.rowPass)).toBe(true);
  });
});

describe("counterPads with the calculator's need", () => {
  it("the pads of the wave's counter that open late are opened at the level start, and the need is the calculator's (injected)", () => {
    const m = level();
    const rows = counterPads(m, content, { 1: 4 }, true);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ k: 1, counter: "turrets_first", need: 4, first: true });
    expect(rows[0]!.opened.length).toBeGreaterThan(0);
    const wave = (id: string): number | undefined => m.entities.find((x: Loose) => x.id === id).requires?.wave;
    for (const id of ["t1", "t2", "t3", "t4"]) expect(wave(id), id).toBeUndefined(); // the four the need names
    for (const id of ["t5", "t6"]) expect(wave(id), id).toBe(1); // the rest keep their unlock
    expect(counterPads(level(), content, {}, false)).toEqual([]); // no need, no row
  });
  it("tuneDefend takes the need from its `need` option and re-checks the pads at the final rates", () => {
    const r = tuneDefend(level(), content, { ...base, need: (_m, k) => (k === 1 ? 4 : undefined), seedCell: () => null });
    expect(r.pads.need).toEqual({ 1: 4 });
    expect(r.pads.applied[0]!.need).toBe(4);
    expect(r.pads.final[0]!.k).toBe(1);
    expect(COUNTER_PAD_MARGIN_S).toBe(15);
  });
});

describe("S9b-tune: warlord levers (prep time, pile stock), pre-mortem 3, the pad lever at the final rates", () => {
  const cell = (_m: Loose, _k: number, _mode: string): SeedCell => ({ lambdaLow: 2, lambdaHigh: 8, flags: [] });
  const opts = { ...base, modes: true, seedCell: cell, soft: (_m: Loose, k: number) => soft(k, 2), modeMinRuns: 2, modeMaxRuns: 2 };
  const rec = (o: Loose): any => ({ peakLive: 10, capSeconds: 0, waveOfDeath: -1, goalUnmet: false, guardsAtWarlord: 2, econ: [], buys: [], ...o });
  const lostOnWarlord = (bank: number): StandInRun => ({ won: false, stars: 0, scorable: true, d: rec({ waveOfDeath: 3, guardsAtWarlord: 0, econ: [{ earned: 0, spent: 0, bank: 0 }, null, null, { earned: 50, spent: 20, bank }], buys: ["0:tower", "1:tower"] }) });
  it("prep time: losses on the warlord wave with the bank above the guards' price delay the warlord wave in 15 s steps; counts never change", () => {
    const r = tuneDefend(level(), content, { ...opts, standIn: (x) => (Number(x["waves"][3].t) >= 350 ? { ...win(3), d: rec({}) } : lostOnWarlord(100)) });
    expect(PREP_STEP_S).toBe(15);
    expect(r.prep).toMatchObject({ seconds: 30, stock: 0 });
    expect(r.manifest["waves"][3].t).toBe(350);
    expect(r.manifest["waves"][3].counts).toEqual({ [WARLORD]: 3, "hostile.creature": 100 });
    expect(r.modes!.every((x) => x.rowPass)).toBe(true);
    expect(r.modes!.every((x) => x.warlordLoss!.poor === 0)).toBe(true);
  });
  it("pile stock: losses on the warlord wave with the bank below the missing guards' price raise each pile's stock first", () => {
    const r = tuneDefend(level(), content, { ...opts, standIn: (x) => (Number(x["entities"][0].stock) >= 88 ? { ...win(3), d: rec({}) } : lostOnWarlord(2)) });
    expect(r.prep).toMatchObject({ seconds: 0, stock: 8 });
    expect(r.manifest["entities"][0].stock).toBe(88);
    expect(r.manifest["waves"][3].t).toBe(320);
  });
  it("the levers stop at their caps (prep 60 s, stock +16) and the row stays failed", () => {
    const r = tuneDefend(level(), content, { ...opts, standIn: () => lostOnWarlord(100) });
    expect(r.prep).toMatchObject({ seconds: PREP_MAX_S, stock: STOCK_MAX_ADD });
    expect(r.manifest["waves"][3].t).toBe(320 + PREP_MAX_S);
    expect(r.modes!.some((x) => !x.rowPass)).toBe(true);
  });
  it("pre-mortem 3: a search bounded by peak live (clear flat in rate) moves every mode's target to peak live <= 150", () => {
    const byPeak = (x: Loose, mode: string): StandInRun => {
      const top = Math.max(...(modeManifest(x, mode as any)["waves"] as Loose[]).map((w) => Number(w["rate"])));
      return { ...win(3), d: rec({ peakLive: Math.round(40 * top) }) };
    };
    const r = tuneDefend(level(), content, { ...opts, standIn: byPeak });
    expect(FLAT_PEAK_LIVE).toBe(150);
    expect(r.peakLiveMax).toBe(150);
    expect(r.calls.some((c) => c.startsWith("pre-mortem 3"))).toBe(true);
    expect(r.modes!.every((x) => x.rowPass && x.peakLive <= 150)).toBe(true);
    const never = tuneDefend(level(), content, { ...opts, standIn: (_x) => ({ ...win(3), d: rec({}) }) });
    expect(never.peakLiveMax).toBe(200); // peak never near the cap: not flat
  });
  it("the pad lever re-runs at the final rates until stable: a late counter wave is delayed and the final check is ok", () => {
    const m = level();
    m.entities[0].stock = 0;
    m.waves[1].counts = { [RAIDER]: 5 }; // wave 2 needs the opening wave's drops: at low rates they arrive after wave 2 would start
    const r = tuneDefend(m, content, { ...opts, need: (_m, k) => (k === 2 ? 1 : undefined), standIn: (x, mode) => {
      const top = Math.max(...(modeManifest(x, mode as any)["waves"] as Loose[]).map((w) => Number(w["rate"])));
      return top <= 0.3 ? { ...win(3), d: rec({}) } : { won: false, stars: 0, scorable: true };
    } });
    expect(PAD_ROUNDS).toBe(3);
    expect(r.pads.applied[0]).toMatchObject({ k: 2, shifted: 0, ok: true }); // at the seed rates the pads were in time
    expect(r.pads.rounds![0]![0]).toMatchObject({ k: 2 });
    expect(r.pads.rounds![0]![0]!.shifted).toBeGreaterThan(0);
    expect(r.manifest["waves"][2].t).toBeGreaterThan(200);
    expect(r.pads.final.every((x) => x.ok)).toBe(true);
  });
});

describe("S9b-tune fix: re-search seeds and the run's time budget", () => {
  const cell = (_m: Loose, _k: number, _mode: string): SeedCell => ({ lambdaLow: 2, lambdaHigh: 8, flags: [] });
  const opts = { ...base, modes: true, seedCell: cell, soft: (_m: Loose, k: number) => soft(k, 2), modeMinRuns: 2, modeMaxRuns: 2 };
  const rec = (o: Loose): any => ({ peakLive: 10, capSeconds: 0, waveOfDeath: -1, goalUnmet: false, guardsAtWarlord: 2, econ: [], buys: [], ...o });
  const top = (x: Loose, mode: string): number => Math.max(...(modeManifest(x, mode as any)["waves"] as Loose[]).map((w) => Number(w["rate"])));
  it("a pass that floors the rate does not stick: after a lever moved, every search starts from its seed again and finds the passing rates above", () => {
    const loss = (d: Loose): StandInRun => ({ won: false, stars: 0, scorable: true, d: rec(d) });
    // on the unlevered file nothing passes, and the slow rates die on the warlord wave (spending the prep levers); on the levered file only middle rates pass
    const r = tuneDefend(level(), content, { ...opts, standIn: (x, mode) => {
      const v = top(x, mode), levered = Number(x["waves"][3].t) >= 320 + PREP_MAX_S;
      if (levered && v > 1 && v <= 3) return { ...win(3), d: rec({}) };
      return v <= 1 ? loss({ waveOfDeath: 3, guardsAtWarlord: 0, econ: [{ earned: 0, spent: 0, bank: 0 }, null, null, { earned: 50, spent: 20, bank: 100 }] }) : loss({ waveOfDeath: 1 });
    } });
    expect(r.prep!.seconds).toBe(PREP_MAX_S);
    for (const md of ["cadet", "pilot", "captain"] as const) expect(r.scale[md]!.censored, md).toBeNull();
    expect(r.modes!.every((x) => x.rowPass)).toBe(true);
  });
  it("the searches never go below the rate at which the waves can spawn inside the run's tick limit", () => {
    expect(spawnEnd([{ t: 10, counts: { a: 20 } }, { t: 15, counts: { a: 5, b: 5 } }, { t: 100, counts: { a: 2 } }], () => 2)).toBe(101);
    const m0 = level();
    m0.waves[2].counts = { [MITE]: 3000 };
    const r = tuneDefend(m0, content, { ...opts, standIn: () => ({ won: false, stars: 0, scorable: true }) });
    const min = r.scale.pilot!.min;
    expect(min).toBeGreaterThan(1 / 16);
    expect(spawnEnd(r.manifest["waves"] as Loose[], (k) => Number((r.manifest["waves"] as Loose[])[k]!["rate"]))).toBeLessThanOrEqual(320 + 900 + 2);
    for (const md of ["cadet", "pilot", "captain"] as const) {
      const s = r.scale[md]!;
      expect(s.censored, md).toBe("lo");
      expect(Math.min(...s.points.map(([x]) => x)), md).toBeGreaterThanOrEqual(s.min - 1e-9);
    }
    expect(r.warnings.some((w) => w.startsWith("PILOT: no rate scale down to"))).toBe(true);
  });
});

describe("S9c: the reward lever (scrap the right counter and its refills are short of when the wave needs them)", () => {
  const rec = (o: Loose): any => ({ peakLive: 10, capSeconds: 0, waveOfDeath: -1, goalUnmet: false, guardsAtWarlord: 2, econ: [], buys: [], ...o });
  // a hand-made calculator run: waves every 100 s, wave j clears and pays at 100 j + 60, `events` = [time, scrap]
  const run = (need: ([number, number] | null)[], events: [number, number][], add: number[] = []): RewardRun => {
    const ev = [...events, ...add.map((v, j): [number, number] => [100 * j + 60, v])].sort((a, b) => a[0] - b[0]);
    return { need: need.map((x) => x && { needBy: x[0], cost: x[1], refills: 0 }), arrivals: ev.map((e) => e[0]), rewardAt: (j) => 100 * j + 60,
      income: (t) => ev.filter((e) => e[0] <= t).reduce((a, e) => a + e[1], 0) };
  };
  it("late income is a shortfall although the total covers the cost; the reward goes on the latest wave that pays in time", () => {
    // wave 2 needs 30 by 200 s: 20 is in by then, 40 more lands at 230 s (the money-only rule saw 60 >= 30: no reward)
    const events: [number, number][] = [[0, 10], [50, 10], [230, 40]];
    expect(rewardShortfalls(3, (add) => [run([null, null, [200, 30]], events, add)])).toEqual({ add: [0, 10, 0], missed: [] });
    // needed before wave 1 pays (160 s): the reward moves to wave 0; needed before wave 0 pays: nothing can reach it
    expect(rewardShortfalls(3, (add) => [run([null, null, [150, 30]], events, add)])).toEqual({ add: [10, 0, 0], missed: [] });
    expect(rewardShortfalls(3, (add) => [run([[20, 18], [40, 30], null], events, add)])).toEqual({ add: [0, 0, 0], missed: [{ wave: 0, short: 8 }, { wave: 1, short: 20 }] });
  });
  it("covered in time is 0; an earlier reward counts as income; the worst mode wins", () => {
    expect(rewardShortfalls(3, (add) => [run([null, [100, 5], [200, 9]], [[0, 10]], add)]).add).toEqual([0, 0, 0]);
    const need: ([number, number] | null)[] = [null, [100, 15], [200, 25]];
    expect(rewardShortfalls(3, (add) => [run(need, [[0, 10]], add)]).add).toEqual([5, 10, 0]);
    expect(rewardShortfalls(3, (add) => [run(need, [[0, 10]], add), run([null, [100, 18], null], [[0, 10]], add)]).add).toEqual([8, 7, 0]);
  });
  it("the calculator's cost includes guard refills (Level 10 pack), which the build price alone misses", () => {
    const m = JSON.parse(readFileSync(new URL("../../../levels/packs/s1/s1-L010.json", import.meta.url), "utf8")) as Loose;
    const runs = calcRewardRuns(m, content, m["waves"].map(() => 0), budgetBefore(m, 0, content), 2);
    expect(runs).toHaveLength(3);
    expect(runs.some((r) => r.need.some((x) => x!.refills > 0 && x!.cost > x!.refills))).toBe(true);
  });
  // a stand-in that loses (on wave 1) for lack of income until the level pays a reward; earned 0 and bank 0 at the warlord wave
  const poorUntilRewarded = (x: Loose): StandInRun => (x["waves"][0].reward ? { ...win(3), d: rec({}) }
    : { won: false, stars: 0, scorable: true, d: rec({ waveOfDeath: 1, econ: [{ earned: 0, spent: 0, bank: 0 }, null, null, { earned: 0, spent: 0, bank: 0 }] }) });
  const opts = { ...base, modes: true, seedCell: () => ({ lambdaLow: 2, lambdaHigh: 8, flags: [] }), soft: (_m: Loose, k: number) => soft(k, 2), modeMinRuns: 2, modeMaxRuns: 2 };
  const shortBy = (v: number) => (_m: Loose, add: number[]): RewardRun[] => [run([null, [100, v], null, null], [], add)];
  it("an INCOME loss adds the reward before the rate goes down; counts and warlords never change", () => {
    const r = tuneDefend(level(), content, { ...opts, rewardRuns: shortBy(7), standIn: poorUntilRewarded });
    expect((r.manifest["waves"] as Loose[]).map((w) => w["reward"])).toEqual([7, undefined, undefined, undefined]);
    expect(r.prep?.rewards).toEqual([7, 0, 0, 0]);
    expect(r.scale.pilot?.censored).not.toBe("lo");
    expect(r.modes?.every((x) => x.rowPass)).toBe(true);
    expect((r.manifest["waves"] as Loose[]).map((w) => w["counts"])).toEqual(level()["waves"].map((w: Loose) => w["counts"]));
  });
  it("no shortfall: no reward field (absent = today), and the lever says so once", () => {
    const r = tuneDefend(level(), content, { ...opts, rewardRuns: shortBy(0), standIn: poorUntilRewarded });
    expect((r.manifest["waves"] as Loose[]).some((w) => "reward" in w)).toBe(false);
    expect(r.prep?.steps.filter((x) => x.includes("no reward"))).toHaveLength(1);
  });
  it("losses without the INCOME condition never add a reward", () => {
    const r = tuneDefend(level(), content, { ...opts, rewardRuns: shortBy(9999), standIn: () => ({ won: false, stars: 0, scorable: true, d: rec({ waveOfDeath: 1 }) }) });
    expect((r.manifest["waves"] as Loose[]).some((w) => "reward" in w)).toBe(false);
  });
});

describe("S9d: the gate-held lever (pile stock, then prep, before the rate goes down)", () => {
  const opts = { ...base, modes: true, seedCell: () => ({ lambdaLow: 2, lambdaHigh: 8, flags: [] }), soft: (_m: Loose, k: number) => soft(k, 2), modeMinRuns: 2, modeMaxRuns: 2 };
  const stockOf = (x: Loose): number => Number((x["entities"] as Loose[]).find((e) => e["id"] === "pile")!["stock"]);
  const startsOf = (x: Loose): number[] => (x["waves"] as Loose[]).map((w) => Number(w["t"]));
  const gateLost = (): StandInRun => ({ won: true, stars: 2, scorable: true, gateBreakWave: 1 });
  it("adds pile stock until the gate holds; no rate is lowered and no wave moves", () => {
    const r = tuneDefend(level(), content, { ...opts, standIn: (x) => (stockOf(x) >= 88 ? win(3) : gateLost()) });
    expect(stockOf(r.manifest)).toBe(88);
    expect(startsOf(r.manifest)).toEqual(startsOf(level()));
    expect(r.prep?.stock).toBe(8);
    expect(r.prep?.seconds).toBe(0);
    expect(r.modes?.every((x) => x.rowPass)).toBe(true);
    expect(r.scale.cadet?.censored).not.toBe("lo");
    expect(r.prep?.steps.filter((x) => x.includes("GATE"))).toHaveLength(2);
  });
  it("then prep from the wave that breaks the gate, up to its own caps", () => {
    const r = tuneDefend(level(), content, { ...opts, standIn: gateLost });
    expect(r.prep?.stock).toBe(STOCK_MAX_ADD);
    expect(r.prep?.seconds).toBe(PREP_MAX_S);
    expect(startsOf(r.manifest)).toEqual(startsOf(level()).map((t, k) => (k >= 1 ? t + PREP_MAX_S : t)));
  });
  it("never fires when the stars are short for another reason too, or on a level with no broken gate", () => {
    for (const run of [{ won: true, stars: 1, scorable: true, gateBreakWave: 1 }, { won: true, stars: 2, scorable: true }] as StandInRun[]) {
      const r = tuneDefend(level(), content, { ...opts, standIn: () => run });
      expect(r.prep?.steps).toEqual([]);
      expect(stockOf(r.manifest)).toBe(80);
    }
  });
});

describe("S9d: the reward rows charge nothing before the wave that needs it", () => {
  it("no start guards, refills or drone bay on the unscored opening wave (Level 10 pack)", () => {
    const m = JSON.parse(readFileSync(new URL("../../../levels/packs/s1/s1-L010.json", import.meta.url), "utf8")) as Loose;
    const c = calcOf(m, content), skill = modeSkill("cadet"), wk = (m["waves"] as Loose[]).findIndex((w) => (w["counts"][WARLORD] ?? 0) > 0);
    for (const r of calcRewardRuns(m, content, m["waves"].map(() => 0), budgetBefore(m, 0, content), 2)) {
      expect(r.need[0]).toMatchObject({ cost: 0, refills: 0 });
      expect(r.need.slice(0, wk).every((x) => x!.refills === 0)).toBe(true);
    }
    const before = buildWants(c.m, c.fit, skill, 2).wants, after = buildWants(c.m, c.fit, skill, 0, { buildFrom: 1, minGuards: 2 }).wants;
    expect(before.some((w) => w.wave === 0 && w.kind === "drone")).toBe(true);
    expect(after.some((w) => w.wave === 0)).toBe(false);
    expect(after.filter((w) => w.kind === "guard").every((w) => w.wave === wk)).toBe(true);
    expect(after.filter((w) => w.kind === "guard").length).toBeGreaterThanOrEqual(2);
  });
});

describe("S9e: lever give-back at the final rates", () => {
  const opts = { ...base, modes: true, seedCell: () => ({ lambdaLow: 2, lambdaHigh: 8, flags: [] }), soft: (_m: Loose, k: number) => soft(k, 2), modeMinRuns: 2, modeMaxRuns: 2 };
  const stockOf = (x: Loose): number => Number((x["entities"] as Loose[]).find((e) => e["id"] === "pile")!["stock"]);
  const tOf = (x: Loose): number => Number((x["waves"] as Loose[])[3]!["t"]);
  const top = (x: Loose, mode: string): number => Math.max(...(modeManifest(x, mode as any)["waves"] as Loose[]).map((w) => Number(w["rate"])));
  /** The seed probe (top rate 4/s) dies on the warlord wave; the final rates are higher. */
  const lost = (bank: number): StandInRun => ({ won: false, stars: 0, scorable: true, d: { peakLive: 10, capSeconds: 0, waveOfDeath: 3, goalUnmet: false, guardsAtWarlord: 0, econ: [{ earned: 0, spent: 0, bank: 0 }, null, null, { earned: 50, spent: 20, bank }], buys: ["0:tower", "1:tower"] } as any });
  const gives = (r: ReturnType<typeof tuneDefend>): string[] => (r.prep?.steps ?? []).filter((x) => x.startsWith("give back"));

  it("prep a low probe spent goes back when every row passes without it", () => {
    const r = tuneDefend(level(), content, { ...opts, standIn: (x, mode) => (top(x, mode) >= 6 || tOf(x) >= 350 ? win(3) : lost(100)) });
    expect(r.prep).toMatchObject({ seconds: 0, stock: 0 });
    expect(tOf(r.manifest)).toBe(320);
    expect(r.modes!.every((x) => x.rowPass)).toBe(true);
    expect(gives(r)).toHaveLength(2);
  });
  it("keeps the smallest prep that passes, and the smallest pile stock", () => {
    const p = tuneDefend(level(), content, { ...opts, standIn: (x, mode) => (tOf(x) >= 350 || (top(x, mode) >= 6 && tOf(x) >= 335) ? win(3) : lost(100)) });
    expect(p.prep).toMatchObject({ seconds: 15, stock: 0 });
    expect(tOf(p.manifest)).toBe(335);
    const s = tuneDefend(level(), content, { ...opts, standIn: (x, mode) => (stockOf(x) >= 88 || (top(x, mode) >= 6 && stockOf(x) >= 84) ? win(3) : lost(2)) });
    expect(s.prep).toMatchObject({ seconds: 0, stock: 4 });
    expect(stockOf(s.manifest)).toBe(84);
    expect(s.modes!.every((x) => x.rowPass)).toBe(true);
  });
  it("keeps the prep without which a mode newly has under 95% of runs with two guards at the warlord", () => {
    const guards = (n: number): StandInRun => ({ ...win(3), d: { peakLive: 10, capSeconds: 0, waveOfDeath: -1, goalUnmet: false, guardsAtWarlord: n, econ: [], buys: [] } as any });
    const r = tuneDefend(level(), content, { ...opts, standIn: (x, mode) => (tOf(x) >= 350 || top(x, mode) >= 6 ? guards(tOf(x) >= 335 ? 2 : 1) : lost(100)) });
    expect(r.prep).toMatchObject({ seconds: 15, stock: 0 });
    expect(tOf(r.manifest)).toBe(335);
    expect(r.warnings.filter((w) => w.includes("2+ guards"))).toEqual([]);
    expect(gives(r).filter((x) => x.includes("guards at the warlord"))).toHaveLength(1);
    // a warning the levered file already had does not hold a step
    const s = tuneDefend(level(), content, { ...opts, standIn: (x, mode) => (tOf(x) >= 350 || top(x, mode) >= 6 ? guards(1) : lost(100)) });
    expect(s.prep).toMatchObject({ seconds: 0, stock: 0 });
  });
  it("the gate-held lever's stock goes back too", () => {
    const gateLost: StandInRun = { won: true, stars: 2, scorable: true, gateBreakWave: 1 };
    const r = tuneDefend(level(), content, { ...opts, standIn: (x, mode) => (top(x, mode) >= 6 || stockOf(x) >= 88 ? win(3) : gateLost) });
    expect(r.prep).toMatchObject({ seconds: 0, stock: 0 });
    expect(stockOf(r.manifest)).toBe(80);
    expect(gives(r)).toHaveLength(2);
  });
  it("a level with a failing row keeps every lever", () => {
    const r = tuneDefend(level(), content, { ...opts, standIn: () => lost(100) });
    expect(r.prep).toMatchObject({ seconds: PREP_MAX_S, stock: STOCK_MAX_ADD });
    expect(gives(r)).toEqual([]);
  });
});
