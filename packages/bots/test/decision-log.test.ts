import { describe, expect, it } from "vitest";
import { HUMAN, LADDER, PROFILES, describeDecision, playBot, type DecisionRecord } from "../src/index.js";
import level1 from "../../../levels/golden/proto-L001.json";
import level4 from "../../../levels/golden/proto-L004.json";
import level10 from "../../../levels/packs/s1/s1-L010.json";

// outpost-ops#538: the decision log says why the bot chose each action, and attaching it changes nothing.
const LEVELS = [["proto-L001", level1], ["proto-L004", level4], ["s1-L010", level10]] as const;

describe("bot decision log", () => {
  for (const [name, level] of LEVELS) {
    it(`${name}: a logged run plays exactly like an unlogged one`, () => {
      for (const profile of [PROFILES["floor"]!, LADDER[0]!, HUMAN]) {
        const plain = playBot(level, profile, 1);
        const records: DecisionRecord[] = [];
        const logged = playBot(level, profile, 1, { onDecision: (r) => records.push(r) });
        expect(logged).toEqual(plain);
        expect(records.length).toBeGreaterThan(3);
      }
    });
  }

  it("gives every action a rule, a reason and a score, and each started task one record", () => {
    const records: DecisionRecord[] = [];
    let changes = 0, last: object | null = null;
    playBot(level10, PROFILES["floor"]!, 1, {
      onDecision: (r) => records.push(r),
      onTick: (_st, brain) => { if (brain.current !== last) { if (last !== null) changes++; last = brain.current; } },
    });
    expect(records.length).toBeGreaterThanOrEqual(changes);
    let tick = 0;
    for (const r of records) {
      expect(r.tick).toBeGreaterThanOrEqual(tick);
      tick = r.tick;
      expect(r.action).not.toBe("");
      expect(r.decision.rule).not.toBe("");
      expect(r.decision.reason).not.toBe("");
      expect(Number.isFinite(r.decision.score)).toBe(true);
      expect(typeof r.decision.usedLevelData).toBe("boolean");
      if (r.decision.runnerUp) expect(r.decision.runnerUp.rule).not.toBe("");
      if (r.action.startsWith("pay ")) expect(r.decision.planStep).toBeDefined();
      expect(describeDecision(r, 30)).toContain(r.decision.reason);
    }
  });

  it("marks the tuner's counter-aware purchases as using level data", () => {
    const records: DecisionRecord[] = [];
    const full = { ...LADDER[0]!, name: "good:full", counterAware: true };
    playBot(level10, full, 1, { onDecision: (r) => records.push(r) });
    expect(records.some((r) => r.action.startsWith("pay ") && r.decision.usedLevelData)).toBe(true);
  });
});
