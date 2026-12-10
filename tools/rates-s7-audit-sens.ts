// S7 fixed-input audit (outpost-ops#522): how much the run-level inputs move runLevel's outputs on the score tool's P3 configs (Levels 10, 15, 21; Pilot; walk-up inside path).
//   pnpm exec vite-node tools/rates-s7-audit-sens.ts
import { readFileSync } from "node:fs";
import { compile, TPS } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { content } from "../packages/content/src/index.js";
import { defendInput } from "../packages/bots/src/index.js";
import { pairingTable } from "../packages/generator/src/pairing.js";
import { defaultFit, levelModel } from "../packages/generator/src/windows.js";
import { OPTIONS, PICKUP_TRIP_S, runLevel, type RunCfg } from "../packages/generator/src/replacement.js";
import { fit as chainFit, parse as chainParse } from "./rates-s5-walk.js";

const chainRuns = chainParse("C:/Users/dougl/fo-tune-data/defend-rates/S5/chain-merged.txt"), fit = defaultFit();
const variants: [string, Partial<RunCfg>][] = process.env["TRIPS"] ? process.env["TRIPS"]!.split(",").map((s) => [`trip ${s}`, { pickupTripS: Number(s), ...(process.env["KPT"] ? { killsPerTrip: Number(process.env["KPT"]) } : {}) }] as [string, Partial<RunCfg>]) : [["base", {}], ["kpt48", { killsPerTrip: 48 }], ["kpt10", { killsPerTrip: 10 }], ["trip x4", { pickupTripS: (4 * 2 * 90) / 155 }], ["tail 4000", { tailS: 4000 }]];
for (const [lv, g0] of [["010", 3], ["015", 4], ["021", 3]] as [string, number][]) {
  const m0 = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L${lv}.json`, "utf8"))) as any, cp = compile(m0), m = levelModel(cp, defendInput(m0, content), pairingTable(cp, { level: `s1-L${lv}` }), `s1-L${lv}`), L = Number(lv);
  const rs = chainRuns.filter((r) => r.L === L && r.arm === "walkup" && r.keep === 0), D = Math.min(...rs.map((r) => r.D));
  const inside = chainFit(rs.filter((r) => r.D === D).find((r) => r.mode === "inside")!, 0, 1);
  const cfg: RunCfg = { m, fit, skill: 0.982, option: OPTIONS[0]!.o, g0, bank0: Number(m0.params["start.currency"]), path: "walkupInside", chain: inside.chain, padDistU: D,
    settlerInsideTicks: inside.pred.inside, admitTicks: 1, lagS: 34.3, pickShare: 1, build: true };
  for (const build of [true, false]) for (const [name, v] of variants) {
    const run = runLevel({ ...cfg, build, ...v }), ws = m.cp.manifest.waves as { t: number }[], lastT = run.kills.length ? Math.max(...run.kills.map((k) => k.t)) : 0;
    const pick = run.waves.map((w, i) => Math.ceil(run.kills.filter((k) => k.wave === i).length / (v.killsPerTrip ?? 20)) * (v.pickupTripS ?? PICKUP_TRIP_S));
    console.log(`L${lv} ${build ? "build" : "guards"} ${name.padEnd(9)} | deaths ${run.waves.map((w) => w.deaths.length).join("/")} | flags ${run.waves.map((w) => w.flags.join("+") || "-").join(" ; ")} | busyS ${run.waves.map((w) => w.busyS.toFixed(1)).join("/")} | pickupS ${pick.map((x) => x.toFixed(1)).join("/")} | windowS ${run.waves.map((w) => w.windowS.toFixed(1)).join("/")} | kills ${run.kills.length} lastKill-lastStart ${(lastT - ws[ws.length - 1]!.t).toFixed(1)} s`);
  }
}
