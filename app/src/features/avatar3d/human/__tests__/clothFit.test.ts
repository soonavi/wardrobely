import { clearSkin, closeSeams, skinLayer, skinMesh } from "../clothFit";

describe("clearSkin", () => {
  // Two triangles of skin lying flat, facing up, and the same square in cloth sunk under them.
  const square = [0, 0, 0, 0.01, 0, 0, 0.01, 0, -0.01, 0, 0, -0.01];
  const index = Uint32Array.from([0, 1, 2, 0, 2, 3]);
  const mesh = skinMesh(index, 4);
  const skin = skinLayer(Float32Array.from(square), mesh);

  it("lifts both sides of a seam together", () => {
    // The square again, cut along its diagonal: vertices 4 and 5 double 0 and 2.
    const cloth = Float32Array.from([...square, 0, 0, 0, 0.01, 0, -0.01].map((v, i) => (i % 3 === 1 ? v - 0.004 : v)));
    const cut = Uint32Array.from([0, 1, 2, 4, 5, 3]);
    const seams = closeSeams(cut, [0, 1, 2, 3, 0, 2]);
    // The two sides were cut to stand at different heights, which would open the seam.
    const contact = { under: Int32Array.from([0, 1, 2, 3, 0, 2]), gap: Float32Array.from([0.002, 0.002, 0.002, 0.002, 0.005, 0.004]) };
    expect(clearSkin(cloth, cut, skin, mesh, contact, seams)).toBe(true);
    for (const [a, b] of [[0, 4], [2, 5]]) for (let k = 0; k < 3; k++) expect(cloth[a * 3 + k]).toBe(cloth[b * 3 + k]);
    expect(cloth[1]).toBeGreaterThan(0.0049);
  });
});
