/**
 * garmentPhoto — puts a garment's own photo on its 3D silhouette.
 *
 * Two pure steps, no renderer and no React, so both are unit-tested:
 *
 *  1. `analyzePhoto` looks at a small RGBA copy of the photo and finds the
 *     garment in it: background, outline row by row, true colour, whether the
 *     print covers the whole cloth or is a graphic on the chest.
 *  2. `planPhoto` + `fitPhotoToMesh` decide whether that photo can honestly be
 *     wrapped on a given silhouette and, if so, where every vertex samples it.
 *
 * The wrap is the one a flat-laid garment really makes: half of the front
 * panel's width is a quarter of the way round the body, so texture position
 * follows the ANGLE round the torso (or leg), not a straight-on projection.
 * That is what keeps stripes from smearing down the sides.
 *
 * When a photo cannot be used (someone is wearing it, a busy background, the
 * wrong proportions) the garment still takes its real colour from the photo.
 * A wrong picture on the body is worse than none.
 *
 * Image coordinates in this file run 0..1 with y DOWN; they are flipped to
 * texture v only when written to the mesh.
 */
import type { TemplateCoverage } from "./garmentTemplates";

export type Rgb = [number, number, number];

export type PhotoAnalysis = {
  /** The cloth's main colour, `#rrggbb`. */
  color: string;
  /** Colour of the cloth outside the body panel, i.e. the sleeves. */
  sleeveColor: string;
  /** Null when the garment could not be separated from its background. */
  outline: PhotoOutline | null;
  /** The print or weave covers the cloth, rather than being a chest graphic. */
  allOver: boolean;
  /** Skin at the neck or hem but not in the cloth itself: someone is wearing it. */
  worn: boolean;
};

export type PhotoOutline = {
  top: number;
  bottom: number;
  center: number;
  /** Height / width of the garment in real pixels, not in the square grid. */
  aspect: number;
  /** Width / height of the whole photo. */
  imageAspect: number;
  /** Per row from top to bottom: outer edges, and the gap between the legs. */
  rows: { left: number; right: number; innerLeft: number; innerRight: number }[];
  /** Half-width of the body panel alone, sleeves excluded. */
  bodyHalf: number;
  /** size x size, 1 where the photo safely shows cloth (soft edge removed). */
  mask: Uint8Array;
  size: number;
};

const ROWS = 48;
const BG_TOLERANCE = 0.08;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const smoothstep = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const quantile = (values: number[], q: number) => {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(clamp(q, 0, 1) * (s.length - 1))];
};

export function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(clamp(c, 0, 1) * 255).toString(16).padStart(2, "0")).join("")}`;
}

function distance(a: Rgb, b: Rgb): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function isSkin([r, g, b]: Rgb): boolean {
  if (r <= g || g <= b) return false;
  const max = r;
  const saturation = (max - b) / (max || 1);
  const hue = (60 * (g - b)) / (max - b || 1);
  return max > 0.25 && saturation > 0.18 && saturation < 0.68 && hue > 8 && hue < 36;
}

/** Mean of the most common colour, so a logo or a shadow does not tint the cloth. */
function dominant(colors: Rgb[]): Rgb {
  if (!colors.length) return [0.55, 0.55, 0.55];
  const bins = new Map<number, { n: number; sum: Rgb }>();
  for (const c of colors) {
    const key = (Math.min(7, Math.floor(c[0] * 8)) << 6) | (Math.min(7, Math.floor(c[1] * 8)) << 3) | Math.min(7, Math.floor(c[2] * 8));
    const bin = bins.get(key) ?? { n: 0, sum: [0, 0, 0] as Rgb };
    bin.n++;
    for (let k = 0; k < 3; k++) bin.sum[k] += c[k];
    bins.set(key, bin);
  }
  let best = { n: 0, sum: [0, 0, 0] as Rgb };
  for (const bin of bins.values()) if (bin.n > best.n) best = bin;
  const seed = best.sum.map((v) => v / best.n) as Rgb;
  // Re-average everything near the winning bin: bin edges split one fabric in two.
  const near = colors.filter((c) => distance(c, seed) < 0.16);
  return [0, 1, 2].map((k) => near.reduce((s, c) => s + c[k], 0) / near.length) as Rgb;
}

/** Everything that is not background, keeping only the largest connected piece. */
function segment(px: Rgb[], alpha: number[], n: number): Uint8Array | null {
  const border: number[] = [];
  for (let i = 0; i < n; i++) border.push(i, (n - 1) * n + i, i * n, i * n + n - 1);
  const opaque = border.filter((i) => alpha[i] > 0.5);
  let isBackground: (i: number) => boolean;
  if (opaque.length < border.length * 0.4) {
    isBackground = (i) => alpha[i] <= 0.5;
  } else {
    const bg = [0, 1, 2].map((k) => quantile(opaque.map((i) => px[i][k]), 0.5)) as Rgb;
    const uniform = opaque.filter((i) => distance(px[i], bg) < BG_TOLERANCE).length / opaque.length;
    if (uniform < 0.75) return null;
    isBackground = (i) => alpha[i] <= 0.5 || distance(px[i], bg) < BG_TOLERANCE;
  }

  const neighbours = (i: number) => {
    const x = i % n;
    const out: number[] = [];
    if (x > 0) out.push(i - 1);
    if (x < n - 1) out.push(i + 1);
    if (i >= n) out.push(i - n);
    if (i < n * (n - 1)) out.push(i + n);
    return out;
  };
  // Flood from the border, so white stripes inside a garment on white survive.
  const mask = new Uint8Array(n * n).fill(1);
  const queue = border.filter(isBackground);
  for (const i of queue) mask[i] = 0;
  while (queue.length) {
    for (const j of neighbours(queue.pop() as number)) {
      if (mask[j] && isBackground(j)) {
        mask[j] = 0;
        queue.push(j);
      }
    }
  }
  const seen = new Uint8Array(n * n);
  let largest: number[] = [];
  for (let i = 0; i < n * n; i++) {
    if (!mask[i] || seen[i]) continue;
    const piece = [i];
    seen[i] = 1;
    for (let q = 0; q < piece.length; q++) {
      for (const j of neighbours(piece[q])) {
        if (mask[j] && !seen[j]) {
          seen[j] = 1;
          piece.push(j);
        }
      }
    }
    if (piece.length > largest.length) largest = piece;
  }
  const fraction = largest.length / (n * n);
  if (fraction < 0.06 || fraction > 0.97) return null;
  const out = new Uint8Array(n * n);
  for (const i of largest) out[i] = 1;
  return out;
}

/**
 * @param data  RGBA bytes (sRGB), `size` x `size`, first row = top of the photo.
 * @param imageAspect width / height of the original photo.
 */
export function analyzePhoto(data: ArrayLike<number>, size: number, imageAspect: number): PhotoAnalysis {
  const n = size;
  const px: Rgb[] = [];
  const alpha: number[] = [];
  for (let i = 0; i < n * n; i++) {
    px.push([data[i * 4] / 255, data[i * 4 + 1] / 255, data[i * 4 + 2] / 255]);
    alpha.push(data[i * 4 + 3] / 255);
  }

  const mask = segment(px, alpha, n);
  if (!mask) {
    const middle: Rgb[] = [];
    for (let y = Math.floor(n * 0.3); y < n * 0.7; y++) {
      for (let x = Math.floor(n * 0.3); x < n * 0.7; x++) if (alpha[y * n + x] > 0.5) middle.push(px[y * n + x]);
    }
    const color = rgbToHex(dominant(middle));
    return { color, sleeveColor: color, outline: null, allOver: false, worn: false };
  }

  let y0 = n, y1 = -1, x0 = n, x1 = -1;
  for (let i = 0; i < n * n; i++) {
    if (!mask[i]) continue;
    const x = i % n, y = Math.floor(i / n);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y); x0 = Math.min(x0, x); x1 = Math.max(x1, x);
  }
  const height = y1 - y0 + 1;
  const spans: { l: number; r: number }[] = [];
  for (let y = y0; y <= y1; y++) {
    let l = n, r = -1;
    for (let x = x0; x <= x1; x++) if (mask[y * n + x]) { l = Math.min(l, x); r = Math.max(r, x + 1); }
    spans.push({ l, r });
  }
  const center = quantile(spans.map((s) => (s.l + s.r) / 2), 0.5);

  // Body panel: the unbroken run through the centre line, below the sleeves.
  const runs: number[] = [];
  const rows: PhotoOutline["rows"] = [];
  const mid = clamp(Math.round(center), 1, n - 2);
  for (let row = 0; row < ROWS; row++) {
    const y = Math.min(y1, y0 + Math.floor(((row + 0.5) / ROWS) * height));
    const span = spans[y - y0];
    const at = (x: number) => mask[y * n + x] === 1;
    // The gap between two legs, if this row has one near the centre line.
    let innerLeft = center, innerRight = center;
    const reach = Math.max(1, Math.round((span.r - span.l) * 0.12));
    let gap = -1;
    for (let d = 0; d <= reach && gap < 0; d++) {
      if (!at(clamp(mid - d, 0, n - 1))) gap = mid - d;
      else if (!at(clamp(mid + d, 0, n - 1))) gap = mid + d;
    }
    if (gap > span.l && gap < span.r - 1) {
      let a = gap, b = gap;
      while (a > span.l && !at(a - 1)) a--;
      while (b < span.r - 1 && !at(b + 1)) b++;
      innerLeft = a; innerRight = b + 1;
    }
    if (row > ROWS * 0.45 && row < ROWS * 0.92 && at(mid)) {
      let a = mid, b = mid;
      while (a > 0 && at(a - 1)) a--;
      while (b < n - 1 && at(b + 1)) b++;
      runs.push((b + 1 - a) / 2);
    }
    rows.push({ left: span.l / n, right: span.r / n, innerLeft: innerLeft / n, innerRight: innerRight / n });
  }
  const bodyHalf = (runs.length ? quantile(runs, 0.25) : (x1 - x0 + 1) / 2) / n;

  const cloth: Rgb[] = [], sleeves: Rgb[] = [];
  const inBand = (from: number, to: number) => {
    const out: Rgb[] = [];
    for (let y = y0 + Math.floor(height * from); y < y0 + height * to; y++) {
      for (let x = x0; x <= x1; x++) if (mask[y * n + x]) out.push(px[y * n + x]);
    }
    return out;
  };
  const upper: Rgb[] = [], lower: Rgb[] = [];
  for (let i = 0; i < n * n; i++) {
    if (!mask[i]) continue;
    const x = i % n, v = (Math.floor(i / n) - y0) / height;
    // Skip the anti-aliased rim, which is half background.
    if (x === 0 || x === n - 1 || !mask[i - 1] || !mask[i + 1]) continue;
    const off = Math.abs(x + 0.5 - center) / n;
    if (off <= bodyHalf) {
      cloth.push(px[i]);
      if (v > 0.12 && v < 0.6) upper.push(px[i]);
      if (v > 0.68 && v < 0.94) lower.push(px[i]);
    } else if (off > bodyHalf * 1.12 && v < 0.75) sleeves.push(px[i]);
  }
  const main = dominant(cloth);
  const patterned = (band: Rgb[]) => (band.length ? band.filter((c) => distance(c, main) > 0.15).length / band.length : 0);
  const low = patterned(lower);
  const skinShare = (band: Rgb[]) => (band.length ? band.filter(isSkin).length / band.length : 0);
  // Relative to the cloth: camel wool and red plaid are "skin" all over.
  const skin = Math.max(skinShare(inBand(0, 0.16)), skinShare(inBand(0.88, 1)));

  const safe = new Uint8Array(n * n);
  for (let y = 1; y < n - 1; y++) {
    for (let x = 1; x < n - 1; x++) {
      let all = 1;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) all &= mask[(y + dy) * n + x + dx];
      safe[y * n + x] = all;
    }
  }

  return {
    color: rgbToHex(main),
    sleeveColor: rgbToHex(sleeves.length > n * n * 0.01 ? dominant(sleeves) : main),
    outline: {
      top: y0 / n,
      bottom: (y1 + 1) / n,
      center: center / n,
      aspect: height / ((x1 - x0 + 1) * imageAspect),
      imageAspect,
      rows,
      bodyHalf,
      mask: safe,
      size: n,
    },
    allOver: low > 0.12 && low > 0.3 * patterned(upper),
    worn: skin > 0.3 && skin > 2 * skinShare(cloth),
  };
}

export type PhotoPlan = {
  covers: TemplateCoverage;
  /** A chest graphic keeps its proportions; a print stretches to the seams. */
  graphic: boolean;
  outline: PhotoOutline;
  /** Per row, how far the panel reaches either side of the centre. */
  left: number[];
  right: number[];
};

/** Garment proportions (height / width) a flat photo of each kind can have. */
const ASPECT: Record<TemplateCoverage, [number, number] | null> = {
  torso: [0.4, 1.9],
  outer: [0.5, 2.6],
  legs: [0.7, 3.8],
  skirt: [0.4, 3.5],
  full: [0.8, 4],
  feet: null, // Shoes are photographed side-on; only their colour carries over.
  accessory: null, // Drawn from every angle there is; colour only as well.
};

function smooth(values: number[]): number[] {
  return values.map((_, i) => {
    let sum = 0, n = 0;
    for (let k = Math.max(0, i - 2); k <= Math.min(values.length - 1, i + 2); k++) { sum += values[k]; n++; }
    return sum / n;
  });
}

/** Smoothed, but never wider than the cloth: a pinched waist must stay pinched. */
const within = (values: number[]) => smooth(values).map((v, i) => Math.min(v, values[i]));

/** Null when the photo should lend only its colour. */
export function planPhoto(a: PhotoAnalysis, covers: TemplateCoverage): PhotoPlan | null {
  const range = ASPECT[covers];
  const o = a.outline;
  if (!range || !o || o.aspect < range[0] || o.aspect > range[1]) return null;

  if (a.worn) return null;

  const last = ROWS - 1;
  const limit = (row: number) => {
    if (covers === "torso" || covers === "outer") return o.bodyHalf * 1.04;
    // A dress may flare, but above the waist anything wide is a sleeve.
    if (covers === "full" && row < ROWS * 0.4) {
      const w = o.rows[Math.round(last * 0.42)];
      return ((w.right - w.left) / 2) * 1.15;
    }
    return Infinity;
  };
  const inset = 0.95; // Stay off the soft edge between cloth and background.
  return {
    covers,
    graphic: covers === "torso" && !a.allOver,
    outline: o,
    left: within(o.rows.map((r, i) => clamp(o.center - r.left, 0, limit(i)) * inset)),
    right: within(o.rows.map((r, i) => clamp(r.right - o.center, 0, limit(i)) * inset)),
  };
}

export type GarmentRest = {
  /** Unposed, unshaped vertex positions, metres, y up, facing +z. */
  positions: ArrayLike<number>;
  /** How much each vertex belongs to an arm, 0..1. */
  arm: ArrayLike<number>;
  /** Shoulder, elbow and wrist at rest for the wearer's +x and -x arms. */
  arms: { plus: [Rgb, Rgb, Rgb]; minus: [Rgb, Rgb, Rgb] };
};

/**
 * Signed distance, in metres, from the front opening of an unbuttoned coat:
 * negative inside the gap. The gap widens toward the collar and the hem, which
 * is how an open coat hangs.
 */
export function openFrontDistance(rest: GarmentRest): Float32Array {
  const { positions: pos, arm } = rest;
  const count = pos.length / 3;
  let lo = Infinity, hi = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < count; i++) {
    if (arm[i] >= 0.5) continue;
    lo = Math.min(lo, pos[i * 3 + 1]); hi = Math.max(hi, pos[i * 3 + 1]);
    minZ = Math.min(minZ, pos[i * 3 + 2]); maxZ = Math.max(maxZ, pos[i * 3 + 2]);
  }
  const middle = (minZ + maxZ) / 2;
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const down = clamp((hi - pos[i * 3 + 1]) / Math.max(hi - lo, 1e-3), 0, 1);
    const gap = 0.05 + 0.025 * Math.max(0, 1 - down / 0.3) + 0.03 * down;
    const isFront = arm[i] < 0.5 && pos[i * 3 + 2] > middle - 0.03;
    out[i] = isFront ? Math.abs(pos[i * 3]) - gap : 1;
  }
  return out;
}

export type PhotoFit = {
  /** Texture coordinate of each vertex on the body or leg panel. */
  body: Float32Array;
  /** Texture coordinate on a sleeve; folds back and forth inside `patch`. */
  sleeve: Float32Array;
  /**
   * [arm weight, how far round to the front (1) or back (0), 1 if the photo
   * shows cloth here]. The last is 0 inside a neckline, where a photo has
   * background but the garment on a body may still have fabric.
   */
  mix: Float32Array;
  /** Body-panel area sleeves borrow their cloth from: u0, v0, u1, v1. */
  patch: [number, number, number, number];
};

type Ring = { cx: number; cz: number; hw: number; hd: number };

/** Cross-section of the garment at each height, gaps filled and smoothed. */
function rings(pos: ArrayLike<number>, includes: (i: number) => boolean, lo: number, hi: number): (Ring | null)[] {
  const box = Array.from({ length: ROWS }, () => [Infinity, -Infinity, Infinity, -Infinity]);
  const count = pos.length / 3;
  for (let i = 0; i < count; i++) {
    if (!includes(i)) continue;
    const row = clamp(Math.floor(((hi - pos[i * 3 + 1]) / (hi - lo)) * ROWS), 0, ROWS - 1);
    const b = box[row];
    b[0] = Math.min(b[0], pos[i * 3]); b[1] = Math.max(b[1], pos[i * 3]);
    b[2] = Math.min(b[2], pos[i * 3 + 2]); b[3] = Math.max(b[3], pos[i * 3 + 2]);
  }
  const have = box.map((b) => b[1] > b[0]);
  if (!have.some(Boolean)) return box.map(() => null);
  const filled = box.map((b, i) => {
    if (have[i]) return b;
    for (let d = 1; d < ROWS; d++) {
      if (have[i - d]) return box[i - d];
      if (have[i + d]) return box[i + d];
    }
    return b;
  });
  const [a, b, c, d] = [0, 1, 2, 3].map((k) => smooth(filled.map((f) => f[k])));
  return a.map((_, i) => ({
    cx: (a[i] + b[i]) / 2,
    cz: (c[i] + d[i]) / 2,
    hw: Math.max((b[i] - a[i]) / 2, 1e-3),
    hd: Math.max((d[i] - c[i]) / 2, 1e-3),
  }));
}

function sample(values: number[], row: number): number {
  const i = clamp(row, 0, values.length - 1);
  const a = Math.floor(i), b = Math.min(a + 1, values.length - 1);
  return values[a] + (values[b] - values[a]) * (i - a);
}

function sampleRing(list: (Ring | null)[], row: number): Ring {
  const pick = (k: keyof Ring) => sample(list.map((r) => r?.[k] ?? 0), row);
  return { cx: pick("cx"), cz: pick("cz"), hw: pick("hw") || 1e-3, hd: pick("hd") || 1e-3 };
}

/** Where every vertex of a garment samples the photo. */
export function fitPhotoToMesh(plan: PhotoPlan, rest: GarmentRest): PhotoFit {
  const { positions: pos, arm } = rest;
  const { outline: o } = plan;
  const count = pos.length / 3;
  let lo = Infinity, hi = -Infinity;
  const isBody = (i: number) => arm[i] < 0.5;
  for (let i = 0; i < count; i++) {
    if (!isBody(i)) continue;
    lo = Math.min(lo, pos[i * 3 + 1]); hi = Math.max(hi, pos[i * 3 + 1]);
  }
  const span = Math.max(hi - lo, 1e-3);

  const torso = rings(pos, isBody, lo, hi);
  const legs = plan.covers === "legs";
  const legPlus = legs ? rings(pos, (i) => isBody(i) && pos[i * 3] > 0, lo, hi) : [];
  const legMinus = legs ? rings(pos, (i) => isBody(i) && pos[i * 3] <= 0, lo, hi) : [];
  // Rows from the top until the two legs part company.
  let crotch = ROWS;
  if (legs) {
    for (let r = ROWS - 1; r >= 0; r--) {
      const p = legPlus[r], m = legMinus[r];
      if (!p || !m || p.cx - p.hw - (m.cx + m.hw) < 0.012) break;
      crotch = r;
    }
  }
  // Resolve ring lookups once per fine step rather than once per vertex.
  const STEPS = ROWS * 4;
  const table = (list: (Ring | null)[]) =>
    Array.from({ length: STEPS + 1 }, (_, i) => (list.length ? sampleRing(list, (i / STEPS) * ROWS - 0.5) : null));
  const torsoAt = table(torso), plusAt = table(legPlus), minusAt = table(legMinus);

  const photoHeight = o.bottom - o.top;
  const body = new Float32Array(count * 2);
  const sleeve = new Float32Array(count * 2);
  const mix = new Float32Array(count * 3);

  const middle = sampleRing(torso, ROWS * 0.6);
  const quarter = (Math.PI / 2) * Math.sqrt((middle.hw ** 2 + middle.hd ** 2) / 2);
  const halfWidth = (sample(plan.left, ROWS * 0.6) + sample(plan.right, ROWS * 0.6)) / 2;

  for (let i = 0; i < count; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const down = clamp((hi - y) / span, 0, 1);
    const row = down * ROWS - 0.5;
    const step = Math.round(down * STEPS);
    const right = x >= 0;

    // Around the trunk: 0 at centre front, 1 at the side seam, 0 at centre back.
    const t = torsoAt[step] as Ring;
    const angle = Math.abs(Math.atan2((x - t.cx) / t.hw, (z - t.cz) / t.hd));
    let around = 1 - Math.abs(1 - angle / (Math.PI / 2));
    let front = 0.5 + 0.5 * Math.cos(angle);
    let inner = 0;
    if (legs) {
      // Around one leg: 0 at the inseam, 1 at the outer seam, front and back.
      const leg = (right ? plusAt : minusAt)[step] as Ring;
      const phi = Math.atan2(((right ? 1 : -1) * (x - leg.cx)) / leg.hw, (z - leg.cz) / leg.hd);
      const across = 0.5 + 0.5 * (Math.abs(phi) <= Math.PI / 2 ? phi / (Math.PI / 2) : Math.sign(phi) * (2 - Math.abs(phi) / (Math.PI / 2)));
      const k = smoothstep(crotch - 3, crotch + 2, row);
      around += (across - around) * k;
      front += (0.5 + 0.5 * Math.cos(phi) - front) * k;
      const edges = o.rows[clamp(Math.round(row), 0, ROWS - 1)];
      inner = k * (right ? edges.innerRight - o.center : o.center - edges.innerLeft);
      inner = Math.max(inner, 0) + 0.004 * k;
    }
    const outer = sample(right ? plan.right : plan.left, row);
    let off = inner + (Math.max(outer, inner) - inner) * around;
    let past = false;
    if (plan.graphic) {
      const arc = angle * Math.sqrt((t.hw ** 2 + t.hd ** 2) / 2);
      const trueOff = ((arc / span) * photoHeight) / o.imageAspect;
      past = trueOff > outer;
      off = Math.min(trueOff, outer);
    }
    const u = o.center + (right ? off : -off);
    let v = o.top + photoHeight * (0.012 + down * 0.973);
    // Slide over a small dip (a crew neck, a curved hem) rather than show it.
    const col = clamp(Math.floor(u * o.size), 0, o.size - 1);
    const at = Math.floor(v * o.size);
    let cover = 0;
    for (let d = 0; !past && d <= o.size * 0.05; d++) {
      const y = [at + d, at - d].find((r) => r >= 0 && r < o.size && o.mask[r * o.size + col]);
      if (y === undefined) continue;
      if (d > 0) v = (y + 0.5) / o.size;
      cover = 1;
      break;
    }
    body[i * 2] = u;
    body[i * 2 + 1] = 1 - v;

    // Sleeves: distance down the arm by distance round it, at the same scale
    // as the body panel so a stripe is as wide on the arm as on the chest.
    const [shoulder, elbow, wrist] = right ? rest.arms.plus : rest.arms.minus;
    const p: Rgb = [x, y, z];
    const upper = alongBone(p, shoulder, elbow);
    const fore = alongBone(p, elbow, wrist);
    const useFore = upper.along > upper.length;
    const seg = useFore ? fore : upper;
    const alongArm = useFore ? upper.length + Math.max(fore.along, 0) : upper.along;
    sleeve[i * 2] = o.center + (seg.round / quarter) * halfWidth;
    sleeve[i * 2 + 1] = 1 - (o.top + photoHeight * (0.3 + alongArm / span));

    mix[i * 3] = arm[i];
    mix[i * 3 + 1] = front;
    mix[i * 3 + 2] = cover;
  }

  // Sleeves must never reach past the narrowest part of the panel.
  let half = halfWidth;
  for (let row = Math.floor(ROWS * 0.3); row <= ROWS * 0.86; row++) half = Math.min(half, plan.left[row], plan.right[row]);
  half *= 0.85;
  return {
    body,
    sleeve,
    mix,
    patch: [o.center - half, 1 - (o.top + photoHeight * 0.86), o.center + half, 1 - (o.top + photoHeight * 0.3)],
  };
}

/** Position along a bone, and arc length round it from its front face. */
function alongBone(p: Rgb, a: Rgb, b: Rgb): { along: number; length: number; round: number } {
  const d: Rgb = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length = Math.hypot(...d) || 1e-6;
  const u = d.map((v) => v / length) as Rgb;
  const q: Rgb = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const along = q[0] * u[0] + q[1] * u[1] + q[2] * u[2];
  const r = q.map((v, k) => v - along * u[k]) as Rgb;
  // "Front" is +z with the bone's own direction taken out. The angle is
  // unsigned, so the two halves of a sleeve mirror and there is no wrap seam.
  const f: Rgb = [-u[2] * u[0], -u[2] * u[1], 1 - u[2] * u[2]];
  const radius = Math.hypot(...r);
  const cos = (r[0] * f[0] + r[1] * f[1] + r[2] * f[2]) / ((radius || 1e-6) * (Math.hypot(...f) || 1e-6));
  return { along, length, round: Math.acos(clamp(cos, -1, 1)) * radius };
}
