import { describe, expect, it } from "vitest";
import { keyPath, megabytes, progressOf, type PrecacheInfo } from "../src/loader";

const info: PrecacheInfo = { count: 3, bytes: 100, files: { "assets/a.js": 10, "models/b.glb": 70, "index.html": 20 } };

describe("first-launch progress", () => {
  it("strips the origin, base and revision from a precache key", () => {
    expect(keyPath("https://x.test/assets/a.js?__WB_REVISION__=abc", "/")).toBe("assets/a.js");
    expect(keyPath("https://x.test/game/models/b.glb?__WB_REVISION__=1", "/game/")).toBe("models/b.glb");
  });
  it("counts cached bytes against the build's list, once per file, ignoring strangers", () => {
    const p = progressOf(["https://x.test/models/b.glb?__WB_REVISION__=1", "https://x.test/models/b.glb", "https://x.test/other.png"], info, "/");
    expect(p).toEqual({ files: 1, bytes: 70, frac: 0.7 });
    expect(progressOf([], info, "/").frac).toBe(0);
    expect(progressOf(["/assets/a.js", "/models/b.glb", "/index.html"], info, "/").frac).toBe(1);
  });
  it("rounds the size shown on the Wi-Fi button", () => {
    expect(megabytes(57_273_027)).toBe(57);
    expect(megabytes(10)).toBe(1);
  });
});

describe("offline download list", () => {
  it("includes the crash film, so a first launch counts and caches it", async () => {
    const { PRECACHE_GLOBS } = await import("../src/precache-globs");
    expect(PRECACHE_GLOBS).toContain("assets/crash_open-*.mp4");
    // the film's built name (assets/[name]-[hash].mp4) is matched by that glob and by no other film's
    const re = (g: string) => new RegExp("^" + g.replace(/\./g, "\\.").replace(/\*/g, "[^/]*") + "$");
    const hit = (f: string) => PRECACHE_GLOBS.some((g) => !g.includes("{") && !g.startsWith("**") && re(g).test(f));
    expect(hit("assets/crash_open-AbC123.mp4")).toBe(true);
    expect(hit("assets/helmet_reveal-AbC123.mp4")).toBe(false);
  });
  it("precaches dialogue portraits and the title poster, but no other film", async () => {
    // tiny brace-aware matcher: {a,b} expands to alternatives, ** = anything incl. slashes, * = anything but "/"
    const expand = (g: string): string[] => {
      const m = g.match(/\{([^{}]*)\}/);
      if (!m) return [g];
      return m[1]!.split(",").flatMap((alt) => expand(g.slice(0, m.index) + alt + g.slice((m.index ?? 0) + m[0].length)));
    };
    const toRe = (g: string) => {
      let re = "";
      for (let i = 0; i < g.length; i++) {
        if (g.startsWith("**/", i)) { re += "(?:.*/)?"; i += 2; }
        else if (g.startsWith("**", i)) { re += ".*"; i += 1; }
        else if (g[i] === "*") re += "[^/]*";
        else re += g[i]!.replace(/[.+^${}()|[\]\\?]/g, "\\$&");
      }
      return new RegExp("^" + re + "$");
    };
    const { PRECACHE_GLOBS } = await import("../src/precache-globs");
    const matches = (f: string) => PRECACHE_GLOBS.flatMap(expand).some((g) => toRe(g).test(f));
    expect(matches("busts/commander.webp")).toBe(true);
    expect(matches("assets/title_loop.poster-abc123.jpg")).toBe(true);
    expect(matches("assets/other_film-abc.mp4")).toBe(false);
  });
});
