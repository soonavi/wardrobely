/** Garment detail images and open fronts: the parts that can be wrong without looking wrong in a type check. */
import * as fs from "fs";
import * as path from "path";
import * as THREE from "three";

import { DEFAULT_CUSTOMIZATION } from "../../../creator/customization";
import { applyGarmentDetail, detailTextures, parseDetail, patchMaterial } from "../garmentDetail";
import { openSwing, parseFronts } from "../garmentOpen";
import { applyHumanLook, buildHumanLook } from "../humanLook";
import { HumanRig, type HumanManifest } from "../humanRig";
import { texturesFor } from "../humanSurface";
import { patchLinks, relaxPatch } from "../relaxPatch";
import { loadAvatarScene, readGltfJson } from "./loadAvatar";

const ASSETS = path.resolve(__dirname, "../../../../../assets/avatar");
const hook = fs.readFileSync(path.resolve(__dirname, "../useHumanTextures.ts"), "utf8");
const manifest = readGltfJson().json.scenes[0].extras?.selv as HumanManifest;

const compile = (material: THREE.Material) => {
  const { physical } = THREE.ShaderLib;
  const shader = { uniforms: {} as Record<string, unknown>, vertexShader: physical.vertexShader, fragmentShader: physical.fragmentShader };
  material.onBeforeCompile(shader as never, null as never);
  return shader;
};

describe("parseDetail", () => {
  it("takes what the build writes and refuses the rest", () => {
    expect(parseDetail({ map: "cloth_tee" })).toEqual({ map: "cloth_tee", relief: 1, shade: 1, trim: undefined, trimRoughness: 0.5 });
    expect(parseDetail({ map: "cloth_tee", relief: "strong", trim: "#fff" })).toMatchObject({ relief: 1, trim: "#fff" });
    for (const bad of [null, undefined, "cloth_tee", {}, { map: "" }, { map: 3 }]) expect(parseDetail(bad)).toBeNull();
  });
});

describe("patchMaterial", () => {
  it("stacks edits, adds each once, and gives each stack its own program", () => {
    const m = new THREE.MeshStandardMaterial();
    const tag = (name: string) => patchMaterial(m, name, () => ({ [name]: { value: 0 } }), (s) => {
      s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>\n// ${name}`);
    });
    const first = tag("one");
    const alone = m.customProgramCacheKey();
    tag("two");
    expect(tag("one")).toBe(first);
    expect(m.customProgramCacheKey()).not.toBe(alone);
    const shader = compile(m);
    expect(shader.fragmentShader.match(/\/\/ one/g)).toHaveLength(1);
    expect(shader.fragmentShader).toContain("// two");
    expect(Object.keys(shader.uniforms)).toEqual(["one", "two"]);
  });
});

describe("openSwing", () => {
  // two fronts, each: edge and side seam, at collar and hem
  const positions = Float32Array.from([0.01, 1.4, 0.1, 0.2, 1.4, 0, 0.01, 0.8, 0.1, 0.2, 0.8, 0, -0.01, 1.4, 0.1, -0.2, 1.4, 0, -0.01, 0.8, 0.1, -0.2, 0.8, 0, 0, 1, -0.1]);
  const swing = openSwing({ positions } as never, [4, 4]);

  it("moves each front to its own side, most at the hem, and nothing else", () => {
    expect(swing[2 * 3]).toBeGreaterThan(0.07);
    expect(swing[6 * 3]).toBeLessThan(-0.07);
    expect(Math.abs(swing[0])).toBeLessThan(0.02);
    expect(Math.abs(swing[3 * 3])).toBeLessThan(0.001);
    expect(Array.from(swing.slice(24))).toEqual([0, 0, 0]);
  });

  it("ignores extras that are not two counts", () => {
    expect(parseFronts([4, 4])).toEqual([4, 4]);
    for (const bad of [undefined, [4], [0, 0], [-1, 3], ["4", 4]]) expect(parseFronts(bad)).toBeNull();
  });
});

describe("relaxPatch", () => {
  // a flat 7 x 7 sheet with a spike in the middle
  const size = 7;
  const at = (x: number, y: number) => y * size + x;
  const index: number[] = [];
  for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) index.push(at(x, y), at(x + 1, y), at(x, y + 1), at(x + 1, y), at(x + 1, y + 1), at(x, y + 1));
  const sheet = () => Float32Array.from({ length: size * size * 3 }, (_, i) => {
    const v = Math.floor(i / 3);
    return i % 3 === 0 ? v % size : i % 3 === 1 ? Math.floor(v / size) : v === at(3, 3) ? 1 : 0;
  });

  it("takes a point down and leaves what it was not given alone", () => {
    const p = sheet();
    relaxPatch(p, patchLinks(index, at(0, 5)), 12);
    expect(p[at(3, 3) * 3 + 2]).toBeLessThan(0.35);
    expect(Array.from(p.slice(at(0, 5) * 3))).toEqual(Array.from(sheet().slice(at(0, 5) * 3)));
  });

  it("keeps an open edge on its own line", () => {
    const { start, links } = patchLinks(index, size);
    expect(Array.from(links.slice(start[3], start[4])).sort()).toEqual([2, 4]);
  });
});

describe("in the asset", () => {
  jest.setTimeout(60_000);
  const wearing = (name: string, category: string) => buildHumanLook(DEFAULT_CUSTOMIZATION, {
    top: { color: "#fff", name: "White tee", category: "top" },
    [category === "outerwear" ? "outer" : "top"]: { color: "#123456", name, category },
  });

  it("every garment that names an image has it bundled", () => {
    const maps = manifest.parts.flatMap((p) => parseDetail(p.detail)?.map ?? []);
    expect(maps.length).toBeGreaterThanOrEqual(9);
    for (const map of maps) {
      expect(hook).toContain(`${map}: require("../../../../assets/avatar/${map}.jpg")`);
      expect(fs.existsSync(path.join(ASSETS, `${map}.jpg`))).toBe(true);
    }
  });

  it("draws plainly without its image, picks it up, and keeps the wearer's colour", async () => {
    const rig = new HumanRig(await loadAvatarScene());
    rig.isolateMaterials();
    const look = wearing("Wool coat", "outerwear");
    applyHumanLook(rig, look);
    const material = rig.parts.get("G_coat")!.material as THREE.MeshStandardMaterial;
    const uniforms = compile(material).uniforms as Record<string, { value: unknown }>;
    expect(uniforms.uDetailOn.value).toBe(0);
    expect(detailTextures(rig, look.worn)).toEqual(expect.arrayContaining(["cloth_tee", "cloth_coat"]));
    expect(texturesFor(rig, look.surface, look.worn)).toContain("cloth_coat");
    applyGarmentDetail(rig, new Map([["cloth_coat", new THREE.Texture()]]));
    expect(uniforms.uDetailOn.value).toBe(1);
    expect(material.color.getHexString()).toBe("123456");
    // Worn over a tee it hangs open, front by front.
    expect(uniforms.uOpen.value).toBe(1);
    expect(rig.parts.get("G_coat")!.geometry.getAttribute("aSwing")).toBeDefined();
  });

  it("keeps the base layer on under a coat worn alone", () => {
    const look = buildHumanLook(DEFAULT_CUSTOMIZATION, { outer: { color: "#123456", name: "Wool coat", category: "outerwear" } });
    expect(look.worn).toEqual(expect.arrayContaining(["G_base_top", "G_coat"]));
  });

  it("edits lines three.js still has", () => {
    for (const chunk of ["alphamap_fragment", "roughnessmap_fragment", "normal_fragment_maps"]) {
      expect(THREE.ShaderLib.physical.fragmentShader).toContain(`#include <${chunk}>`);
    }
  });
});
