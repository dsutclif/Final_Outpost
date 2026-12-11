// fit5b check 1 (outpost-ops#523 refit): does each built tower reach the attackers standing at the gate? Replays one eval defend-trace run exactly
// (rater defendTrace, ladder profile, seed 1) and, for one wave, prints per second per tower: tier, range, hostiles it can hurt within range
// (nearestHostile + engages, combat.ts:28-36, defense.ts:341) and its shots; and where the hostiles at the gate stand (distance to the attacked gate
// section's midpoint and to each tower). Then the calculator's view of the same towers: towerOn (windows.ts:143) at that tier on the wave's lane:
// gate flag (pad site to the lane's gate point < range), road chord, and the pad site's distance to the attacked gate section's midpoint.
// Changes nothing in the game.  pnpm exec vite-node tools/rates-s7fit5b-range.ts <level e.g. 015> <wave> <profile>
import { readFileSync } from "node:fs";
import { defendTrace, repin } from "../packages/rater/src/index.js";
import { PROFILES, defendInput } from "../packages/bots/src/index.js";
import { content } from "../packages/content/src/index.js";
import { compile, TPS } from "../packages/sim/src/index.js";
import { engages } from "../packages/sim/src/systems/combat.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { levelModel, towerOn, waveOf } from "../packages/generator/src/windows.js";

const [lv = "015", kS = "1", prof = "average"] = process.argv.slice(2);
const k = Number(kS), id = `s1-L${lv}`;
const man = JSON.parse(readFileSync(`levels/packs/s1/${id}.json`, "utf8"));
const cp = compile(man) as any, FP = 1000;
type V = { x: number; y: number };
const dist = (a: V, b: V) => Math.hypot(a.x - b.x, a.y - b.y) / FP;
const mid = (s: any): V => ({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });
let start = -1, end = -1, gateMid: V | null = null;
const hp0 = new Map<string, number>();
const rows: string[] = [];
const towersSeen = new Map<string, { pos: V; type: string; tier: number; range: number }>();
const shotsBy = new Map<string, number>();
const standD: number[] = [];
const busyT = new Map<string, number>(), shotsT = new Map<string, number>(), minD = new Map<string, number>(); // per tower: ticks with a hurtable hostile in range, shots, closest approach // hostile distance to the gate midpoint when it shoots the commander or the gate
const tr = defendTrace(man, PROFILES[prof]!, 1, {
  onTick: (st: any, _b: any, ev: any[]) => {
    for (const e of ev) if (e.t === "wave_started") {
      if (e.idx - 1 === k) { start = st.tick; st.barriers.forEach((ln: any, li: number) => ln.sections.forEach((s: any, si: number) => { if (s.gate) hp0.set(`${li}:${si}`, s.hp); })); }
      else if (start >= 0 && end < 0) end = st.tick;
    }
    if (start < 0 || end >= 0) return;
    if (!gateMid) st.barriers.forEach((ln: any, li: number) => ln.sections.forEach((s: any, si: number) => { if (s.gate && s.hp < (hp0.get(`${li}:${si}`) ?? s.hp)) gateMid = mid(s); }));
    const sec = Math.floor((st.tick - start) / TPS);
    for (const s of st.structures) {
      const def = cp.structures[s.type]; if (!def?.tiers) continue;
      const r = def.tiers[Math.min(s.level, def.tiers.length) - 1].range / FP;
      for (const h of st.hostiles) minD.set(s.id, Math.min(minD.get(s.id) ?? Infinity, dist(h.pos, s.pos)));
      if (st.hostiles.some((h: any) => engages(cp, h, def.damage, "structure") && dist(h.pos, s.pos) < r)) busyT.set(s.id, (busyT.get(s.id) ?? 0) + 1);
    }
    for (const e of ev) {
      if (e.t === "shot" && e.by === "structure") { const s = st.structures.find((x: any) => x.pos.x === e.from.x && x.pos.y === e.from.y); if (s) shotsT.set(s.id, (shotsT.get(s.id) ?? 0) + 1); }
      if (e.t === "shot" && e.by === "structure") { const s = st.structures.find((x: any) => x.pos.x === e.from.x && x.pos.y === e.from.y); if (s) shotsBy.set(`${s.id}@${sec}`, (shotsBy.get(`${s.id}@${sec}`) ?? 0) + 1); }
      if (e.t === "shot" && e.by === "hostile" && gateMid) standD.push(dist(e.from, gateMid));
    }
    if ((st.tick - start) % TPS !== 0) return;
    const parts: string[] = [];
    for (const s of st.structures) {
      const def = cp.structures[s.type]; if (!def?.tiers) continue;
      const tier = def.tiers[Math.min(s.level, def.tiers.length) - 1];
      towersSeen.set(s.id, { pos: s.pos, type: s.type, tier: s.level, range: tier.range / FP });
      const inR = st.hostiles.filter((h: any) => engages(cp, h, def.damage, "structure") && dist(h.pos, s.pos) < tier.range / FP);
      const near = st.hostiles.length ? Math.min(...st.hostiles.map((h: any) => dist(h.pos, s.pos))) : NaN;
      parts.push(`${s.id} t${s.level} r${(tier.range / FP).toFixed(0)} inR ${inR.length} near ${near.toFixed(0)} shots ${shotsBy.get(`${s.id}@${sec - 1}`) ?? 0}`);
    }
    const atGate = gateMid ? st.hostiles.map((h: any) => dist(h.pos, gateMid!)).sort((a: number, b: number) => a - b).slice(0, 6).map((d: number) => d.toFixed(0)).join(",") : "-";
    rows.push(`${String(sec).padStart(3)} | hostiles ${st.hostiles.length} cmd dGate ${gateMid ? dist(st.player.pos, gateMid).toFixed(0) : "-"} | nearest to gate ${atGate} | ${parts.join(" | ")}`);
  },
} as any);
console.log(`${id} wave ${k} ${prof}: replay hash ${tr.hash}; wave ${(start / TPS).toFixed(1)}-${((end < 0 ? start : end) / TPS).toFixed(1)} s; attacked gate mid ${gateMid ? `(${((gateMid as unknown as { x: number }).x / FP).toFixed(1)}, ${((gateMid as unknown as { y: number }).y / FP).toFixed(1)})` : "-"}`);
console.log(rows.join("\n"));
if (standD.length) { const s = [...standD].sort((a, b) => a - b); console.log(`hostile shooters' distance to the gate midpoint: min ${s[0]!.toFixed(0)} median ${s[s.length >> 1]!.toFixed(0)} max ${s[s.length - 1]!.toFixed(0)} (n ${s.length})`); }
for (const [sid, t] of towersSeen) console.log(`sim tower ${sid} ${t.type} t${t.tier} at (${(t.pos.x / FP).toFixed(1)}, ${(t.pos.y / FP).toFixed(1)}) range ${t.range}; busy ${((busyT.get(sid) ?? 0) / TPS).toFixed(1)} s, shots ${shotsT.get(sid) ?? 0}, closest hostile ${(minD.get(sid) ?? NaN).toFixed(1)}; to gate mid ${gateMid ? dist(t.pos, gateMid).toFixed(1) : "-"}`);
// the calculator's view
const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/${id}.json`, "utf8"))) as any;
const m = levelModel(compile(m0), defendInput(m0, content), pairingTable(compile(m0), { level: id }), id), w = waveOf(m, k), P = m.paths?.[w.lane];
console.log(`calc lane ${w.lane}: gate point ${P ? `(${P.gate[0].toFixed(1)}, ${P.gate[1].toFixed(1)})` : "-"} laneHalf ${m.laneHalf} towerRange ${JSON.stringify(m.inp.towerRange)}`);
m.towers.forEach((tp, i) => {
  for (let tier = 1; tier <= (m.inp.towerRange ?? []).length; tier++) {
    const r = m.inp.towerRange![tier - 1]!, g = towerOn(m, tp, w.lane, r, true);
    const dMid = tp.at && gateMid ? Math.hypot(tp.at[0] - gateMid.x / FP, tp.at[1] - gateMid.y / FP) : NaN;
    console.log(`calc pad ${i + 1} (${tp.lane}, ids ${tp.ids.join("/")}) at ${tp.at ? `(${tp.at[0].toFixed(1)}, ${tp.at[1].toFixed(1)})` : "-"} t${tier} r${r}: gate ${g.gate} reach ${g.reach} inner ${g.inner} chord [${g.lo.toFixed(0)}, ${g.hi.toFixed(0)}]; pad to sim gate mid ${dMid.toFixed(1)}`);
  }
});
