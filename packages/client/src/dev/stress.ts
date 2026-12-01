import { getSkin } from "@fo/skins";
import { createSim, FP, type HostileState } from "@fo/sim";
import { createCamera, viewWFor } from "@fo/render-3d";
import { allLevels } from "../levels.js";
import { createRenderer, type GameRenderer, type Tier } from "../render.js";
import { resultsTable, SETTLE_SECONDS, STEPS, STEP_SECONDS, summarise, typeAt, type StepResult } from "../stressCore.js";

// Hidden enemy stress page (?stress=1, Doug's phone test for the live-enemy cap): a defend level drawn by the real renderer with
// the real enemy models and walk clips, stepped through 60 / 80 / 120 / 200 live enemies. Enemies are placed straight into the
// sim state (no wave logic) and walk in to the core in a loop, all on screen, so the cost is the worst case for the drawing.
// Towers do not fire here: the cost measured is drawing and animating the crowd. Never reached in normal play (main.ts checks the flag).

const SPEED: Record<string, number> = { "hostile.swarmling": 62, "hostile.creature": 44, "hostile.raider_humanoid": 36, "hostile.boss_armoured": 28 };

export async function runStress(root: HTMLElement): Promise<void> {
  const q = new URLSearchParams(location.search);
  const tier: Tier = q.get("q") === "low" || q.get("q") === "medium" ? (q.get("q") as Tier) : "high";
  root.innerHTML = "";
  Object.assign(root.style, { position: "fixed", inset: "0", background: "#000", overflow: "hidden" });
  const world = document.createElement("div");
  Object.assign(world.style, { position: "absolute", inset: "0" });
  const hud = document.createElement("pre");
  Object.assign(hud.style, { position: "absolute", left: "8px", top: "max(8px, env(safe-area-inset-top))", margin: "0", padding: "6px 8px", background: "rgba(0,0,0,.65)", color: "#fff", font: "12px/1.3 ui-monospace, Menlo, monospace", zIndex: "5", pointerEvents: "none", whiteSpace: "pre" });
  root.append(world, hud);
  const say = (t: string): void => { hud.textContent = t; };
  say("Loading enemy stress page…");

  const base = `${import.meta.env.BASE_URL}levels/packs`.replace(/\/{2,}/g, "/");
  const src = await allLevels(base);
  const list = await src.list();
  const meta = list.find((l) => l.family === "defend" && !l.id.startsWith("story")) ?? list.find((l) => l.family === "defend") ?? list[0]!;
  const sim = createSim(await src.load(meta.id));
  const st = sim.state;
  const skin = getSkin(null);
  const renderer: GameRenderer = await createRenderer(tier);
  renderer.init(sim.compiled.manifest, skin, world);
  const resize = (): void => renderer.resize(world.clientWidth, world.clientHeight);
  resize();
  addEventListener("resize", resize);
  // the enemy models are fetched on first use; wait for them so the first step is not drawn with the stand-in figures
  try { const m = await import("@fo/render-3d/meshy"); await m.loadMeshy(undefined, new Set(m.meshyCharacters().map((e) => e.id))); } catch { /* the stand-in figures still draw */ }

  const cam = createCamera();
  cam.x = st.core.pos.x / FP; cam.y = st.core.pos.y / FP; cam.zoom = 1; cam.follow = false;
  renderer.snapCamera();

  const cx = st.core.pos.x / FP, cy = st.core.pos.y / FP;
  const reach = viewWFor("defend") * 0.46;
  const rnd = mulberry(7);
  const place = (h: HostileState): void => {
    const a = rnd() * Math.PI * 2, r = reach * (0.55 + 0.45 * rnd());
    h.pos = { x: Math.round((cx + Math.cos(a) * r) * FP), y: Math.round((cy + Math.sin(a) * r * 0.9) * FP) };
  };
  const addOne = (i: number): void => {
    const type = typeAt(i);
    const hp = sim.compiled.hostiles[type]?.hp ?? 3;
    const h: HostileState = { id: st.nextHostileId++, type, pos: { x: 0, y: 0 }, hp, hpMax: hp, side: "n", target: "core", acc: 0 };
    place(h);
    st.hostiles.push(h);
  };

  let last = performance.now(), step = 0, stepStart = last, frames: number[] = [], work: number[] = [];
  const results: StepResult[] = [];
  let live = 0;
  const finish = (): void => {
    const dev = `${navigator.userAgent.includes("iPhone") ? "iPhone" : "device"} · ${tier} · ${Math.round(innerWidth * devicePixelRatio)}x${Math.round(innerHeight * devicePixelRatio)} px · ${meta.id}`;
    hud.style.pointerEvents = "auto";
    hud.style.fontSize = "14px";
    hud.textContent = resultsTable(results, dev) + "\n\nScreenshot this. Reload to run again.";
    (window as unknown as { __stressResults: StepResult[] }).__stressResults = results;
  };
  (window as unknown as { __stress: unknown }).__stress = { results };
  const frame = (now: number): void => {
    const dt = Math.min(0.1, (now - last) / 1000), ms = now - last;
    last = now;
    if (step >= STEPS.length) return;
    const want = STEPS[step]!;
    if (live < want) { // a new step starts: add the extra enemies, reset the clock
      while (live < want) addOne(live++);
      stepStart = now; frames = []; work = [];
    }
    const t = (now - stepStart) / 1000;
    for (const h of st.hostiles) {
      const hx = h.pos.x / FP, hy = h.pos.y / FP, dx = cx - hx, dy = cy - hy, d = Math.hypot(dx, dy);
      if (d < 70) { place(h); continue; }
      const v = (SPEED[h.type] ?? 40) * dt;
      h.pos = { x: Math.round((hx + dx / d * v) * FP), y: Math.round((hy + dy / d * v) * FP) };
    }
    const w0 = performance.now();
    renderer.sync(st, 0, cam);
    if (t >= SETTLE_SECONDS) { frames.push(ms); work.push(performance.now() - w0); }
    const r = summarise(want, frames, work);
    say(`ENEMY STRESS · step ${step + 1}/${STEPS.length}\nlive ${st.hostiles.length}\navg fps ${r.avgFps.toFixed(1)}\n1% low ${r.low1Fps.toFixed(1)}\nframe ${ms.toFixed(1)} ms (avg ${r.avgMs.toFixed(1)})
work ${r.workMs.toFixed(1)} ms/frame (CPU, not capped by vsync)\nstep time ${Math.min(t, STEP_SECONDS).toFixed(0)}/${STEP_SECONDS} s`);
    if (t >= STEP_SECONDS) { results.push(summarise(want, frames, work)); step++; if (step >= STEPS.length) { finish(); return; } }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame((n) => { last = n; requestAnimationFrame(frame); });
}

function mulberry(a: number): () => number {
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
