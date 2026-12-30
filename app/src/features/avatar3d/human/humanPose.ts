/**
 * Poses for the human avatar.
 *
 * The asset's rest pose is MakeHuman's A-pose (arms about 45 degrees out) —
 * right for skinning, wrong for looking at clothes. Every bone rests with
 * identity rotation and world-aligned axes, so a pose is just "rotate this
 * bone about that world axis": +Z swings in the frontal plane, +X pitches
 * forward/back, +Y twists.
 */
import * as THREE from "three";

import type { HumanRig, Pose } from "./humanRig";

type V3 = [number, number, number];

/** Turn by Euler `base`, after first rolling the bone `angle` about its own length. */
function rolled(base: V3, length: V3, angle: number): V3 {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...base));
  q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(...length).normalize(), angle));
  const e = new THREE.Euler().setFromQuaternion(q);
  return [e.x, e.y, e.z];
}

/** Which way the forearm and hand point in the rest pose, left side. */
const FOREARM: V3 = [0.122, -0.124, 0.163];
const HAND: V3 = [0.044, -0.051, 0.077];
/** Straight out of the back of the left hand. */
const BACK_OF_HAND: V3 = [0.0017, 0.002, 0.0004];
/** The asset's fingers are spread; these close them. */
const FINGERS: [string, number][] = [["index_01", 0.14], ["ring_01", -0.1], ["pinky_01", -0.24], ["thumb_01", 0.2]];

const ROLL = 0.3;

/** Arms hanging: elbows eased, thumbs forward and palms toward the thighs. */
function arms(shoulder: number, elbow: number): Pose {
  const mirror = ([x, y, z]: V3): V3 => [x, -y, -z];
  const upper: V3 = [0.04, 0, -shoulder];
  const lower = rolled([0.34, 0, -elbow], FOREARM, ROLL);
  const hand = rolled([0.1, 0, 0], HAND, ROLL * 0.7);
  return {
    upperarm_l: upper, lowerarm_l: lower, hand_l: hand,
    upperarm_r: mirror(upper), lowerarm_r: mirror(lower), hand_r: mirror(hand),
    ...Object.fromEntries(FINGERS.flatMap(([bone, angle]) => {
      const turn = rolled([0, 0, 0], BACK_OF_HAND, angle);
      return [[`${bone}_l`, turn], [`${bone}_r`, mirror(turn)]];
    })),
  };
}

/** Standing at ease, arms clear of the clothes. */
export const STANCE_POSE: Pose = {
  clavicle_l: [0, 0, -0.06],
  clavicle_r: [0, 0, 0.06],
  ...arms(0.5, 0.1),
  thigh_l: [0, 0, -0.075],
  thigh_r: [0, 0, 0.075],
  foot_l: [0, 0, 0.075],
  foot_r: [0, 0, -0.075],
};

const BULKY = new Set(["G_jacket", "G_blazer", "G_bomber", "G_coat", "G_hoodie", "G_sweater"]);

/**
 * The stance for this body and outfit. Arms hang further out around a wider
 * body (`weights` as given to HumanRig.setShape) and thicker clothes, and the
 * left one makes room for a bag at the hip.
 */
export function stanceFor(worn: readonly string[], weights: Readonly<Record<string, number>> = {}): Pose {
  const heavy = Math.max(weights.Heavy ?? 0, 0);
  const wide = Math.max(weights.HipWide ?? 0, 0);
  // Cloth that swings out from the hip is where a hanging hand would be.
  const skirt = worn.some((w) => /^G_(skirt|dress)_/.test(w)) ? 0.11 + 0.06 * wide : 0;
  const shoulder = Math.max(0.5 - 0.13 * heavy - Math.max(worn.some((w) => BULKY.has(w)) ? 0.06 : 0, skirt), 0.08);
  const pose: Pose = { ...STANCE_POSE, ...arms(shoulder, 0.1) };
  if (!worn.includes("G_tote") && !worn.includes("G_crossbody")) return pose;
  const { upperarm_l, lowerarm_l, hand_l } = arms(Math.min(shoulder, 0.27), 0.16);
  return { ...pose, upperarm_l, lowerarm_l, hand_l };
}

/** The asset's own A-pose. */
export const REST_POSE: Pose = {};

/**
 * Idle motion layered on top of a base pose: breathing and a slow weight
 * shift. Small on purpose — it should read as "alive", never as animation.
 */
export function applyIdle(rig: HumanRig, base: Pose, timeSeconds: number, amount = 1): void {
  rig.setPose(base);
  if (amount <= 0) return;
  const breathe = Math.sin(timeSeconds * 1.25) * 0.012 * amount;
  const sway = Math.sin(timeSeconds * 0.45) * 0.014 * amount;
  const add = (name: string, x: number, y: number, z: number) => {
    const bone = rig.bone(name);
    if (!bone) return;
    bone.rotation.x += x;
    bone.rotation.y += y;
    bone.rotation.z += z;
  };
  add("spine_02", -breathe, 0, sway * 0.5);
  add("spine_03", -breathe * 0.8, 0, sway * 0.5);
  add("clavicle_l", 0, 0, breathe * 0.6);
  add("clavicle_r", 0, 0, -breathe * 0.6);
  add("neck_01", breathe * 0.5, sway * 0.6, -sway * 0.4);
  add("head", breathe * 0.4, sway * 0.5, -sway * 0.3);
  add("upperarm_l", 0, 0, -breathe * 0.5);
  add("upperarm_r", 0, 0, breathe * 0.5);
}
