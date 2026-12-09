// S2 audit part 2 (outpost-ops#517), items 1 to 4: the guard chain on Levels 10, 15 and 21, timed tick by tick, with the formula checked against every run.
// Read-only: no sim, content or level file is edited. Run (about 4 minutes for the three levels):
//   npx vite-node tools/rates-s2-chain.ts -- --levels 10,15,21
// One scripted run per level and arm. The guard death is FORCED (hitGuard with lethal damage, the same function a hostile's hit calls), not left to a bot.
// Setup in every run (the same on all three levels): the level as the tuner loads it (repinned, defendLevelRules), waves pushed out of reach so nothing hostile is on the map,
// core fuel held full each tick, the barracks done, the "guard by hand first" flag set, the commander carrying 400 scrap, then EVERY idle resident hired as a guard through the
// real hire pad (so the base has no spare idle resident and the price count is real), the guards walk to their posts (90 s), then guard post 0 dies. The commander is the only scripted actor.
// "Operational" (defined from the code): the new guard stands within one body gap (2 x guards.radius = 12 u) of its post. Why not "within residents.arrive (3 u)": the replacement is given
// the same post index as the last-hired guard (pads.ts:107), and `separate` (defense.ts:607) pushes two guards apart until their bodies clear, so it settles about 8-12 u short.
// A guard fires at any hostile within role.attackRange (75 u) of where it stands (residents.ts:217), so "inside the wall" is also reported: that is the earliest it can shoot at the wall.
import { readFileSync } from "node:fs";
import { createSim, FP, TPS, padCost, guardPost, attackedSide, outsideLines, within, type SimEvent } from "../packages/sim/src/index.js";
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
const dist = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.hypot(a.x - b.x, a.y - b.y);

/** The turning points of a walked polyline (heading change over 0.3 rad between the 20 ticks before and the 20 after), one per bend. */
function corners(pts: { x: number; y: number }[]): string {
  const W = 20, found: number[] = [];
  for (let i = W; i < pts.length - W; i++) {
    const a = Math.atan2(pts[i]!.y - pts[i - W]!.y, pts[i]!.x - pts[i - W]!.x), b = Math.atan2(pts[i + W]!.y - pts[i]!.y, pts[i + W]!.x - pts[i]!.x);
    let d = Math.abs(a - b); if (d > Math.PI) d = 2 * Math.PI - d;
    if (d > 0.3) { if (found.length && i - found[found.length - 1]! < W) continue; found.push(i); }
  }
  return found.map((i) => xy(pts[i]!)).join(" -> ") || "none";
}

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

class Run {
  sim: ReturnType<typeof createSim>; st: any; cp: any; last: SimEvent[] = []; spawn: { x: number; y: number };
  constructor(m: Json) { this.sim = createSim(m as never); this.st = this.sim.state; this.cp = this.sim.compiled; this.spawn = { ...this.st.player.pos }; }
  step(dx = 0, dy = 0): SimEvent[] {
    this.st.core.fuel = coreFuelCap(this.st, this.cp); // fixture: core fuel held full so the lifeline never ends the run
    this.last = this.sim.step({ dx, dy });
    return this.last;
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
    if (!got) throw new Error(`hire did not happen: hires so far ${hires.length}, pad ${JSON.stringify({ v: pad.visible, l: pad.locked, d: pad.done, paid: pad.paid })}, player ${xy(st.player.pos)}`);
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
interface Row {
  L: number; arm: string; start: StartKind; mode: Mode; keep: number; nBefore: number; price: number; d: number;
  tMoved: number; tAdmit: number; tInside: number; tAtPad: number; tFirstPay: number; tHired: number; tGuardIn: number; tAtPost: number;
  pAdmit: number; pInside: number; pAtPad: number; pHired: number; pAtPost: number; hiredWas: string; never: string;
}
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
  hitGuard(st, cp, victim, 9999, ev);
  const sent = ev.find((e) => e.t === "settler_sent") as Extract<SimEvent, { t: "settler_sent" }>;
  const guardIdsBefore = new Set(guards.map((g: any) => g.id));
  const gate = cp.gate;
  const admit = gate ? { x: gate.pos.x, y: gate.pos.y + gate.admitOffsetY } : null;
  let tAtPad = -1, tFirstPay = -1, tLastPay = -1, tHired = -1, tAtPost = -1, tGuardIn = -1, newG: any = null, tAdmit = -1, tMoved = -1, tInside = -1;
  let hirePos: { x: number; y: number } | null = null, guardAt30: { x: number; y: number } | null = null;
  const settler0 = st.residents.find((x: any) => x.id === sent.resident);
  const settlerSpawn = { ...settler0.pos };
  let path = 0, prev = { ...settler0.pos }, crossing: { x: number; y: number } | null = null; const pts: { x: number; y: number }[] = [{ ...settler0.pos }];
  const trace: string[] = [];
  const padRange = cp.pads.range, hold = padRange + 8 * FP, bodyGap = 2 * cp.guards.radius;
  const maxT = 120 * TPS;
  for (let i = 0; i < maxT && tAtPost < 0; i++) {
    const cmdPos = st.player.pos;
    const settler = st.residents.find((x: any) => x.id === sent.resident);
    const inside = !!settler && !outsideLines(st, settler.pos);
    if (arm === "gated" && tAdmit < 0) {
      if (within(cmdPos, admit!, gate.admitRange)) r.step(); else r.walkStep(admit!);
    } else if (mode === "inside" && !inside && !newG) {
      if (!within(cmdPos, pad.pos, hold)) r.walkStep(pad.pos); else r.step(); // wait just off the pad
    } else if (!within(cmdPos, pad.pos, padRange)) r.walkStep(pad.pos); else r.step();
    for (const e of r.last) {
      if (e.t === "recruit_arrived") tAdmit = st.tick - t0;
      if (e.t === "moved_in" && tMoved < 0) tMoved = st.tick - t0;
      if (e.t === "pad_paid" && e.pad === "train") { if (tFirstPay < 0) tFirstPay = st.tick - t0; tLastPay = st.tick - t0; }
      if (e.t === "hired" && e.pad === "train") { tHired = st.tick - t0; newG = st.residents.find((x: any) => x.id === e.resident); hirePos = { ...newG.pos }; }
    }
    if (settler && tInside < 0) { path += dist(prev, settler.pos); prev = { ...settler.pos }; pts.push({ ...settler.pos }); }
    if (tInside < 0 && inside) { tInside = st.tick - t0; crossing = { ...settler.pos }; }
    if (tAtPad < 0 && within(st.player.pos, pad.pos, padRange) && (arm === "walkup" || tAdmit >= 0)) tAtPad = st.tick - t0;
    if (settler && (st.tick - t0) % 60 === 0 && trace.length < 12) trace.push(`t=${secs(st.tick - t0)}s settler ${xy(settler.pos)} ${settler.status}/${settler.role} ${outsideLines(st, settler.pos) ? "outside" : "inside"}  commander ${xy(st.player.pos)}`);
    if (newG) {
      const post = guardPost(st, cp, newG.assign.post ?? 0, cp.roles[newG.role].rally ? attackedSide(st) : null);
      if (tGuardIn < 0 && !outsideLines(st, newG.pos)) tGuardIn = st.tick - t0;
      if (within(newG.pos, post, bodyGap)) tAtPost = st.tick - t0;
      if (tHired >= 0 && st.tick - t0 - tHired === 30 * TPS) guardAt30 = { ...newG.pos };
      if (tHired >= 0 && st.tick - t0 - tHired >= 60 * TPS) break;     // a guard still not at its post 60 s after the hire is not coming (it walks 80 u/s)
    }
  }
  const post = newG ? guardPost(st, cp, newG.assign.post ?? 0, null) : null;
  const ls = (t: number): string => (t < 0 ? "never" : `${t} ticks / ${secs(t)} s`);
  const dCmd = dist(startPos, pad.pos) / FP;
  const same = guardAt30 && newG ? dist(guardAt30, newG.pos) < 1 * FP : false;
  const never = newG && tAtPost < 0 ? `NEVER: 60 s after the hire the new guard is at ${xy(newG.pos)}, ${outsideLines(st, newG.pos) ? "outside" : "inside"} the wall, ${(dist(newG.pos, post!) / FP).toFixed(0)} u from its post${same ? " (same spot 30 s earlier: it is stuck)" : ""}` : (!newG ? "NEVER: no hire" : "");
  // ---- the formula (ticks), every term from the layout or a parameter ----
  const spd = cp.player.speed, dwell = cp.pads.dwellTicks, perUnit = cp.pads.payItemTicks + 1;
  const walk = (d: number, range: number): number => Math.ceil(Math.max(0, d - range) / spd);
  const payT = dwell + perUnit * (price - 1);
  const pAdmit = arm === "gated" ? walk(dist(startPos, admit!), gate.admitRange) : -1;
  const pInside = tInside >= 0 ? tInside : -1;  // the settler leg is measured here (path length / idle speed, see the path line), then used
  let pAtPad: number, pHired: number;
  if (arm === "gated") { const dA = dist(startPos, admit!), k = dA > gate.admitRange ? gate.admitRange / dA : 1; const stop = { x: admit!.x + (startPos.x - admit!.x) * k, y: admit!.y + (startPos.y - admit!.y) * k }; pAtPad = pAdmit + walk(dist(stop, pad.pos), padRange); }
  else pAtPad = walk(dist(startPos, pad.pos), padRange);
  if (mode === "inside") { pAtPad = Math.max(pAtPad, Math.max(pInside, 0) + walk(hold - 0, padRange)); }
  pHired = pAtPad + payT;
  if (keepIdle > 0) { pAtPad = walk(dCmd * FP, padRange); pHired = pAtPad + payT; }
  const pAtPost = hirePos && post ? pHired + Math.ceil(Math.max(0, dist(hirePos, post) - bodyGap) / cp.roles[newG.role].speed) : -1;
  const hiredWas = !newG ? "nobody" : newG.id === sent.resident ? "the death settler" : "a spare idle resident";
  rows.push({ L, arm, start, mode, keep: keepIdle, nBefore, price, d: dCmd, tMoved, tAdmit, tInside, tAtPad, tFirstPay, tHired, tGuardIn, tAtPost, pAdmit, pInside, pAtPad, pHired, pAtPost, hiredWas, never });
  out.push(`### Level ${L}, ${arm} arm, commander starts at ${start === "spawn" ? "his level spawn" : "the dead guard's post"} ${xy(startPos)}, mode ${mode}, spare idle residents kept: ${keepIdle}`);
  out.push(`guards before the death: ${guards.length} (hired through the pad at count n = ${hires.map((h) => h.n).join(",")} for ${hires.map((h) => h.price).join(",")} scrap); victim = guard id ${victim.id}, post 0, at ${xy(victim.pos)}; housing slots ${cp.housing.base}`);
  out.push(`replacement hire: defenceBought before = ${nBefore}, price ${price} scrap; commander ${dCmd.toFixed(1)} u from the hire pad ${xy(pad.pos)} (pad range ${padRange / FP} u)`);
  out.push(`settler_sent: ${JSON.stringify(ev.find((e) => e.t === "settler_sent"))}; settler spawn ${xy(settlerSpawn)}`);
  out.push(`t=0 guard_died (tick ${t0}); settler_sent 0; ${arm === "gated" ? `recruit_arrived ${ls(tAdmit)}; ` : ""}moved_in ${ls(tMoved)}; settler inside the wall ${ls(tInside)}${crossing ? ` at ${xy(crossing)} after a ${(path / FP).toFixed(0)} u walk (${(path / FP / (cp.residents.idleSpeed * TPS / FP)).toFixed(1)} s at idle speed) via ${corners(pts)}` : ""}; commander on the pad ${ls(tAtPad)}; first pad_paid ${ls(tFirstPay)}; last pad_paid ${ls(tLastPay)}; hired ${ls(tHired)} (${hiredWas}); new guard inside the wall ${ls(tGuardIn)}; new guard at its post (within ${bodyGap / FP} u) ${ls(tAtPost)}${never ? "  " + never : ""}`);
  out.push(`formula (ticks): on pad ${pAtPad} (measured ${tAtPad}); hired ${pHired} (measured ${tHired}); at post ${pAtPost} (measured ${tAtPost}); hire position ${hirePos ? xy(hirePos) : "?"}`);
  out.push(`new guard id ${newG?.id} role ${newG?.role} post index ${newG?.assign.post} at ${post ? xy(post) : "?"}; guards now on that post index: ${st.residents.filter((x: any) => cp.roles[x.role]?.behavior === "guard" && x.assign.post === newG?.assign.post).map((x: any) => x.id).join(",")}; was the dead guard's post index ${victim.assign.post} refilled? ${st.residents.some((x: any) => cp.roles[x.role]?.behavior === "guard" && x.assign.post === victim.assign.post && !guardIdsBefore.has(x.id)) ? "yes" : "no"}`);
  out.push(`total death to operational: ${ls(tAtPost)}; death to hired: ${ls(tHired)}; hired to operational: ${tAtPost >= 0 && tHired >= 0 ? ls(tAtPost - tHired) : "never"}`);
  if (arm === "walkup" && mode === "inside" && start === "spawn" && keepIdle === 0) out.push(...trace.map((s) => "  " + s));
  return out;
}

function params(L: number): string[] {
  const r = new Run(load(L, false)); const { st, cp } = r;
  const gates = st.barriers[0].sections.map((s: any, i: number) => ({ s, i })).filter((x: any) => x.s.gate).map((x: any) => `${x.i}:${xy({ x: (x.s.a.x + x.s.b.x) / 2, y: (x.s.a.y + x.s.b.y) / 2 })}`);
  const role = cp.roles["role.defender"];
  const pad = st.pads.find((p: any) => p.id === "train");
  const posts = [0, 1, 2, 3, 4, 5].map((k) => xy(guardPost(st, cp, k, null)));
  return [
    `Level ${L} parameters (from the compiled level): commander speed ${(cp.player.speed * TPS / FP).toFixed(1)} u/s; pad range ${u(cp.pads.range)} u; pad dwell ${cp.pads.dwellTicks} ticks; payItemTicks ${cp.pads.payItemTicks} (+1 = ${cp.pads.payItemTicks + 1} ticks per scrap); idle speed ${(cp.residents.idleSpeed * TPS / FP).toFixed(1)} u/s; guard speed ${(role.speed * TPS / FP).toFixed(1)} u/s; guard attack range ${u(role.attackRange)} u; guards.radius ${u(cp.guards.radius)} u; residents.arrive ${u(cp.residents.arrive)} u; leash ${cp.guards.leash === null ? "none" : u(cp.guards.leash)} u`,
    `  core ${xy(st.core.pos)}; hire pad ${xy(pad.pos)}; commander spawn ${xy(r.spawn)}; map ${u(cp.map.w)} x ${u(cp.map.h)}; walk-up spawn y = map.h + ${u(cp.residents.walkUpOffsetY)}, x = core.x +- ${u(cp.residents.walkUpSpread)}; idle ring ${u(cp.residents.idleRadiusX)} x ${u(cp.residents.idleRadiusY)} around the core; housing slots ${cp.housing.base}`,
    `  wall gate sections (index:middle) ${gates.join(" ")}; guard posts 0-5 ${posts.join(" ")}; player.mode ${cp.player.mode}; commander damage ${cp.player.attackDamage}, ranged auto-fire ${cp.player.attackTicks} ticks`,
  ];
}

const plan: ["walkup" | "gated", StartKind, Mode, number][] = [
  ["walkup", "spawn", "asap", 0], ["walkup", "spawn", "inside", 0], ["walkup", "post", "asap", 0], ["walkup", "post", "inside", 0], ["walkup", "spawn", "asap", 1],
  ["gated", "spawn", "asap", 0], ["gated", "spawn", "inside", 0], ["gated", "post", "inside", 0],
];
for (const L of levels) {
  console.log(`\n==================== Level ${L} ====================`);
  console.log(params(L).join("\n"));
  for (const [arm, start, mode, keep] of plan) {
    try { console.log(chain(L, arm, start, mode, keep).join("\n")); } catch (e) { console.log(`### Level ${L} ${arm} ${start} ${mode} keep ${keep}: FAILED ${(e as Error).message}`); }
    console.log("");
  }
}
const s2 = (t: number): string => (t < 0 ? "never" : secs(t));
console.log("\n==================== SUMMARY (seconds from the guard's death; formula minus measured, in ticks, in brackets) ====================");
console.log("level | arm | commander at | mode | spare idle | defenceBought / price | dist to pad (u) | moved_in | recruit_arrived | settler inside wall | commander on pad [formula-measured] | first pay | hired [f-m] | guard inside wall | operational [f-m] | hired was");
const d = (p: number, m: number): string => (m < 0 || p < 0 ? "" : ` [${p - m >= 0 ? "+" : ""}${p - m}]`);
for (const w of rows) console.log(`${w.L} | ${w.arm} | ${w.start} | ${w.mode} | ${w.keep} | ${w.nBefore} / ${w.price} | ${w.d.toFixed(0)} | ${s2(w.tMoved)} | ${s2(w.tAdmit)}${d(w.pAdmit, w.tAdmit)} | ${s2(w.tInside)} | ${s2(w.tAtPad)}${d(w.pAtPad, w.tAtPad)} | ${s2(w.tFirstPay)} | ${s2(w.tHired)}${d(w.pHired, w.tHired)} | ${s2(w.tGuardIn)} | ${s2(w.tAtPost)}${d(w.pAtPost, w.tAtPost)} | ${w.hiredWas}${w.never ? " | " + w.never : ""}`);
