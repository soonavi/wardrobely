/**
 * humanSurface — what makes the body look like a person rather than a
 * mannequin: photographed skin tinted to the wearer's tone, light that bleeds
 * softly through it, strand-textured hair, and real brows, lashes and irises.
 *
 * The images are made by `tools/avatar-build` (see its `textures.py` for what
 * each channel holds). Everything still draws, plainer, while they load or if
 * a device cannot read one. three.js only: the headless preview runs this too.
 */
import * as THREE from "three";

import type { Customization } from "../../creator/customization";
import { detailTextures } from "./garmentDetail";
import { BEARD_COLOR, BEARD_NORMAL, BEARD_UNIFORMS, beardStyle } from "./humanBeard";
import type { HumanRig } from "./humanRig";

/** Linear value the skin images store for "exactly the wearer's tone". Matches K in textures.py. */
const SKIN_K = 0.3;

export type HumanTextureName = string;
export type HumanTextures = ReadonlyMap<HumanTextureName, THREE.Texture>;

export type HumanSurface = {
  skin: HumanTextureName;
  /** 0..1 of the lines an old face has. */
  age: number;
  /** 0..1 of each painted-on hair, in the wearer's own colours. */
  scalp: number;
  beard: number;
  goatee: number;
  mustache: number;
};

const SCALP: Record<string, number> = { bald: 0, buzz: 1 };
/** Full beard, goatee, mustache. */
const BEARD: Record<string, [number, number, number]> = {
  stubble: [0.5, 0, 0], mustache: [0, 0, 1.2], goatee: [0, 1.2, 0], full: [1.3, 1.2, 1.2],
};

function luminance(hex: string): number {
  const c = new THREE.Color();
  try {
    c.set(hex);
  } catch {
    return 0.4;
  }
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

export function surfaceFor(c: Customization): HumanSurface {
  const tone = luminance(c.skinTone) < 0.2 ? "dark" : "light";
  const [beard, goatee, mustache] = BEARD[c.facialHair] ?? [0, 0, 0];
  const age = Math.min(1, Math.max(0, c.face?.sliders.age ?? 0));
  return { age, skin: `skin_${tone}_${(c.body?.frame ?? 0) > 0 ? "m" : "f"}`, scalp: SCALP[c.hairStyle] ?? 0.7, beard, goatee, mustache };
}

/** Every image a look needs. */
export function texturesFor(rig: HumanRig, surface: HumanSurface, worn: readonly string[]): HumanTextureName[] {
  const hair = worn.flatMap((name) => (rig.partInfo.get(name)?.texture as string | undefined) ?? []);
  return [surface.skin, "skin_masks", "face_details", ...(surface.age > 0 ? ["skin_age"] : []), ...hair, ...detailTextures(rig, worn)];
}

/** Settings an image needs before its first upload. */
export function prepareTexture(name: HumanTextureName, texture: THREE.Texture): void {
  texture.colorSpace = /^skin_(light|dark)/.test(name) ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  // Cloth is a tile; everything else is a sheet.
  const tiled = name.startsWith("fabric_");
  texture.wrapS = texture.wrapT = tiled ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = tiled ? 8 : 4;
  texture.needsUpdate = true;
}

type Uniforms = Record<string, { value: unknown }>;

/** Patch a material once; afterwards only its uniforms change. */
function patch(material: THREE.Material, key: string, make: () => Uniforms, edit: (s: { vertexShader: string; fragmentShader: string }) => void): Uniforms {
  const known = material.userData.surface as Uniforms | undefined;
  if (known) return known;
  const uniforms = make();
  material.userData.surface = uniforms;
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vPic;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvPic = vec2(uv.x, 1.0 - uv.y);");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec2 vPic;");
    edit(shader);
  };
  material.customProgramCacheKey = () => key;
  material.needsUpdate = true;
  return uniforms;
}

/** Where the lines of age sit in the skin image: corner and size. Matches AGE_* in textures.py. */
const AGE = { xy: "vec2(0.732421875, 0.380859375)", z: "0.25" };

/** Diffuse light that wraps past the terminator, red furthest, as it does through flesh. */
const FLESH_LIGHT = "uniform float uDeep;\n" + THREE.ShaderChunk.lights_physical_pars_fragment.replace(
  "reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );",
  `vec3 bleed = vec3( 0.32, 0.13, 0.08 ) * uDeep;
	vec3 soft = saturate( ( dot( geometryNormal, directLight.direction ) + bleed ) / ( 1.0 + bleed ) );
	reflectedLight.directDiffuse += soft * directLight.color * BRDF_Lambert( material.diffuseColor );`
);

/** The edge of a shadow on skin glows red: light gets in beside it and comes out. */
const FLESH_SHADOW = "pow( vec3( $1 ), mix( vec3( 1.0 ), vec3( 0.62, 0.92, 1.0 ), uDeep ) )";
/** Light finds its way between strands. */
const STRAND_SHADOW = "mix( 0.45, 1.0, $1 )";
/** Read when a material compiles, because the studio edits the same chunk. */
const lightsWith = (shadow: string) => THREE.ShaderChunk.lights_fragment_begin.replace(
  /directLight\.color \*= (\( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap.*?: 1\.0);/,
  `directLight.color *= ${shadow};`
);

const skin = (material: THREE.MeshStandardMaterial) =>
  patch(
    material,
    "selv-skin",
    () => ({
      uSkin: { value: null }, uMasks: { value: null }, uOn: { value: 0 },
      uHair: { value: new THREE.Color() }, uBeardColor: { value: new THREE.Color() }, uPaint: { value: new THREE.Vector4() }, uDeep: { value: 1 },
      uAge: { value: null }, uLines: { value: new THREE.Vector2() },
    }),
    (shader) => {
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", `#include <common>
          uniform sampler2D uSkin; uniform sampler2D uMasks; uniform float uOn;
          uniform vec3 uHair; uniform vec3 uBeardColor; uniform vec4 uPaint; float stubble;
          const vec2 MOUTH = vec2(0.906, 0.508);
          uniform sampler2D uAge; uniform vec2 uLines;
          // Stops darker or lighter that age makes the skin here. The image covers only the face.
          float aged(vec2 at) {
            vec2 q = (vec2(at.x, 1.0 - at.y) - AGE.xy) / AGE.z;
            vec2 inside = step(vec2(0.0), q) * step(q, vec2(1.0));
            return inside.x * inside.y * dot(texture2D(uAge, vec2(q.x, 1.0 - q.y)).rg - 0.5, uLines) * 3.0;
          }`.replace(/AGE\.(xy|z)/g, (_, k) => AGE[k as "xy" | "z"]))
        .replace("#include <lights_physical_pars_fragment>", FLESH_LIGHT)
        .replace("#include <lights_fragment_begin>", lightsWith(FLESH_SHADOW))
        // Skin reflects a little less than cloth or plastic.
        .replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\nmaterial.specularColor = vec3( 0.028 );\nmaterial.specularF90 = 0.25;")
        // A white room mirrored in deep skin turns it grey and rims the jaw.
        .replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
          reflectedLight.indirectSpecular *= mix( 0.45, 1.0, uDeep );
          reflectedLight.indirectDiffuse *= mix( 2.7, 1.42, uDeep );`)
        // The vertex colour is a stand-in for the photo's lips.
        .replace("#include <color_fragment>", `
          stubble = 0.0;
          if (uOn > 0.5) {
            vec3 photo = texture2D(uSkin, vPic).rgb / ${SKIN_K.toFixed(2)};
            vec3 grown = texture2D(uMasks, vPic).rgb;
            // The scalp and the mustache share a channel; the lip tells them apart.
            bool lip = all(lessThan(abs(vec2(vPic.x, 1.0 - vPic.y) - MOUTH), vec2(0.03, 0.05)));
            vec4 hairs = vec4(lip ? 0.0 : grown.r, grown.g, grown.b, lip ? grown.r : 0.0) * uPaint;
            diffuseColor.rgb *= photo * exp2(aged(vPic));
            diffuseColor.rgb = mix(diffuseColor.rgb, uHair * 0.8, min(hairs.r, 0.97));
            float beard = min(max(max(hairs.g, hairs.b), hairs.w), 0.95);
            diffuseColor.rgb = mix(diffuseColor.rgb, uBeardColor * 0.8, beard);
            stubble = max(hairs.r, beard);
          } else {
            #include <color_fragment>
          }`)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor = mix(roughness, 0.85, stubble);")
        // Pores and creases, from the photo's own shading.
        .replace("#include <normal_fragment_maps>", `
          if (uOn > 0.5) {
            vec2 dx = dFdx(vPic), dy = dFdy(vPic);
            float near = clamp(0.0016 / max(length(dx) + length(dy), 1e-6), 0.0, 1.0);
            float h = texture2D(uSkin, vPic).g;
            vec2 slope = vec2(texture2D(uSkin, vPic + dx).g - h, texture2D(uSkin, vPic + dy).g - h) * 0.0035 * near * uDeep;
            float line = aged(vPic);
            slope += vec2(aged(vPic + dx) - line, aged(vPic + dy) - line) * 0.0011 * near;
            vec3 px = dFdx(-vViewPosition), py = dFdy(-vViewPosition);
            vec3 r1 = cross(py, normal), r2 = cross(normal, px);
            float det = dot(px, r1) * faceDirection;
            normal = normalize(abs(det) * normal - sign(det) * (slope.x * r1 + slope.y * r2));
          }`);
    }
  );

/** Light glancing off hair picks up its colour. `sheen` scales it: coils scatter light, they do not shine. */
const hairShine = (sheen: string) => `#include <lights_physical_fragment>
        material.specularColor = ${sheen} * (0.012 + 0.16 * sqrt(diffuseColor.rgb) * (0.3 + dot(diffuseColor.rgb, vec3(0.6))));
        material.specularF90 = ${sheen};`;

const strands = (material: THREE.MeshStandardMaterial) =>
  patch(material, "selv-strands", () => ({ uMap: { value: null }, uOn: { value: 0 }, uSheen: { value: 1 } }), (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uMap; uniform float uOn; uniform float uSheen;")
      .replace("#include <color_fragment>", `#include <color_fragment>
        if (uOn > 0.5) {
          vec2 strand = texture2D(uMap, vPic).rg;
          diffuseColor.rgb *= 0.22 + 1.5 * strand.r * strand.r;
          diffuseColor.a = strand.g;
        }`)
      .replace("#include <roughnessmap_fragment>", "float roughnessFactor = 0.62;")
      .replace("#include <lights_fragment_begin>", lightsWith(STRAND_SHADOW))
      .replace("#include <lights_physical_fragment>", hairShine("uSheen"))
      // Cards are lit by the head they lie on, whichever side of one you see.
      .replace("#include <normal_fragment_begin>", THREE.ShaderChunk.normal_fragment_begin.replace("normal *= faceDirection;", ""));
  });

/** Hair casts the shadow of its strands, not of the cards they are drawn on. */
function strandShadow(rig: HumanRig, mesh: THREE.Object3D): Uniforms {
  const known = mesh.customDepthMaterial?.userData.surface as Uniforms | undefined;
  if (known) return known;
  const depth = rig.own(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }));
  mesh.customDepthMaterial = depth;
  return patch(depth, "selv-strand-shadow", () => ({ uMap: { value: null }, uOn: { value: 0 } }), (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uMap; uniform float uOn;")
      .replace("#include <alphatest_fragment>", "if (uOn > 0.5) diffuseColor.a = texture2D(uMap, vPic).g;\n#include <alphatest_fragment>");
  });
}

/** Brows and lashes: opacity from the sheet, one colour. */
const tufts = (material: THREE.MeshStandardMaterial) =>
  patch(material, "selv-tufts", () => ({ uMap: { value: null }, uOn: { value: 0 } }), (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uMap; uniform float uOn;")
      .replace("#include <color_fragment>", "diffuseColor.a = uOn > 0.5 ? texture2D(uMap, vPic).g : 0.0;");
  });

const beard = (material: THREE.MeshStandardMaterial) =>
  patch(material, "selv-beard", () => ({ uMap: { value: null }, uOn: { value: 0 }, uDensity: { value: 1 } }), (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\n" + BEARD_UNIFORMS)
      .replace("#include <color_fragment>", BEARD_COLOR)
      // Lit by the face it grows on, whichever side of a lock you see.
      .replace("#include <normal_fragment_begin>", THREE.ShaderChunk.normal_fragment_begin.replace("normal *= faceDirection;", "") + BEARD_NORMAL)
      .replace("#include <lights_physical_fragment>", hairShine("1.0"));
  });

const iris = (material: THREE.MeshStandardMaterial) =>
  patch(material, "selv-iris", () => ({ uMap: { value: null }, uOn: { value: 0 } }), (shader) => {
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uMap; uniform float uOn;")
      .replace("#include <color_fragment>", `#include <color_fragment>
        if (uOn > 0.5) {
          float fibre = texture2D(uMap, vPic).r;
          diffuseColor.rgb *= fibre * fibre * 5.0;
        }`);
  });

/**
 * The solid pass keeps only strands that are mostly there, so hair sorts
 * against itself. This second pass blends in the fine ends it cut off.
 */
function wisps(rig: HumanRig, mesh: THREE.SkinnedMesh, solid: THREE.MeshStandardMaterial, map: THREE.Texture | undefined, sheen: number): void {
  let ends = mesh.userData.wisps as THREE.SkinnedMesh | undefined;
  if (!ends) {
    const m = rig.own(solid.clone());
    m.userData = {};
    m.transparent = true;
    m.depthWrite = false;
    m.alphaTest = 0.04;
    ends = new THREE.SkinnedMesh(mesh.geometry, m);
    ends.bind(mesh.skeleton, mesh.bindMatrix);
    ends.frustumCulled = false;
    ends.receiveShadow = true;
    ends.renderOrder = 2;
    mesh.userData.wisps = ends;
    mesh.add(ends);
  }
  ends.geometry = mesh.geometry;
  const m = ends.material as THREE.MeshStandardMaterial;
  m.color.copy(solid.color);
  const u = strands(m);
  u.uMap.value = map ?? null;
  u.uOn.value = map ? 1 : 0;
  u.uSheen.value = sheen;
  ends.visible = !!map;
}

/** Dress the rig's skin, hair and face in whichever of its images have arrived. */
export function applyHumanSurface(rig: HumanRig, surface: HumanSurface, colors: Record<string, THREE.Color>, textures?: HumanTextures): void {
  const set = (u: Uniforms, map: THREE.Texture | undefined) => {
    u.uMap.value = map ?? null;
    u.uOn.value = map ? 1 : 0;
  };
  const photo = textures?.get(surface.skin);
  const masks = textures?.get("skin_masks");
  const details = textures?.get("face_details");
  // Without its picture a beard is painted on the skin, coarser.
  const grown = Array.from(rig.parts).filter(([name, mesh]) => mesh.visible && rig.partInfo.get(name)?.kind === "beard" && textures?.get("beard"));
  const lines = textures?.get("skin_age");
  for (const m of rig.materialsByRole("skin")) {
    const u = skin(m);
    u.uSkin.value = photo ?? null;
    u.uMasks.value = masks ?? null;
    u.uOn.value = photo && masks ? 1 : 0;
    u.uAge.value = lines ?? null;
    const age = lines ? surface.age : 0;
    (u.uLines.value as THREE.Vector2).set(surface.skin.endsWith("_f") ? age : 0, surface.skin.endsWith("_m") ? age : 0);
    (u.uHair.value as THREE.Color).copy(colors.hair);
    (u.uBeardColor.value as THREE.Color).copy(colors.beard);
    (u.uPaint.value as THREE.Vector4).set(
      surface.scalp, ...(grown.length ? [0, 0, 0] as const : [surface.beard, surface.goatee, surface.mustache] as const)
    );
    // Dark skin scatters less light, and its creases read stronger.
    u.uDeep.value = surface.skin.includes("dark") ? 0.45 : 1;
    m.roughness = 0.52;
  }
  for (const m of rig.materialsByRole("iris")) set(iris(m), details);
  for (const role of ["brow", "lash"]) for (const m of rig.materialsByRole(role)) set(tufts(m), details);
  for (const [name, mesh] of rig.parts) {
    if (rig.partInfo.get(name)?.kind === "beard") {
      const m = mesh.material as THREE.MeshStandardMaterial;
      const style = beardStyle(String(rig.partInfo.get(name)?.id), colors.beard);
      const u = beard(m);
      set(u, textures?.get("beard"));
      u.uDensity.value = style.density;
      m.color.copy(style.tint);
      m.depthWrite = false;
      m.forceSinglePass = true;
      m.roughness = 0.62;
      continue;
    }
    const map = rig.partInfo.get(name)?.texture as string | undefined;
    if (!map || !mesh.visible) continue;
    const m = mesh.material as THREE.MeshStandardMaterial;
    const sheen = Number(rig.partInfo.get(name)?.sheen ?? 1);
    const u = strands(m);
    set(u, textures?.get(map));
    u.uSheen.value = sheen;
    set(strandShadow(rig, mesh), textures?.get(map));
    if (m.alphaTest !== 0.5) {
      m.alphaTest = 0.5;
      m.needsUpdate = true;
    }
    wisps(rig, mesh as THREE.SkinnedMesh, m, textures?.get(map), sheen);
  }
}
