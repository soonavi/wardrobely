/**
 * studioRoom — the photographed studio the figure stands in, as light.
 *
 * Nothing here is an image file. The room is a sphere of 96 x 48 coloured
 * points (./studioRoom.data.ts, from a CC0 Poly Haven HDRI) with the lamps from
 * ./studio.ts hung in it as glowing panels. three photographs that once into a
 * small prefiltered cube, which is what materials reflect.
 *
 * Doing it with vertex colours keeps full brightness range without a float
 * texture, a PNG that loses its alpha, or a decoder a phone may not have. The
 * one thing it does need is a half-float render target. Where the GPU has none,
 * `roomLightProbe` gives the same light without the reflections.
 */
import * as THREE from "three";

import { STUDIO_PANELS, type StudioPanel } from "./studio";
import { ROOM_HEIGHT, ROOM_RGBE, ROOM_WIDTH } from "./studioRoom.data";

const RADIUS = 5;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function decodeBase64(text: string): Uint8Array {
  const clean = text.replace(/=+$/, "");
  const out = new Uint8Array((clean.length * 3) >> 2);
  let bits = 0;
  let held = 0;
  let at = 0;
  for (let i = 0; i < clean.length; i++) {
    bits = ((bits << 6) | ALPHABET.indexOf(clean[i])) & 0xffffff;
    held += 6;
    if (held >= 8) {
      held -= 8;
      out[at++] = (bits >> held) & 255;
    }
  }
  return out;
}

let decoded: Float32Array | null = null;

/** The room's brightness, linear RGB, row 0 straight up; averages 1 over the sphere. */
export function roomRadiance(): Float32Array {
  if (decoded) return decoded;
  const bytes = decodeBase64(ROOM_RGBE);
  const out = new Float32Array(ROOM_WIDTH * ROOM_HEIGHT * 3);
  for (let i = 0; i < ROOM_WIDTH * ROOM_HEIGHT; i++) {
    const scale = Math.pow(2, bytes[i * 4 + 3] - 136);
    for (let c = 0; c < 3; c++) out[i * 3 + c] = bytes[i * 4 + c] * scale;
  }
  decoded = out;
  return out;
}

/** The direction the middle of a room pixel is seen in. */
function directionOf(column: number, row: number, out: THREE.Vector3): THREE.Vector3 {
  const theta = ((row + 0.5) / ROOM_HEIGHT) * Math.PI;
  const phi = ((column + 0.5) / ROOM_WIDTH) * Math.PI * 2;
  return out.set(Math.sin(theta) * Math.sin(phi), Math.cos(theta), Math.sin(theta) * Math.cos(phi));
}

function roomGeometry(): THREE.BufferGeometry {
  const rgb = roomRadiance();
  const count = ROOM_WIDTH * ROOM_HEIGHT;
  const position = new Float32Array((count + 2) * 3);
  const color = new Float32Array((count + 2) * 3);
  const index: number[] = [];
  const v = new THREE.Vector3();
  color.set(rgb);
  for (let y = 0; y < ROOM_HEIGHT; y++) {
    for (let x = 0; x < ROOM_WIDTH; x++) {
      const a = y * ROOM_WIDTH + x;
      directionOf(x, y, v).multiplyScalar(RADIUS).toArray(position, a * 3);
      if (y === ROOM_HEIGHT - 1) continue;
      const b = y * ROOM_WIDTH + ((x + 1) % ROOM_WIDTH);
      index.push(a, b, a + ROOM_WIDTH, b, b + ROOM_WIDTH, a + ROOM_WIDTH);
    }
  }
  // Close the poles with the average of the row beside them.
  for (const [at, row, y] of [[count, 0, RADIUS], [count + 1, ROOM_HEIGHT - 1, -RADIUS]] as const) {
    position[at * 3 + 1] = y;
    for (let x = 0; x < ROOM_WIDTH; x++) {
      const a = row * ROOM_WIDTH + x;
      for (let c = 0; c < 3; c++) color[at * 3 + c] += rgb[a * 3 + c] / ROOM_WIDTH;
      index.push(at, a, row * ROOM_WIDTH + ((x + 1) % ROOM_WIDTH));
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(color, 3));
  geometry.setIndex(index);
  return geometry;
}

const PANEL_STEPS = 8;

/** Brightness across a softbox: a hot middle, darker cloth towards the frame. `u`, `v` run -1..1. */
function panelFalloff(u: number, v: number): number {
  return 1 - 0.45 * Math.min(1, (u * u + v * v) / 1.4);
}

function panelMesh(panel: StudioPanel): THREE.Mesh {
  const geometry = new THREE.PlaneGeometry(panel.width, panel.height, PANEL_STEPS, PANEL_STEPS);
  const position = geometry.attributes.position;
  const color = new Float32Array(position.count * 3);
  const base = new THREE.Color(panel.color);
  const c = new THREE.Color();
  for (let i = 0; i < position.count; i++) {
    const k = panelFalloff((position.getX(i) * 2) / panel.width, (position.getY(i) * 2) / panel.height);
    c.copy(base).multiplyScalar(panel.radiance * k).toArray(color, i * 3);
  }
  geometry.setAttribute("color", new THREE.BufferAttribute(color, 3));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false }));
  mesh.position.set(...panel.direction).normalize().multiplyScalar(RADIUS * 0.9);
  mesh.lookAt(0, 0, 0);
  return mesh;
}

/** The room and its lamps, to be photographed by `PMREMGenerator.fromScene`. */
export function buildRoomScene(): { scene: THREE.Scene; dispose: () => void } {
  const scene = new THREE.Scene();
  scene.add(new THREE.Mesh(roomGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, toneMapped: false })));
  for (const panel of STUDIO_PANELS) scene.add(panelMesh(panel));
  return {
    scene,
    dispose: () =>
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      }),
  };
}

/** Can this GPU draw into the half-float target the prefiltered cube needs? three does not check; it would just come out black. */
export function canDrawHalfFloat(renderer: THREE.WebGLRenderer): boolean {
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false });
  const before = renderer.getRenderTarget();
  try {
    renderer.setRenderTarget(target);
    const gl = renderer.getContext();
    return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  } catch {
    return false;
  } finally {
    renderer.setRenderTarget(before);
    target.dispose();
  }
}

/** The reflected room, or null where the GPU cannot make one. */
export function renderRoom(renderer: THREE.WebGLRenderer, size: number): THREE.WebGLRenderTarget | null {
  if (!canDrawHalfFloat(renderer)) return null;
  const room = buildRoomScene();
  const generator = new THREE.PMREMGenerator(renderer);
  try {
    return generator.fromScene(room.scene, 0, 0.1, 20, { size });
  } finally {
    generator.dispose();
    room.dispose();
  }
}

/** The same light as nine numbers per colour: shading without reflections. */
export function roomLightProbe(): THREE.LightProbe {
  const sh = new THREE.SphericalHarmonics3();
  const basis: number[] = new Array(9).fill(0);
  const v = new THREE.Vector3();
  const add = (direction: THREE.Vector3, r: number, g: number, b: number, solidAngle: number) => {
    THREE.SphericalHarmonics3.getBasisAt(direction, basis);
    for (let j = 0; j < 9; j++) {
      const k = basis[j] * solidAngle;
      sh.coefficients[j].x += r * k;
      sh.coefficients[j].y += g * k;
      sh.coefficients[j].z += b * k;
    }
  };
  const rgb = roomRadiance();
  for (let y = 0; y < ROOM_HEIGHT; y++) {
    const solidAngle = Math.sin(((y + 0.5) / ROOM_HEIGHT) * Math.PI) * (Math.PI / ROOM_HEIGHT) * ((2 * Math.PI) / ROOM_WIDTH);
    for (let x = 0; x < ROOM_WIDTH; x++) {
      const i = (y * ROOM_WIDTH + x) * 3;
      add(directionOf(x, y, v), rgb[i], rgb[i + 1], rgb[i + 2], solidAngle);
    }
  }
  const color = new THREE.Color();
  for (const panel of STUDIO_PANELS) {
    color.set(panel.color).multiplyScalar(panel.radiance * 0.8);
    add(v.set(...panel.direction).normalize(), color.r, color.g, color.b, (panel.width * panel.height) / (RADIUS * 0.9) ** 2);
  }
  return new THREE.LightProbe(sh, 1);
}
