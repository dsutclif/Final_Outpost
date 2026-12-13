import { describe, expect, it } from "vitest";
import { CORPSE_S, GuardCorpses } from "../src/guardCorpses.js";

describe("a guard who dies outright still falls (guards blinked out once deaths became outright)", () => {
  it("keeps the dead guard's body where he was for the fall, then drops it", () => {
    const c = new GuardCorpses<string>();
    c.note(7, "at the gate");
    c.note(7, "by the core");
    expect(c.lying(1)).toEqual([]);
    c.died(7, 10);
    expect(c.lying(10 + CORPSE_S - 0.1)).toEqual(["by the core"]);
    expect(c.lying(10 + CORPSE_S + 0.1)).toEqual([]);
    c.died(7, 20);
    c.died(8, 20);
    expect(c.lying(20)).toEqual([]);
  });
});
