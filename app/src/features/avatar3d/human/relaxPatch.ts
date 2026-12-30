/**
 * Even out part of a garment after the body has been reshaped.
 *
 * Cloth that spans the chest does not follow every point of the skin under it,
 * whatever the shape sliders do there. The first `count` vertices are smoothed
 * without shrinking (each pass in is followed by one back out); the others hold
 * still and anchor them. An open edge is smoothed along itself, so it stays an
 * even line and is not drawn into the cloth.
 */
export type Patch = { start: Int32Array; links: Int32Array };

/** Neighbours of the first `count` vertices, worked out once per garment. */
export function patchLinks(index: ArrayLike<number>, count: number): Patch {
  const around: Map<number, number>[] = Array.from({ length: count }, () => new Map<number, number>());
  const join = (a: number, b: number) => {
    if (a < count) around[a].set(b, (around[a].get(b) ?? 0) + 1);
  };
  for (let t = 0; t < index.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = index[t + k];
      const b = index[t + ((k + 1) % 3)];
      join(a, b);
      join(b, a);
    }
  }
  const start = new Int32Array(count + 1);
  const links: number[] = [];
  around.forEach((near, i) => {
    const open = Array.from(near).filter(([, faces]) => faces === 1).map(([j]) => j);
    links.push(...(open.length ? open : near.keys()));
    start[i + 1] = links.length;
  });
  return { start, links: Int32Array.from(links) };
}

export function relaxPatch(positions: Float32Array, { start, links }: Patch, passes: number): void {
  const count = start.length - 1;
  const next = new Float32Array(count * 3);
  for (let pass = 0; pass < passes * 2; pass++) {
    const step = pass % 2 ? -0.53 : 0.5;
    for (let i = 0; i < count; i++) {
      const n = start[i + 1] - start[i];
      for (let k = 0; k < 3; k++) {
        const here = positions[i * 3 + k];
        let sum = 0;
        for (let l = start[i]; l < start[i + 1]; l++) sum += positions[links[l] * 3 + k];
        next[i * 3 + k] = n ? here + step * (sum / n - here) : here;
      }
    }
    positions.set(next);
  }
}
