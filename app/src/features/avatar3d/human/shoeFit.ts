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

/** One shoe seen from the middle of the leg in it: how far out it is, by height and direction. */
type Reach = { side: number; floor: number; cx: number; cz: number; hem: number; at: Float32Array };

function measure(side: number, cloth: Float32Array, shoes: Float32Array): Reach | null {
  let floor = Infinity, hem = Infinity;
  for (let i = 0; i < shoes.length; i += 3) if (shoes[i] * side > 0) floor = Math.min(floor, shoes[i + 1]);
  for (let i = 0; i < cloth.length; i += 3) if (cloth[i] * side > 0) hem = Math.min(hem, cloth[i + 1]);
  if (!Number.isFinite(floor) || !(hem < floor + STEP * LEVELS)) return null;
  let cx = 0, cz = 0, n = 0;
  for (let i = 0; i < cloth.length; i += 3) {
    if (cloth[i] * side <= 0 || cloth[i + 1] > hem + 0.03) continue;
    cx += cloth[i]; cz += cloth[i + 2]; n++;
  }
  const reach: Reach = { side, floor, cx: cx / n, cz: cz / n, hem, at: new Float32Array(ANGLES * LEVELS) };
  for (let i = 0; i < shoes.length; i += 3) {
    if (shoes[i] * side <= 0) continue;
    const level = Math.floor((shoes[i + 1] - floor) / STEP);
    if (level < 0 || level >= LEVELS) continue;
    const r = Math.hypot(shoes[i] - reach.cx, shoes[i + 2] - reach.cz);
    const a = Math.floor(direction(reach, shoes[i], shoes[i + 2]));
    for (const b of [a - 1, a, a + 1]) {
      const k = level * ANGLES + ((b + ANGLES) % ANGLES);
      if (r > reach.at[k]) reach.at[k] = r;
    }
  }
  return reach;
}

/** 0..ANGLES round the leg, from the toe. */
function direction(reach: Reach, x: number, z: number): number {
  return ((Math.atan2(x - reach.cx, z - reach.cz) / (2 * Math.PI) + 1) % 1) * ANGLES;
}

function read(reach: Reach, a: number, level: number): number {
  const a0 = Math.floor(a), l0 = Math.min(Math.max(Math.floor(level), 0), LEVELS - 1), l1 = Math.min(l0 + 1, LEVELS - 1);
  const fa = a - a0, fl = Math.min(Math.max(level - l0, 0), 1);
  const row = (r: number) => reach.at[r * ANGLES + (a0 % ANGLES)] * (1 - fa) + reach.at[r * ANGLES + ((a0 + 1) % ANGLES)] * fa;
  return row(l0) * (1 - fl) + row(l1) * fl;
}

/** Move every cloth vertex of one leg to the distance `want` gives for it. */
function reseat(cloth: Float32Array, reach: Reach, want: (r: number, a: number, y: number) => number): boolean {
  let moved = false;
  for (let i = 0; i < cloth.length; i += 3) {
    if (cloth[i] * reach.side <= 0) continue;
    const dx = cloth[i] - reach.cx, dz = cloth[i + 2] - reach.cz;
    const r = Math.hypot(dx, dz);
    if (r < 1e-6) continue;
    const to = want(r, direction(reach, cloth[i], cloth[i + 2]), cloth[i + 1]);
    if (to === r) continue;
    cloth[i] = reach.cx + (dx / r) * to;
    cloth[i + 2] = reach.cz + (dz / r) * to;
    moved = true;
  }
  return moved;
}

/**
 * Stand trouser legs just outside the shoes under them. Returns whether
 * anything moved. Cloth that clears the shoe already is left alone.
 */
export function drapeOverShoes(cloth: Float32Array, shoes: Float32Array, gap = 0.004, most = 0.05): boolean {
  let moved = false;
  for (const side of [1, -1]) {
    const reach = measure(side, cloth, shoes);
    if (!reach) continue;
    // Only the shoe from the hem up is in the way; the toe below it is not.
    const first = Math.max(Math.floor((reach.hem - reach.floor) / STEP), 0);
    for (let l = first + 1; l < LEVELS; l++) {
      for (let a = 0; a < ANGLES; a++) {
        const k = l * ANGLES + a;
        reach.at[k] = Math.max(reach.at[k], reach.at[k - ANGLES] - STEP * SLOPE);
      }
    }
    // Cloth spans from one high point to the next; it does not follow every lace.
    for (let l = first; l < LEVELS; l++) {
      for (let pass = 0; pass < 3; pass++) {
        const row = reach.at.slice(l * ANGLES, (l + 1) * ANGLES);
        for (let a = 0; a < ANGLES; a++) {
          reach.at[l * ANGLES + a] = Math.max(row[a], (row[(a + ANGLES - 2) % ANGLES] + row[(a + 2) % ANGLES]) / 2);
        }
      }
    }
    const top = reach.floor + STEP * LEVELS;
    // How far the innermost cloth of each patch must go. The whole patch then
    // goes that far together, so folds and the turned-in hem keep their depth.
    const need = new Float32Array(ANGLES * LEVELS);
    const patch = (level: number, a: number) => Math.min(Math.max(level, 0), LEVELS - 1) * ANGLES + ((a + ANGLES) % ANGLES);
    for (let i = 0; i < cloth.length; i += 3) {
      const x = cloth[i], y = cloth[i + 1], z = cloth[i + 2];
      if (x * side <= 0 || y >= top) continue;
      const a = direction(reach, x, z), level = (y - reach.floor) / STEP;
      const short = read(reach, a, Math.max(level, first)) + gap - Math.hypot(x - reach.cx, z - reach.cz);
      if (short <= 0) continue;
      for (let l = -1; l <= 1; l++) for (let b = -1; b <= 1; b++) {
        const k = patch(Math.floor(level) + l, Math.floor(a) + b);
        need[k] = Math.max(need[k], Math.min(short, most));
      }
    }
    const push: Reach = { ...reach, at: need };
    moved = reseat(cloth, reach, (r, a, y) =>
      y >= top ? r : r + read(push, a, (y - reach.floor) / STEP) * (1 - smoothstep(top - 0.05, top, y))) || moved;
  }
  return moved;
}

/** Draw close-fitting legs in to pass inside the top of a boot. Shoes below the ankle are left alone. */
export function tuckIntoBoots(cloth: Float32Array, shoes: Float32Array, gap = 0.005): boolean {
  let moved = false;
  for (const side of [1, -1]) {
    const reach = measure(side, cloth, shoes);
    if (!reach) continue;
    const top = new Float32Array(ANGLES);
    for (let l = 0; l < LEVELS; l++) for (let a = 0; a < ANGLES; a++) if (reach.at[l * ANGLES + a] > 0) top[a] = l;
    if (Math.min(...top) * STEP < 0.13) continue;
    moved = reseat(cloth, reach, (r, a, y) => {
      const rim = top[Math.floor(a) % ANGLES] - 1;
      const level = (y - reach.floor) / STEP;
      const most = read(reach, a, Math.min(level, rim)) - gap + Math.max(level - rim, 0) * STEP * 0.6;
      return Math.min(r, Math.max(most, 0.01));
    }) || moved;
  }
  return moved;
}
