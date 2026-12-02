// Structural counter test (panel 2026-12-02), measurement only: patch the content at run time for one trait step, tune the level's core
// waves with per-seed holds for every only-X bot and the "everything but the counter" bot, and write one JSON line per scored wave.
// Steps: A = units never engage what they cannot hurt (combat.traits 1); B = A + towers damage 4 at half the fire rate;
// C = B + guards pierce plating (combat.traits 3) + warlord plating 9. "base" = today's rules. Nothing is written to level files.
// Env: RPS_POLICY=worker|surge (commander policy of the only-X/without bots), RPS_EXTRA=commander,full_worker,full_surge (extra per-seed bots). Step may carry "@slow" (see rps-steps.ts); D = C + towers damage 4 at normal rates.
// Usage: vite-node tools/rps-traits.ts -- <level.json> <base|A|B|C> <out.jsonl> [seeds=4]
import { appendFileSync, readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { tuneDefend } from "../packages/generator/src/defendTune.js";
import { applyStep } from "./rps-steps.js";


const [file, step, out, seeds] = process.argv.slice(2).filter((a) => a !== "--");
if (file && step && out) {
  applyStep(content, step);
  const m = JSON.parse(readFileSync(file, "utf8"));
  const t0 = Date.now();
  const r = tuneDefend(m, content, { searchSeeds: Number(seeds ?? 4), seeds: Number(seeds ?? 4), reshape: true, modes: false, gate: true, realHistory: false, perSeed: true, ...(process.env.RPS_POLICY ? { commanderPolicy: process.env.RPS_POLICY as "worker" | "surge" } : {}), ...(process.env.RPS_EXTRA ? { extraBots: process.env.RPS_EXTRA.split(",") } : {}),
    onWave: (w) => {
      const line = { level: m.id, step, k: w.k, shape: w.shape, scored: w.scored, final: w.final, holds: Object.fromEntries(Object.entries(w.holds).map(([s, h]) => [s, { hold: h.hold, censored: h.censored ?? null }])), perSeed: w.perSeed, budget: w.budget, firstBuy: w.firstBuy, notes: w.notes, counts: w.counts, s: Math.round((Date.now() - t0) / 1000) };
      appendFileSync(out, JSON.stringify(line) + "\n");
      console.log(`w${w.k} ${w.shape} final ${w.final.toFixed(2)} ${Object.entries(w.holds).map(([s, h]) => `${s} ${h.hold.toFixed(2)}${h.censored ?? ""}`).join(" ")}`);
    } });
  console.log(`done ${m.id} step ${step} ${Math.round((Date.now() - t0) / 1000)} s; warnings: ${r.warnings.length}`);
}
