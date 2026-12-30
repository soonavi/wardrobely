/**
 * clothFit — keeps clothes outside the skin at every body shape.
 *
 * Cloth follows a guide surface that floats over the body. The two change shape
 * nearly together but not quite, and a few millimetres' difference is enough for
 * a shoulder to come through a vest. Plain arrays in, plain arrays changed.
 *
 * This runs on every step of a body slider, so the skin's layout is worked out
 * once and shared by all garments, and the nearest skin is walked to from where
 * it was, not searched for.
 */
import { cellKey, shareWithNeighbours, type Layer } from "./accessoryFit";

/** Which skin points are joined: those of point i are ring[start[i]] to ring[start[i + 1]]. */
export type SkinMesh = { index: Uint32Array; start: Uint32Array; ring: Uint32Array };

/** For each cloth vertex, the skin under it (-1: none near), and how far off it was cut to stand. */
export type SkinContact = { under: Int32Array; gap: Float32Array };

const CELL = 0.02;
/** How many cells out to look for skin. */
const REACH = 4;
/** Skin further away than this is not what the cloth is lying on. */
const NEAR = 0.06;
const LEAST = 0.002;

export function skinMesh(index: Uint32Array, count: number): SkinMesh {
  // Each edge is met once from either side, which is all the walk needs.
  const start = new Uint32Array(count + 1);
  for (let i = 0; i < index.length; i++) start[index[i] + 1] += 2;
  for (let i = 0; i < count; i++) start[i + 1] += start[i];
  const at = start.slice(0, count);
  const ring = new Uint32Array(index.length * 2);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t], b = index[t + 1], c = index[t + 2];
    ring[at[a]++] = b; ring[at[a]++] = c;
    ring[at[b]++] = c; ring[at[b]++] = a;
    ring[at[c]++] = a; ring[at[c]++] = b;
  }
  return { index, start, ring };
}

export function skinLayer(at: Float32Array, { index }: SkinMesh): Layer {
  const normal = new Float32Array(at.length);
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3, b = index[t + 1] * 3, c = index[t + 2] * 3;
    const ux = at[b] - at[a], uy = at[b + 1] - at[a + 1], uz = at[b + 2] - at[a + 2];
    const vx = at[c] - at[a], vy = at[c + 1] - at[a + 1], vz = at[c + 2] - at[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    normal[a] += x; normal[a + 1] += y; normal[a + 2] += z;
    normal[b] += x; normal[b + 1] += y; normal[b + 2] += z;
    normal[c] += x; normal[c + 1] += y; normal[c + 2] += z;
  }
  for (let i = 0; i < normal.length; i += 3) {
    const l = Math.sqrt(normal[i] ** 2 + normal[i + 1] ** 2 + normal[i + 2] ** 2) || 1;
    normal[i] /= l; normal[i + 1] /= l; normal[i + 2] /= l;
  }
  return { at, normal };
}

const cell = (v: number) => Math.floor(v / CELL);

/** The skin's points by where they are, for `findSkin`. */
export function bucketSkin(at: Float32Array, mesh: SkinMesh): Map<number, number[]> {
  const cells = new Map<number, number[]>();
  for (let i = 0; i < mesh.start.length - 1; i++) {
    if (mesh.start[i] === mesh.start[i + 1]) continue;
    const key = cellKey(cell(at[i * 3]), cell(at[i * 3 + 1]), cell(at[i * 3 + 2]));
    const bucket = cells.get(key);
    if (bucket) bucket.push(i);
    else cells.set(key, [i]);
  }
  return cells;
}

function search(x: number, y: number, z: number, at: Float32Array, cells: Map<number, number[]>): number {
  const cx = cell(x), cy = cell(y), cz = cell(z);
  let best = Infinity, hit = -1;
  // Outward shell by shell, until nothing further out could be nearer.
  for (let r = 0; r <= REACH && best > ((r - 1) * CELL) ** 2; r++) {
    for (let i = -r; i <= r; i++) for (let j = -r; j <= r; j++) {
      const step = Math.abs(i) === r || Math.abs(j) === r || r === 0 ? 1 : 2 * r;
      for (let k = -r; k <= r; k += step) {
        const bucket = cells.get(cellKey(cx + i, cy + j, cz + k));
        if (!bucket) continue;
        for (const s of bucket) {
          const d = (x - at[s * 3]) ** 2 + (y - at[s * 3 + 1]) ** 2 + (z - at[s * 3 + 2]) ** 2;
          if (d < best) { best = d; hit = s; }
        }
      }
    }
  }
  return hit;
}

/** From skin point `h`, step to whichever neighbour is nearer until none is. */
function walk(h: number, x: number, y: number, z: number, at: Float32Array, { start, ring }: SkinMesh): number {
  let best = (x - at[h * 3]) ** 2 + (y - at[h * 3 + 1]) ** 2 + (z - at[h * 3 + 2]) ** 2;
  for (let from = -1; from !== h; ) {
    from = h;
    for (let i = start[from]; i < start[from + 1]; i++) {
      const s = ring[i] * 3;
      const d = (x - at[s]) ** 2 + (y - at[s + 1]) ** 2 + (z - at[s + 2]) ** 2;
      if (d < best) { best = d; h = ring[i]; }
    }
  }
  return h;
}

/** The body as built, and what has been found on it so far. `seeds` starts filled with -2. */
export type SkinCut = Layer & { cells: Map<number, number[]>; seeds: Int32Array };

/**
 * Work out, on the body as it was built, which skin lies under which cloth.
 * `bound` is the guide point each vertex hangs from. Clothes share those, so the
 * search is done once for each and every vertex walks on from there.
 */
export function findSkin(cloth: Float32Array, bound: (vertex: number) => number, cut: SkinCut, mesh: SkinMesh, most: number): SkinContact {
  const { at, normal, cells, seeds } = cut;
  const n = cloth.length / 3;
  const under = new Int32Array(n).fill(-1), gap = new Float32Array(n);
  for (let v = 0; v < n; v++) {
    const x = cloth[v * 3], y = cloth[v * 3 + 1], z = cloth[v * 3 + 2];
    const g = bound(v);
    if (seeds[g] === -2) seeds[g] = search(at[g * 3], at[g * 3 + 1], at[g * 3 + 2], at, cells);
    if (seeds[g] < 0) continue;
    const hit = walk(seeds[g], x, y, z, at, mesh), h = hit * 3;
    if ((x - at[h]) ** 2 + (y - at[h + 1]) ** 2 + (z - at[h + 2]) ** 2 > NEAR * NEAR) continue;
    under[v] = hit;
    const off = (x - at[h]) * normal[h] + (y - at[h + 1]) * normal[h + 1] + (z - at[h + 2]) * normal[h + 2];
    gap[v] = Math.min(most, Math.max(LEAST, off));
  }
  return { under, gap };
}

/** For each vertex, the first one at the same place: where pattern pieces meet, cloth has several. */
export type Seams = { first: Uint32Array; index: Uint32Array };

export function closeSeams(index: ArrayLike<number>, weld: ArrayLike<number>): Seams {
  const seen = new Map<number, number>();
  const first = Uint32Array.from(weld, (id, v) => {
    if (!seen.has(id)) seen.set(id, v);
    return seen.get(id)!;
  });
  return { first, index: Uint32Array.from(index, (v) => first[v]) };
}

/**
 * Lift cloth that has sunk into the skin back out of it. Returns whether
 * anything moved. With `seams`, both sides of a seam move as one.
 */
export function clearSkin(cloth: Float32Array, index: ArrayLike<number>, { at, normal }: Layer, mesh: SkinMesh, { under, gap }: SkinContact, seams?: Seams | null): boolean {
  let moved = false;
  const first = seams?.first;
  // A lift can carry a vertex to skin that faces another way; a few settle it.
  for (let pass = 0; pass < 4; pass++) {
    let push: Float32Array | null = null;
    for (let v = 0; v < gap.length; v++) {
      if (under[v] < 0) continue;
      const x = cloth[v * 3], y = cloth[v * 3 + 1], z = cloth[v * 3 + 2];
      const h = walk(under[v], x, y, z, at, mesh) * 3;
      const nx = normal[h], ny = normal[h + 1], nz = normal[h + 2];
      const short = gap[v] - ((x - at[h]) * nx + (y - at[h + 1]) * ny + (z - at[h + 2]) * nz);
      if (short <= 1e-4) continue;
      push ??= new Float32Array(cloth.length);
      const to = (first ? first[v] : v) * 3;
      if (first && push[to] ** 2 + push[to + 1] ** 2 + push[to + 2] ** 2 >= short * short) continue;
      push[to] = nx * short; push[to + 1] = ny * short; push[to + 2] = nz * short;
    }
    if (!push) break;
    moved = true;
    const shared = shareWithNeighbours(push, seams?.index ?? index, 4);
    for (let v = 0; v < gap.length; v++) {
      const from = (first ? first[v] : v) * 3;
      for (let k = 0; k < 3; k++) cloth[v * 3 + k] += shared[from + k];
    }
  }
  return moved;
}

/**
 * Even out sleeves, and the line of their hems. Under a heavy arm the skin a
 * sleeve was bound to folds, and drags single points of the cloth with it. Edges
 * are averaged only along themselves, so a hem keeps its length and its width.
 */
export function calmSleeves(cloth: Float32Array, index: ArrayLike<number>, first: ArrayLike<number> | null, sleeve: Uint8Array, passes: number): void {
  const of = (v: number) => (first ? first[v] : v);
  const uses = new Map<number, number>();
  const n = sleeve.length;
  for (let t = 0; t < index.length; t += 3) for (let k = 0; k < 3; k++) {
    const a = of(index[t + k]), b = of(index[t + ((k + 1) % 3)]);
    if (a === b || (!sleeve[a] && !sleeve[b])) continue;
    const key = Math.min(a, b) * n + Math.max(a, b);
    uses.set(key, (uses.get(key) ?? 0) + 1);
  }
  const rim = new Uint8Array(n);
  uses.forEach((count, key) => { if (count === 1) rim[Math.floor(key / n)] = rim[key % n] = 1; });
  const sum = new Float32Array(n * 4);
  for (let pass = 0; pass < passes; pass++) {
    sum.fill(0);
    uses.forEach((count, key) => {
      const a = Math.floor(key / n), b = key % n;
      for (const [to, from] of [[a, b], [b, a]]) {
        if (!sleeve[to] || (rim[to] && count !== 1)) continue;
        for (let k = 0; k < 3; k++) sum[to * 4 + k] += cloth[from * 3 + k];
        sum[to * 4 + 3]++;
      }
    });
    for (let v = 0; v < n; v++) {
      const c = sum[v * 4 + 3];
      if (c && of(v) === v) for (let k = 0; k < 3; k++) cloth[v * 3 + k] += (sum[v * 4 + k] / c - cloth[v * 3 + k]) * 0.5;
    }
    if (first) for (let v = 0; v < n; v++) if (first[v] !== v && sleeve[v]) for (let k = 0; k < 3; k++) cloth[v * 3 + k] = cloth[first[v] * 3 + k];
  }
}
