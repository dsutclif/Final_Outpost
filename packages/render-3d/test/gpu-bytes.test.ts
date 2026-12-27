import { BoxGeometry, DirectionalLight, HalfFloatType, Mesh, MeshStandardMaterial, Scene, Texture, WebGLRenderTarget } from "three";
import { describe, expect, it } from "vitest";
import { dropContext, geometryBytes, gpuBytes, liveContexts, targetBytes, textureBytes, trackContext } from "../src/gpuBytes.js";

describe("the GPU memory estimate", () => {
  it("a phone screen at ratio 3 in RGBA16F with 4 samples is about 95 MB of colour buffer", () => {
    const rt: WebGLRenderTarget = new WebGLRenderTarget(390 * 3, 844 * 3, { type: HalfFloatType, samples: 4 });
    const t = targetBytes(rt);
    expect(t.msaa / 1e6).toBeCloseTo(94.8, 1);
    expect(t.texture / 1e6).toBeCloseTo(23.7, 1);
    expect(t.depth / 1e6).toBeCloseTo(47.4, 1);
  });

  it("counts each texture and geometry once, and only what reached the GPU", () => {
    const map = new Texture({ width: 100, height: 100 } as unknown as HTMLImageElement), late = new Texture({ width: 100, height: 100 } as unknown as HTMLImageElement);
    map.generateMipmaps = late.generateMipmaps = false;
    const used = new WebGLRenderTarget(10, 10, { depthBuffer: false }), unused = new WebGLRenderTarget(1000, 1000);
    const g = new BoxGeometry(), scene = new Scene();
    scene.add(new Mesh(g, new MeshStandardMaterial({ map })), new Mesh(g, new MeshStandardMaterial({ map, emissiveMap: late })));
    const props = { get: (o: unknown) => (o === map ? { __webglTexture: {} } : o === used ? { __webglFramebuffer: {} } : {}) };
    const b = gpuBytes(props, scene, { width: 0, height: 0, samples: 4 }, [used, unused]);
    expect(b).toEqual({ target: 400, texture: 40_000, geometry: geometryBytes(g), total: 40_400 + geometryBytes(g) });
    expect(geometryBytes(g)).toBe(24 * 8 * 4 + 36 * 2);
  });

  it("counts the shadow map with the targets", () => {
    const sun = new DirectionalLight(), scene = new Scene();
    sun.shadow.map = new WebGLRenderTarget(16, 16, { depthBuffer: false });
    scene.add(sun);
    expect(gpuBytes(undefined, scene, { width: 0, height: 0, samples: 0 }, []).target).toBe(16 * 16 * 4);
  });

  it("mipmaps add a third; a compressed texture is the size of its data", () => {
    const t = new Texture({ width: 30, height: 10 } as unknown as HTMLImageElement);
    expect(textureBytes(t)).toBe(1600);
    expect(textureBytes(Object.assign(new Texture(), { isCompressedTexture: true, mipmaps: [{ data: new Uint8Array(64) }, { data: new Uint8Array(16) }] }) as unknown as Texture)).toBe(80);
  });

  it("counts open contexts", () => {
    const a = {}, n = liveContexts();
    trackContext(a);
    expect(liveContexts()).toBe(n + 1);
    dropContext(a); dropContext(a);
    expect(liveContexts()).toBe(n);
  });
});
