/**
 * A PDF's text as printed rows: pdf.js text items grouped by line (same
 * baseline, within a couple of points), top to bottom, each row's cells
 * left to right. Used to read statements (lib/distributorStatement.ts).
 * Load it with a dynamic import — it pulls in pdf.js.
 */
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

export async function pdfTextRows(bytes: ArrayBuffer): Promise<string[][]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  // A copy: pdf.js detaches the buffer it's handed.
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)) });
  const out: string[][] = [];
  try {
    const pdf = await task.promise;
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const rows: { y: number; items: { x: number; s: string }[] }[] = [];
      for (const it of content.items as { str?: string; transform?: number[] }[]) {
        if (typeof it.str !== "string" || !it.str.trim() || !it.transform) continue;
        const x = it.transform[4];
        const y = it.transform[5];
        let row = rows.find((r) => Math.abs(r.y - y) < 2.5);
        if (!row) rows.push((row = { y, items: [] }));
        row.items.push({ x, s: it.str });
      }
      rows.sort((a, b) => b.y - a.y);
      for (const r of rows) out.push(r.items.sort((a, b) => a.x - b.x).map((i) => i.s.trim()));
      page.cleanup();
    }
  } finally {
    await task.destroy();
  }
  return out;
}
