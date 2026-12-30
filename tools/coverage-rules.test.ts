import { describe, expect, it } from "vitest";
import { IMPLEMENTED_MODULES } from "../packages/sim/src/index.js";
import { corpus, goldenModules, kindsWithoutText, mentions, moduleNames, nonCurrencyResources, objectiveKinds, resourceSources, resourceUses, staleExceptions, unmentioned } from "./coverage-lib.js";

// outpost-ops#564, slice 2: coverage rules as tests. A new concept that skips a layer fails here, with the layer named.
// Each exception names why the layer does not apply. When an exception stops being true the "stale" test fails, so the lists shrink.

const simTests = corpus("packages/sim/test", [".ts"]);
const botSrc = corpus("packages/bots/src", [".ts"]);

// Objective kinds the bots have no behaviour for: the bots win or lose these through ordinary play and never aim at them.
const BOT_EXCEPTIONS: Record<string, string> = {
  sales_opened: "opens when the player walks to the sales point; every bot does that anyway",
  time_target: "a clock the bots do not steer by",
  no_injuries: "an outcome of careful play, not an action",
  hp_floor: "an outcome of careful play, not an action",
  gate_held: "an outcome of defending, not a separate action",
};

describe("coverage rules (outpost-ops#564)", () => {
  it("rule 1: every objective kind has Mars star text", () => {
    expect(kindsWithoutText(), "objective kinds without text in the skin").toEqual([]);
    const without = Object.fromEntries(objectiveKinds().filter((k) => k !== "population").map((k) => [k, "x"]));
    expect(kindsWithoutText(without)).toEqual(["population"]);
  });

  it("rule 2a: every objective kind is named in a sim test", () => {
    expect(unmentioned(objectiveKinds(), simTests), "objective kinds no sim test names").toEqual([]);
  });

  it("rule 2b: every module is in a golden level or named in a sim test, and is implemented", () => {
    const gold = goldenModules();
    const missing = moduleNames().filter((m) => !gold.has(m) && !mentions(simTests, m));
    expect(missing, "modules with no golden level and no sim test").toEqual([]);
    expect(moduleNames().filter((m) => !IMPLEMENTED_MODULES.has(m)), "modules missing from IMPLEMENTED_MODULES").toEqual([]);
  });

  it("rule 2c: every module is named in the bot sources", () => {
    expect(unmentioned(moduleNames(), botSrc), "modules with no bot behaviour").toEqual([]);
  });

  it("rule 2d: every objective kind is named in the bot sources or listed with its reason", () => {
    expect(unmentioned(objectiveKinds(), botSrc, BOT_EXCEPTIONS), "objective kinds with no bot behaviour and no exception").toEqual([]);
    expect(staleExceptions(objectiveKinds(), botSrc, BOT_EXCEPTIONS), "exceptions the bots now cover").toEqual([]);
  });

  it("rule 3: every non-currency resource has a source and a use", () => {
    const res = nonCurrencyResources();
    expect(res.length).toBeGreaterThan(5);
    expect(res.filter((r) => resourceSources(r).length === 0), "resources nothing produces").toEqual([]);
    expect(res.filter((r) => resourceUses(r).length === 0), "resources nothing consumes or sells").toEqual([]);
  });

  it("each rule fails when one entry loses its coverage", () => {
    expect(unmentioned(["alpha.one", "alpha.two"], "alpha.one only")).toEqual(["alpha.two"]);
    expect(unmentioned(["alpha.two"], "alpha.two_extra")).toEqual(["alpha.two"]); // word edges: a longer id does not count
    expect(unmentioned(["alpha.two"], "alpha.two only", { "alpha.two": "x" })).toEqual([]);
    expect(staleExceptions(["a"], "a is used", { a: "x" })).toEqual(["a"]);
    expect(staleExceptions(["a"], "nothing", { a: "x", gone: "y" })).toEqual(["gone"]);
  });
});
