/**
 * studio — one set of lights for every place the avatar is shown (creator,
 * viewer, try-on, headless preview), so a face and a garment look the same in
 * all of them.
 *
 * Colours come out as they are, with only highlights rolled off. ACES shifts
 * deep skin toward red and dulls garments; Khronos' neutral curve subtracts a
 * reflection this scene has no environment map to add, which turns skin orange.
 */
import * as THREE from "three";

type V3 = [number, number, number];

export const STUDIO = {
  exposure: 1,
  hemisphere: { color: "#FFFFFF", groundColor: "#DCD3CE", intensity: 1.8 },
  /** Large soft window, front left of camera. */
  key: { position: [1.7, 2.7, 3.0] as V3, color: "#FFF6EE", intensity: 2.0 },
  fill: { position: [-2.6, 1.5, 2.2] as V3, color: "#E6EEFF", intensity: 0.7 },
  rim: { position: [-0.8, 2.6, -3.0] as V3, color: "#FFFFFF", intensity: 1.1 },
};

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
