import { describe, expect, it } from "vitest";
import { stampLevelRevs } from "../src/levelrevs";
import { packRevision } from "../src/levels";

// A level edit that leaves pack.json alone must still change the shipped pack.json, or phones keep the old
// level in their CacheFirst level cache (Levels 10/21 south-east fix reached the site but not Doug's phone).
describe("shipped pack.json stamps each level's own hash", () => {
  it("changes the pack revision when only a level file changes", () => {
    const pack = JSON.stringify({ id: "s1", levels: [{ id: "s1-L010", file: "s1-L010.json" }] });
    const a = JSON.parse(stampLevelRevs(pack, () => JSON.stringify({ waves: [{ side: "n" }] })));
    const b = JSON.parse(stampLevelRevs(pack, () => JSON.stringify({ waves: [{ side: "s" }] })));
    expect(a.levels[0].rev).toMatch(/^[0-9a-f]{8}$/);
    expect(a.levels[0].rev).not.toBe(b.levels[0].rev);
    expect(packRevision(a)).not.toBe(packRevision(b));
  });
});
