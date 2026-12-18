import { describe, expect, it } from "vitest";
import { closure, sequenceRange } from "@fo/sequencer";
import { GEN, buildLevel, knobsFor, templateById } from "../src/index.js";

// Each tower's pad stands behind its tower: farther from the attack lane than the tower, at the same distance from the wall.
type Ent = { id?: string; type: string; at?: number[]; site?: number[]; points?: number[][]; gates?: number[] };
const reqs = sequenceRange(1, 25);
const build = (n: number): Ent[] => {
  const r = reqs[n - 1]!;
  for (let salt = 0; salt < GEN.search.layoutTries; salt++) {
    try {
      return (buildLevel({ id: r.id, seed: r.seed, family: r.family, secondary: r.secondary, features: r.features, goalType: r.goalType,
        modules: closure(r.modules), template: templateById(r.template), knobs: knobsFor(0.3), walls: true }, salt).manifest as unknown as { entities: Ent[] }).entities;
    } catch { /* next layout draw */ }
  }
  throw new Error(`Level ${n} did not build`);
};
const segDist = (p: number[], a: number[], b: number[]): number => {
  const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!, t = Math.max(0, Math.min(1, ((p[0]! - a[0]!) * dx + (p[1]! - a[1]!) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(p[0]! - a[0]! - t * dx, p[1]! - a[1]! - t * dy);
};

const EXPECT: Record<number, number> = { 10: 8, 15: 4, 21: 8 };
for (const n of [10, 15, 21]) {
  describe(`Level ${n} tower pads`, () => {
    const ents = build(n);
    const towers = ents.filter((e) => /^tower_[nsew]\d+$/.test(e.id ?? ""));
    const ring = ents.find((e) => e.type === "barrier.line")!;
    it("has the expected tower count", () => expect(towers.length).toBe(EXPECT[n]));
    it("every pad is farther from the lane than its tower, at the tower's distance from the wall", () => {
      for (const sd of ["n", "s", "e", "w"]) {
        const side = towers.filter((t) => t.id!.startsWith(`tower_${sd}`));
        if (side.length === 0) continue;
        const lat = sd === "e" || sd === "w" ? 1 : 0; // lateral axis (across the lane)
        const lane = side.reduce((s, t) => s + t.site![lat]!, 0) / side.length; // sockets come in pairs either side of the lane
        for (const t of side) {
          expect(Math.abs(t.at![lat]! - lane), t.id).toBeGreaterThan(Math.abs(t.site![lat]! - lane));
          expect(t.at![1 - lat], t.id).toBe(t.site![1 - lat]);
        }
      }
    });
    it("no pad overlaps the ring wall", () => {
      const pts = ring.points!;
      for (const t of towers) {
        const d = Math.min(...pts.map((a, i) => segDist(t.at!, a, pts[(i + 1) % pts.length]!)));
        expect(d, t.id).toBeGreaterThan(20);
      }
    });
  });
}
