// S2 audit part 2 (outpost-ops#517), items 1, 3 and 4: the guard chain on Levels 10, 15 and 21, timed tick by tick. Read-only: no sim, content or level file is edited.
// One scripted run per level and arm. The guard death is FORCED (hitGuard with lethal damage, the same function a hostile's hit calls), not left to a bot.
//   pnpm exec vite-node tools/rates-s2-chain.ts -- [--levels 10,15,21]
// Setup in every run (the same on all three levels): the level as the tuner loads it (repinned, defendLevelRules), the barracks done, the "guard by hand first" flag set, the
// commander carrying 400 scrap, then EVERY idle resident hired as a guard through the real hire pad (so the base has no spare idle resident and the price count is real),
// the guards walk to their posts, then one guard dies. The commander is the only scripted actor; nothing hostile is on the map.
import { readFileSync } from "node:fs";
import { createSim, FP, TPS, padCost, guardPost, attackedSide, outsideLines, blockedAt, within, type SimEvent } from "../packages/sim/src/index.js";
import { hitGuard } from "../packages/sim/src/systems/guards.js";
import { coreFuelCap } from "../packages/sim/src/systems/core.js";
import { repin } from "../packages/rater/src/index.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";

type Json = Record<string, any>;
const args = process.argv.slice(2).filter((a) => a !== "--");
const arg = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const levels = arg("levels", "10,15,21").split(",").map(Number);
const u = (v: number): string => (v / FP).toFixed(1);
const xy = (p: { x: number; y: number }): string => `(${u(p.x)},${u(p.y)})`;
const secs = (t: number): string => (t / TPS).toFixed(2);

function load(L: number, withGate: boolean): Json {
  const m = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${L}.json`, "utf8"))) as Json;
  defendLevelRules(m);
  // fixture: the waves are pushed out of reach so nothing hostile spawns during a measurement (the chain is timed with no enemy on the map)
  ((m["waves"] ?? []) as Json[]).forEach((w, i) => { w["t"] = 99999 + i; });
  if (withGate) { // the smoke's gated arm (tools/guard-death-smoke.ts): one gate entity at the core's x, 240 u south of the core
    const core = (m["entities"] as Json[]).find((e) => e["type"] === "sink.core")!;
    (m["entities"] as Json[]).push({ type: "struct.gate", id: "gate", at: [core["at"][0], core["at"][1] + 240], arrivals: { every: 9999, total: 1 } });
  }
  return m;
}

interface Logged { tick: number; e: SimEvent }

class Run {
  sim: ReturnType<typeof createSim>; st: any; cp: any; log: Logged[] = []; last: SimEvent[] = []; spawn: { x: number; y: number };
  constructor(m: Json) { this.sim = createSim(m as never); this.st = this.sim.state; this.cp = this.sim.compiled; this.spawn = { ...this.st.player.pos }; }
  step(dx = 0, dy = 0): SimEvent[] {
    this.st.core.fuel = coreFuelCap(this.st, this.cp); // fixture: core fuel held full so the lifeline never ends the run
    const ev = this.sim.step({ dx, dy });
    this.last = ev;
    for (const e of ev) this.log.push({ tick: this.st.tick, e });
    return ev;
  }
  idle(n: number): void { for (let i = 0; i < n; i++) this.step(); }
  /** One tick of commander walking straight at `to` (his last step stops exactly on it); returns true when he is within 1 u of it. */
  walkStep(to: { x: number; y: number }): boolean {
    const p = this.st.player.pos, sp = this.cp.player.speed;
    const dx = to.x - p.x, dy = to.y - p.y;
    if (Math.hypot(dx, dy) < 1 * FP) return true;
    this.step(Math.round(dx * FP / sp), Math.round(dy * FP / sp));
    return Math.hypot(to.x - this.st.player.pos.x, to.y - this.st.player.pos.y) < 1 * FP;
  }
  walkTo(to: { x: number; y: number }, max = 4000): void {
    for (let i = 0; i < max; i++) if (this.walkStep(to)) return;
    throw new Error(`walkTo ${xy(to)}: no arrival, commander at ${xy(this.st.player.pos)}`);
  }
}

/** Hire every idle resident as a guard through the real pad; returns the (count before, scrap price) of each hire. */
function hireAll(r: Run, keepIdle: number): { n: number; price: number; tick: number }[] {
  const { st, cp } = r;
  const pad = st.pads.find((p: any) => p.id === "train");
  const ent = cp.entityById["train"];
  const hires: { n: number; price: number; tick: number }[] = [];
  const idleLeft = (): number => st.residents.filter((x: any) => x.status === "ok" && x.role === "idle").length;
  while (idleLeft() > keepIdle) {
    r.walkTo({ x: pad.pos.x - 40 * FP, y: pad.pos.y });   // step off the pad (west: the barracks upgrade pad is 46 u south of it) (a purchase makes the player leave before the next pad payment)
    r.walkTo({ ...pad.pos });
    const n0 = st.defenceBought ?? 0, price = padCost(st, cp, ent)["res.salvage"]!;
    let got = false;
    for (let i = 0; i < 400 && !got; i++) for (const e of r.step()) if (e.t === "hired") got = true;
    if (!got) throw new Error(`hire did not happen: hires so far ${hires.length}, pad ${JSON.stringify({ v: pad.visible, l: pad.locked, d: pad.done, paid: pad.paid })}, player ${xy(st.player.pos)} padId ${st.player.padId} dwell ${st.player.padDwell} actCd ${st.player.actCd} leave ${st.player.padLeave}, stack ${st.player.stack.length}, idle ${idleLeft()}`);
    hires.push({ n: n0, price, tick: st.tick });
  }
  return hires;
}

function setup(L: number, withGate: boolean, keepIdle: number) {
  const r = new Run(load(L, withGate));
  const { st, cp } = r;
  if (!(cp.defense.traits & 16)) throw new Error("bit 16 is off");
  const barracks = st.pads.find((p: any) => p.id === "barracks");
  if (barracks) { barracks.done = true; if (!st.built.includes("barracks")) st.built.push("barracks"); }
  st.manual ??= { src: {}, done: [] }; if (!st.manual.done.includes("guard")) st.manual.done.push("guard");
  for (let i = 0; i < 400; i++) st.player.stack.push("res.salvage");
  if (withGate) st.timers.gateLeft = 0; // no scheduled arrival: the only settler is the death settler
  r.step();
  const hires = hireAll(r, keepIdle);
  r.idle(90 * TPS);                    // guards settle at their posts
  return { r, hires };
}

type StartKind = "spawn" | "post";

type Mode = "asap" | "inside";
interface Row { L: number; arm: string; start: StartKind; mode: Mode; keep: number; nBefore: number; price: number; dist: number; tMoved: number; tAtGate: number; tAdmit: number; tInside: number; tAtPad: number; tFirstPay: number; tHired: number; tAtPost: number; hiredWas: string; stuck: string }
const rows: Row[] = [];

/** One run: set the base up, kill guard post 0, run the commander script, time every step. `mode`: "asap" = pay the moment the pad takes it; "inside" = hold just off the pad until the settler is inside the wall. */
function chain(L: number, arm: "walkup" | "gated", start: StartKind, mode: Mode, keepIdle: number): string[] {
  const { r, hires } = setup(L, arm === "gated", keepIdle);
  const { st, cp } = r;
  const out: string[] = [];
  const guards = st.residents.filter((x: any) => cp.roles[x.role]?.behavior === "guard");
  const victim = guards.find((g: any) => g.assign.post === 0)!;
  const pad = st.pads.find((p: any) => p.id === "train");
  const ent = cp.entityById["train"];
  const startPos = start === "spawn" ? { ...r.spawn } : { ...victim.pos };
  // the commander stands at `startPos` (his level spawn, or beside the guard that is about to die), off the pad, for 2 s before the death
  r.walkTo({ x: pad.pos.x - 60 * FP, y: pad.pos.y }); r.walkTo(startPos); r.idle(2 * TPS);
  const nBefore = st.defenceBought ?? 0, price = padCost(st, cp, ent)["res.salvage"]!;
  const t0 = st.tick;
  const ev: SimEvent[] = [];
  hitGuard(st, cp, victim, 9999, ev); for (const e of ev) r.log.push({ tick: st.tick, e });
  const logFrom = r.log.length - ev.length;
  const sent = ev.find((e) => e.t === "settler_sent") as Extract<SimEvent, { t: "settler_sent" }>;
  const guardIdsBefore = new Set(guards.map((g: any) => g.id));
  const gate = cp.gate;
  const admit = gate ? { x: gate.pos.x, y: gate.pos.y + gate.admitOffsetY } : null;
  let tAtGate = -1, tAtPad = -1, tFirstPay = -1, tLastPay = -1, tHired = -1, tAtPost = -1, newG: any = null, tAdmit = -1, tMoved = -1, tInside = -1;
  const trace: string[] = [];
  const padRange = cp.pads.range, hold = padRange + 8 * FP;
  const maxT = 200 * TPS;
  for (let i = 0; i < maxT && tAtPost < 0; i++) {
    const cmdPos = st.player.pos;
    const settler = st.residents.find((x: any) => x.id === sent.resident);
    const inside = !!settler && !outsideLines(st, settler.pos);
    if (arm === "gated" && tAdmit < 0) {
      if (within(cmdPos, admit!, gate.admitRange)) { if (tAtGate < 0) tAtGate = st.tick - t0; r.step(); } else r.walkStep(admit!);
    } else if (mode === "inside" && !inside && !newG) {
      if (!within(cmdPos, pad.pos, hold)) r.walkStep(pad.pos); else r.step(); // wait just off the pad
    } else if (!within(cmdPos, pad.pos, padRange)) r.walkStep(pad.pos); else r.step();
    for (const e of r.last) {
      if (e.t === "recruit_arrived") tAdmit = st.tick - t0;
      if (e.t === "moved_in" && tMoved < 0) tMoved = st.tick - t0;
      if (e.t === "pad_paid" && e.pad === "train") { if (tFirstPay < 0) tFirstPay = st.tick - t0; tLastPay = st.tick - t0; }
      if (e.t === "hired" && e.pad === "train") { tHired = st.tick - t0; newG = st.residents.find((x: any) => x.id === e.resident); }
    }
    if (tInside < 0 && inside) tInside = st.tick - t0;
    if (tAtPad < 0 && within(st.player.pos, pad.pos, padRange) && (arm === "walkup" || tAdmit >= 0)) tAtPad = st.tick - t0;
    if (settler && (st.tick - t0) % 30 === 0 && trace.length < 90) trace.push(`t=${secs(st.tick - t0)}s settler ${xy(settler.pos)} ${settler.status}/${settler.role} ${outsideLines(st, settler.pos) ? "outside" : "inside"}  cmd ${xy(st.player.pos)}${newG ? `  guard dist to post ${(Math.hypot(newG.pos.x - guardPost(st, cp, newG.assign.post ?? 0, null).x, newG.pos.y - guardPost(st, cp, newG.assign.post ?? 0, null).y) / FP).toFixed(1)} u` : ""}`);
    if (newG) {
      const post = guardPost(st, cp, newG.assign.post ?? 0, cp.roles[newG.role].rally ? attackedSide(st) : null);
      if (within(newG.pos, post, cp.residents.arrive)) tAtPost = st.tick - t0;
    }
  }
  const post = newG ? guardPost(st, cp, newG.assign.post ?? 0, null) : null;
  const ls = (t: number): string => (t < 0 ? "-" : `${t} ticks / ${secs(t)} s`);
  const dist = Math.hypot(startPos.x - pad.pos.x, startPos.y - pad.pos.y) / FP;
  const stuck = newG && tAtPost < 0 ? `STUCK: after ${maxT / TPS} s the new guard is at ${xy(newG.pos)}, ${outsideLines(st, newG.pos) ? "outside" : "inside"} the wall, ${(Math.hypot(newG.pos.x - post!.x, newG.pos.y - post!.y) / FP).toFixed(0)} u from its post` : "";
  if (newG && tAtPost < 0) { const dbg: string[] = []; for (let i = 0; i < 6; i++) { r.step(); dbg.push(xy(newG.pos)); } const bl = [[1,0],[0,1],[1,-1],[2,-2],[3,-3],[6,-5.5]].map(([a,b]) => `${a},${b}:${blockedAt(st, cp, newG.pos.x + a * FP, newG.pos.y + b * FP)}`).join(" "); console.log(`DEBUG hostiles ${st.hostiles.length} ${JSON.stringify(st.hostiles.slice(0,3).map((h: any) => [h.type, (h.pos.x/FP).toFixed(0), (h.pos.y/FP).toFixed(0), h.hp]))} wave idx ${st.waves.idx} tick ${st.tick}`); console.log(`DEBUG blockedAt around the stuck guard (dx,dy in u): ${bl}`); console.log(`DEBUG stuck guard ${newG.id}: status ${newG.status} role ${newG.role} mode ${newG.mode} target ${newG.target} acc ${newG.acc} post ${xy(post!)} next positions ${dbg.join(" ")}`); }
  const hiredWas = !newG ? "nobody" : newG.id === sent.resident ? "the death settler" : "a spare idle resident";
  rows.push({ L, arm, start, mode, keep: keepIdle, nBefore, price, dist, tMoved, tAtGate, tAdmit, tInside, tAtPad, tFirstPay, tHired, tAtPost, hiredWas, stuck });
  out.push(`### Level ${L}, ${arm} arm, commander starts at ${start === "spawn" ? "his level spawn" : "the dead guard's post"} ${xy(startPos)}, mode ${mode}, spare idle residents kept: ${keepIdle}`);
  out.push(`guards before the death: ${guards.length} (hired through the pad at count n = ${hires.map((h) => h.n).join(",")} for ${hires.map((h) => h.price).join(",")} scrap); victim = guard id ${victim.id}, post 0, at ${xy(victim.pos)}; housing slots ${cp.housing.base}, population before the death ${guards.length + st.residents.filter((x: any) => x.role === "idle" && x.status === "ok").length}`);
  out.push(`replacement hire: defenceBought before = ${nBefore}, price ${price} scrap; commander ${dist.toFixed(1)} u from the hire pad ${xy(pad.pos)} (pad range ${padRange / FP} u)`);
  out.push(`settler_sent: ${JSON.stringify(r.log.slice(logFrom).find((l) => l.e.t === "settler_sent")?.e)}`);
  out.push(`t=0 guard_died (tick ${t0}); settler_sent 0; ${arm === "gated" ? `commander at the gate admit spot ${ls(tAtGate)}; recruit_arrived ${ls(tAdmit)}; ` : ""}moved_in ${ls(tMoved)}; settler inside the wall ${ls(tInside)}; commander on the pad ${ls(tAtPad)}; first pad_paid ${ls(tFirstPay)}; last pad_paid ${ls(tLastPay)}; hired ${ls(tHired)} (${hiredWas}); guard at its post ${ls(tAtPost)}${stuck ? "  " + stuck : ""}`);
  out.push(`new guard id ${newG?.id} role ${newG?.role} post index ${newG?.assign.post} at ${post ? xy(post) : "?"}; guards now on that post index: ${st.residents.filter((x: any) => cp.roles[x.role]?.behavior === "guard" && x.assign.post === newG?.assign.post).map((x: any) => x.id).join(",")}; was the dead guard's post index ${victim.assign.post} refilled? ${st.residents.some((x: any) => cp.roles[x.role]?.behavior === "guard" && x.assign.post === victim.assign.post && !guardIdsBefore.has(x.id)) ? "yes" : "no"}`);
  out.push(`total death to operational (at post): ${ls(tAtPost)}; death to hired: ${ls(tHired)}; hired to at post: ${tAtPost >= 0 && tHired >= 0 ? ls(tAtPost - tHired) : "-"}`);
  out.push(...trace.map((s) => "  " + s));
  return out;
}

const plan: ["walkup" | "gated", StartKind, Mode, number][] = [
  ["walkup", "spawn", "asap", 0], ["walkup", "spawn", "inside", 0], ["walkup", "post", "asap", 0], ["walkup", "post", "inside", 0], ["walkup", "spawn", "asap", 1],
  ["gated", "spawn", "asap", 0], ["gated", "spawn", "inside", 0], ["gated", "post", "inside", 0],
];
for (const L of levels) {
  console.log(`\n==================== Level ${L} ====================`);
  for (const [arm, start, mode, keep] of plan) {
    try { console.log(chain(L, arm, start, mode, keep).join("\n")); } catch (e) { console.log(`### Level ${L} ${arm} ${start} ${mode} keep ${keep}: FAILED ${(e as Error).message}`); }
    console.log("");
  }
}
const ls2 = (t: number): string => (t < 0 ? "-" : secs(t));
console.log("\n==================== SUMMARY (seconds from the guard's death) ====================");
console.log("level | arm | commander at | mode | spare idle | defenceBought / price | dist to pad (u) | moved_in | at gate | recruit_arrived | settler inside wall | commander on pad | first pay | hired | at post | hired was | stuck");
for (const w of rows) console.log(`${w.L} | ${w.arm} | ${w.start} | ${w.mode} | ${w.keep} | ${w.nBefore} / ${w.price} | ${w.dist.toFixed(0)} | ${ls2(w.tMoved)} | ${ls2(w.tAtGate)} | ${ls2(w.tAdmit)} | ${ls2(w.tInside)} | ${ls2(w.tAtPad)} | ${ls2(w.tFirstPay)} | ${ls2(w.tHired)} | ${ls2(w.tAtPost)} | ${w.hiredWas} | ${w.stuck || "no"}`);
