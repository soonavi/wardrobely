import { drapeOverShoes, stiffen, tuckIntoBoots } from "../shoeFit";

/** Rings of points round a leg at x = 0.15 on each side. */
function tubes(radius: (y: number, a: number) => number, from: number, to: number, step = 0.004): Float32Array {
  const out: number[] = [];
  for (const side of [1, -1]) {
    for (let y = from; y <= to + 1e-9; y += step) {
      for (let k = 0; k < 96; k++) {
        const a = (k / 96) * 2 * Math.PI;
        const r = radius(y, a);
        out.push(side * 0.15 + r * Math.sin(a), y, r * Math.cos(a));
      }
    }
  }
  return Float32Array.from(out);
}

function radii(p: Float32Array, at: (y: number) => boolean): number[] {
  const out: number[] = [];
  for (let i = 0; i < p.length; i += 3) if (at(p[i + 1])) out.push(Math.hypot(Math.abs(p[i]) - 0.15, p[i + 2]));
  return out;
}

describe("stiffen", () => {
  const rest = tubes((y) => 0.05 + y / 10, 0, 0.2, 0.01);
  const offset = new Float32Array(rest.length).fill(0.002);

  it("keeps a sole flat when the foot in it changes shape unevenly", () => {
    const at = rest.map((v, i) => (i % 3 === 1 ? v + 0.004 * Math.sin(i) : v));
    stiffen(at, rest, offset, 0.05, 0.1);
    const soles = Array.from(at).filter((_, i) => i % 3 === 1 && rest[i] === 0 && rest[i - 1] > 0);
    expect(Math.max(...soles) - Math.min(...soles)).toBeLessThan(1e-6);
  });

  it("grows and moves with the foot, each side on its own", () => {
    const at = rest.map((v, i) => {
      const x = rest[i - (i % 3)];
      return i % 3 === 0 ? v + Math.sign(x) * 0.03 : 0.002 + (v - 0.002) * 1.1;
    });
    const want = Float32Array.from(at);
    stiffen(at, rest, offset, 0.05, 0.1);
    at.forEach((v, i) => expect(Math.abs(v - want[i])).toBeLessThan(0.0003));
  });

  it("leaves the shaft to follow the leg", () => {
    const at = rest.map((v, i) => (i % 3 === 2 ? v + 0.01 * Math.sin(i) : v));
    const before = Float32Array.from(at);
    stiffen(at, rest, offset, 0.05, 0.1);
    for (let i = 0; i < at.length; i += 3) if (rest[i + 1] > 0.1) expect(at[i + 2]).toBeCloseTo(before[i + 2], 6);
  });
});

describe("drapeOverShoes", () => {
  const shoe = tubes((y) => (y < 0.05 ? 0.1 : 0.07), 0, 0.1);

  it("stands a narrow hem outside the shoe and leaves the knee alone", () => {
    const leg = tubes(() => 0.055, 0.06, 0.4);
    const before = Float32Array.from(leg);
    expect(drapeOverShoes(leg, shoe)).toBe(true);
    expect(Math.min(...radii(leg, (y) => y < 0.095))).toBeGreaterThan(0.07);
    leg.forEach((v, i) => { if (before[i - (i % 3) + 1] > 0.27) expect(v).toBe(before[i]); });
  });

  it("is not pushed out by the part of the shoe below the hem", () => {
    const leg = tubes(() => 0.055, 0.06, 0.4);
    drapeOverShoes(leg, shoe);
    expect(Math.max(...radii(leg, () => true))).toBeLessThan(0.08);
  });

  it("keeps a turned-in hem behind the cloth it is turned in from", () => {
    const outer = tubes(() => 0.055, 0.06, 0.4), inner = tubes(() => 0.052, 0.06, 0.08);
    const both = Float32Array.from([...outer, ...inner]);
    drapeOverShoes(both, shoe);
    const r = (i: number) => Math.hypot(Math.abs(both[i]) - 0.15, both[i + 2]);
    // The first ring of each: the same directions, at the same height.
    for (let k = 0; k < 96; k++) {
      expect(r(k * 3) - r(outer.length + k * 3)).toBeGreaterThan(0.002);
      expect(r(outer.length + k * 3)).toBeGreaterThan(0.07);
    }
  });

  it("does nothing to wide trousers, or to shorts", () => {
    expect(drapeOverShoes(tubes(() => 0.12, 0.06, 0.4), shoe)).toBe(false);
    expect(drapeOverShoes(tubes(() => 0.05, 0.45, 0.8), shoe)).toBe(false);
  });
});

describe("tuckIntoBoots", () => {
  it("passes leggings inside a boot", () => {
    const leg = tubes(() => 0.06, 0.08, 0.4);
    expect(tuckIntoBoots(leg, tubes(() => 0.055, 0, 0.19))).toBe(true);
    expect(Math.max(...radii(leg, (y) => y < 0.18))).toBeLessThan(0.055);
    expect(Math.max(...radii(leg, (y) => y > 0.3))).toBeCloseTo(0.06, 5);
  });

  it("ignores low shoes", () => {
    expect(tuckIntoBoots(tubes(() => 0.06, 0.05, 0.4), tubes(() => 0.055, 0, 0.09))).toBe(false);
  });
});
