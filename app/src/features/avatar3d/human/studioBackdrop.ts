/**
 * backdrop — a sweep of photographic paper, floor to wall in one curve, with
 * the gradient a studio light leaves on it. Colours are per vertex: there is
 * no canvas to paint a texture with on React Native.
 */
import * as THREE from "three";

import type { StudioBackdrop } from "./studio";

/** The figure the pool of light is placed for, in metres. */
const NOMINAL_HEIGHT = 1.7;

const WIDTH = 16;
const FRONT = 9;
const BACK = -3.4;
const CURVE = 1.8;
const TOP = 7;
const COLUMNS = 48;

/** Points along the sweep, front of the floor to the top of the wall: [y, z]. */
function profile(): [number, number][] {
  const points: [number, number][] = [];
  const bend = BACK + CURVE;
  for (let i = 0; i <= 24; i++) points.push([0, FRONT + (bend - FRONT) * (i / 24)]);
  for (let i = 1; i <= 16; i++) {
    const a = (i / 16) * (Math.PI / 2);
    points.push([CURVE * (1 - Math.cos(a)), bend - CURVE * Math.sin(a)]);
  }
  for (let i = 1; i <= 24; i++) points.push([CURVE + (TOP - CURVE) * (i / 24), BACK]);
  return points;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function buildBackdrop({ top, glow, floor }: StudioBackdrop): THREE.BufferGeometry {
  const rows = profile();
  const position: number[] = [];
  const color: number[] = [];
  const index: number[] = [];
  const cTop = new THREE.Color(top);
  const cGlow = new THREE.Color(glow);
  const cFloor = new THREE.Color(floor);
  const c = new THREE.Color();
  rows.forEach(([y, z], r) => {
    for (let i = 0; i <= COLUMNS; i++) {
      const x = (i / COLUMNS - 0.5) * WIDTH;
      position.push(x, y, z);
      // A pool of light on the wall behind the chest, falling off to the corners.
      const pool = Math.exp(-((x / 1.7) ** 2 + ((y - NOMINAL_HEIGHT * 0.62) / 1.5) ** 2) * 0.7);
      const wall = smooth(0, 0.9, y);
      c.copy(cFloor).lerp(cTop, wall * 0.9 + 0.1 * smooth(1, 5, Math.abs(x)));
      c.lerp(cGlow, pool * (0.35 + 0.65 * wall));
      color.push(c.r, c.g, c.b);
      if (r + 1 < rows.length && i < COLUMNS) {
        const a = r * (COLUMNS + 1) + i;
        index.push(a, a + 1, a + COLUMNS + 1, a + 1, a + COLUMNS + 2, a + COLUMNS + 1);
      }
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(color, 3));
  geometry.setIndex(index);
  return geometry;
}

/** A disc that is dark in the middle and clear at the rim, for the shade under the feet. */
export function buildFloorShadow(radius: number, color: string): THREE.BufferGeometry {
  const rings = 14;
  const spokes = 40;
  const ink = new THREE.Color(color);
  const position: number[] = [];
  const rgba: number[] = [];
  const index: number[] = [];
  for (let r = 0; r <= rings; r++) {
    const t = r / rings;
    const alpha = (1 - smooth(0, 1, t)) ** 1.6;
    for (let s = 0; s <= spokes; s++) {
      const a = (s / spokes) * Math.PI * 2;
      position.push(Math.cos(a) * radius * t, 0, Math.sin(a) * radius * t);
      rgba.push(ink.r, ink.g, ink.b, alpha);
      if (r < rings && s < spokes) {
        const i = r * (spokes + 1) + s;
        index.push(i, i + 1, i + spokes + 1, i + 1, i + spokes + 2, i + spokes + 1);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(rgba, 4));
  geometry.setIndex(index);
  return geometry;
}
