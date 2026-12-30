// Coverage rules (outpost-ops#564): each registry entry is used somewhere, or is named in a short exception list with its reason.
// The functions are pure so a test can prove a rule fails when an entry loses its coverage. tools/coverage-rules.test.ts runs them on the real tree.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { content } from "../packages/content/src/index.js";
import { marsGreenhouse } from "../packages/skins/src/index.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Every file of a folder (not recursive) whose name ends with one of `ends`, joined into one text. */
export function corpus(dir: string, ends: readonly string[]): string {
  const d = join(ROOT, dir);
  return readdirSync(d).filter((f) => ends.some((e) => f.endsWith(e))).map((f) => readFileSync(join(d, f), "utf8")).join("\n");
}

/** True when `name` appears in `text` as a whole word (ids hold dots and underscores, so word edges are letters, digits and underscore). */
export const mentions = (text: string, name: string): boolean => new RegExp(`(^|[^A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^A-Za-z0-9_])`).test(text);

/** Names in `names` that `text` never mentions and `exceptions` does not list. */
export const unmentioned = (names: readonly string[], text: string, exceptions: Readonly<Record<string, string>> = {}): string[] =>
  names.filter((n) => !mentions(text, n) && !(n in exceptions));

/** Exception entries that no longer match anything (the thing is covered now, or gone): the list may not rot. */
export const staleExceptions = (names: readonly string[], text: string, exceptions: Readonly<Record<string, string>>): string[] =>
  Object.keys(exceptions).filter((k) => !names.includes(k) || mentions(text, k));

export const objectiveKinds = (): string[] => Object.keys(content.objectives as Record<string, unknown>);
export const moduleNames = (): string[] => Object.keys(content.modules as Record<string, unknown>);

/** Objective kinds with no Mars star text. */
export const kindsWithoutText = (text: Record<string, string> = marsGreenhouse.text.objectives ?? {}): string[] => objectiveKinds().filter((k) => !(k in text));

/** Modules some golden level switches on. */
export function goldenModules(): Set<string> {
  const dir = join(ROOT, "levels", "golden");
  const out = new Set<string>();
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) for (const m of (JSON.parse(readFileSync(join(dir, f), "utf8")) as { modules?: string[] }).modules ?? []) out.add(m);
  return out;
}

type Reg = Record<string, Record<string, unknown>>;
const reg = content as unknown as Record<string, Reg>;

/** Where each non-currency resource comes from: node yield, converter output, enemy or animal drop, lasso bundle. */
export function resourceSources(res: string): string[] {
  const out: string[] = [];
  for (const [id, n] of Object.entries(reg["nodes"]!)) if ((n as { yields?: string }).yields === res) out.push(id);
  for (const [id, c] of Object.entries(reg["converters"]!)) if ((c as { output?: string }).output === res) out.push(id);
  for (const r of ["hostiles", "animals"]) for (const [id, e] of Object.entries(reg[r]!)) if (res in ((e as { drops?: Record<string, number> }).drops ?? {})) out.push(id);
  for (const [id, l] of Object.entries(reg["lassoables"]!)) if (res in ((l as { bundle?: Record<string, number> }).bundle ?? {})) out.push(id);
  return out;
}

/** What each non-currency resource is for: converter input, sink accepts, structure or upgrade cost, a sale price. */
export function resourceUses(res: string): string[] {
  const out: string[] = [];
  for (const [id, c] of Object.entries(reg["converters"]!)) if (((c as { inputs?: string[] }).inputs ?? []).includes(res)) out.push(id);
  for (const [id, s] of Object.entries(reg["sinks"]!)) if (res in ((s as { accepts?: Record<string, number> }).accepts ?? {})) out.push(id);
  for (const r of ["structures", "upgrades"]) for (const [id, s] of Object.entries(reg[r]!)) if (res in ((s as { cost?: Record<string, number> }).cost ?? {})) out.push(id);
  if (((reg["resources"]![res] as { price?: number }).price ?? 0) > 0) out.push("price");
  return out;
}

export const nonCurrencyResources = (): string[] => Object.entries(reg["resources"]!).filter(([, r]) => (r as { category?: string }).category !== "currency").map(([id]) => id);
