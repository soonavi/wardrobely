/** Cloth: the right one for a name, its images bundled, and worn without disturbing photos or open coats. */
import * as fs from "fs";
import * as path from "path";
import * as THREE from "three";

import { DEFAULT_CUSTOMIZATION } from "../../../creator/customization";
import { chooseFabric, FABRICS } from "../fabricChoice";
import { FABRIC_LIBRARY, RUMPLE_MAP, fabricTextures } from "../fabricLibrary";
import { denimWearAt, wornFabricTextures, type LegJoints } from "../fabricSurface";
import { applyHumanLook, buildHumanLook } from "../humanLook";
import { HumanRig } from "../humanRig";
import { prepareTexture } from "../humanSurface";
import { loadAvatarScene } from "./loadAvatar";

const ASSETS = path.resolve(__dirname, "../../../../../assets/avatar");
const hook = fs.readFileSync(path.resolve(__dirname, "../useHumanTextures.ts"), "utf8");

describe("chooseFabric", () => {
  it.each([
    ["jeans", "Blue jeans", "denim"],
    ["trousers", "Corduroy trousers", "corduroy"],
    ["trousers", "Brown cords", "corduroy"],
    ["shirt", "Linen shirt", "linen"],
    ["shirt", "White shirt", "poplin"],
    ["shirt", "Oxford shirt", "oxford"],
    ["jacket", "Leather biker jacket", "leather"],
    ["jacket", "Fleece-lined denim jacket", "denim"],
    ["jacket", "Wool coat with leather collar", "wool"],
    ["jacket", "Bomber jacket", "nylon"],
    ["sweater", "Cable knit sweater", "chunky"],
    ["sweater", "Wool sweater", "knit"],
    ["coat", "Teddy coat", "teddy"],
    ["boots", "Suede boots", "suede"],
    ["sneakers", "Running shoes", "mesh"],
    ["dress_midi", "Silk dress", "satin"],
    ["necklace", "Velvet choker", "metal"],
    ["tee", null, "jersey"],
  ] as const)("%s called %p is %s", (template, name, fabric) => {
    expect(chooseFabric({ template, name }).fabric).toBe(fabric);
  });

  it("wears pale jeans more than raw or black ones, and nothing else at all", () => {
    const wear = (name: string, color: string) => chooseFabric({ template: "jeans", name, color }).wear;
    expect(wear("Vintage jeans", "#7A9CC4")).toBeGreaterThan(wear("Jeans", "#3E5C86"));
    expect(wear("Jeans", "#3E5C86")).toBeGreaterThan(wear("Raw jeans", "#1F2A44"));
    expect(chooseFabric({ template: "tee", name: "Worn vintage tee" }).wear).toBe(0);
  });

  it("knits grey sweatshirts as marl", () => {
    expect(chooseFabric({ template: "hoodie", name: "Hoodie", color: "#8E9196" }).fabric).toBe("marl");
    expect(chooseFabric({ template: "hoodie", name: "Hoodie", color: "#1F2024" }).fabric).toBe("sweat");
  });
});

describe("the fabric library", () => {
  it("bundles every image it names, small enough and in a form a phone reads", () => {
    let total = 0;
    for (const name of fabricTextures(FABRICS)) {
      expect(hook).toContain(`${name}: require("../../../../assets/avatar/${name}.jpg")`);
      const bytes = fs.readFileSync(path.join(ASSETS, `${name}.jpg`));
      total += bytes.length;
      expect(bytes.includes(Buffer.from([0xff, 0xc2, 0x00, 0x11]))).toBe(false); // progressive
    }
    expect(total).toBeLessThan(8e6);
  });

  it("asks only for what is worn, creases included", () => {
    const look = buildHumanLook(DEFAULT_CUSTOMIZATION, { bottom: { category: "bottom", name: "Jeans", color: "#3E5C86" } });
    expect(wornFabricTextures(look).sort()).toEqual([FABRIC_LIBRARY.denim.map, FABRIC_LIBRARY.stretch.map, RUMPLE_MAP].sort());
  });

  it("tiles cloth but not skin", () => {
    const cloth = new THREE.Texture(), skin = new THREE.Texture();
    prepareTexture("fabric_denim", cloth);
    prepareTexture("skin_light_f", skin);
    expect(cloth.wrapS).toBe(THREE.RepeatWrapping);
    expect(cloth.colorSpace).toBe(THREE.NoColorSpace);
    expect(skin.wrapS).toBe(THREE.ClampToEdgeWrapping);
  });
});

describe("denimWearAt", () => {
  const leg: LegJoints = { hip: [0.1, 0.9, 0], knee: [0.11, 0.5, 0], ankle: [0.12, 0.08, -0.02] };
  it("fades the thigh and knee, not the side seam or the hem, alike on both legs", () => {
    const thigh = denimWearAt([0.1, 0.74, 0.09], leg);
    expect(thigh).toBeGreaterThan(0.8);
    expect(denimWearAt([-0.1, 0.74, 0.09], leg)).toBeCloseTo(thigh);
    expect(denimWearAt([0.11, 0.5, 0.07], leg)).toBeGreaterThan(0.5);
    expect(denimWearAt([0.2, 0.74, 0], leg)).toBeLessThan(0.05);
    expect(denimWearAt([0.12, 0.1, 0.05], leg)).toBeLessThan(0.05);
  });
});

describe("wearing it", () => {
  jest.setTimeout(60_000);

  it("draws without images, picks them up, and changes cloth without changing program", async () => {
    const rig = new HumanRig(await loadAvatarScene());
    rig.isolateMaterials();
    const dress = (name: string, textures?: Map<string, THREE.Texture>) => {
      const look = buildHumanLook(DEFAULT_CUSTOMIZATION, { top: { category: "top", name, color: "#336699" } });
      applyHumanLook(rig, look, undefined, textures);
      const mesh = rig.parts.get(look.garments[0].part)!;
      return { mesh, material: mesh.material as THREE.MeshStandardMaterial };
    };
    const uniforms = (m: THREE.Material) => m.userData.patches.find((p: { key: string }) => p.key === "selv-fabric").uniforms;

    const { mesh, material } = dress("Cotton t-shirt");
    expect(uniforms(material).uHas.value.toArray()).toEqual([0, 0]);
    expect(mesh.geometry.getAttribute("aGrain").count).toBe(mesh.geometry.getAttribute("position").count);
    expect(material.color.getHexString()).toBe("336699");
    const key = material.customProgramCacheKey();

    const textures = new Map(fabricTextures(FABRICS).map((n) => [n, new THREE.Texture()]));
    dress("Leather t-shirt", textures);
    expect(uniforms(material).uWeave.value).toBe(textures.get("fabric_leather"));
    expect(material.roughness).toBe(FABRIC_LIBRARY.leather.roughness);
    expect(material.customProgramCacheKey()).toBe(key);
    // Every anchor the cloth hangs its shader on is still in three's.
    const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.physical.vertexShader, fragmentShader: THREE.ShaderLib.physical.fragmentShader };
    material.onBeforeCompile(shader as never, null as never);
    expect(shader.vertexShader).toContain("vGrain = aGrain;");
    for (const piece of ["layAll();", "clothTilt + creaseTilt", "uDye.z", "float graze"]) expect(shader.fragmentShader).toContain(piece);
    // Vertex colour is declared after "common": using it any earlier does not compile, and only shoes have it.
    const f = shader.fragmentShader;
    expect(f.indexOf("vColor.a")).toBeGreaterThan(f.indexOf("#include <color_pars_fragment>"));
    rig.dispose();
  });
});
