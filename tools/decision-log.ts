// Play one level with one bot and write its decision log as one plain sentence per action (outpost-ops#538).
//   pnpm exec vite-node tools/decision-log.ts -- --level levels/packs/s1/s1-L010.json --profile floor --seed 1 --out <file.txt>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { TPS } from "../packages/sim/src/index.js";
import { PROFILES, describeDecision, playBot, type DecisionRecord } from "../packages/bots/src/index.js";

const arg = (name: string, fallback?: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : fallback;
  if (v === undefined) throw new Error(`--${name} is required`);
  return v;
};

const level = arg("level"), seed = Number(arg("seed", "1")), out = arg("out");
const profile = PROFILES[arg("profile", "floor")];
if (!profile) throw new Error(`unknown profile; use one of ${Object.keys(PROFILES).join(", ")}`);
const records: DecisionRecord[] = [];
const r = playBot(JSON.parse(readFileSync(level, "utf8")), profile, seed, { onDecision: (d) => records.push(d) });
const head = [
  `${level}  bot ${profile.name}  seed ${seed}`,
  `Result: ${r.won ? "won" : "lost"} (${r.reason}) at ${Math.round(r.ticks / TPS)} s, ${r.stars} star(s), ${records.length} actions, sim hash ${r.hash}`,
  "",
];
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, [...head, ...records.map((d) => describeDecision(d, TPS))].join("\n") + "\n");
console.log(head[1]);
console.log(`${records.filter((d) => d.decision.usedLevelData).length} actions used level data -> ${out}`);
