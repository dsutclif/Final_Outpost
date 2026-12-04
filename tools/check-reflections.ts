// Warn when docs/modules/*.md reflection files lag behind the code they cover.
// Always exits 0. Usage: check-reflections.ts [--json] | --stamp <file>...
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";


export interface Header { source: string | null; covers: string[] }

export function parseHeader(text: string): Header {
  const src = /^Source:[ \t]*(\S+)[ \t]*$/m.exec(text);
  const cov = /^Covers:[ \t]*(.*?)[ \t]*$/m.exec(text);
  return { source: src ? src[1]! : null, covers: cov ? splitPathspecs(cov[1]!) : [] };
}

/** Split on whitespace; a pathspec may be quoted or contain `:(exclude)path`. */
export function splitPathspecs(s: string): string[] {
  return s.split(/\s+/).filter(Boolean);
}

export function stampSource(text: string, sha: string): string {
  return /^Source:.*$/m.test(text) ? text.replace(/^Source:.*$/m, `Source: ${sha}`) : `Source: ${sha}\n${text}`;
}

function git(args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export interface Result { file: string; source: string | null; covers: string[]; commits: string[]; bad?: string }

export function checkFile(file: string): Result {
  const h = parseHeader(readFileSync(file, "utf8"));
  const r: Result = { file, source: h.source, covers: h.covers, commits: [] };
  if (!h.source) { r.bad = "no Source: line"; return r; }
  if (h.covers.length === 0) { r.bad = "no Covers: line"; return r; }
  try { git(["cat-file", "-e", `${h.source}^{commit}`]); } catch { r.bad = `unknown sha ${h.source}`; return r; }
  const out = git(["log", "--format=%h %s", `${h.source}..HEAD`, "--", ...h.covers]);
  r.commits = out ? out.split("\n") : [];
  return r;
}

function main(): void {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const i = args.indexOf("--stamp");
  if (i >= 0) {
    const sha = git(["rev-parse", "--short=8", "HEAD"]);
    for (const f of args.slice(i + 1)) writeFileSync(f, stampSource(readFileSync(f, "utf8"), sha));
    return;
  }
  const dir = "docs/modules";
  const files = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".md") && f !== "README.md").sort().map((f) => `${dir}/${f}`) : [];
  const results = files.map(checkFile);
  if (args.includes("--json")) {
    console.log(JSON.stringify(results.map((r) => ({ file: r.file, source: r.source, covers: r.covers, commits: r.commits.length })), null, 2));
    return;
  }
  for (const r of results) {
    if (r.bad) console.log(`bad header: ${r.file} (${r.bad})`);
    else if (r.commits.length) {
      const [sha, ...subj] = r.commits[0]!.split(" ");
      console.log(`stale: ${r.file} (${r.commits.length} commits on ${r.covers.join(" ")} since ${r.source}; newest ${sha} ${subj.join(" ")})`);
    }
  }
}

if (!process.env.VITEST) {
  try { main(); } catch (e) { console.log(`check-reflections: ${String((e as Error).message).split("\n")[0]}`); }
  process.exit(0);
}
