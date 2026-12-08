import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FP, TPS, createSim, freeSlots, hashOf, housingSlots, population, type ResidentState, type SimEvent } from "../src/index.js";
import { newResident } from "../src/systems/common.js";
import { hitGuard } from "../src/systems/guards.js";
import { LEVEL_4, idle } from "./helpers.js";

// Doug's revival rule (2026-12-07), combat.traits bit 16: guards die outright (no downed state, no heal, no revive) and each guard
// death sends one settler to the arrivals gate. Story Levels 1-5 never carry the bit and keep the downed/heal rules; with the bit off
// nothing changes. See guards.ts, housing.ts guardDeathSettler and combat.ts guardsDie.

type Loose = Record<string, any>;
const base = LEVEL_4 as Loose;
const ON = 31, OFF = 15; // the game-wide default is 31; 15 is the same traits without bit 16

interface Opts { bit?: boolean; gate?: boolean; medic?: boolean; bay?: boolean; guards?: number; housing?: number; commanderRules?: boolean }

/** Level 4's layout with `guards` defenders, housing equal to the people on it (a settler fits only when someone dies), and one idle wave far off. */
function make(o: Opts = {}) {
  const guards = o.guards ?? 1;
  const people = [...(base.people as Loose[]), ...Array.from({ length: guards }, () => ({ role: "idle" })), ...(o.medic ? [{ role: "role.medic" }] : [])];
  const sim = createSim({
    ...base, id: "test-guard-death",
    params: { ...base.params, "housing.base": o.housing ?? people.length, ...(o.commanderRules ? { "player.commanderRules": 1 } : {}) },
    waves: [{ t: 9999, counts: { "hostile.swarmling": 1 } }],
    people,
    entities: base.entities.filter((e: Loose) => (o.gate !== false || e.type !== "struct.gate") && (o.bay !== false || e.build !== "struct.medical")),
  } as never);
  const st = sim.state, cp = sim.compiled;
  cp.defense.traits = o.bit === false ? OFF : ON;
  cp.roles["role.defender"]!.sortie = false;
  cp.roles["role.defender"]!.rally = false;
  const gs: ResidentState[] = [];
  for (const r of st.residents) {
    if (gs.length < guards && r.role === "idle") { r.role = "role.defender"; r.assign = { from: null, to: null, node: null, post: gs.length }; gs.push(r); }
  }
  st.player.pos = { x: gs[0]!.pos.x + 900 * FP, y: gs[0]!.pos.y }; // far from every guard, so he never revives one
  st.timers.gateLeft = 0; // no scheduled arrival: every settler in these tests is a guard-death settler unless a test says otherwise
  return { sim, st, cp, gs };
}

const hit = (sim: ReturnType<typeof createSim>, g: ResidentState, dmg: number): SimEvent[] => {
  const out: SimEvent[] = [];
  hitGuard(sim.state, sim.compiled, g, dmg, out);
  return out;
};
const settlers = (st: Loose): ResidentState[] => st.residents.filter((r: ResidentState) => r.origin === "gate");
/** Pays the guard hire pad ("train") with the barracks built and the settler standing at it (the pad takes the nearest idle resident); returns the hired event. */
function hireFromPad(sim: ReturnType<typeof createSim>, settler: ResidentState): Extract<SimEvent, { t: "hired" }> {
  const st = sim.state as Loose;
  st.pads.find((p: Loose) => p.id === "barracks").done = true;
  const pad = st.pads.find((p: Loose) => p.id === "train");
  settler.pos = { ...pad.pos };
  st.player.pos = { ...pad.pos };
  st.currency = 50;
  for (let i = 0; i < 400; i++) {
    const h = sim.step({ dx: 0, dy: 0 }).find((e) => e.t === "hired");
    if (h) return h as Extract<SimEvent, { t: "hired" }>;
  }
  throw new Error("no hire");
}
const goToGate = (st: Loose, cp: Loose): void => { st.player.pos = { x: cp.gate.pos.x, y: cp.gate.pos.y + cp.gate.admitOffsetY }; };

describe("which levels get the rule", () => {
  it("the content default has bit 16 on, so a generated level plays with it", () => {
    for (const f of ["levels/packs/s1/s1-L010.json", "levels/packs/s1/s1-L015.json", "levels/packs/s1/s1-L021.json"]) {
      const lv = JSON.parse(readFileSync(f, "utf8"));
      delete lv.params["combat.traits"]; // the files on disk still carry the old level param, which Manifest parsing rejects (the generator strips it, defendLevelRules)
      expect(createSim(lv).compiled.defense.traits & 16).toBe(16);
    }
    expect(createSim({ ...base, id: "test-generated" } as never).compiled.defense.traits).toBe(ON);
  });

  it("story Levels 1-5 never have it (traits 0), so they keep the downed and heal rules", () => {
    for (let n = 1; n <= 5; n++) {
      const m = createSim(JSON.parse(readFileSync(`levels/story/story-L00${n}.json`, "utf8")));
      expect(m.compiled.defense.traits).toBe(0);
    }
  });
});

describe("a guard dies at 0 hp, with no downed state", () => {
  it("fights below the old 25% down line and dies there: no guard_down, never injured or healing", () => {
    const { sim, st, cp, gs } = make();
    const g = gs[0]!, max = cp.roles["role.defender"]!.hp;
    const h = { id: 900, type: "hostile.raider_humanoid", pos: { ...g.pos }, hp: 999, hpMax: 999, side: "n", target: "core", acc: 0 };
    st.hostiles.push(h as never);
    let lowest = max, diedAt = -1;
    const seen: SimEvent[] = [];
    for (let i = 0; i < 90 * TPS && diedAt < 0; i++) {
      h.pos = { x: g.pos.x + 20 * FP, y: g.pos.y }; h.hp = 999;
      seen.push(...sim.step({ dx: 0, dy: 0 }));
      if (!st.residents.includes(g)) { diedAt = i; break; }
      expect(g.status).toBe("ok");
      lowest = Math.min(lowest, g.hp ?? max);
    }
    expect(diedAt).toBeGreaterThanOrEqual(0);
    expect(lowest * 100).toBeLessThanOrEqual(cp.guards.downPct * max); // it kept fighting below the line a downed guard would have fallen at
    expect(seen.some((e) => e.t === "guard_down")).toBe(false);
    expect(seen.filter((e) => e.t === "guard_died" && e.resident === g.id)).toHaveLength(1);
    expect(st.stats.guardsDown ?? 0).toBe(0);
    expect(st.stats.guardsLost).toBe(1);
    expect(st.stats.injured).toBe(0);
  });

  it("one big hit kills it outright", () => {
    const { sim, st, gs } = make();
    const ev = hit(sim, gs[0]!, 99);
    expect(ev.some((e) => e.t === "guard_died" && e.resident === gs[0]!.id)).toBe(true);
    expect(ev.some((e) => e.t === "guard_down")).toBe(false);
    expect(st.residents.includes(gs[0]!)).toBe(false);
  });

  it("takes damage off its full health pool: hp is exact, 0 is death", () => {
    const { sim, st, cp, gs } = make();
    const g = gs[0]!, max = cp.roles["role.defender"]!.hp;
    hit(sim, g, 1);
    expect(g.hp).toBe(max - 1);
    hit(sim, g, max - 2); // 1 hp left
    expect(g.hp).toBe(1);
    expect(g.status).toBe("ok");
    hit(sim, g, 1);
    expect(st.residents.includes(g)).toBe(false);
  });

  it("a guard found downed (a save from before the bit) dies at once instead of being healed", () => {
    const { sim, st, gs } = make({ medic: true });
    const g = gs[0]!;
    g.status = "injured"; g.downAge = 0; g.hp = 2;
    const seen: SimEvent[] = [];
    for (let i = 0; i < 2; i++) seen.push(...sim.step({ dx: 0, dy: 0 }));
    expect(seen.some((e) => e.t === "guard_died" && e.resident === g.id)).toBe(true);
    expect(st.residents.includes(g)).toBe(false);
    expect(settlers(st)).toHaveLength(1);
  });
});

describe("nothing heals or revives a guard", () => {
  it("not a medic, not a med bay, not the commander standing beside it", () => {
    const { sim, st, cp, gs } = make({ medic: true });
    const g = gs[0]!;
    const pad = st.pads.find((p) => p.id === "medic")!;
    st.structures.push({ id: "medic", type: "struct.medical", pos: { ...pad.pos }, level: 1, acc: 0 });
    const medic = st.residents.find((r) => cp.roles[r.role]?.behavior === "medic")!;
    medic.pos = { x: g.pos.x + 10 * FP, y: g.pos.y };
    hit(sim, g, cp.roles["role.defender"]!.hp - 1); // 1 hp left
    st.player.pos = { x: g.pos.x + 5 * FP, y: g.pos.y }; // the commander is right beside it
    const seen: SimEvent[] = [];
    for (let i = 0; i < 40 * TPS; i++) seen.push(...sim.step({ dx: 0, dy: 0 }));
    expect(g.hp).toBe(1);
    expect(g.status).toBe("ok");
    expect(seen.some((e) => e.t === "medic_heal" && e.resident === g.id)).toBe(false);
    expect(seen.some((e) => e.t === "healed" && e.resident === g.id)).toBe(false);
    expect(seen.some((e) => e.t === "medic_heal" && e.by === -1)).toBe(false);
  });

  it("with the bit off, a downed guard is still healed by the commander and a death sends no settler", () => {
    const { sim, st, cp, gs } = make({ bit: false });
    const g = gs[0]!;
    hit(sim, g, cp.roles["role.defender"]!.hp - 1); // down at 25%: stops at 1 hp, not dead
    expect(g.status).toBe("injured");
    for (let i = 0; i < cp.guards.fallTicks + 1; i++) sim.step({ dx: 0, dy: 0 });
    st.player.pos = { x: g.pos.x + 5 * FP, y: g.pos.y };
    const seen: SimEvent[] = [];
    for (let i = 0; i < 6 * TPS; i++) seen.push(...sim.step({ dx: 0, dy: 0 }));
    expect(seen.some((e) => e.t === "healed" && e.resident === g.id)).toBe(true);
    expect(st.residents.includes(g)).toBe(true);
    expect(settlers(st)).toHaveLength(0);
  });
});

describe("each guard death sends one settler to the arrivals gate", () => {
  it("one per death, in the gate queue as an arriving settler; the gate's own total is not used up", () => {
    const { sim, st, cp, gs } = make({ guards: 4 });
    st.timers.gateLeft = 4;
    for (let k = 0; k < gs.length; k++) {
      expect(st.gateQueue).toHaveLength(k);
      hit(sim, gs[k]!, 99);
      expect(st.gateQueue).toHaveLength(k + 1);
    }
    const arriving = settlers(st);
    expect(arriving).toHaveLength(4);
    for (const r of arriving) { expect(r.status).toBe("arriving"); expect(r.role).toBe("idle"); expect(st.gateQueue).toContain(r.id); }
    expect(st.timers.gateLeft).toBe(4);
    expect(cp.gate).not.toBeNull();
  });

  it("a second hit on a guard that is already dead does not send a second settler", () => {
    const { sim, st, gs } = make({ guards: 2 });
    hit(sim, gs[0]!, 99);
    hit(sim, gs[0]!, 99);
    expect(st.gateQueue).toHaveLength(1);
  });

  it("the queue may pass gate.queueMax: one death, one settler, at once", () => {
    const { sim, st, cp, gs } = make({ guards: 5 });
    expect(cp.gate!.queueMax).toBe(3);
    for (const g of gs) hit(sim, g, 99);
    expect(st.gateQueue).toHaveLength(5);
  });

  it("they walk in from past the map edge to the queue like scheduled arrivals, and the commander admits them", () => {
    const { sim, st, cp, gs } = make({ guards: 2 });
    hit(sim, gs[0]!, 99);
    const r = settlers(st)[0]!;
    expect(r.pos.y).toBeGreaterThan(cp.map.h);
    idle(sim, 6 * TPS);
    expect(r.pos.y).toBeLessThan(cp.map.h); // walking in toward the queue spot
    expect(r.status).toBe("arriving"); // not admitted until the commander is at the gate
    goToGate(st, cp);
    const seen = idle(sim, 3, (e) => e.some((x) => x.t === "recruit_arrived"));
    expect(seen.some((e) => e.t === "recruit_arrived" && e.resident === r.id)).toBe(true);
    expect(st.gateQueue).toHaveLength(0);
  });

  it("with no death the bit changes nothing: scheduled arrivals and the whole state match the bit off", () => {
    const run = (bit: boolean) => {
      const { sim, st } = make({ guards: 2, bit });
      st.timers.gateLeft = 6; st.timers.gateAcc = 0; // a scheduled arrival comes straight away
      idle(sim, 30 * TPS);
      return { hash: sim.hash(), queued: st.gateQueue.length, left: st.timers.gateLeft, state: hashOf(st) };
    };
    const a = run(true), b = run(false);
    expect(a.queued).toBeGreaterThan(0);
    expect(a).toEqual(b);
  });

  it("scheduled arrivals stay as they are: a death adds one settler on top of the timer's", () => {
    const { sim, st, gs } = make({ guards: 2 });
    st.timers.gateLeft = 6; st.timers.gateAcc = 0;
    hit(sim, gs[0]!, 99);
    idle(sim, 2 * TPS);
    expect(settlers(st)).toHaveLength(2); // the timer's (gateLeft counted down) and the death's
    expect(st.timers.gateLeft).toBe(5);
  });
});

describe("housing: the dead guard frees its slot", () => {
  it("the settler the commander admits moves in on that slot, idle and ready to be hired", () => {
    const { sim, st, cp, gs } = make({ guards: 3 });
    expect(freeSlots(st, cp)).toBe(0);
    hit(sim, gs[0]!, 99);
    expect(freeSlots(st, cp)).toBe(1);
    goToGate(st, cp);
    const seen = idle(sim, 3, (e) => e.some((x) => x.t === "moved_in"));
    const r = settlers(st)[0]!;
    expect(seen.some((e) => e.t === "moved_in" && e.resident === r.id)).toBe(true);
    expect(r.status).toBe("ok");
    expect(r.role).toBe("idle");
    expect(population(st)).toBe(housingSlots(st, cp));
  });

  it("a recruit already waiting for a slot takes it first; the new settler waits its turn and the base never goes over its slots", () => {
    const { sim, st, cp, gs } = make({ guards: 2 });
    // a recruit that came in earlier and is still waiting for a slot (the base is full)
    const extra = newResident(st, cp.waiting, "idle", "waiting", "gate");
    expect(freeSlots(st, cp)).toBe(0);
    hit(sim, gs[0]!, 99);
    goToGate(st, cp);
    for (let i = 0; i < 6 * TPS; i++) { sim.step({ dx: 0, dy: 0 }); expect(population(st)).toBeLessThanOrEqual(housingSlots(st, cp)); }
    expect(extra.status).toBe("ok");
    const s = settlers(st).find((r) => r !== extra)!;
    expect(s.status).toBe("waiting");
    hit(sim, gs[1]!, 99); // the next death frees the next slot
    for (let i = 0; i < 2 * TPS; i++) sim.step({ dx: 0, dy: 0 });
    expect(s.status).toBe("ok");
  });

  it("through a long fight the base is never over its slots and every settler is housed once admitted", () => {
    const { sim, st, cp, gs } = make({ guards: 4 });
    let died = 0;
    for (let i = 0; i < 120 * TPS; i++) {
      // a raider parks on the nearest living guard every few seconds; the commander stays at the gate to admit
      const live = gs.filter((g) => st.residents.includes(g));
      if (live.length > 0 && i % (4 * TPS) === 0) {
        const g = live[0]!;
        st.hostiles.push({ id: st.nextHostileId++, type: "hostile.raider_humanoid", pos: { x: g.pos.x + 20 * FP, y: g.pos.y }, hp: 999, hpMax: 999, side: "n", target: "core", acc: 0 } as never);
      }
      goToGate(st, cp);
      died += sim.step({ dx: 0, dy: 0 }).filter((e) => e.t === "guard_died").length;
      expect(population(st)).toBeLessThanOrEqual(housingSlots(st, cp));
    }
    expect(died).toBeGreaterThan(0);
    expect(settlers(st)).toHaveLength(died); // one settler per death (all still idle or queued: nothing hires them here)
    expect(st.residents.filter((r) => r.status === "waiting")).toHaveLength(0);
  });
});

describe("a level with no arrivals gate: the settler walks up, with no welcome", () => {
  const walkUps = (st: Loose): ResidentState[] => st.residents.filter((r: ResidentState) => r.origin === "walkup");

  it("one idle settler per death, no gate queue, no admission; a gated level's settler is not a walk-up", () => {
    const { sim, st, cp, gs } = make({ gate: false, guards: 2 });
    expect(cp.gate).toBeNull();
    const before = st.residents.length;
    const ev = hit(sim, gs[0]!, 99);
    expect(ev.filter((e) => e.t === "guard_died")).toHaveLength(1);
    expect(st.residents).toHaveLength(before); // one died, one came
    const [r] = walkUps(st);
    expect(walkUps(st)).toHaveLength(1);
    const next = sim.step({ dx: 0, dy: 0 }); // the housing step puts it in the dead guard's free slot
    expect(r!.status).toBe("ok");
    expect(r!.role).toBe("idle");
    expect(st.gateQueue).toHaveLength(0);
    expect(settlers(st)).toHaveLength(0);
    expect([...ev, ...next].some((e) => e.t === "recruit_arrived")).toBe(false); // nobody admits it
    expect(next.some((e) => e.t === "moved_in" && e.resident === r!.id)).toBe(true);
    expect(cp.manifest.entities.some((e: Loose) => e.type === "struct.gate")).toBe(false); // and no gate is added
    hit(sim, gs[1]!, 99);
    expect(walkUps(st)).toHaveLength(2);
  });

  it("enters past the map edge at the core's x and walks to its place around the core", () => {
    const { sim, st, cp, gs } = make({ gate: false });
    hit(sim, gs[0]!, 99);
    const r = walkUps(st)[0]!;
    expect(r.pos.y).toBeGreaterThan(cp.map.h);
    expect(Math.abs(r.pos.x - st.core.pos.x)).toBeLessThanOrEqual(cp.residents.walkUpSpread);
    idle(sim, 90 * TPS);
    expect(r.pos.y).toBeLessThan(cp.map.h);
    expect(Math.abs(r.pos.x - st.core.pos.x)).toBeLessThanOrEqual(cp.residents.idleRadiusX + 2 * cp.residents.arrive);
    expect(Math.abs(r.pos.y - st.core.pos.y)).toBeLessThanOrEqual(cp.residents.idleRadiusY + 2 * cp.residents.arrive);
  });

  it("the settler is housed in the freed slot or waits for one; the base is never over its slots", () => {
    const { sim, st, cp, gs } = make({ gate: false, guards: 2 });
    const extra = newResident(st, cp.waiting, "idle", "waiting", "start"); // a recruit already waiting for a slot
    hit(sim, gs[0]!, 99);
    for (let i = 0; i < 4 * TPS; i++) { sim.step({ dx: 0, dy: 0 }); expect(population(st)).toBeLessThanOrEqual(housingSlots(st, cp)); }
    expect(extra.status).toBe("ok"); // it takes the freed slot first
    const s = walkUps(st)[0]!;
    expect(s.status).toBe("waiting");
    hit(sim, gs[1]!, 99);
    for (let i = 0; i < 2 * TPS; i++) sim.step({ dx: 0, dy: 0 });
    expect(s.status).toBe("ok");
  });

  it("emits the whole chain, with one settler_sent per death: guard_died, settler_sent, moved_in (next tick), then hired at the pad", () => {
    const { sim, st, gs } = make({ gate: false });
    const ev = hit(sim, gs[0]!, 99);
    const sent = ev.filter((e) => e.t === "settler_sent");
    expect(sent).toHaveLength(1);
    const r = walkUps(st)[0]!;
    expect(sent[0]).toMatchObject({ t: "settler_sent", resident: r.id, guard: gs[0]!.id, walkUp: true });
    expect(ev.map((e) => e.t).filter((t) => t !== "hit")).toEqual(["guard_died", "settler_sent"]);
    expect(sim.step({ dx: 0, dy: 0 }).filter((e) => e.t === "moved_in")).toEqual([{ t: "moved_in", resident: r.id }]);
    const hired = hireFromPad(sim, r);
    expect(hired).toMatchObject({ resident: r.id, role: "role.defender" });
  });

  it("the settler is not a guard death's only way in: a death with the bit off sends none, gate or not", () => {
    for (const gate of [true, false]) {
      const { sim, st, gs } = make({ gate, bit: false, guards: 2 });
      st.timers.gateLeft = 0;
      const ev = hit(sim, gs[0]!, 99); // 99 puts it down, not dead; the old rules
      expect(ev.some((e) => e.t === "settler_sent")).toBe(false);
      expect(walkUps(st)).toHaveLength(0);
    }
  });
});

describe("a level with an arrivals gate: unchanged by the walk-up", () => {
  it("the settler queues at the gate (not a walk-up), is admitted by the commander, then hired; each step emits its event", () => {
    const { sim, st, cp, gs } = make({ guards: 2 });
    const ev = hit(sim, gs[0]!, 99);
    const sent = ev.filter((e) => e.t === "settler_sent");
    expect(sent).toHaveLength(1);
    const r = settlers(st)[0]!;
    expect(sent[0]).toMatchObject({ resident: r.id, guard: gs[0]!.id, walkUp: false });
    expect(st.residents.filter((x) => x.origin === "walkup")).toHaveLength(0);
    expect(r.status).toBe("arriving");
    expect(st.gateQueue).toContain(r.id);
    goToGate(st, cp);
    const seen = idle(sim, 3, (e) => e.some((x) => x.t === "moved_in"));
    expect(seen.map((e) => e.t).filter((t) => t === "recruit_arrived" || t === "moved_in")).toEqual(["recruit_arrived", "moved_in"]);
    const hired = hireFromPad(sim, r);
    expect(hired).toMatchObject({ resident: r.id, role: "role.defender" });
  });
});

describe("with the bit off nothing changes", () => {
  it("a downed guard that runs out its clock dies and no settler is sent", () => {
    const { sim, st, cp, gs } = make({ bit: false, bay: false });
    const g = gs[0]!;
    hit(sim, g, cp.roles["role.defender"]!.hp - 1);
    expect(g.status).toBe("injured");
    const seen: SimEvent[] = [];
    for (let i = 0; i < cp.guards.downTicks + 5; i++) seen.push(...sim.step({ dx: 0, dy: 0 }));
    expect(seen.some((e) => e.t === "guard_died" && e.resident === g.id)).toBe(true);
    expect(st.gateQueue).toHaveLength(0);
    expect(settlers(st)).toHaveLength(0);
  });

  it("a big hit puts a guard down, not dead", () => {
    const { sim, gs } = make({ bit: false });
    const ev = hit(sim, gs[0]!, 99);
    expect(ev.some((e) => e.t === "guard_down")).toBe(true);
    expect(ev.some((e) => e.t === "guard_died")).toBe(false);
  });
});

describe("what a medic still does under the bit", () => {
  const withMedic = () => {
    const sim = createSim({
      ...base, id: "test-medic", params: { ...base.params, "player.commanderRules": 1 }, waves: [{ t: 9999, counts: { "hostile.creature": 1 }, side: "n", gap: 1 }],
      people: [{ role: "role.medic" }, { role: "role.defender" }],
    } as never);
    sim.state.hostiles.length = 0; sim.state.waves.quietUntil = 1e9;
    sim.compiled.defense.traits = ON;
    return sim;
  };

  it("heals a hurt commander who stands beside her, after the med bay's heal time", () => {
    const sim = withMedic(), K = sim.compiled.player, st = sim.state;
    expect(K.mode).toBe("medic");
    const m = st.residents.find((r) => sim.compiled.roles[r.role]?.behavior === "medic")!;
    const ticks = sim.compiled.structures["struct.medical"]!.healTicks;
    st.player.pos = { x: m.pos.x + 8 * FP, y: m.pos.y }; st.player.hp = 2; st.player.healCd = 0;
    idle(sim, ticks + 20);
    expect(st.player.hp).toBe(K.hp);
  });

  it("heals the knocked-down commander in place, and he is up at full hp", () => {
    const sim = withMedic(), K = sim.compiled.player, st = sim.state;
    const m = st.residents.find((r) => sim.compiled.roles[r.role]?.behavior === "medic")!;
    m.pos = { x: st.player.pos.x + 20 * FP, y: st.player.pos.y };
    st.player.down = 0; st.player.hp = 3;
    const ev = idle(sim, K.knockTicks - 10, () => st.player.down === undefined);
    expect(st.player.down).toBeUndefined();
    expect(st.player.hp).toBe(K.hp);
    expect(ev.some((e) => e.t === "medic_heal" && e.resident === -1)).toBe(true);
  });

  it("does not go to a hurt guard", () => {
    const sim = withMedic(), st = sim.state;
    const m = st.residents.find((r) => sim.compiled.roles[r.role]?.behavior === "medic")!;
    const g = st.residents.find((r) => sim.compiled.roles[r.role]?.behavior === "guard")!;
    hit(sim, g, sim.compiled.roles["role.defender"]!.hp - 1);
    const seen = idle(sim, 20 * TPS);
    expect(m.target).toBeNull();
    expect(seen.some((e) => e.t === "medic_heal" && e.resident === g.id)).toBe(false);
  });
});
