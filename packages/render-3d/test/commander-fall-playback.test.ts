import { describe, expect, it, vi } from "vitest";
import { AnimationClip, Bone, Group, NumberKeyframeTrack, Object3D } from "three";
import { TPS } from "@fo/sim";

/** A stand-in model carrying clips of the commander's real lengths, so the test drives the real Rigged class. */
const clip = (name: string, s: number): AnimationClip => new AnimationClip(name, s, [new NumberKeyframeTrack("hips.position[x]", [0, s], [0, 1])]);
vi.mock("../src/assets/meshy.js", async (real) => {
  const scene = new Group();
  const hips = new Bone();
  hips.name = "hips";
  scene.add(hips);
  return { ...(await real<object>()), meshyRig: () => ({ scene, clips: [clip("Crew_Fall", 1.27), clip("Crew_GetUp", 2.58)] }) };
});
const { Rigged } = await import("../src/scene/rigged.js");
const { commanderFall } = await import("../src/commanderFall.js");

describe("commander knock-down playback", () => {
  it("he falls, gets up once, and is standing by the time he can move (2 s knock-down)", () => {
    const rig = new Rigged(new Object3D());
    const entry = { id: "unit.player", file: "unit.player", kind: "character", clips: { fall: "Crew_Fall", getup: "Crew_GetUp" } } as never;
    const seen: string[] = [];
    const knock = 2 * TPS;
    let standingAt = -1;
    for (let tick = 0; tick <= knock + TPS; tick++) {
      const stun = Math.max(0, knock - tick);
      const f = commanderFall({ stun, stunSlow: 0 }, TPS);
      rig.begin();
      rig.add("player", "unit.player", entry, { moving: false, hurried: false, cheer: false, down: f.down, fallRate: f.fallRate, getupRate: f.getupRate }, 0, 0, 0, 1);
      rig.end(1 / TPS);
      const now = f.down ? "down" : rig.downed("player") ? "getup" : "up";
      if (seen.at(-1) !== now) { seen.push(now); if (now === "up") standingAt = tick; }
    }
    expect(seen).toEqual(["down", "getup", "up"]);
    expect(standingAt).toBeLessThanOrEqual(knock + 2);
  });
});
