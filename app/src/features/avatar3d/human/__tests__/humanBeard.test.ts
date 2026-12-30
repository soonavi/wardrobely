/** Beards: coloured right, drawn once, and still on the face whatever its shape. */
import * as THREE from "three";

import { DEFAULT_CUSTOMIZATION, FACIAL_HAIR_STYLES, type Customization } from "../../../creator/customization";
import { FACE_SLIDERS, STARTING_FACES, type FaceDetail } from "../../../creator/faceFeatures";
import { BEARD_COLOR, BEARD_NORMAL, BEARD_UNIFORMS, beardStyle } from "../humanBeard";
import { applyHumanLook, buildHumanLook } from "../humanLook";
import { HumanRig } from "../humanRig";
import { texturesFor } from "../humanSurface";
import { loadAvatarScene } from "./loadAvatar";

const STYLES = FACIAL_HAIR_STYLES.map((s) => s.id).filter((id) => id !== "none");

describe("beardStyle", () => {
  it("keeps a grown beard its own colour and leaves the given colour alone", () => {
    const red = new THREE.Color("#A8442A");
    expect(beardStyle("full", red).tint.getHex()).toBe(red.getHex());
    beardStyle("stubble", red);
    expect(red.getHexString()).toBe("a8442a");
  });

  it("makes stubble sparser, darker and greyer than the same hair grown out", () => {
    const saturation = (c: THREE.Color) => c.getHSL({ h: 0, s: 0, l: 0 }).s;
    for (const hex of ["#A8442A", "#E0C088", "#3B2A1F"]) {
      const full = beardStyle("full", new THREE.Color(hex));
      const stubble = beardStyle("stubble", new THREE.Color(hex));
      expect(stubble.density).toBeLessThan(full.density);
      expect(stubble.tint.r).toBeLessThan(full.tint.r);
      expect(saturation(stubble.tint)).toBeLessThan(saturation(full.tint));
    }
  });
});

describe("the beard shader", () => {
  it("declares the uniforms it reads, and nothing the skin's prelude already does", () => {
    for (const name of new Set((BEARD_COLOR + BEARD_NORMAL).match(/\bu[A-Z]\w+/g))) expect(BEARD_UNIFORMS).toContain(name);
    expect(BEARD_UNIFORMS).not.toContain("vPic");
  });
});

describe("beards on the avatar", () => {
  jest.setTimeout(120_000);

  let rig: HumanRig;
  beforeAll(async () => {
    rig = new HumanRig(await loadAvatarScene());
    rig.isolateMaterials();
  });

  const wear = (c: Partial<Customization>, withPictures = true) => {
    const look = buildHumanLook({ ...DEFAULT_CUSTOMIZATION, ...c });
    const names = texturesFor(rig, look.surface, look.worn).filter((n) => withPictures || n !== "beard");
    return applyHumanLook(rig, look, undefined, new Map(names.map((n) => [n, new THREE.Texture()])));
  };
  const painted = () => (rig.materialsByRole("skin")[0].userData.surface.uPaint.value as THREE.Vector4).toArray().slice(1);

  it("draws hair or paints the skin, never both", () => {
    for (const id of STYLES) {
      expect(wear({ facialHair: id }).missing).toEqual([]);
      const material = rig.parts.get(`Beard_${id}`)!.material as THREE.MeshStandardMaterial;
      expect(material.userData.surface.uOn.value).toBe(1);
      expect(painted()).toEqual([0, 0, 0]);

      wear({ facialHair: id }, false);
      expect(material.userData.surface.uOn.value).toBe(0);
      expect(Math.max(...painted())).toBeGreaterThan(0);
    }
    wear({ facialHair: "none" });
    for (const id of STYLES) expect(rig.parts.get(`Beard_${id}`)!.visible).toBe(false);
  });

  it("stays on the face for every starting face, slider and build", () => {
    const all = (v: number): FaceDetail => ({ blend: [0, 0, 0], sliders: Object.fromEntries(FACE_SLIDERS.map((s) => [s.key, v])) });
    const faces: FaceDetail[] = [...STARTING_FACES.map((f) => f.face), all(0.7), all(-0.7)];
    const builds = [{ frame: -1, volume: -1, height: 1 }, { frame: 1, volume: 1.6, height: -1 }];
    const v = new THREE.Vector3(), at = new THREE.Vector3();
    const seen = new Set<string>();
    for (const [i, face] of faces.entries()) {
      wear({ facialHair: "full", face, body: { ...DEFAULT_CUSTOMIZATION.body, ...builds[i % 2] } });
      const skin = rig.parts.get("Body")!.geometry.getAttribute("position");
      const beard = rig.parts.get("Beard_full")!.geometry.getAttribute("position");
      const depth = rig.parts.get("Beard_full")!.geometry.getAttribute("color");
      const box = new THREE.Box3().setFromBufferAttribute(beard as THREE.BufferAttribute).expandByScalar(0.03);
      const index = rig.parts.get("Body")!.geometry.getIndex()!;
      const near: THREE.Triangle[] = [];
      for (let k = 0; k < index.count; k += 3) {
        const t = new THREE.Triangle().setFromAttributeAndIndices(skin, index.getX(k), index.getX(k + 1), index.getX(k + 2));
        if (box.containsPoint(t.a)) near.push(t);
      }
      seen.add([box.min, box.max].map((p) => p.toArray().map((x) => x.toFixed(4))).join());
      let worst = 0;
      for (let k = 0; k < beard.count; k += 29) {
        v.fromBufferAttribute(beard, k);
        expect(Number.isFinite(v.x + v.y + v.z)).toBe(true);
        if (depth.getZ(k) > 0.35) continue; // the skin layer and the roots; tips stand off
        worst = Math.max(worst, near.reduce((d, t) => Math.min(d, t.closestPointToPoint(v, at).distanceTo(v)), Infinity));
      }
      expect(near.length).toBeGreaterThan(500);
      // A lock is up to 4.6 mm wide and rolled about its root, so its corners sit up to 2.7 mm off.
      expect({ face: i, onSkin: worst < 0.003 }).toEqual({ face: i, onSkin: true });
    }
    expect(seen.size).toBe(faces.length); // each face really did move it
  });
});
