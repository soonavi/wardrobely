/**
 * studio — the numbers behind the one photographer's set-up used everywhere
 * the avatar is shown (creator, viewer, try-on, headless preview), so a face
 * and a garment look the same in all of them. `studioSet.ts` builds it.
 *
 *  - a large softbox high on camera left: the key;
 *  - a photographed white room all round, which is the fill (./studioRoom.ts);
 *  - an overhead panel, whose shadow is the shade under and inside things;
 *  - two strips behind, which draw the edge of dark hair and dark clothes.
 *
 * Each lamp is here twice: as a light that shades and casts, and as a bright
 * panel in the room, which is what eyes, leather and skin reflect. Move one,
 * move the other.
 *
 * Levels are set so that cloth facing the camera comes out the colour that was
 * picked, white included; `studio.test.ts` holds them there. Only highlights
 * are rolled off. ACES shifts deep skin toward red and dulls garments.
 */
import * as THREE from "three";

type V3 = [number, number, number];

export type StudioLight = {
  color: string;
  intensity: number;
  /** Where it shines from; it points at the floor under the figure. */
  position: V3;
  /**
   * Cast shadows, from a lamp this wide: the tangent of its angular radius
   * seen from the figure. Shadows are sharp where things touch and soften with
   * distance at this rate.
   */
  softness?: number;
  /** Bottom edge of its shadow box; see CAST_SHADOW. */
  low?: number;
  /** Only tiers with `overheadShadow` pay for this one's shadow. */
  overhead?: boolean;
};

/** A glowing rectangle in the reflected room, facing its middle. Metres, on a room 5 m in radius. */
export type StudioPanel = { direction: V3; width: number; height: number; color: string; radiance: number };

/** Photographic paper sweeping from floor to wall. */
export type StudioBackdrop = { top: string; glow: string; floor: string };

export const STUDIO = {
  exposure: 1,
  /** Strength of the room's light and reflections. */
  environment: 0.42,
};

export const STUDIO_LIGHTS: readonly StudioLight[] = [
  { position: [-1.7, 2.3, 3.4], intensity: 2.1, color: "#FFFBF6", softness: 0.12, low: -0.4 },
  { position: [0.2, 4, 0.6], intensity: 0.55, color: "#FFFFFF", softness: 0.2, low: -1.2, overhead: true },
  { position: [2.4, 3.2, -2.6], intensity: 0.9, color: "#F4F6FF" },
  { position: [-2.4, 3.4, -2.6], intensity: 0.6, color: "#FFFFFF" },
];

export const STUDIO_PANELS: readonly StudioPanel[] = [
  { direction: [-0.5, 0.6, 0.9], width: 2.6, height: 3.2, color: "#FFFBF6", radiance: 6 },
  { direction: [0.95, 0.15, 0.55], width: 1.8, height: 3.4, color: "#F1F4FF", radiance: 1.6 },
  { direction: [-0.9, 0.35, -0.75], width: 0.9, height: 4, color: "#FFFFFF", radiance: 6 },
  { direction: [0.9, 0.35, -0.75], width: 0.9, height: 4, color: "#FFFFFF", radiance: 6 },
];

export const PAPER: StudioBackdrop = { top: "#D9D5EC", glow: "#F1EEF6", floor: "#EAE6EC" };

/**
 * The square box a shadow map covers, in the light's own axes: one tall figure,
 * arms out, and a hat. Each light says how far below the feet its box begins.
 */
export const CAST_SHADOW = { near: 0.5, far: 9, size: 2.6, normalBias: 0.008, bias: -0.0005 } as const;

/** The soft darkening of the floor round the feet that every tier has. */
export const FLOOR_SHADE = { radius: 0.6, color: "#141026" } as const;

const PASS_THROUGH = "vec3 CustomToneMapping( vec3 color ) { return color; }";
const ROLL_OFF = `vec3 CustomToneMapping( vec3 color ) {
	color *= toneMappingExposure;
	float peak = max( color.r, max( color.g, color.b ) );
	if ( peak < 0.76 ) return color;
	float rolled = 1.0 - 0.0576 / ( peak - 0.52 );
	return mix( vec3( rolled ), color * rolled / peak, 1.0 / ( 0.15 * ( peak - rolled ) + 1.0 ) );
}`;

export function prepareStudioRenderer(gl: THREE.WebGLRenderer): void {
  // three's hook for a custom curve: replace the stub before anything compiles.
  const chunks = THREE.ShaderChunk as Record<string, string>;
  chunks.tonemapping_pars_fragment = chunks.tonemapping_pars_fragment.replace(PASS_THROUGH, ROLL_OFF);
  gl.outputColorSpace = THREE.SRGBColorSpace;
  gl.toneMapping = THREE.CustomToneMapping;
  gl.toneMappingExposure = STUDIO.exposure;
}
