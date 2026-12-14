import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  File as FileIcon,
  FileImage,
  FileSpreadsheet,
  FileText,
  History,
  KeyRound,
  Loader2,
  Lock,
  LockOpen,
  Pencil,
  Plus,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  addLockbox,
  deleteLockboxFile,
  describeLockboxLogEntry,
  formatFileSize,
  getLockboxCodes,
  getLockboxes,
  getLockboxFiles,
  getLockboxFileUrl,
  getLockboxLog,
  getMyOpenLockboxes,
  lockLockbox,
  LOCKBOX_LOCKED,
  LOCKBOX_NEEDS_MIGRATION,
  MAX_LOCKBOX_FILE_BYTES,
  removeLockbox,
  unlockLockbox,
  updateLockbox,
  uploadLockboxFile,
  type Lockbox,
  type LockboxCode,
  type LockboxFile,
  type LockboxInput,
  type LockboxLogEntry,
} from "@/lib/supabase/locationLockboxes";
import { LockboxFilePreview } from "@/components/LockboxFilePreview";

export interface LockboxBranch {
  id: string;
  location: string;
  isActive?: boolean;
}

const when = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })
    : "";
const clock = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "");

function fileIconFor(file: Pick<LockboxFile, "fileName" | "contentType">) {
  const name = file.fileName.toLowerCase();
  const type = (file.contentType ?? "").toLowerCase();
  if (/\.(xlsx?|xlsm|csv|ods)$/.test(name) || type.includes("spreadsheet") || type.includes("excel") || type === "text/csv") return FileSpreadsheet;
  if (type.startsWith("image/") || /\.(png|jpe?g|gif|webp|heic|bmp|svg)$/.test(name)) return FileImage;
  if (/\.(pdf|docx?|txt|rtf|odt)$/.test(name) || type === "application/pdf" || type.includes("word")) return FileText;
  return FileIcon;
}

function startDownload(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

type Editor = { mode: "add" | "edit"; lockbox: Lockbox | null; draft: LockboxInput };
type HistoryView = { lockbox: Lockbox | null; entries: LockboxLogEntry[]; loading: boolean; error: string | null };
type Note = { tone: "error" | "info"; text: string };

/**
 * Location Management → Lock Boxes tab (migrations 0525 + 0526). Its pop-ups are
 * portalled to <body>: the section's backdrop blur would otherwise make
 * their fixed overlays position against the section, not the window. Admin / Super Admin
 * (`canEdit`) add lock boxes, set and see their codes, and open every lock
 * box's files. Everyone else sees the lock boxes but has to enter a lock
 * box's code to open it (15 minutes) before they can preview, add, download
 * or delete its files. The database enforces all of it and logs it.
 */
export function LocationLockboxesPanel({
  branches,
  companyId,
  canEdit,
}: {
  branches: LockboxBranch[];
  companyId: string | null;
  canEdit: boolean;
}) {
  const [lockboxes, setLockboxes] = useState<Lockbox[]>([]);
  const [codes, setCodes] = useState<Map<string, LockboxCode>>(() => new Map());
  const [files, setFiles] = useState<Map<string, LockboxFile[]>>(() => new Map());
  const [openUntil, setOpenUntil] = useState<Map<string, string>>(() => new Map());
  const [now, setNow] = useState(() => Date.now());
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [branchFilter, setBranchFilter] = useState<string>("all");
  const [shownCodes, setShownCodes] = useState<Set<string>>(() => new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [codeInput, setCodeInput] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, Note | undefined>>({});
  const [unlockingId, setUnlockingId] = useState<string | null>(null);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<{ lockboxId: string; done: number; total: number } | null>(null);
  const [busyFileId, setBusyFileId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [preview, setPreview] = useState<LockboxFile | null>(null);
  const [history, setHistory] = useState<HistoryView | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetRef = useRef<Lockbox | null>(null);

  useEffect(() => {
    if (!companyId) return;
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const boxes = await getLockboxes();
        let codeMap = new Map<string, LockboxCode>();
        let fileMap = new Map<string, LockboxFile[]>();
        let open = new Map<string, string>();
        if (canEdit) {
          [codeMap, fileMap] = await Promise.all([getLockboxCodes(), getLockboxFiles()]);
        } else {
          open = await getMyOpenLockboxes();
          if (open.size > 0) fileMap = await getLockboxFiles();
        }
        if (cancelled) return;
        setLockboxes(boxes);
        setCodes(codeMap);
        setFiles(fileMap);
        setOpenUntil(open);
        setLoadError(null);
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [companyId, canEdit]);

  // Opened lock boxes close by themselves after 15 minutes.
  useEffect(() => {
    if (canEdit || openUntil.size === 0) return;
    const timer = setInterval(() => setNow(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [canEdit, openUntil.size]);

  const closeLocally = (ids: string[], note?: string) => {
    if (ids.length === 0) return;
    setOpenUntil((cur) => {
      const next = new Map(cur);
      ids.forEach((id) => next.delete(id));
      return next;
    });
    setFiles((cur) => {
      const next = new Map(cur);
      ids.forEach((id) => next.delete(id));
      return next;
    });
    setPreview((p) => (p && ids.includes(p.lockboxId) ? null : p));
    if (note) setNotes((cur) => ({ ...cur, ...Object.fromEntries(ids.map((id) => [id, { tone: "info" as const, text: note }])) }));
  };

  useEffect(() => {
    if (canEdit) return;
    const expired = [...openUntil.entries()].filter(([, until]) => Date.parse(until) <= now).map(([id]) => id);
    closeLocally(expired, "Closed after 15 minutes — enter the code again to open it.");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now, canEdit]);

  const isOpen = (id: string) => canEdit || (openUntil.has(id) && Date.parse(openUntil.get(id)!) > now);

  /** A file action refused because the lock box closed (time ran out, the code changed): show it locked again. */
  const handleFileError = (lockboxId: string, err: unknown): string => {
    const msg = err instanceof Error ? err.message : String(err);
    if (!canEdit && msg === LOCKBOX_LOCKED) closeLocally([lockboxId], "This lock box closed — enter the code again.");
    return msg;
  };

  const branchById = useMemo(() => new Map(branches.map((b) => [b.id, b])), [branches]);
  const sortedBranches = useMemo(
    () =>
      [...branches].sort((a, b) =>
        (a.isActive === false ? 1 : 0) - (b.isActive === false ? 1 : 0) || a.location.localeCompare(b.location),
      ),
    [branches],
  );

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const matches = (lb: Lockbox) => {
      if (branchFilter !== "all" && lb.locationId !== branchFilter) return false;
      if (!q) return true;
      const branchName = branchById.get(lb.locationId)?.location ?? "";
      return [branchName, lb.name, lb.notes, ...(files.get(lb.id) ?? []).map((f) => f.fileName)].some((v) => v.toLowerCase().includes(q));
    };
    const byBranch = new Map<string, Lockbox[]>();
    for (const lb of lockboxes) {
      if (!matches(lb)) continue;
      byBranch.set(lb.locationId, [...(byBranch.get(lb.locationId) ?? []), lb]);
    }
    // An admin looking at one branch sees it even with no lock boxes yet, to add one.
    if (canEdit && branchFilter !== "all" && !byBranch.has(branchFilter) && !q) byBranch.set(branchFilter, []);
    return [...byBranch.entries()]
      .map(([locationId, items]) => ({
        locationId,
        branch: branchById.get(locationId) ?? { id: locationId, location: "Unknown branch" },
        items: items.sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.branch.location.localeCompare(b.branch.location));
  }, [lockboxes, files, search, branchFilter, branchById, canEdit]);

  const shownCount = groups.reduce((n, g) => n + g.items.length, 0);

  const toggleCode = (id: string) =>
    setShownCodes((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const copyCode = async (lb: Lockbox) => {
    try {
      await navigator.clipboard.writeText(codes.get(lb.id)?.code ?? "");
      setCopiedId(lb.id);
      setTimeout(() => setCopiedId((c) => (c === lb.id ? null : c)), 1500);
    } catch {
      setActionError("Couldn't copy — select the code and copy it by hand.");
    }
  };

  const doUnlock = async (lb: Lockbox) => {
    const code = (codeInput[lb.id] ?? "").trim();
    if (!code) {
      setNotes((cur) => ({ ...cur, [lb.id]: { tone: "error", text: "Enter the code first." } }));
      return;
    }
    setUnlockingId(lb.id);
    setNotes((cur) => ({ ...cur, [lb.id]: undefined }));
    try {
      const r = await unlockLockbox(lb.id, code);
      if (r.ok) {
        const until = r.expiresAt ?? new Date(Date.now() + 15 * 60_000).toISOString();
        const list = (await getLockboxFiles(lb.id)).get(lb.id) ?? [];
        setNow(Date.now());
        setOpenUntil((cur) => new Map(cur).set(lb.id, until));
        setFiles((cur) => new Map(cur).set(lb.id, list));
        setCodeInput((cur) => ({ ...cur, [lb.id]: "" }));
      } else {
        const text =
          r.reason === "wrong_code"
            ? r.triesLeft > 0
              ? `Wrong code. ${r.triesLeft} ${r.triesLeft === 1 ? "try" : "tries"} left.`
              : "Wrong code. That was the last try — wait 15 minutes."
            : r.reason === "too_many"
              ? `Too many wrong codes. Try again after ${clock(r.retryAt)}.`
              : "No code has been set for this lock box yet — ask an Admin.";
        setNotes((cur) => ({ ...cur, [lb.id]: { tone: "error", text } }));
      }
    } catch (err) {
      setNotes((cur) => ({ ...cur, [lb.id]: { tone: "error", text: err instanceof Error ? err.message : String(err) } }));
    } finally {
      setUnlockingId(null);
    }
  };

  const doLock = async (lb: Lockbox) => {
    closeLocally([lb.id]);
    try {
      await lockLockbox(lb.id);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const openAdd = (locationId?: string) => {
    setActionError(null);
    const first = locationId ?? (branchFilter !== "all" ? branchFilter : sortedBranches.find((b) => b.isActive !== false)?.id ?? "");
    setEditor({ mode: "add", lockbox: null, draft: { locationId: first, name: "", notes: "", code: "" } });
  };

  const openEdit = (lb: Lockbox) => {
    setActionError(null);
    setEditor({ mode: "edit", lockbox: lb, draft: { locationId: lb.locationId, name: lb.name, notes: lb.notes, code: codes.get(lb.id)?.code ?? "" } });
  };

  const saveEditor = async () => {
    if (!editor) return;
    const { draft } = editor;
    if (!draft.locationId) return setActionError("Pick a branch.");
    if (!draft.name.trim()) return setActionError("Give the lock box a name (for example: Front door, Warehouse).");
    if (!draft.code.trim()) return setActionError("Set a code — it's what everyone below Admin needs to open this lock box.");
    setSaving(true);
    setActionError(null);
    try {
      const saved =
        editor.mode === "add"
          ? await addLockbox(draft)
          : await updateLockbox(editor.lockbox!, codes.get(editor.lockbox!.id) ?? null, draft);
      setLockboxes((current) =>
        editor.mode === "add" ? [...current, saved.lockbox] : current.map((lb) => (lb.id === saved.lockbox.id ? saved.lockbox : lb)),
      );
      if (saved.code) setCodes((cur) => new Map(cur).set(saved.lockbox.id, saved.code!));
      setEditor(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const doRemove = async (lb: Lockbox) => {
    const branchName = branchById.get(lb.locationId)?.location ?? "this branch";
    if (!confirm(`Remove the lock box "${lb.name}" from ${branchName}?\n\nIt and its files are hidden from this page. Its history stays in the change log.`)) return;
    setActionError(null);
    try {
      await removeLockbox(lb.id);
      setLockboxes((current) => current.filter((x) => x.id !== lb.id));
      setEditor(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    }
  };

  const pickFiles = (lb: Lockbox) => {
    uploadTargetRef.current = lb;
    fileInputRef.current?.click();
  };

  const uploadFiles = async (list: FileList | null) => {
    const lb = uploadTargetRef.current;
    if (!lb || !list || list.length === 0) return;
    const picked = Array.from(list);
    const problems: string[] = [];
    setActionError(null);
    setUploading({ lockboxId: lb.id, done: 0, total: picked.length });
    for (const [i, file] of picked.entries()) {
      if (file.size >= MAX_LOCKBOX_FILE_BYTES) {
        problems.push(`${file.name}: too big (${formatFileSize(file.size)}; the limit is 25 MB)`);
      } else {
        try {
          const saved = await uploadLockboxFile(lb.id, file);
          setFiles((cur) => new Map(cur).set(lb.id, [...(cur.get(lb.id) ?? []), saved]));
        } catch (err) {
          problems.push(`${file.name}: ${handleFileError(lb.id, err)}`);
        }
      }
      setUploading({ lockboxId: lb.id, done: i + 1, total: picked.length });
    }
    setUploading(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (problems.length) setActionError(`Couldn't add ${problems.length === 1 ? "a file" : `${problems.length} files`}:\n${problems.join("\n")}`);
  };

  const removeFile = async (lb: Lockbox, file: LockboxFile) => {
    if (!confirm(`Delete "${file.fileName}" from the lock box "${lb.name}"?`)) return;
    setActionError(null);
    setBusyFileId(file.id);
    try {
      await deleteLockboxFile(file.id);
      setFiles((cur) => new Map(cur).set(lb.id, (cur.get(lb.id) ?? []).filter((f) => f.id !== file.id)));
      setPreview((p) => (p?.id === file.id ? null : p));
    } catch (err) {
      setActionError(`Couldn't delete ${file.fileName}: ${handleFileError(lb.id, err)}`);
    } finally {
      setBusyFileId(null);
    }
  };

  const downloadFile = async (file: LockboxFile) => {
    setActionError(null);
    setDownloadingId(file.id);
    try {
      startDownload(await getLockboxFileUrl(file.id));
    } catch (err) {
      setActionError(`Couldn't download ${file.fileName}: ${handleFileError(file.lockboxId, err)}`);
    } finally {
      setDownloadingId(null);
    }
  };

  const openHistory = async (lb: Lockbox | null) => {
    setHistory({ lockbox: lb, entries: [], loading: true, error: null });
    try {
      const entries = await getLockboxLog(lb?.id);
      setHistory((h) => (h && h.lockbox?.id === lb?.id ? { ...h, entries, loading: false } : h));
    } catch (err) {
      setHistory((h) => (h && h.lockbox?.id === lb?.id ? { ...h, loading: false, error: err instanceof Error ? err.message : String(err) } : h));
    }
  };

  const migrationMissing = loadError === LOCKBOX_NEEDS_MIGRATION;

  return (
    <section className="mt-6 rounded-xl border border-white/15 bg-white/8 p-4 backdrop-blur-md">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold tracking-tight">Lock Boxes</h2>
          <p className="mt-1 max-w-3xl text-sm text-slate-300">
            {canEdit
              ? "Only an Admin or Super Admin adds lock boxes and sets their codes. Everyone else has to enter a lock box's code to open it (for 15 minutes) before they can preview, add, download or delete its files. Every change, opening and download is logged."
              : "Enter a lock box's code to open it for 15 minutes — then you can preview, add, download and delete its files."}
          </p>
        </div>
        {canEdit && !migrationMissing && (
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => void openHistory(null)} className="btn" title="Every lock box change, opening and download">
              <History className="h-4 w-4" /> Change log
            </button>
            <button type="button" onClick={() => openAdd()} className="btn btn-primary" disabled={branches.length === 0}>
              <Plus className="h-4 w-4" /> Add Lock Box
            </button>
          </div>
        )}
      </div>

      {loadError ? (
        <p className={`mt-4 rounded-lg border px-3 py-2 text-sm ${migrationMissing ? "border-amber-400/40 bg-amber-500/10 text-amber-200" : "border-rose-400/40 bg-rose-500/10 text-rose-200"}`}>
          {migrationMissing ? loadError : `Couldn't load the lock boxes: ${loadError}`}
        </p>
      ) : (
        <>
          <div className="mt-4 mb-3 flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm text-slate-300">
              <span className="font-semibold text-white">{shownCount}</span> lock box{shownCount === 1 ? "" : "es"}
              {branchFilter === "all" ? ` in ${groups.length} branch${groups.length === 1 ? "" : "es"}` : ""}
            </div>
            <div className="flex flex-wrap gap-2">
              <select value={branchFilter} onChange={(e) => setBranchFilter(e.target.value)} className="glass-input w-full sm:w-56" aria-label="Branch">
                <option value="all">All branches</option>
                {sortedBranches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.location}
                    {b.isActive === false ? " (inactive)" : ""}
                  </option>
                ))}
              </select>
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search branch, lock box, notes..."
                className="glass-input w-full sm:w-72"
                aria-label="Search lock boxes"
              />
            </div>
          </div>

          {actionError && !editor && (
            <p className="mb-3 whitespace-pre-line rounded-lg border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">{actionError}</p>
          )}

          {loading ? (
            <p className="flex items-center gap-2 py-6 text-sm text-slate-300">
              <Loader2 className="h-4 w-4 animate-spin" /> Loading lock boxes…
            </p>
          ) : groups.length === 0 ? (
            <p className="rounded-lg border border-dashed border-white/15 px-4 py-8 text-center text-sm text-slate-400">
              {lockboxes.length === 0 ? (canEdit ? "No lock boxes yet. Use Add Lock Box to add the first one." : "No lock boxes yet.") : "No lock boxes match."}
            </p>
          ) : (
            <div className="space-y-5">
              {groups.map((g) => (
                <div key={g.locationId}>
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <h3 className="text-lg font-semibold">{g.branch.location}</h3>
                    {g.branch.isActive === false && (
                      <span className="rounded-full border border-amber-400/40 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-200">Inactive</span>
                    )}
                    <span className="text-xs text-slate-400">
                      {g.items.length} lock box{g.items.length === 1 ? "" : "es"}
                    </span>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => openAdd(g.locationId)}
                        className="ml-auto rounded border border-blue-400/40 bg-blue-600/20 px-2 py-1 text-[11px] font-semibold text-blue-200 hover:bg-blue-600/40"
                      >
                        <Plus className="mr-1 inline h-3 w-3" />
                        Add to {g.branch.location}
                      </button>
                    )}
                  </div>
                  {g.items.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-white/15 px-4 py-4 text-sm text-slate-400">No lock boxes at this branch yet.</p>
                  ) : (
                    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                      {g.items.map((lb) => {
                        const open = isOpen(lb.id);
                        const code = codes.get(lb.id) ?? null;
                        const shown = shownCodes.has(lb.id);
                        const up = uploading?.lockboxId === lb.id ? uploading : null;
                        const boxFiles = files.get(lb.id) ?? [];
                        const note = notes[lb.id];
                        return (
                          <div key={lb.id} className="flex flex-col rounded-lg border border-white/12 bg-slate-950/60 p-3" data-lockbox={lb.name}>
                            <div className="flex items-start justify-between gap-2">
                              <p className="flex items-center gap-1.5 font-semibold" data-testid="lockbox-name">
                                <KeyRound className="h-4 w-4 text-amber-300" />
                                {lb.name}
                              </p>
                              {canEdit && (
                                <div className="flex shrink-0 gap-1">
                                  <button type="button" onClick={() => void openHistory(lb)} className="rounded p-1 text-slate-300 hover:bg-white/10 hover:text-white" title="Change log for this lock box" aria-label={`Change log for ${lb.name}`}>
                                    <History className="h-3.5 w-3.5" />
                                  </button>
                                  <button type="button" onClick={() => openEdit(lb)} className="rounded p-1 text-slate-300 hover:bg-white/10 hover:text-white" title="Edit name, code or notes" aria-label={`Edit ${lb.name}`}>
                                    <Pencil className="h-3.5 w-3.5" />
                                  </button>
                                  <button type="button" onClick={() => void doRemove(lb)} className="rounded p-1 text-rose-300 hover:bg-rose-500/15" title="Remove this lock box" aria-label={`Remove ${lb.name}`}>
                                    <Trash2 className="h-3.5 w-3.5" />
                                  </button>
                                </div>
                              )}
                            </div>

                            {lb.notes && <p className="mt-1.5 whitespace-pre-wrap text-sm text-slate-300">{lb.notes}</p>}

                            {canEdit ? (
                              <>
                                <div className="mt-2 flex items-center gap-2">
                                  <span className="text-[11px] uppercase tracking-[0.08em] text-slate-400">Code</span>
                                  {code?.code ? (
                                    <>
                                      <span className="rounded-md border border-white/15 bg-black/30 px-2 py-0.5 font-mono text-base tracking-widest" data-testid="lockbox-code">
                                        {shown ? code.code : "•".repeat(Math.min(Math.max(code.code.length, 4), 12))}
                                      </span>
                                      <button type="button" onClick={() => toggleCode(lb.id)} className="rounded p-1 text-slate-300 hover:bg-white/10 hover:text-white" title={shown ? "Hide code" : "Show code"} aria-label={shown ? "Hide code" : "Show code"}>
                                        {shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                                      </button>
                                      <button type="button" onClick={() => void copyCode(lb)} className="rounded p-1 text-slate-300 hover:bg-white/10 hover:text-white" title="Copy code" aria-label="Copy code">
                                        {copiedId === lb.id ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
                                      </button>
                                    </>
                                  ) : (
                                    <span className="text-sm italic text-amber-300">not set — nobody below Admin can open it</span>
                                  )}
                                </div>
                                {code?.code && (
                                  <p className="mt-1 text-[11px] text-slate-400">
                                    Code set {when(code.changedAt)}
                                    {code.changedByName ? ` by ${code.changedByName}` : ""}
                                  </p>
                                )}
                              </>
                            ) : open ? (
                              <div className="mt-2 flex items-center justify-between gap-2 rounded-md border border-emerald-400/30 bg-emerald-500/10 px-2 py-1.5 text-xs text-emerald-200">
                                <span className="flex items-center gap-1.5">
                                  <LockOpen className="h-3.5 w-3.5" /> Open until {clock(openUntil.get(lb.id))}
                                </span>
                                <button type="button" onClick={() => void doLock(lb)} className="rounded border border-emerald-400/40 px-2 py-0.5 font-semibold hover:bg-emerald-500/20">
                                  Lock
                                </button>
                              </div>
                            ) : (
                              <form
                                className="mt-2 flex items-center gap-2"
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  void doUnlock(lb);
                                }}
                              >
                                <Lock className="h-4 w-4 shrink-0 text-slate-400" />
                                <input
                                  type="password"
                                  value={codeInput[lb.id] ?? ""}
                                  onChange={(e) => setCodeInput((cur) => ({ ...cur, [lb.id]: e.target.value }))}
                                  placeholder="Enter the code"
                                  autoComplete="off"
                                  className="glass-input min-w-0 flex-1 px-2 py-1 text-sm"
                                  aria-label={`Code for ${lb.name}`}
                                />
                                <button type="submit" disabled={unlockingId === lb.id} className="btn btn-primary px-3 py-1 text-sm disabled:opacity-50">
                                  {unlockingId === lb.id ? <Loader2 className="h-4 w-4 animate-spin" /> : "Open"}
                                </button>
                              </form>
                            )}
                            {note && (
                              <p className={`mt-1.5 text-xs ${note.tone === "error" ? "text-rose-300" : "text-slate-400"}`} data-testid="lockbox-note">
                                {note.text}
                              </p>
                            )}

                            {open && (
                              <div className="mt-3 border-t border-white/10 pt-2">
                                <div className="mb-1 flex items-center justify-between gap-2">
                                  <span className="text-[11px] uppercase tracking-[0.08em] text-slate-400">Files{boxFiles.length ? ` (${boxFiles.length})` : ""}</span>
                                  <button
                                    type="button"
                                    onClick={() => pickFiles(lb)}
                                    disabled={!!uploading}
                                    className="rounded border border-white/20 px-2 py-0.5 text-[11px] font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-50"
                                  >
                                    {up ? (
                                      <>
                                        <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />
                                        Uploading {Math.min(up.done + 1, up.total)}/{up.total}…
                                      </>
                                    ) : (
                                      <>
                                        <Upload className="mr-1 inline h-3 w-3" />
                                        Add files
                                      </>
                                    )}
                                  </button>
                                </div>
                                {boxFiles.length === 0 ? (
                                  <p className="text-xs text-slate-500">No files.</p>
                                ) : (
                                  <ul className="space-y-1">
                                    {boxFiles.map((f) => {
                                      const Icon = fileIconFor(f);
                                      return (
                                        <li key={f.id} className="flex items-center gap-2 text-sm">
                                          <Icon className="h-4 w-4 shrink-0 text-blue-300" />
                                          <button
                                            type="button"
                                            onClick={() => setPreview(f)}
                                            className="min-w-0 flex-1 truncate text-left text-blue-200 hover:underline"
                                            title={`Preview ${f.fileName}\nAdded ${when(f.uploadedAt)}${f.uploadedByName ? ` by ${f.uploadedByName}` : ""}`}
                                          >
                                            {f.fileName}
                                          </button>
                                          <span className="shrink-0 text-[11px] text-slate-500">{formatFileSize(f.sizeBytes)}</span>
                                          <button
                                            type="button"
                                            onClick={() => void downloadFile(f)}
                                            disabled={downloadingId === f.id}
                                            className="shrink-0 rounded p-0.5 text-slate-300 hover:bg-white/10 disabled:opacity-50"
                                            title="Download"
                                            aria-label={`Download ${f.fileName}`}
                                          >
                                            {downloadingId === f.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => void removeFile(lb, f)}
                                            disabled={busyFileId === f.id}
                                            className="shrink-0 rounded p-0.5 text-rose-300 hover:bg-rose-500/15 disabled:opacity-50"
                                            title="Delete file"
                                            aria-label={`Delete ${f.fileName}`}
                                          >
                                            {busyFileId === f.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <X className="h-3.5 w-3.5" />}
                                          </button>
                                        </li>
                                      );
                                    })}
                                  </ul>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      <input ref={fileInputRef} type="file" multiple className="hidden" onChange={(e) => void uploadFiles(e.target.files)} />

      {preview && (
        <LockboxFilePreview file={preview} onClose={() => setPreview(null)} onDownload={(f) => void downloadFile(f)} downloading={downloadingId === preview.id} />
      )}

      {editor && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 px-4 py-6 backdrop-blur-sm" role="dialog" aria-modal="true">
          <div className="w-full max-w-lg rounded-xl border border-white/15 bg-slate-950/95 p-5 shadow-2xl shadow-black/60">
            <div className="mb-4 flex items-center justify-between gap-3">
              <h3 className="text-xl font-bold">{editor.mode === "add" ? "Add Lock Box" : `Edit ${editor.lockbox?.name ?? "Lock Box"}`}</h3>
              <button type="button" onClick={() => setEditor(null)} className="rounded p-1 text-slate-300 hover:bg-white/10" aria-label="Close">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3">
              <label className="block space-y-1 text-sm">
                <span className="block text-xs uppercase tracking-[0.08em] text-slate-400">Branch</span>
                <select value={editor.draft.locationId} onChange={(e) => setEditor({ ...editor, draft: { ...editor.draft, locationId: e.target.value } })} className="glass-input w-full">
                  <option value="">Pick a branch…</option>
                  {sortedBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.location}
                      {b.isActive === false ? " (inactive)" : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block space-y-1 text-sm">
                <span className="block text-xs uppercase tracking-[0.08em] text-slate-400">Lock box name</span>
                <input
                  value={editor.draft.name}
                  onChange={(e) => setEditor({ ...editor, draft: { ...editor.draft, name: e.target.value } })}
                  placeholder="Front door, Warehouse, Parts cage…"
                  className="glass-input w-full"
                  maxLength={120}
                />
              </label>
              <label className="block space-y-1 text-sm">
                <span className="block text-xs uppercase tracking-[0.08em] text-slate-400">Code</span>
                <input
                  value={editor.draft.code}
                  onChange={(e) => setEditor({ ...editor, draft: { ...editor.draft, code: e.target.value } })}
                  placeholder="e.g. 4821"
                  className="glass-input w-full font-mono tracking-widest"
                  autoComplete="off"
                  maxLength={64}
                />
                <span className="block text-xs text-slate-400">Everyone below Admin needs this code to open the lock box&apos;s files.</span>
                {editor.mode === "edit" && editor.draft.code.trim() !== (codes.get(editor.lockbox?.id ?? "")?.code ?? "") && (
                  <span className="block text-xs text-amber-200">
                    The new code is saved in the change log with your name, and anyone who has this lock box open is locked out until they enter the new code.
                  </span>
                )}
              </label>
              <label className="block space-y-1 text-sm">
                <span className="block text-xs uppercase tracking-[0.08em] text-slate-400">Notes (optional)</span>
                <textarea
                  value={editor.draft.notes}
                  onChange={(e) => setEditor({ ...editor, draft: { ...editor.draft, notes: e.target.value } })}
                  placeholder="What's in it, where it is…"
                  rows={3}
                  className="glass-input w-full"
                  maxLength={2000}
                />
                <span className="block text-xs text-slate-400">Everyone can read the notes — don&apos;t put the code here.</span>
              </label>
              {editor.mode === "add" && <p className="text-xs text-slate-400">Files can be added once the lock box is saved.</p>}
              {actionError && <p className="whitespace-pre-line rounded-lg border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">{actionError}</p>}
            </div>
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <button type="button" onClick={() => setEditor(null)} className="btn">
                Cancel
              </button>
              <button type="button" onClick={() => void saveEditor()} disabled={saving} className="btn btn-primary disabled:opacity-50">
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {editor.mode === "add" ? "Add Lock Box" : "Save"}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {history && createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 px-4 py-6 backdrop-blur-sm" role="dialog" aria-modal="true">
          <div className="flex max-h-[85vh] w-full max-w-3xl flex-col rounded-xl border border-white/15 bg-slate-950/95 shadow-2xl shadow-black/60">
            <div className="flex items-center justify-between gap-3 border-b border-white/10 px-5 py-4">
              <div>
                <h3 className="text-xl font-bold">Change log{history.lockbox ? ` — ${history.lockbox.name}` : " — all lock boxes"}</h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  {history.lockbox ? branchById.get(history.lockbox.locationId)?.location ?? "" : "Every branch, removed lock boxes included. Newest first."}
                </p>
              </div>
              <button type="button" onClick={() => setHistory(null)} className="rounded p-1 text-slate-300 hover:bg-white/10" aria-label="Close">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-y-auto px-5 py-3">
              {history.loading ? (
                <p className="flex items-center gap-2 py-4 text-sm text-slate-300">
                  <Loader2 className="h-4 w-4 animate-spin" /> Loading…
                </p>
              ) : history.error ? (
                <p className="rounded-lg border border-rose-400/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">{history.error}</p>
              ) : history.entries.length === 0 ? (
                <p className="py-4 text-sm text-slate-400">No changes yet.</p>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-[0.06em] text-slate-400">
                      <th className="py-1.5 pr-3 font-semibold">When</th>
                      <th className="py-1.5 pr-3 font-semibold">Who</th>
                      {!history.lockbox && <th className="py-1.5 pr-3 font-semibold">Lock box</th>}
                      <th className="py-1.5 font-semibold">What</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/10">
                    {history.entries.map((e) => (
                      <tr key={e.id} className="align-top">
                        <td className="whitespace-nowrap py-1.5 pr-3 text-slate-300">{when(e.changedAt)}</td>
                        <td className="whitespace-nowrap py-1.5 pr-3">{e.changedByName ?? "—"}</td>
                        {!history.lockbox && (
                          <td className="py-1.5 pr-3">
                            {e.lockboxName}
                            {e.branchName ? <span className="block text-xs text-slate-400">{e.branchName}</span> : null}
                          </td>
                        )}
                        <td className={`py-1.5 ${e.action === "code_changed" ? "font-semibold text-amber-200" : e.action === "wrong_code" ? "text-rose-300" : ""}`}>
                          {describeLockboxLogEntry(e)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
}
