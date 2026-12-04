// Structural counter test steps (panel 2026-12-02), applied to the content at run time; see tools/rps-traits.ts.
// A step may carry a commander slow factor: "D@2" = step D with the commander's swing and gun intervals x2 (damage stays 1).
// D = C (traits 3, warlord plating 9) + towers damage 4 at their normal tier rates (Doug 2026-12-02); raider salvage and knock-down untouched.
let orig: string | undefined;
/** Patches the shared content in place; every call starts again from the content as first seen, so steps do not stack. */
export function applyStep(c: any, stepIn: string): void {
  const snap = (): string => JSON.stringify({ d: c.defaults, s: c.structures["struct.ranged_defense"], h: c.hostiles["hostile.boss_armoured"], r: c.hostiles["hostile.raider_humanoid"].shot });
  if (orig === undefined) orig = snap();
  else { const o = JSON.parse(orig); Object.assign(c.defaults, o.d); Object.assign(c.structures["struct.ranged_defense"], o.s); Object.assign(c.hostiles["hostile.boss_armoured"], o.h); c.hostiles["hostile.raider_humanoid"].shot = { ...o.r }; for (const k of Object.keys(c.defaults)) if (!(k in o.d)) delete c.defaults[k]; }
  const [step, slow] = stepIn.split("@");
  if (step !== "base") {
    c.defaults["combat.traits"] = step === "C" || step === "D" ? 3 : 1;
    if (step === "B" || step === "C") {
      const t = c.structures["struct.ranged_defense"];
      t.damage = 4;
      t.tiers = t.tiers.map((x: any) => ({ ...x, rate: x.rate * 2 }));
    }
    if (step === "D") c.structures["struct.ranged_defense"].damage = 4;
    if (step === "C" || step === "D") c.hostiles["hostile.boss_armoured"].armour = 9;
  }
  // Raider shot damage (panel 2026-12-04): RAIDER_DMG=2 (or 3) patches hostile.raider_humanoid.shot.damage at run time; unset leaves the content value.
  if (process.env.RAIDER_DMG) c.hostiles["hostile.raider_humanoid"].shot = { ...c.hostiles["hostile.raider_humanoid"].shot, damage: Number(process.env.RAIDER_DMG) };
  if (slow) {
    const f = Number(slow);
    c.defaults["player.attackInterval"] = Number(c.defaults["player.attackInterval"]) * f;
    c.defaults["player.rangedInterval"] = Number(c.defaults["player.rangedInterval"]) * f;
  }
}
