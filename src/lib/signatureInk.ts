/**
 * Signatures cropped to their ink (2026-12-18). A signature is saved from
 * the whole signing box — a typed name is drawn small in the middle of a
 * 360×120 canvas, a drawn one wherever the pen went — so on the finished
 * document each one floated somewhere different above its line. Cropped to
 * the ink (plus a little margin), every signature sits on its own signing
 * line, left-aligned, at a steady size, on every page — PDF (automatic,
 * designed template, stamped original) and Word alike.
 *
 * Used when a custom-form signature is saved (CustomFormSignatureInput) and
 * again when a document is built (documentTemplates/generate.ts, docx.ts),
 * so signatures saved before this are placed right too. Browser-only (canvas);
 * the pure helpers below are what the tests cover.
 */

export interface InkBox { x: number; y: number; width: number; height: number }

/** A pixel counts as ink when it's visible and not (near-)white — a transparent or white background never does. */
function isInk(r: number, g: number, b: number, a: number): boolean {
  return a > 24 && !(r > 235 && g > 235 && b > 235);
}

/** The smallest box around every ink pixel (RGBA rows, as from getImageData), grown by `pad` and kept inside the image — null when there's no ink. */
export function inkBounds(data: Uint8ClampedArray | Uint8Array, width: number, height: number, pad = 6): InkBox | null {
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (!isInk(data[i], data[i + 1], data[i + 2], data[i + 3])) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  const x = Math.max(0, minX - pad);
  const y = Math.max(0, minY - pad);
  return { x, y, width: Math.min(width, maxX + pad + 1) - x, height: Math.min(height, maxY + pad + 1) - y };
}

/** Width/height from a PNG's header — null for anything that isn't a PNG. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < 24 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) return null;
  const read = (o: number) => ((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0;
  return { width: read(16), height: read(20) };
}

/** Fits width×height inside maxWidth×maxHeight, keeping its shape (never enlarged unless `allowUpscale`). */
export function fitInside(width: number, height: number, maxWidth: number, maxHeight: number, allowUpscale = false): { width: number; height: number } {
  if (width <= 0 || height <= 0) return { width: maxWidth, height: maxHeight };
  let scale = Math.min(maxWidth / width, maxHeight / height);
  if (!allowUpscale) scale = Math.min(scale, 1);
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't read the signature image"));
    img.src = src;
  });
}

/**
 * The signature (a data: URL) cropped to its ink, as a PNG data: URL. Gives
 * back the original unchanged when it can't be read (e.g. a remote URL the
 * canvas isn't allowed to read), has no ink, or is already tight.
 */
export async function trimSignatureDataUrl(src: string): Promise<string> {
  if (typeof document === "undefined" || !src.startsWith("data:image/")) return src;
  try {
    const img = await loadImage(src);
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return src;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return src;
    ctx.drawImage(img, 0, 0);
    const box = inkBounds(ctx.getImageData(0, 0, w, h).data, w, h);
    if (!box || (box.width >= w - 2 && box.height >= h - 2)) return src;
    const out = document.createElement("canvas");
    out.width = box.width;
    out.height = box.height;
    out.getContext("2d")!.drawImage(canvas, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
    return out.toDataURL("image/png");
  } catch {
    return src;
  }
}

/** Same as trimSignatureDataUrl, for raw image bytes (a stamped PDF's signature). */
export async function trimSignatureBytes(bytes: Uint8Array, mimeType = "image/png"): Promise<Uint8Array> {
  if (typeof document === "undefined") return bytes;
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const trimmed = await trimSignatureDataUrl(`data:${mimeType};base64,${btoa(binary)}`);
  if (!trimmed.startsWith("data:image/png;base64,")) return bytes;
  const raw = atob(trimmed.slice("data:image/png;base64,".length));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
