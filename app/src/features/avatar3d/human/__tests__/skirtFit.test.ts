/** Legs stay inside a skirt, and a skirt that already clears them is left alone. */
import { clearLegs, evenOut } from "../skirtFit";

const ring = (r: number, y: number, n = 90, cx = 0, cz = 0) =>
  Array.from({ length: n }, (_, i) => [cx + r * Math.sin((i / n) * 2 * Math.PI), y, cz + r * Math.cos((i / n) * 2 * Math.PI)]).flat();
// Legs run well above the cloth being let out: by the hip it is held instead.
const heights = [0, 0.02, 0.04, 0.06, 0.08, 0.1, 0.12, 0.14, 0.16, 0.18, 0.2];
const leg = (x: number) => [...heights, 0.24, 0.28, 0.32, 0.36, 0.4].flatMap((y) => ring(0.06, y, 40, x, 0.01));
const legs = Float32Array.from([...leg(0.1), ...leg(-0.1)]);

describe("clearLegs", () => {
  it("lets the cloth out to the sides, where the legs are, and not in front", () => {
    const cloth = Float32Array.from(heights.flatMap((y) => ring(0.14, y, 72, 0, 0.01)));
    expect(clearLegs(cloth, legs)).toBe(true);
    const row = 5 * 72 * 3;
    const side = cloth[row + 18 * 3], front = cloth[row + 2] - 0.01;
    expect(side).toBeGreaterThan(0.16);
    expect(side).toBeLessThan(0.18);
    expect(front).toBeCloseTo(0.14, 5);
  });

  it("moves a fold as one, so it stays a fold", () => {
    const [outer, inner] = [0.15, 0.14];
    const cloth = Float32Array.from(heights.flatMap((y) => [outer, y, 0.01, inner, y, 0.01]));
    clearLegs(cloth, legs);
    const at = 5 * 6;
    expect(cloth[at] - cloth[at + 3]).toBeCloseTo(outer - inner, 5);
    expect(cloth[at + 3]).toBeGreaterThan(0.155);
  });

  it("only moves it level, and leaves enough cloth alone", () => {
    const cloth = Float32Array.from(ring(0.14, 0.1, 72));
    clearLegs(cloth, legs);
    for (let i = 1; i < cloth.length; i += 3) expect(cloth[i]).toBeCloseTo(0.1, 6);
    const wide = Float32Array.from(ring(0.3, 0.1));
    const before = Float32Array.from(wide);
    expect(clearLegs(wide, legs)).toBe(false);
    expect(wide).toEqual(before);
  });

  it("does nothing above the legs, below them, or without any", () => {
    const cloth = Float32Array.from([...ring(0.05, 0.9), ...ring(0.05, -0.4)]);
    expect(clearLegs(cloth, legs)).toBe(false);
    expect(clearLegs(cloth, new Float32Array(0))).toBe(false);
  });
});

describe("evenOut", () => {
  const rest = Float32Array.from(heights.flatMap((y) => ring(0.2, y * 3, 72)));

  it("carries a shift every part agrees on straight through, folds and all", () => {
    const cloth = rest.map((v, i) => v + [0.03, -0.02, 0.01][i % 3]);
    const want = Float32Array.from(cloth);
    evenOut(cloth, rest, 0, 0.7);
    cloth.forEach((v, i) => expect(v).toBeCloseTo(want[i], 5));
  });

  it("turns a step between two halves into a slope, and leaves the waist alone", () => {
    const cloth = rest.map((v, i) => (i % 3 === 0 && rest[i + 1] < 0.29 ? v + 0.05 : v));
    evenOut(cloth, rest, 0, 0.6);
    const shift = (row: number) => cloth[row * 72 * 3] - rest[row * 72 * 3];
    expect(shift(0)).toBeGreaterThan(shift(4));
    expect(shift(4)).toBeGreaterThan(shift(5));
    expect(shift(5)).toBeGreaterThan(0.005);
    expect(shift(10)).toBe(0);
  });
});
