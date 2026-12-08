// S6 (outpost-ops#521): the guard-death replacement chain as the bots play it. Testing only, no tuning, nothing written to the repo.
// Plays defend Levels 10, 15 and 21 as the tuner loads them (repinned, the generator's defend rules applied in memory), with the content default traits (31 on the
// trunk: guards die, one settler per death). Arm "L10g" adds an arrivals gate in memory (the on-disk pack levels have none), the same gate the guard-death smoke used.
// One JSON row per run (command, seed, bot, arm and every measure) goes to --out; a summary table goes to stdout.
//   pnpm exec vite-node tools/rates-s6-measure.ts -- --label before --out <file.jsonl> [--arms L10g,L10,L15,L21] [--bots guards_first,full,drones_mix,weak,average,human] [--seeds 1,2,3,4,5]
// Measures (per run):
//   sent / admitted / housed / hired: death settlers (`settler_sent`), those admitted at the gate (`recruit_arrived`), moved in (`moved_in`), and those later hired as a guard.
//   queueWait: ticks from `settler_sent` to `recruit_arrived` per gated death settler (one still queued at the end counts to the end, flagged censored).
//   gateVisits: times the commander entered the gate's admit range.
//   replace: each guard death is paired, first in first out, with the next guard hire after it; lag = death to that guard being operational, where operational
//            means the hired guard stands within 40 u of its post (guardPost, as residents.ts steers it) or is inside the lines while attackers are out.
//            Deaths with no later hire, or a hired guard never operational, count as censored at the run's end.
//   guards: live guards (status ok, guard behaviour) sampled every 30 s; queueTasks: what the bot was doing (task kind, ticks) while a death settler sat in the gate queue.
import { readFileSync, appendFileSync, writeFileSync } from "node:fs";
import { content } from "../packages/content/src/index.js";
import { FULL_BOT, PROFILES, onlyProfile, strategyProfile, playBot, type BotProfile } from "../packages/bots/src/index.js";
import { attackedSide, guardPost, outsideLines, TPS, FP } from "../packages/sim/src/index.js";
import { repin } from "../packages/rater/src/index.js";
import { defendLevelRules } from "../packages/generator/src/defendTune.js";

type Json = Record<string, any>;
const args = process.argv.slice(2).filter((a) => a !== "--");
const arg = (n: string, d: string): string => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1]! : d; };
const label = arg("label", "run");
const out = arg("out", "");
const arms = arg("arms", "L10g,L10,L15,L21").split(",");
const botNames = arg("bots", "guards_first,full,drones_mix,weak,average,human").split(",");
const seeds = arg("seeds", "1,2,3,4,5").split(",").map(Number);
const TAIL_S = 900; // the defend tuner's tail after the last wave (defendTune.ts tailSeconds default)
const command = `pnpm exec vite-node tools/rates-s6-measure.ts -- ${process.argv.slice(2).filter((a) => a !== "--").join(" ")}`;

const load = (arm: string): Json => {
  const level = Number(arm.slice(1).replace("g", ""));
  const m = repin(JSON.parse(readFileSync(`levels/packs/s1/s1-L0${level}.json`, "utf8"))) as Json;
  defendLevelRules(m);
  if (arm.endsWith("g")) {
    const core = (m["entities"] as Json[]).find((e) => e["type"] === "sink.core")!;
    // as tools/guard-death-smoke.ts: arrivals.total must be at least 1, so one scheduled settler comes at gate.initialDelay and the timer never fires again
    (m["entities"] as Json[]).push({ type: "struct.gate", id: "gate", at: [core["at"][0], core["at"][1] + 240], arrivals: { every: 9999, total: 1 } });
  }
  return m;
};

const profile = (b: string): BotProfile =>
  b === "guards_first" ? onlyProfile("guards") : b === "full" ? FULL_BOT : b === "drones_mix" ? strategyProfile("drones_first") : PROFILES[b]!;

const pct = (xs: number[], q: number): number | null => { if (xs.length === 0) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * (s.length - 1) + 0.5))]!; };
const sec = (t: number | null): string => (t === null ? "-" : (t / TPS).toFixed(1));

if (out) writeFileSync(out, "");
const rows: Json[] = [];
for (const arm of arms) for (const b of botNames) for (const seed of seeds) {
  const m = load(arm);
  const lastT = Math.max(0, ...(m["waves"] as Json[]).map((w) => Number(w["t"] ?? 0)));
  const deathSettlers = new Map<number, { sent: number; admitted?: number; housed?: number; hired?: number }>();
  const deaths: number[] = []; // ticks of guard deaths, FIFO
  const hires: { tick: number; id: number; op?: number }[] = [];
  const guardIds = new Set<number>();
  const guards: number[] = [];
  const queueTasks: Record<string, number> = {};
  let gateVisits = 0, inRange = false, guardHires = 0, otherHires = 0, sentWalk = 0, sentQueue = 0, endTick = 0;
  let cpRef: any = null;
  const t0 = Date.now();
  const r = playBot(m, profile(b), seed, {
    content, maxTicks: Math.round((lastT + TAIL_S) * TPS),
    onTick: (st: any, brain: any, evs: any[]) => {
      const cp = cpRef ??= brain.cp;
      endTick = st.tick;
      for (const e of evs) {
        if (e.t === "guard_died") deaths.push(st.tick);
        else if (e.t === "settler_sent") { deathSettlers.set(e.resident, { sent: st.tick }); if (e.walkUp) sentWalk++; else sentQueue++; }
        else if (e.t === "recruit_arrived") { const d = deathSettlers.get(e.resident); if (d) d.admitted = st.tick; }
        else if (e.t === "moved_in") { const d = deathSettlers.get(e.resident); if (d && d.housed === undefined) d.housed = st.tick; }
        else if (e.t === "hired") {
          if (cp.roles[e.role]?.behavior === "guard") {
            guardHires++; guardIds.add(e.resident); hires.push({ tick: st.tick, id: e.resident });
            const d = deathSettlers.get(e.resident); if (d) d.hired = st.tick;
          } else otherHires++;
        }
      }
      // operational: hired guard at its post, or inside the lines while attackers are out
      for (const h of hires) {
        if (h.op !== undefined) continue;
        const g = st.residents.find((x: any) => x.id === h.id);
        if (!g || g.status !== "ok") continue;
        const role = cp.roles[g.role];
        const post = guardPost(st, cp, g.assign.post ?? 0, role?.rally ? attackedSide(st) : null);
        const dx = (g.pos.x - post.x) / FP, dy = (g.pos.y - post.y) / FP;
        if (dx * dx + dy * dy <= 40 * 40 || (st.hostiles.length > 0 && !outsideLines(st, g.pos))) h.op = st.tick;
      }
      if (cp.gate) {
        const gp = { x: cp.gate.pos.x, y: cp.gate.pos.y + cp.gate.admitOffsetY };
        const dx = st.player.pos.x - gp.x, dy = st.player.pos.y - gp.y, r2 = cp.gate.admitRange;
        const now = dx * dx + dy * dy <= r2 * r2;
        if (now && !inRange) gateVisits++;
        inRange = now;
        if (st.gateQueue.some((id: number) => deathSettlers.has(id))) queueTasks[brain.current.kind] = (queueTasks[brain.current.kind] ?? 0) + 1;
      }
      if (st.tick % (30 * TPS) === 0) guards.push(st.residents.filter((x: any) => x.status === "ok" && cp.roles[x.role]?.behavior === "guard").length);
    },
  } as any);
  // FIFO pairing: each death with the next guard hire after it
  const lags: number[] = [], hireLags: number[] = [];
  let censored = 0, hi = 0;
  for (const d of deaths) {
    while (hi < hires.length && hires[hi]!.tick < d) hi++;
    const h = hires[hi];
    if (!h) { censored++; continue; }
    hi++;
    hireLags.push(h.tick - d);
    if (h.op === undefined) { censored++; continue; }
    lags.push(h.op - d);
  }
  const ds = [...deathSettlers.values()];
  const waits = cpRef?.gate ? ds.map((d) => (d.admitted ?? endTick) - d.sent) : [];
  const row = {
    label, command, arm, bot: b, seed, won: r.won, ticks: r.ticks, waveOfDeath: r.defend?.waveOfDeath ?? null, hash: r.hash,
    deaths: deaths.length, sent: ds.length, sentWalk, sentQueue, admitted: ds.filter((d) => d.admitted !== undefined).length,
    housed: ds.filter((d) => d.housed !== undefined).length, hiredFromSent: ds.filter((d) => d.hired !== undefined).length,
    guardHires, otherHires, gateVisits,
    queueWaitTicks: waits, queueCensored: ds.filter((d) => cpRef?.gate && d.admitted === undefined).length,
    deathToHiredTicks: hireLags, deathToOpTicks: lags, replaceCensored: censored,
    guards30s: guards, queueTasks, ms: Date.now() - t0,
  };
  rows.push(row);
  if (out) appendFileSync(out, JSON.stringify(row) + "\n");
  console.log(`${label} | ${arm} | ${b} | ${seed} | won ${r.won} | t ${(r.ticks / TPS).toFixed(0)}s | died ${row.deaths} | sent ${row.sent} adm ${row.admitted} housed ${row.housed} hired ${row.hiredFromSent} | guardHires ${guardHires} | gate visits ${gateVisits} | wait med ${sec(pct(waits, 0.5))} max ${sec(pct(waits, 1))} | op med ${sec(pct(lags, 0.5))} max ${sec(pct(lags, 1))} cens ${censored} | guards ${guards.join(",")} | q ${JSON.stringify(queueTasks)} | ${row.ms} ms`);
}

// summary per arm x bot
console.log(`\nSUMMARY ${label}: arm | bot | wins/n | deaths | sent | admitted | housed | hired(sent) | guard hires | gate visits | queue wait s med/max (censored) | death->op s med/max (censored) | mean guards`);
const key = (x: Json) => `${x.arm}|${x.bot}`;
for (const k of [...new Set(rows.map(key))]) {
  const g = rows.filter((x) => key(x) === k);
  const sum = (f: (x: Json) => number) => g.reduce((a, x) => a + f(x), 0);
  const waits = g.flatMap((x) => x.queueWaitTicks as number[]), ops = g.flatMap((x) => x.deathToOpTicks as number[]);
  const gs = g.flatMap((x) => x.guards30s as number[]);
  console.log(`${k.replace("|", " | ")} | ${sum((x) => (x.won ? 1 : 0))}/${g.length} | ${sum((x) => x.deaths)} | ${sum((x) => x.sent)} | ${sum((x) => x.admitted)} | ${sum((x) => x.housed)} | ${sum((x) => x.hiredFromSent)} | ${sum((x) => x.guardHires)} | ${sum((x) => x.gateVisits)} | ${sec(pct(waits, 0.5))}/${sec(pct(waits, 1))} (${sum((x) => x.queueCensored)}) | ${sec(pct(ops, 0.5))}/${sec(pct(ops, 1))} (${sum((x) => x.replaceCensored)}) | ${gs.length ? (gs.reduce((a, n) => a + n, 0) / gs.length).toFixed(2) : "-"}`);
}
