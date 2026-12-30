/**
 * skirtFit — keeps legs inside the skirt they are under.
 *
 * A skirt follows a surface of its own as the body changes shape, because
 * following two legs would tear it down the middle. That surface does not know
 * how far a particular pair of calves reaches, so after a reshape the cloth is
 * let out wherever a leg would come through it. Plain arrays, no three.js.
 */

/** Cells of the map of how far the legs reach: 2.5 cm of height, 5 degrees round. */
const RISE = 0.025;
const TURNS = 72;
/** Room between leg and cloth, metres. */
const ROOM = 0.004;
/** Cloth this far inside is not poked through but folded in between the legs. */
const DEEP = 0.09;
/** How much of what is let out at one height is still let out a row lower, and a row higher. */
const FALL = 0.94;
const CLIMB = 0.8;

const turnOf = (x: number, z: number) => ((Math.atan2(x, z) / (2 * Math.PI)) * TURNS + TURNS) % TURNS;

/** Three-tap blur of the map, round and up-down. */
function soften(map: Float32Array, rows: number, passes: number): Float32Array {
  let from = map;
  for (let n = 0; n < passes; n++) {
    const to = new Float32Array(from.length);
    for (let r = 0; r < rows; r++) {
      const above = Math.min(r + 1, rows - 1) * TURNS, below = Math.max(r - 1, 0) * TURNS;
      for (let t = 0; t < TURNS; t++) {
        const k = r * TURNS;
        to[k + t] = 0.4 * from[k + t] + 0.15 * (from[above + t] + from[below + t] + from[k + ((t + 1) % TURNS)] + from[k + ((t + TURNS - 1) % TURNS)]);
      }
    }
    from = to;
  }
  return from;
}

/** The map's value between its cells. */
function sample(map: Float32Array, rows: number, row: number, turn: number): number {
  const r0 = Math.floor(row), t0 = Math.floor(turn), fr = row - r0, ft = turn - t0;
  const at = (r: number, t: number) => map[Math.min(r, rows - 1) * TURNS + (t % TURNS)];
  return (at(r0, t0) * (1 - ft) + at(r0, t0 + 1) * ft) * (1 - fr) + (at(r0 + 1, t0) * (1 - ft) + at(r0 + 1, t0 + 1) * ft) * fr;
}

/**
 * Let the cloth below `waist` change shape as one piece. `rest` is it before
 * the body was reshaped; each point then followed the bit of body nearest to
 * it, and neighbours can follow different bits. Averaging how far they moved,
 * not where they are, keeps every fold.
 */
export function evenOut(cloth: Float32Array, rest: ArrayLike<number>, centreZ: number, waist: number): void {
  const n = cloth.length / 3;
  let low = Infinity;
  for (let i = 1; i < cloth.length; i += 3) if (rest[i] < low) low = rest[i];
  const rows = Math.ceil((waist + 0.1 - low) / RISE) + 2;
  if (!(rows > 2)) return;
  const sums = [0, 1, 2, 3].map(() => new Float32Array(rows * TURNS));
  const cell = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    const k = i * 3;
    const row = (rest[k + 1] - low) / RISE, turn = turnOf(rest[k], rest[k + 2] - centreZ);
    cell[i * 2] = row;
    cell[i * 2 + 1] = turn;
    if (row > rows - 1) continue;
    const at = Math.round(row) * TURNS + (Math.round(turn) % TURNS);
    for (let a = 0; a < 3; a++) sums[a][at] += cloth[k + a] - rest[k + a];
    sums[3][at] += 1;
  }
  const [x, y, z, count] = sums.map((map) => soften(map, rows, 14));
  for (let i = 0; i < n; i++) {
    const row = cell[i * 2], turn = cell[i * 2 + 1], k = i * 3;
    const mine = Math.min(Math.max((waist - rest[k + 1]) / 0.08, 0), 1);
    if (mine === 0 || row > rows - 1) continue;
    const many = sample(count, rows, row, turn);
    if (many < 1e-4) continue;
    [x, y, z].forEach((map, a) => {
      cloth[k + a] += (rest[k + a] + sample(map, rows, row, turn) / many - cloth[k + a]) * mine;
    });
  }
}

/** How the legs stand when the clothes are looked at: they swing in by `tilt` from `hip`. */
export type Standing = { hip: number; tilt: number };

/** Sideways shift that swing gives a point, as skinned: skirts share it out between the legs. */
function swing(x: number, y: number, { hip, tilt }: Standing, shared: boolean): number {
  const t = Math.min(Math.max(0.5 + x / 0.24, 0), 1);
  const side = shared ? 2 * t * t * (3 - 2 * t) - 1 : Math.sign(x);
  return -side * tilt * Math.max(hip - y, 0);
}

/**
 * Move `cloth` (xyz triples) outward, level, from the middle of the
 * legs until it clears them, both seen as they stand. Whole folds move together, and what is
 * let out at the thigh falls on down, so it still hangs like cloth. Returns
 * whether anything moved.
 */
export function clearLegs(cloth: Float32Array, legs: Float32Array, stand: Standing = { hip: 0, tilt: 0 }): boolean {
  let top = -Infinity, low = Infinity;
  for (let i = 1; i < legs.length; i += 3) {
    if (legs[i] > top) top = legs[i];
    if (legs[i] < low) low = legs[i];
  }
  if (!(top > low)) return false;
  const rows = Math.ceil((top - low) / RISE) + 2;
  // Calves stand forward of the spine: measure round the middle of the legs.
  const mid = new Float32Array(rows), here = new Float32Array(rows);
  for (let i = 0; i < legs.length; i += 3) {
    const r = Math.round((legs[i + 1] - low) / RISE);
    mid[r] += legs[i + 2];
    here[r] += 1;
  }
  for (let r = 0; r < rows; r++) mid[r] = here[r] ? mid[r] / here[r] : mid[r - 1] ?? 0;
  const middle = (row: number) => {
    const r = Math.min(Math.max(row, 0), rows - 1.001), a = Math.floor(r);
    return mid[a] + (mid[a + 1] - mid[a]) * (r - a);
  };
  const reach = new Float32Array(rows * TURNS);
  const raise = (map: Float32Array, r: number, t: number, value: number) => {
    if (r < 0 || r >= rows) return;
    const k = r * TURNS + ((t + TURNS) % TURNS);
    if (value > map[k]) map[k] = value;
  };
  for (let i = 0; i < legs.length; i += 3) {
    const x = legs[i] + swing(legs[i], legs[i + 1], stand, false), z = legs[i + 2] - middle((legs[i + 1] - low) / RISE);
    const far = Math.hypot(x, z);
    const r = Math.round((legs[i + 1] - low) / RISE), t = Math.round(turnOf(x, z));
    // Skin is sparser than cloth: each point also speaks for its neighbours,
    // as far out as a flat piece of skin would be there.
    for (let dr = -1; dr <= 1; dr++) for (let dt = -1; dt <= 1; dt++) raise(reach, r + dr, t + dt, far * Math.cos((dt * 2 * Math.PI) / TURNS));
  }

  let short: Float32Array = new Float32Array(rows * TURNS);
  let any = false;
  for (let i = 0; i < cloth.length; i += 3) {
    const x = cloth[i] + swing(cloth[i], cloth[i + 1], stand, true), z = cloth[i + 2] - middle((cloth[i + 1] - low) / RISE);
    const row = (cloth[i + 1] - low) / RISE;
    if (row < 0 || row > rows - 1) continue;
    const turn = turnOf(x, z);
    const legHere = sample(reach, rows, row, turn);
    let need = legHere > 0 ? legHere + ROOM - Math.hypot(x, z) : 0;
    if (need > DEEP / 2) need = Math.max(DEEP - need, 0);
    if (need <= 0) continue;
    any = true;
    const r = Math.round(row), t = Math.round(turn);
    for (let dr = -4; dr <= 4; dr++) for (let dt = -4; dt <= 4; dt++) raise(short, r + dr, t + dt, need);
  }
  if (!any) return false;
  // And up: cloth let out at the thigh slopes there from the waist, it does not step.
  for (let r = 1; r < rows; r++) for (let t = 0; t < TURNS; t++) raise(short, r, t, short[(r - 1) * TURNS + t] * CLIMB);
  for (let r = rows - 2; r >= 0; r--) for (let t = 0; t < TURNS; t++) raise(short, r, t, short[(r + 1) * TURNS + t] * FALL);
  short = soften(short, rows, 9);
  for (let i = 0; i < cloth.length; i += 3) {
    const x = cloth[i] + swing(cloth[i], cloth[i + 1], stand, true), z = cloth[i + 2] - middle((cloth[i + 1] - low) / RISE);
    const far = Math.hypot(x, z);
    // Below the ankles the hem keeps whatever its last row was given.
    const row = Math.max((cloth[i + 1] - low) / RISE, 0);
    if (row > rows - 1 || far < 1e-6) continue;
    // Over the hip the cloth is held by its waist, and a top hangs over it.
    const free = Math.min(Math.max((top + 0.02 - cloth[i + 1]) / 0.14, 0), 1);
    const out = (sample(short, rows, row, turnOf(x, z)) * free) / far;
    cloth[i] += x * out;
    cloth[i + 2] += z * out;
  }
  return true;
}

/** How much of its width a coat keeps a row further down. */
const KEEP = 0.995;

/**
 * Let a coat or jacket fall from the widest thing above it. Bound to the body it
 * follows a back into every hollow and out over every roll; heavy cloth spans
 * them. `sleeve` marks what is left alone. In front it opens, and follows more.
 */
export function hangStraight(cloth: Float32Array, sleeve: Uint8Array, centreZ: number, top: number): void {
  let low = Infinity;
  for (let i = 0; i < sleeve.length; i++) if (!sleeve[i] && cloth[i * 3 + 1] < low) low = cloth[i * 3 + 1];
  const rows = Math.ceil((top - low) / RISE) + 2;
  if (!(rows > 3)) return;
  const reach = new Float32Array(rows * TURNS);
  const each = (visit: (k: number, x: number, z: number, far: number, row: number, turn: number) => void) => {
    for (let i = 0; i < sleeve.length; i++) {
      const k = i * 3, row = (cloth[k + 1] - low) / RISE;
      if (sleeve[i] || row > rows - 1) continue;
      const x = cloth[k], z = cloth[k + 2] - centreZ;
      visit(k, x, z, Math.hypot(x, z), row, turnOf(x, z));
    }
  };
  each((_k, _x, _z, far, row, turn) => {
    for (let dr = 0; dr <= 1; dr++) for (let dt = -1; dt <= 2; dt++) {
      const c = Math.min(Math.floor(row) + dr, rows - 1) * TURNS + ((Math.floor(turn) + dt + TURNS) % TURNS);
      if (far > reach[c]) reach[c] = far;
    }
  });
  const fall = reach.slice();
  for (let r = rows - 2; r >= 0; r--) for (let t = 0; t < TURNS; t++) {
    const above = fall[(r + 1) * TURNS + t] * KEEP;
    if (above > fall[r * TURNS + t]) fall[r * TURNS + t] = above;
  }
  let out: Float32Array = fall.map((v, i) => (reach[i] > 0 ? v - reach[i] : 0));
  out = soften(out, rows, 5);
  each((k, x, z, far, row, turn) => {
    if (far < 1e-6) return;
    const front = Math.min(Math.max((z / far - 0.1) / 0.5, 0), 1);
    const by = (sample(out, rows, row, turn) * (1 - 0.75 * front)) / far;
    cloth[k] += x * by;
    cloth[k + 2] += z * by;
  });
}
