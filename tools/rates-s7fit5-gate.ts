// fit5 probe (outpost-ops#523 refit): why the sim's gate takes damage where the calculator's takes none. Replays one eval defend-trace run exactly
// (rater defendTrace: whole level, ladder profile, seed 1; hash printed to compare with levels/eval/s1) and, for one wave, prints per second the attacked
// gate's hp, the base, the commander (hp, stunned, knock-downs, distance to the gate), guards alive / deaths, hostiles alive, hits by target, and
// classifies EVERY hit on a gate: attacker type; mode "shot" (fireShot: a shot event from the hitter the same tick, defense.ts:548-583) or "blow"
// (a melee hit at the stand or on the gate ahead, defense.ts:294-315); and why no person took it: the commander was stunned, out of the hitter's shot
// range (pickPerson radius = shotRange, defense.ts:484-496), or the hitter does not shoot (melee hits only troops/guards in troopContact, defense.ts:269-293).
// Changes nothing in the game.  pnpm exec vite-node tools/rates-s7fit5-gate.ts <level e.g. 015> <wave> <profile> [--sec]
import { readFileSync } from "node:fs";
import { defendTrace } from "../packages/rater/src/index.js";
import { PROFILES } from "../packages/bots/src/index.js";
import { content } from "../packages/content/src/index.js";
import { compile, TPS } from "../packages/sim/src/index.js";

const pos = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const [lv = "015", kS = "1", prof = "average"] = pos;
const k = Number(kS), perSec = process.argv.includes("--sec");
const man = JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"));
const cp = compile(man) as any, D = cp.defense, FP = 1000;
const roles = content.roles as Record<string, { behavior?: string }>;
type V = { x: number; y: number };
const dist = (a: V, b: V) => Math.hypot(a.x - b.x, a.y - b.y);
const mid = (s: any): V => ({ x: (s.a.x + s.b.x) / 2, y: (s.a.y + s.b.y) / 2 });
let start = -1, end = -1, gateKey = "";
const hp0 = new Map<string, number>();
const rows: string[] = [];
const why = new Map<string, number>(); // "type mode reason" -> hits
const perS = new Map<number, Record<string, number>>();
let cmdDowns = 0, guardDeaths = 0, firstGateHit = -1, contact = -1;
const kills: [number, string][] = []; // (tick, killer) of each hostile death in the wave
const cmdDist: number[] = [];
const tr = defendTrace(man, PROFILES[prof]!, 1, {
  onTick: (st: any, _b: any, ev: any[]) => {
    for (const e of ev) {
      if (e.t === "wave_started") {
        if (e.idx - 1 === k) { start = st.tick; st.barriers.forEach((ln: any, li: number) => ln.sections.forEach((s: any, si: number) => { if (s.gate) hp0.set(`${li}:${si}`, s.hp); })); }
        else if (start >= 0 && end < 0) end = st.tick;
      }
    }
    if (start < 0 || end >= 0) return;
    const sec = Math.floor((st.tick - start) / TPS), p = st.player, up = p.stun === 0 && p.down === undefined;
    const shots = ev.filter((e) => e.t === "shot" && e.by === "hostile");
    for (const e of ev) {
      if (e.t === "died" && String(e.kind).startsWith("hostile.")) kills.push([st.tick, String(e.by ?? "?")]);
      if (e.t === "shot" && e.by === "hostile" && contact < 0) contact = st.tick;
      if (e.t === "downed") cmdDowns++;
      if (e.t === "guard_died") guardDeaths++;
      if (e.t === "hit" && e.by === "hostile") { const h = perS.get(sec) ?? {}; h[e.target] = (h[e.target] ?? 0) + 1; perS.set(sec, h); }
      if (!(e.t === "hit" && e.target === "barrier" && e.by === "hostile")) continue;
      if (firstGateHit < 0) firstGateHit = st.tick;
      // the hitter: the hostile standing at the hit's `at` (hit events carry the hitter's position)
      let hh: any = null, bd = Infinity;
      for (const h of st.hostiles) { const d = dist(h.pos, e.at); if (d < bd) { bd = d; hh = h; } }
      const type = hh ? String(hh.type).replace("hostile.", "") : "?", def = hh ? cp.hostiles[hh.type] : null;
      const mode = shots.some((s) => dist(s.from, e.at) === 0) ? "shot" : "blow";
      const dC = dist(p.pos, e.at) / FP;
      const reason = !def || def.shotRange === 0 ? "melee-only" : !up ? "cmd-stunned" : dC * FP > def.shotRange ? `cmd-out-of-range(${(def.shotRange / FP).toFixed(0)})` : mode === "blow" ? "blow-while-cmd-in-range" : "cmd-in-range?";
      const key = `${type} ${mode} ${reason}`; why.set(key, (why.get(key) ?? 0) + 1);
      if (up) cmdDist.push(dC);
    }
    if ((st.tick - start) % TPS !== 0) return;
    let gS: any = null;
    st.barriers.forEach((ln: any, li: number) => ln.sections.forEach((s: any, si: number) => { const kk = `${li}:${si}`; if (s.gate && (kk === gateKey || (!gateKey && s.hp < (hp0.get(kk) ?? s.hp)))) { gateKey = kk; gS = s; } }));
    const guards = (st.residents ?? []).filter((r: any) => roles[r.role]?.behavior === "guard").length;
    const h = perS.get(sec - 1) ?? {};
    if (perSec) rows.push(`${String(sec).padStart(3)} | gate ${gS ? gS.hp : "-"} base ${st.meters.baseHealth} | cmd hp ${p.hp} ${up ? "up" : "DOWN"} dGate ${gS ? (dist(p.pos, mid(gS)) / FP).toFixed(0) : "-"} | guards ${guards} hostiles ${st.hostiles.length} | hits ${Object.entries(h).map(([a, b]) => `${a} ${b}`).join(", ")}`);
  },
} as any);
console.log(`s1-L${lv} wave ${k} ${prof}: replay hash ${tr.hash}; wave ${((start) / TPS).toFixed(1)}-${((end < 0 ? start : end) / TPS).toFixed(1)} s; gates at start ${[...hp0].map(([a, b]) => `${a}=${b}`).join(" ")}; first gate hit ${firstGateHit < 0 ? "-" : ((firstGateHit - start) / TPS).toFixed(1)} s; commander downs ${cmdDowns}; guard deaths ${guardDeaths}`);
console.log(`gate hits by (type, mode, why no person took it): ${[...why].sort((a, b) => b[1] - a[1]).map(([a, b]) => `${a} x${b}`).join("; ")}`);
if (cmdDist.length) console.log(`commander distance to the hitter while he was up: min ${Math.min(...cmdDist).toFixed(0)} median ${cmdDist.sort((a, b) => a - b)[cmdDist.length >> 1]!.toFixed(0)} max ${Math.max(...cmdDist).toFixed(0)} (n ${cmdDist.length})`);
if (perSec) console.log(rows.join("\n"));
{ // hostile deaths by killer, per 5 s from first contact (the wave's first hostile shot; the calculator's clock starts at the first zone entry)
  const hist: Record<string, Record<number, number>> = {};
  for (const [t, by] of kills) { const b = Math.floor((t - contact) / TPS / 5) * 5; (hist[by] ??= {})[b] = (hist[by]![b] ?? 0) + 1; }
  console.log(`kills ${kills.length}; first contact ${((contact - start) / TPS).toFixed(1)} s; last kill ${kills.length ? ((kills[kills.length - 1]![0] - contact) / TPS).toFixed(1) : "-"} s after contact; by killer per 5 s from contact: ${JSON.stringify(hist)}`);
}
