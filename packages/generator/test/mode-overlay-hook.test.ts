import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyModeOverlay } from "@fo/content";
import { compile } from "@fo/sim";
import { setWaveModeSizes } from "../src/defendTune.js";

const L10 = JSON.parse(readFileSync(new URL("../../../levels/packs/s1/s1-L010.json", import.meta.url), "utf8")) as any;
describe("per-mode sizing hook", () => {
  it("tuner hook writes the overlay as target/final", () => {
    const m: any = JSON.parse(JSON.stringify(L10));
    setWaveModeSizes(m, 1, { cadet: 0.5, captain: 1.2 }, 1);
    expect(m.modes.cadet.waveScale[1]).toBe(0.5);
    expect(m.modes.cadet.waveScale[0]).toBe(1);
    expect(m.modes.pilot).toBeUndefined();
    compile(m); // valid
    expect(applyModeOverlay(m, "pilot").waves).toEqual(L10.waves);
  });
});
