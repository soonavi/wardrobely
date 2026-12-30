/**
 * humanBeard — how a beard's hairs are drawn.
 *
 * A beard part is two things in one mesh (see `tools/avatar-build`,
 * `beards.py`): a layer just over the skin with short hairs painted on it, and
 * loose locks standing on that. Both take their hairs from `beard.jpg`:
 * R tone, G opacity, B a number per hair. Vertex colour says what grows where:
 * r how dark the skin is under the hair, g a tone per lock, b depth in the
 * beard (0 at the skin), a how many hairs grow here.
 */
import * as THREE from "three";

export type BeardStyle = { density: number; tint: THREE.Color };

/**
 * Cut hair ends are mostly shadow: stubble reads darker and less colourful
 * than the same hair grown out. Anything longer is its own colour.
 */
export function beardStyle(id: string, color: THREE.Color): BeardStyle {
  const tint = color.clone();
  if (id !== "stubble") return { density: 1, tint };
  const grey = 0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b;
  tint.lerp(new THREE.Color(grey, grey, grey), 0.35).multiplyScalar(0.65);
  return { density: 0.33, tint };
}

export const BEARD_UNIFORMS = "uniform sampler2D uMap; uniform float uOn; uniform float uDensity;";

/** `vPic` is the picture coordinate, up the page: the locks are its lower half. */
export const BEARD_COLOR = /* glsl */ `
  vec4 hairs = texture2D(uMap, vPic);
  bool lock = vPic.y < 0.5;
  // From far away a pixel holds many hairs and their numbers average out, so
  // the border has to fade there instead of dropping hairs one by one.
  float blur = clamp(length(fwidth(vPic)) * 1024.0 / 5.0, 0.06, 0.5);
  float there = smoothstep(hairs.b - blur, hairs.b + blur, vColor.a * (1.0 + 2.0 * blur) - blur);
  float a = hairs.g * uDensity * (lock ? smoothstep(0.02, 0.35, vColor.a) : there);
  float shade = lock ? 0.0 : vColor.r * vColor.a * vColor.a;
  float drawn = a + shade * (1.0 - a);
  float tone = (0.25 + 1.5 * hairs.r) * mix(0.68, 1.32, vColor.g) * mix(0.6, 1.45, vColor.b);
  diffuseColor.rgb *= mix(0.62, tone, a / max(drawn, 0.001));
  diffuseColor.a = uOn > 0.5 ? drawn : 0.0;
  if (diffuseColor.a < 0.012) discard;
`;

/** Each lock is rounded like the lick of hair it stands for, not a flat card. */
export const BEARD_NORMAL = /* glsl */ `
  if (vPic.y < 0.5) {
    vec3 px = dFdx(-vViewPosition), py = dFdy(-vViewPosition);
    float ux = dFdx(vPic.x), uy = dFdy(vPic.x);
    vec3 across = px * ux + py * uy;
    float width = length(across);
    float x = fract(vPic.x * 8.0) * 2.0 - 1.0;
    if (width > 1e-9) normal = normalize(normal + across / width * x * 0.7);
  }
`;
