import { describe, expect, it } from "vitest";
import { auditArrows, type ArrowRecord } from "./arrow-audit.js";

// outpost-ops#483: the audit flags an arrow resting on the gate while raiders are alive (a defend phase).
const rec = (defendGate?: ArrowRecord["defendGate"]): ArrowRecord => ({ levelId: "story-L005", ticks: 1000, goals: [], arrows: [], ...(defendGate ? { defendGate } : {}) });
describe("arrow audit: defend phases", () => {
  it("warns when the arrow rested on the gate with raiders alive", () => {
    const w = auditArrows(rec({ firstTick: 400, ticks: 90 }));
    expect(w.map((x) => x.rule)).toEqual(["arrow-defend-gate"]);
    expect(w[0]!.message).toContain("tick 400");
  });
  it("is quiet when it never did", () => {
    expect(auditArrows(rec({ firstTick: -1, ticks: 0 }))).toEqual([]);
    expect(auditArrows(rec())).toEqual([]);
  });
});
