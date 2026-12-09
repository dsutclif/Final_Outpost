// S3 tables (defend rates plan, outpost-ops#518): write the unit pairing table (packages/generator/src/pairing.ts) for Levels 10, 15 and 21
// of the s1 pack as markdown, one file per level. Prices at purchase steps k = 0, 1, 3, 5, 10, 20 on the shared defence count.
//   pnpm exec vite-node tools/rates-s3-tables.ts [outDir]     (default C:/Users/dougl/fo-tune-data/defend-rates/S3)
// Pure read of the pack: no sim run.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { compile } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { pairingTable, type PairingRow, type PairingTable } from "../packages/generator/src/pairing.js";

const OUT = process.argv[2] ?? "C:/Users/dougl/fo-tune-data/defend-rates/S3";
const STEPS = [0, 1, 3, 5, 10, 20];
const short = (id: string): string => id.replace(/^hostile\./, "");
const num = (x: number | null | undefined, d = 3): string => (x === null || x === undefined ? "-" : String(Math.round(x * 10 ** d) / 10 ** d));
const table = (head: string[], rows: string[][]): string => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");

function render(t: PairingTable): string {
  const o: string[] = [];
  const traitNames = [[1, "engage only what it can hurt"], [2, "guards pierce plating"], [4, "guardArmour trims guard hits"], [16, "guards die"]] as const;
  o.push(`# Pairing table: ${t.level}`, "");
  o.push(`Calculator A (outpost-ops#518), packages/generator/src/pairing.ts. Pure function of the compiled level: no sim run. Rates are per unit, against a steady stream inside its reach (focus fire).`, "");
  o.push(`- Combat traits ${t.traits}: ${traitNames.map(([b, n]) => `bit ${b} ${(t.traits & b) !== 0 ? "ON" : "off"} (${n})`).join("; ")}.`);
  o.push(`- Price growth per defence bought: ${t.defenceGrowthPm / 10}% (pads.defenceGrowthPm ${t.defenceGrowthPm}), shared by every defence pad; the barracks base build and non-defence pads are flat.`);
  o.push(`- Boss break-off: ${t.bossRetreat.length ? t.bossRetreat.map((b) => `wave ${b.wave} at ${b.pct}% hp`).join(", ") : "none set"}. Boss rows assume full hp.`, "");

  o.push("## Attackers", "");
  o.push(table(["attacker", "hp", "armour", "troop armour", "guard armour", "boss", "shot (range / dmg / period ticks)", "lunge (range / dmg / wind / cool ticks)"],
    t.attackers.map((a) => [short(a.id), String(a.hp), String(a.armour), String(a.troopArmour), String(a.guardArmour), a.boss ? "yes" : "no",
      a.shot ? `${a.shot.range} / ${a.shot.damage} / ${a.shot.periodTicks}` : "-", a.lunge ? `${a.lunge.range} / ${a.lunge.damage} / ${a.lunge.windTicks} / ${a.lunge.coolTicks}` : "-"])), "");

  o.push("## Units", "");
  o.push(table(["unit", "source", "hit (dmg / period ticks / range)", "hp", "per purchase", "pads bought in order (base scrap)"],
    t.units.map((u) => [u.id, u.source, u.hits.map((h) => `${h.damage} / ${h.periodTicks} / ${h.range}`).join("; "), u.hp === null ? "none (not targeted)" : String(u.hp), String(u.perPurchase) + (u.trainTicks ? ` (one every ${u.trainTicks} ticks)` : ""),
      u.pads.length ? u.pads.map((p) => `${p.build}${p.padId ? "" : " (no pad)"} ${p.base ?? "-"}${p.defence ? "" : " flat"}`).join(" > ") : "not bought"])), "");

  o.push("## Kill rates", "");
  o.push("landed = damage one hit lands after armour; engage = bit 1 lets it target the attacker; kills/s = steady stream; ttk = seconds from first hit to the kill on one attacker.", "");
  const cell = (r: PairingRow): string[] => [r.unit, short(r.attacker), String(r.landed), r.engage ? (r.wastesFire ? "wastes fire" : "yes") : "NO", num(r.shotsToKill, 0), num(r.killPeriodTicks), num(r.killsPerSec, 4), num(r.timeToKillOneSec)];
  o.push(table(["unit", "attacker", "landed", "engages", "hits to kill", "ticks per kill", "kills/s", "ttk s"], t.rows.map(cell)), "");

  o.push("## Fire absorbed", "");
  o.push("What one attacker does to the unit once in contact. Towers are never targeted (cited in the row). dps counts shots and lunges together; fall = guards die under bit 16, drones always, the commander and guards without bit 16 go down.", "");
  o.push(table(["unit", "attacker", "attacker reach", "unit reach", "outranged", "shots/s", "shot landed", "lunges/s", "lunge landed", "dps", "fall", "hits to fall", "time to fall s"],
    t.rows.filter((r) => r.absorbed.targeted).map((r) => { const a = r.absorbed; return [r.unit, short(r.attacker), num(a.attackerRange, 1), num(a.unitRange, 1), a.outranged ? "yes" : "no", num(a.shotsPerSec), String(a.shotLanded), num(a.lungesPerSec), String(a.lungeLanded), num(a.dps), a.fall ?? "never", num(a.hitsToFall, 0), num(a.timeToFallSec)]; })), "");
  const nt = t.rows.find((r) => !r.absorbed.targeted);
  if (nt) o.push(`Not targeted: ${[...new Set(t.rows.filter((r) => !r.absorbed.targeted).map((r) => r.unit))].join(", ")}. Why: ${nt.absorbed.why}`, "");

  o.push("## Scrap per unit of kill rate", "");
  o.push(`Scrap to buy the unit at purchase step k on the shared defence count, divided by its kills per second (x units per purchase). **step** = the unit's own last pad at count k; **chain** = every pad needed from nothing, bought from count k on (each defence pad advances the count). "-" = no pad on this level, or the unit cannot kill the attacker.`, "");
  const costHead = ["k", ...t.units.filter((u) => u.pads.length).map((u) => `${u.id} step`), ...t.units.filter((u) => u.pads.length).map((u) => `${u.id} chain`)];
  o.push("Scrap per purchase:", "");
  o.push(table(costHead, STEPS.map((k) => { const at = (u: PairingTable["units"][number]) => t.costs[u.id]!.find((c) => c.k === k)!; const us = t.units.filter((u) => u.pads.length); return [String(k), ...us.map((u) => num(at(u).stepScrap, 1)), ...us.map((u) => num(at(u).chainScrap, 1))]; })), "");
  for (const u of t.units.filter((x) => x.pads.length)) {
    o.push(`### ${u.id}: scrap per kill/s (step | chain)`, "");
    o.push(table(["attacker", "kills/s", ...STEPS.map((k) => `k=${k}`)], t.rows.filter((r) => r.unit === u.id).map((r) => [short(r.attacker), num(r.killsPerSec, 4), ...STEPS.map((k) => { const s = r.scrapPerKps.find((x) => x.k === k)!; return `${num(s.step, 1)} \\| ${num(s.chain, 1)}`; })])), "");
  }
  return o.join("\n");
}

mkdirSync(OUT, { recursive: true });
for (const n of ["010", "015", "021"]) {
  const cp = compile(repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${n}.json`, "utf8"))));
  const t = pairingTable(cp, { level: `s1-L${n}`, steps: STEPS });
  const file = `${OUT}/pairing-L${n}.md`;
  writeFileSync(file, render(t) + "\n");
  console.log(`wrote ${file}: ${t.units.length} units x ${t.attackers.length} attackers = ${t.rows.length} rows`);
}
