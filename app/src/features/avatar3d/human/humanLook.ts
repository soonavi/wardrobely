/**
 * humanLook — turns "who this character is and what they have on" into what
 * the avatar asset understands: which parts are worn, what colour each role
 * and garment is, and what shape the body takes.
 *
 * Pure data in, pure data out (plus one function that applies it to a rig), so
 * the mapping is unit-testable without a renderer.
 */
import * as THREE from "three";

import type { Customization } from "../../creator/customization";
import type { EquippedGarments, GarmentVisual } from "../CharacterAvatar";
import { applyGarmentDetail } from "./garmentDetail";
import { planPhoto } from "./garmentPhoto";
import { applyBaseFabric, applyFabric } from "./fabricSurface";
import { applyGarmentPhoto, clearGarmentPhoto, setGarmentOpen } from "./garmentPhotoGpu";
import { pickGarmentTemplate, templatePartName, TEMPLATE_INFO, type GarmentTemplateId } from "./garmentTemplates";
import type { HumanRig } from "./humanRig";
import type { GarmentPhotos } from "./useGarmentPhotos";
import { applyHumanSurface, surfaceFor, type HumanSurface, type HumanTextures } from "./humanSurface";
import { DEFAULT_HUMAN_SHAPE, resolveShapeWeights, type EyeShapeId, type FaceShapeId, type HumanShape } from "./humanShape";

export type BodyMeasurements = { heightCm?: number | null; weightKg?: number | null };

/** What the mesh avatar can wear beyond the legacy slots: outerwear, and several accessories. */
export type HumanEquipped = Omit<EquippedGarments, "accessory"> & { outer?: GarmentVisual; accessories?: GarmentVisual[] };

export type WornGarment = { part: string; template: GarmentTemplateId; color: string; slot: string; name?: string | null; photoUrl?: string; open?: boolean };

export type HumanLook = {
  /** Names of every optional part to show. */
  worn: string[];
  /** Material role -> hex. */
  roleColors: Record<string, string>;
  garments: WornGarment[];
  shape: HumanShape;
  surface: HumanSurface;
  /** Equipped slots nothing in the asset can draw (an accessory whose name says nothing about its shape). */
  undrawn: string[];
};

/** The base layer is tonal and deliberately unbranded: it is underwear, not an outfit. */
export const BASE_LAYER_COLOR = "#DDD6CC";

// "buzz" is painted on the scalp; see humanSurface.
const HAIR_PARTS = new Set([
  "short", "sidePart", "bob", "longStraight", "wavy", "curly", "afro", "ponytail", "bun", "braids",
]);
const BROW_PARTS = new Set(["natural", "arched", "straight", "bold"]);
const BEARD_PARTS = new Set(["stubble", "mustache", "goatee", "full"]);
const FACES = new Set<FaceShapeId>(["oval", "round", "square", "heart", "long"]);
const EYES = new Set<EyeShapeId>(["almond", "round", "hooded", "upturned"]);

function finite(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

export function shapeFromCustomization(c: Customization, m?: BodyMeasurements | null): HumanShape {
  const b = c.body;
  const shape: HumanShape = {
    ...DEFAULT_HUMAN_SHAPE,
    frame: finite(b?.frame),
    height: finite(b?.height),
    volume: finite(b?.volume),
    chest: finite(b?.chest),
    waist: finite(b?.waist),
    hip: finite(b?.hip),
    shoulders: finite(b?.shoulders),
    muscle: finite(b?.muscle),
    // One "chest" slider: on a feminine frame it is mostly cup, on a masculine
    // one mostly ribcage. The resolver fades cup out as the frame goes masculine.
    cup: finite(b?.chest),
    face: FACES.has(c.faceShape as FaceShapeId) ? (c.faceShape as FaceShapeId) : "oval",
    eyes: EYES.has(c.eyeShape as EyeShapeId) ? (c.eyeShape as EyeShapeId) : "almond",
    features: c.face?.blend ?? [0, 0, 0],
    faceSliders: c.face?.sliders ?? {},
  };
  // Real measurements, when the person has given them, beat the sliders: the
  // point of entering your height is that the avatar is then that tall.
  if (m?.heightCm && m.heightCm > 0) shape.heightCm = m.heightCm;
  if (m?.weightKg && m.weightKg > 0) shape.weightKg = m.weightKg;
  return shape;
}

export function buildHumanLook(
  c: Customization,
  equipped?: HumanEquipped | null,
  measurements?: BodyMeasurements | null
): HumanLook {
  const worn: string[] = [];
  const undrawn: string[] = [];
  const garments: WornGarment[] = [];

  if (HAIR_PARTS.has(c.hairStyle)) worn.push(`Hair_${c.hairStyle}`);
  worn.push(`Brows_${BROW_PARTS.has(c.eyebrows) ? c.eyebrows : "natural"}`);
  if (BEARD_PARTS.has(c.facialHair)) worn.push(`Beard_${c.facialHair}`);
  if (c.accessories.includes("glasses")) worn.push("Acc_glasses");
  if (c.accessories.includes("earrings")) worn.push("Acc_earrings");

  let torsoCovered = false;
  let legsCovered = false;
  const add = (slot: "top" | "outer" | "bottom" | "shoes" | "accessory", visual: GarmentVisual | undefined) => {
    if (!visual) return;
    let template = pickGarmentTemplate({
      slot,
      category: visual.category ?? null,
      name: visual.name ?? null,
      long: visual.long,
    });
    if (!template) {
      undrawn.push(slot);
      return;
    }
    // Two hoodies are one mesh; the outer one becomes a jacket rather than vanish.
    if (slot === "outer" && garments.some((g) => g.template === template)) template = "jacket";
    const covers = TEMPLATE_INFO[template].covers;
    // Over something else, outerwear hangs open so you can see the something.
    const open = covers === "outer" && garments.some((g) => g.slot === "top");
    // A jacket shows what is under it at the neck, so it does not count.
    if (covers === "torso" || covers === "full") torsoCovered = true;
    if (covers === "legs") legsCovered = true;
    const part = templatePartName(template);
    if (garments.some((g) => g.part === part)) return;
    garments.push({ part, template, color: visual.color, slot, name: visual.name ?? null, photoUrl: visual.textureUrl, open });
  };
  add("bottom", equipped?.bottom);
  add("top", equipped?.top);
  add("outer", equipped?.outer);
  add("shoes", equipped?.shoes);
  for (const accessory of equipped?.accessories ?? []) add("accessory", accessory);
  // One pair of frames per face.
  if (garments.some((g) => g.template === "sunglasses")) {
    const own = worn.indexOf("Acc_glasses");
    if (own >= 0) worn.splice(own, 1);
  }

  // A dress and trousers cannot both be drawn without one cutting through the
  // other; the dress wins, as it does in the outfit resolver.
  const hasFull = garments.some((g) => TEMPLATE_INFO[g.template].covers === "full");
  const drawn = hasFull
    ? garments.filter((g) => !["legs", "skirt"].includes(TEMPLATE_INFO[g.template].covers))
    : garments;
  if (hasFull) legsCovered = false;

  if (!torsoCovered) worn.push("G_base_top");
  if (!legsCovered) worn.push("G_base_bottom");
  for (const g of drawn) worn.push(g.part);

  return {
    worn,
    garments: drawn,
    undrawn,
    shape: shapeFromCustomization(c, measurements),
    surface: surfaceFor(c),
    roleColors: {
      skin: c.skinTone,
      hair: c.hairColor,
      iris: c.eyeColor,
      brow: c.eyebrowColor,
      beard: c.facialHairColor,
      base: BASE_LAYER_COLOR,
    },
  };
}

function safeColor(hex: string, fallback: string): THREE.Color {
  const color = new THREE.Color(fallback);
  try {
    if (/^#?[0-9a-f]{3}([0-9a-f]{3})?$/i.test(hex.trim())) color.set(hex.trim().startsWith("#") ? hex.trim() : `#${hex.trim()}`);
  } catch {
    // keep the fallback
  }
  return color;
}

/**
 * Apply a look to a rig. Returns anything the asset did not have. A garment
 * whose photo is in `photos` wears it, or at least its true colour.
 */
export function applyHumanLook(rig: HumanRig, look: HumanLook, photos?: GarmentPhotos, textures?: HumanTextures): { missing: string[]; unknownTargets: string[] } {
  rig.openParts = new Set(look.garments.filter((g) => g.open).map((g) => g.part));
  const { missing } = rig.setWorn(look.worn);
  const { unknown } = rig.setShape(resolveShapeWeights(look.shape, rig.manifest));
  const colors: Record<string, THREE.Color> = {};
  for (const [role, hex] of Object.entries(look.roleColors)) {
    colors[role] = safeColor(hex, "#888888");
    for (const material of rig.materialsByRole(role)) material.color.copy(colors[role]);
  }
  applyHumanSurface(rig, look.surface, colors, textures);
  for (const g of look.garments) {
    const mesh = rig.parts.get(g.part);
    if (!mesh) continue;
    const photo = g.photoUrl ? photos?.get(g.photoUrl) : undefined;
    (mesh.material as THREE.MeshStandardMaterial).color.copy(safeColor(photo?.analysis.color ?? g.color, "#8A8F98"));
    const plan = photo && planPhoto(photo.analysis, TEMPLATE_INFO[g.template].covers);
    if (!photo || !plan || !applyGarmentPhoto(rig, g.part, photo.texture, photo.analysis, plan)) clearGarmentPhoto(mesh);
    setGarmentOpen(rig, g.part, g.open ?? false);
    applyFabric(rig, g, textures);
  }
  applyBaseFabric(rig, look.worn, textures);
  applyGarmentDetail(rig, textures);
  for (const mesh of rig.parts.values()) {
    const { transparent, alphaTest } = mesh.material as THREE.Material;
    // Soft-edged cards (brows, lashes) would cast their whole rectangle.
    mesh.castShadow = mesh.visible && !(transparent && !alphaTest);
    mesh.receiveShadow = true;
  }
  return { missing, unknownTargets: unknown };
}
