import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { VitePWA } from "vite-plugin-pwa";
// Relative import: the config is bundled by esbuild, and this file only imports types.
import { marsGreenhouse as skin } from "../skins/src/mars_greenhouse";
import { PROGRESS_EPOCH } from "./src/epoch";
import { findTitleFonts, findTitleVideo, fontPreloadTag, titleVideoPreloadTag } from "./src/titlepreload";
import { PRECACHE_GLOBS } from "./src/precache-globs";
import { stampLevelRevs } from "./src/levelrevs";

const here = dirname(fileURLToPath(import.meta.url));
const PACKS = resolve(here, "../../levels/packs");

/** Pack folders (those with a pack.json) under levels/packs; none when the folder is absent. */
function packIds(): string[] {
  if (!existsSync(PACKS)) return [];
  return readdirSync(PACKS).filter((d) => existsSync(join(PACKS, d, "pack.json"))).sort();
}

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });

/**
 * Level packs as static files: the build copies levels/packs/** to dist/levels/packs/** and
 * writes levels/packs/index.json ({ packs: [...] }); the dev server serves the same paths
 * from the repo. No dependency: a few lines of fs.
 */
function levelPacks(): Plugin {
  const index = (): string => JSON.stringify({ packs: packIds() });
  return {
    name: "fo-level-packs",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = (req.url ?? "").split("?")[0]!;
        const m = /\/levels\/packs\/(.*)$/.exec(url);
        if (!m) return next();
        if (m[1] === "index.json") { res.setHeader("content-type", "application/json"); res.end(index()); return; }
        const file = resolve(PACKS, decodeURIComponent(m[1]!));
        if (!file.startsWith(PACKS + sep) || extname(file) !== ".json" || !existsSync(file)) { res.statusCode = 404; res.end(); return; }
        res.setHeader("content-type", "application/json");
        res.end(readFileSync(file));
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "levels/packs/index.json", source: index() });
      for (const id of packIds()) {
        for (const f of walk(join(PACKS, id))) {
          if (extname(f) !== ".json") continue;
          const fileName = `levels/packs/${relative(PACKS, f).split(sep).join("/")}`;
          this.emitFile({ type: "asset", fileName, source: f.endsWith(`${sep}pack.json`) ? stampLevelRevs(readFileSync(f, "utf8"), (lf) => (existsSync(join(dirname(f), lf)) ? readFileSync(join(dirname(f), lf), "utf8") : null)) : readFileSync(f) });
        }
      }
    },
  };
}

/**
 * dist/release.json: the epoch and notes the running build shows when this build is waiting
 * (pwa.ts). Notes come from release-notes.json; edit them before pushing a release.
 */
function releaseInfo(): Plugin {
  return {
    name: "fo-release",
    generateBundle() {
      const notes = (JSON.parse(readFileSync(resolve(here, "release-notes.json"), "utf8")) as { notes?: string[] }).notes ?? [];
      this.emitFile({ type: "asset", fileName: "release.json", source: JSON.stringify({ epoch: PROGRESS_EPOCH, notes }) });
    },
  };
}

/**
 * dist/precache.json: what the install downloads ({ count, bytes, files: { path: bytes } }), read from the
 * worker's own precache list after VitePWA has written sw.js. The first-launch screen (loader.ts) sums the
 * cached files against it for a real progress bar and the size on the Wi-Fi button.
 */
function precacheInfo(): Plugin {
  const out = resolve(here, "dist");
  return {
    name: "fo-precache-info",
    enforce: "post",
    apply: "build",
    closeBundle: {
      order: "post",
      sequential: true,
      handler() {
        const sw = resolve(out, "sw.js");
        if (!existsSync(sw)) return;
        const files: Record<string, number> = {};
        for (const m of readFileSync(sw, "utf8").matchAll(/{url:"([^"]+)"/g)) {
          const f = resolve(out, m[1]!);
          if (existsSync(f)) files[m[1]!] = statSync(f).size;
        }
        const bytes = Object.values(files).reduce((a, b) => a + b, 0);
        writeFileSync(resolve(out, "precache.json"), JSON.stringify({ count: Object.keys(files).length, bytes, files }));
      },
    },
  };
}

/** First-visit speed: ask for the title video, then its two fonts, before any script chunk or other download is queued (build only; the dev server has no bundle). */
function titleVideoPreload(): Plugin {
  return {
    name: "fo-title-video-preload",
    transformIndexHtml: {
      order: "post",
      handler(_html, ctx) {
        const names = ctx.bundle ? Object.keys(ctx.bundle) : [], base = process.env.BASE_PATH ?? "/";
        const video = findTitleVideo(names);
        // the video first, then the two title faces
        return [...(video ? [titleVideoPreloadTag(base, video)] : []), ...findTitleFonts(names).map((f) => fontPreloadTag(base, f))];
      },
    },
  };
}

/** Fills the inline title poster in index.html (%TITLE_POSTER_DATA%) from the poster file, dev and build alike. */
function inlineTitlePoster(): Plugin {
  const file = resolve(here, "src/cinematics/title_loop.poster.jpg");
  return {
    name: "fo-inline-title-poster",
    transformIndexHtml: {
      order: "pre",
      handler: (html) => html.replace("%TITLE_POSTER_DATA%", `data:image/jpeg;base64,${readFileSync(file).toString("base64")}`),
    },
  };
}

export default defineConfig({
  // GitHub Pages serves from /<repo>/; CI sets BASE_PATH, local builds stay at the root.
  base: process.env.BASE_PATH ?? "/",
  // play data names the build it came from (report.ts)
  define: { __BUILD__: JSON.stringify(process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) ?? `local-${new Date().toISOString().slice(0, 16)}`), __DEPLOY_ENV__: JSON.stringify(process.env.VERCEL_ENV ?? "") },
  server: { host: "0.0.0.0", port: 5180, strictPort: true },
  preview: { host: "0.0.0.0", port: 5181 },
  build: {
    outDir: "dist", target: "es2022", sourcemap: false, chunkSizeWarningLimit: 800,
    // sandbox.html (asset table) and layout.html (layout sandbox, docs/archive/BACKLOG-R4.md batch 0): dev pages, unlinked from the game
    rollupOptions: { input: { main: resolve(here, "index.html"), sandbox: resolve(here, "sandbox.html"), layout: resolve(here, "layout.html") } },
  },
  plugins: [
    inlineTitlePoster(),
    titleVideoPreload(),
    levelPacks(),
    releaseInfo(),
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      manifest: {
        name: `Farthest Outpost: ${skin.name}`,
        short_name: "Outpost",
        description: skin.tagline,
        display: "standalone",
        orientation: "portrait",
        start_url: ".",
        scope: ".",
        theme_color: skin.themeColor,
        background_color: skin.palette.ui.bg,
        icons: [
          { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "icons/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          { src: "icons/icon.svg", sizes: "any", type: "image/svg+xml" },
        ],
      },
      workbox: {
        // The game must work fully offline (Doug: download everything, about 62 MB with the crash film; the first-launch screen, loader.ts, shows the progress), so the install precaches the
        // three.js chunk, fonts and every Meshy model. Models are fetched with ?v=<hash>; the precache
        // matches them without it, and its own revisions replace a file when its content changes.
        // Levels stay on the runtime routes below: the app prefetches every level while online and
        // polls pack.json for new batches, which a precached copy would hide.
        globPatterns: PRECACHE_GLOBS,
        globIgnores: ["store/**", "sandbox.html", "assets/sandbox-*.js", "layout.html", "assets/layout-*.js", "dev/**", "levels/**", "assets/*.poster-*.png", "models/decor.buggy*.glb"],
        // Cinematic videos (src/cinematics) are not precached except the crash film (src/precache-globs.ts), so a first
        // launch can play it offline. The others simply fail to load offline and the client skips ahead
        // (cinematics.ts); the title falls back to its canvas backdrop.
        ignoreURLParametersMatching: [/^utm_/, /^fbclid$/, /^v$/],
        // 8 MB: the story wreck (decor.halcyon_wreck, the crash film's site at 100k tris) is 7.7 MB
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        // the first visit's page is controlled at once, so nothing it loads misses the cache
        clientsClaim: true,
        navigateFallback: "index.html",
        // matched against path + query, so a page opened with ?arena=1 must still be let through
        navigateFallbackDenylist: [/\/levels\//, /privacy\.html(\?|$)/, /sandbox\.html(\?|$)/, /layout\.html(\?|$)/],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            // the pack list and pack indexes change when a new pack ships: network first, cache offline
            urlPattern: ({ url }) => /\/levels\/packs\/(index|[^/]+\/pack)\.json$/.test(url.pathname),
            handler: "NetworkFirst",
            options: { cacheName: "fo-packs", networkTimeoutSeconds: 4 },
          },
          {
            // Meshy models carry ?v=<file hash> (meshy.built.json): fetched once, then served from the phone
            urlPattern: ({ url }) => url.pathname.includes("/models/") && url.pathname.endsWith(".glb"),
            handler: "CacheFirst",
            options: { cacheName: "fo-models", expiration: { maxEntries: 200 } },
          },
          {
            // level URLs carry ?v=<pack.json hash>, so a cached entry never goes stale: fetched once, then served from the phone
            urlPattern: ({ url }) => url.pathname.includes("/levels/"),
            handler: "CacheFirst",
            options: { cacheName: "fo-levels", expiration: { maxEntries: 2000 } },
          },
        ],
      },
      devOptions: { enabled: false },
    }),
    precacheInfo(),
  ],
});
