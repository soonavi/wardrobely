/**
 * shoeFit — two things a shoe does that no other garment does: it keeps its
 * shape whatever foot is in it, and trousers fall over it.
 *
 * Plain arrays in and out, so both can be tested without a renderer.
 */

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
  return t * t * (3 - 2 * t);
};

/**
 * Following the skin point by point would press the toes into the sole. So
 * below `from` a shoe is only scaled and moved, one foot at a time, to match
 * what the foot did; above `to` it follows the leg like any other cloth.
 *
 * `at` holds the followed positions and is corrected in place. `offset` is how
 * far each vertex stands from the skin it is bound to, the same before and after.
 */
export function stiffen(at: Float32Array, rest: Float32Array, offset: Float32Array, from: number, to: number): void {
  const n = rest.length / 3;
  for (const side of [1, -1]) {
    const mine: number[] = [];
    for (let i = 0; i < n; i++) if (rest[i * 3] * side >= 0) mine.push(i);
    const low = mine.filter((i) => rest[i * 3 + 1] < to);
    if (low.length < 3) continue;
    for (let axis = 0; axis < 3; axis++) {
      let a = 0, b = 0;
      for (const i of low) {
        const k = i * 3 + axis;
        a += rest[k] - offset[k];
        b += at[k] - offset[k];
      }
      a /= low.length;
      b /= low.length;
      let ab = 0, aa = 0;
      for (const i of low) {
        const k = i * 3 + axis;
        const d = rest[k] - offset[k] - a;
        ab += d * (at[k] - offset[k] - b);
        aa += d * d;
      }
      const scale = aa > 1e-9 ? Math.min(Math.max(ab / aa, 0.75), 1.4) : 1;
      for (const i of mine) {
        const k = i * 3 + axis;
        const soft = smoothstep(from, to, rest[i * 3 + 1]);
        at[k] = soft * at[k] + (1 - soft) * (b + scale * (rest[k] - a));
      }
    }
  }
}

const ANGLES = 48;
const STEP = 0.01;
const LEVELS = 26;
/** How quickly cloth pushed out by a shoe comes back in above it. */
const SLOPE = 0.45;

/**
 * Stand trouser legs just outside the shoes under them. Returns whether
 * anything moved. Cloth that clears the shoe already is left alone.
 */
export function drapeOverShoes(cloth: Float32Array, shoes: Float32Array, gap = 0.004, most = 0.05): boolean {
  let moved = false;
  for (const side of [1, -1]) {
    let floor = Infinity, hem = Infinity;
    for (let i = 0; i < shoes.length; i += 3) if (shoes[i] * side > 0) floor = Math.min(floor, shoes[i + 1]);
    for (let i = 0; i < cloth.length; i += 3) if (cloth[i] * side > 0) hem = Math.min(hem, cloth[i + 1]);
    const top = floor + STEP * LEVELS;
    if (!Number.isFinite(floor) || !(hem < top)) continue;
    let cx = 0, cz = 0, n = 0;
    for (let i = 0; i < cloth.length; i += 3) {
      if (cloth[i] * side <= 0 || cloth[i + 1] > hem + 0.03) continue;
      cx += cloth[i]; cz += cloth[i + 2]; n++;
    }
    cx /= n; cz /= n;

    const reach = new Float32Array(ANGLES * LEVELS);
    const angle = (x: number, z: number) => ((Math.atan2(x - cx, z - cz) / (2 * Math.PI) + 1) % 1) * ANGLES;
    for (let i = 0; i < shoes.length; i += 3) {
      if (shoes[i] * side <= 0) continue;
      const level = Math.floor((shoes[i + 1] - floor) / STEP);
      if (level < 0 || level >= LEVELS) continue;
      const r = Math.hypot(shoes[i] - cx, shoes[i + 2] - cz);
      const a = Math.floor(angle(shoes[i], shoes[i + 2]));
      for (const b of [a - 1, a, a + 1]) {
        const k = level * ANGLES + ((b + ANGLES) % ANGLES);
        if (r > reach[k]) reach[k] = r;
      }
    }
    // Only the shoe from the hem up is in the way; the toe below it is not.
    const first = Math.max(Math.floor((hem - floor) / STEP), 0);
    for (let l = first + 1; l < LEVELS; l++) {
      for (let a = 0; a < ANGLES; a++) {
        const k = l * ANGLES + a;
        reach[k] = Math.max(reach[k], reach[k - ANGLES] - STEP * SLOPE);
      }
    }
    const read = (a: number, l: number) => {
      const a0 = Math.floor(a), l0 = Math.min(Math.max(Math.floor(l), 0), LEVELS - 1), l1 = Math.min(l0 + 1, LEVELS - 1);
      const fa = a - a0, fl = Math.min(Math.max(l - l0, 0), 1);
      const row = (r: number) => reach[r * ANGLES + (a0 % ANGLES)] * (1 - fa) + reach[r * ANGLES + ((a0 + 1) % ANGLES)] * fa;
      return row(l0) * (1 - fl) + row(l1) * fl;
    };
    for (let i = 0; i < cloth.length; i += 3) {
      if (cloth[i] * side <= 0 || cloth[i + 1] >= top) continue;
      const dx = cloth[i] - cx, dz = cloth[i + 2] - cz;
      const r = Math.hypot(dx, dz);
      const need = read(angle(cloth[i], cloth[i + 2]), Math.max((cloth[i + 1] - floor) / STEP, first)) + gap - r;
      if (need <= 0 || r < 1e-6) continue;
      const push = Math.min(need, most) * (1 - smoothstep(top - 0.05, top, cloth[i + 1]));
      cloth[i] += (dx / r) * push;
      cloth[i + 2] += (dz / r) * push;
      moved = true;
    }
  }
  return moved;
}
