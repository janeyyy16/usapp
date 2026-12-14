import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, Loader2, X } from "lucide-react";
import { formatFileSize, getLockboxFileBytes, lockboxPreviewKind, type LockboxFile } from "@/lib/supabase/locationLockboxes";
import { renderPdfPages } from "@/lib/pdfPages";

const MAX_SHEET_ROWS = 1000;
const MAX_SHEET_COLS = 60;
const MAX_TEXT_BYTES = 500_000;

type Sheet = { name: string; rows: string[][]; totalRows: number };

function mediaType(file: LockboxFile, kind: string): string {
  const t = (file.contentType ?? "").toLowerCase();
  if (t && t !== "application/octet-stream") return t;
  const ext = (file.fileName.toLowerCase().match(/\.([a-z0-9]+)$/) ?? [])[1] ?? "";
  const byExt: Record<string, string> = {
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", svg: "image/svg+xml", avif: "image/avif",
    mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", m4v: "video/mp4",
    mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", aac: "audio/aac",
  };
  return byExt[ext] ?? (kind === "image" ? "image/png" : "application/octet-stream");
}

/**
 * Lock Boxes: a file in a pop-up — PDF pages (pdf.js, works on phones too),
 * spreadsheets / CSV as a table (SheetJS), pictures, text, video and audio.
 * Other kinds (Word, PowerPoint, zip ...) get a Download button. The bytes
 * come from the app server only while this person may open the lock box,
 * and the database logs the view.
 */
export function LockboxFilePreview({
  file,
  onClose,
  onDownload,
  downloading,
}: {
  file: LockboxFile;
  onClose: () => void;
  onDownload: (file: LockboxFile) => void;
  downloading: boolean;
}) {
  const kind = lockboxPreviewKind(file.fileName, file.contentType);
  const [loading, setLoading] = useState(kind !== "none");
  const [error, setError] = useState<string | null>(null);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [text, setText] = useState<{ body: string; cut: boolean } | null>(null);
  const [sheets, setSheets] = useState<Sheet[] | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const pdfHolder = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (kind === "none") return;
    let cancelled = false;
    let made: string | null = null;
    let pdfTask: { cancel: () => void } | null = null;
    (async () => {
      try {
        const buf = await getLockboxFileBytes(file.id);
        if (cancelled) return;
        if (kind === "pdf") {
          const holder = pdfHolder.current;
          if (!holder) return;
          const task = renderPdfPages(async () => new Uint8Array(buf), holder, {
            width: (h) => Math.max(Math.min(h.clientWidth - 24, 960), 240),
            pageClassName: "mx-auto mb-3 block rounded bg-white shadow-lg",
            onFirstPage: () => !cancelled && setLoading(false),
          });
          pdfTask = task;
          await task.done;
          if (!cancelled) setLoading(false);
        } else if (kind === "sheet") {
          const mod: any = await import("xlsx");
          const XLSX = mod.read ? mod : mod.default;
          const wb = XLSX.read(new Uint8Array(buf), { type: "array" });
          const out: Sheet[] = (wb.SheetNames as string[]).map((name) => {
            const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: "", blankrows: false }) as unknown[][];
            return {
              name,
              totalRows: rows.length,
              rows: rows.slice(0, MAX_SHEET_ROWS).map((r) => r.slice(0, MAX_SHEET_COLS).map((c) => (c == null ? "" : String(c)))),
            };
          });
          if (!cancelled) {
            setSheets(out);
            setLoading(false);
          }
        } else if (kind === "text") {
          const body = new TextDecoder().decode(buf.slice(0, MAX_TEXT_BYTES));
          if (!cancelled) {
            setText({ body, cut: buf.byteLength > MAX_TEXT_BYTES });
            setLoading(false);
          }
        } else {
          made = URL.createObjectURL(new Blob([buf], { type: mediaType(file, kind) }));
          if (!cancelled) {
            setObjectUrl(made);
            setLoading(false);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      pdfTask?.cancel();
      if (made) URL.revokeObjectURL(made);
    };
  }, [file.id, kind]);

  const sheet = sheets?.[sheetIndex] ?? null;
  const colCount = sheet ? Math.max(0, ...sheet.rows.map((r) => r.length)) : 0;

  // Portalled to <body> so it covers the window, not just a blurred parent panel.
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/85 p-2 backdrop-blur-sm sm:p-4" role="dialog" aria-modal="true" aria-label={`Preview ${file.fileName}`}>
      <div className="flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl border border-white/15 bg-slate-950 shadow-2xl shadow-black/60">
        <div className="flex items-center gap-3 border-b border-white/10 px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold" title={file.fileName}>{file.fileName}</p>
            <p className="text-xs text-slate-400">
              {formatFileSize(file.sizeBytes)}
              {file.uploadedByName ? ` · added by ${file.uploadedByName}` : ""}
            </p>
          </div>
          <button type="button" onClick={() => onDownload(file)} disabled={downloading} className="btn shrink-0 disabled:opacity-50">
            {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} Download
          </button>
          <button type="button" onClick={onClose} className="shrink-0 rounded p-1.5 text-slate-300 hover:bg-white/10" aria-label="Close preview">
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="relative min-h-0 flex-1 overflow-auto bg-slate-900/70" data-testid="lockbox-preview-body">
          {loading && (
            <p className="absolute inset-x-0 top-6 flex items-center justify-center gap-2 text-sm text-slate-300">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading preview…
            </p>
          )}
          {error && <p className="m-4 rounded-lg border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">Couldn&apos;t show this file: {error}</p>}

          {kind === "none" && (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-sm text-slate-300">
              <p>There&apos;s no preview for this kind of file. Download it to open it.</p>
              <button type="button" onClick={() => onDownload(file)} disabled={downloading} className="btn btn-primary disabled:opacity-50">
                <Download className="h-4 w-4" /> Download {file.fileName}
              </button>
            </div>
          )}

          {kind === "pdf" && <div ref={pdfHolder} className="p-3" data-testid="lockbox-preview-pdf" />}

          {kind === "image" && objectUrl && (
            <div className="flex min-h-full items-center justify-center p-3">
              <img src={objectUrl} alt={file.fileName} className="max-h-full max-w-full rounded object-contain" />
            </div>
          )}

          {kind === "video" && objectUrl && (
            <div className="flex min-h-full items-center justify-center p-3">
              <video src={objectUrl} controls className="max-h-full max-w-full rounded" />
            </div>
          )}

          {kind === "audio" && objectUrl && (
            <div className="flex min-h-full items-center justify-center p-6">
              <audio src={objectUrl} controls className="w-full max-w-lg" />
            </div>
          )}

          {kind === "text" && text && (
            <div className="p-3">
              <pre className="whitespace-pre-wrap break-words rounded bg-black/30 p-3 font-mono text-xs text-slate-200">{text.body}</pre>
              {text.cut && <p className="mt-2 text-xs text-slate-400">Showing the start of the file only. Download it to see all of it.</p>}
            </div>
          )}

          {kind === "sheet" && sheets && (
            <div className="flex min-h-full flex-col">
              {sheets.length > 1 && (
                <div className="sticky left-0 top-0 z-10 flex gap-1 overflow-x-auto border-b border-white/10 bg-slate-950/95 px-3 py-2">
                  {sheets.map((s, i) => (
                    <button
                      key={s.name}
                      type="button"
                      onClick={() => setSheetIndex(i)}
                      className={`whitespace-nowrap rounded-full border px-3 py-1 text-xs font-semibold ${i === sheetIndex ? "border-blue-400/60 bg-blue-500/25 text-white" : "border-white/15 text-slate-300 hover:text-white"}`}
                    >
                      {s.name}
                    </button>
                  ))}
                </div>
              )}
              {sheet && sheet.rows.length === 0 ? (
                <p className="p-4 text-sm text-slate-400">This sheet is empty.</p>
              ) : sheet ? (
                <div className="p-3">
                  <table className="border-collapse text-xs" data-testid="lockbox-preview-sheet">
                    <tbody>
                      {sheet.rows.map((row, r) => (
                        <tr key={r} className={r === 0 ? "bg-slate-800 font-semibold" : r % 2 ? "bg-white/[0.03]" : ""}>
                          <td className="sticky left-0 border border-white/10 bg-slate-900 px-1.5 py-1 text-right text-[10px] text-slate-500">{r + 1}</td>
                          {Array.from({ length: colCount }, (_, c) => (
                            <td key={c} className="max-w-[320px] truncate border border-white/10 px-2 py-1 text-slate-200" title={row[c] ?? ""}>
                              {row[c] ?? ""}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {sheet.totalRows > MAX_SHEET_ROWS && (
                    <p className="mt-2 text-xs text-slate-400">
                      Showing the first {MAX_SHEET_ROWS.toLocaleString()} of {sheet.totalRows.toLocaleString()} rows. Download it to see all of them.
                    </p>
                  )}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
