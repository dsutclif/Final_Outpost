import { readFileSync } from "node:fs";
import { PROFILES, playBot } from "../packages/bots/src/index.js";
import { TPS, compile } from "../packages/sim/src/index.js";
// Defend rates S8 demo (scratch copies, no level file changes). Usage: npx vite-node tools/rates-s8-demo.ts
// 1. Level 10, last wave (3 warlords + 113 creatures, gap 0.24) converted to rate 6 / ramp 5: the first 30 spawn ticks and types next to
//    the expansion formula, and the measured arrival rate per second in a good-bot run.
// 2. Level 15, wave 4 (250 raiders, gap 0.3) converted to rate 30: stalled ticks, shift events and walkers parked at their spawn point.
const load = (L: string) => JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8"));
const lines: string[] = [];
const say = (s = "") => lines.push(s);

function convert(lv: any, idx: number, fields: Record<string, number>) {
  const w = { ...lv.waves[idx] };
  delete w.gap;
  Object.assign(w, fields);
  lv.waves = lv.waves.map((x: any, i: number) => (i === idx ? w : x));
  return lv;
}

// --- 1. Level 10
{
  const idx = 3, rate = 6, ramp = 5, from = 0.25;
  const lv = convert(load("10"), idx, { rate, ramp });
  const cw = compile(lv).waves[idx]!;
  say("## 1. Level 10, wave 4 as rate 6 / ramp 5 (rampFrom default 0.25)");
  say("");
  say(`Formula: the rate at tick i of the wave is r(i) = ${rate} * (${from} + ${1 - from} * min(i, ${ramp * TPS}) / ${ramp * TPS}) per second;`);
  say("spawn k comes at the first tick t where sum over i < t of r(i) / 30 reaches k (spawn 0 at the start). Types: largest deficit first.");
  say("");
  say("| k | tick | gap | rate at that tick (/s) | type |");
  say("|---|---|---|---|---|");
  for (let k = 0; k < 30; k++) {
    const t = cw.offsets![k]!, r = rate * (from + (1 - from) * Math.min(t, ramp * TPS) / (ramp * TPS));
    say(`| ${k} | ${t} | ${k ? t - cw.offsets![k - 1]! : "-"} | ${r.toFixed(2)} | ${cw.types[k]!.replace("hostile.", "")} |`);
  }
  const planned: number[] = [];
  for (const t of cw.offsets!) planned[Math.floor(t / TPS)] = (planned[Math.floor(t / TPS)] ?? 0) + 1;
  for (const seed of [1, 2]) {
    let start = -1, prevId = -1;
    const got: number[] = [];
    const r = playBot(lv, PROFILES["good"]!, seed, {
      maxTicks: 60 * 60 * 20,
      onTick: (st) => {
        if (start < 0 && st.waves.idx === idx + 1) { start = st.tick - 1; prevId = st.nextHostileId - 1; } // the start tick spawned spawn 0
        if (start >= 0 && st.waves.idx === idx + 1) {
          const n = st.nextHostileId - prevId;
          if (n > 0) { const s = Math.floor((st.tick - 1 - start) / TPS); got[s] = (got[s] ?? 0) + n; }
          prevId = st.nextHostileId;
        }
      },
    });
    say("");
    say(`Good bot, seed ${seed}: won=${r.won} ticks=${r.ticks}. Arrivals per second of the wave, measured vs planned:`);
    say("");
    say("| second | measured | planned | formula mean rate (/s) |");
    say("|---|---|---|---|");
    for (let s = 0; s < Math.max(got.length, planned.length); s++) {
      const mid = (s + 0.5) * TPS, rr = rate * (from + (1 - from) * Math.min(mid, ramp * TPS) / (ramp * TPS));
      say(`| ${s} | ${got[s] ?? 0} | ${planned[s] ?? 0} | ${rr.toFixed(2)} |`);
    }
    say(`Total measured ${got.reduce((a, b) => a + (b ?? 0), 0)} of ${cw.types.length}.`);
  }
}

// --- 2. Level 15
{
  const idx = 3;
  const lv = convert(load("15"), idx, { rate: 30 });
  say("");
  say("## 2. Level 15, wave 4 (250 raiders) as rate 30, good bot");
  say("");
  say("| seed | won | wave spawns | ticks the cap held a due spawn (shift +1) | stall episodes | final shift | max walkers parked at spawn | walker-ticks parked | max spawns in one tick |");
  say("|---|---|---|---|---|---|---|---|---|");
  for (const seed of [1, 2]) {
    let stalled = 0, episodes = 0, grewLast = false, lastShift: number | undefined, finalShift = 0, maxParked = 0, parkedTicks = 0, maxPer = 0, spawns = 0, prevId = -1;
    const r = playBot(lv, PROFILES["good"]!, seed, {
      maxTicks: 60 * 60 * 20,
      onTick: (st) => {
        const W = st.waves;
        if (W.idx === idx + 1) {
          if (prevId < 0) prevId = st.nextHostileId - 1;
          const n = st.nextHostileId - prevId; prevId = st.nextHostileId;
          spawns += n; maxPer = Math.max(maxPer, n);
          // the shift grows by one on each tick the cap held a due spawn; an episode is a run of such ticks
          const grew = W.shift !== undefined && W.shift !== lastShift;
          if (grew) { stalled++; if (!grewLast) episodes++; finalShift = W.shift!; }
          grewLast = grew; lastShift = W.shift;
          const parked = (st.approaching ?? []).filter((a) => a.pos.x === a.to.x && a.pos.y === a.to.y).length;
          maxParked = Math.max(maxParked, parked); parkedTicks += parked;
        }
      },
    });
    say(`| ${seed} | ${r.won} | ${spawns} | ${stalled} | ${episodes} | ${finalShift} | ${maxParked} | ${parkedTicks} | ${maxPer} |`);
  }
}
console.log(lines.join("\n"));
