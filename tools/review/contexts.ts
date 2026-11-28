// pnpm review:contexts -- [--base http://127.0.0.1:5180 (default: starts its own dev server)] [--levels story-L001,...,story-L005] [--play 240] [--max 2] [--out <file.json | folder>]
//
// Level changes never pile up WebGL contexts (outpost-ops#447, retro action A-0001). One page plays the story levels in a
// row: the bot plays each for up to --play sim seconds (story lines tapped through, on R.ff's made-up clock), a level the
// bot has not won by then is won by hand, and the end card's Next level button opens the next. After each change, once the
// 300 ms live-scene teardown has passed, it counts the WebGL contexts the page holds that are not lost. The run fails
// (exit 1) if any context made before the change is still live after it (a leak), or if more than --max are live (the
// level's own renderer plus, while KILN's intro is up, the spirit portrait: 2). After the last level the first is opened
// again, so the last level's contexts are counted too. Every context is recorded where it is made (HTMLCanvasElement / OffscreenCanvas getContext), so
// a leak names the code that made it. Software GL in headless Chromium: it proves the count, not iPhone memory.
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium, type Page } from "playwright";
import type { ReviewApi } from "./probe-types.js";

const GL_ARGS = ["--use-angle=swiftshader", "--use-gl=angle", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function freePort(from: number): Promise<number> {
  for (let p = from; p < from + 200; p++) {
    const ok = await new Promise<boolean>((res) => { const s = createServer(); s.once("error", () => res(false)); s.listen(p, "127.0.0.1", () => s.close(() => res(true))); });
    if (ok) return p;
  }
  throw new Error(`no free port from ${from}`);
}

/** Without --base the run starts its own dev server (as review:probe does), so the nightly job can call it as it is. */
async function startVite(): Promise<{ url: string; stop: () => Promise<void> }> {
  const client = join(root, "packages/client");
  const viteEntry = createRequire(join(client, "package.json")).resolve("vite");
  const vite = (await import(pathToFileURL(viteEntry).href)) as { createServer(c: object): Promise<{ listen(): Promise<unknown>; close(): Promise<void> }> };
  const port = await freePort(5240);
  const server = await vite.createServer({ root: client, configFile: join(client, "vite.config.ts"), server: { host: "127.0.0.1", port, strictPort: true }, logLevel: "warn" });
  await server.listen();
  const url = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(url)).ok) return { url, stop: () => server.close() }; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  await server.close();
  throw new Error(`vite did not come up on ${url}`);
}

interface Args { base: string | null; levels: string[]; play: number; max: number; out: string | null }
function parse(argv: string[]): Args {
  const a: Args = { base: null, levels: [1, 2, 3, 4, 5].map((n) => `story-L00${n}`), play: 240, max: 2, out: null };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i], v = argv[i + 1] ?? "";
    if (k === "--base") { a.base = v; i++; }
    else if (k === "--levels") { a.levels = v.split(",").filter(Boolean); i++; }
    else if (k === "--play") { a.play = Number(v); i++; }
    else if (k === "--max") { a.max = Number(v); i++; }
    else if (k === "--out") { a.out = v; i++; }
  }
  return a;
}

interface GlRec { made: number; kind: string; where: string; lost: boolean }
interface Live { live: number; made: number; open: GlRec[] }
declare global { interface Window { R: ReviewApi; __glctx?: { list: { ctx: WebGLRenderingContext; kind: string; where: string; made: number }[]; made: number } } }

/** Installed before any page script: every WebGL context the page makes is kept with the stack that made it. */
function trackContexts(): void {
  const reg = { list: [] as { ctx: WebGLRenderingContext; kind: string; where: string; made: number }[], made: 0 };
  window.__glctx = reg;
  (window as unknown as { sim: () => unknown }).sim = () => (window.__fo as unknown as { debugSim: unknown } | undefined)?.debugSim ?? null;
  const wrap = (proto: { getContext: (...a: unknown[]) => unknown }): void => {
    const orig = proto.getContext;
    proto.getContext = function (this: unknown, ...args: unknown[]) {
      const ctx = orig.apply(this, args);
      const kind = String(args[0]);
      if (ctx && /webgl/.test(kind) && !reg.list.some((r) => r.ctx === ctx)) {
        const where = (new Error().stack ?? "").split("\n").slice(2, 7).map((l) => l.trim().replace(/\?[^:)]*/g, "")).join(" < ");
        reg.list.push({ ctx: ctx as WebGLRenderingContext, kind, where, made: ++reg.made });
      }
      return ctx;
    };
  };
  wrap(HTMLCanvasElement.prototype as unknown as { getContext: (...a: unknown[]) => unknown });
  if (typeof OffscreenCanvas !== "undefined") wrap(OffscreenCanvas.prototype as unknown as { getContext: (...a: unknown[]) => unknown });
}

/** The running sim, from the dev hook (in the page). */
declare function sim(): { state: { tick: number; won: boolean } } | null;

async function live(page: Page): Promise<Live> {
  return page.evaluate(() => {
    const reg = window.__glctx!;
    const open = reg.list.filter((r) => !r.ctx.isContextLost()).map((r) => ({ made: r.made, kind: r.kind, where: r.where, lost: false }));
    return { live: open.length, made: reg.made, open };
  });
}

/** Tap whatever the story is waiting on (a line, a prompt, a card); true if something was tapped. */
async function tapStory(page: Page): Promise<boolean> {
  const n = await page.locator(".story-tap:visible, .sdlg-tap:visible, .story-goalcard:visible, .story-other:visible").count().catch(() => 0);
  if (n) { await page.mouse.click(187, 420).catch(() => undefined); await page.waitForTimeout(250); }
  return n > 0;
}

interface Step { level: string; won: "play" | "forced"; simSeconds: number; next: string; live: number; made: number; open: GlRec[]; leaked: number; ok: boolean }

async function playOne(page: Page, id: string, a: Args): Promise<{ won: "play" | "forced"; simSeconds: number }> {
  await page.evaluate(() => window.R.drive("good"));
  const t0 = Date.now();
  let seq = 0, won: "play" | "forced" = "forced";
  // the sim clock is R.ff's (it stops at each new line); the wall clock only stops a story that waits on something the bot cannot give
  while (Date.now() - t0 < 6 * 60_000) {
    const r = await page.evaluate(([s]) => window.R.ff(5, s), [seq] as const);
    if (r.seq !== seq) { seq = r.seq; await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => res(null)))); }
    await tapStory(page);
    if (r.over) { won = (await page.evaluate(() => !!sim()?.state.won)) ? "play" : "forced"; break; }
    if (r.tick >= a.play * 30) break;
  }
  if (won === "forced") {
    // not won by the bot inside the budget: end the level as a win, the same call the sim's own win makes
    await page.evaluate(() => { const s = (window.__fo as unknown as { finish: (w: boolean, r: string) => void }); s.finish(true, "contexts-run"); });
  }
  void id;
  return { won, simSeconds: (await page.evaluate(() => sim()?.state.tick ?? 0)) / 30 };
}

/** After a win: get the end card up (the director may hold it behind lines and a film) and tap Next level. */
async function next(page: Page): Promise<boolean> {
  const btn = page.locator("button[data-a=next]");
  const t0 = Date.now();
  while (Date.now() - t0 < 120_000) {
    if (await btn.isVisible().catch(() => false)) { await btn.click(); return true; }
    if (!(await tapStory(page))) await page.evaluate(() => window.R.ff(2, -1)).catch(() => undefined);
    await page.waitForTimeout(200);
  }
  return false;
}

async function main(): Promise<void> {
  const a = parse(process.argv.slice(2));
  const server = a.base ? null : await startVite();
  const base = a.base ?? server!.url;
  const browser = await chromium.launch({ args: GL_ARGS });
  const ctx = await browser.newContext({ viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true });
  await ctx.addInitScript(trackContexts);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(`page: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error" && /context|webgl/i.test(m.text())) errors.push(`console: ${m.text()}`); });
  const steps: Step[] = [];
  let fail = false;
  try {
    await page.goto(base, { waitUntil: "load" });
    const skip = page.locator("button[data-a=skip]");
    await Promise.race([skip.waitFor({ timeout: 60_000 }).catch(() => undefined), page.waitForFunction(() => !!window.R, null, { timeout: 60_000 })]);
    if (await skip.isVisible().catch(() => false)) await skip.click();
    await page.waitForFunction(() => !!window.R, null, { timeout: 60_000 });
    if (!(await page.evaluate((id) => window.R.play(id), a.levels[0]!))) throw new Error(`no such level: ${a.levels[0]}`);
    const first = await live(page);
    console.log(`open ${a.levels[0]}: ${first.live} live of ${first.made} made`);
    for (let i = 0; i < a.levels.length; i++) {
      const id = a.levels[i]!, last = i === a.levels.length - 1, want = last ? a.levels[0]! : a.levels[i + 1]!;
      const p = await playOne(page, id, a);
      const cut = (await live(page)).made;
      if (last) {
        // the last level has no Next level: leave it the way the level list does (openLevel ends the session first)
        await page.waitForTimeout(500);
        if (!(await page.evaluate((w) => window.R.play(w), want))) throw new Error(`no such level: ${want}`);
      } else {
        if (!(await next(page))) throw new Error(`${id}: the end card never showed Next level`);
        await page.waitForFunction((w) => (window.__fo as unknown as { debugView: { levelId: string } | null }).debugView?.levelId === w, want, { timeout: 60_000 });
      }
      // the live-scene teardown waits 300 ms before it lets its context go; give it that and a few frames more
      await page.waitForTimeout(1200);
      const l = await live(page);
      // a leak: a context the last level made (or held) that is still live after the change
      const leaked = l.open.filter((o) => o.made <= cut);
      const ok = leaked.length === 0 && l.live <= a.max;
      if (!ok) fail = true;
      steps.push({ level: id, won: p.won, simSeconds: Math.round(p.simSeconds), next: want, ...l, leaked: leaked.length, ok });
      const kept = l.open.filter((o) => o.made > cut).length;
      console.log(`${id} (${p.won === "play" ? "won by the bot" : "won by hand"} at ${Math.round(p.simSeconds)} s) -> ${want}: ${l.live} live (${kept} made by ${want}, ${leaked.length} left from before) of ${l.made} made ${ok ? "ok" : "FAIL"}`);
      for (const o of l.open) if (!ok || o.made <= cut) console.log(`   ${o.made <= cut ? "LEAK" : "live"} #${o.made} ${o.kind}: ${o.where}`);
    }
  } catch (e) {
    fail = true;
    errors.push(`run: ${(e as Error).message}`);
    console.log(`run stopped: ${(e as Error).message}`);
  } finally {
    await browser.close();
    await server?.stop();
  }
  if (errors.length) console.log(`errors:\n  ${errors.slice(0, 10).join("\n  ")}`);
  const changes = steps.length;
  if (changes < a.levels.length) fail = true;
  if (a.out) {
    // a folder (the nightly job's --out) gets contexts.json in it
    const file = a.out.endsWith(".json") ? a.out : join(a.out, "contexts.json");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ ok: !fail, max: a.max, steps, errors }, null, 2));
  }
  console.log(fail ? `FAIL: ${changes} of ${a.levels.length} level changes made, see above` : `pass: ${changes} level changes, no context left over from the level before, at most ${a.max} live after each`);
  process.exit(fail ? 1 : 0);
}

void main();
