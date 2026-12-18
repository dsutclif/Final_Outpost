import { describe, expect, it } from "vitest";
import { FP, createSim } from "../src/index.js";
import { LEVEL_4, idle } from "./helpers.js";

// outpost-ops#482: on Levels 6+ (legacy commander mode, not a legacy-combat story level) a hurt commander standing beside a
// free medic heals to full after the med bay's heal time, as on Level 5. player.medicHeal (default on) switches it; story
// Levels 1-5 never get it. A downed guard nobody is treating comes first (only when guards can be downed: combat bit 16 off).

type Loose = Record<string, any>;
const base = LEVEL_4 as Loose;
function make(o: { id?: string; medicHeal?: number; guard?: boolean } = {}) {
  const people = [{ role: "role.medic" }, ...(o.guard ? [{ role: "idle" }] : [])];
  const sim = createSim({
    ...base, id: o.id ?? "test-l6-medic",
    params: { ...base.params, ...(o.medicHeal === undefined ? {} : { "player.medicHeal": o.medicHeal }) },
    waves: [{ t: 9999, counts: { "hostile.creature": 1 }, side: "n", gap: 1 }], people,
  } as never);
  const st = sim.state, cp = sim.compiled;
  st.hostiles.length = 0; st.waves.quietUntil = 1e9;
  const medic = st.residents.find((r) => cp.roles[r.role]?.behavior === "medic")!;
  return { sim, st, cp, medic, heal: cp.structures["struct.medical"]!.healTicks };
}

describe("Levels 6+: a medic heals the commander (legacy mode)", () => {
  it("is on by default for a generated level and off for story levels or with player.medicHeal 0", () => {
    expect(make().cp.player.mode).toBe("legacy");
    expect(make().cp.player.medicHeal).toBe(true);
    expect(make({ medicHeal: 0 }).cp.player.medicHeal).toBe(false);
    expect(make({ id: "story-L099" }).cp.player.medicHeal).toBe(false);
  });

  it("rule on: beside a free medic he heals to full after the med bay's heal time; walking off restarts the clock", () => {
    const { sim, st, cp, medic, heal } = make();
    st.player.pos = { x: medic.pos.x + 8 * FP, y: medic.pos.y }; st.player.hp = 2; st.player.healCd = 1e9;
    idle(sim, heal - 10);
    expect(st.player.hp).toBe(2);
    expect(st.player.healBy).toBe(medic.id);
    idle(sim, 20);
    expect(st.player.hp).toBe(cp.player.hp);
    expect(st.player.healBy).toBeUndefined();
    st.player.hp = 2; st.player.healCd = 1e9;
    idle(sim, heal - 20);
    st.player.pos = { x: medic.pos.x + 400 * FP, y: medic.pos.y };
    idle(sim, 40);
    expect(st.player.healBy).toBeUndefined();
    st.player.pos = { x: medic.pos.x + 8 * FP, y: medic.pos.y };
    idle(sim, heal - 20);
    expect(st.player.hp).toBe(2);
  });

  it("rule off (param 0 or a story level): he stays hurt beside her and healBy is never set", () => {
    for (const o of [{ medicHeal: 0 }, { id: "story-L099" }]) {
      const { sim, st, medic, heal } = make(o);
      st.player.pos = { x: medic.pos.x + 8 * FP, y: medic.pos.y }; st.player.hp = 2; st.player.healCd = 1e9;
      let seen = false;
      idle(sim, heal * 2, () => { if (st.player.healBy !== undefined) seen = true; return false; });
      expect(st.player.hp).toBe(2);
      expect(seen).toBe(false);
    }
  });

  it("hp 0 is still the legacy knock-down and refill, never a lost level", () => {
    const { st, cp, sim } = make();
    expect(cp.player.mode).toBe("legacy");
    const def = cp.hostiles["hostile.raider_humanoid"]!;
    st.player.hp = 1;
    for (let i = 0; i < 6; i++) st.hostiles.push({ id: st.nextHostileId++, type: "hostile.raider_humanoid", pos: { x: st.player.pos.x + (30 + i) * FP, y: st.player.pos.y }, hp: def.hp, hpMax: def.hp, side: "n", target: "core", acc: 0 } as never);
    const ev = idle(sim, 300, (e) => e.some((x) => x.t === "downed"));
    expect(ev.some((e) => e.t === "downed")).toBe(true);
    expect(st.player.hp).toBe(cp.player.hp);
    expect(st.over).toBe(false);
  });

  it("a downed guard comes first: she leaves the hurt commander, heals the guard, and the guard lives", () => {
    const { sim, st, cp, medic } = make({ guard: true });
    cp.defense.traits = 15; // guards can be downed (bit 16 off), so there is a guard to put first
    const g = st.residents.find((r) => r.role === "idle")!;
    g.role = "role.defender"; g.assign = { from: null, to: null, node: null, post: 0 } as never;
    cp.roles["role.defender"]!.sortie = false; cp.roles["role.defender"]!.rally = false;
    st.player.pos = { x: medic.pos.x + 8 * FP, y: medic.pos.y }; st.player.hp = 2; st.player.healCd = 1e9;
    idle(sim, 10);
    expect(st.player.healBy).toBe(medic.id);
    g.status = "injured"; g.downAge = cp.guards.fallTicks; g.hp = 1;
    idle(sim, 5);
    expect(st.player.healBy).toBeUndefined();
    expect(medic.target).toBe(String(g.id));
    let died = false;
    idle(sim, cp.guards.downTicks + 60, (e) => { if (e.some((x) => x.t === "guard_died")) died = true; return false; });
    expect(died).toBe(false);
    expect(st.residents.includes(g)).toBe(true);
    expect(g.status).not.toBe("injured");
  });
});
