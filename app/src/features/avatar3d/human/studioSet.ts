/**
 * studioSet — puts the studio into a scene: lights, reflected room, shadows,
 * floor and paper. Plain three.js, so the app's screens (./StudioLights.tsx)
 * and the headless preview run the very same code.
 */
import * as THREE from "three";

import { CAST_SHADOW, FLOOR_SHADE, PAPER, prepareStudioRenderer, STUDIO, STUDIO_LIGHTS } from "./studio";
import { installSoftShadows } from "./softShadows";
import { buildBackdrop, buildFloorShadow } from "./studioBackdrop";
import { QUALITY, type StudioQuality } from "./studioQuality";
import { renderRoom, roomLightProbe } from "./studioRoom";

export type StudioOptions = {
  quality: StudioQuality;
  /** Colour behind everything. */
  background: string;
  /** Stand the figure on a sweep of photographic paper, instead of the plain background. */
  paper?: boolean;
};

/** How dark the floor's soft shade is, with and without cast shadows on top of it. */
const SHADE = { cast: 0.2, alone: 0.42 };
const CAST_OPACITY = 0.34;

/** Build the studio. Returns what takes it down again. */
export function installStudio(gl: THREE.WebGLRenderer, scene: THREE.Scene, { quality, background, paper }: StudioOptions): () => void {
  installSoftShadows();
  prepareStudioRenderer(gl);
  const { shadowMap, overheadShadow, environment } = QUALITY[quality];
  gl.shadowMap.enabled = true;
  gl.shadowMap.type = THREE.PCFSoftShadowMap;

  const set = new THREE.Group();
  set.name = "studio";
  const { near, far, size, bias, normalBias } = CAST_SHADOW;
  for (const l of STUDIO_LIGHTS) {
    const light = new THREE.DirectionalLight(l.color, l.intensity);
    light.position.set(...l.position);
    if (l.softness && shadowMap && (!l.overhead || overheadShadow)) {
      const { shadow } = light;
      light.castShadow = true;
      shadow.mapSize.set(shadowMap, shadowMap);
      const bottom = l.low ?? -size / 2;
      Object.assign(shadow.camera, { near, far, left: -size / 2, right: size / 2, bottom, top: bottom + size });
      shadow.camera.updateProjectionMatrix();
      shadow.bias = bias;
      shadow.normalBias = normalBias;
      // What ./softShadows.ts expects: map widths of blur per unit of depth.
      shadow.radius = (l.softness * (far - near)) / size;
    }
    set.add(light);
  }

  const flat = { toneMapped: false, depthWrite: false, side: THREE.DoubleSide } as const;
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, order: number, y = 0) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.y = y;
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    set.add(mesh);
    return mesh;
  };
  // Unlit: the paper's colours are the finished picture's.
  if (paper) add(buildBackdrop(PAPER), new THREE.MeshBasicMaterial({ ...flat, vertexColors: true }), -3);
  const shade = new THREE.MeshBasicMaterial({ ...flat, vertexColors: true, transparent: true, opacity: shadowMap ? SHADE.cast : SHADE.alone });
  add(buildFloorShadow(FLOOR_SHADE.radius, FLOOR_SHADE.color), shade, -2, 0.002);
  if (shadowMap) {
    const cast = new THREE.ShadowMaterial({ color: FLOOR_SHADE.color, opacity: CAST_OPACITY, toneMapped: false, depthWrite: false });
    // Fades out before the edge of the shadow map, as a shadow does in a room lit from all round.
    cast.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec2 vFloor;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvFloor = position.xz;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nvarying vec2 vFloor;")
        .replace("( 1.0 - getShadowMask() )", "( 1.0 - getShadowMask() ) * ( 1.0 - smoothstep( 0.15, 1.15, length( vFloor ) ) )");
    };
    add(new THREE.PlaneGeometry(2.4, 2.4).rotateX(-Math.PI / 2), cast, -1, 0.001).receiveShadow = true;
  }

  let room: THREE.WebGLRenderTarget | null = null;
  try {
    room = renderRoom(gl, environment);
  } catch (error) {
    console.warn("[studio] no reflections:", error);
  }
  if (room) {
    scene.environment = room.texture;
    scene.environmentIntensity = STUDIO.environment;
  } else {
    // The same light, without anything to reflect.
    const probe = roomLightProbe();
    probe.intensity = STUDIO.environment;
    set.add(probe);
  }
  scene.background = new THREE.Color(background);
  scene.add(set);

  return () => {
    scene.remove(set);
    scene.environment = null;
    room?.dispose();
    set.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      }
      const light = o as THREE.DirectionalLight;
      if (light.isDirectionalLight) light.dispose();
    });
  };
}
