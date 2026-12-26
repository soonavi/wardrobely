/** Photo analysis on drawn garments, and the fit onto the avatar that ships. */
import * as THREE from "three";

import { DEFAULT_CUSTOMIZATION } from "../../../creator/customization";
import { analyzePhoto, fitPhotoToMesh, openFrontDistance, planPhoto, type PhotoAnalysis, type Rgb } from "../garmentPhoto";
import { GARMENT_TEMPLATES, TEMPLATE_INFO, templatePartName } from "../garmentTemplates";
import { applyHumanLook, buildHumanLook } from "../humanLook";
import { HumanRig } from "../humanRig";
import { loadAvatarScene } from "./loadAvatar";

const N = 96;
const WHITE: Rgb = [1, 1, 1];
const GREEN: Rgb = [0.15, 0.5, 0.3];
const NAVY: Rgb = [0.1, 0.15, 0.35];
const SKIN: Rgb = [0.79, 0.56, 0.42];

/** Draw a photo from a function of image position; null is transparent. */
function photo(paint: (u: number, v: number) => Rgb | null): Uint8Array {
  const out = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const c = paint((x + 0.5) / N, (y + 0.5) / N);
      if (c) out.set([...c.map((v) => Math.round(v * 255)), 255], (y * N + x) * 4);
    }
  }
  return out;
}

const inTee = (u: number, v: number) =>
  v > 0.12 && v < 0.88 && (Math.abs(u - 0.5) < 0.24 || (v < 0.35 && Math.abs(u - 0.5) < 0.42));
const tee = (cloth: (u: number, v: number) => Rgb, bg: Rgb | null = WHITE) =>
  photo((u, v) => (inTee(u, v) ? cloth(u, v) : bg));
const analyze = (data: Uint8Array) => analyzePhoto(data, N, 0.8);
const stripes = (_u: number, v: number) => (Math.floor(v * 16) % 2 ? NAVY : ([0.95, 0.93, 0.88] as Rgb));

describe("analyzePhoto", () => {
  it.each([["on white", WHITE], ["cut out", null]])("finds a garment %s", (_name, bg) => {
    const a = analyze(tee(() => GREEN, bg as Rgb | null));
    expect(a.color).toBe("#26804d");
    expect(a.outline!.top).toBeCloseTo(0.12, 1);
    expect(a.outline!.bottom).toBeCloseTo(0.88, 1);
    // The body panel, not the sleeves.
    expect(a.outline!.bodyHalf).toBeCloseTo(0.24, 1);
  });

  it("tells a chest graphic from an all-over print", () => {
    const graphic = analyze(tee((u, v) => (Math.hypot(u - 0.5, v - 0.4) < 0.12 ? WHITE : GREEN)));
    expect(graphic.allOver).toBe(false);
    expect(graphic.color).toBe("#26804d");
    expect(analyze(tee(stripes)).allOver).toBe(true);
  });

  it("gives up on a busy background but still names a colour", () => {
    const a = analyze(tee(() => GREEN, null).map((v, i) => (v || i % 4 === 3 ? (i % 4 === 3 ? 255 : v) : (i * 7919) % 256)));
    expect(a.outline).toBeNull();
    expect(a.color).toMatch(/^#[0-9a-f]{6}$/);
    expect(planPhoto(a, "torso")).toBeNull();
  });
});

describe("planPhoto", () => {
  it("refuses a photo of someone wearing it, but not skin-coloured cloth", () => {
    const worn = analyze(tee((_u, v) => (v < 0.26 ? SKIN : GREEN)));
    expect(worn.worn).toBe(true);
    expect(planPhoto(worn, "torso")).toBeNull();
    expect(planPhoto(analyze(tee(() => SKIN)), "torso")).not.toBeNull();
  });

  it("never pastes a shoe photo", () => {
    expect(planPhoto(analyze(tee(() => GREEN)), "feet")).toBeNull();
  });
});

describe("on the avatar", () => {
  let rig: HumanRig;
  const striped = analyze(tee(stripes));
  beforeAll(async () => {
    rig = new HumanRig(await loadAvatarScene());
    rig.isolateMaterials();
  });

  it.each(GARMENT_TEMPLATES.filter((t) => !["feet", "accessory"].includes(TEMPLATE_INFO[t].covers)))("%s samples only cloth", (template) => {
    const rest = rig.garmentRest(templatePartName(template))!;
    const plan = planPhoto(striped, TEMPLATE_INFO[template].covers)!;
    const fit = fitPhotoToMesh(plan, rest);
    let bad = 0, covered = 0;
    for (let i = 0; i < rest.arm.length; i++) {
      const u = fit.body[i * 2], v = 1 - fit.body[i * 2 + 1];
      if (!Number.isFinite(u + v + fit.sleeve[i * 2] + fit.sleeve[i * 2 + 1])) bad++;
      if (rest.arm[i] >= 0.5) continue;
      if (fit.mix[i * 3 + 2]) { covered++; if (!inTee(u, v)) bad++; }
    }
    expect(bad).toBe(0);
    expect(covered).toBeGreaterThan(rest.arm.length * 0.3);
  });

  it("maps the wearer's left and right the way a viewer sees the photo", () => {
    const rest = rig.garmentRest("G_tee")!;
    const fit = fitPhotoToMesh(planPhoto(striped, "torso")!, rest);
    for (let i = 0; i < rest.arm.length; i++) {
      if (rest.arm[i] < 0.5 && Math.abs(rest.positions[i * 3]) > 0.05) {
        expect(Math.sign(fit.body[i * 2] - striped.outline!.center)).toBe(Math.sign(rest.positions[i * 3]));
      }
    }
  });

  it("opens a coat at the front only", () => {
    const rest = rig.garmentRest("G_coat")!;
    const open = openFrontDistance(rest);
    let cut = 0;
    for (let i = 0; i < open.length; i++) {
      if (open[i] >= 0) continue;
      cut++;
      expect(rest.positions[i * 3 + 2]).toBeGreaterThan(-0.05);
      expect(Math.abs(rest.positions[i * 3])).toBeLessThan(0.12);
    }
    expect(cut).toBeGreaterThan(20);
  });

  const uniform = (part: string, name: string) =>
    (rig.parts.get(part)!.material as THREE.Material).userData.photo?.[name]?.value;

  it("wears a photo, swaps it for another, and drops it again", () => {
    const wear = (url: string | undefined, photos: Map<string, { texture: THREE.Texture; analysis: PhotoAnalysis }>) =>
      applyHumanLook(rig, buildHumanLook(DEFAULT_CUSTOMIZATION, { top: { color: "#ff0000", category: "top", textureUrl: url } }), photos);
    const a = { texture: new THREE.Texture(), analysis: striped };
    const b = { texture: new THREE.Texture(), analysis: analyze(tee(() => GREEN)) };
    const photos = new Map([["a", a], ["b", b]]);
    wear("a", photos);
    expect([uniform("G_tee", "uOn"), uniform("G_tee", "uPhoto"), uniform("G_tee", "uAllOver")]).toEqual([1, a.texture, 1]);
    wear("b", photos);
    expect([uniform("G_tee", "uPhoto"), uniform("G_tee", "uAllOver")]).toEqual([b.texture, 0]);
    wear("still-loading", photos);
    expect(uniform("G_tee", "uOn")).toBe(0);
    expect((rig.parts.get("G_tee")!.material as THREE.MeshStandardMaterial).color.getHexString()).toBe("ff0000");
  });

  it("hangs a coat open over a top and closes it alone", () => {
    const coat = { color: "#aa8855", name: "Coat", category: "outerwear" };
    applyHumanLook(rig, buildHumanLook(DEFAULT_CUSTOMIZATION, { top: { color: "#fff", category: "top" }, outer: coat }));
    expect(rig.parts.get("G_tee")!.visible && rig.parts.get("G_coat")!.visible).toBe(true);
    expect(uniform("G_coat", "uOpen")).toBe(1);
    applyHumanLook(rig, buildHumanLook(DEFAULT_CUSTOMIZATION, { outer: coat }));
    expect(uniform("G_coat", "uOpen")).toBe(0);
  });

  it("keeps both of two hoodies", () => {
    const hoodie = (category: string) => ({ color: "#333333", name: "Hoodie", category });
    const look = buildHumanLook(DEFAULT_CUSTOMIZATION, { top: hoodie("top"), outer: hoodie("outerwear") });
    expect(look.garments.map((g) => g.part)).toEqual(["G_hoodie", "G_jacket"]);
  });
});
