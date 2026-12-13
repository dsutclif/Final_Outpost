// Replay one recorded run (a player's or a bot's) from its input records and check the end state.
//   npx vite-node tools/replay-run.ts -- --records run.jsonl --level levels/packs/s1/s1-L010.json
// The file holds one run, one record per line. The level file must be the one of the record's build.
import { readFileSync } from "node:fs";
import { createSim, hashOf } from "../packages/sim/src/index.js";
import { replayInputs, type Rec } from "../packages/sim/src/records.js";
import { levelForMode } from "../packages/client/src/modes.js";
import { applyTimeTarget } from "../packages/client/src/timetarget.js";

export function replay(level: unknown, records: readonly Rec[]): { sameLevel: boolean; hash: string; recorded: string | null; tick: number } {
  const start = records.find((r) => r.k === "start")!;
  let m = level as never as Parameters<typeof applyTimeTarget>[0];
  if (start["mode"]) m = levelForMode(m, start["mode"] as never).manifest;
  if (start["timeTarget"]) m = applyTimeTarget(m, start["timeTarget"] as number);
  if (start["startAt"]) m = { ...m, start: start["startAt"] as [number, number] };
  const sim = createSim({ ...m, seed: start["seed"] as number });
  const sameLevel = hashOf(sim.compiled.manifest) === start["mhash"];
  const end = records.find((r) => r.k === "end");
  replayInputs(sim, records, end ? end.t : Math.max(...records.map((r) => r.t)));
  return { sameLevel, hash: sim.hash(), recorded: (end?.["hash"] as string | undefined) ?? null, tick: sim.state.tick };
}

const argv = process.argv.slice(process.argv.indexOf("--") + 1);
const arg = (name: string): string | undefined => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
if (arg("records") && arg("level")) {
  const records = readFileSync(arg("records")!, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as Rec);
  const r = replay(JSON.parse(readFileSync(arg("level")!, "utf8")), records);
  console.log(JSON.stringify(r));
  if (!r.sameLevel || (r.recorded && r.recorded !== r.hash)) process.exitCode = 1;
}
