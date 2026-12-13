import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TPS } from "@fo/sim";
import defaults from "../../content/data/defaults.json";
import meshy from "../src/assets/meshy.json";
import { commanderFall, GETUP_S, KNOCK_FALL_RATE, KNOCK_GETUP_RATE } from "../src/commanderFall.js";

/** Clip name -> seconds, from the shipped model's glTF header. */
function clipSeconds(): Record<string, number> {
  const b = readFileSync(new URL("../../client/public/models/unit.player.glb", import.meta.url));
  const j = JSON.parse(b.subarray(20, 20 + b.readUInt32LE(12)).toString()) as {
    animations: { name: string; samplers: { input: number }[] }[]; accessors: { max: number[] }[];
  };
  return Object.fromEntries(j.animations.map((a) => [a.name, Math.max(...a.samplers.map((s) => j.accessors[s.input]!.max[0]!))]));
}

describe("commander fall and get-up (lost after Beta reset: killed on a level outside Level 5, he never fell)", () => {
  const knock = Math.round(defaults["player.downSeconds"] * TPS);

  it("a knock-down falls, then gets up before he can move again", () => {
    let fellFor = 0, upFor = 0;
    for (let stun = knock; stun > 0; stun--) {
      if (commanderFall({ stun, stunSlow: 0 }, TPS).down) fellFor++; else upFor++;
    }
    expect(fellFor).toBeGreaterThan(0);
    expect(upFor).toBeGreaterThan(0);
    // the sped-up get-up fits in what is left of the stun, and the sped-up fall has landed before it starts
    expect(GETUP_S / KNOCK_GETUP_RATE).toBeLessThanOrEqual((upFor + 1) / TPS);
    expect(clipSeconds()["Crew_Fall"]! / KNOCK_FALL_RATE).toBeLessThanOrEqual(fellFor / TPS);
  });

  it("an animal's stun and a standing commander do not knock him over; a medic level's down does, at authored speed", () => {
    expect(commanderFall({ stun: 10, stunSlow: 350 }, TPS).down).toBe(false);
    expect(commanderFall({ stun: 0, stunSlow: 0 }, TPS).down).toBe(false);
    expect(commanderFall({ down: 0, stun: 0, stunSlow: 0 }, TPS)).toEqual({ down: true, fallRate: 1, getupRate: 1 });
  });

  it("the commander's model still carries the fall and roll-over get-up clips", () => {
    const e = meshy.models.find((m) => m.id === "unit.player")!;
    const clips = e.clips as Record<string, string>;
    const s = clipSeconds();
    expect(s[clips["fall"]!]).toBeGreaterThan(1);
    expect(s[clips["getup"]!]).toBeCloseTo(GETUP_S, 1);
  });
});
