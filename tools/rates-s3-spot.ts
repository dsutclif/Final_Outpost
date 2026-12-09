// S3 spot check (defend rates plan, outpost-ops#518): run the real sim on Level 10 and measure kills per second for one tier-3
// tower and for one guard against a steady stream of raiders, then compare with the pairing table (packages/generator/src/pairing.ts).
// Pass = within 10% of the table.   pnpm exec vite-node tools/rates-s3-spot.ts
//
// Set-up, both runs: Level 10 of the pack (its params, layout and content; traits 31 from content), one wave of 3000 raiders (more than any run kills) from the
// north 0.1 s apart (arrivals outpace any one unit, so a target is always in reach once the queue forms), the base made unkillable and
// the core burn off, the commander's damage set to 0 and his ranged shot off (he never adds damage). Kills are counted from `died`
// events by the unit's own kind ("structure" for the tower, "resident" for the guard) over a 120 s window that starts 60 s after the
// unit's first kill, so the queue and the spread of wounds have settled. Also counted: the unit's hits, which give the damage-based
// rate (hits x landed damage / raider hp per second). A multi-hit unit picks the nearest raider again on every shot, so with a deep
// queue it wounds several raiders before it finishes one: its kill count trails its damage rate until the wounded stock levels off
// (Level 10 guard, 0.1 s gap, checked: 0.367 kills/s over a 60 s window starting at 10 s, 0.466 over 272 s, damage rate 0.496).
// Tower run: the tower pad moved onto the core (pad and site), then the sim's own forceBuildPad builds it and its levels 2 and 3.
// Guard run: no tower; forceBuildPad hires one guard on the level's hire pad. Its hp is raised to 100000 in a content copy so it
// lives through the window (hp does not enter its kill rate: shots, damage and interval are unchanged).
import { readFileSync } from "node:fs";
import { content, type Content } from "../packages/content/src/index.js";
import { createSim, forceBuildPad, TPS } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";

type Json = Record<string, any>;
const RAIDER = "hostile.raider_humanoid";
const base = (): Json => repin(JSON.parse(readFileSync("levels/packs/s1/s1-L010.json", "utf8")));

function level(): Json {
  const m = base();
  // The level's goal is boss (n 3) and checkManifest needs a warlord in some wave: one is kept at t = 900 s, past the 460 s the run steps.
  m.waves = [{ t: 3, counts: { [RAIDER]: 3000 }, side: "n", gap: 0.1 }, { t: 900, counts: { "hostile.boss_armoured": 3 }, side: "n", gap: 1 }];
  m.params = { ...m.params, "meters.baseHealth": 1_000_000, "core.burn": 1_000_000, "player.attackDamage": 0, "player.rangedRange": 0 };
  return m;
}

function run(kind: "tower" | "guard", landed: number, hostileHp: number): { kps: number; dmgKps: number; kills: number; sat: number; window: number } {
  const m = level();
  const core = m.entities.find((e: Json) => e.type === "sink.core");
  const pads = m.entities.filter((e: Json) => e.type === "pad.build" || e.type === "pad.hire");
  const tower = pads.find((e: Json) => e.build === "struct.ranged_defense")!;
  if (kind === "tower") { tower.at = [core.at[0], core.at[1]]; tower.site = [core.at[0], core.at[1] - 50]; } // the built structure stands on the pad's site
  let c: Content = content;
  if (kind === "guard") c = { ...content, roles: { ...content.roles, "role.defender": { ...content.roles["role.defender"]!, hp: 100000 } } } as Content;
  const sim = createSim(m, { content: c });
  const st = sim.state as any, cp = sim.compiled;
  const ids = kind === "tower"
    ? [tower.id, pads.find((e: Json) => e.build === "struct.ranged_defense.t2")!.id, pads.find((e: Json) => e.build === "struct.ranged_defense.t3")!.id]
    : [pads.find((e: Json) => e.type === "pad.hire" && e.role.role === "role.defender")!.id];
  for (const id of ids) forceBuildPad(st, cp, id);
  const by = kind === "tower" ? "structure" : "resident";
  const range = kind === "tower" ? cp.structures["struct.ranged_defense"]!.tiers![2]!.range : cp.roles["role.defender"]!.attackRange;
  const unitPos = () => (kind === "tower" ? st.structures.find((s: Json) => s.type === "struct.ranged_defense").pos : st.residents.find((r: Json) => r.role === "role.defender").pos);
  if (kind === "tower" && st.structures.find((s: Json) => s.type === "struct.ranged_defense")?.level !== 3) throw new Error("tower not at tier 3");
  if (kind === "guard" && !st.residents.some((r: Json) => r.role === "role.defender")) throw new Error("no guard hired");
  let first = -1, kills = 0, hits = 0, satTicks = 0;
  const WARM = 60 * TPS, WINDOW = 120 * TPS;
  for (let t = 0; t < 400 * TPS; t++) {
    const ev = sim.step({ dx: 0, dy: 0 } as any);
    const k = ev.filter((e: Json) => e.t === "died" && e.kind === RAIDER && e.by === by).length;
    if (k > 0 && first < 0) first = st.tick;
    if (first < 0 || st.tick < first + WARM) continue;
    if (st.tick >= first + WARM + WINDOW) break;
    kills += k;
    hits += ev.filter((e: Json) => e.t === "hit" && e.target === "hostile" && e.by === by).length;
    const p = unitPos();
    if (st.hostiles.some((h: Json) => (h.pos.x - p.x) ** 2 + (h.pos.y - p.y) ** 2 < range * range)) satTicks++;
    if (st.ended) throw new Error(`run ended early at tick ${st.tick}`);
  }
  if (first < 0) throw new Error(`${kind}: no kills`);
  return { kps: kills / (WINDOW / TPS), dmgKps: (hits * landed) / hostileHp / (WINDOW / TPS), kills, sat: satTicks / WINDOW, window: WINDOW / TPS };
}

const table = pairingTable(createSim(level()).compiled, { level: "s1-L010" });
const hostileHp = table.attackers.find((a) => a.id === RAIDER)!.hp;
let fail = false;
for (const [kind, unit] of [["tower", "tower.t3"], ["guard", "guard"]] as const) {
  const row = table.rows.find((r) => r.unit === unit && r.attacker === RAIDER)!;
  const got = run(kind, row.landed, hostileHp);
  const off = Math.abs(got.kps - row.killsPerSec) / row.killsPerSec;
  const dmgOff = Math.abs(got.dmgKps - row.killsPerSec) / row.killsPerSec;
  const ok = off <= 0.1;
  fail ||= !ok;
  console.log(`${unit} vs raider, Level 10: sim ${got.kps.toFixed(3)} kills/s (${got.kills} kills in ${got.window} s; a raider in reach ${(got.sat * 100).toFixed(1)}% of ticks); damage rate ${got.dmgKps.toFixed(3)} (${(dmgOff * 100).toFixed(1)}% off); table ${row.killsPerSec}; kills off ${(off * 100).toFixed(1)}% -> ${ok ? "PASS" : "FAIL"}`);
}
process.exit(fail ? 1 : 0);
