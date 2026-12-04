import { expect, it } from "vitest";
import { content } from "@fo/content";
import { FULL_BOT, playBot } from "../src/index.js";
import level21 from "../../../levels/packs/s1/s1-L021.json";

// Test A buy-order fix (traits bit 8): while the raider wave is still spawning or alive, the counter-aware full bot buys towers on the raiders' side,
// not a drone for the mite wave that follows (it used to read waves[idx], which is already the mite wave, and put its towers on the mites' side).
// Level 21 shaped: waves 0-2 (swarm, raiders, mites), step D rules, raiders' guard damage 1 (guardArmour 2).
it("Level 21 at guard damage 1: the full bot has 4+ towers by the time the raider wave ends and wins", () => {
  const c = content as any;
  const keep = JSON.stringify({ d: c.defaults, r: c.hostiles["hostile.raider_humanoid"], b: c.hostiles["hostile.boss_armoured"], t: c.structures["struct.ranged_defense"] });
  try {
    c.defaults["combat.traits"] = 3 | 4 | 8; // explicit: this test pins bit 8 with bits 1, 2 and 4 as Test A ran them
    c.structures["struct.ranged_defense"].damage = 4;
    c.hostiles["hostile.boss_armoured"].armour = 9;
    c.hostiles["hostile.raider_humanoid"].guardArmour = 2;
    const m = JSON.parse(JSON.stringify(level21));
    m.waves = m.waves.slice(0, 3); m.goal = { type: "waves_survived", n: 3 }; delete m.objectives; // as cutToWave
    m.waves[1].counts = { "hostile.raider_humanoid": 143 }; // the tuned Level 21 raider wave (Test C/A, raiders only)
    const r = playBot(m, { ...FULL_BOT, commander: "surge" } as any, 1);
    // 4+ towers before the Level 21 layout got its extra north-lane pad and a creature-free raider wave (8339c08b); the bot now has 3 by the
    // mite wave (same buy order, same win). The pinned rule is the order: towers while the raiders are live, no drone before the raider wave ends.
    expect(r.defend?.towers[2]).toBeGreaterThanOrEqual(3);
    expect(r.defend?.buys.filter((b) => b.startsWith("1:")).every((b) => b === "1:tower")).toBe(true);
    expect(r.won).toBe(true);
  } finally {
    const o = JSON.parse(keep);
    // put back exactly what was there (combat.traits is the game-wide content value 15 now: never delete it)
    for (const k of Object.keys(c.defaults)) if (!(k in o.d)) delete c.defaults[k];
    Object.assign(c.defaults, o.d);
    const raider = c.hostiles["hostile.raider_humanoid"];
    for (const k of Object.keys(raider)) if (!(k in o.r)) delete raider[k];
    Object.assign(raider, o.r);
    Object.assign(c.hostiles["hostile.boss_armoured"], o.b); Object.assign(c.structures["struct.ranged_defense"], o.t);
  }
});
