// Pure raider wave replay (orchestrator 2026-12-02): wave 1 only, raiders only (crawlers and swarmlings removed, raider count unchanged), step D,
// per level and seed a converging size search for the turrets, guards, without_turrets, drones and commander bots (surge commander), history as the tuner's probe
// (wave 0 at min only-X hold / separation of the D run). Usage: vite-node tools/rps-pure.ts -- <rps dir> <out.jsonl>
import { appendFileSync, readFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { playBot, onlyProfile, commanderOnlyProfile, withoutProfile } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
import { cutToWave } from "../packages/generator/src/defendProbe.js";
import { reshapeWaves, convergeHold, canHurt, SEPARATION, MAX_SPAWNS } from "../packages/generator/src/defendTune.js";
import { applyStep } from "./rps-steps.js";
const [dir, out] = process.argv.slice(2).filter((a) => a !== "--");
const SLOW: Record<string, string> = { "10": "3", "15": "3", "21": "2" };
const RAIDER = "hostile.raider_humanoid";
const BOTS = ["turrets_first", "guards_first", "without_turrets", "drones_first", "commander"];
for (const L of ["10", "15", "21"]) {
  applyStep(content, `D@${SLOW[L]}`);
  const rows = readFileSync(`${dir}/L${L}-D.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const m = JSON.parse(JSON.stringify(repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8"))))); reshapeWaves(m, content);
  const r0 = rows[0], r1 = rows.find((r: any) => r.k === 1 && r.shape === "raider");
  const perUnit = r1.counts[RAIDER] / r1.final;
  const minHold = Math.min(...["turrets_first", "guards_first", "drones_first"].map((s) => r0.holds[s].hold));
  const g0h = Math.max(1 / 16, Math.min(r0.final, minHold / SEPARATION));
  const hist = Object.fromEntries(Object.entries(r0.counts as Record<string, number>).map(([t, n]) => [t, Math.max(1, Math.round((n * g0h) / r0.final))]));
  const gMax = Math.max(1, MAX_SPAWNS / perUnit);
  const last = (g: number) => { const x = cutToWave(JSON.parse(JSON.stringify(m)), 1); return x; };
  const perSeed: any[] = [];
  for (let seed = 1; seed <= 4; seed++) {
    const row: Record<string, any> = {};
    for (const s of BOTS) {
      const r = convergeHold((g) => {
        const x = cutToWave(JSON.parse(JSON.stringify(m)), 1);
        x.waves[0].counts = { ...hist };
        if (s !== "without_turrets") for (const t of Object.keys(x.waves[0].counts)) if (!canHurt(content, s, t)) delete x.waves[0].counts[t];
        if (Object.keys(x.waves[0].counts).length === 0) x.waves[0].counts["hostile.creature"] = 1;
        x.waves[1].counts = { [RAIDER]: Math.max(1, Math.round(perUnit * g)) };
        const lastT = Math.max(...x.waves.map((w: any) => Number(w.t ?? 0)));
        const base = s === "commander" ? commanderOnlyProfile() : s === "without_turrets" ? withoutProfile("turrets") : onlyProfile(s.replace("_first", "") as any);
        return playBot(x, { ...base, commander: "surge" }, seed, { maxTicks: Math.round((lastT + 900) * TPS) }).won;
      }, 1, 1 / 16, gMax, 1.1);
      row[s] = { hold: r.hold, censored: r.censored };
    }
    perSeed.push({ seed, holds: row });
    console.log(`L${L} s${seed}`, Object.entries(row).map(([k, h]: any) => `${k.replace("_first", "")} ${h.hold.toFixed(2)}${h.censored ?? ""}`).join(" "));
  }
  appendFileSync(out!, JSON.stringify({ level: L, slow: SLOW[L], raiders: perUnit, hist, perSeed }) + "\n");
}
