/** The avatar's images: chosen right, all bundled, and applied without breaking anything while they load. */
import * as fs from "fs";
import * as path from "path";
import * as THREE from "three";

import { DEFAULT_CUSTOMIZATION, HAIR_STYLES, SKIN_TONES } from "../../../creator/customization";
import { applyHumanLook, buildHumanLook } from "../humanLook";
import { HumanRig, type HumanManifest } from "../humanRig";
import { surfaceFor, texturesFor } from "../humanSurface";
import { loadAvatarScene, readGltfJson } from "./loadAvatar";

const ASSETS = path.resolve(__dirname, "../../../../../assets/avatar");
const hook = fs.readFileSync(path.resolve(__dirname, "../useHumanTextures.ts"), "utf8");
const manifest = readGltfJson().json.scenes[0].extras?.selv as HumanManifest;

const body = (frame: number) => ({ ...DEFAULT_CUSTOMIZATION.body, frame });

/** Width and height from a JPG's frame header; throws on a progressive one. */
function jpgSize(file: string): [number, number] {
  const b = fs.readFileSync(file);
  for (let i = 2; i < b.length; ) {
    const marker = b[i + 1];
    if (marker === 0xc0 || marker === 0xc1) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    if (marker === 0xc2) throw new Error(`${file} is progressive`);
    i += 2 + b.readUInt16BE(i + 2);
  }
  throw new Error(`${file} has no frame header`);
}

describe("surfaceFor", () => {
  it("picks the photo nearest the wearer's tone and build", () => {
    expect(surfaceFor({ ...DEFAULT_CUSTOMIZATION, skinTone: "#FCE4D2", body: body(-1) }).skin).toBe("skin_light_f");
    expect(surfaceFor({ ...DEFAULT_CUSTOMIZATION, skinTone: "#3C2116", body: body(1) }).skin).toBe("skin_dark_m");
    const photos = SKIN_TONES.map((t) => surfaceFor({ ...DEFAULT_CUSTOMIZATION, skinTone: t.hex }).skin);
    expect(new Set(photos).size).toBe(2);
  });
});

describe("the bundled images", () => {
  it("covers every image any look can ask for", () => {
    const wanted = new Set(["skin_light_f", "skin_light_m", "skin_dark_f", "skin_dark_m", "skin_masks", "skin_age", "face_details"]);
    for (const part of manifest.parts) if (part.texture) wanted.add(String(part.texture));
    for (const { id } of HAIR_STYLES) {
      if (id === "bald" || id === "buzz") continue;
      expect(manifest.parts.find((p) => p.name === `Hair_${id}`)?.texture).toBeTruthy();
    }
    for (const name of wanted) {
      expect(hook).toContain(`${name}: require("../../../../assets/avatar/${name}.jpg")`);
      // Powers of two, inside the 2K budget, and in a form a phone's decoder reads.
      const [w, h] = jpgSize(path.join(ASSETS, `${name}.jpg`));
      expect([512, 1024, 2048]).toContain(w);
      expect(h).toBe(w);
    }
  });
});

describe("applying them", () => {
  jest.setTimeout(60_000);

  it("draws plainly without images, then picks them up", async () => {
    const rig = new HumanRig(await loadAvatarScene());
    rig.isolateMaterials();
    const look = buildHumanLook({ ...DEFAULT_CUSTOMIZATION, hairStyle: "bob" });
    applyHumanLook(rig, look);
    const skin = rig.materialsByRole("skin")[0];
    expect(skin.userData.surface.uOn.value).toBe(0);

    const names = texturesFor(rig, look.surface, look.worn);
    expect(names).toContain("hair_bob02");
    applyHumanLook(rig, look, undefined, new Map(names.map((n) => [n, new THREE.Texture()])));
    expect(skin.userData.surface.uOn.value).toBe(1);
    const hair = rig.parts.get("Hair_bob")!;
    const ends = hair.userData.wisps as THREE.SkinnedMesh;
    expect(ends.visible).toBe(true);
    // The soft ends must follow the same reshaped hair, not a stale copy.
    expect(ends.geometry).toBe(hair.geometry);
  });

  it("ages the skin only as far as the Age slider asks, on the right build's face", async () => {
    const rig = new HumanRig(await loadAvatarScene());
    rig.isolateMaterials();
    const aged = (age: number, frame: number, loaded = true) => {
      const look = buildHumanLook({ ...DEFAULT_CUSTOMIZATION, body: body(frame), face: { blend: [0, 0, 0], sliders: { age } } });
      const names = texturesFor(rig, look.surface, look.worn);
      const have = names.filter((n) => loaded || n !== "skin_age");
      applyHumanLook(rig, look, undefined, new Map(have.map((n) => [n, new THREE.Texture()])));
      const { uLines } = rig.materialsByRole("skin")[0].userData.surface;
      return { asks: names.includes("skin_age"), lines: uLines.value.toArray() };
    };
    expect(aged(0, -1)).toEqual({ asks: false, lines: [0, 0] });
    expect(aged(-1, -1)).toEqual({ asks: false, lines: [0, 0] });
    expect(aged(0.5, -1)).toEqual({ asks: true, lines: [0.5, 0] });
    expect(aged(1, 1)).toEqual({ asks: true, lines: [0, 1] });
    // Until the image arrives there is nothing to draw the lines from.
    expect(aged(1, 1, false).lines).toEqual([0, 0]);
  });

  it("finds the lines of three's shaders it edits", () => {
    // onBeforeCompile replaces by text; an upgrade that renames one would fail silently.
    const { physical } = THREE.ShaderLib;
    for (const chunk of ["common", "color_fragment", "roughnessmap_fragment", "normal_fragment_begin", "normal_fragment_maps", "lights_physical_pars_fragment", "lights_physical_fragment"]) {
      expect(physical.fragmentShader).toContain(`#include <${chunk}>`);
    }
    expect(THREE.ShaderChunk.lights_physical_pars_fragment).toContain("reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );");
    expect(THREE.ShaderChunk.normal_fragment_begin).toContain("normal *= faceDirection;");
    expect(THREE.ShaderChunk.lights_physical_fragment).toContain("material.specularColor");
  });
});
