/**
 * HumanRig — drives the Selv human avatar loaded from `assets/avatar/selv-human.glb`.
 *
 * The GLB (built by `tools/avatar-build`) is a normal glTF file: a skinned
 * body with named morph targets, a skeleton, and a set of separate meshes for
 * eyes, hair and garments. Any viewer can open it. What this class adds is the
 * part glTF has no vocabulary for:
 *
 * 1. **Shape is applied on the CPU, once per change, not per frame on the GPU.**
 *    Body shape changes when the user edits their character — a few times a
 *    session — so paying for morph blending in the vertex shader on every frame
 *    of a phone GPU buys nothing. Baking also gives exact recomputed normals
 *    and means the renderer never needs morph-target texture support, which
 *    has not been proven on expo-gl.
 *
 * 2. **Hair and garments carry no morph targets at all.** Each of their
 *    vertices is bound to a triangle of the body (or of MakeHuman's clothing
 *    helper surfaces, which ride along in a hidden "Guide" mesh) with
 *    barycentric weights plus an offset in that triangle's local frame — the
 *    same idea as MakeHuman's own clothes proxies. After the body is reshaped
 *    the bound meshes are rebuilt from it, so a garment follows *every*
 *    combination of sliders exactly, and adding a garment to the asset costs
 *    its triangles and nothing else.
 *
 * 3. **The skeleton is re-seated to the new shape.** Joints are centroids of
 *    body vertices, so a taller body has longer bones. The build exports how
 *    far each joint moves per target; we move the bones and recompute the
 *    inverse bind matrices so posing a reshaped body rotates about the right
 *    pivots.
 *
 * This file is framework-free on purpose (three.js only, no React, no Expo):
 * the build's headless preview renderer bundles it unchanged, so what gets
 * looked at during asset work is the code that ships.
 */
import * as THREE from "three";

import { drapeOverShoes, stiffen, tuckIntoBoots } from "./shoeFit";
import { BAG_SIZE, layHairOver, liftOverCloth, pressUnderCrown, type Crown, type FitGroup, type Layer } from "./accessoryFit";
import { calmSleeves, bucketSkin, clearSkin, closeSeams, findSkin, skinLayer, skinMesh, type SkinContact, type Seams, type SkinCut, type SkinMesh } from "./clothFit";

import { STANCE_POSE } from "./humanPose";
import { clearLegs, evenOut, hangStraight } from "./skirtFit";
import type { GarmentRest } from "./garmentPhoto";
import { patchLinks, relaxPatch, type Patch } from "./relaxPatch";

export type TargetInfo = {
  /** Change in each body measurement at weight 1.0, in metres / BMI points. */
  metrics: { stature: number; bmi: number; chest: number; waist: number; hip: number };
  /** Flat [x, y, z] per joint: how far each joint moves at weight 1.0. */
  joints: number[];
};

export type PartInfo = {
  name: string;
  kind: string;
  follow: "direct" | "surface";
  visible: boolean;
  verts: number;
  tris: number;
  [key: string]: unknown;
};

export type HumanManifest = {
  formatVersion: number;
  joints: string[];
  metrics: { stature: number; bmi: number; chest: number; waist: number; hip: number };
  targets: Record<string, TargetInfo>;
  parts: PartInfo[];
};

export type ShapeWeights = Record<string, number>;
export type Pose = Record<string, [number, number, number]>;

type DirectPart = { mesh: THREE.Mesh; mhid: Uint32Array };
type SurfacePart = {
  mesh: THREE.Mesh;
  /** 3 basis vertex ids per vertex. */
  ids: Uint32Array;
  /** 3 barycentric weights per vertex. */
  bary: Float32Array;
  /** Offset from the bound point, in the bound triangle's local frame. */
  local: Float32Array;
  /** The loader's own positions: the garment on the neutral, unposed body. */
  rest: THREE.BufferAttribute;
  weld: Int32Array | null;
  /**
   * Keep the offset in world axes instead of rotating it with the triangle.
   * Right for anything that stands well off the surface (hair): a far vertex
   * rotated by a small triangle's tilt swings a long way.
   */
  worldOffset: boolean;
  /** Moved from where the body alone puts it, to fit what else is worn. */
  fitted?: boolean;
  /** Vertices bound to one point (accessories only), found on first fit. */
  groups?: number[][];
  /** Neighbours, for the part of a garment that is evened out (relaxPatch.ts). */
  patch?: Patch;
  /** Triangles as built, before any were dropped for being covered. */
  index0: ArrayLike<number>;
  /** Which garments the dropped triangles are under. */
  coveredKey?: string;
  /** Clothes only: the skin each vertex lies over. */
  contact?: SkinContact;
  /** Clothes only: where its pattern pieces meet, if the build cut it into any. */
  seams?: Seams | null;
  /** 1 where the vertex is on a sleeve (cloth only), found on first fit. */
  sleeve?: Uint8Array;
  /** Shape changed while this part was hidden; rebuild when it is shown. */
  stale: boolean;
};
type SparseTarget = { index: Uint32Array; delta: Float32Array };

/** Finds the manifest the build embeds in the glTF scene's extras. */
export function findHumanManifest(root: THREE.Object3D): HumanManifest | null {
  let found: HumanManifest | null = null;
  root.traverse((o) => {
    const m = (o.userData as { selv?: HumanManifest } | undefined)?.selv;
    if (!found && m && typeof m === "object" && m.targets && m.joints) found = m;
  });
  return found;
}

function attributeAsUint(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, width: number): Uint32Array {
  const out = new Uint32Array(attr.count * width);
  for (let i = 0; i < attr.count; i++) {
    out[i * width] = Math.round(attr.getX(i));
    if (width > 1) out[i * width + 1] = Math.round(attr.getY(i));
    if (width > 2) out[i * width + 2] = Math.round(attr.getZ(i));
  }
  return out;
}

/**
 * Writes the triangle's orthonormal frame (e1, e2, n) for corners a, b, c of
 * `p` into `f` (9 floats). A degenerate triangle yields a zero frame, which
 * makes the offset vanish rather than explode.
 */
function triangleFrame(p: Float32Array, a: number, b: number, c: number, f: Float32Array): void {
  const ax = p[a], ay = p[a + 1], az = p[a + 2];
  let e1x = p[b] - ax, e1y = p[b + 1] - ay, e1z = p[b + 2] - az;
  const e2x0 = p[c] - ax, e2y0 = p[c + 1] - ay, e2z0 = p[c + 2] - az;
  let nx = e1y * e2z0 - e1z * e2y0;
  let ny = e1z * e2x0 - e1x * e2z0;
  let nz = e1x * e2y0 - e1y * e2x0;
  const l1 = Math.hypot(e1x, e1y, e1z);
  const ln = Math.hypot(nx, ny, nz);
  if (l1 < 1e-12 || ln < 1e-12) {
    f.fill(0);
    return;
  }
  e1x /= l1; e1y /= l1; e1z /= l1;
  nx /= ln; ny /= ln; nz /= ln;
  f[0] = e1x; f[1] = e1y; f[2] = e1z;
  f[3] = ny * e1z - nz * e1y; f[4] = nz * e1x - nx * e1z; f[5] = nx * e1y - ny * e1x;
  f[6] = nx; f[7] = ny; f[8] = nz;
}

/**
 * Area-weighted vertex normals. Vertices that share a `weld` id share one
 * normal, so a UV seam (where one surface point is two vertices) does not show
 * up as a lighting seam.
 */
export function recomputeNormals(geometry: THREE.BufferGeometry, weld: ArrayLike<number> | null, whole?: ArrayLike<number> | null): void {
  const pos = geometry.getAttribute("position") as THREE.BufferAttribute;
  const p = pos.array as Float32Array;
  // What is covered is left out of the index, but may be uncovered without a refit.
  const idx = whole?.length ? whole : geometry.getIndex()?.array;
  if (!idx) return;
  const n = pos.count;
  let groups = n;
  if (weld) {
    groups = 0;
    for (let i = 0; i < n; i++) if (weld[i] + 1 > groups) groups = weld[i] + 1;
  }
  const acc = new Float32Array(groups * 3);
  for (let t = 0; t < idx.length; t += 3) {
    const i0 = idx[t], i1 = idx[t + 1], i2 = idx[t + 2];
    const a = i0 * 3, b = i1 * 3, c = i2 * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const g0 = (weld ? weld[i0] : i0) * 3, g1 = (weld ? weld[i1] : i1) * 3, g2 = (weld ? weld[i2] : i2) * 3;
    acc[g0] += nx; acc[g0 + 1] += ny; acc[g0 + 2] += nz;
    acc[g1] += nx; acc[g1 + 1] += ny; acc[g1 + 2] += nz;
    acc[g2] += nx; acc[g2 + 1] += ny; acc[g2 + 2] += nz;
  }
  let normal = geometry.getAttribute("normal") as THREE.BufferAttribute | undefined;
  if (!normal || normal.count !== n) {
    normal = new THREE.BufferAttribute(new Float32Array(n * 3), 3);
    geometry.setAttribute("normal", normal);
  }
  const out = normal.array as Float32Array;
  for (let i = 0; i < n; i++) {
    const g = (weld ? weld[i] : i) * 3;
    const x = acc[g], y = acc[g + 1], z = acc[g + 2];
    const l = Math.hypot(x, y, z) || 1;
    out[i * 3] = x / l; out[i * 3 + 1] = y / l; out[i * 3 + 2] = z / l;
  }
  normal.needsUpdate = true;
}

/** How far out each kind of accessory lies; see `fit` in tools/avatar-build. */
const FIT_ORDER = ["inner", "open", "all"];

/** Half the width an open coat shows at the front, at its widest. */
const OPEN_HALF = 0.08;

const pick = (from: Float32Array, vertices: readonly number[]): Float32Array => {
  const out = new Float32Array(vertices.length * 3);
  vertices.forEach((v, i) => { out[i * 3] = from[v * 3]; out[i * 3 + 1] = from[v * 3 + 1]; out[i * 3 + 2] = from[v * 3 + 2]; });
  return out;
};

const ARM_BONE = /^(upperarm|lowerarm|hand|thumb|index|middle|ring|pinky)/;

/** Part kinds a wearer chooses between; everything else is always on. */
export const OPTIONAL_KINDS = ["hair", "brows", "beard", "garment", "base", "accessory"] as const;

/**
 * Parts whose normals the runtime rebuilds ship without any, and glTF loaders
 * answer a mesh with no normals by switching its material to flat shading.
 * Undo that, per material, once.
 */
function smoothShade(mesh: THREE.Mesh): void {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) {
    const std = m as THREE.MeshStandardMaterial;
    if (std.flatShading) {
      std.flatShading = false;
      std.needsUpdate = true;
    }
  }
}

export class HumanRig {
  readonly root: THREE.Object3D;
  readonly manifest: HumanManifest;
  /** Every renderable part by node name. */
  readonly parts = new Map<string, THREE.Mesh>();
  readonly partInfo = new Map<string, PartInfo>();

  /** Worn parts that hang open at the front, so what they cover still shows. */
  openParts: ReadonlySet<string> = new Set();

  private readonly basis0: Float32Array;
  private readonly basis: Float32Array;
  private readonly targets = new Map<string, SparseTarget>();
  private readonly direct: DirectPart[] = [];
  private readonly surface = new Map<string, SurfacePart>();
  private readonly bones: THREE.Bone[] = [];
  private readonly boneParent: number[] = [];
  private readonly joints0: Float32Array;
  private readonly skeletons: THREE.Skeleton[] = [];
  private readonly frame = new Float32Array(9);
  private weights: ShapeWeights = {};
  private bodyMesh: THREE.Mesh | null = null;
  private bodyMhid: Uint32Array | null = null;
  private bodyIndex0: ArrayLike<number> | null = null;
  private maskKey = "";
  private readonly ownedMaterials = new Set<THREE.Material>();
  /** Geometries this instance copied and therefore must free. */
  private readonly ownedGeometries = new Set<THREE.BufferGeometry>();

  /**
   * @param root A glTF scene this rig may mutate. Clone the loader's cached
   *             scene first (`SkeletonUtils.clone`) — geometry is deep-copied
   *             here, but the scene graph is taken as given.
   */
  constructor(root: THREE.Object3D) {
    const manifest = findHumanManifest(root);
    if (!manifest) {
      throw new Error("HumanRig: this glTF has no Selv manifest (scene.extras.selv). Is it selv-human.glb?");
    }
    this.root = root;
    this.manifest = manifest;
    for (const info of manifest.parts) this.partInfo.set(info.name, info);

    const meshes: THREE.Mesh[] = [];
    root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh);
    });

    let basisSize = 0;
    for (const mesh of meshes) {
      const mhidAttr = mesh.geometry.getAttribute("_mhid") as THREE.BufferAttribute | undefined;
      if (mhidAttr) {
        // Own the geometry: this instance rewrites positions and normals.
        // (Bound parts are copied later, on first show - an avatar wears one
        // hairstyle and a few garments, not all of them.)
        mesh.geometry = mesh.geometry.clone();
        this.ownedGeometries.add(mesh.geometry);
        const mhid = attributeAsUint(mhidAttr, 1);
        for (let i = 0; i < mhid.length; i++) if (mhid[i] + 1 > basisSize) basisSize = mhid[i] + 1;
        this.direct.push({ mesh, mhid });
      }
      this.parts.set(mesh.name, mesh);
      const info = this.partInfo.get(mesh.name);
      if (info && info.visible === false) mesh.visible = false;
      if (mesh.name === "Body") this.bodyMesh = mesh;
      smoothShade(mesh);
      // Skinned parts are culled against their rest-pose bounds, which a pose
      // or a reshape can leave behind. The avatar is one small object that is
      // always on screen; skipping the test is cheaper than getting it wrong.
      mesh.frustumCulled = false;
    }
    if (basisSize === 0) throw new Error("HumanRig: no mesh carries the _MHID attribute.");

    this.basis0 = new Float32Array(basisSize * 3);
    this.basis = new Float32Array(basisSize * 3);
    const stamp = new Int32Array(basisSize).fill(-1);
    let stampId = 0;

    for (const part of this.direct) {
      const g = part.mesh.geometry;
      const pos = g.getAttribute("position") as THREE.BufferAttribute;
      for (let i = 0; i < part.mhid.length; i++) {
        const b = part.mhid[i] * 3;
        this.basis0[b] = pos.getX(i);
        this.basis0[b + 1] = pos.getY(i);
        this.basis0[b + 2] = pos.getZ(i);
      }
    }

    // Lift the morph targets off the meshes into one sparse table keyed by
    // basis vertex, then strip them so no shader ever sees a morph attribute.
    const collected = new Map<string, { index: number[]; delta: number[] }>();
    for (const part of this.direct) {
      const mesh = part.mesh;
      const morphs = mesh.geometry.morphAttributes.position as THREE.BufferAttribute[] | undefined;
      const dict = mesh.morphTargetDictionary;
      if (morphs && dict) {
        for (const [name, slot] of Object.entries(dict)) {
          const attr = morphs[slot];
          if (!attr) continue;
          let bucket = collected.get(name);
          if (!bucket) {
            bucket = { index: [], delta: [] };
            collected.set(name, bucket);
          }
          const id = stampId++;
          // Re-stamp entries already written for this target by an earlier mesh.
          for (const seen of bucket.index) stamp[seen] = id;
          for (let i = 0; i < attr.count; i++) {
            const x = attr.getX(i), y = attr.getY(i), z = attr.getZ(i);
            if (x === 0 && y === 0 && z === 0) continue;
            const v = part.mhid[i];
            if (stamp[v] === id) continue;
            stamp[v] = id;
            bucket.index.push(v);
            bucket.delta.push(x, y, z);
          }
        }
      }
      mesh.geometry.morphAttributes = {};
      mesh.geometry.morphTargetsRelative = false;
      (mesh as { morphTargetInfluences?: number[] }).morphTargetInfluences = undefined;
      (mesh as { morphTargetDictionary?: Record<string, number> }).morphTargetDictionary = undefined;
    }
    for (const [name, bucket] of collected) {
      this.targets.set(name, { index: Uint32Array.from(bucket.index), delta: Float32Array.from(bucket.delta) });
    }

    for (const mesh of meshes) {
      if (mesh.geometry.getAttribute("_bind")) this.pendingSurface.set(mesh.name, mesh);
    }
    if (this.bodyMesh) {
      this.bodyMhid = this.direct.find((d) => d.mesh === this.bodyMesh)?.mhid ?? null;
      const index = this.bodyMesh.geometry.getIndex();
      this.bodyIndex0 = index ? Array.from(index.array as ArrayLike<number>) : null;
    }

    // Skeleton, in manifest order.
    const byName = new Map<string, THREE.Bone>();
    root.traverse((o) => {
      if ((o as THREE.Bone).isBone) byName.set(o.name, o as THREE.Bone);
    });
    this.joints0 = new Float32Array(manifest.joints.length * 3);
    manifest.joints.forEach((name, i) => {
      const bone = byName.get(name);
      if (!bone) throw new Error(`HumanRig: bone "${name}" is in the manifest but not in the scene.`);
      this.bones.push(bone);
      const parent = bone.parent && (bone.parent as THREE.Bone).isBone ? this.bones.indexOf(bone.parent as THREE.Bone) : -1;
      this.boneParent.push(parent);
      const px = parent >= 0 ? this.joints0[parent * 3] : 0;
      const py = parent >= 0 ? this.joints0[parent * 3 + 1] : 0;
      const pz = parent >= 0 ? this.joints0[parent * 3 + 2] : 0;
      this.joints0[i * 3] = px + bone.position.x;
      this.joints0[i * 3 + 1] = py + bone.position.y;
      this.joints0[i * 3 + 2] = pz + bone.position.z;
    });
    for (const mesh of meshes) {
      const sk = (mesh as THREE.SkinnedMesh).skeleton;
      if ((mesh as THREE.SkinnedMesh).isSkinnedMesh && sk && !this.skeletons.includes(sk)) this.skeletons.push(sk);
    }

    this.setShape({});
  }

  private readonly pendingSurface = new Map<string, THREE.Mesh>();

  /**
   * Bind a hair/garment/eye mesh to the body: record each vertex's offset in
   * its triangle's frame (or in world axes) against the NEUTRAL body, and take
   * a private copy of the geometry. Done on first show.
   */
  private prepareSurfacePart(name: string): SurfacePart | null {
    const ready = this.surface.get(name);
    if (ready) return ready;
    const mesh = this.pendingSurface.get(name);
    if (!mesh) return null;
    this.pendingSurface.delete(name);
    const shared = mesh.geometry;
    const bind = shared.getAttribute("_bind") as THREE.BufferAttribute;
    const bindW = shared.getAttribute("_bindw") as THREE.BufferAttribute;
    const pos = shared.getAttribute("position") as THREE.BufferAttribute;
    const n = pos.count;
    const ids = attributeAsUint(bind, 3);
    const bary = new Float32Array(n * 3);
    const local = new Float32Array(n * 3);
    const f = this.frame;
    const p0 = this.basis0;
    const worldOffset = this.partInfo.get(name)?.offset === "world";
    for (let i = 0; i < n; i++) {
      const a = ids[i * 3] * 3, b = ids[i * 3 + 1] * 3, c = ids[i * 3 + 2] * 3;
      // Weights are stored quantised; renormalise so the bound point is exact.
      let wa = bindW.getX(i), wb = bindW.getY(i), wc = bindW.getZ(i);
      const sum = wa + wb + wc || 1;
      wa /= sum; wb /= sum; wc /= sum;
      bary[i * 3] = wa; bary[i * 3 + 1] = wb; bary[i * 3 + 2] = wc;
      const dx = pos.getX(i) - (wa * p0[a] + wb * p0[b] + wc * p0[c]);
      const dy = pos.getY(i) - (wa * p0[a + 1] + wb * p0[b + 1] + wc * p0[c + 1]);
      const dz = pos.getZ(i) - (wa * p0[a + 2] + wb * p0[b + 2] + wc * p0[c + 2]);
      if (worldOffset) {
        local[i * 3] = dx; local[i * 3 + 1] = dy; local[i * 3 + 2] = dz;
        continue;
      }
      triangleFrame(p0, a, b, c, f);
      local[i * 3] = dx * f[0] + dy * f[1] + dz * f[2];
      local[i * 3 + 1] = dx * f[3] + dy * f[4] + dz * f[5];
      local[i * 3 + 2] = dx * f[6] + dy * f[7] + dz * f[8];
    }
    // The fourth number is which vertices share a place, counted from 1; 0 for parts with no seams.
    const weld = bind.itemSize > 3 && bind.getW(0) > 0 ? Int32Array.from({ length: n }, (_, i) => bind.getW(i) - 1) : null;
    // Private copy without the binding attributes: they are in typed arrays
    // now and the GPU has no use for them.
    const own = shared.clone();
    own.deleteAttribute("_bind");
    own.deleteAttribute("_bindw");
    mesh.geometry = own;
    this.ownedGeometries.add(own);
    const part: SurfacePart = { mesh, ids, bary, local, rest: pos, weld, worldOffset, stale: true, index0: own.getIndex()?.array ?? [] };
    this.surface.set(name, part);
    return part;
  }

  /**
   * A garment as it was cut - neutral body, arms at rest - with how much each
   * vertex belongs to an arm. Independent of shape and pose, so a photo fitted
   * to it once stays put while the wearer moves or changes size.
   */
  garmentRest(name: string): GarmentRest | null {
    const part = this.prepareSurfacePart(name);
    if (!part) return null;
    const count = part.rest.count;
    const positions = new Float32Array(count * 3);
    const arm = new Float32Array(count);
    const skeleton = (part.mesh as THREE.SkinnedMesh).skeleton;
    const index = part.mesh.geometry.getAttribute("skinIndex");
    const weight = part.mesh.geometry.getAttribute("skinWeight");
    const isArm = (skeleton?.bones ?? []).map((b) => ARM_BONE.test(b.name));
    for (let i = 0; i < count; i++) {
      positions[i * 3] = part.rest.getX(i);
      positions[i * 3 + 1] = part.rest.getY(i);
      positions[i * 3 + 2] = part.rest.getZ(i);
      if (!index || !weight) continue;
      for (let k = 0; k < 4; k++) if (isArm[index.getComponent(i, k)]) arm[i] += weight.getComponent(i, k);
    }
    const joint = (bone: string): [number, number, number] => {
      const i = Math.max(this.manifest.joints.indexOf(bone), 0) * 3;
      return [this.joints0[i], this.joints0[i + 1], this.joints0[i + 2]];
    };
    const chain = (s: string) => [joint(`upperarm_${s}`), joint(`lowerarm_${s}`), joint(`hand_${s}`)] as GarmentRest["arms"]["plus"];
    const left = chain("l"), right = chain("r");
    return { positions, arm, arms: left[0][0] >= 0 ? { plus: left, minus: right } : { plus: right, minus: left } };
  }

  /** Where a joint is on the neutral, unposed body the garments were cut on. */
  restJoint(bone: string): [number, number, number] {
    const i = Math.max(this.manifest.joints.indexOf(bone), 0) * 3;
    return [this.joints0[i], this.joints0[i + 1], this.joints0[i + 2]];
  }

  /** Names of every shape target in the asset. */
  get targetNames(): string[] {
    return Array.from(this.targets.keys());
  }

  get shape(): ShapeWeights {
    return { ...this.weights };
  }

  /**
   * Reshape the body. `weights` maps target name to weight; anything omitted is
   * zero. Unknown names are ignored and returned, so a caller can notice a
   * contract drift instead of silently rendering the neutral body.
   */
  setShape(weights: ShapeWeights): { unknown: string[] } {
    this.wearing = null;
    const unknown: string[] = [];
    const active: [SparseTarget, number, TargetInfo | undefined][] = [];
    const clean: ShapeWeights = {};
    for (const [name, w] of Object.entries(weights)) {
      if (!Number.isFinite(w) || w === 0) continue;
      const t = this.targets.get(name);
      if (!t) {
        unknown.push(name);
        continue;
      }
      clean[name] = w;
      active.push([t, w, this.manifest.targets[name]]);
    }
    this.weights = clean;
    this.skinNow = null;

    const p = this.basis;
    p.set(this.basis0);
    for (const [t, w] of active) {
      const { index, delta } = t;
      for (let i = 0; i < index.length; i++) {
        const b = index[i] * 3, d = i * 3;
        p[b] += w * delta[d];
        p[b + 1] += w * delta[d + 1];
        p[b + 2] += w * delta[d + 2];
      }
    }

    for (const part of this.direct) {
      const g = part.mesh.geometry;
      const pos = g.getAttribute("position") as THREE.BufferAttribute;
      const arr = pos.array as Float32Array;
      for (let i = 0; i < part.mhid.length; i++) {
        const b = part.mhid[i] * 3;
        arr[i * 3] = p[b]; arr[i * 3 + 1] = p[b + 1]; arr[i * 3 + 2] = p[b + 2];
      }
      pos.needsUpdate = true;
      if (part.mesh.visible || this.partInfo.get(part.mesh.name)?.visible !== false) {
        recomputeNormals(g, part.mhid, g === this.bodyMesh?.geometry ? this.bodyIndex0 : null);
      }
    }

    for (const [name, mesh] of Array.from(this.pendingSurface)) {
      if (mesh.visible) this.prepareSurfacePart(name);
    }
    for (const part of this.surface.values()) {
      if (part.mesh.visible) this.rebuildSurfacePart(part);
      else part.stale = true;
    }

    this.fitAccessories();
    this.reseatSkeleton(active);
    this.ground();
    return { unknown };
  }

  private rebuildSurfacePart(part: SurfacePart): void {
    const { ids, bary, local, mesh } = part;
    const p = this.basis;
    const f = this.frame;
    const pos = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const n = pos.count;
    for (let i = 0; i < n; i++) {
      const k = i * 3;
      const a = ids[k] * 3, b = ids[k + 1] * 3, c = ids[k + 2] * 3;
      const wa = bary[k], wb = bary[k + 1], wc = bary[k + 2];
      const lx = local[k], ly = local[k + 1], lz = local[k + 2];
      if (part.worldOffset) {
        arr[k] = wa * p[a] + wb * p[b] + wc * p[c] + lx;
        arr[k + 1] = wa * p[a + 1] + wb * p[b + 1] + wc * p[c + 1] + ly;
        arr[k + 2] = wa * p[a + 2] + wb * p[b + 2] + wc * p[c + 2] + lz;
        continue;
      }
      triangleFrame(p, a, b, c, f);
      arr[k] = wa * p[a] + wb * p[b] + wc * p[c] + lx * f[0] + ly * f[3] + lz * f[6];
      arr[k + 1] = wa * p[a + 1] + wb * p[b + 1] + wc * p[c + 1] + lx * f[1] + ly * f[4] + lz * f[7];
      arr[k + 2] = wa * p[a + 2] + wb * p[b + 2] + wc * p[c + 2] + lx * f[2] + ly * f[5] + lz * f[8];
    }
    if (this.partInfo.get(mesh.name)?.slot === "outer") {
      const armpit = this.joints0[Math.max(this.manifest.joints.indexOf("upperarm_l"), 0) * 3 + 1] - 0.13;
      hangStraight(arr, this.sleeves(part), this.torsoZ(), armpit);
    }
    if (this.partInfo.get(mesh.name)?.hangs) {
      const thigh = Math.max(this.manifest.joints.indexOf("thigh_l"), 0) * 3 + 1;
      evenOut(arr, this.restOf(part), this.torsoZ(), this.joints0[thigh] + 0.02);
      const legs = this.legPoints();
      let hip = -Infinity;
      for (let i = 1; i < legs.length; i += 3) hip = Math.max(hip, legs[i]);
      clearLegs(arr, legs, { hip, tilt: Math.abs(STANCE_POSE.thigh_l[2]) });
    }
    const relax = this.partInfo.get(mesh.name)?.relax as [number, number] | undefined;
    if (relax) relaxPatch(arr, (part.patch ??= patchLinks(part.index0, relax[0])), relax[1]);
    this.keepOffSkin(part, arr);
    const stiff = this.partInfo.get(mesh.name)?.stiff as [number, number] | undefined;
    if (stiff) stiffen(arr, part.rest.array as Float32Array, local, stiff[0], stiff[1]);
    pos.needsUpdate = true;
    recomputeNormals(mesh.geometry, part.weld, part.index0);
    part.stale = false;
    part.fitted = false;
  }

  private keepOffSkin(part: SurfacePart, cloth: Float32Array): void {
    const info = this.partInfo.get(part.mesh.name);
    if ((info?.kind !== "garment" && info?.kind !== "base") || info.slot === "accessory" || info.slot === "shoes") return;
    const mhid = this.bodyMhid;
    if (!this.bodyIndex0 || !mhid) return;
    // All of the skin, including what is not drawn because clothes cover it.
    const mesh = (this.skin ??= skinMesh(Uint32Array.from(this.bodyIndex0, (v) => mhid[v]), this.basis.length / 3));
    if (!part.contact) {
      part.seams = part.weld ? closeSeams(part.index0, part.weld) : null;
      const cut = (this.skinCut ??= { ...skinLayer(this.basis0, mesh), cells: bucketSkin(this.basis0, mesh), seeds: new Int32Array(this.basis0.length / 3).fill(-2) });
      // Outer layers stand further off, so that two pressed to the skin stay in order.
      part.contact = findSkin(part.rest.array as Float32Array, (v) => part.ids[v * 3], cut, mesh, 0.003 + 0.0015 * Number(info.layer ?? 0));
    }
    // A heavy arm swells between the points of a sleeve: stand further off it.
    const heavy = Math.min(Math.max(this.weights.Heavy ?? 0, 0), 2.5);
    const sleeve = heavy > 0.5 ? this.sleeves(part) : null;
    if (sleeve && !info.hangs) calmSleeves(cloth, part.index0, part.seams?.first ?? null, sleeve, Math.round(16 * heavy));
    const swell = info.slot === "outer" ? 0.0022 : 0.0008;
    const contact = sleeve ? { under: part.contact.under, gap: part.contact.gap.map((g, i) => g + heavy * (sleeve[i] ? 0.0024 : swell)) } : part.contact;
    clearSkin(cloth, part.index0, (this.skinNow ??= skinLayer(this.basis, mesh)), mesh, contact, part.seams);
  }

  private skin: SkinMesh | null = null;
  /** The skin as built, which clothes were cut to. */
  private skinCut: SkinCut | null = null;
  /** The skin on its current shape; dropped when the shape changes. */
  private skinNow: Layer | null = null;

  /**
   * Press hair under the hat being worn and lift straps over the clothes being
   * worn. Always starts from the unfitted positions, so it can be run again.
   */
  private fitAccessories(): void {
    const shown: [string, SurfacePart][] = [];
    for (const [name, part] of this.surface) {
      if (!part.mesh.visible) continue;
      if (part.fitted) this.rebuildSurfacePart(part);
      part.fitted = false;
      shown.push([name, part]);
    }
    this.layHems(shown);
    this.layHair(shown);
    const at = (part: SurfacePart) => part.mesh.geometry.getAttribute("position").array as Float32Array;
    const info = (name: string) => this.partInfo.get(name);

    // Innermost first, so a bag's strap can lie on the belt and scarf under it.
    const rank = (name: string) => FIT_ORDER.indexOf(String(info(name)?.fit));
    const lying: { rank: number; at: Float32Array }[] = [];
    for (const [name, item] of [...shown].sort((a, b) => rank(a[0]) - rank(b[0]))) {
      const crown = info(name)?.crown as Crown | undefined;
      const centre = info(name)?.centre as [number, number, number] | undefined;
      if (crown && centre) {
        const hat = at(item);
        // Carry the head's centre along with the hat as the head changes shape.
        const c: [number, number, number] = [...centre];
        for (let i = 0; i < item.rest.count; i++) {
          c[0] += (hat[i * 3] - item.rest.getX(i)) / item.rest.count;
          c[1] += (hat[i * 3 + 1] - item.rest.getY(i)) / item.rest.count;
          c[2] += (hat[i * 3 + 2] - item.rest.getZ(i)) / item.rest.count;
        }
        for (const [other, part] of shown) {
          if (info(other)?.kind !== "hair" || !pressUnderCrown(at(part), hat, crown, c)) continue;
          part.fitted = true;
          recomputeNormals(part.mesh.geometry, part.weld, part.index0);
        }
      }

      const fit = info(name)?.fit;
      if (!fit) continue;
      const cloth: Float32Array[] = [];
      for (const [other, part] of shown) {
        const o = info(other);
        if ((o?.kind !== "garment" && o?.kind !== "base") || o.slot === "accessory" || o.slot === "shoes") continue;
        if (o.slot === "outer" && (fit === "inner" || (fit === "open" && this.openParts.has(other)))) continue;
        cloth.push(this.withoutSleeves(part));
      }
      const loose = (info(name)?.loose as number | undefined) ?? 0;
      const out = info(name)?.out as [number, number, number] | undefined;
      for (const under of lying) if (under.rank < rank(name)) cloth.push(under.at);
      if (liftOverCloth(at(item), this.fitGroups(item, loose, out), cloth)) {
        item.fitted = true;
        recomputeNormals(item.mesh.geometry, item.weld, item.index0);
      }
      lying.push({ rank: rank(name), at: at(item).subarray(loose * 3) });
    }
  }

  /** Trousers fall over whatever shoes are worn; leggings go inside boots. */
  private layHems(shown: readonly [string, SurfacePart][]): void {
    const at = (part: SurfacePart) => part.mesh.geometry.getAttribute("position").array as Float32Array;
    const shoes = shown.find(([name]) => this.partInfo.get(name)?.slot === "shoes")?.[1];
    if (!shoes) return;
    for (const [name, part] of shown) {
      const fall = name === "G_leggings" ? tuckIntoBoots : name === "G_jeans" || name === "G_trousers" ? drapeOverShoes : null;
      if (!fall?.(at(part), at(shoes))) continue;
      part.fitted = true;
      recomputeNormals(part.mesh.geometry, part.weld, part.index0);
    }
  }

  /** Long hair falls over the shoulders and whatever is worn on them. */
  private layHair(shown: readonly [string, SurfacePart][]): void {
    const hair = shown.filter(([name]) => this.partInfo.get(name)?.kind === "hair");
    if (!hair.length || !this.bodyMesh) return;
    const read = (g: THREE.BufferGeometry) => ({
      at: g.getAttribute("position").array as Float32Array,
      normal: g.getAttribute("normal").array as Float32Array,
    });
    const skin = read(this.bodyMesh.geometry);
    this.shoulders ??= this.belowNeck(this.bodyMesh);
    const layers: Layer[] = [{ at: pick(skin.at, this.shoulders), normal: pick(skin.normal, this.shoulders) }];
    const layer = (name: string) => Number(this.partInfo.get(name)?.layer ?? 0);
    const worn = shown.filter(([name]) => ["top", "dress", "outer"].includes(String(this.partInfo.get(name)?.slot)));
    for (const [name, part] of worn.sort((a, b) => layer(a[0]) - layer(b[0]))) {
      const cloth = read(part.mesh.geometry);
      // Where a coat hangs open there is nothing for hair to lie on.
      const open = this.openParts.has(name) ? this.closedVertices(part) : null;
      layers.push(open ? { at: pick(cloth.at, open), normal: pick(cloth.normal, open) } : cloth);
    }
    for (const [, part] of hair) {
      const g = part.mesh.geometry;
      if (!layHairOver(g.getAttribute("position").array as Float32Array, part.index0, layers)) continue;
      part.fitted = true;
      recomputeNormals(g, part.weld, part.index0);
    }
  }

  private shoulders: number[] | null = null;
  private legs: number[] | null = null;

  private restOf(part: SurfacePart): Float32Array {
    const out = new Float32Array(part.rest.count * 3);
    for (let i = 0; i < part.rest.count; i++) {
      out[i * 3] = part.rest.getX(i); out[i * 3 + 1] = part.rest.getY(i); out[i * 3 + 2] = part.rest.getZ(i);
    }
    return out;
  }

  /** The skin of both legs, as the body is shaped now. */
  private legPoints(): Float32Array {
    if (!this.bodyMesh) return new Float32Array(0);
    const { geometry } = this.bodyMesh;
    if (!this.legs) {
      const index = geometry.getAttribute("skinIndex");
      const weight = geometry.getAttribute("skinWeight");
      const isLeg = this.bones.map((b) => /^(thigh|calf)/.test(b.name));
      this.legs = [];
      for (let i = 0; i < index.count; i++) {
        let leg = 0;
        for (let k = 0; k < 4; k++) if (isLeg[index.getComponent(i, k)]) leg += weight.getComponent(i, k);
        if (leg > 0.5) this.legs.push(i);
      }
    }
    return pick(geometry.getAttribute("position").array as Float32Array, this.legs);
  }

  private belowNeck(mesh: THREE.Mesh): number[] {
    const index = mesh.geometry.getAttribute("skinIndex");
    const weight = mesh.geometry.getAttribute("skinWeight");
    const isHead = this.bones.map((b) => /^(head|neck)/.test(b.name));
    const out: number[] = [];
    for (let i = 0; i < index.count; i++) {
      let head = 0;
      for (let k = 0; k < 4; k++) if (isHead[index.getComponent(i, k)]) head += weight.getComponent(i, k);
      if (head < 0.5) out.push(i);
    }
    return out;
  }

  private closedVertices(part: SurfacePart): number[] {
    const middle = this.torsoZ();
    const out: number[] = [];
    for (let i = 0; i < part.rest.count; i++) {
      if (part.rest.getZ(i) < middle || Math.abs(part.rest.getX(i)) > OPEN_HALF) out.push(i);
    }
    return out;
  }

  private torsoZ(): number {
    return this.joints0[Math.max(this.manifest.joints.indexOf("spine_02"), 0) * 3 + 2];
  }

  /** Sleeves hang beside the body; a strap across it does not lie on them. */
  private withoutSleeves(part: SurfacePart): Float32Array {
    const count = part.rest.count;
    const sleeve = this.sleeves(part);
    const p = part.mesh.geometry.getAttribute("position").array as Float32Array;
    const out = new Float32Array(count * 3);
    let n = 0;
    for (let i = 0; i < count; i++) {
      if (sleeve[i]) continue;
      out[n++] = p[i * 3]; out[n++] = p[i * 3 + 1]; out[n++] = p[i * 3 + 2];
    }
    return out.subarray(0, n);
  }

  private sleeves(part: SurfacePart): Uint8Array {
    const count = part.rest.count;
    if (!part.sleeve) {
      part.sleeve = new Uint8Array(count);
      const index = part.mesh.geometry.getAttribute("skinIndex");
      const weight = part.mesh.geometry.getAttribute("skinWeight");
      const isArm = this.bones.map((b) => ARM_BONE.test(b.name));
      if (index && weight) {
        for (let i = 0; i < count; i++) {
          let arm = 0;
          for (let k = 0; k < 4; k++) if (isArm[index.getComponent(i, k)]) arm += weight.getComponent(i, k);
          part.sleeve[i] = arm > 0.5 ? 1 : 0;
        }
      }
    }
    return part.sleeve;
  }

  /** The points an accessory hangs from, on the body as it is shaped now. */
  private fitGroups(part: SurfacePart, loose: number, out?: [number, number, number]): FitGroup[] {
    const { ids, bary } = part;
    if (!part.groups) {
      const byPoint = new Map<string, number[]>();
      for (let i = loose; i < part.rest.count; i++) {
        const k = i * 3;
        const key = [ids[k], ids[k + 1], ids[k + 2], bary[k], bary[k + 1], bary[k + 2]].join();
        const group = byPoint.get(key);
        if (group) group.push(i);
        else byPoint.set(key, [i]);
      }
      part.groups = Array.from(byPoint.values());
    }
    const p = this.basis;
    const f = this.frame;
    return part.groups.map((vertices) => {
      const k = vertices[0] * 3;
      const a = ids[k] * 3, b = ids[k + 1] * 3, c = ids[k + 2] * 3;
      triangleFrame(p, a, b, c, f);
      const mix = (o: number) => bary[k] * p[a + o] + bary[k + 1] * p[b + o] + bary[k + 2] * p[c + o];
      return { vertices, anchor: [mix(0), mix(1), mix(2)], normal: out && (loose > 0 || vertices.length >= BAG_SIZE) ? out : [f[6], f[7], f[8]] };
    });
  }

  private reseatSkeleton(active: [SparseTarget, number, TargetInfo | undefined][]): void {
    if (this.bones.length === 0) return;
    const j = new Float32Array(this.joints0);
    for (const [, w, info] of active) {
      const d = info?.joints;
      if (!d || d.length !== j.length) continue;
      for (let i = 0; i < j.length; i++) j[i] += w * d[i];
    }
    this.bones.forEach((bone, i) => {
      const parent = this.boneParent[i];
      const px = parent >= 0 ? j[parent * 3] : 0, py = parent >= 0 ? j[parent * 3 + 1] : 0, pz = parent >= 0 ? j[parent * 3 + 2] : 0;
      bone.position.set(j[i * 3] - px, j[i * 3 + 1] - py, j[i * 3 + 2] - pz);
    });
    // Inverse bind matrices, written directly. Every bone rests unrotated, so
    // in the rig's own space a joint's bind matrix is a pure translation and
    // its inverse is the negated joint position.
    //
    // Deliberately NOT `skeleton.calculateInverses()`: that reads each bone's
    // world matrix, which includes whatever the rig is parented under. The
    // try-on screen keeps the avatar on a turntable, so a reshape mid-spin
    // baked the turntable's current angle into the bind pose and the body came
    // out skinned against a skeleton rotated relative to it.
    const index = new Map<THREE.Bone, number>();
    this.bones.forEach((bone, i) => index.set(bone, i));
    for (const sk of this.skeletons) {
      sk.bones.forEach((bone, k) => {
        const i = index.get(bone as THREE.Bone);
        if (i === undefined) return;
        sk.boneInverses[k].makeTranslation(-j[i * 3], -j[i * 3 + 1], -j[i * 3 + 2]);
      });
    }
  }

  /** Keep the soles on y = 0 whatever the shape did to leg length. */
  private ground(): void {
    const body = this.bodyMesh;
    if (!body) return;
    const arr = (body.geometry.getAttribute("position") as THREE.BufferAttribute).array as Float32Array;
    let minY = Infinity, maxY = -Infinity;
    for (let i = 1; i < arr.length; i += 3) {
      if (arr[i] < minY) minY = arr[i];
      if (arr[i] > maxY) maxY = arr[i];
    }
    let lowest = minY;
    for (const [name, mesh] of this.parts) {
      const info = this.partInfo.get(name);
      if (!mesh.visible || typeof info?.sole !== "number") continue;
      const shoe = mesh.geometry.getAttribute("position").array as Float32Array;
      for (let i = 1; i < shoe.length; i += 3) if (shoe[i] < lowest) lowest = shoe[i];
    }
    this.floor = -lowest;
    this.root.position.y = this.floor + this.poseDrop();
    this.statureMetres = maxY - minY;
    this.root.updateMatrixWorld(true);
  }

  /** Where the root stands so that unposed soles are on y = 0. */
  private floor = 0;

  /** How far the current pose lifts or lowers the feet, so they can be put back. */
  private poseDrop(): number {
    let lowest = Infinity;
    for (const name of ["foot_l", "foot_r"]) {
      const chain: THREE.Bone[] = [];
      let i = this.manifest.joints.indexOf(name);
      if (i < 0) return 0;
      for (; i >= 0; i = this.boneParent[i]) chain.unshift(this.bones[i]);
      const m = new THREE.Matrix4();
      let rest = 0;
      for (const bone of chain) {
        bone.updateMatrix();
        m.multiply(bone.matrix);
        rest += bone.position.y;
      }
      lowest = Math.min(lowest, m.elements[13] - rest);
    }
    return Number.isFinite(lowest) ? -lowest : 0;
  }

  /** Crown-to-sole height of the current shape, in metres. */
  statureMetres = 0;

  /** Show or hide one part. Showing a part that missed a reshape rebuilds it. */
  setPartVisible(name: string, visible: boolean): boolean {
    const mesh = this.parts.get(name);
    if (!mesh) return false;
    if (mesh.visible !== visible) {
      if (visible) {
        const part = this.prepareSurfacePart(name);
        if (part?.stale && !this.reshaping) this.rebuildSurfacePart(part);
      }
      mesh.visible = visible;
    }
    return true;
  }

  /**
   * Set which optional parts (hair, brows, garments, base layer, accessories)
   * are worn, in one call. Core parts (body, eyes, lashes) are untouched.
   * Afterwards the skin under the worn garments is dropped from the body and
   * the feet are re-grounded on whatever soles are now on.
   */
  setWorn(names: Iterable<string>, optionalKinds: readonly string[] = OPTIONAL_KINDS): { missing: string[] } {
    this.wearing = null;
    const want = new Set(names);
    const missing: string[] = [];
    for (const name of want) if (!this.parts.has(name)) missing.push(name);
    for (const [name] of this.parts) {
      const kind = this.partInfo.get(name)?.kind ?? "";
      if (!optionalKinds.includes(kind)) continue;
      this.setPartVisible(name, want.has(name));
    }
    this.refreshBodyMask();
    this.dropCovered();
    if (!this.reshaping) {
      this.fitAccessories();
      this.ground();
    }
    return { missing };
  }

  /** A reshape follows at once, and will refit everything. */
  private reshaping = false;
  /** What `wear` last did, while nothing else has touched the rig. */
  private wearing: { parts: string; shape: string; missing: string[]; unknown: string[] } | null = null;

  /**
   * Clothes and shape together, doing only what has changed since last time.
   * Fitting takes a phone a good part of a second, and most changes (a colour,
   * a photo or an image arriving) need none.
   */
  wear(names: readonly string[], open: readonly string[], weights: ShapeWeights): { missing: string[]; unknown: string[] } {
    const parts = [Array.from(new Set(names)).sort(), Array.from(new Set(open)).sort()].map(String).join("|");
    const shape = JSON.stringify(Object.entries(weights).sort(([a], [b]) => (a < b ? -1 : 1)));
    const last = this.wearing;
    let missing = last?.missing ?? [], unknown = last?.unknown ?? [];
    if (last?.parts !== parts) {
      this.openParts = new Set(open);
      this.reshaping = last?.shape !== shape;
      try {
        missing = this.setWorn(names).missing;
      } finally {
        this.reshaping = false;
      }
    }
    if (last?.shape !== shape) unknown = this.setShape(weights).unknown;
    this.wearing = { parts, shape, missing, unknown };
    return { missing, unknown };
  }

  /**
   * What the build recorded as safely under a worn garment: close beneath it and
   * well back from every hem. Under an open coat that is only its back and sleeves.
   */
  private coveredBy(name: string, hidden: Uint8Array): void {
    const hides = (this.partInfo.get(name)?.hides ?? []) as number[][];
    const open = this.openParts.has(name);
    const middle = this.torsoZ() - 0.03;
    for (const [a, b] of hides) {
      if (!open) hidden.fill(1, a, b);
      else for (let v = a; v < b; v++) if (this.basis0[v * 3 + 2] < middle || Math.abs(this.basis0[v * 3]) > 0.2) hidden[v] = 1;
    }
  }

  private wornCloth(): string[] {
    return Array.from(this.parts).filter(([name, mesh]) => mesh.visible && this.partInfo.get(name)?.hides).map(([name]) => name);
  }

  /** Drop the skin that is safely under the visible garments. */
  refreshBodyMask(): void {
    const body = this.bodyMesh;
    if (!body || !this.bodyMhid || !this.bodyIndex0) return;
    const worn = this.wornCloth();
    const key = worn.map((name) => name + (this.openParts.has(name) ? "+" : "")).join("|");
    if (key === this.maskKey) return;
    this.maskKey = key;
    const hidden = new Uint8Array(this.basis0.length / 3);
    for (const name of worn) this.coveredBy(name, hidden);
    const mhid = this.bodyMhid;
    this.keepTriangles(body.geometry, this.bodyIndex0, (v) => hidden[mhid[v]] === 1);
  }

  /**
   * Drop what one garment covers of another, so a skirt never shows the
   * underwear beneath it however the body is shaped.
   */
  private dropCovered(): void {
    const all = this.wornCloth();
    const isShoe = (name: string) => this.partInfo.get(name)?.slot === "shoes";
    const worn = all.filter((name) => !isShoe(name));
    const layer = (name: string) => Number(this.partInfo.get(name)?.layer ?? 0);
    for (const name of worn) {
      const part = this.surface.get(name);
      if (!part) continue;
      // Leggings go inside a boot; every other hem falls over it.
      const over = all.filter((other) => (isShoe(other) ? name === "G_leggings" : layer(other) > layer(name)));
      const key = over.map((other) => other + (this.openParts.has(other) ? "+" : "")).join("|");
      if (key === (part.coveredKey ?? "")) continue;
      part.coveredKey = key;
      const hidden = new Uint8Array(this.basis0.length / 3);
      for (const other of over) this.coveredBy(other, hidden);
      const { ids } = part;
      this.keepTriangles(part.mesh.geometry, part.index0, (v) => hidden[ids[v * 3]] + hidden[ids[v * 3 + 1]] + hidden[ids[v * 3 + 2]] === 3);
    }
  }

  /** Index `geometry` with the triangles of `from` that have a corner in sight. */
  private keepTriangles(geometry: THREE.BufferGeometry, from: ArrayLike<number>, covered: (vertex: number) => boolean): void {
    const kept: number[] = [];
    for (let t = 0; t < from.length; t += 3) {
      if (covered(from[t]) && covered(from[t + 1]) && covered(from[t + 2])) continue;
      kept.push(from[t], from[t + 1], from[t + 2]);
    }
    const count = geometry.getAttribute("position").count;
    geometry.setIndex(new THREE.BufferAttribute(count > 65535 ? Uint32Array.from(kept) : Uint16Array.from(kept), 1));
  }

  /** Names of parts of one kind, in asset order. */
  partsOfKind(kind: string): string[] {
    return this.manifest.parts.filter((p) => p.kind === kind).map((p) => p.name);
  }

  /** Bone rotations in radians (XYZ Euler). Bones not named return to rest. */
  setPose(pose: Pose): void {
    for (const bone of this.bones) {
      const r = pose[bone.name];
      if (r) bone.rotation.set(r[0], r[1], r[2]);
      else bone.rotation.set(0, 0, 0);
    }
    this.root.position.y = this.floor + this.poseDrop();
  }

  bone(name: string): THREE.Bone | undefined {
    const i = this.manifest.joints.indexOf(name);
    return i >= 0 ? this.bones[i] : undefined;
  }

  /** Materials tagged with a role by the build (skin, iris, hair, ...). */
  materialsByRole(role: string): THREE.MeshStandardMaterial[] {
    const out: THREE.MeshStandardMaterial[] = [];
    for (const mesh of this.parts.values()) {
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if ((m.userData as { role?: string } | undefined)?.role === role && !out.includes(m as THREE.MeshStandardMaterial)) {
          out.push(m as THREE.MeshStandardMaterial);
        }
      }
    }
    return out;
  }

  /** Hand the rig a material to free with its own. */
  own<T extends THREE.Material>(material: T): T {
    this.ownedMaterials.add(material);
    return material;
  }

  /**
   * Give every part its own material instance. Call once on a cloned scene:
   * glTF clones share materials, and tinting one avatar must not tint another.
   */
  isolateMaterials(perPartKinds: readonly string[] = ["garment"]): void {
    const shared = new Map<THREE.Material, THREE.Material>();
    for (const [name, mesh] of this.parts) {
      const kind = this.partInfo.get(name)?.kind ?? "";
      const src = mesh.material as THREE.Material;
      if (perPartKinds.includes(kind)) {
        mesh.material = src.clone();
        mesh.material.userData = { ...src.userData };
        this.ownedMaterials.add(mesh.material);
        smoothShade(mesh);
      } else {
        let own = shared.get(src);
        if (!own) {
          own = src.clone();
          own.userData = { ...src.userData };
          this.ownedMaterials.add(own);
          shared.set(src, own);
        }
        mesh.material = own;
        smoothShade(mesh);
      }
    }
  }

  /**
   * Free what this instance copied. Geometry of parts that were never shown
   * still belongs to the loader's cached scene and is left alone - disposing
   * it would blank the same part on every other avatar on screen.
   */
  dispose(): void {
    for (const g of this.ownedGeometries) g.dispose();
    this.ownedGeometries.clear();
    for (const m of this.ownedMaterials) m.dispose();
    this.ownedMaterials.clear();
    for (const sk of this.skeletons) sk.dispose();
  }
}
