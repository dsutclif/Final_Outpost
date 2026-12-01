import "./fonts.css";
import "./style.css";
import { App } from "./app.js";
import { isFirstRun, runFirstRun } from "./loader.js";
import { allLevels, prefetchLevels } from "./levels.js";
import { MirroredStore, createPlatform } from "./platform.js";
import { setupPwa, type ReleaseInfo } from "./pwa.js";
import { openSaves } from "./save.js";
import { TelemetryQueue } from "./telemetry.js";
import { stressOn } from "./stressCore.js";

/** Written just before a service-worker update reloads the page; read once on the next boot. */
const UPDATED_FLAG = "fo-updated";

function takeFlag(): boolean {
  try {
    const v = localStorage.getItem(UPDATED_FLAG);
    if (v) localStorage.removeItem(UPDATED_FLAG);
    return !!v;
  } catch { return false; }
}

/** Set when a launch-time update reload starts: a second one within this window is skipped so a failed swap cannot loop. */
const LAUNCH_APPLY_KEY = "fo-launch-apply";

async function boot(): Promise<void> {
  // hidden enemy stress page (?stress=1): its own scene, no saves or service worker; the code is a separate chunk normal play never loads
  if (stressOn(location.search)) {
    const el = document.getElementById("root");
    if (el) { const { runStress } = await import("./dev/stress.js"); await runStress(el); return; }
  }
  // N16: a new build that downloaded in the background is applied before anything paints, so the
  // returning player never sees the old title first. Only here at launch (no level can be running);
  // mid-level the Update now / Later prompt still rules.
  let app: App | null = null;
  let release: ReleaseInfo | null = null;
  // first launch ever: the "Preparing the outpost" screen downloads everything for offline play (loader.ts)
  const firstRun = isFirstRun();
  const pwa = setupPwa((info) => { release = info; app?.offerUpdate(info); }, firstRun);
  await pwa.settled;
  const packsBase = `${import.meta.env.BASE_URL}levels/packs`.replace(/\/{2,}/g, "/");
  if (firstRun) {
    await runFirstRun({
      pwa, base: import.meta.env.BASE_URL,
      levels: async () => { await prefetchLevels(await (await allLevels(packsBase)).list()); },
    });
  }
  if (pwa.ready) {
    let recent = false;
    try { recent = Date.now() - Number(sessionStorage.getItem(LAUNCH_APPLY_KEY) ?? 0) < 20_000; } catch { /* storage blocked */ }
    if (!recent) {
      try { sessionStorage.setItem(LAUNCH_APPLY_KEY, String(Date.now())); localStorage.setItem(UPDATED_FLAG, "1"); } catch { /* the toast is a nicety */ }
      if (pwa.apply()) { await new Promise((r) => setTimeout(r, 4000)); } // the page reloads on controllerchange; if it never does, boot on
    }
  }
  // world labels are drawn to canvas once, so the display face must be ready before the first level
  try { await document.fonts?.load('800 16px "Barlow Condensed"'); } catch { /* falls back to the system face */ }
  const root = document.getElementById("root");
  if (!root) throw new Error("no #root");
  const platform = await createPlatform();
  let store = await openSaves();
  if (platform.storage) {
    const mirrored = new MirroredStore(store, platform.storage);
    await mirrored.restore();
    store = mirrored;
  }
  // play data goes to /api/telemetry in production builds; "off" (or a dev build) keeps it on the device
  const teleUrl = import.meta.env.VITE_TELEMETRY_URL ?? (import.meta.env.PROD ? "/api/telemetry" : "off");
  const telemetry = new TelemetryQueue(store, teleUrl === "off" ? undefined : teleUrl);
  // the waiting worker can be found before the app exists; the check after start() covers that
  // every pack under levels/packs that matches this engine/content version
  const source = await allLevels(packsBase);
  app = new App(root, {
    source, store, telemetry, platform, justUpdated: takeFlag(),
    findLevels: () => allLevels(packsBase),
    applyUpdate: () => {
      if (!pwa.ready) return false;
      try { localStorage.setItem(UPDATED_FLAG, "1"); } catch { /* the toast is a nicety */ }
      return pwa.apply();
    },
  });
  const live = app;
  window.addEventListener("error", (e) => live.reportError(e.message || String(e.error)));
  window.addEventListener("unhandledrejection", (e) => live.reportError(e.reason instanceof Error ? e.reason.message : String(e.reason)));
  await app.start();
  if (pwa.ready) app.offerUpdate(release);
  if (import.meta.env.DEV) {
    (window as unknown as { __fo: App }).__fo = app;
    void import("./dev/playtest.js").then((m) => m.installPlaytest(app!));
    void import("./dev/review.js").then((m) => m.installReview(app!));
  }
}

void boot();
