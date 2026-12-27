import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { rate, type Rating } from "../src/index.js";

// Hand-made Cadet / Captain copies of three shipped levels (made by tools/make-mode-fixtures.ts; outpost-ops#104).
// Pilot is the shipped level. Ratings use the default deterministic bot seeds, so D is reproducible.
// Each rating is its own hook and yields to the event loop first. Hooks that only await resolved promises never reach the
// I/O phase, so nine back-to-back ~10 s ratings ran as one ~90 s block: the worker could not read vitest's onTaskUpdate reply
// within its 60 s RPC timeout and vitest exited 1 with "Timeout calling onTaskUpdate" although every test passed.
const yieldToLoop = () => new Promise<void>((resolve) => setImmediate(resolve));
const load = (family: string, mode: string) => JSON.parse(readFileSync(new URL(`./fixtures/modes/${family}-${mode}.json`, import.meta.url), "utf8"));
const MODES = ["cadet", "pilot", "captain"] as const;
const rated: Record<string, Rating> = {};

describe.each(["harvest", "rescue", "defend"])("hand-made difficulty modes: %s", (family) => {
  for (const mode of MODES) beforeAll(async () => { await yieldToLoop(); rated[`${family}-${mode}`] = rate(load(family, mode), { refSeeds: 4, otherSeeds: 1 }); }, 300_000);
  const get = () => MODES.map((m) => rated[`${family}-${m}`]!) as [Rating, Rating, Rating];

  if (family !== "defend") {
    it("Cadet rates easier than Pilot, Captain harder", () => {
      const [cadet, pilot, captain] = get();
      expect(cadet.D, `cadet ${cadet.D} pilot ${pilot.D}`).toBeLessThan(pilot.D);
      expect(captain.D, `captain ${captain.D} pilot ${pilot.D}`).toBeGreaterThan(pilot.D);
    });
  } else {
    // Re-baselined 2026-11-29 (B4, outpost-ops#273 #470 #471 #474). With faster towers, guards at 4 scrap, more settlers and waves by
    // shape, the old hand-made fixtures are all won by every bot (D ~0.01 on Cadet, Pilot and Captain; before: ~0.01 / ~0.36 / ~0.94).
    // The bot cap fix also stopped counting runs ended with waves still queued as losses. Defend modes are re-tuned with
    // tools/tune-defend.ts at the rebuild, so the mode ordering is NOT asserted here until then; this pins the new floor.
    it("defend fixtures: every mode is won by every bot under the new defend rules (modes get re-tuned at the rebuild)", () => {
      for (const r of get()) {
        expect(r.D).toBeLessThan(0.3);
        for (const w of Object.values(r.winRate)) expect(w).toBeGreaterThanOrEqual(0.9);
      }
    });
  }
});
