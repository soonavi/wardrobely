/**
 * garmentDetail — the seams, plackets, ribbing and creases of a garment.
 *
 * A garment made from a modelled one brings one image, packed by the build
 * (`tools/avatar-build/selv_avatar/detail.py`) into a single JPG:
 *
 *   R, G  tangent-space normal, x to the image's right, y to its TOP (OpenGL)
 *   B     shade: neutral albedo x ambient occlusion, stored as sqrt(shade * 0.64),
 *         so 0.8 leaves the garment's colour exactly as the wearer picked it
 *
 * There is no colour in it. The garment is still tinted by its material, still
 * wears its photo, and still draws without the image.
 *
 * A part asks for one with node extras `detail: { map: "cloth_tee" }`, uses its
 * ordinary `uv` attribute to look it up, and may paint fixed-colour trim
 * (a rubber sole, a zip, a metal button) by giving vertices a colour alpha of 0
 * and naming the trim colour here. three.js only: the headless preview runs this.
 */
import * as THREE from "three";

import type { HumanRig } from "./humanRig";

export type GarmentDetail = {
  /** Image name without extension; needs a line in useHumanTextures.ts. */
  map: string;
  /** How strongly the normals bite. 1 = as authored. */
  relief?: number;
  /** How strongly the shade darkens and lightens. 1 = as authored. */
  shade?: number;
  /** sRGB hex of vertices whose colour alpha is 0. Left out, they are the garment's colour. */
  trim?: string;
  trimRoughness?: number;
};

type Uniform = { value: unknown };
export type PatchUniforms = Record<string, Uniform>;
type ShaderSource = { uniforms: Record<string, Uniform>; vertexShader: string; fragmentShader: string };
type Patch = { key: string; uniforms: PatchUniforms; edit: (shader: ShaderSource) => void };

/**
 * Teach a material one more thing, keeping what it already knows. Each patch is
 * added once and then switched by its uniforms: going back to a program that
 * was compiled before loses its uniforms.
 *
 * Edits run in the order added, each on the output of the last, so an edit must
 * leave the `#include` lines it anchors on in place.
 */
export function patchMaterial(material: THREE.Material, key: string, make: () => PatchUniforms, edit: Patch["edit"]): PatchUniforms {
  const patches = (material.userData.patches ??= []) as Patch[];
  const known = patches.find((p) => p.key === key);
  if (known) return known.uniforms;
  const uniforms = make();
  patches.push({ key, uniforms, edit });
  material.onBeforeCompile = (shader) => {
    for (const p of patches) {
      Object.assign(shader.uniforms, p.uniforms);
      p.edit(shader as unknown as ShaderSource);
    }
  };
  material.customProgramCacheKey = () => patches.map((p) => p.key).join("+");
  material.needsUpdate = true;
  return uniforms;
}

/** Reads a part's extras; anything malformed is no detail rather than a crash. */
export function parseDetail(raw: unknown): GarmentDetail | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.map !== "string" || !d.map) return null;
  const number = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
  return {
    map: d.map,
    relief: number(d.relief, 1),
    shade: number(d.shade, 1),
    trim: typeof d.trim === "string" ? d.trim : undefined,
    trimRoughness: number(d.trimRoughness, 0.5),
  };
}

export function detailFor(rig: HumanRig, part: string): GarmentDetail | null {
  return parseDetail(rig.partInfo.get(part)?.detail);
}

/** The detail images a set of worn parts needs. */
export function detailTextures(rig: HumanRig, worn: readonly string[]): string[] {
  return Array.from(new Set(worn.flatMap((name) => detailFor(rig, name)?.map ?? [])));
}

function editShader(shader: ShaderSource): void {
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\nvarying vec2 vDetailUv;")
    .replace("#include <begin_vertex>", "#include <begin_vertex>\nvDetailUv = vec2(uv.x, 1.0 - uv.y);");
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", `#include <common>
      varying vec2 vDetailUv;
      uniform sampler2D uDetail; uniform float uDetailOn; uniform float uRelief; uniform float uShade;
      uniform vec3 uTrim; uniform float uTrimOn; uniform float uTrimRough;
      vec3 detailTexel; float detailTrim;`)
    // After the colour and any photo are settled.
    .replace("#include <alphamap_fragment>", `
      detailTexel = uDetailOn > 0.5 ? texture2D(uDetail, vDetailUv).rgb : vec3(0.5, 0.5, 0.8);
      detailTrim = 0.0;
      #ifdef USE_COLOR_ALPHA
        detailTrim = uTrimOn * (1.0 - vColor.a);
        diffuseColor.a = opacity;
      #endif
      diffuseColor.rgb = mix(diffuseColor.rgb, uTrim, detailTrim);
      diffuseColor.rgb *= mix(1.0, detailTexel.b * detailTexel.b * 1.5625, uShade);
      #include <alphamap_fragment>`)
    .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
      roughnessFactor = mix(roughnessFactor, uTrimRough, detailTrim);`)
    // Tangents from the image's own slope across the screen, so mirrored and
    // rotated pattern pieces need nothing extra.
    .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>
      if (uDetailOn > 0.5) {
        vec3 dPx = dFdx(-vViewPosition), dPy = dFdy(-vViewPosition);
        vec2 dUx = dFdx(vDetailUv), dUy = dFdy(vDetailUv);
        vec3 perpX = cross(dPy, normal), perpY = cross(normal, dPx);
        vec3 tangent = perpX * dUx.x + perpY * dUy.x;
        vec3 upward = perpX * dUx.y + perpY * dUy.y;
        float longest = max(dot(tangent, tangent), dot(upward, upward));
        vec2 lean = (detailTexel.xy * 2.0 - 1.0) * uRelief;
        float stand = sqrt(max(1.0 - min(dot(lean, lean), 0.9), 0.1));
        if (longest > 0.0) {
          float unit = faceDirection / sqrt(longest);
          normal = normalize(tangent * (lean.x * unit) + upward * (lean.y * unit) + normal * stand);
        }
      }`);
}

function detailUniforms(material: THREE.Material): PatchUniforms {
  return patchMaterial(material, "selv-detail", () => ({
    uDetail: { value: null }, uDetailOn: { value: 0 }, uRelief: { value: 1 }, uShade: { value: 1 },
    uTrim: { value: new THREE.Color() }, uTrimOn: { value: 0 }, uTrimRough: { value: 0.5 },
  }), editShader);
}

/** Give every visible part that has a detail image that image, or its plain self while there is none. */
export function applyGarmentDetail(rig: HumanRig, textures?: ReadonlyMap<string, THREE.Texture>): void {
  for (const [name, mesh] of rig.parts) {
    if (!mesh.visible) continue;
    const detail = detailFor(rig, name);
    if (!detail) continue;
    const u = detailUniforms(mesh.material as THREE.Material);
    const map = textures?.get(detail.map);
    u.uDetail.value = map ?? null;
    u.uDetailOn.value = map ? 1 : 0;
    u.uRelief.value = detail.relief;
    u.uShade.value = map ? detail.shade : 0;
    u.uTrimOn.value = detail.trim ? 1 : 0;
    if (detail.trim) (u.uTrim.value as THREE.Color).set(detail.trim);
    u.uTrimRough.value = detail.trimRoughness;
  }
}
