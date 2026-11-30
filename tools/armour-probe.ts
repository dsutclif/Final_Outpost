import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { playBot, onlyProfile } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { cutToWave, scaleWave } from "../packages/generator/src/defendProbe.js";
const [file, strat, mult] = [process.argv[2]!, process.argv[3]!, Number(process.argv[4] ?? 1)];
const m = JSON.parse(JSON.stringify(repin(JSON.parse(readFileSync(file, "utf8")))));
m.params = { ...(m.params ?? {}), "defense.maxLive": 1 };
const K = Math.min(4, m.waves.length - 1);
const x = cutToWave(m, K); x.waves[K].counts = scaleWave({ "hostile.boss_armoured": 3 }, mult); delete x.waves[K].shape;
const last = Math.max(...x.waves.map((w: any) => Number(w.t ?? 0)));
const hired: Record<string, number> = {}; const by: Record<string, number> = {}, died: Record<string, number> = {}; let minHp = 99, idx = -1, bought = new Set<string>();
const r = playBot(x, onlyProfile(strat as any), 1, { maxTicks: Math.round((last + 900) * TPS), onTick: (st, _b, ev) => {
  for (const e of ev as any[]) { if (e.t === "hired") hired[e.pad] = (hired[e.pad] ?? 0) + 1; if (e.t === "hit" && e.target === "hostile") by[e.by] = (by[e.by] ?? 0) + 1; if (e.t === "died" && String(e.kind).startsWith("hostile.boss")) died[e.by ?? "?"] = (died[e.by ?? "?"] ?? 0) + 1; }
  idx = st.waves.idx; (globalThis as any).G = { res: ((st as any).residents ?? []).reduce((a: any, r: any) => (a[(r.assign?.role ?? r.role) + ":" + r.mode] = (a[(r.assign?.role ?? r.role) + ":" + r.mode] ?? 0) + 1, a), {}), tr: st.troops?.length, tick: st.tick, cur: (st as any).resources }; for (const s of st.structures) bought.add(s.type); for (const h of st.hostiles) if (h.type === "hostile.boss_armoured") minHp = Math.min(minHp, h.hp);
} });
console.log(JSON.stringify({ hired, G: (globalThis as any).G, idx, K, bought: [...bought], fail: (r as any).failure ?? (r as any).reason, strat, won: r.won, hitsBy: by, bossDiedBy: died, minHp, armour: (content as any).hostiles["hostile.boss_armoured"].armour, killsBy: r.trace.killsBy }));
