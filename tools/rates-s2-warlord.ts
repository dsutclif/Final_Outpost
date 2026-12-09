// S2 audit part 2 item 7 (outpost-ops#517): the commander against the armoured warlord on Levels 10, 15 and 21. Read-only: reads the compiled level and calls the sim's own landed().
//   npx vite-node tools/rates-s2-warlord.ts
import { readFileSync } from "node:fs";
import { createSim, TPS, FP } from "../packages/sim/src/index.js";
import { landed } from "../packages/sim/src/systems/combat.js";
import { repin } from "../packages/rater/src/index.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";

const W = "hostile.boss_armoured";
for (const L of [10, 15, 21]) {
  const m: any = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8"))); defendLevelRules(m);
  const cp: any = createSim(m).compiled;
  const h = cp.hostiles[W], P = cp.player, role = cp.roles["role.defender"], tr = cp.defense.traits;
  const waves = (m.waves as any[]).map((w, i) => ({ i, t: w.t, n: w.counts?.[W] ?? 0, all: w.counts })).filter((w) => w.n > 0);
  console.log(`\n=== Level ${L} ===`);
  console.log(`traits ${tr} (bit 1 engage-only-if-can-hurt ${!!(tr & 1)}, bit 2 guards pierce plating ${!!(tr & 2)}, bit 4 guardArmour off guard hits ${!!(tr & 4)}, bit 16 guards die ${!!(tr & 16)}); player.mode ${P.mode}`);
  console.log(`warlord ${W}: hp ${h.hp}, armour ${h.armour}, guardArmour ${h.guardArmour}, speed ${h.speed * TPS / FP} u/s (compiled per tick ${h.speed}), damage ${h.damage}, radius ${h.radius / FP}`);
  console.log(`warlord waves: ${waves.map((w) => `wave #${w.i} at t=${w.t} s: ${w.n} warlord(s) in ${JSON.stringify(w.all)}`).join("; ") || "none"}`);
  console.log(`commander: melee damage ${P.attackDamage} every ${P.attackTicks} ticks (${(P.attackTicks / TPS).toFixed(2)} s), melee range ${P.attackRange / FP} u; ranged auto-fire range ${P.rangedRange / FP} u every ${P.rangedTicks} ticks, same damage ${P.attackDamage} (player.ts:185-198)`);
  console.log(`guard (role.defender): damage ${role.damage} every ${role.attackTicks} ticks (${(role.attackTicks / TPS).toFixed(2)} s), attack range ${role.attackRange / FP} u, hp ${role.hp}`);
  for (const by of ["player", "resident"] as const) {
    const dmg = by === "player" ? P.attackDamage : role.damage;
    const ld = landed(cp, W, dmg, by);
    console.log(`  landed() by ${by.padEnd(9)} raw ${dmg} -> ${ld}${ld > 0 ? `: ${Math.ceil(h.hp / ld)} hits to kill ${h.hp} hp` : ": never (0 per hit)"}`);
  }
  const lc = landed(cp, W, P.attackDamage, "player"), lg = landed(cp, W, role.damage, "resident");
  console.log(`commander alone: ${lc > 0 ? `${Math.ceil(h.hp / lc)} hits = ${(Math.ceil(h.hp / lc) * P.attackTicks / TPS).toFixed(1)} s` : "NEVER (0 landed per hit)"}; one guard alone: ${lg > 0 ? `${Math.ceil(h.hp / lg)} hits = ${(Math.ceil(h.hp / lg) * role.attackTicks / TPS).toFixed(1)} s` : "NEVER"}; commander damage needed to hurt it at all: more than ${h.armour}`);
  console.log(`non-warlord hostiles on this level, commander landed per hit: ${Object.keys(cp.hostiles).map((k) => `${k.replace("hostile.", "")} armour ${cp.hostiles[k].armour} -> ${landed(cp, k, P.attackDamage, "player")}`).join(", ")}`);
}
