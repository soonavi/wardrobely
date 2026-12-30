/**
 * softShadows — shadows that are sharp where things touch and soft further away.
 *
 * three's own filters blur every shadow by the same few pixels, which is what
 * makes a figure look computer-drawn: under a real softbox the shadow of a
 * collar on the neck is crisp and the shadow of the chin is not. This replaces
 * the body of three's "soft" filter: what is in the way is sorted by how
 * far off it is into near, middling and far, and each is blurred by its own
 * width. Being plain averages, those never jump, which the usual method (guess
 * one width per pixel, then blur by it) does, in blotches. 36 reads of the map
 * per light, or 16 of a small one, against 25 for the filter it replaces.
 *
 * Every pixel reads the same pattern of points. The usual trick, turning it a
 * different way on each, trades faint bands for dots, and dots are what shows
 * on cloth and hair on a phone. The bands are hidden by letting each read
 * answer in shades rather than yes or no.
 *
 * It edits three's shader library, once, for every material. The unit test
 * fails if a three upgrade moves the text; until then the app would only fall
 * back to three's filter.
 */
import * as THREE from "three";

import { CAST_SHADOW } from "./studio";

const START = "#elif defined( SHADOWMAP_TYPE_PCF_SOFT )";
const END = "#elif defined( SHADOWMAP_TYPE_VSM )";
const MARK = "selvSoftShadow";

/** Reads per light: on the large shadow map, and on the smaller one of the middle tier. */
const TAPS = 36;
const FEWER_TAPS = 16;

/** Steepest surface allowed for, in depth per map width; beyond it the light only grazes anyway. */
const MAX_SLOPE = 3;
/** Turns a normal in shadow-map space into depth per map width. */
export const SLOPE = (CAST_SHADOW.size / (CAST_SHADOW.far - CAST_SHADOW.near)) ** 2;
/**
 * How far round a point to look for what shades it, and so the largest blur, in
 * map depth between the two: about 40 cm. That is 5 cm round for the key and
 * 8 cm for the overhead.
 */
const REACH = 0.045;
/** The three widths, as shares of the reach; the distance each belongs to is the same share of REACH. */
const WIDTHS = [0.27, 0.58, 1];
/** Share of the room's light that still reaches a covered place. */
const COVERED_LIGHT = 0.5;
/** How open a surface facing away from the overhead lamp counts as. */
const TURNED_AWAY = 0.6;
/** The room's share, for reflections and for the lamps behind, which cast no shadow of their own. */
const COVERED_SHINE = 0.15;
/** How far something must stand out to shade, in map depth per map width away: a slope of about 1 in 6. */
const PROUD = 0.05;
/** And more, per unit of slope: a normal that is slightly off matters most where light grazes. */
const PROUD_GRAZED = 0.1;
/** Gap, in map depth, at which something shades fully: about 25 mm. Shorter, and the map's own steps show on a neck. */
const FADE_DEPTH = 0.0028;

/** What a full set of readings adds up to, for each width. */
const totals = (taps: number) => WIDTHS.map((w) => {
  let sum = 0;
  for (let i = 0; i < taps; i++) sum += ((i + 0.5) / taps) * Math.max(0, 1 - ((i + 0.5) / taps / w) ** 2);
  return sum;
});
const shares = (taps: number) => glVec3(totals(taps).map((t) => 1 / t));
const glVec3 = (v: number[]) => `vec3( ${v.map((x) => x.toFixed(5)).join(", ")} )`;

const glVec2 = (v: number[]) => `vec2( ${v.map((x) => x.toFixed(5)).join(", ")} )`;
const [NEAR, MIDDLE, FAR] = WIDTHS.map((w) => w * REACH);
const FROM = glVec2([NEAR, MIDDLE]);
const RATE = glVec2([1 / (MIDDLE - NEAR), 1 / (FAR - MIDDLE)]);

const FUNCTIONS = /* glsl */ `
	// ${MARK}. shadowRadius: blur, in map widths, per unit of depth between caster and receiver.
	float selvCover = 1.0;	// what the last shadow answered; see OCCLUSION
	vec3 selvFacing = vec3( 0.0 );	// the smooth normal in shadow-map space, where the caller knows it
	// A surface turned from the lamp shades itself, along a hard line. That does
	// not show in the lamp's own light, which has faded out by there, but it would
	// in the room's: past the turn, call it half covered.
	float selvCoverage( float shadow ) {
		return mix( ${TURNED_AWAY.toFixed(2)}, shadow, smoothstep( 0.0, 0.45, - selvFacing.z * ${(CAST_SHADOW.far - CAST_SHADOW.near).toFixed(2)} ) );
	}
	// A spiral, closer set toward the middle, where shadows of near things are decided.
	vec2 selvDisk( int i, float taps ) {
		float a = float( i ) * 2.39996323;
		return vec2( cos( a ), sin( a ) ) * ( float( i ) + 0.5 ) / taps;
	}
	float selvSoftShadow( sampler2D map, vec2 size, float spread, vec3 coord ) {
		// Neighbouring pixels off the map would make nonsense of the slope below.
		if ( any( greaterThan( abs( coord.xy - 0.5 ), vec2( 0.495 ) ) ) ) return 1.0;
		// How depth changes across the lit surface itself. Reading round a point on
		// a slope without allowing for it makes the slope shadow itself in stripes.
		vec3 dx = dFdx( coord );
		vec3 dy = dFdy( coord );
		float det = dx.x * dy.y - dx.y * dy.x;
		vec2 slope = abs( det ) > 1e-14 ? vec2( dy.y * dx.z - dx.y * dy.z, dx.x * dy.z - dy.x * dx.z ) / det : vec2( 0.0 );
		// Flat triangles would show as facets in the shadow; a rounded normal hides them.
		if ( selvFacing.z != 0.0 ) slope = - selvFacing.xy / selvFacing.z * ${SLOPE.toFixed(5)};
		slope *= min( 1.0, ${MAX_SLOPE.toFixed(1)} / max( length( slope ), 1e-6 ) );
		float reach = max( spread * ${REACH.toFixed(3)}, 4.0 / size.x );
		float proud = reach * ( ${PROUD.toFixed(2)} + ${PROUD_GRAZED.toFixed(2)} * length( slope ) );
		vec3 shade = vec3( 0.0 );
		int taps = size.x > 1500.0 ? ${TAPS} : ${FEWER_TAPS};
		for ( int i = 0; i < taps; i ++ ) {
			vec2 at = selvDisk( i, float( taps ) ) * reach;
			float r = ( float( i ) + 0.5 ) / float( taps );
			// Folds a little proud of the surface round them do not count: only what stands out by a steep enough angle.
			float gap = coord.z + dot( at, slope ) - r * proud - unpackRGBAToDepth( texture2D( map, coord.xy + at ) );
			// Near, middling or far; the three always add up to one.
			vec2 past = clamp( ( gap - ${FROM} ) * ${RATE}, 0.0, 1.0 );
			vec3 kind = vec3( 1.0 - past.x, past.x - past.y, past.y );
			// Shading fades in as the gap opens. Hair, skin and cloth lie millimetres
			// apart here, and a yes-or-no test between them comes out as speckle.
			kind *= clamp( gap * ${(1 / FADE_DEPTH).toFixed(1)}, 0.0, 1.0 );
			// Less toward the rim, so that nothing comes into view with a step.
			shade += kind * r * max( vec3( 0.0 ), 1.0 - r * r * ${glVec3(WIDTHS.map((w) => 1 / w ** 2))} );
		}
		return 1.0 - clamp( dot( shade, taps == ${TAPS} ? ${shares(TAPS)} : ${shares(FEWER_TAPS)} ), 0.0, 1.0 );
	}
`;

/**
 * The room's light comes from all round, so nothing stops it: it lights the
 * roof of a mouth and the inside of a coat. Where the overhead lamp casts a
 * shadow (it is the last to cast one), what it cannot reach is under or inside
 * something, and gets less of the room as well. Costs no further reads.
 */
/** Share of the room's sheen that woven cloth keeps: light entering a weave mostly stays there. */
const CLOTH_SHEEN = 0.45;
const OCCLUSION = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1 && defined( RE_IndirectDiffuse )
	float selvOpen = mix( ${COVERED_LIGHT.toFixed(2)}, 1.0, selvCover ); // ${MARK}
	irradiance *= selvOpen;
	iblIrradiance *= selvOpen;
	#if defined( RE_IndirectSpecular )
		radiance *= mix( ${COVERED_SHINE.toFixed(2)}, 1.0, selvCover );
		clearcoatRadiance *= mix( ${COVERED_SHINE.toFixed(2)}, 1.0, selvCover );
	#endif
#endif
#if defined( STANDARD ) && defined( RE_IndirectSpecular )
	radiance *= mix( 1.0, ${CLOTH_SHEEN.toFixed(2)}, smoothstep( 0.62, 0.88, material.roughness ) );
#endif
`;

/** Returns `chunk` with the filter replaced, or null if it no longer looks as expected. */
export function withSoftShadows(chunk: string): string | null {
  const signature = "float getShadow( sampler2D shadowMap";
  const start = chunk.indexOf(START);
  const end = chunk.indexOf(END, start);
  const at = chunk.indexOf(signature);
  if (start < 0 || end < 0 || at < 0 || at > start) return null;
  const body = `${START}\n\n\t\t\tshadow = selvSoftShadow( shadowMap, shadowMapSize, shadowRadius, shadowCoord.xyz );\n\t\t\tselvCover = selvCoverage( shadow );\n\n\t\t`;
  return chunk.slice(0, at) + FUNCTIONS.trim() + "\n\n\t" + chunk.slice(at, start) + body + chunk.slice(end);
}

type Edit = [chunk: string, find: string, put: string];

/** Hand the smooth normal to the filter, and keep the lamps that cast nothing from shining through a chin or a coat. */
export const EDITS: readonly Edit[] = [
  ["shadowmap_pars_vertex", "varying vec4 vDirectionalShadowCoord[ NUM_DIR_LIGHT_SHADOWS ];", "$&\n\t\tvarying vec3 vSelvFacing[ NUM_DIR_LIGHT_SHADOWS ];"],
  ["shadowmap_pars_fragment", "varying vec4 vDirectionalShadowCoord[ NUM_DIR_LIGHT_SHADOWS ];", "$&\n\t\tvarying vec3 vSelvFacing[ NUM_DIR_LIGHT_SHADOWS ];"],
  ["shadowmap_vertex", "vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * shadowWorldPosition;", "$&\n\t\t\tvSelvFacing[ i ] = ( directionalShadowMatrix[ i ] * vec4( shadowWorldNormal, 0.0 ) ).xyz;"],
  ["lights_fragment_begin", "directionalLightShadow = directionalLightShadows[ i ];", "$&\n\t\tselvFacing = vSelvFacing[ i ];"],
  [
    "lights_fragment_begin",
    "directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] ) : 1.0;",
    `$&\n\t\t#elif defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 1\n\t\tdirectLight.color *= mix( ${COVERED_SHINE.toFixed(2)}, 1.0, selvCover );`,
  ],
];

/** Call before anything is drawn. Safe to call again. */
export function installSoftShadows(): boolean {
  const chunks = THREE.ShaderChunk as Record<string, string>;
  if (chunks.shadowmap_pars_fragment.includes(MARK)) return true;
  const patched = withSoftShadows(chunks.shadowmap_pars_fragment);
  if (!patched || !EDITS.every(([chunk, find]) => chunks[chunk].includes(find))) {
    console.warn("[studio] three's shadow shader has changed; using its own filter");
    return false;
  }
  chunks.shadowmap_pars_fragment = patched;
  for (const [chunk, find, put] of EDITS) chunks[chunk] = chunks[chunk].replace(find, put);
  chunks.lights_fragment_maps += OCCLUSION;
  return true;
}
