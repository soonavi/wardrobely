// Preview-side glue: runs the app's real avatar runtime inside the headless
// viewer. Bundled with esbuild (three stays external and comes from the
// viewer's import map), so a preview render exercises the shipped code path:
// CPU shape baking, surface-bound parts, skeleton re-seating, posing.
import { HumanRig, OPTIONAL_KINDS } from "../../../app/src/features/avatar3d/human/humanRig";
import { DEFAULT_HUMAN_SHAPE, resolveShapeWeights, type HumanShape } from "../../../app/src/features/avatar3d/human/humanShape";
import { applyHumanLook, buildHumanLook, type HumanEquipped } from "../../../app/src/features/avatar3d/human/humanLook";
import { fabricTextures } from "../../../app/src/features/avatar3d/human/fabricLibrary";
import { FABRICS } from "../../../app/src/features/avatar3d/human/fabricChoice";
import { detailTextures } from "../../../app/src/features/avatar3d/human/garmentDetail";
import { prepareTexture } from "../../../app/src/features/avatar3d/human/humanSurface";
import { installStudio } from "../../../app/src/features/avatar3d/human/studioSet";
import type { StudioQuality } from "../../../app/src/features/avatar3d/human/studioQuality";
import { colors } from "../../../app/src/lib/theme";
import { DEFAULT_CUSTOMIZATION, type Customization } from "../../../app/src/features/creator/customization";
import { REST_POSE, stanceFor } from "../../../app/src/features/avatar3d/human/humanPose";

type Shot = {
  shape?: Partial<HumanShape>;
  weights?: Record<string, number>;
  /** Part names (or kind:<kind>) to show. Default: everything the manifest marks visible. */
  show?: string[];
  hide?: string[];
  /** role -> hex, e.g. { skin: "#C68A5F", hair: "#3B2A1F", iris: "#3E6FA8" } */
  look?: Record<string, string>;
  /** part name -> hex */
  colors?: Record<string, string>;
  pose?: "rest" | "stance";
  /** Which of the app's sets to stand on, and what device to pretend to be. */
  stage?: "plain" | "paper";
  quality?: StudioQuality;
  /** Dress the avatar the way the app does, from a character and an outfit. Replaces show, shape and colours. */
  wear?: { character?: Partial<Customization>; outfit?: HumanEquipped; heightCm?: number; weightKg?: number };
};

let rig: HumanRig | null = null;

const textures = new Map<string, any>();

let relight: (shot: Shot) => void = () => {};

/** The app's own studio: the creator's plain one, or with `stage: "paper"` the try-on's and viewer's. */
export function light(scene: any, renderer: any) {
  let remove: (() => void) | null = null;
  let key = "";
  relight = ({ stage, quality = "high" }) => {
    if (key === `${stage} ${quality}`) return;
    key = `${stage} ${quality}`;
    remove?.();
    remove = installStudio(renderer, scene, { quality, background: colors.bg, paper: stage === "paper" });
  };
  relight({});
}

export async function init(root: any, THREE: any) {
  rig = new HumanRig(root);
  rig.isolateMaterials();
  const names = new Set(["light_f", "light_m", "dark_f", "dark_m", "masks", "age"].map((n) => `skin_${n}`).concat("face_details"));
  for (const part of rig.manifest.parts) if (part.texture) names.add(String(part.texture));
  for (const name of fabricTextures(FABRICS)) names.add(name);
  for (const name of detailTextures(rig, Array.from(rig.parts.keys()))) names.add(name);
  await Promise.all(Array.from(names, async (name) => {
    const texture = await new THREE.TextureLoader().loadAsync(`/tex/${name}.jpg`);
    prepareTexture(name, texture);
    textures.set(name, texture);
  }));
  return { targets: rig.targetNames, parts: Array.from(rig.parts.keys()) };
}

export function applyShot(_root: any, shot: Shot, THREE: any) {
  if (!rig) throw new Error("runtime not initialised");
  const r = rig;
  relight(shot);
  if (shot.wear) {
    const { character, outfit, heightCm, weightKg } = shot.wear;
    const look = buildHumanLook({ ...DEFAULT_CUSTOMIZATION, ...character }, outfit, { heightCm: heightCm ?? null, weightKg: weightKg ?? null });
    const report = applyHumanLook(r, look, undefined, textures);
    r.setPose(stanceFor(look.worn, resolveShapeWeights(look.shape, r.manifest)));
    return { statureCm: Math.round(r.statureMetres * 1000) / 10, ...report };
  }
  const kindOf = (name: string) => r.partInfo.get(name)?.kind ?? "";
  const matches = (name: string, list: string[]) =>
    list.some((s) => s === name || (s.startsWith("kind:") && kindOf(name) === s.slice(5)) || (s.endsWith("*") && name.startsWith(s.slice(0, -1))));

  const worn: string[] = [];
  for (const name of r.parts.keys()) {
    const info = r.partInfo.get(name);
    let visible = info ? info.visible !== false : true;
    if (shot.show && OPTIONAL_KINDS.includes(kindOf(name) as any)) visible = matches(name, shot.show);
    if (shot.hide && matches(name, shot.hide)) visible = false;
    if (OPTIONAL_KINDS.includes(kindOf(name) as any)) {
      if (visible) worn.push(name);
    } else r.setPartVisible(name, visible);
  }
  r.setWorn(worn);

  const weights = shot.weights ?? resolveShapeWeights({ ...DEFAULT_HUMAN_SHAPE, ...(shot.shape ?? {}) }, r.manifest);
  const { unknown } = r.setShape(weights);

  for (const [role, hex] of Object.entries(shot.look ?? {})) {
    for (const m of r.materialsByRole(role)) m.color.set(hex);
  }
  for (const [name, hex] of Object.entries(shot.colors ?? {})) {
    const mesh = r.parts.get(name);
    if (mesh) (mesh.material as any).color.set(hex);
  }
  r.setPose(shot.pose === "rest" ? REST_POSE : stanceFor(worn, weights));
  return { statureCm: Math.round(r.statureMetres * 1000) / 10, unknown, weights };
}
