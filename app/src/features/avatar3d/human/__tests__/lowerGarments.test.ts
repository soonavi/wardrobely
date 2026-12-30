/** The images trousers, skirts and dresses wear are bundled and readable on a phone. */
import * as fs from "fs";
import * as path from "path";

const ASSETS = path.resolve(__dirname, "../../../../../assets/avatar");
const hook = fs.readFileSync(path.resolve(__dirname, "../useHumanTextures.ts"), "utf8");
const NAMES = ["jeans", "trousers", "leggings", "skirt", "dress"].map((n) => `cloth_${n}`);

describe("lower garment images", () => {
  it.each(NAMES)("%s is listed, a baseline JPG, and small", (name) => {
    expect(hook).toContain(`${name}: require("../../../../assets/avatar/${name}.jpg")`);
    const file = fs.readFileSync(path.join(ASSETS, `${name}.jpg`));
    expect(file.readUInt16BE(0)).toBe(0xffd8);
    // A progressive frame (FFC2) does not decode everywhere.
    let at = 2;
    while (![0xc0, 0xc1, 0xc2].includes(file[at + 1])) at += 2 + file.readUInt16BE(at + 2);
    expect(file[at + 1]).not.toBe(0xc2);
    expect([file.readUInt16BE(at + 7), file.readUInt16BE(at + 5)]).toEqual([1024, 1024]);
    expect(file.length).toBeLessThan(400 * 1024);
  });

  it("says where each came from", () => {
    const credits = fs.readFileSync(path.join(ASSETS, "CREDITS.md"), "utf8");
    for (const name of NAMES) expect(credits).toContain(name);
  });
});
