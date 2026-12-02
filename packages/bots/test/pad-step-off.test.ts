import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FULL_BOT, playBot } from "../src/index.js";
import { TPS } from "@fo/sim";

// Defend Phase 1 (outpost-ops#273): after buying at a pad the bot steps off before paying the next one (the sim takes no payment until the
// player stands on no pad). On tuned Level 21 (price rise 1.15) the step-off spot for the barracks pad landed on the guard pad next to it,
// so padLeave never cleared: the full bot stood still 16 s with 82 salvage in hand while the raider wave broke the base (seeds 3, 4, 6).
const m = JSON.parse(readFileSync(new URL("./fixtures/pad-step-off-L21.json", import.meta.url), "utf8"));
const last = Math.max(...(m.waves as { t?: number }[]).map((w) => Number(w.t ?? 0)));

describe("pad step-off", () => {
  it("the full bot does not freeze between two overlapping pads (tuned Level 21, seed 3)", () => {
    let run = 0, longest = 0;
    const y = playBot(m, FULL_BOT, 3, {
      maxTicks: Math.round((last + 120) * TPS),
      onTick: (st: any) => { const on = !!st.player?.padLeave; run = on ? run + 1 : 0; longest = Math.max(longest, run); },
    } as any);
    expect(longest / TPS).toBeLessThan(2);
    expect(y.defend?.waveOfDeath).not.toBe(1);
  }, 120_000);
});
