// Flags known gaps between the defend-rates calculator and the sim (tools/CHECKS.md, "When the calculator and the sim disagree").
// A row is one quantity read both ways: calc = what the calculator says, sim = what the sim measured. Pure: no sim or render imports.
//   pnpm exec vite-node tools/calc-sim-gap.ts -- [rows.json]     (default tools/calc-sim-gaps.json)
// Prints one line per row; exits 1 when a row is flagged and not marked `known: true` (a recorded bias is reported, it does not fail).
// The pure flagGaps lives in tools/calc-sim-gap-core.ts (import that, not this file: this one runs the CLI).
import { flagGaps, type GapRow } from "./calc-sim-gap-core.js";

async function main(): Promise<void> {
  const { readFileSync } = await import("node:fs");
  const { resolve } = await import("node:path");
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const file = resolve(process.env["INIT_CWD"] ?? process.cwd(), args[0] ?? "tools/calc-sim-gaps.json");
  const data = JSON.parse(readFileSync(file, "utf8")) as { rows?: GapRow[]; limit?: number };
  const out = flagGaps(data.rows ?? [], data.limit === undefined ? {} : { limit: data.limit });
  let bad = 0;
  for (const r of out) {
    const tag = r.flagged ? (r.known ? "KNOWN" : "FLAG") : "ok";
    if (r.flagged && !r.known) bad++;
    console.log(`${tag} ${r.id}: calc ${r.calc} sim ${r.sim} ratio ${r.ratio.toFixed(3)} ${r.direction} (limit ${r.limit}) ${r.what}`);
  }
  console.log(`${out.length} rows, ${bad} unrecorded gaps`);
  process.exitCode = bad > 0 ? 1 : 0;
}

void main();
