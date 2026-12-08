// Smoke run for the guard-death rule (combat.traits bit 16), outpost-ops#515. Testing only, no tuning: plays defend Level 10 (as the tuner loads it:
// repinned, the generator's defend rules applied, nothing written to disk) with each class bot, with the rule on (the content default, 31) and off (15),
// and once more with an arrivals gate added in memory, because the on-disk Level 10 has none (so with no gate a death sends a settler who walks up on foot, no admission).
//   pnpm exec vite-node tools/guard-death-smoke.ts -- [--level 10] [--seeds 1,2]
import { readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { FULL_BOT, PROFILES, onlyProfile, playBot, type BotProfile } from "../packages/bots/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";

type Json = Record<string, any>;
const args = process.argv.slice(2).filter((a) => a !== "--");
const arg = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const level = Number(arg("level", "10"));
const seeds = arg("seeds", "1,2").split(",").map(Number);

const load = (withGate: boolean): Json => {
  const m = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${level}.json`, "utf8"))) as Json;
  defendLevelRules(m);
  if (withGate) {
    const core = (m["entities"] as Json[]).find((e) => e["type"] === "sink.core")!;
    // arrivals.total must be at least 1, so one scheduled settler comes at gate.initialDelay (6 s) and the timer never fires again (every 9999 s): settlers sent = recruit_arrived - 1
    (m["entities"] as Json[]).push({ type: "struct.gate", id: "gate", at: [core["at"][0], core["at"][1] + 240], arrivals: { every: 9999, total: 1 } });
  }
  return m;
};

const bots: [string, BotProfile][] = [
  ["guards", onlyProfile("guards" as any)], ["turrets", onlyProfile("turrets" as any)], ["drones", onlyProfile("drones" as any)],
  ["human", PROFILES["human"]!], ["full", FULL_BOT],
];
const arms: [string, number, boolean][] = [["rule off", 15, false], ["rule on", 31, false], ["rule on + gate", 31, true]];

console.log(`defend Level ${level}, whole level, seeds ${seeds.join(",")}; traits via content default combat.traits`);
console.log("arm | bot | seed | won | ticks | hash | guardDied | settler_sent (walk-ups / gate queue) | recruit_arrived (gate arm: 1 of them is the scheduled one) | hired | gate | guardDowns | medicHeals");
for (const [arm, traits, withGate] of arms) {
  (content as any).defaults["combat.traits"] = traits;
  for (const [name, profile] of bots) for (const seed of seeds) {
    let died = 0, arrived = 0, downs = 0, heals = 0, hired = 0, walk = 0, queued = 0;
    const m = load(withGate);
    const t0 = Date.now();
    const r = playBot(m, profile, seed, {
      content, maxTicks: 60 * 60 * 30,
      onTick: (_st: any, _b: any, evs: any[]) => { for (const e of evs) { if (e.t === "guard_died") died++; else if (e.t === "recruit_arrived") arrived++; else if (e.t === "settler_sent") { if (e.walkUp) walk++; else queued++; } else if (e.t === "hired") hired++; else if (e.t === "guard_down") downs++; else if (e.t === "medic_heal") heals++; } },
    } as any);
    console.log(`${arm} | ${name} | ${seed} | ${r.won} | ${r.ticks} | ${r.hash} | ${died} | ${walk}/${queued} | ${arrived} | ${hired} | ${withGate ? "added" : "none"} | ${downs} | ${heals} | ${Date.now() - t0} ms`);
  }
}
