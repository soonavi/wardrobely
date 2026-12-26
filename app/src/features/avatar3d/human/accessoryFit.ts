/**
 * accessoryFit — makes an accessory sit on *this* outfit.
 *
 * The asset's hats are cut to a bare scalp and its straps to bare skin, because
 * the build cannot know what else is worn. Two adjustments finish the job:
 * hair is pressed down under a hat's crown, and belts, straps and scarves are
 * lifted over the cloth beneath them. Plain arrays in, plain arrays changed, so
 * both can be tested without a renderer.
 */

/** Where a hat's crown is in its vertex list: columns round the head, rows top to rim. */
export type Crown = [columns: number, stride: number, topRow: number, rimRow: number];

/** Hair stays this far inside the crown. */
const HAIR_GAP = 0.003;
/** Room for hair this many radians below the rim: held in at first, then free. */
const flare = (below: number) => 0.05 * below + 5 * Math.max(0, below - 0.7) ** 2;

/**
 * Pull every hair vertex that would come through the crown back inside it.
 * Hair just below the rim is eased in too, so an afro flares out from under a
 * hat instead of stepping out. Returns whether anything moved.
 */
export function pressUnderCrown(hair: Float32Array, hat: Float32Array, crown: Crown, centre: [number, number, number]): boolean {
  const [columns, stride, topRow, rimRow] = crown;
  const step = rimRow >= topRow ? 1 : -1;
  const rows = Math.abs(rimRow - topRow) + 1;
  const [cx, cy, cz] = centre;
  // Elevation and radius of every crown point, seen from inside the head.
  const phi = new Float32Array(columns * rows);
  const rad = new Float32Array(columns * rows);
  for (let c = 0; c < columns; c++) {
    for (let r = 0; r < rows; r++) {
      const v = (c * stride + topRow + r * step) * 3;
      const x = hat[v] - cx, y = hat[v + 1] - cy, z = hat[v + 2] - cz;
      phi[c * rows + r] = Math.atan2(y, Math.hypot(x, z));
      rad[c * rows + r] = Math.hypot(x, y, z);
    }
  }
  let moved = false;
  for (let i = 0; i < hair.length; i += 3) {
    const x = hair[i] - cx, y = hair[i + 1] - cy, z = hair[i + 2] - cz;
    const r = Math.hypot(x, y, z);
    if (r < 1e-6) continue;
    const p = Math.atan2(y, Math.hypot(x, z));
    const turn = Math.atan2(x, z) / (2 * Math.PI);
    const c = (Math.round((turn < 0 ? turn + 1 : turn) * columns) % columns) * rows;
    const rim = c + rows - 1;
    let limit: number;
    if (p <= phi[rim]) {
      limit = rad[rim] + flare(phi[rim] - p);
    } else {
      let k = 1;
      while (k < rows - 1 && phi[c + k] > p) k++;
      const a = phi[c + k - 1], b = phi[c + k];
      const t = a - b > 1e-6 ? Math.min(1, Math.max(0, (a - p) / (a - b))) : 0;
      limit = rad[c + k - 1] + (rad[c + k] - rad[c + k - 1]) * t;
    }
    limit -= HAIR_GAP;
    if (r <= limit) continue;
    const s = limit / r;
    hair[i] = cx + x * s; hair[i + 1] = cy + y * s; hair[i + 2] = cz + z * s;
    moved = true;
  }
  return moved;
}

/** Vertices that hang from one point and so move as one. */
export type FitGroup = { vertices: number[]; anchor: [number, number, number]; normal: [number, number, number] };

/** A group with this many vertices is a bag, not a link in a strap. */
export const BAG_SIZE = 60;

/** Clear air left between the cloth and what lies on it. */
const CLOTH_GAP = 0.0015;
/** Cloth further out than this is a sleeve or a hood, not what the strap lies on. */
const REACH_OUT = 0.1;
const REACH_IN = 0.06;
const MAX_LIFT = 0.07;
const CELL = 0.04;
/** Neighbouring links of a strap share a lift, so it bends instead of kinking. */
const LINK = 0.028;
/** A strap eases from its own lift to its bag's over this length. */
const EASE = 0.12;

const cellKey = (x: number, y: number, z: number) => (x + 512) * 1048576 + (y + 512) * 1024 + (z + 512);

/** Buckets the cloth near `points`; far cloth cannot matter and is left out. */
function bucketCloth(cloth: readonly Float32Array[], points: Float32Array): Map<number, number[]> {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i++) {
    const a = i % 3;
    if (points[i] < lo[a]) lo[a] = points[i];
    if (points[i] > hi[a]) hi[a] = points[i];
  }
  const cells = new Map<number, number[]>();
  for (const c of cloth) {
    for (let i = 0; i < c.length; i += 3) {
      const x = c[i], y = c[i + 1], z = c[i + 2];
      if (x < lo[0] - REACH_OUT || x > hi[0] + REACH_OUT || y < lo[1] - REACH_OUT || y > hi[1] + REACH_OUT) continue;
      if (z < lo[2] - REACH_OUT || z > hi[2] + REACH_OUT) continue;
      const key = cellKey(Math.floor(x / CELL), Math.floor(y / CELL), Math.floor(z / CELL));
      const bucket = cells.get(key);
      if (bucket) bucket.push(x, y, z);
      else cells.set(key, [x, y, z]);
    }
  }
  return cells;
}

/** How far a group must move along its normal to clear the cloth under it. */
function clearance(p: Float32Array, g: FitGroup, cells: Map<number, number[]>): number {
  const [ax, ay, az] = g.anchor;
  const [nx, ny, nz] = g.normal;
  // Two axes across the surface.
  const flat = Math.abs(ny) < 0.9;
  let ux = flat ? nz : 0, uy = flat ? 0 : -nz, uz = flat ? -nx : ny;
  const ul = Math.hypot(ux, uy, uz) || 1;
  ux /= ul; uy /= ul; uz /= ul;
  const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;

  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity, inner = Infinity;
  for (const i of g.vertices) {
    const x = p[i * 3] - ax, y = p[i * 3 + 1] - ay, z = p[i * 3 + 2] - az;
    const u = x * ux + y * uy + z * uz, v = x * vx + y * vy + z * vz, d = x * nx + y * ny + z * nz;
    if (u < u0) u0 = u;
    if (u > u1) u1 = u;
    if (v < v0) v0 = v;
    if (v > v1) v1 = v;
    if (d < inner) inner = d;
  }
  const pad = 0.008;
  u0 -= pad; u1 += pad; v0 -= pad; v1 += pad;

  // World box around the slab of space being asked about.
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const u of [u0, u1]) for (const v of [v0, v1]) for (const d of [-REACH_IN, REACH_OUT]) {
    const q = [ax + u * ux + v * vx + d * nx, ay + u * uy + v * vy + d * ny, az + u * uz + v * vz + d * nz];
    for (let k = 0; k < 3; k++) {
      if (q[k] < lo[k]) lo[k] = q[k];
      if (q[k] > hi[k]) hi[k] = q[k];
    }
  }
  const from = lo.map((c) => Math.floor(c / CELL)), to = hi.map((c) => Math.floor(c / CELL));
  let outer = -Infinity;
  for (let i = from[0]; i <= to[0]; i++) for (let j = from[1]; j <= to[1]; j++) for (let k = from[2]; k <= to[2]; k++) {
    const bucket = cells.get(cellKey(i, j, k));
    if (!bucket) continue;
    for (let q = 0; q < bucket.length; q += 3) {
      const x = bucket[q] - ax, y = bucket[q + 1] - ay, z = bucket[q + 2] - az;
      const d = x * nx + y * ny + z * nz;
      if (d <= outer || d > REACH_OUT || d < -REACH_IN) continue;
      const u = x * ux + y * uy + z * uz, v = x * vx + y * vy + z * vz;
      if (u >= u0 && u <= u1 && v >= v0 && v <= v1) outer = d;
    }
  }
  if (outer === -Infinity) return 0;
  return Math.min(MAX_LIFT, Math.max(0, outer - inner + CLOTH_GAP));
}

/** Move each group of `p` out until it clears `cloth`. Returns whether anything moved. */
export function liftOverCloth(p: Float32Array, groups: readonly FitGroup[], cloth: readonly Float32Array[]): boolean {
  if (cloth.length === 0) return false;
  const cells = bucketCloth(cloth, p);
  let shift = groups.map((g) => {
    const d = clearance(p, g, cells);
    return [g.normal[0] * d, g.normal[1] * d, g.normal[2] * d];
  });
  if (shift.every((s) => s[0] === 0 && s[1] === 0 && s[2] === 0)) return false;

  // Where each link is now (its anchor is the point of the body it hangs from).
  const at = groups.map((g) => [0, 1, 2].map((k) => g.vertices.reduce((sum, v) => sum + p[v * 3 + k], 0) / g.vertices.length));

  // Straps stay sewn to their bag: a link that starts inside it goes with it.
  const fixed = groups.map((g) => g.vertices.length >= BAG_SIZE);
  groups.forEach((bag, b) => {
    if (bag.vertices.length < BAG_SIZE) return;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const i of bag.vertices) for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], p[i * 3 + k]);
      hi[k] = Math.max(hi[k], p[i * 3 + k]);
    }
    groups.forEach((g, i) => {
      if (fixed[i] || !at[i].every((c, k) => c > lo[k] - 0.004 && c < hi[k] + 0.004)) return;
      fixed[i] = true;
      shift[i] = shift[b];
    });
  });

  const near = groups.map((_, i) => {
    const out: number[] = [];
    if (fixed[i]) return out;
    groups.forEach((o, j) => {
      if (o.vertices.length >= BAG_SIZE) return;
      if (Math.hypot(at[i][0] - at[j][0], at[i][1] - at[j][1], at[i][2] - at[j][2]) < LINK) out.push(j);
    });
    return out;
  });
  const size = (s: number[]) => Math.hypot(s[0], s[1], s[2]);
  // Widen each bump to its neighbours first, so that averaging cannot sink a
  // link back into the cloth it had just cleared.
  shift = shift.map((s, i) => near[i].reduce((best, j) => (size(shift[j]) > size(best) ? shift[j] : best), s));
  for (let pass = 0; pass < 2; pass++) {
    shift = shift.map((s, i) =>
      near[i].length ? [0, 1, 2].map((k) => near[i].reduce((sum, j) => sum + shift[j][k], 0) / near[i].length) : s
    );
  }
  const sewn = groups.map((_, i) => i).filter((i) => fixed[i] && groups[i].vertices.length < BAG_SIZE);
  shift = shift.map((s, i) => {
    if (fixed[i]) return s;
    let best = EASE, end = -1;
    for (const j of sewn) {
      const d = Math.hypot(at[i][0] - at[j][0], at[i][1] - at[j][1], at[i][2] - at[j][2]);
      if (d < best) { best = d; end = j; }
    }
    const t = 1 - best / EASE;
    return end < 0 ? s : [0, 1, 2].map((k) => s[k] + (shift[end][k] - s[k]) * t * t * (3 - 2 * t));
  });
  groups.forEach((g, i) => {
    const [x, y, z] = shift[i];
    for (const v of g.vertices) {
      p[v * 3] += x; p[v * 3 + 1] += y; p[v * 3 + 2] += z;
    }
  });
  return true;
}
