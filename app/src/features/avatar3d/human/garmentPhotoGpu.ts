/**
 * garmentPhotoGpu — the renderer half of garmentPhoto: read a photo's pixels,
 * and draw a garment with it.
 *
 * On a phone the decoded photo lives in native memory and JS never sees it
 * (see garmentTexture.ts). The GPU does, so the photo is drawn into a small
 * off-screen target and read back. The same path runs on web.
 */
import * as THREE from "three";

import { analyzePhoto, fitPhotoToMesh, openFrontDistance, type PhotoAnalysis, type PhotoPlan } from "./garmentPhoto";
import { patchMaterial } from "./garmentDetail";
import { openSwing, parseFronts } from "./garmentOpen";
import type { HumanRig } from "./humanRig";

const SIZE = 96;

const analyses = new WeakMap<THREE.Texture, PhotoAnalysis | null>();

/** Null if this GPU cannot read back; callers then keep the named colour. */
export function readPhoto(gl: THREE.WebGLRenderer, texture: THREE.Texture, aspect: number): PhotoAnalysis | null {
  const known = analyses.get(texture);
  if (known !== undefined) return known;

  const target = new THREE.WebGLRenderTarget(SIZE, SIZE, { depthBuffer: false });
  const material = new THREE.ShaderMaterial({
    uniforms: { map: { value: texture } },
    vertexShader: "varying vec2 vP; void main() { vP = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    // Sixteen taps per output pixel: one tap of a 2000px photo is noise. The
    // texture samples as linear light, so encode to sRGB for 8-bit storage.
    fragmentShader: `
      uniform sampler2D map; varying vec2 vP;
      void main() {
        vec4 sum = vec4(0.0);
        for (int i = 0; i < 4; i++) for (int j = 0; j < 4; j++) {
          vec4 c = texture2D(map, vP + (vec2(float(i), float(j)) - 1.5) / ${(SIZE * 4).toFixed(1)});
          sum += vec4(c.rgb * c.a, c.a);
        }
        vec3 rgb = sum.rgb / max(sum.a, 0.0001);
        rgb = mix(rgb * 12.92, 1.055 * pow(max(rgb, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, rgb));
        gl_FragColor = vec4(rgb, sum.a / 16.0);
      }`,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
    toneMapped: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(quad);
  const previous = gl.getRenderTarget();
  let result: PhotoAnalysis | null = null;
  try {
    const raw = new Uint8Array(SIZE * SIZE * 4);
    gl.setRenderTarget(target);
    gl.render(scene, new THREE.Camera());
    gl.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, raw);
    // GL reads bottom row first.
    const upright = new Uint8Array(raw.length);
    for (let y = 0; y < SIZE; y++) upright.set(raw.subarray(y * SIZE * 4, (y + 1) * SIZE * 4), (SIZE - 1 - y) * SIZE * 4);
    // A target nothing was drawn to reads back as all zeroes; a real photo,
    // cutout or not, never does.
    if (upright.some((v) => v !== 0)) result = analyzePhoto(upright, SIZE, aspect);
  } catch (error) {
    console.warn("[garmentPhoto] could not read the photo back:", error);
  } finally {
    gl.setRenderTarget(previous);
    target.dispose();
    material.dispose();
    quad.geometry.dispose();
  }
  analyses.set(texture, result);
  return result;
}

type PhotoUniforms = {
  uPhoto: { value: THREE.Texture | null };
  uSleeve: { value: THREE.Color };
  uPatch: { value: THREE.Vector4 };
  uAllOver: { value: number };
  /** 0 = plain colour. */
  uOn: { value: number };
  /** 1 = cut the front open. */
  uOpen: { value: number };
};

const KEY = "selv-garment-photo";

/**
 * Teach a garment's own material to draw its photo. Done once per material and
 * then switched with `uOn`: toggling between two programs instead loses these
 * uniforms, because three only collects them the first time a program compiles.
 */
function photoUniforms(material: THREE.MeshStandardMaterial): PhotoUniforms {
  const existing = material.userData.photo as PhotoUniforms | undefined;
  if (existing) return existing;
  const uniforms: PhotoUniforms = {
    uPhoto: { value: null },
    uSleeve: { value: new THREE.Color() },
    uPatch: { value: new THREE.Vector4(0, 0, 1, 1) },
    uAllOver: { value: 0 },
    uOn: { value: 0 },
    uOpen: { value: 0 },
  };
  material.userData.photo = uniforms;
  patchMaterial(material, KEY, () => uniforms, (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>
        attribute vec2 aPhotoUv; attribute vec2 aSleeveUv; attribute vec3 aPhotoMix; attribute float aOpen; attribute vec3 aSwing; uniform float uOpen; varying float vOpen;
        varying vec2 vPhotoUv; varying vec2 vSleeveUv; varying vec3 vPhotoMix;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vPhotoUv = aPhotoUv; vSleeveUv = aSleeveUv; vPhotoMix = aPhotoMix; vOpen = aOpen; transformed += aSwing * uOpen;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform sampler2D uPhoto; uniform vec3 uSleeve; uniform vec4 uPatch; uniform float uAllOver; uniform float uOn; uniform float uOpen; varying float vOpen;
        varying vec2 vPhotoUv; varying vec2 vSleeveUv; varying vec3 vPhotoMix;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        if (uOpen > 0.5 && vOpen < 0.0) discard;
        if (uOn > 0.5) {
          vec4 panel = texture2D(uPhoto, vPhotoUv);
          // Fold sleeve coordinates back and forth inside the sampled patch.
          vec2 fold = abs(mod((vSleeveUv - uPatch.xy) / (uPatch.zw - uPatch.xy), 2.0) - 1.0);
          vec4 cloth = texture2D(uPhoto, mix(uPatch.zw, uPatch.xy, fold));
          // A chest graphic belongs on the front only; a print goes all round.
          float show = mix(uAllOver, 1.0, smoothstep(0.42, 0.58, vPhotoMix.y));
          vec3 trunk = mix(diffuseColor.rgb, panel.rgb, panel.a * show * smoothstep(0.5, 1.0, vPhotoMix.z));
          vec3 arms = mix(uSleeve, cloth.rgb, cloth.a * uAllOver);
          diffuseColor.rgb = mix(trunk, arms, smoothstep(0.4, 0.6, vPhotoMix.x));
        }`);
  });
  return uniforms;
}

/** Whether a garment is showing its own photo just now. */
export function wearsPhoto(material: THREE.Material): boolean {
  return ((material.userData.photo as PhotoUniforms | undefined)?.uOn.value ?? 0) > 0.5;
}

export function clearGarmentPhoto(mesh: THREE.Mesh): void {
  const material = mesh.material as THREE.MeshStandardMaterial;
  const uniforms = material.userData.photo as PhotoUniforms | undefined;
  if (!uniforms) return;
  uniforms.uPhoto.value = null;
  uniforms.uOn.value = 0;
}

/** An open coat's shadow has the gap in it too. */
function openShadow(rig: HumanRig, mesh: THREE.Mesh, uOpen: PhotoUniforms["uOpen"]): void {
  if (mesh.customDepthMaterial) return;
  const depth = rig.own(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));
  depth.onBeforeCompile = (shader) => {
    shader.uniforms.uOpen = uOpen;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aOpen; attribute vec3 aSwing; uniform float uOpen; varying float vOpen;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvOpen = aOpen; transformed += aSwing * uOpen;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uOpen; varying float vOpen;")
      .replace("#include <map_fragment>", "if (uOpen > 0.5 && vOpen < 0.0) discard;\n#include <map_fragment>");
  };
  depth.customProgramCacheKey = () => "selv-open-shadow";
  mesh.customDepthMaterial = depth;
}

/** Hang a garment open at the front, or close it again. */
export function setGarmentOpen(rig: HumanRig, part: string, open: boolean): void {
  const mesh = rig.parts.get(part);
  if (!mesh) return;
  const material = mesh.material as THREE.MeshStandardMaterial;
  if (!open && !material.userData.photo) return;
  const rest = open && !mesh.geometry.getAttribute("aOpen") ? rig.garmentRest(part) : null;
  if (rest) {
    // Two fronts swing apart; a garment cut in one piece has its middle left out.
    const fronts = parseFronts(rig.partInfo.get(part)?.fronts);
    const cut = fronts ? new Float32Array(rest.positions.length / 3).fill(1) : openFrontDistance(rest);
    mesh.geometry.setAttribute("aOpen", new THREE.BufferAttribute(cut, 1));
    if (fronts) mesh.geometry.setAttribute("aSwing", new THREE.BufferAttribute(openSwing(rest, fronts), 3));
  }
  const { uOpen } = photoUniforms(material);
  openShadow(rig, mesh as THREE.Mesh, uOpen);
  uOpen.value = open && mesh.geometry.getAttribute("aOpen") ? 1 : 0;
}

/** Returns false, leaving the garment plain, if the part cannot be fitted. */
export function applyGarmentPhoto(
  rig: HumanRig,
  part: string,
  texture: THREE.Texture,
  analysis: PhotoAnalysis,
  plan: PhotoPlan
): boolean {
  const mesh = rig.parts.get(part);
  const rest = rig.garmentRest(part);
  if (!mesh || !rest) return false;
  const material = mesh.material as THREE.MeshStandardMaterial;
  const uniforms = photoUniforms(material);
  if (uniforms.uPhoto.value !== texture) {
    const fit = fitPhotoToMesh(plan, rest);
    mesh.geometry.setAttribute("aPhotoUv", new THREE.BufferAttribute(fit.body, 2));
    mesh.geometry.setAttribute("aSleeveUv", new THREE.BufferAttribute(fit.sleeve, 2));
    mesh.geometry.setAttribute("aPhotoMix", new THREE.BufferAttribute(fit.mix, 3));
    uniforms.uPatch.value.set(...fit.patch);
    uniforms.uPhoto.value = texture;
  }
  uniforms.uSleeve.value.set(analysis.sleeveColor);
  uniforms.uAllOver.value = analysis.allOver ? 1 : 0;
  uniforms.uOn.value = 1;
  return true;
}
