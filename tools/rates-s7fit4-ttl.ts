// fit4 phase 1 (outpost-ops#523 follow-up): time-to-loss probe. Plays one sized wave in the sim and prints, per second from the wave start,
// the gate hp, base health, the commander (hp, down, distance to the gate stand and to the core), the attackers at the gate stand / in base
// reach / within their own shot range of the commander, and the hostile hits by target. Changes nothing in the game.
//   pnpm exec vite-node tools/rates-s7fit4-ttl.ts -- <level> <wave> <mult, e.g. 8/3> [seed] [bot]
import { content } from "../packages/content/src/index.js";
import { compile, TPS } from "../packages/sim/src/index.js";
import { playBot } from "../packages/bots/src/index.js";
import { TAIL, loadLevel, profileFor, sizedLevel, waveSetup } from "./rates-s7-lib.js";

void content;
const pos = process.argv.slice(2).filter((a) => a !== "--");
const [lv = "010", kS = "2", multS = "8/3", seedS = "1", bot = "turrets_first"] = pos;
const k = Number(kS), seed = Number(seedS);
const mult = multS.includes("/") ? Number(multS.split("/")[0]) / Number(multS.split("/")[1]) : Number(multS);
const ws = waveSetup(loadLevel(lv), k), x = sizedLevel(ws, "rate", mult);
const cp = compile(x as any) as any;
const D = cp.defense, FPu = 1000;
const lastT = Math.max(0, ...((x as any).waves as any[]).map((w) => Number(w.t ?? 0)));

type V = { x: number; y: number };
const segDist = (p: V, a: V, b: V): number => {
  const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
  const u = L === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / L));
  return Math.hypot(p.x - (a.x + u * dx), p.y - (a.y + u * dy));
};
const dist = (a: V, b: V): number => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (s: any): V => ({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });

let start = -1, endTick = 0, brokeAt = -1, gateKey = "";
const hp0 = new Map<string, number>();
const rows: string[] = [];
const hits = new Map<number, Record<string, number>>();
const counts = new Map<string, number>(), first = new Map<string, number>();
const stunT = new Map<number, number>(), downs = new Map<number, number>();
let row: any = null;
const y = playBot(x as any, profileFor(bot), seed, {
  maxTicks: Math.round((lastT + TAIL) * TPS),
  onTick: (st: any, _b: any, ev: any[]) => {
    endTick = st.tick;
    for (const e of ev) {
      if (e.t === "wave_started" && e.idx - 1 === k) {
        start = st.tick;
        st.barriers.forEach((ln: any, li: number) => ln.sections.forEach((s: any, si: number) => { if (s.gate) hp0.set(`${li}:${si}`, s.hp); }));
        rows.push(`wave start: base ${st.meters.baseHealth}, gates ${[...hp0].map(([kk, v]) => `${kk}=${v}`).join(" ")}, structures ${st.structures.length}, guards ${(st.residents ?? []).filter((r: any) => cp.roles[r.role]?.behavior === "guard").length}`);
      }
      if (start < 0) continue;
      const sec = Math.floor((st.tick - start) / TPS);
      if (e.t === "hit" && e.by === "hostile") { const h = hits.get(sec) ?? {}; h[e.target] = (h[e.target] ?? 0) + 1; hits.set(sec, h); counts.set(e.target, (counts.get(e.target) ?? 0) + 1); if (!first.has(e.target)) first.set(e.target, st.tick); }
      if (e.t === "barrier_broken" && brokeAt < 0) brokeAt = st.tick;
      if (e.t === "downed") downs.set(sec, (downs.get(sec) ?? 0) + 1);
    }
    if (start < 0) return;
    const sec = Math.floor((st.tick - start) / TPS);
    // legacy commander (the default): a knock-down is a stun of player.downSeconds with hp refilled (commander.ts:34); pickPerson skips him while stunned
    if (st.player.stun > 0 || st.player.down !== undefined) stunT.set(sec, (stunT.get(sec) ?? 0) + 1);
    if ((st.tick - start) % TPS !== 0) return;
    // the gate under attack: the first gate section that lost hp (or the nearest to the commander until then)
    let gS: any = null;
    st.barriers.forEach((ln: any, li: number) => ln.sections.forEach((s: any, si: number) => { const kk = `${li}:${si}`; if (s.gate && (kk === gateKey || (!gateKey && s.hp < (hp0.get(kk) ?? s.hp)))) { gateKey = kk; gS = s; } }));
    const p = st.player, core = st.core.pos;
    const atStand = (h: any): boolean => { for (const ln of st.barriers) for (const s of ln.sections) if (s.gate && s.hp > 0 && segDist(h.pos, s.a, s.b) <= D.barrierStop + cp.hostiles[h.type].speed) return true; return false; };
    let nStand = 0, nStandInRange = 0, nBase = 0, nInRange = 0, nearest = Infinity;
    for (const h of st.hostiles) {
      const def = cp.hostiles[h.type], d = dist(h.pos, p.pos);
      nearest = Math.min(nearest, d);
      const inR = def.shotRange > 0 && d <= def.shotRange;
      if (inR) nInRange++;
      if (atStand(h)) { nStand++; if (inR) nStandInRange++; }
      if (dist(h.pos, core) <= D.baseRange) nBase++;
    }
    const g = gS ? `${gS.hp}` : "-";
    const dStand = gS ? (dist(p.pos, mid(gS)) / FPu).toFixed(0) : "-";
    const h = hits.get(sec - 1) ?? {};
    rows.push(`${String(sec).padStart(3)} | gate ${g.padStart(3)} base ${String(st.meters.baseHealth).padStart(3)} | cmd hp ${String(p.hp).padStart(2)} down ${((stunT.get(sec - 1) ?? 0) / TPS).toFixed(2)} (${downs.get(sec - 1) ?? 0}x) dStand ${dStand.padStart(4)} dCore ${(dist(p.pos, core) / FPu).toFixed(0).padStart(4)} nearestFoe ${Number.isFinite(nearest) ? (nearest / FPu).toFixed(0).padStart(4) : "   -"} | live ${String(st.hostiles.length).padStart(3)} stand ${String(nStand).padStart(3)} (inShotRange ${nStandInRange}) inShotRange ${String(nInRange).padStart(2)} base ${String(nBase).padStart(2)} | hits[s-1] ${Object.entries(h).map(([kk, v]) => `${kk} ${v}`).join(", ")}`);
    row = st;
  },
} as any);
void row;

const s = (t: number) => (t < 0 ? "-" : ((t - start) / TPS).toFixed(1));
const types = Object.keys(cp.hostiles).filter((t) => (x as any).waves[k].counts[t] !== undefined || (x as any).waves[k].counts[t.replace("hostile.", "")] !== undefined);
console.log(`L${lv} w${k} x${mult.toFixed(3)} seed ${seed} ${bot}: ${y.won ? "WON" : "LOST"} end ${s(endTick)} s; gate broken ${s(brokeAt)} s; first hit ${[...first].map(([kk, v]) => kk + " " + s(v)).join(", ")}; downs ${[...downs.values()].reduce((a, b) => a + b, 0)}; hits by target ${[...counts].map(([kk, v]) => `${kk} ${v}`).join(", ")}`);
console.log(`  wave counts ${JSON.stringify((x as any).waves[k].counts)} gap ${(x as any).waves[k].gap}; rules: gateHitters ${D.gateHitters} barrierStop ${D.barrierStop / FPu} baseRange ${D.baseRange / FPu} baseHitTicks ${D.baseHitTicks} barrierHitTicks ${D.barrierHitTicks} barrierDamage ${D.barrierDamage} baseDamage ${D.baseDamage}; commander hp ${cp.player.hp ?? cp.player.maxHp}`);
for (const t of types) { const d = cp.hostiles[t]; console.log(`  ${t}: hp ${d.hp} speed ${(d.speed * TPS / FPu).toFixed(1)}/s damage ${d.damage} shotRange ${d.shotRange / FPu} shotDamage ${d.shotDamage} shotTicks ${d.shotTicks}`); }
for (const r of rows) console.log(r);
