/**
 * Location Management → Lock Boxes (migrations 0525 + 0526).
 *
 * Each branch can have lock boxes; each has a code and holds files (PDF,
 * Excel, ...). Admin and Super Admin (IT counts) add them, set and see the
 * codes, and open every lock box without a code. Everyone else sees the lock
 * boxes but not their codes or files: entering the right code
 * (unlockLockbox) opens one for them for 15 minutes, to see, add, download
 * and delete its files. The database enforces all of it and writes the
 * change log (only Admin / Super Admin read it).
 *
 * The files are in a private Storage bucket, reached only through the app
 * server (/api/lockbox-files, lockboxFilesBridge.ts), which asks the
 * database as the signed-in person before every upload, download or delete.
 */
import { supabase, getSupabaseAccessToken } from "./client";

export interface LockboxFile {
  id: string;
  lockboxId: string;
  fileName: string;
  sizeBytes: number | null;
  contentType: string | null;
  uploadedAt: string;
  uploadedByName: string | null;
}

export interface Lockbox {
  id: string;
  locationId: string;
  name: string;
  notes: string;
  createdAt: string;
  createdByName: string | null;
  updatedAt: string;
  updatedByName: string | null;
}

/** Admin / Super Admin only. */
export interface LockboxCode {
  lockboxId: string;
  code: string;
  changedAt: string;
  changedByName: string | null;
}

export type LockboxLogAction =
  | "created"
  | "renamed"
  | "moved"
  | "notes_changed"
  | "removed"
  | "restored"
  | "code_changed"
  | "unlocked"
  | "wrong_code"
  | "file_added"
  | "file_viewed"
  | "file_downloaded"
  | "file_removed";

export interface LockboxLogEntry {
  id: string;
  lockboxId: string | null;
  lockboxName: string;
  branchName: string;
  action: LockboxLogAction;
  oldValue: string | null;
  newValue: string | null;
  changedByName: string | null;
  changedAt: string;
}

export type UnlockResult =
  | { ok: true; manager?: boolean; expiresAt: string | null }
  | { ok: false; reason: "wrong_code"; triesLeft: number }
  | { ok: false; reason: "too_many"; retryAt: string }
  | { ok: false; reason: "no_code" };

export const LOCKBOX_NEEDS_MIGRATION = "Lock Boxes needs database migration 0526 — ask an admin to run it.";
export const LOCKBOX_LOCKED = "This lock box is locked — enter its code first.";
/** Same 25 MB ceiling as the app server (lockboxFilesBridge.ts). */
export const MAX_LOCKBOX_FILE_BYTES = 25 * 1024 * 1024;

/** The tables aren't there yet (migration 0525 or 0526 not run). */
export function isLockboxMigrationMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205" || error.code === "PGRST202") return true;
  return /location_lockbox/i.test(error.message ?? "") && /(does not exist|schema cache|could not find)/i.test(error.message ?? "");
}

function fail(error: { code?: string; message: string }): never {
  if (isLockboxMigrationMissing(error)) throw new Error(LOCKBOX_NEEDS_MIGRATION);
  if (error.code === "42501" || /row-level security/i.test(error.message)) {
    throw new Error("Only an Admin or Super Admin can do that.");
  }
  throw new Error(error.message);
}

function mapFile(r: any): LockboxFile {
  return {
    id: r.id,
    lockboxId: r.lockbox_id,
    fileName: r.file_name ?? "",
    sizeBytes: r.size_bytes == null ? null : Number(r.size_bytes),
    contentType: r.content_type ?? null,
    uploadedAt: r.uploaded_at,
    uploadedByName: r.uploaded_by_name ?? null,
  };
}

function mapLockbox(r: any): Lockbox {
  return {
    id: r.id,
    locationId: r.location_id,
    name: r.name ?? "",
    notes: r.notes ?? "",
    createdAt: r.created_at,
    createdByName: r.created_by_name ?? null,
    updatedAt: r.updated_at,
    updatedByName: r.updated_by_name ?? null,
  };
}

const LOCKBOX_COLUMNS = "id, location_id, name, notes, created_at, created_by_name, updated_at, updated_by_name";
const FILE_COLUMNS = "id, lockbox_id, file_name, size_bytes, content_type, uploaded_at, uploaded_by_name";

/** The company's lock boxes (removed ones left out). Everyone can read these. */
export async function getLockboxes(): Promise<Lockbox[]> {
  const { data, error } = await supabase
    .from("location_lockboxes")
    .select(LOCKBOX_COLUMNS)
    .is("removed_at", null)
    .order("name", { ascending: true });
  if (error) fail(error);
  return (data ?? []).map(mapLockbox);
}

/** Every lock box's code — the database returns them to Admin / Super Admin only. */
export async function getLockboxCodes(): Promise<Map<string, LockboxCode>> {
  const { data, error } = await supabase.from("location_lockbox_codes").select("lockbox_id, code, changed_at, changed_by_name");
  if (error) fail(error);
  return new Map(
    (data ?? []).map((r: any) => [
      r.lockbox_id,
      { lockboxId: r.lockbox_id, code: r.code ?? "", changedAt: r.changed_at, changedByName: r.changed_by_name ?? null },
    ]),
  );
}

/**
 * The files this person may see right now, by lock box: every lock box's for
 * Admin / Super Admin, otherwise only the ones they've opened with the code.
 */
export async function getLockboxFiles(lockboxId?: string): Promise<Map<string, LockboxFile[]>> {
  let query = supabase.from("location_lockbox_files").select(FILE_COLUMNS).order("uploaded_at", { ascending: true });
  if (lockboxId) query = query.eq("lockbox_id", lockboxId);
  const { data, error } = await query;
  if (error) fail(error);
  const byBox = new Map<string, LockboxFile[]>();
  for (const r of data ?? []) {
    const f = mapFile(r);
    byBox.set(f.lockboxId, [...(byBox.get(f.lockboxId) ?? []), f]);
  }
  return byBox;
}

export interface LockboxInput {
  locationId: string;
  name: string;
  notes: string;
  code: string;
}

/** Only the lock box fields that changed (the code is saved separately). */
export function lockboxChanges(before: Pick<Lockbox, "locationId" | "name" | "notes">, after: Pick<LockboxInput, "locationId" | "name" | "notes">): Record<string, string> {
  const update: Record<string, string> = {};
  if (after.locationId !== before.locationId) update.location_id = after.locationId;
  if (after.name.trim() !== before.name) update.name = after.name.trim();
  if (after.notes !== before.notes) update.notes = after.notes;
  return update;
}

async function saveCode(lockboxId: string, code: string, exists: boolean): Promise<LockboxCode> {
  const q = exists
    ? supabase.from("location_lockbox_codes").update({ code }).eq("lockbox_id", lockboxId)
    : supabase.from("location_lockbox_codes").insert({ lockbox_id: lockboxId, code });
  const { data, error } = await q.select("lockbox_id, code, changed_at, changed_by_name").maybeSingle();
  if (error) fail(error);
  if (!data) throw new Error("Only an Admin or Super Admin can set lock box codes.");
  return { lockboxId: data.lockbox_id, code: data.code ?? "", changedAt: data.changed_at, changedByName: data.changed_by_name ?? null };
}

/** Admin / Super Admin: a new lock box with its code. */
export async function addLockbox(input: LockboxInput): Promise<{ lockbox: Lockbox; code: LockboxCode | null }> {
  const { data, error } = await supabase
    .from("location_lockboxes")
    .insert({ location_id: input.locationId, name: input.name.trim(), notes: input.notes })
    .select(LOCKBOX_COLUMNS)
    .single();
  if (error) fail(error);
  const lockbox = mapLockbox(data);
  const code = input.code.trim() ? await saveCode(lockbox.id, input.code.trim(), false) : null;
  return { lockbox, code };
}

/** Admin / Super Admin: saves what changed — a new code is logged and closes the lock box for whoever had it open. */
export async function updateLockbox(
  before: Lockbox,
  beforeCode: LockboxCode | null,
  after: LockboxInput,
): Promise<{ lockbox: Lockbox; code: LockboxCode | null }> {
  let lockbox = before;
  const update = lockboxChanges(before, after);
  if (Object.keys(update).length > 0) {
    const { data, error } = await supabase.from("location_lockboxes").update(update).eq("id", before.id).select(LOCKBOX_COLUMNS).maybeSingle();
    if (error) fail(error);
    if (!data) throw new Error("Only an Admin or Super Admin can change lock boxes.");
    lockbox = mapLockbox(data);
  }
  let code = beforeCode;
  if (after.code.trim() !== (beforeCode?.code ?? "")) code = await saveCode(before.id, after.code.trim(), !!beforeCode);
  return { lockbox, code };
}

/** Hides it (kept with its history and files); closes it for whoever had it open. */
export async function removeLockbox(id: string): Promise<void> {
  const { data, error } = await supabase.from("location_lockboxes").update({ removed_at: new Date().toISOString() }).eq("id", id).select("id");
  if (error) fail(error);
  if (!data?.length) throw new Error("Only an Admin or Super Admin can remove lock boxes.");
}

/** Enter the code: opens the lock box for this person for 15 minutes. */
export async function unlockLockbox(lockboxId: string, code: string): Promise<UnlockResult> {
  const { data, error } = await supabase.rpc("location_lockbox_unlock", { p_lockbox: lockboxId, p_code: code });
  if (error) fail(error);
  return parseUnlockResult(data);
}

export function parseUnlockResult(data: any): UnlockResult {
  if (data?.ok) return { ok: true, manager: !!data.manager, expiresAt: data.expires_at ?? null };
  if (data?.reason === "too_many") return { ok: false, reason: "too_many", retryAt: String(data.retry_at ?? "") };
  if (data?.reason === "no_code") return { ok: false, reason: "no_code" };
  return { ok: false, reason: "wrong_code", triesLeft: Number(data?.tries_left ?? 0) };
}

/** The lock boxes this person has open right now (entered the code in the last 15 minutes) → until when. */
export async function getMyOpenLockboxes(): Promise<Map<string, string>> {
  const { data, error } = await supabase
    .from("location_lockbox_access")
    .select("lockbox_id, expires_at")
    .gt("expires_at", new Date().toISOString());
  if (error) fail(error);
  const open = new Map<string, string>();
  for (const r of data ?? []) {
    const prev = open.get(r.lockbox_id);
    if (!prev || r.expires_at > prev) open.set(r.lockbox_id, r.expires_at);
  }
  return open;
}

/** Close it again before the 15 minutes are up. */
export async function lockLockbox(lockboxId: string): Promise<void> {
  const { error } = await supabase.rpc("location_lockbox_lock", { p_lockbox: lockboxId });
  if (error) fail(error);
}

/** The app server's lock box file endpoint, as the signed-in person. */
async function filesFetch(query: string, init: { body?: BodyInit; contentType?: string } = {}): Promise<Response> {
  const token = await getSupabaseAccessToken();
  if (!token) throw new Error("Your session expired — sign in again.");
  const res = await fetch(`/api/lockbox-files?${query}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": init.contentType ?? "application/json" },
    body: init.body ?? "{}",
  });
  if (!res.ok) {
    const out = await res.json().catch(() => ({}));
    throw new Error(out.error || `Request failed (${res.status})`);
  }
  return res;
}

async function filesApi(query: string, init: { body?: BodyInit; contentType?: string } = {}): Promise<any> {
  return (await filesFetch(query, init)).json();
}

/** Put a file in a lock box (Admin / Super Admin, or while opened with the code). */
export async function uploadLockboxFile(lockboxId: string, file: File): Promise<LockboxFile> {
  if (file.size >= MAX_LOCKBOX_FILE_BYTES) throw new Error(`too big (${formatFileSize(file.size)}; the limit is 25 MB)`);
  if (file.size === 0) throw new Error("the file is empty");
  const out = await filesApi(`action=upload&lockbox=${encodeURIComponent(lockboxId)}&name=${encodeURIComponent(file.name)}`, {
    body: file,
    contentType: file.type || "application/octet-stream",
  });
  return mapFile(out.file);
}

/** The file's bytes for the preview pop-up (the view is logged). */
export async function getLockboxFileBytes(fileId: string): Promise<ArrayBuffer> {
  return (await filesFetch(`action=view&file=${encodeURIComponent(fileId)}`)).arrayBuffer();
}

export type LockboxPreviewKind = "pdf" | "image" | "sheet" | "text" | "video" | "audio" | "none";

/** How the preview pop-up shows a file — by its extension first, then its type. Word / PowerPoint / zip: no preview (Download). */
export function lockboxPreviewKind(fileName: string, contentType: string | null | undefined): LockboxPreviewKind {
  const ext = (fileName.toLowerCase().match(/\.([a-z0-9]+)$/) ?? [])[1] ?? "";
  const type = (contentType ?? "").toLowerCase();
  if (ext === "pdf" || type === "application/pdf") return "pdf";
  if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "avif"].includes(ext) || (type.startsWith("image/") && !type.includes("heic") && !type.includes("tiff"))) return "image";
  if (["xlsx", "xlsm", "xls", "xlsb", "ods", "csv"].includes(ext) || type.includes("spreadsheet") || type.includes("ms-excel") || type === "text/csv") return "sheet";
  if (["txt", "log", "md", "json", "xml", "tsv", "ini", "cfg"].includes(ext) || type === "text/plain" || type === "application/json") return "text";
  if (["mp4", "webm", "mov", "m4v"].includes(ext) || type.startsWith("video/")) return "video";
  if (["mp3", "wav", "m4a", "ogg", "aac"].includes(ext) || type.startsWith("audio/")) return "audio";
  return "none";
}

/** A 2-minute download link (the download is logged). */
export async function getLockboxFileUrl(fileId: string): Promise<string> {
  const out = await filesApi(`action=url&file=${encodeURIComponent(fileId)}`);
  return String(out.url);
}

export async function deleteLockboxFile(fileId: string): Promise<void> {
  await filesApi(`action=remove&file=${encodeURIComponent(fileId)}`);
}

/** The change log, newest first — one lock box's, or every lock box's (removed ones too). Admin / Super Admin only. */
export async function getLockboxLog(lockboxId?: string, limit = 500): Promise<LockboxLogEntry[]> {
  let query = supabase
    .from("location_lockbox_log")
    .select("id, lockbox_id, lockbox_name, branch_name, action, old_value, new_value, changed_by_name, changed_at")
    .order("changed_at", { ascending: false })
    .limit(limit);
  if (lockboxId) query = query.eq("lockbox_id", lockboxId);
  const { data, error } = await query;
  if (error) fail(error);
  return (data ?? []).map((r: any) => ({
    id: r.id,
    lockboxId: r.lockbox_id ?? null,
    lockboxName: r.lockbox_name ?? "",
    branchName: r.branch_name ?? "",
    action: r.action,
    oldValue: r.old_value ?? null,
    newValue: r.new_value ?? null,
    changedByName: r.changed_by_name ?? null,
    changedAt: r.changed_at,
  }));
}

/** One log line in words: "Code changed: 4321 → 5555". */
export function describeLockboxLogEntry(e: Pick<LockboxLogEntry, "action" | "oldValue" | "newValue">): string {
  const v = (s: string | null) => (s == null || s === "" ? "(blank)" : s);
  switch (e.action) {
    case "created":
      return "Lock box added";
    case "renamed":
      return `Renamed: ${v(e.oldValue)} → ${v(e.newValue)}`;
    case "moved":
      return `Moved to another branch: ${v(e.oldValue)} → ${v(e.newValue)}`;
    case "notes_changed":
      return `Notes changed: ${v(e.oldValue)} → ${v(e.newValue)}`;
    case "removed":
      return "Lock box removed";
    case "restored":
      return "Lock box restored";
    case "code_changed":
      return e.oldValue == null ? `Code set: ${v(e.newValue)}` : `Code changed: ${v(e.oldValue)} → ${v(e.newValue)}`;
    case "unlocked":
      return "Opened with the code";
    case "wrong_code":
      return "Wrong code entered";
    case "file_added":
      return `File added: ${v(e.newValue)}`;
    case "file_viewed":
      return `File viewed: ${v(e.newValue)}`;
    case "file_downloaded":
      return `File downloaded: ${v(e.newValue)}`;
    case "file_removed":
      return `File removed: ${v(e.oldValue)}`;
    default:
      return String(e.action);
  }
}

/** "1.2 MB" / "350 KB" / "" when unknown. */
export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
