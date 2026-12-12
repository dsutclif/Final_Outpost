import { it } from "vitest";
import { content } from "@fo/content";
import { tuneDefend, modeManifest } from "../src/defendTune.js";
it("x", () => {
  const MITE = "hostile.swarmling", RAIDER = "hostile.raider_humanoid", WARLORD = "hostile.boss_armoured";
  const tower = (id: string, wave?: number): any => ({ id, type: "pad.build", build: "struct.ranged_defense", cost: { "res.salvage": 5 }, at: [0, 0], ...(wave ? { requires: { wave } } : {}) });
  const m: any = { id: "t", family: "defend", params: { "pads.defenceGrowth": 1.15 }, entities: [{ id: "pile", type: "node.salvage_pile", at: [0, 0], stock: 0 }, { id: "train", type: "pad.hire", role: { role: "role.defender" }, cost: { "res.salvage": 3 }, at: [0, 0] }, tower("t1"), tower("t2"), { id: "bay", type: "pad.build", build: "struct.barracks.t2", cost: { "res.salvage": 25 }, at: [0, 0] }],
    waves: [{ t: 20, gap: 0.7, shape: "swarm", counts: { [MITE]: 70 } }, { t: 80, gap: 0.2, shape: "raider", counts: { [RAIDER]: 5 } }, { t: 200, gap: 0.3, shape: "swarm", counts: { [MITE]: 80, [RAIDER]: 20 } }, { t: 320, gap: 0.3, shape: "warlord", counts: { [WARLORD]: 3, "hostile.creature": 100 } }], goal: { type: "turret_level", n: 3 }, objectives: [] };
  const r = tuneDefend(m, content, { repin: false, gate: false, modes: true, need: (_m, k) => (k === 2 ? 1 : undefined), seedCell: () => ({ lambdaLow: 2, lambdaHigh: 8, flags: [] }), modeMinRuns: 2, modeMaxRuns: 2,
    standIn: (x, mode) => { const top = Math.max(...(modeManifest(x, mode as any)["waves"] as any[]).map((w) => Number(w["rate"]))); return top <= 0.3 ? { won: true, stars: 3, scorable: true } : { won: false, stars: 0, scorable: true }; } });
  console.log(JSON.stringify({ applied: r.pads.applied, final: r.pads.final, rounds: r.pads.rounds, rates: r.manifest.waves.map((w: any) => [w.t, w.rate]), f: r.scale.pilot?.value }));
});
