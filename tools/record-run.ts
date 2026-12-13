// Headless bot runs written as play records (outpost-ops#537): the same records the game uploads for a
// player, one per line. Bot records also say why the bot acted (`act`), when the brain exposes a decision.
//   npx vite-node tools/record-run.ts -- --level levels/packs/s1/s1-L010.json --profile good --seed 1 [--mode pilot] --out run.jsonl
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { PROFILES, playBot } from "../packages/bots/src/index.js";
import { CONTENT_VERSION } from "../packages/content/src/index.js";
import { ENGINE_VERSION } from "../packages/sim/src/index.js";
import { Recorder, decodeChunk, type Chunk, type Rec, type RunMeta } from "../packages/sim/src/records.js";
import { levelForMode } from "../packages/client/src/modes.js";

export interface BotRun { meta: RunMeta; chunk: Chunk; records: Rec[]; hash: string }

export function recordBotRun(level: unknown, profile: string, seed: number, opts: { mode?: "cadet" | "pilot" | "captain"; build?: string } = {}): BotRun {
  const { manifest, version } = opts.mode ? levelForMode(level as never, opts.mode) : { manifest: level as never, version: "base" };
  const id = (manifest as { id: string }).id;
  const meta: RunMeta = { session: `bot-${profile}`, run: `${id}-${profile}-${seed}`, level: id, build: opts.build ?? "local", engine: ENGINE_VERSION, content: CONTENT_VERSION, src: "bot", view: PROFILES[profile]!.view ? "screen" : "full-map" };
  let rec: Recorder | null = null;
  // a headless run plays far faster than it would on a phone: its wall clock is the game's own time from the start
  const t0 = Date.now();
  const res = playBot(manifest, PROFILES[profile]!, seed, {
    record: (sim) => (rec = new Recorder(sim, meta, { profile, version, ...(opts.mode ? { mode: opts.mode } : {}) }, () => t0 + Math.round((sim.state.tick * 1000) / 30))),
  });
  const chunk = (rec as Recorder | null)!.drain()!;
  return { meta, chunk, records: decodeChunk(chunk), hash: res.hash };
}

export const jsonl = (run: BotRun): string => run.records.map((r) => JSON.stringify({ ...run.meta, ...r })).join("\n") + "\n";

const argv = process.argv.slice(process.argv.indexOf("--") + 1);
const arg = (name: string): string | undefined => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
if (arg("level") && arg("out")) {
  const run = recordBotRun(JSON.parse(readFileSync(arg("level")!, "utf8")), arg("profile") ?? "good", Number(arg("seed") ?? 1), { mode: arg("mode") as never });
  mkdirSync(dirname(arg("out")!), { recursive: true });
  writeFileSync(arg("out")!, jsonl(run));
  const end = run.records.at(-1)!;
  console.log(JSON.stringify({ out: arg("out"), records: run.records.length, ticks: end.t, outcome: end["outcome"], hash: run.hash }));
}
