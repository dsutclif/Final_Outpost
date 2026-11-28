import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createSim } from "../src/index.js";

// Story Levels 4 and 5 (round 2): a newcomer counts only after it has walked through the marked gate; the goal ticks per newcomer.
const load = (n: number) => JSON.parse(readFileSync(new URL(`../../../levels/story/story-L00${n}.json`, import.meta.url), "utf8"));

function walkThrough(n: number, total: number) {
  const m = load(n);
  const gate = m.entities.find((e: { type: string }) => e.type === "struct.gate");
  const sim = createSim(m);
  const tu = sim.state.objectives.find((o) => o.id === "turret"); if (tu) tu.done = true; // L5 only; harmless elsewhere
  const [gx, gy] = gate.at as [number, number];
  const east = n === 5;
  const stand = east ? { x: gx + 2, y: gy + 8 } : { x: gx, y: gy - 20 };
  const log: { tick: number; admitted: number; queued: number; pos: [number, number] }[] = [];
  let earlyAdmit = false;
  for (let i = 0; i < 90 * 30; i++) {
    const before = sim.state.stats.admitted;
    sim.state.player.pos.x = Math.round(stand.x * 1000); sim.state.player.pos.y = Math.round(stand.y * 1000);
    sim.step({ dx: 0, dy: 0 });
    if (sim.state.stats.admitted > before) {
      const r = sim.state.residents.filter((x) => x.origin === "gate").at(sim.state.stats.admitted - 1)!;
      const p = r.pos; // fixed point
      const passed = east ? p.x < gx * 1000 : p.y < gy * 1000;
      if (!passed) earlyAdmit = true;
      log.push({ tick: i, admitted: sim.state.stats.admitted, queued: sim.state.gateQueue.length, pos: [p.x / 1000, p.y / 1000] });
    }
  }
  return { log, earlyAdmit, total };
}

describe("gate walk-in (opt-in gate.walkIn)", () => {
  for (const [n, total] of [[4, 3], [5, 2]] as const) {
    it(`level ${n}: every newcomer is counted only after passing the gate`, () => {
      const { log, earlyAdmit } = walkThrough(n, total);
      expect(log.length).toBe(total);
      expect(earlyAdmit).toBe(false);
      // one after the other, not all at the moment the commander arrives
      expect(log[1]!.tick).toBeGreaterThan(log[0]!.tick + 20);
    });
  }
});
