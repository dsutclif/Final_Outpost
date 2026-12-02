// Structural counter test steps (panel 2026-12-02), applied to the content at run time; see tools/rps-traits.ts.
export function applyStep(c: any, step: string): void {
  if (step === "base") return;
  c.defaults["combat.traits"] = step === "C" ? 3 : 1;
  if (step === "B" || step === "C") {
    const t = c.structures["struct.ranged_defense"];
    t.damage = 4;
    t.tiers = t.tiers.map((x: any) => ({ ...x, rate: x.rate * 2 }));
  }
  if (step === "C") c.hostiles["hostile.boss_armoured"].armour = 9;
}
