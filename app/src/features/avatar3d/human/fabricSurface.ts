/**
 * fabricSurface - draws a garment as cloth: the weave, the creases, the
 * unevenness of the dye, the fuzz that catches light at the edge, and the
 * pale thighs of a worn pair of jeans.
 *
 * The weave does not use the garment's UVs, which are different for every mesh
 * and stretched on most. It is laid on in centimetres from the front, the side
 * and above (and along the arm, on a sleeve), using the garment's own shape
 * before it is posed. So a stitch is the same size on every garment and every
 * body, and stays put when the arm moves.
 *
 * Layers over whatever the material already does. The garment's colour, photo
 * and folds come first; this multiplies the colour and tilts the normal they
 * left. Uses two texture units. three.js only: the headless preview runs this.
 */
import * as THREE from "three";

import { chooseFabric, type FabricChoice } from "./fabricChoice";
import { FABRIC_LIBRARY, RUMPLE_MAP, fabricTextures } from "./fabricLibrary";
import { detailFor, patchMaterial, type PatchUniforms } from "./garmentDetail";
import { wearsPhoto } from "./garmentPhotoGpu";
import type { HumanLook, WornGarment } from "./humanLook";
import type { HumanRig } from "./humanRig";
import type { HumanTextures } from "./humanSurface";

const BASE_CHOICE: FabricChoice = { fabric: "stretch", wear: 0 };
const JEANS_CUT = new Set(["jeans", "trousers", "shorts", "leggings"]);

/** The images the clothes in a look need. */
export function wornFabricTextures(look: HumanLook): string[] {
  const fabrics = look.garments.map((g) => chooseFabric(g).fabric);
  if (look.worn.some((name) => name.startsWith("G_base"))) fabrics.push(BASE_CHOICE.fabric);
  return fabricTextures(fabrics);
}

type Vec3 = [number, number, number];
export type LegJoints = { hip: Vec3; knee: Vec3; ankle: Vec3 };

const bump = (d: number, width: number) => Math.exp(-(d * d) / (width * width));

/**
 * Where jeans go pale: down the front of the thigh, over the knee, across the
 * seat. 0..1 per vertex. `leg` is the wearer's +x leg; the other mirrors it.
 */
export function denimWearAt(p: Vec3, leg: LegJoints): number {
  const { hip, knee, ankle } = leg;
  const [a, b] = p[1] > knee[1] ? [hip, knee] : [knee, ankle];
  const t = Math.min(1, Math.max(0, (a[1] - p[1]) / Math.max(a[1] - b[1], 1e-3)));
  const x = Math.abs(p[0]) - Math.abs(a[0] + (b[0] - a[0]) * t);
  const z = p[2] - (a[2] + (b[2] - a[2]) * t);
  const ahead = Math.min(1, Math.max(0, z / 0.06));
  const behind = Math.min(1, Math.max(0, -z / 0.07));
  const thigh = knee[1] + (hip[1] - knee[1]) * 0.6;
  return Math.max(
    ahead * bump(x, 0.065) * bump(p[1] - thigh, 0.21),
    0.75 * ahead * bump(x, 0.06) * bump(p[1] - knee[1], 0.13),
    0.65 * behind * bump(Math.abs(p[0]) - 0.085, 0.06) * bump(p[1] - hip[1], 0.09)
  );
}

type FabricUniforms = PatchUniforms & {
  uWeave: { value: THREE.Texture | null };
  uRumple: { value: THREE.Texture | null };
  /** Which of the two images have arrived. */
  uHas: { value: THREE.Vector2 };
  /** Repeats per metre of weave and creases, then how steep each is. */
  uLay: { value: THREE.Vector4 };
  /** Light and dark of the weave, dye blotches, specular strength, denim wear. */
  uDye: { value: THREE.Vector4 };
  /** Sheen strength and falloff. */
  uFuzz: { value: THREE.Vector2 };
  /** Cosine and sine that turn the +x arm to hang straight down, and the shoulder it turns about. */
  uArm: { value: THREE.Vector4 };
  uWeft: { value: THREE.Color };
  /** 1 = the undyed cross threads show. */
  uDenim: { value: number };
};

const HEADER = `
uniform sampler2D uWeave; uniform sampler2D uRumple; uniform vec2 uHas; uniform vec4 uLay; uniform vec4 uDye;
uniform vec2 uFuzz; uniform vec4 uArm; uniform vec3 uWeft; uniform float uDenim;
varying vec3 vCut; varying vec3 vCutN; varying vec2 vGrain;
vec3 clothDx, clothDy, clothTilt, creaseTilt;
float clothLight, clothBlotch;

// One side's worth of cloth: adds its slope, as a direction in the garment's own space.
void layCloth(vec2 at, vec2 dx, vec2 dy, vec3 right, vec3 up, float w) {
  if (uHas.x > 0.5) {
    vec3 s = textureGrad(uWeave, at * uLay.x, dx * uLay.x, dy * uLay.x).rgb;
    clothTilt += w * ((s.r - 0.502) * right - (s.g - 0.502) * up);
    clothLight += w * (s.b - 0.502) * 2.0;
  }
  if (uHas.y > 0.5) {
    vec3 s = textureGrad(uRumple, at * uLay.y + 0.37, dx * uLay.y, dy * uLay.y).rgb;
    // The same creases, larger and turned, so no patch is seen twice.
    vec2 turned = vec2(at.y, -at.x) * uLay.y * 0.43 + 0.11;
    vec3 l = textureGrad(uRumple, turned, vec2(dx.y, -dx.x) * uLay.y * 0.43, vec2(dy.y, -dy.x) * uLay.y * 0.43).rgb;
    creaseTilt += w * ((s.r - 0.502) * right - (s.g - 0.502) * up) * (0.4 + 1.2 * l.b);
    creaseTilt += w * ((l.r - 0.502) * up + (l.g - 0.502) * right) * 0.6;
    clothBlotch += w * (s.b + l.b - 1.004);
  }
}

void layAll() {
  clothTilt = creaseTilt = vec3(0.0); clothLight = clothBlotch = 0.0;
  vec3 p = vCut, n = normalize(vCutN), dx = clothDx, dy = clothDy;
  float side = p.x < 0.0 ? -1.0 : 1.0;
  bool sleeve = vGrain.x > 0.5;
  mat2 turn = mat2(uArm.x, uArm.y * side, -uArm.y * side, uArm.x);
  if (sleeve) {
    p.xy = turn * (p.xy - vec2(uArm.z * side, uArm.w));
    n.xy = turn * n.xy; dx.xy = turn * dx.xy; dy.xy = turn * dy.xy;
  }
  vec3 w = abs(n);
  // From above only where cloth really lies flat, or a shoulder shows the join.
  w.y *= 0.8;
  w = pow(w, vec3(10.0));
  w /= w.x + w.y + w.z;
  if (w.z > 0.02) layCloth(p.xy, dx.xy, dy.xy, vec3(1, 0, 0), vec3(0, 1, 0), w.z);
  if (w.x > 0.02) layCloth(p.zy, dx.zy, dy.zy, vec3(0, 0, 1), vec3(0, 1, 0), w.x);
  if (w.y > 0.02) layCloth(p.xz, dx.xz, dy.xz, vec3(1, 0, 0), vec3(0, 0, 1), w.y);
  clothTilt *= 8.0 * uLay.z;
  creaseTilt *= 8.0 * uLay.w;
}`;

const DYE = `
{
  clothDx = dFdx(vCut); clothDy = dFdy(vCut);
  layAll();
  float cloth = 1.0;
  #ifdef USE_COLOR_ALPHA
    cloth = vColor.a; // Soles, zips and buttons are not cloth.
  #endif
  clothTilt *= cloth; creaseTilt *= cloth; clothLight *= cloth; clothBlotch *= cloth;
  if (uDenim > 0.5 && cloth > 0.5) {
    // Indigo sits on the surface: it rubs off where cloth is rubbed, and never reached the cross threads.
    float pale = clamp(uDye.w * (vGrain.y * (0.92 + 0.35 * clothBlotch) + 0.1), 0.0, 0.8);
    float thread = smoothstep(0.12, 0.75, clothLight) * (0.30 + 0.3 * pale);
    // Black and dark dyes fade towards themselves; a pale cloth has no paler thread to show.
    float depth = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    vec3 under = mix(max(uWeft, diffuseColor.rgb), diffuseColor.rgb, smoothstep(0.35, 0.7, depth));
    under *= mix(vec3(1.0), diffuseColor.rgb / max(max(diffuseColor.r, diffuseColor.g), max(diffuseColor.b, 0.01)), 0.3);
    under = max(under, diffuseColor.rgb);
    under = mix(diffuseColor.rgb, under, 0.45 + 0.55 * smoothstep(0.01, 0.09, depth));
    diffuseColor.rgb = mix(diffuseColor.rgb * 0.94, under, clamp(pale * 0.5 + thread, 0.0, 0.85));
  }
  diffuseColor.rgb *= max(0.0, 1.0 + uDye.x * clothLight) * (1.0 + uDye.y * clothBlotch);
}
`;

const RELIEF = `
{
  vec3 tilt = clothTilt + creaseTilt;
  vec2 slope = vec2(dot(tilt, clothDx), dot(tilt, clothDy));
  vec3 px = dFdx(-vViewPosition), py = dFdy(-vViewPosition);
  vec3 r1 = cross(py, normal), r2 = cross(normal, px);
  float det = dot(px, r1) * faceDirection;
  normal = normalize(abs(det) * normal - sign(det) * (slope.x * r1 + slope.y * r2));
}
`;

const FUZZ = `
{
  // Loose fibres stand up off the cloth and light it from behind at the edge.
  float graze = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), uFuzz.y);
  vec3 lit = (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse) / max(diffuseColor.rgb, vec3(0.02));
  reflectedLight.indirectDiffuse += lit * mix(diffuseColor.rgb, vec3(0.35), 0.22) * uFuzz.x * graze;
}
`;

/** Add cloth to a material. Once; afterwards only uniforms change. */
function fabricUniforms(material: THREE.MeshStandardMaterial): FabricUniforms {
  const make = (): FabricUniforms => ({
    uWeave: { value: null }, uRumple: { value: null }, uHas: { value: new THREE.Vector2() },
    uLay: { value: new THREE.Vector4(1, 1, 0, 0) }, uDye: { value: new THREE.Vector4(0, 0, 1, 0) },
    uFuzz: { value: new THREE.Vector2(0, 3) }, uArm: { value: new THREE.Vector4(1, 0, 0, 0) },
    uWeft: { value: new THREE.Color() }, uDenim: { value: 0 },
  });
  return patchMaterial(material, "selv-fabric", make, (shader) => {
    const after = (source: string, chunk: string, glsl: string) => source.replace(`#include <${chunk}>`, (line) => `${line}\n${glsl}`);
    let v = shader.vertexShader;
    v = after(v, "common", "attribute vec2 aGrain; varying vec3 vCut; varying vec3 vCutN; varying vec2 vGrain;");
    v = after(v, "begin_vertex", "vCut = position; vCutN = normal; vGrain = aGrain;");
    shader.vertexShader = v;
    let f = shader.fragmentShader;
    f = after(f, "common", HEADER);
    // Once colour, photo and folds have all been settled.
    f = after(f, "alphahash_fragment", DYE);
    f = after(f, "normal_fragment_maps", RELIEF);
    f = after(f, "lights_physical_fragment", "material.specularColor *= mix(uDye.z, 1.0, metalnessFactor);");
    f = after(f, "lights_fragment_end", FUZZ);
    shader.fragmentShader = f;
  }) as FabricUniforms;
}

/** Per vertex: how much it is sleeve, and how much jeans wear there. */
function grainOf(rig: HumanRig, part: string, mesh: THREE.Mesh, legs: boolean): void {
  if (mesh.geometry.getAttribute("aGrain")) return;
  const rest = rig.garmentRest(part);
  if (!rest) return;
  const joint = (bone: string): Vec3 => rig.restJoint(`${bone}_l`);
  const leg: LegJoints = { hip: joint("thigh"), knee: joint("calf"), ankle: joint("foot") };
  const count = rest.arm.length;
  const grain = new Float32Array(count * 2);
  const p = rest.positions;
  for (let i = 0; i < count; i++) {
    grain[i * 2] = rest.arm[i];
    if (legs) grain[i * 2 + 1] = denimWearAt([p[i * 3], p[i * 3 + 1], p[i * 3 + 2]], leg);
  }
  mesh.geometry.setAttribute("aGrain", new THREE.BufferAttribute(grain, 2));
}

function lay(rig: HumanRig, part: string, mesh: THREE.Mesh, choice: FabricChoice, legs: boolean, textures?: HumanTextures): void {
  const f = FABRIC_LIBRARY[choice.fabric];
  const material = mesh.material as THREE.MeshStandardMaterial;
  grainOf(rig, part, mesh, legs);
  const u = fabricUniforms(material);
  const photo = wearsPhoto(material);
  // Shoes are held in shape by the foot, and a modelled garment brings its own folds.
  const stiff = rig.partInfo.get(part)?.slot === "shoes";
  const detail = detailFor(rig, part);
  const folded = !!detail && !!textures?.get(detail.map);
  const weave = (f.map && textures?.get(f.map)) || null;
  const rumple = textures?.get(RUMPLE_MAP) ?? null;
  u.uWeave.value = weave;
  u.uRumple.value = rumple;
  u.uHas.value.set(weave ? 1 : 0, rumple ? 1 : 0);
  u.uLay.value.set(1 / f.tile, 1 / f.rumpleTile, f.relief, f.rumple * (folded || stiff ? 0.28 : 1));
  // A photo already shows its cloth's lights and darks, and its fade.
  u.uDye.value.set(f.light * (photo ? 0.4 : 1), photo ? 0 : f.blotch, f.specular, choice.wear);
  u.uFuzz.value.set(f.sheen, 1 + 3 * (1 - f.sheenRoughness));
  u.uDenim.value = f.weft && !photo ? 1 : 0;
  if (f.weft) u.uWeft.value.set(f.weft);
  const shoulder = rig.restJoint("upperarm_l"), hand = rig.restJoint("hand_l");
  const out = Math.abs(hand[0] - shoulder[0]), down = shoulder[1] - hand[1];
  const length = Math.hypot(out, down) || 1;
  u.uArm.value.set(down / length, -out / length, Math.abs(shoulder[0]), shoulder[1]);
  material.roughness = f.roughness;
  material.metalness = f.metalness ?? 0;
}

/** Make one garment out of what its name says it is made of. */
export function applyFabric(rig: HumanRig, garment: WornGarment, textures?: HumanTextures): void {
  const mesh = rig.parts.get(garment.part);
  if (mesh) lay(rig, garment.part, mesh, chooseFabric(garment), JEANS_CUT.has(garment.template), textures);
}

export function applyBaseFabric(rig: HumanRig, worn: readonly string[], textures?: HumanTextures): void {
  for (const part of worn) {
    const mesh = part.startsWith("G_base") ? rig.parts.get(part) : undefined;
    if (mesh) lay(rig, part, mesh, BASE_CHOICE, false, textures);
  }
}
