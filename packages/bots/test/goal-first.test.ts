import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PROFILES, playBot } from "../src/index.js";
import { TPS } from "@fo/sim";

// Defend Phase 1 (outpost-ops#273): a judgment bot (the mode stand-ins weak / average / human) used its chosen defence strategy to skip the
// goal path, as only the fixed-strategy probes should. On Level 10 (goal: a turret at Lv3; price rise 1.15 on every defence purchase) the
// Cadet stand-in bought every tower and Lv2 first; the Lv3 then cost 188 salvage (9x its base 20) after the last wave's drops, and the run
// timed out with every wave cleared and the base standing (fixture: tuned Level 10 at dial 0.25, Cadet sizes; seeds 1-3 all lost that way).
const m = JSON.parse(readFileSync(new URL("./fixtures/goal-first-L10.json", import.meta.url), "utf8"));
const last = Math.max(...(m.waves as { t?: number }[]).map((w) => Number(w.t ?? 0)));

describe("goal path first for judgment bots", () => {
  it("the Cadet stand-in reaches the Lv3 turret goal on tuned Level 10 (dial 0.25, seed 2)", () => {
    const y = playBot(m, PROFILES["weak"]!, 2, { maxTicks: Math.round((last + 300) * TPS) });
    expect(y.defend?.goalUnmet).toBe(false);
    expect(y.won).toBe(true);
    // the goal comes before the last wave, not after the drops run out
    expect(y.goalTicks / TPS).toBeLessThan(last);
  }, 120_000);
});
