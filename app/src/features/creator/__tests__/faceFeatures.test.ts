import { mergeCustomization } from "../customization";
import { EMPTY_FACE, FACE_SLIDERS, STARTING_FACES, parseFaceDetail, sameFace, setFaceSlider } from "../faceFeatures";
import { STARTING_FACE_IMAGES } from "../startingFaceImages";

describe("face features", () => {
  it("gives a character saved before the face sliders an untouched face", () => {
    expect(mergeCustomization({ faceShape: "round" }).face).toEqual(EMPTY_FACE);
  });

  it("never hands out the shared default", () => {
    const face = mergeCustomization(null).face;
    expect(face).not.toBe(EMPTY_FACE);
    expect(face.sliders).not.toBe(EMPTY_FACE.sliders);
  });

  it("survives anything the database can hold", () => {
    expect(parseFaceDetail("x")).toEqual(EMPTY_FACE);
    expect(parseFaceDetail({ blend: "x", sliders: 3 })).toEqual(EMPTY_FACE);
    expect(
      parseFaceDetail({
        blend: [NaN, -4, 0.5],
        sliders: { noseWidth: 9, chinLength: "1", jawWidth: NaN, notAThing: 1, __proto__: 1 },
      })
    ).toEqual({ blend: [0, 0, 0.5], sliders: { noseWidth: 1 } });
  });

  it("keeps a blend a blend", () => {
    const { blend } = parseFaceDetail({ blend: [1, 1, 0] });
    expect(blend).toEqual([0.5, 0.5, 0]);
  });

  it("stores only what was moved, and forgets it at the middle", () => {
    const moved = setFaceSlider(EMPTY_FACE, "eyeSize", 0.35);
    expect(moved.sliders).toEqual({ eyeSize: 0.35 });
    expect(EMPTY_FACE.sliders).toEqual({});
    expect(setFaceSlider(moved, "eyeSize", 0).sliders).toEqual({});
  });

  it("offers starting faces that are valid, distinct and pictured", () => {
    for (const { id, face } of STARTING_FACES) {
      expect(parseFaceDetail(face)).toEqual(face);
      expect(STARTING_FACE_IMAGES[id]).toBeDefined();
      expect(STARTING_FACES.filter((f) => sameFace(f.face, face))).toHaveLength(1);
    }
  });

  it("has unique keys", () => {
    expect(new Set(FACE_SLIDERS.map((s) => s.key)).size).toBe(FACE_SLIDERS.length);
  });
});
