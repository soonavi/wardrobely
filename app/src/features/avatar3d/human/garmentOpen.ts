/**
 * garmentOpen — hangs a jacket or coat open.
 *
 * Garments whose build says which vertices are the two fronts (`fronts: [left,
 * right]`, first in the vertex list) are opened the way a wearer does it: each
 * front swings back towards its own side seam, lapel and buttons and all.
 */
import type { GarmentRest } from "./garmentPhoto";

/** Reads the `fronts` extra; null when the part has none. */
export function parseFronts(raw: unknown): [number, number] | null {
  if (!Array.isArray(raw) || raw.length !== 2) return null;
  const [left, right] = raw;
  return Number.isInteger(left) && Number.isInteger(right) && left >= 0 && right >= 0 && left + right > 0 ? [left, right] : null;
}

const smooth = (x: number, a: number, b: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/** How far each vertex moves, in metres, between closed and open. */
export function openSwing(rest: GarmentRest, fronts: [number, number]): Float32Array {
  const { positions: pos } = rest;
  const [left, right] = fronts;
  const out = new Float32Array(pos.length);
  const count = Math.min(left + right, pos.length / 3);
  let lo = Infinity, hi = -Infinity, side = 0;
  for (let i = 0; i < count; i++) {
    lo = Math.min(lo, pos[i * 3 + 1]); hi = Math.max(hi, pos[i * 3 + 1]);
    side = Math.max(side, Math.abs(pos[i * 3]));
  }
  for (let i = 0; i < count; i++) {
    const sign = i < left ? 1 : -1;
    const down = (hi - pos[i * 3 + 1]) / Math.max(hi - lo, 1e-3);
    // Held at the collar, widest at the hem.
    const gap = 0.075 * smooth(down, 0.05, 0.4) + 0.02 * down;
    // 1 at the front edge, 0 at the side seam.
    const w = 1 - smooth(pos[i * 3] * sign, 0.0, side * 0.95);
    out[i * 3] = sign * gap * w;
    // Cloth pushed sideways stands away from the body, most over the chest,
    // which it would otherwise be pushed into.
    const chest = smooth(down, 0.08, 0.3) * (1 - 0.6 * smooth(down, 0.4, 0.8));
    out[i * 3 + 2] = gap * 0.22 * 4 * w * (1 - w) + 0.03 * chest * w;
  }
  return out;
}
