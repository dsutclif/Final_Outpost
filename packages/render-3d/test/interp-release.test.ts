import { FP } from "@fo/sim";
import { describe, expect, it } from "vitest";
import { Interp } from "../src/interp.js";

const world = (tick: number, x: number): never => ({ tick, player: { pos: { x: x * FP, y: 0 } } }) as never;

describe("a mover the story lets go", () => {
  it.each([[0, 2.3], [110, 2.3]])("gets back to the sim's spot in the same time whether that stands or walks away (%i units/s)", (speed, within) => {
    const i = new Interp();
    i.update(world(0, 0));
    i.stage("player", { x: 150, y: 0 }, { from: { x: 150, y: 0 } });
    i.stepStaged(1 / 30);
    i.stage("player", null);
    let t = 0;
    for (; t < 10 * 30 && i.isStaged("player"); t++) { i.update(world(t + 1, (-speed * (t + 1)) / 30)); i.stepStaged(1 / 30); }
    expect(t / 30).toBeLessThan(within);
  });

  it("walks at the story's pace when the sim stands still", () => {
    const i = new Interp();
    i.update(world(0, 0));
    i.stage("player", { x: 150, y: 0 }, { from: { x: 150, y: 0 } });
    i.stepStaged(1 / 60);
    i.stage("player", null);
    for (let k = 0; k < 10; k++) i.stepStaged(1 / 60);
    expect(i.vel("player").x).toBeCloseTo(-70 / 30, 5);
  });
});
