import { liftOverCloth, pressUnderCrown, type Crown, type FitGroup } from "../accessoryFit";

/** A flat sheet of cloth at height z, 5 mm between vertices. */
function sheet(z: number): Float32Array {
  const out: number[] = [];
  for (let x = -0.2; x <= 0.2; x += 0.005) for (let y = -0.2; y <= 0.2; y += 0.005) out.push(x, y, z);
  return Float32Array.from(out);
}

/** `n` square links of a strap along x, 1 cm apart, 2 mm thick, facing +z. */
function strap(n: number): { p: Float32Array; groups: FitGroup[] } {
  const p: number[] = [];
  const groups: FitGroup[] = [];
  for (let i = 0; i < n; i++) {
    const x = (i - (n - 1) / 2) * 0.01;
    const vertices: number[] = [];
    for (const [dy, dz] of [[-0.01, 0], [0.01, 0], [0.01, 0.002], [-0.01, 0.002]]) {
      vertices.push(p.length / 3);
      p.push(x, dy, dz);
    }
    groups.push({ vertices, anchor: [x, 0, 0], normal: [0, 0, 1] });
  }
  return { p: Float32Array.from(p), groups };
}

describe("liftOverCloth", () => {
  it("leaves a strap alone on bare skin or over cloth it already clears", () => {
    const { p, groups } = strap(9);
    const before = Float32Array.from(p);
    expect(liftOverCloth(p, groups, [])).toBe(false);
    expect(liftOverCloth(p, groups, [sheet(-0.01)])).toBe(false);
    expect(p).toEqual(before);
  });

  it("lifts every link clear of the cloth, keeping its thickness", () => {
    const { p, groups } = strap(9);
    expect(liftOverCloth(p, groups, [sheet(0.02)])).toBe(true);
    for (const g of groups) {
      const z = g.vertices.map((v) => p[v * 3 + 2]);
      expect(Math.min(...z)).toBeGreaterThan(0.02);
      expect(Math.max(...z) - Math.min(...z)).toBeCloseTo(0.002, 5);
    }
  });

  it("ignores cloth too far off to be what the strap lies on", () => {
    const { p, groups } = strap(3);
    expect(liftOverCloth(p, groups, [sheet(0.15)])).toBe(false);
  });
});

describe("pressUnderCrown", () => {
  // A dome of radius 10 cm: 12 columns, straight up down to 10 degrees.
  const rows = 9;
  const crown: Crown = [12, rows, 0, rows - 1];
  const hat = new Float32Array(12 * rows * 3);
  for (let c = 0; c < 12; c++) for (let r = 0; r < rows; r++) {
    const th = (c / 12) * 2 * Math.PI, ph = ((90 - (r / (rows - 1)) * 80) * Math.PI) / 180;
    hat.set([0.1 * Math.cos(ph) * Math.sin(th), 0.1 * Math.sin(ph), 0.1 * Math.cos(ph) * Math.cos(th)], (c * rows + r) * 3);
  }

  it("pulls hair inside the hat and leaves flat and hanging hair alone", () => {
    const hair = Float32Array.from([0, 0.2, 0, 0, 0.05, 0.05, 0, -0.3, 0.05]);
    expect(pressUnderCrown(hair, hat, crown, [0, 0, 0])).toBe(true);
    expect(hair[1]).toBeCloseTo(0.088, 4);
    expect(Array.from(hair.slice(3))).toEqual(Array.from(Float32Array.from([0, 0.05, 0.05, 0, -0.3, 0.05])));
  });

  it("does nothing when all of it already fits", () => {
    expect(pressUnderCrown(Float32Array.from([0, 0.05, 0]), hat, crown, [0, 0, 0])).toBe(false);
  });
});
