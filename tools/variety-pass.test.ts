import { describe, expect, it } from "vitest";
import { duplicatesInOrder, varietyPass, type Signed } from "./variety-pass.js";

// Pack-build variety pass (outpost-ops#150): levels built in parallel are re-checked in order and duplicates rebuilt.
const lv = (index: number, signature: string): Signed => ({ index, id: `s1-L${String(index).padStart(3, "0")}`, signature });

describe("variety pass", () => {
  it("finds a later level that repeats an earlier one, including pack levels outside the build", () => {
    const res = new Map([[8, lv(8, "a")], [9, lv(9, "b")], [10, lv(10, "a")]]);
    expect(duplicatesInOrder([], res)).toEqual([{ index: 10, sameAs: "s1-L008" }]);
    expect(duplicatesInOrder([lv(7, "b")], res)).toEqual([{ index: 9, sameAs: "s1-L007" }, { index: 10, sameAs: "s1-L008" }]);
  });

  it("rebuilds duplicates in order with every earlier signature to avoid, until clean", async () => {
    const res = new Map([[8, lv(8, "a")], [9, lv(9, "a")], [10, lv(10, "c")]]);
    const seen: string[][] = [];
    // the rebuilt Level 9 lands on Level 10's signature, so Level 10 must be rebuilt on the next walk
    const next: Record<number, string[]> = { 9: ["c"], 10: ["d"] };
    const rep = await varietyPass({
      before: [], results: res, maxPasses: 5,
      rebuild: async (i, avoid) => { seen.push(avoid.map((a) => a.signature)); return lv(i, next[i]!.shift()!); },
    });
    expect(rep.unresolved).toEqual([]);
    expect([...rep.reruns.entries()]).toEqual([[9, 1], [10, 1]]);
    expect(seen).toEqual([["a"], ["a", "c"]]);
    expect([...rep.results.values()].map((r) => r.signature)).toEqual(["a", "c", "d"]);
  });

  it("reports a level it could not make different", async () => {
    const res = new Map([[8, lv(8, "a")], [9, lv(9, "a")]]);
    const rep = await varietyPass({ before: [], results: res, maxPasses: 3, rebuild: async () => null });
    expect(rep.unresolved).toEqual([{ index: 9, id: "s1-L009", sameAs: "s1-L008" }]);
    expect(rep.reruns.get(9)).toBe(1);
  });
});

describe("pack order check", () => {
  const e = (n: number, goal: string, template?: string) => ({ id: `s1-L${String(n).padStart(3, "0")}`, goal, template });
  it("flags runs of one goal kind or template beyond the limit and passes a clean order", async () => {
    const { repeatRunsInOrder } = await import("./variety-pass.js");
    const bad = [e(1, "a", "t1"), e(2, "a", "t1"), e(3, "a", "t2"), e(4, "b", "t2")];
    expect(repeatRunsInOrder(bad, 2, 1)).toEqual([
      { kind: "goal", value: "a", ids: ["s1-L001", "s1-L002", "s1-L003"] },
      { kind: "template", value: "t1", ids: ["s1-L001", "s1-L002"] },
      { kind: "template", value: "t2", ids: ["s1-L003", "s1-L004"] },
    ]);
    expect(repeatRunsInOrder([e(1, "a", "t1"), e(2, "a", "t2"), e(3, "b", "t1")], 2, 1)).toEqual([]);
    // levels with no template id are skipped for the template part
    expect(repeatRunsInOrder([e(1, "a"), e(2, "b"), e(3, "c")], 2, 1)).toEqual([]);
  });
});
