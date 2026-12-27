import { Frustum, Matrix4, Sphere, type Camera, type Mesh, type MeshStandardMaterial, type Object3D, type Scene, type Texture } from "three";
import type { GpuFacts } from "./contract.js";

// What the graphics side of a level looks like on this device, for the play data (outpost-ops#562). It only reads.

/** The parts of three's WebGLRenderer it reads (test fakes may leave any out). */
export interface GpuSource {
  domElement: { width?: number; height?: number };
  info: { memory?: { geometries: number; textures: number } };
  /** three's own record per object; a texture that reached the GPU has `__webglTexture`. */
  properties?: { get(o: unknown): unknown };
}

export function gpuFacts(gl: GpuSource, scene: Scene, camera: Camera, lookDpr: number | null, lost: number, bytes: number): GpuFacts {
  return {
    cw: gl.domElement.width ?? 0, ch: gl.domElement.height ?? 0, lookDpr,
    geos: gl.info.memory?.geometries ?? 0, texs: gl.info.memory?.textures ?? 0,
    texMissing: gl.properties ? texturesMissing(gl.properties, scene, camera) : null, estMB: Math.round(bytes / 1e5) / 10, lost,
  };
}

/** Visible meshes in the camera's view whose colour texture is not on the GPU: three draws them with an empty (black) one. */
export function texturesMissing(props: NonNullable<GpuSource["properties"]>, scene: Scene, camera: Camera): number {
  const view = new Frustum().setFromProjectionMatrix(new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const ball = new Sphere();
  const onGpu = (t: Texture): boolean => (props.get(t) as { __webglTexture?: unknown } | undefined)?.__webglTexture !== undefined;
  let n = 0;
  const walk = (o: Object3D): void => {
    if (!o.visible) return;
    const m = o as Mesh & { isInstancedMesh?: boolean; count?: number };
    if (m.isMesh && m.geometry && !(m.isInstancedMesh && !m.count)) {
      const mats = (Array.isArray(m.material) ? m.material : [m.material]) as MeshStandardMaterial[];
      if (mats.some((x) => x.visible && x.map && !onGpu(x.map))) {
        if (!m.geometry.boundingSphere) m.geometry.computeBoundingSphere();
        // instances share one bound that says nothing about where they stand: they count as in view
        if (m.isInstancedMesh || !m.frustumCulled || view.intersectsSphere(ball.copy(m.geometry.boundingSphere!).applyMatrix4(m.matrixWorld))) n++;
      }
    }
    for (const c of o.children) walk(c);
  };
  walk(scene);
  return n;
}

/** Counts lost and restored contexts on a canvas until `stop` (the renderer drops its own context on dispose: not a loss). */
export class ContextWatch {
  lost = 0;
  restored = 0;
  private readonly from: number;
  constructor(private readonly canvas: Partial<Pick<HTMLCanvasElement, "addEventListener" | "removeEventListener">>, private readonly now: () => number, private readonly say: (what: "lost" | "restored", n: number, sinceMs: number) => void) {
    this.from = now();
    canvas.addEventListener?.("webglcontextlost", this.onLost);
    canvas.addEventListener?.("webglcontextrestored", this.onRestored);
  }
  private readonly onLost = (): void => { this.say("lost", ++this.lost, Math.round(this.now() - this.from)); };
  private readonly onRestored = (): void => { this.say("restored", ++this.restored, Math.round(this.now() - this.from)); };
  stop(): void {
    this.canvas.removeEventListener?.("webglcontextlost", this.onLost);
    this.canvas.removeEventListener?.("webglcontextrestored", this.onRestored);
  }
}
