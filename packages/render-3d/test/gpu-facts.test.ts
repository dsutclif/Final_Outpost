import { BoxGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Texture } from "three";
import { describe, expect, it } from "vitest";
import { ContextWatch, gpuFacts, texturesMissing } from "../src/gpuFacts.js";

describe("graphics facts for the play data", () => {
  const camera = new PerspectiveCamera(50, 1, 0.1, 100);
  camera.position.z = 10;
  camera.updateMatrixWorld();
  const onGpu = new Texture(), missing = new Texture();
  const props = { get: (o: unknown) => (o === onGpu ? { __webglTexture: {} } : {}) };
  const box = (map: Texture | null, x: number, visible = true): Mesh => {
    const m = new Mesh(new BoxGeometry(), new MeshStandardMaterial({ map }));
    m.position.x = x;
    m.visible = visible;
    return m;
  };

  it("counts textured meshes in view whose texture never reached the GPU", () => {
    const scene = new Scene();
    scene.add(box(onGpu, 0), box(null, 0), box(missing, 1), box(missing, 0, false), box(missing, 500));
    scene.updateMatrixWorld();
    expect(texturesMissing(props, scene, camera)).toBe(1);
    expect(gpuFacts({ domElement: { width: 1170, height: 2532 }, info: { memory: { geometries: 5, textures: 1 } }, properties: props }, scene, camera, 2.75, 0, 123_456_789))
      .toEqual({ cw: 1170, ch: 2532, lookDpr: 2.75, geos: 5, texs: 1, texMissing: 1, estMB: 123.5, lost: 0 });
  });

  it("reports each lost and restored context once with its time, and nothing after stop (the renderer closing its own)", () => {
    const canvas = new EventTarget() as unknown as HTMLCanvasElement;
    let now = 1000;
    const said: unknown[] = [];
    const w = new ContextWatch(canvas, () => now, (...a) => said.push(a));
    now = 5000;
    canvas.dispatchEvent(new Event("webglcontextlost"));
    now = 6000;
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    w.stop();
    canvas.dispatchEvent(new Event("webglcontextlost"));
    expect(said).toEqual([["lost", 1, 4000], ["restored", 1, 5000]]);
    expect(w.lost).toBe(1);
  });
});
