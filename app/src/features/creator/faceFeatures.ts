/**
 * The face controls: every slider the creator offers for making the avatar's
 * face your own, and the starting faces to work from. Pure data, no React.
 *
 * Each key drives a pair of morph targets in the avatar asset, `F_<key>_lo`
 * and `F_<key>_hi`, built by tools/avatar-build/selv_avatar/faces.py. Values
 * run -1..1 and 0 means "leave it alone", so a saved face only holds what
 * somebody actually moved.
 *
 * These are choices a person makes by eye. Nothing here is measured from a
 * photo; see AVATAR_CREATOR_PLAN.md for why.
 */
export type FaceGroup = "face" | "eyes" | "brows" | "nose" | "mouth";

type SliderDef = { key: string; group: FaceGroup; label: string; low: string; high: string };

export const FACE_SLIDERS = [
  { key: "faceWidth", group: "face", label: "Face width", low: "Narrower", high: "Wider" },
  { key: "fullness", group: "face", label: "Fullness", low: "Leaner", high: "Fuller" },
  { key: "forehead", group: "face", label: "Forehead", low: "Lower", high: "Higher" },
  { key: "cheekbones", group: "face", label: "Cheekbones", low: "Softer", high: "Stronger" },
  { key: "cheeks", group: "face", label: "Cheeks", low: "Hollow", high: "Full" },
  { key: "jawWidth", group: "face", label: "Jaw", low: "Slimmer", high: "Stronger" },
  { key: "chinWidth", group: "face", label: "Chin width", low: "Pointed", high: "Broad" },
  { key: "chinLength", group: "face", label: "Chin length", low: "Shorter", high: "Longer" },
  { key: "chinForward", group: "face", label: "Chin profile", low: "Set back", high: "Forward" },
  { key: "age", group: "face", label: "Age", low: "Younger", high: "Older" },
  { key: "earSize", group: "face", label: "Ear size", low: "Smaller", high: "Larger" },
  { key: "earTuck", group: "face", label: "Ears", low: "Close in", high: "Stick out" },

  { key: "eyeSize", group: "eyes", label: "Size", low: "Smaller", high: "Larger" },
  { key: "eyeSpacing", group: "eyes", label: "Spacing", low: "Closer", high: "Wider" },
  { key: "eyeLevel", group: "eyes", label: "Position", low: "Lower", high: "Higher" },
  { key: "eyeTilt", group: "eyes", label: "Tilt", low: "Downturned", high: "Upturned" },
  { key: "eyeOpen", group: "eyes", label: "Openness", low: "Narrow", high: "Wide open" },
  { key: "eyeLid", group: "eyes", label: "Upper lid", low: "Heavier", high: "Lighter" },
  { key: "eyeInner", group: "eyes", label: "Inner corner", low: "Open", high: "Folded" },
  { key: "eyeBags", group: "eyes", label: "Under-eye", low: "Smooth", high: "Full" },

  { key: "browLevel", group: "brows", label: "Position", low: "Lower", high: "Higher" },
  { key: "browAngle", group: "brows", label: "Angle", low: "Falling", high: "Rising" },

  { key: "noseLength", group: "nose", label: "Length", low: "Shorter", high: "Longer" },
  { key: "noseWidth", group: "nose", label: "Width", low: "Narrower", high: "Wider" },
  { key: "noseForward", group: "nose", label: "Profile", low: "Flatter", high: "Prominent" },
  { key: "noseBridge", group: "nose", label: "Bridge", low: "Scooped", high: "Arched" },
  { key: "noseBridgeWidth", group: "nose", label: "Bridge width", low: "Narrower", high: "Wider" },
  { key: "noseTip", group: "nose", label: "Tip", low: "Fine", high: "Round" },
  { key: "noseTipAngle", group: "nose", label: "Tip angle", low: "Down", high: "Up" },
  { key: "nostrils", group: "nose", label: "Nostrils", low: "Narrower", high: "Wider" },

  { key: "mouthWidth", group: "mouth", label: "Width", low: "Narrower", high: "Wider" },
  { key: "mouthLevel", group: "mouth", label: "Position", low: "Lower", high: "Higher" },
  { key: "upperLip", group: "mouth", label: "Upper lip", low: "Thinner", high: "Fuller" },
  { key: "lowerLip", group: "mouth", label: "Lower lip", low: "Thinner", high: "Fuller" },
  { key: "mouthCorners", group: "mouth", label: "Corners", low: "Down", high: "Up" },
] as const satisfies readonly SliderDef[];

export type FaceFeatureKey = (typeof FACE_SLIDERS)[number]["key"];

/**
 * A face: a blend of the asset's three broad facial-feature families (0..1
 * each, at most 1 together) with the sliders on top. The blend is set by the
 * starting faces only; it has no control of its own.
 */
export type FaceDetail = {
  blend: [number, number, number];
  sliders: Partial<Record<FaceFeatureKey, number>>;
};

export const EMPTY_FACE: FaceDetail = { blend: [0, 0, 0], sliders: {} };

const KEYS: ReadonlySet<string> = new Set(FACE_SLIDERS.map((s) => s.key));
const clamp = (v: unknown, lo: number, hi: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : 0;

/** Read a stored face, keeping only what this version understands. */
export function parseFaceDetail(raw: unknown): FaceDetail {
  const r = (raw && typeof raw === "object" ? raw : {}) as { blend?: unknown; sliders?: unknown };
  const b = Array.isArray(r.blend) ? r.blend : [];
  const blend: FaceDetail["blend"] = [clamp(b[0], 0, 1), clamp(b[1], 0, 1), clamp(b[2], 0, 1)];
  const total = blend[0] + blend[1] + blend[2];
  if (total > 1) blend.forEach((v, i) => (blend[i] = v / total));
  const sliders: FaceDetail["sliders"] = {};
  if (r.sliders && typeof r.sliders === "object") {
    for (const [key, value] of Object.entries(r.sliders)) {
      const v = clamp(value, -1, 1);
      if (v !== 0 && KEYS.has(key)) sliders[key as FaceFeatureKey] = v;
    }
  }
  return { blend, sliders };
}

export function setFaceSlider(face: FaceDetail, key: FaceFeatureKey, value: number): FaceDetail {
  const sliders = { ...face.sliders };
  const v = clamp(value, -1, 1);
  if (Math.abs(v) < 0.001) delete sliders[key];
  else sliders[key] = v;
  return { ...face, sliders };
}

/**
 * Faces to start from. Numbered, not named: people pick the one that looks
 * most like them, and a label could only get in the way of that. Thumbnails
 * are rendered from these same values (tools/avatar-build/preview/faces.mjs).
 */
export const STARTING_FACES: { id: string; face: FaceDetail }[] = [
  { id: "1", face: { blend: [0, 0, 0], sliders: {} } },
  { id: "2", face: { blend: [0, 0, 0.9], sliders: { faceWidth: -0.3, noseWidth: -0.3, cheekbones: 0.4 } } },
  { id: "3", face: { blend: [0.9, 0, 0], sliders: { upperLip: 0.3, lowerLip: 0.2 } } },
  { id: "4", face: { blend: [0, 0.9, 0], sliders: { eyeTilt: 0.2 } } },
  { id: "5", face: { blend: [0.45, 0, 0.45], sliders: { cheeks: 0.3, eyeSize: 0.4, chinWidth: -0.3 } } },
  { id: "6", face: { blend: [0, 0.45, 0.45], sliders: { fullness: 0.4, noseTip: 0.3 } } },
  { id: "7", face: { blend: [0.45, 0.45, 0], sliders: { jawWidth: 0.4, mouthWidth: 0.4 } } },
  { id: "8", face: { blend: [0, 0, 0.8], sliders: { noseBridge: 0.7, noseLength: 0.4, jawWidth: 0.5, browLevel: -0.3 } } },
  { id: "9", face: { blend: [0.8, 0, 0], sliders: { faceWidth: -0.4, chinLength: 0.4, cheekbones: 0.6, noseWidth: -0.4 } } },
  { id: "10", face: { blend: [0, 0.8, 0], sliders: { faceWidth: 0.3, cheeks: 0.4, chinLength: -0.3, jawWidth: 0.3 } } },
  { id: "11", face: { blend: [0, 0, 0.5], sliders: { fullness: 0.7, cheeks: 0.5, noseTip: 0.5, noseTipAngle: 0.4, chinLength: -0.3 } } },
  { id: "12", face: { blend: [0.2, 0.2, 0.4], sliders: { age: 0.8, cheeks: -0.3, eyeBags: 0.6, eyeLid: -0.5 } } },
];

/** Do two faces say the same thing? Used to mark the chosen starting face. */
export function sameFace(a: FaceDetail, b: FaceDetail): boolean {
  return (
    a.blend.every((v, i) => Math.abs(v - b.blend[i]) < 1e-6) &&
    FACE_SLIDERS.every(({ key }) => Math.abs((a.sliders[key as FaceFeatureKey] ?? 0) - (b.sliders[key as FaceFeatureKey] ?? 0)) < 1e-6)
  );
}
