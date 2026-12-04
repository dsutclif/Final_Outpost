// Exact references and safe renames over the whole monorepo (TypeScript language service).
//   symbols.ts refs <symbol> [--in <file>] | --at <file>:<line>:<col>
//   symbols.ts rename <symbol> <newName> --in <file> [--write]
//   symbols.ts rename <newName> --at <file>:<line>:<col> [--write]
import ts from "typescript";
import { readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = norm(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
function norm(p: string): string {
  return p.split(String.fromCharCode(92)).join("/");
}
const rel = (p: string): string => norm(relative(ROOT, p));

function walk(dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === "dist") continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name) && !e.name.endsWith(".d.ts")) out.push(norm(p));
  }
}

function exportTarget(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (v && typeof v === "object") for (const x of Object.values(v)) { const t = exportTarget(x); if (t) return t; }
  return null;
}

export function buildService(): ts.LanguageService {
  const cfg = ts.readConfigFile(join(ROOT, "tsconfig.base.json"), ts.sys.readFile);
  const base = ts.convertCompilerOptionsFromJson(cfg.config.compilerOptions, ROOT).options;
  const paths: Record<string, string[]> = {};
  const roots: string[] = [];
  for (const pkg of readdirSync(join(ROOT, "packages"))) {
    const pj = join(ROOT, "packages", pkg, "package.json");
    // Tests live beside src; a rename that skips them breaks `pnpm test`.
    for (const sub of ["src", "test"]) walk(join(ROOT, "packages", pkg, sub), roots);
    if (!existsSync(pj)) continue;
    const j = JSON.parse(readFileSync(pj, "utf8")) as { name?: string; exports?: Record<string, unknown> | string; main?: string };
    if (!j.name) continue;
    const ex = typeof j.exports === "string" ? { ".": j.exports } : j.exports ?? (j.main ? { ".": j.main } : {});
    for (const [k, v] of Object.entries(ex)) {
      const t = exportTarget(v);
      if (t) paths[k === "." ? j.name : `${j.name}/${k.slice(2)}`] = [norm(join(ROOT, "packages", pkg, t))];
    }
  }
  walk(join(ROOT, "tools"), roots);
  const options: ts.CompilerOptions = {
    ...base, baseUrl: ROOT, paths, composite: false, declaration: false, emitDeclarationOnly: false, noEmit: true,
    incremental: false, lib: ["lib.es2022.d.ts", "lib.dom.d.ts", "lib.dom.iterable.d.ts"], types: ["node"], skipLibCheck: true,
  };
  const host: ts.LanguageServiceHost = {
    getCompilationSettings: () => options,
    getScriptFileNames: () => roots,
    getScriptVersion: () => "0",
    getScriptSnapshot: (f) => (ts.sys.fileExists(f) ? ts.ScriptSnapshot.fromString(ts.sys.readFile(f) ?? "") : undefined),
    getCurrentDirectory: () => ROOT,
    getDefaultLibFileName: (o) => ts.getDefaultLibFilePath(o),
    fileExists: ts.sys.fileExists, readFile: ts.sys.readFile, readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists, getDirectories: ts.sys.getDirectories,
  };
  return ts.createLanguageService(host, ts.createDocumentRegistry());
}

/** Start offsets of declaration names (and property/member names) equal to `name` in `sf`. */
export function findDeclarations(sf: ts.SourceFile, name: string): number[] {
  const out: number[] = [];
  const visit = (n: ts.Node): void => {
    const nm = (n as { name?: ts.Node }).name;
    if (nm && (ts.isIdentifier(nm) || ts.isPrivateIdentifier(nm) || ts.isStringLiteral(nm)) && nm.text === name &&
        (ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n) ||
         ts.isEnumDeclaration(n) || ts.isEnumMember(n) || ts.isVariableDeclaration(n) || ts.isParameter(n) || ts.isBindingElement(n) ||
         ts.isPropertyDeclaration(n) || ts.isPropertySignature(n) || ts.isMethodDeclaration(n) || ts.isMethodSignature(n) ||
         ts.isPropertyAssignment(n) || ts.isGetAccessor(n) || ts.isSetAccessor(n) || ts.isModuleDeclaration(n))) {
      out.push(nm.getStart(sf));
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}

function parseAt(s: string): { file: string; line: number; col: number } {
  const m = /^(.*):(\d+):(\d+)$/.exec(s);
  if (!m) throw new Error(`bad --at value: ${s} (want file:line:col)`);
  return { file: norm(resolve(ROOT, m[1]!)), line: Number(m[2]), col: Number(m[3]) };
}

function lineText(sf: ts.SourceFile, line: number): string {
  const t = sf.text.split("\n")[line]!.trim().split(/\s+/).join(" ");
  return t.length > 100 ? t.slice(0, 100) : t;
}

function main(): void {
  const t0 = Date.now();
  const argv = process.argv.slice(2).filter((a) => a !== "--");
  const flag = (n: string): string | undefined => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const write = argv.includes("--write");
  const pos: string[] = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--in" || a === "--at") { i++; continue; }
    if (a.startsWith("--")) continue;
    pos.push(a);
  }
  const cmd = argv[0];
  if (cmd !== "refs" && cmd !== "rename") {
    console.error("usage: symbols.ts refs <symbol> [--in <file>] | rename <symbol> <newName> --in <file> [--write] | --at <file>:<line>:<col>");
    process.exit(2);
  }
  const at = flag("--at");
  const inFile = flag("--in");
  const newName = cmd === "rename" ? (at ? pos[0] : pos[1]) : undefined;
  const symbol = at ? undefined : pos[0];
  if (cmd === "rename" && !newName) { console.error("rename needs <newName>"); process.exit(2); }
  if (!at && !symbol) { console.error("need <symbol> or --at"); process.exit(2); }
  if (cmd === "rename" && !at && !inFile) { console.error("rename needs --in <file> (or --at)"); process.exit(2); }

  const svc = buildService();
  const program = svc.getProgram()!;
  const targets: { file: string; offset: number }[] = [];
  if (at) {
    const a = parseAt(at);
    const sf = program.getSourceFile(a.file);
    if (!sf) { console.error(`file not in program: ${at}`); process.exit(1); }
    targets.push({ file: a.file, offset: sf.getPositionOfLineAndCharacter(a.line - 1, a.col - 1) });
  } else {
    const files = inFile ? [norm(resolve(ROOT, inFile))] : program.getSourceFiles().map((f) => f.fileName).filter((f) => !f.includes("/node_modules/") && !f.endsWith(".d.ts"));
    for (const f of files) {
      const sf = program.getSourceFile(f);
      if (!sf) { if (inFile) { console.error(`file not in program: ${inFile}`); process.exit(1); } continue; }
      for (const p of findDeclarations(sf, symbol!)) targets.push({ file: f, offset: p });
    }
    if (targets.length === 0) { console.error(`no declaration of ${symbol} found${inFile ? ` in ${inFile}` : ""}`); process.exit(1); }
    if (!inFile && targets.length > 1) console.error(`note: ${targets.length} declarations of ${symbol}; use --in <file> to pick one`);
  }

  if (cmd === "refs") {
    const seen = new Map<string, { file: string; start: number }>();
    for (const t of targets) {
      for (const rs of svc.findReferences(t.file, t.offset) ?? []) {
        for (const r of rs.references) {
          if (r.fileName.includes("/node_modules/")) continue;
          seen.set(`${r.fileName}:${r.textSpan.start}`, { file: r.fileName, start: r.textSpan.start });
        }
      }
    }
    const lines: { key: string; text: string; file: string }[] = [];
    for (const { file, start } of seen.values()) {
      const sf = program.getSourceFile(file)!;
      const lc = sf.getLineAndCharacterOfPosition(start);
      lines.push({
        key: `${rel(file)}:${String(lc.line + 1).padStart(7, "0")}:${String(lc.character + 1).padStart(5, "0")}`, file,
        text: `${rel(file)}:${lc.line + 1}:${lc.character + 1}  ${lineText(sf, lc.line)}`,
      });
    }
    lines.sort((a, b) => (a.key < b.key ? -1 : 1));
    for (const l of lines.slice(0, 60)) console.log(l.text);
    if (lines.length > 60) console.log(`... ${lines.length - 60} more`);
    console.log(`${lines.length} refs in ${new Set(lines.map((l) => l.file)).size} files`);
  } else {
    const locs = new Map<string, ts.RenameLocation>();
    for (const t of targets) {
      const info = svc.getRenameInfo(t.file, t.offset, { allowRenameOfImportPath: false });
      if (!info.canRename) { console.error(`cannot rename: ${info.localizedErrorMessage}`); process.exit(1); }
      // providePrefixAndSuffixTextForRename false: rename through re-exports to every importer, no "as" aliases.
      for (const l of svc.findRenameLocations(t.file, t.offset, false, false, { providePrefixAndSuffixTextForRename: false }) ?? []) {
        if (l.fileName.includes("/node_modules/")) continue;
        locs.set(`${l.fileName}:${l.textSpan.start}`, l);
      }
    }
    const byFile = new Map<string, ts.RenameLocation[]>();
    for (const l of locs.values()) { const a = byFile.get(l.fileName) ?? []; a.push(l); byFile.set(l.fileName, a); }
    if (!write) {
      const out: string[] = [];
      for (const [f, ls] of [...byFile].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        const sf = program.getSourceFile(f)!;
        for (const l of ls.sort((a, b) => a.textSpan.start - b.textSpan.start)) {
          const lc = sf.getLineAndCharacterOfPosition(l.textSpan.start);
          out.push(`${rel(f)}:${lc.line + 1}:${lc.character + 1}  ${lineText(sf, lc.line)}`);
        }
      }
      for (const l of out.slice(0, 60)) console.log(l);
      if (out.length > 60) console.log(`... ${out.length - 60} more`);
      console.log(`${locs.size} locations in ${byFile.size} files (dry run; add --write to apply)`);
    } else {
      for (const [f, ls] of byFile) {
        let text = readFileSync(f, "utf8");
        for (const l of ls.sort((a, b) => b.textSpan.start - a.textSpan.start)) {
          const rep = (l.prefixText ?? "") + newName + (l.suffixText ?? "");
          text = text.slice(0, l.textSpan.start) + rep + text.slice(l.textSpan.start + l.textSpan.length);
        }
        writeFileSync(f, text);
      }
      console.log(`renamed ${locs.size} locations in ${byFile.size} files`);
    }
  }
  console.error(`(${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}

main();
