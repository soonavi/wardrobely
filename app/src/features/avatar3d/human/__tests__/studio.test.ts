/** Light levels, quality tiers and the shader edits behind the avatar's studio. */
import * as THREE from "three";

import { EDITS, SLOPE, withSoftShadows } from "../softShadows";
import { CAST_SHADOW, STUDIO, STUDIO_LIGHTS } from "../studio";
import { createFrameWatch, guessQuality, lowerTier, QUALITY } from "../studioQuality";
import { roomLightProbe, roomRadiance } from "../studioRoom";

const probe = roomLightProbe();

/** How bright a matt surface facing `n` comes out, as a multiple of its own colour. */
function lit(x: number, y: number, z: number, shadowed = false): THREE.Vector3 {
  const n = new THREE.Vector3(x, y, z).normalize();
  const out = probe.sh.getIrradianceAt(n, new THREE.Vector3()).multiplyScalar(STUDIO.environment / Math.PI);
  for (const l of STUDIO_LIGHTS) {
    if (shadowed && l.softness) continue;
    const cos = Math.max(0, n.dot(new THREE.Vector3(...l.position).normalize()));
    const c = new THREE.Color(l.color).multiplyScalar((l.intensity * cos) / Math.PI);
    out.add(new THREE.Vector3(c.r, c.g, c.b));
  }
  return out.multiplyScalar(STUDIO.exposure);
}

describe("light levels", () => {
  it("shows cloth facing the camera in its own colour", () => {
    const front = lit(0, 0.1, 1);
    expect(front.y).toBeGreaterThan(0.85);
    expect(front.y).toBeLessThan(1.05);
    expect(front.x / front.z).toBeGreaterThan(0.94);
    expect(front.x / front.z).toBeLessThan(1.08);
  });

  it("never burns out white cloth, wherever it faces", () => {
    const white = new THREE.Color("#F6F4F0").g;
    for (let i = 0; i < 400; i++) {
      const y = 1 - (2 * i + 1) / 400;
      const a = i * 2.39996;
      const r = Math.sqrt(1 - y * y);
      expect(lit(r * Math.cos(a), y, r * Math.sin(a)).y * white).toBeLessThan(1.2);
    }
  });

  it("models a form: the shaded side is darker, not black", () => {
    const ratio = lit(-0.8, 0.2, 0.6).y / lit(0.9, 0, 0.4).y;
    expect(ratio).toBeGreaterThan(1.5);
    expect(ratio).toBeLessThan(3.5);
    expect(lit(0, -0.3, 1, true).y).toBeGreaterThan(0.15);
  });
});

describe("the room", () => {
  it("decodes to a room that averages 1 and is neutral", () => {
    const rgb = roomRadiance();
    const flat = new THREE.Vector3();
    for (let i = 0; i < rgb.length; i += 3) {
      const solid = Math.sin(((Math.floor(i / 3 / 96) + 0.5) / 48) * Math.PI);
      flat.add(new THREE.Vector3(rgb[i], rgb[i + 1], rgb[i + 2]).multiplyScalar((solid * Math.PI) / 2 / (96 * 48)));
    }
    for (const c of flat.toArray()) expect(c).toBeCloseTo(1, 1);
  });
});

describe("shadows", () => {
  it("covers a two-metre figure with a hat, arms out, from every casting lamp", () => {
    const { size } = CAST_SHADOW;
    for (const l of STUDIO_LIGHTS.filter((x) => x.softness)) {
      const cam = new THREE.OrthographicCamera(-size / 2, size / 2, l.low! + size, l.low!, CAST_SHADOW.near, CAST_SHADOW.far);
      cam.position.set(...l.position);
      cam.lookAt(0, 0, 0);
      cam.updateMatrixWorld();
      for (const p of [[0, 2.2, 0], [0.75, 1, 0], [-0.75, 1, 0], [0, 1, 0.75], [0, 1, -0.75], [0.2, 0, 0.3], [-0.2, 0, -0.3]]) {
        const v = new THREE.Vector3(...(p as [number, number, number])).project(cam);
        for (const c of v.toArray()) expect(Math.abs(c)).toBeLessThan(1);
      }
    }
  });

  it("knows how a lit surface's depth runs across the map from its normal", () => {
    // Off by its own inverse once: every surface then shaded itself, in faint veins.
    const { size, near, far } = CAST_SHADOW;
    const camera = new THREE.OrthographicCamera(-size / 2, size / 2, size / 2, -size / 2, near, far);
    camera.position.set(-1.7, 2.3, 3.4);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const toMap = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    toMap.multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
    const normal = new THREE.Vector3(0.3, 0.2, 1).normalize();
    const facing = new THREE.Vector4(normal.x, normal.y, normal.z, 0).applyMatrix4(toMap);
    const across = new THREE.Vector3(1, 0.4, 0).cross(normal).multiplyScalar(0.05);
    const a = new THREE.Vector3(0.1, 1.2, 0.1);
    const step = a.clone().add(across).applyMatrix4(toMap).sub(a.clone().applyMatrix4(toMap));
    expect((-(facing.x * step.x + facing.y * step.y) / facing.z) * SLOPE).toBeCloseTo(step.z, 6);
    // Toward the lamp is minus z, which is what selvCoverage reads.
    expect(-facing.z * (far - near)).toBeCloseTo(normal.dot(camera.position.clone().normalize()), 6);
  });

  it("finds the lines of three's shaders it edits", () => {
    const patched = withSoftShadows(THREE.ShaderChunk.shadowmap_pars_fragment)!;
    expect(patched).toContain("shadow = selvSoftShadow(");
    expect(patched).toContain("SHADOWMAP_TYPE_VSM");
    expect(withSoftShadows("something else")).toBeNull();
    for (const [chunk, find] of EDITS) expect((THREE.ShaderChunk as Record<string, string>)[chunk]).toContain(find);
    expect(THREE.ShaderChunk.lights_fragment_maps).toContain("iblIrradiance +=");
    expect(THREE.ShaderChunk.lights_fragment_begin).toContain("vec3 radiance = vec3( 0.0 );");
    expect(THREE.ShaderLib.shadow.fragmentShader).toContain("( 1.0 - getShadowMask() )");
    for (const chunk of ["alphatest_fragment", "map_fragment"]) expect(THREE.ShaderLib.depth.fragmentShader).toContain(`#include <${chunk}>`);
    expect(THREE.ShaderChunk.lights_fragment_begin).toMatch(/directLight\.color \*= \( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap.*: 1\.0;/);
  });
});

describe("quality", () => {
  it("guesses cautiously, and never above what a device can do", () => {
    expect(guessQuality({ os: "ios", version: 17 })).toBe("high");
    expect(guessQuality({ os: "android", version: 34 })).toBe("medium");
    expect(guessQuality({ os: "android", version: 26 })).toBe("low");
    expect(guessQuality({ os: "web", cores: 2 })).toBe("low");
    expect(guessQuality({ os: "web", cores: 8, touch: true })).toBe("medium");
    expect(guessQuality({ os: "web", cores: 12 })).toBe("high");
    expect(lowerTier("high")).toBe("medium");
    expect(lowerTier("low")).toBe("low");
    expect(QUALITY.low.shadowMap).toBe(0);
  });

  it("steps down only when slow for a while, not for one hitch", () => {
    const smooth = createFrameWatch();
    for (let i = 0; i < 1200; i++) expect(smooth(i % 90 === 0 ? 0.25 : 1 / 60)).toBe(false);
    const slow = createFrameWatch();
    let steps = 0;
    for (let i = 0; i < 160; i++) if (slow(1 / 15)) steps++;
    expect(steps).toBeGreaterThan(0);
  });
});
