import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import gen from "../data/generator.json";
import plot from "../../content/data/plot.json";
import { closure, sequenceRange } from "@fo/sequencer";
import { GEN, buildLevel, knobsFor, templateById } from "../src/index.js";
import { REPAIR_DIRS } from "../src/padRepair.js";
import { WfState, spotsOf, tallestShape, type WfBuilding } from "../src/wavefront.js";

// Cashier pad south of the kiosk (Doug 2026-12-18): the wavefront tries the kiosk's pad spots south, south-east, east.
const FP = (gen as unknown as { footprints: Record<string, [number, number, number, number]> }).footprints;
const kiosk = (coexist: string[]): WfBuilding => ({ id: "shop", kind: "sink.sales_point", footprint: FP["sink.sales_point"]!, occ: tallestShape("sink.sales_point"), appear: 0, pads: [{ id: "hire_cashier", coexist }] });
const machine = (id: string): WfBuilding => ({ id, kind: "conv.food_processor", footprint: FP["conv.food_processor"]!, occ: tallestShape("conv.food_processor"), appear: 1, pads: [] });
const state = (bs: WfBuilding[]) => new WfState({ buildings: bs, map: { w: 480, h: 900 } }, { step: 6, trace: true, maxRepairs: 50 });
const AT: [number, number] = [240, 450];
const rel = (S: WfState, id: string): [number, number] => { const p = S.placed.get(id)!, q = S.spotAt(id); return [q[0] - p.at[0], q[1] - p.at[1]]; };

describe("cashier pad direction", () => {
  it("the kiosk's pad spots run south, south-east, east; other buildings keep south-east, east, south", () => {
    const S = state([kiosk(["shop"]), machine("m1")]);
    expect(S.dirsFor(S.by.get("shop")!, AT)).toEqual([[259, 966], [707, 707], [966, 259]]);
    expect(S.dirsFor(S.by.get("m1")!, AT)).toEqual(REPAIR_DIRS);
    expect(gen.cashierPads.length).toBe(3);
  });

  it("with nothing in the way the cashier pad stands south of the kiosk", () => {
    const S = state([kiosk(["shop"])]);
    S.place("shop", AT, 0);
    const [dx, dy] = rel(S, "shop");
    expect(dy).toBeGreaterThan(2 * Math.abs(dx));
    expect(dx).toBeGreaterThanOrEqual(0);
  });

  it("a building on the south spot sends the pad south-east; on south and south-east, east", () => {
    const probe = state([kiosk(["shop"])]);
    probe.place("shop", AT, 0);
    const pl = probe.placed.get("shop")!, spots = spotsOf(AT, pl.r, pl.dirs);
    const run = (dx: number, dy = 0) => {
      const S = state([kiosk(["shop", "m0"]), machine("m0")]);
      S.place("shop", AT, 0); S.locked = 0; S.place("m0", [spots[0]![0] + dx, spots[0]![1] + dy], 1);
      const pad = S.by.get("shop")!.pads[0]!;
      const hidden = [0, 1, 2].map((i) => S.padHidden(pad, S.spotAt("shop", i)));
      S.repair(pad);
      return { hidden, spot: S.placed.get("shop")!.spot, pushes: S.pushes };
    };
    expect(run(20, 100)).toEqual({ hidden: [true, false, false], spot: 1, pushes: 0 });
    expect(run(80, 80)).toEqual({ hidden: [true, true, false], spot: 2, pushes: 0 });
  });
});

describe("cashier pad in a built level", () => {
  const reqs = sequenceRange(1, 25);
  const build = (i: number) => {
    const r = reqs[i - 1]!;
    for (let salt = 0; salt < GEN.search.layoutTries; salt++) {
      try {
        return buildLevel({ id: r.id, seed: r.seed, family: r.family, secondary: r.secondary, features: r.features, goalType: r.goalType,
          modules: closure(r.modules), template: templateById(r.template), knobs: knobsFor(0.3), walls: true }, salt).manifest as unknown as { entities: { id?: string; at?: number[] }[] };
      } catch { /* next layout draw */ }
    }
    return null;
  };
  for (const n of [9, 14, 19, 25]) {
    it(`Level ${n}: hire_cashier is south of the kiosk`, () => {
      const m = build(n)!;
      const shop = m.entities.find((e) => e.id === "shop")!.at!, c = m.entities.find((e) => e.id === "hire_cashier")!.at!;
      const dx = c[0]! - shop[0]!, dy = c[1]! - shop[1]!;
      expect(dy).toBeGreaterThan(2 * Math.abs(dx));
      expect(dx).toBeGreaterThanOrEqual(0);
    });
  }
});

describe("plot.json cashier pads", () => {
  it("equal the generator's offsets scaled by build-plots", async () => {
    const { LOOK, contentBase } = await import("../../content/src/index.js");
    const { computePlots } = await import("../src/index.js");
    // generator.json as written: importing it gives the object the generator rescales in place, so read the file
    const base = JSON.parse(readFileSync(new URL("../data/generator.json", import.meta.url), "utf8")) as { cashierPads: [number, number][] };
    expect(base.cashierPads.map((o) => o.join(","))).toEqual(["0,70", "66,30", "70,0"]);
    const pl = LOOK.plotLayout!;
    const data = computePlots({ buildScale: LOOK.buildScale, modelScale: LOOK.modelScale, pad: pl.pad, charScale: LOOK.charScale, plateK: pl.plateK,
      standR: (gen as unknown as { spacing: { standR: number } }).spacing.standR, base: contentBase, cashierPads: base.cashierPads });
    expect((plot as unknown as { generator: { cashierPads: number[][] } }).generator.cashierPads).toEqual(data.generator.cashierPads);
    expect(data.generator.cashierPads.length).toBe(3);
  });
});
