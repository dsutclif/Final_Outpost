// S7 fix E (outpost-ops#522): measure tower kill capacity on a raider wave in the sim. Changes nothing in the game.
//   pnpm exec vite-node tools/rates-s7-fix-towers.ts -- <level> <wave> <mult> [seed] [bot]   (rate axis, as S7 Part A's margin rows)
// Prints: the towers standing at the wave start, kills per second (all, and while the wave is spawning), live count, the first second an
// attacker is within reach of the core (baseRange) and how many distinct attackers ever got there (the leak), and the loss time.
import { content } from "../packages/content/src/index.js";
import { compile, TPS } from "../packages/sim/src/index.js";
import { playBot } from "../packages/bots/src/index.js";
import { TAIL, loadLevel, profileFor, sizedLevel, waveSetup } from "./rates-s7-lib.js";

const pos = process.argv.slice(2).filter((a) => a !== "--");
const [lv = "015", kS = "1", multS = "8", seedS = "1", bot = "turrets_first"] = pos;
const k = Number(kS), mult = Number(multS), seed = Number(seedS);
const ws = waveSetup(loadLevel(lv), k), x = sizedLevel(ws, "rate", mult);
const cp = compile(x as any);
const baseRange = (cp as any).defense?.baseRange ?? 64;
const lastT = Math.max(0, ...((x as any).waves as any[]).map((w) => Number(w.t ?? 0)));

let start = -1, endTick = 0, spawnEnd = -1, peak = 0, firstNear = -1;
const kills: number[] = [], live: number[] = [], near = new Set<number>(), spawned = new Set<number>();
let towersAtStart: string[] = [], towerInfo = "";
const evTypes = new Set<string>();
const y = playBot(x as any, profileFor(bot), seed, {
  maxTicks: Math.round((lastT + TAIL) * TPS),
  onTick: (st: any, _b: any, ev: any[]) => {
    endTick = st.tick;
    for (const e of ev) {
      evTypes.add(e.t);
      if (e.t === "wave_started" && e.idx - 1 === k) {
        start = st.tick;
        towersAtStart = st.structures.map((s: any) => s.type);
        const g0 = st.hostiles[0]; towerInfo = st.structures.filter((s: any) => s.type === "struct.ranged_defense").map((s: any) => `{${Object.entries(s).filter(([kk, v]) => typeof v !== "object" || kk === "pos").map(([kk, v]) => `${kk}=${kk === "pos" ? Math.round(Math.hypot((v as any).x - st.core.pos.x, (v as any).y - st.core.pos.y) / 1000) + "core" : v}`).join(" ")}}`).join(" ");
      }
      if (start >= 0 && e.t === "died" && typeof e.kind === "string" && e.kind.startsWith("hostile.")) { const sec = Math.floor((st.tick - start) / TPS); kills[sec] = (kills[sec] ?? 0) + 1; }
    }
    if (start < 0) return;
    const sec = Math.floor((st.tick - start) / TPS), core = st.core.pos;
    live[sec] = Math.max(live[sec] ?? 0, st.hostiles.length); peak = Math.max(peak, st.hostiles.length);
    for (const h of st.hostiles) {
      if (!spawned.has(h.id)) { spawned.add(h.id); spawnEnd = st.tick; }
      const dx = h.pos.x - core.x, dy = h.pos.y - core.y;
      if (dx * dx + dy * dy <= baseRange * baseRange) { if (firstNear < 0) firstNear = st.tick; near.add(h.id); }
    }
  },
} as any);

const s = (t: number) => (t < 0 ? "-" : ((t - start) / TPS).toFixed(1));
const tw = new Map<string, number>(); for (const t of towersAtStart) tw.set(t, (tw.get(t) ?? 0) + 1);
const totalKills = kills.reduce((a, b) => a + (b ?? 0), 0), spawnS = (spawnEnd - start) / TPS;
const killsInSpawn = kills.slice(0, Math.ceil(spawnS)).reduce((a, b) => a + (b ?? 0), 0);
console.log(`L${lv} w${k} x${mult} seed ${seed} ${bot}: ${y.won ? "WON" : "LOST"} end ${s(endTick)} s; attackers ${spawned.size}, last spawn ${spawnS.toFixed(1)} s, peak live ${peak}`);
console.log(`  structures at the wave start: ${[...tw].map(([t, n]) => `${t} x${n}`).join(", ") || "none"}`);
console.log(`  kills ${totalKills} (${killsInSpawn} while spawning); first attacker within baseRange ${baseRange} of the core at ${s(firstNear)} s; distinct attackers that got there: ${near.size}`);
console.log(`  kills/s by second: ${Array.from(kills, (v) => v ?? 0).join(" ")}`);
console.log(`  live by second:    ${Array.from(live, (v) => v ?? 0).join(" ")}`);
console.log(`  towers: ${towerInfo}`);
if (process.env.EVT) console.log(`  event types: ${[...evTypes].join(" ")}`);
