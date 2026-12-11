// S9a phase B, before-build check 3a (S9-plan section 8): does clear rate / stars respond to the wave's arrival rate? Counts fixed, wave k's `rate` set to r (gap dropped), the whole level
// played by the Pilot stand-in ("average") over N seeds, as the tuner's mode check plays it (modes deleted, loadLevel set-up). Diagnostic only: changes nothing in the game or the tuner.
//   pnpm exec vite-node tools/rates-s9-rate-sweep.ts -- <level 010|015|021> <wave k> [--rates 5,10,20,30] [--seeds 30] [--bot average] [--out C:/Users/dougl/fo-tune-data/defend-rates/S9]
// One row per (rate, seed) to <out>/rate-sweep-L<lv>-w<k>.jsonl (resumable); the summary table goes to stdout and <out>/rate-sweep-L<lv>-w<k>.summary.json.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { playBot, PROFILES } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { loadLevel, commit } from "./rates-s7-lib.js";

const args = process.argv.slice(2).filter((a) => a !== "--");
const flag = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const pos = args.filter((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1]!.startsWith("--")));
const [lv = "015", kS = "2"] = pos;
const k = Number(kS), seeds = Number(flag("seeds", "30")), bot = flag("bot", "average");
const rates = flag("rates", "5,10,20,30").split(",").map(Number);
const out = flag("out", "C:/Users/dougl/fo-tune-data/defend-rates/S9");
mkdirSync(out, { recursive: true });
const base = `${out}/rate-sweep-L${lv}-w${k}`;
interface Row { r: number; seed: number; won: boolean; stars: number; peakLive: number; capS: number }
const done = new Map<string, Row>();
if (existsSync(`${base}.jsonl`)) for (const l of readFileSync(`${base}.jsonl`, "utf8").split("\n").filter(Boolean)) { const x = JSON.parse(l) as Row; done.set(`${x.r}/${x.seed}`, x); }

const m0 = loadLevel(lv);
delete m0["modes"];
const waves = m0["waves"] as Record<string, any>[];
const lastT = Math.max(0, ...waves.map((w) => Number(w["t"] ?? 0)));
const wk = waves[k]!;
const t0 = Date.now();
for (const r of rates) for (let sd = 1; sd <= seeds; sd++) {
  if (done.has(`${r}/${sd}`)) continue;
  const x = JSON.parse(JSON.stringify(m0)) as Record<string, any>;
  const w = (x["waves"] as Record<string, any>[])[k]!;
  w["rate"] = r; delete w["gap"];
  const y = playBot(x, PROFILES[bot]!, sd, { maxTicks: Math.round((lastT + 900) * TPS), content });
  const row: Row = { r, seed: sd, won: y.won, stars: y.stars, peakLive: y.defend?.peakLive ?? -1, capS: (y.defend as any)?.capSeconds ?? -1 };
  done.set(`${r}/${sd}`, row);
  appendFileSync(`${base}.jsonl`, JSON.stringify(row) + "\n");
}
const lines = ["| rate /s | wins | clear | 2+ stars | 3 stars | peak live median (max) |", "|---|---|---|---|---|---|"];
const summary: Record<string, unknown>[] = [];
for (const r of rates) {
  const rs = [...done.values()].filter((x) => x.r === r && x.seed <= seeds);
  const n = rs.length, wins = rs.filter((x) => x.won).length, two = rs.filter((x) => x.won && x.stars >= 2).length, three = rs.filter((x) => x.won && x.stars >= 3).length;
  const pk = rs.map((x) => x.peakLive).sort((a, b) => a - b);
  lines.push(`| ${r} | ${wins}/${n} | ${(100 * wins / n).toFixed(0)}% | ${(100 * two / n).toFixed(0)}% | ${(100 * three / n).toFixed(0)}% | ${pk[Math.floor(n / 2)]} (${pk[n - 1]}) |`);
  summary.push({ rate: r, n, wins, two, three, peakMedian: pk[Math.floor(n / 2)], peakMax: pk[n - 1] });
}
console.log(`Level ${lv} wave ${k} (${Object.keys(wk["counts"] ?? {}).join(",")}), bot ${bot}, ${seeds} seeds, commit ${commit()}, ${Math.round((Date.now() - t0) / 1000)} s this run\n${lines.join("\n")}`);
writeFileSync(`${base}.summary.json`, JSON.stringify({ level: lv, wave: k, bot, seeds, commit: commit(), rows: summary }, null, 1) + "\n");
