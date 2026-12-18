import { describe, expect, it } from "vitest";
import { fitInside, inkBounds, pngSize } from "./signatureInk";

/** A w×h RGBA image, transparent, with the given pixels painted dark ink. */
function image(w: number, h: number, ink: Array<[number, number]>, background?: [number, number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4);
  if (background) for (let i = 0; i < w * h; i++) data.set(background, i * 4);
  for (const [x, y] of ink) data.set([15, 23, 42, 255], (y * w + x) * 4);
  return data;
}

describe("signature ink", () => {
  it("finds the ink inside a mostly empty signing box, with a margin", () => {
    // A typed name drawn in the middle of a 360×120 box.
    const data = image(360, 120, [[100, 50], [260, 50], [180, 70]]);
    expect(inkBounds(data, 360, 120)).toEqual({ x: 94, y: 44, width: 173, height: 33 });
  });

  it("ignores a white background and faint pixels", () => {
    const data = image(50, 20, [[10, 5], [12, 15]], [255, 255, 255, 255]);
    data.set([200, 200, 200, 10], (2 * 50 + 40) * 4); // almost transparent — not ink
    data.set([240, 240, 240, 255], (3 * 50 + 45) * 4); // near-white — not ink
    expect(inkBounds(data, 50, 20, 0)).toEqual({ x: 10, y: 5, width: 3, height: 11 });
  });

  it("keeps the box inside the image and returns null when there's no ink", () => {
    expect(inkBounds(image(30, 10, [[0, 0], [29, 9]]), 30, 10)).toEqual({ x: 0, y: 0, width: 30, height: 10 });
    expect(inkBounds(image(30, 10, []), 30, 10)).toBeNull();
  });

  it("reads a PNG's size from its header", () => {
    const header = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 1, 0x68, 0, 0, 0, 0x78]);
    expect(pngSize(header)).toEqual({ width: 360, height: 120 });
    expect(pngSize(new Uint8Array([0xff, 0xd8, 0xff]))).toBeNull();
  });

  it("fits a signature into its space without stretching it", () => {
    expect(fitInside(344, 40, 180, 60)).toEqual({ width: 180, height: 21 });
    expect(fitInside(120, 90, 180, 60)).toEqual({ width: 80, height: 60 });
    expect(fitInside(60, 20, 180, 60)).toEqual({ width: 60, height: 20 });
    expect(fitInside(60, 20, 180, 60, true)).toEqual({ width: 180, height: 60 });
  });
});
