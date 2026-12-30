// Slot recipe keys for a pool run (outpost-ops#254): how many distinct recipes the slots hold, and the largest group.
// A pool level can only fill a slot of its own family, goal and mechanics, so the distinct-key count bounds the pool share.
//   pnpm exec vite-node tools/pool-recipe-keys.ts -- --from 6 --to 21 [--offset 0]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE_VERSION } from "../packages/sim/src/index.js";
import { sequenceRange, type RecipeRegister } from "../packages/sequencer/src/index.js";

const arg = (name: string, d: string): string => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1]! : d; };
const from = Number(arg("--from", "6")), to = Number(arg("--to", "21")), offset = Number(arg("--offset", "0"));
const register = JSON.parse(readFileSync(join(import.meta.dirname, "..", "packages", "sequencer", "data", "recipe-register.json"), "utf8")) as RecipeRegister;
const all = sequenceRange(1, to, [], { targetOffset: offset, register, engine: ENGINE_VERSION });
const slots = all.slice(from - 1, to);
// the pool fit rule (pool.ts): family, secondary, goal and the sorted mechanics
const keyOf = (q: (typeof slots)[number]): string => [q.family, q.secondary ?? "-", q.goalType, [...q.features].sort().join("+") || "-"].join("|");
const groups = new Map<string, number[]>();
slots.forEach((q, i) => groups.set(keyOf(q), [...(groups.get(keyOf(q)) ?? []), from + i]));
console.log(`slots ${from}-${to}: ${slots.length} slots, ${groups.size} distinct recipe keys, largest group ${Math.max(...[...groups.values()].map((g) => g.length))}`);
for (const [k, g] of [...groups].sort((a, b) => b[1].length - a[1].length)) console.log(`  ${g.length} x ${k}  (Levels ${g.map((n) => n).join(",")})`);
