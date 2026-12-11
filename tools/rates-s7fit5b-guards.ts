// fit5b check 2 (outpost-ops#523 refit): fire on the guards in one wave of an eval defend-trace run (exact replay, rater defendTrace, ladder profile,
// seed 1). Every hostile hit on a guard (hitGuard, guards.ts:49; callers defense.ts:290 melee blow at def.damage, :554 shot at def.shotDamage) is
// classified by attacker type and mode: "shot" when a hostile shot event aimed at that guard's id fired the same tick (shotEvent, combat.ts:63), else
// "blow"; the attacker is the hostile at the shot's origin, or for a blow the nearest hostile to the guard. Prints per second: guards alive, hostiles
// alive by type, guard damage by type; guard death times; totals. Changes nothing in the game.
// pnpm exec vite-node tools/rates-s7fit5b-guards.ts <level e.g. 010> <wave> <profile>
import { readFileSync } from "node:fs";
import { defendTrace } from "../packages/rater/src/index.js";
import { PROFILES } from "../packages/bots/src/index.js";
import { content } from "../packages/content/src/index.js";
import { compile, TPS } from "../packages/sim/src/index.js";

const [lv = "010", kS = "3", prof = "good", gxS, gyS] = process.argv.slice(2); // optional gx gy: a reference point (the gate), for distances
const ref = gxS ? { x: Number(gxS) * 1000, y: Number(gyS) * 1000 } : null;
const k = Number(kS);
const man = JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"));
const cp = compile(man) as any, FP = 1000;
const roles = content.roles as Record<string, { behavior?: string }>;
type V = { x: number; y: number };
const d2 = (a: V, b: V) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const short = (t: string) => t.replace("hostile.", "");
let start = -1, end = -1, contact = -1;
const rows: string[] = [], deaths: number[] = [];
const prevPos = new Map<number, V>(); // hostile id -> position one second earlier (front-of-crowd movement)
const dmgBy = new Map<string, number>(), hitsBy = new Map<string, number>();
let secDmg: Record<string, number> = {};
const tr = defendTrace(man, PROFILES[prof]!, 1, {
  onTick: (st: any, _b: any, ev: any[]) => {
    for (const e of ev) if (e.t === "wave_started") { if (e.idx - 1 === k) start = st.tick; else if (start >= 0 && end < 0) end = st.tick; }
    if (start < 0 || end >= 0) return;
    for (const e of ev) {
      if (e.t === "shot" && e.by === "hostile" && contact < 0) contact = st.tick;
      if (e.t === "guard_died") deaths.push(st.tick);
      if (!(e.t === "hit" && e.target === "resident" && e.by === "hostile")) continue;
      const sh = ev.find((s) => s.t === "shot" && s.by === "hostile" && s.id === e.id);
      const from = sh ? sh.from : e.at;
      let hh: any = null, bd = Infinity;
      for (const h of st.hostiles) { const d = d2(h.pos, from); if (d < bd) { bd = d; hh = h; } }
      const ty = hh ? short(hh.type) : "?", def = hh ? cp.hostiles[hh.type] : null, dmg = def ? (sh ? def.shotDamage : def.damage) : 0;
      const key = `${ty} ${sh ? "shot" : "blow"}`;
      dmgBy.set(key, (dmgBy.get(key) ?? 0) + dmg); hitsBy.set(key, (hitsBy.get(key) ?? 0) + 1); secDmg[key] = (secDmg[key] ?? 0) + dmg;
    }
    if ((st.tick - start) % TPS !== 0) return;
    const sec = (st.tick - start) / TPS;
    const guards = (st.residents ?? []).filter((r: any) => roles[r.role]?.behavior === "guard" && r.status !== "dead").length;
    const alive: Record<string, number> = {};
    for (const h of st.hostiles) alive[short(h.type)] = (alive[short(h.type)] ?? 0) + 1;
    const gd = ref ? (st.residents ?? []).filter((r: any) => roles[r.role]?.behavior === "guard" && r.status !== "dead").map((r: any) => `${(Math.sqrt(d2(r.pos, ref)) / FP).toFixed(0)}(${(r.pos.x / FP).toFixed(0)},${(r.pos.y / FP).toFixed(0)})`).join("/") : "";
    const hd = ref ? st.hostiles.map((h: any) => Math.sqrt(d2(h.pos, ref)) / FP).sort((a: number, b: number) => a - b) : [];
    const hn = ref && st.hostiles.length ? st.hostiles.reduce((a: any, h: any) => (d2(h.pos, ref) < d2(a.pos, ref) ? h : a)) : null;
    const q = (f: number) => hd.length ? hd[Math.min(hd.length - 1, Math.floor(f * hd.length))]!.toFixed(0) : "-";
    const front = ref ? [...st.hostiles].sort((a: any, b: any) => d2(a.pos, ref) - d2(b.pos, ref)).slice(0, 5).map((h: any) => { const pv = prevPos.get(h.id); return `${short(h.type).slice(0, 4)}@${(Math.sqrt(d2(h.pos, ref)) / FP).toFixed(0)} v${pv ? (Math.sqrt(d2(h.pos, pv)) / FP).toFixed(0) : "?"}`; }).join(" ") : "";
    prevPos.clear(); for (const h of st.hostiles) prevPos.set(h.id, { ...h.pos });
    rows.push(`${String(sec).padStart(3)} | front ${front} | guards ${guards}${ref ? ` at ${gd} from ref; hostiles from ref min ${q(0)}${hn ? `(${(hn.pos.x / FP).toFixed(0)},${(hn.pos.y / FP).toFixed(0)})` : ""} p25 ${q(0.25)} median ${q(0.5)}` : ""} | alive ${Object.entries(alive).map(([a, b]) => `${a} ${b}`).join(", ")} | guard dmg last s ${Object.entries(secDmg).map(([a, b]) => `${a} ${b}`).join(", ")}`);
    secDmg = {};
  },
} as any);
const rel = (t: number) => ((t - start) / TPS).toFixed(1);
console.log(`s1-L${lv} wave ${k} ${prof}: replay hash ${tr.hash}; wave ${(start / TPS).toFixed(1)}-${((end < 0 ? start : end) / TPS).toFixed(1)} s; first contact ${contact < 0 ? "-" : rel(contact)} s; guard deaths at ${deaths.map(rel).join(", ") || "-"} s (from the wave start)`);
console.log(rows.join("\n"));
console.log(`guard damage by (type, mode): ${[...dmgBy].sort((a, b) => b[1] - a[1]).map(([a, b]) => `${a} ${b} hp / ${hitsBy.get(a)} hits`).join("; ")}`);
for (const ty of Object.keys(cp.hostiles)) { const h = cp.hostiles[ty]; if (dmgBy.has(`${short(ty)} shot`) || dmgBy.has(`${short(ty)} blow`)) console.log(`  ${short(ty)}: shotRange ${(h.shotRange / FP).toFixed(0)} shotDamage ${h.shotDamage} damage ${h.damage} hp ${h.hp}`); }
