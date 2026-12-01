import { readFileSync } from "node:fs";
import { playBot, FULL_BOT } from "../packages/bots/src/index.js";
import { TPS } from "../packages/sim/src/index.js";
const m = JSON.parse(readFileSync(process.argv.find((a) => a.endsWith(".json"))!, "utf8"));
playBot(m, FULL_BOT, 1, { maxTicks: 75 * TPS, onTick: (st: any, br: any) => {
  if (st.tick % (10 * TPS) !== 0) return;
  const n = br.nextStep(st); if (n) console.log("rem", JSON.stringify(br.remaining(st, n.pad, n.step)), "cur", br.current?.kind, br.current?.pad ?? "");
  console.log("res", JSON.stringify(st.residents.map((r: any)=>r.role+":"+r.status)), "pad", JSON.stringify(st.pads.find((p: any)=>p.id==="train")), "pl", JSON.stringify({...st.player, stack: undefined}).slice(0,200)); console.log((st.tick / TPS) | 0, "next", n?.step.pad, n?.step.reason, "goalPath", n?.step.goalPath, "stack", st.player.stack.length, "visible", st.pads.filter((p: any) => p.visible && !p.done).map((p: any) => p.id + (p.locked ? "L" : "")).join(","));
} });
