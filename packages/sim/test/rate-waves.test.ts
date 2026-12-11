import { describe, expect, it } from "vitest";
import { applyModeOverlay, checkManifest, content, Manifest } from "@fo/content";
import { TPS, createSim, interleaveTypes, waveSpawnTicks, type SimEvent } from "../src/index.js";
import { LIVE_HOSTILE_BUDGET } from "../src/systems/defense.js";
import { LEVEL_4 } from "./helpers.js";

// Defend rates S8: a wave may carry an arrival rate, a ramp and a deterministic interleave of its types (brief decisions 1-11).
type Loose = Record<string, any>;
const level = (waves: Loose[], params: Loose = {}, extra: Loose = {}): Loose => {
  const base = LEVEL_4 as Loose;
  return { ...base, id: "test-rate", waves, params: { ...base.params, "meters.baseHealth": 100000, ...params }, ...extra };
};
const strictlyUp = (xs: number[]) => xs.every((x, i) => i === 0 || x > xs[i - 1]!);

// An independent check of the schedule: whole-number arrivals summed tick by tick with BigInt, no remainder trick.
function bruteTicks(n: number, rate: number, ramp: number, from: number): number[] {
  const rq = BigInt(Math.round(rate * 1000)), fq = BigInt(Math.round(from * 1000));
  const T = ramp ? Math.max(1, Math.round(ramp * TPS)) : 0, Tq = BigInt(Math.max(1, T));
  const unit = BigInt(TPS) * 1000000n * Tq;
  const out: number[] = [];
  let A = 0n;
  for (let t = 0; out.length < n; t++) {
    if (t > 0) { const L = T === 0 ? Tq : BigInt(Math.min(t - 1, T)); A += rq * (fq * Tq + (1000n - fq) * L); }
    while (out.length < n && A >= BigInt(out.length) * unit) out.push(t);
  }
  return out;
}

describe("waveSpawnTicks (S8 schedule)", () => {
  it("keeps the gap schedule without rate", () => {
    expect(waveSpawnTicks({ n: 4, gapTicks: 9 })).toEqual([0, 9, 18, 27]);
  });

  it("flat rate: rate 30 is one spawn per tick, exact counts for 1, 2 and 200 spawns; lower rates match ceil(k * TPS / rate)", () => {
    for (const n of [1, 2, 200]) {
      const t = waveSpawnTicks({ n, gapTicks: 9, rate: 30 });
      expect(t.length).toBe(n);
      expect(t).toEqual([...Array(n).keys()]);
    }
    expect(waveSpawnTicks({ n: 5, gapTicks: 9, rate: 15 })).toEqual([0, 2, 4, 6, 8]);
    expect(waveSpawnTicks({ n: 6, gapTicks: 9, rate: 7 })).toEqual([0, 1, 2, 3, 4, 5].map((k) => Math.ceil((k * 30) / 7)));
    expect(waveSpawnTicks({ n: 40, gapTicks: 9, rate: 2.5 })).toEqual(bruteTicks(40, 2.5, 0, 0.25));
  });

  it("ramp: rises from rampFrom * rate to rate, strictly increasing ticks, exact counts at and past the ramp's end", () => {
    // rate 30, ramp 2 s (60 ticks), from 0.25: 7.5/s at the start, one per tick from the end of the ramp
    for (const n of [1, 2, 200]) {
      const t = waveSpawnTicks({ n, gapTicks: 9, rate: 30, ramp: 2 });
      expect(t.length).toBe(n);
      expect(strictlyUp(t)).toBe(true);
      expect(t).toEqual(bruteTicks(n, 30, 2, 0.25));
    }
    const t = waveSpawnTicks({ n: 200, gapTicks: 9, rate: 30, ramp: 2 });
    const gaps = t.slice(1).map((x, i) => x - t[i]!);
    expect(gaps[0]).toBe(4); // 7.5 per second = 4 ticks apart
    // whole ticks make single gaps jitter by one tick, but each second carries more than the last: (7.5..18.75) / s, then (18.75..30) / s, then 30 / s
    const inSec = (s: number) => t.filter((x) => x >= s * TPS && x < (s + 1) * TPS).length;
    expect(inSec(0)).toBeLessThan(inSec(1));
    expect(inSec(1)).toBeLessThan(inSec(2));
    expect(inSec(2)).toBe(30);
    const atEnd = t.findIndex((x) => x >= 60);
    expect(gaps.slice(atEnd).every((g) => g === 1)).toBe(true); // flat at the peak after the ramp
    // a ramp ending exactly on a spawn: 30 / s from 0.5, any count, against the brute force
    for (const [rate, ramp, from] of [[30, 1, 0.5], [12, 3.3, 0.1], [29.9, 0.7, 1], [0.4, 5, 0.25]] as const)
      expect(waveSpawnTicks({ n: 60, gapTicks: 9, rate, ramp, rampFrom: from })).toEqual(bruteTicks(60, rate, ramp, from));
  });
});

describe("interleaveTypes (largest deficit first)", () => {
  it("picks the largest share * (k + 1) - spawned, ties to the earlier key, counts exact", () => {
    expect(interleaveTypes({ a: 3, b: 1 })).toEqual(["a", "a", "b", "a"]);
    expect(interleaveTypes({ a: 2, b: 2 })).toEqual(["a", "b", "a", "b"]);
    expect(interleaveTypes({ b: 2, a: 2 })).toEqual(["b", "a", "b", "a"]);
    const counts = { x: 7, y: 3, z: 5, w: 1 };
    const out = interleaveTypes(counts);
    for (const [h, n] of Object.entries(counts)) expect(out.filter((t) => t === h).length).toBe(n);
  });

  it("compiles a rate wave interleaved and a wave without rate in blocks by type", () => {
    const counts = { "hostile.creature": 3, "hostile.raider_humanoid": 1 };
    const sim = createSim(level([{ t: 5, counts, rate: 2 }, { t: 60, counts }]));
    expect(sim.compiled.waves[0]!.types).toEqual(["hostile.creature", "hostile.creature", "hostile.raider_humanoid", "hostile.creature"]);
    expect(sim.compiled.waves[0]!.offsets).toEqual([0, 15, 30, 45]);
    expect(sim.compiled.waves[1]!.types).toEqual(["hostile.creature", "hostile.creature", "hostile.creature", "hostile.raider_humanoid"]);
    expect(sim.compiled.waves[1]!.offsets).toBeUndefined();
  });
});

describe("rate validation", () => {
  const check = (lv: Loose) => () => checkManifest(Manifest.parse(lv), content);
  it("rejects above one spawn per tick, rate with gap, ramp without rate, rate with overlapping waves, and rate x rateScale above 30", () => {
    expect(check(level([{ t: 5, counts: { "hostile.creature": 3 }, rate: 31 }]))).toThrow();
    expect(check(level([{ t: 5, counts: { "hostile.creature": 3 }, rate: 30 }]))).not.toThrow();
    expect(check(level([{ t: 5, counts: { "hostile.creature": 3 }, rate: 5, gap: 0.3 }]))).toThrow(/rate and gap/);
    expect(check(level([{ t: 5, counts: { "hostile.creature": 3 }, ramp: 2 }]))).toThrow(/need rate/);
    expect(check(level([{ t: 5, counts: { "hostile.creature": 3 }, rate: 5 }], { "defense.maxLive": 2 }))).toThrow(/maxLive/);
    expect(check(level([{ t: 5, counts: { "hostile.creature": 3 }, rate: 20 }], {}, { modes: { captain: { rateScale: 1.6 } } }))).toThrow(/captain.rateScale/);
    expect(check(level([{ t: 5, counts: { "hostile.creature": 3 }, rate: 20 }], {}, { modes: { captain: { rateScale: [1.5] } } }))).not.toThrow();
  });
});

describe("rateScale mode overlay", () => {
  it("multiplies rate per mode, leaves waves without rate alone, and clamps at 30 instead of throwing at play time", () => {
    const lv = level([{ t: 5, counts: { "hostile.creature": 6 }, rate: 10 }, { t: 60, counts: { "hostile.creature": 2 }, gap: 0.5 }], {},
      { modes: { captain: { rateScale: 1.5 }, cadet: { rateScale: [0.5, 3] } } });
    expect((applyModeOverlay(lv, "captain") as Loose).waves[0].rate).toBe(15);
    expect((applyModeOverlay(lv, "pilot") as Loose).waves[0].rate).toBe(10);
    expect((applyModeOverlay(lv, "cadet") as Loose).waves[0].rate).toBe(5);
    expect((applyModeOverlay(lv, "cadet") as Loose).waves[1].rate).toBeUndefined();
    const hot = { ...lv, waves: [{ t: 5, counts: { "hostile.creature": 6 }, rate: 25 }], modes: { captain: { rateScale: 1.5 } } };
    expect((applyModeOverlay(hot, "captain") as Loose).waves[0].rate).toBe(30);
    expect(createSim(lv, { mode: "captain" }).compiled.waves[0]!.offsets).toEqual([0, 2, 4, 6, 8, 10]);
    expect(createSim(lv, { mode: "cadet" }).compiled.waves[0]!.offsets).toEqual([0, 6, 12, 18, 24, 30]);
  });
});

describe("live cap on a rate wave (decision 5)", () => {
  // count spawns per tick; free `free` slots at tick `at` by removing live hostiles (a stand-in defence)
  function run(wave: Loose, free: number, at: number, ticks: number) {
    const sim = createSim(level([wave], { "defense.spawnDistance": 0, "defense.spawnDistance.defend": 0 }));
    const per: number[] = [], id0 = sim.state.nextHostileId;
    let shifted = 0;
    for (let t = 0; t < ticks; t++) {
      if (t === at) sim.state.hostiles.splice(0, free);
      const before = sim.state.nextHostileId;
      sim.step({ dx: 0, dy: 0 });
      per.push(sim.state.nextHostileId - before);
      if (sim.state.waves.shift !== undefined) shifted++;
      expect(sim.state.hostiles.length).toBeLessThanOrEqual(LIVE_HOSTILE_BUDGET);
    }
    return { sim, per, shifted, id0 };
  }
  const N = 300;

  it("never puts more than one spawn in a tick; after the cap frees the rest keep their spacing; counts exact", () => {
    const wave = { t: 1, counts: { "hostile.creature": N }, rate: 10 }; // 3 ticks apart
    const { sim, per, shifted, id0 } = run(wave, 50, 900, 1200);
    expect(Math.max(...per)).toBe(1);
    expect(shifted).toBeGreaterThan(0);
    const after = per.slice(900).map((n, i) => (n ? 900 + i : -1)).filter((x) => x >= 0);
    // (Level 4's own defence also kills a few, so more than the 50 freed come through)
    expect(after.length).toBeGreaterThanOrEqual(50);
    expect(after[0]).toBe(900); // the tick the cap frees
    // a stream at the scheduled spacing, never faster, over the whole wave
    const all = per.map((n, i) => (n ? i : -1)).filter((x) => x >= 0);
    expect(all.slice(1).map((x, i) => x - all[i]!).every((g) => g >= 3)).toBe(true);
    expect(after.slice(1, 50).map((x, i) => x - after[i]!).every((g) => g === 3)).toBe(true);
    expect(sim.state.nextHostileId - id0 + sim.state.waves.pending.length).toBe(N); // nothing dropped: spawned + queued = N
  });

  it("a wave without rate keeps today's catch-up burst", () => {
    const { per, shifted } = run({ t: 1, counts: { "hostile.creature": N }, gap: 0.1 }, 50, 900, 1000);
    expect(shifted).toBe(0);
    expect(per[900]).toBe(50);
  });
});

describe("determinism and the walk-in on a rate wave", () => {
  const WAVES = [
    { t: 1, counts: { "hostile.swarmling": 6, "hostile.creature": 2 }, side: ["n", "e"], rate: 6, ramp: 1.5 },
    { t: 20, counts: { "hostile.creature": 3, "hostile.raider_humanoid": 2, "hostile.boss": 1 }, rate: 2 },
    { t: 60, counts: { "hostile.creature": 230 }, rate: 30, ramp: 2, rampFrom: 0.5 },
  ];
  it("same seed, same hash", () => {
    const a = createSim(level(WAVES)), b = createSim(level(WAVES));
    for (let t = 0; t < 120 * TPS; t++) { a.step({ dx: 0, dy: 0 }); b.step({ dx: 0, dy: 0 }); }
    expect(a.hash()).toBe(b.hash());
  });

  it("stepApproach reads the same schedule: spawns, ids and events match with and without the walk-in, through a live-cap stall", () => {
    const on = createSim(level(WAVES)), off = createSim(level(WAVES, { "defense.spawnDistance": 0, "defense.spawnDistance.defend": 0 }));
    expect(on.compiled.defense.approach).toBeGreaterThan(0);
    const fight = (s: { state: Loose }) => JSON.stringify({ h: s.state.hostiles, w: s.state.waves, n: s.state.nextHostileId });
    let seen = 0, stalled = 0;
    for (let t = 0; t < 150 * TPS; t++) {
      const a: SimEvent[] = on.step({ dx: 0, dy: 0 }), b: SimEvent[] = off.step({ dx: 0, dy: 0 });
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
      expect(fight(on)).toBe(fight(off));
      seen += on.state.approaching?.length ?? 0;
      if (on.state.waves.shift !== undefined) stalled++;
      // a stand-in defence: clear the field now and then, the last wave only once, so it hits the live cap
      if (t % 90 === 0 && t < 60 * TPS) { on.state.hostiles.length = 0; off.state.hostiles.length = 0; }
      if (t === 80 * TPS) { on.state.hostiles.splice(0, 40); off.state.hostiles.splice(0, 40); }
    }
    expect(seen).toBeGreaterThan(0);
    expect(stalled).toBeGreaterThan(0);
    // every walker is gone once its spawn happened
    for (const a of on.state.approaching ?? []) expect(a.id).toBeGreaterThanOrEqual(on.state.nextHostileId);
  });
});
