/**
 * Location Management → Lock Boxes files (migration 0526), kept in the
 * private Supabase Storage bucket "lockbox-files" under
 * <company>/<lock box>/<file>.
 *
 * The browser sends its own database token (Authorization: Bearer <Supabase
 * JWT>, see getSupabaseAccessToken). Every "may this person do this?" is
 * answered by the DATABASE, asked AS that person through the REST API
 * (which checks the token): Admin / Super Admin always, everyone else only
 * while they have opened that lock box with its code (location_lockbox_*
 * functions and policies). The database also writes the change log
 * (file added / downloaded / removed) under their name. The service key is
 * used only to move the bytes in Storage, after the database said yes.
 *
 *   POST /api/lockbox-files?action=upload&lockbox=<id>&name=<file name>
 *        body: the file, Content-Type: its type          → { file }
 *   POST /api/lockbox-files?action=view&file=<id>         → the file's bytes, for the preview pop-up (logged as viewed)
 *   POST /api/lockbox-files?action=url&file=<id>          → { url }  (2 minutes, downloads under its name; logged)
 *   POST /api/lockbox-files?action=remove&file=<id>       → { ok }
 */

const BUCKET = "lockbox-files";
/** Same 25 MB ceiling as the rest of the app's uploads. */
export const LOCKBOX_MAX_BYTES = 25 * 1024 * 1024;
const LOCKED = "This lock box is locked — enter its code first.";

interface Env {
  supabaseUrl: string;
  serviceKey: string;
  apiKey: string;
}

function readEnv(env?: Record<string, string | undefined>): Env | null {
  const getEnv = (k: string): string | undefined => env?.[k] ?? (typeof process !== "undefined" ? process.env?.[k] : undefined);
  const g = globalThis as any;
  const pick = (global: string, key: string): string | undefined => (g[global] && g[global] !== "" ? g[global] : undefined) ?? getEnv(key);
  const supabaseUrl = pick("__SUPABASE_URL__", "VITE_SUPABASE_URL");
  const serviceKey = pick("__SUPABASE_SERVICE_KEY__", "SUPABASE_SERVICE_KEY");
  let anonKey = getEnv("VITE_SUPABASE_ANON_KEY");
  try {
    anonKey = anonKey || (import.meta as any).env?.VITE_SUPABASE_ANON_KEY || undefined;
  } catch {
    /* not a Vite build */
  }
  if (!supabaseUrl || !serviceKey) return null;
  return { supabaseUrl, serviceKey, apiKey: anonKey || serviceKey };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The name shown in the app: no control characters, at most 200 characters. */
export function cleanLockboxFileName(raw: string | null | undefined): string | null {
  const name = (raw ?? "").replace(/[\u0000-\u001f\u007f/\\]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  return name ? name : null;
}

/** The object's name in Storage: letters, digits, . _ - only; long names keep their start and their extension. */
export function lockboxStorageName(name: string): string {
  const safe = name.replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "") || "file";
  return safe.length > 100 ? `${safe.slice(0, 60)}${safe.slice(-40)}` : safe;
}

function cleanContentType(raw: string | null): string {
  const t = (raw ?? "").split(";")[0].trim().toLowerCase();
  return /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/.test(t) ? t : "application/octet-stream";
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export async function handleLockboxFilesRequest(request: Request, rawEnv?: Record<string, string | undefined>): Promise<Response> {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
  if (request.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const env = readEnv(rawEnv);
  if (!env) return json({ error: "Server not configured for lock box files." }, 500);

  const userJwt = (request.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!userJwt) return json({ error: "Not signed in." }, 401);
  const asUser = { apikey: env.apiKey, Authorization: `Bearer ${userJwt}` };
  const svc = { apikey: env.serviceKey, Authorization: `Bearer ${env.serviceKey}` };

  /** The database's answer, as this person. Refusals come back with the database's own message. */
  const db = async (path: string, init: RequestInit): Promise<{ ok: true; data: any } | { ok: false; res: Response }> => {
    const res = await fetch(`${env.supabaseUrl}/rest/v1/${path}`, {
      ...init,
      headers: { ...asUser, "Content-Type": "application/json", ...(init.headers as Record<string, string> | undefined) },
    });
    const text = await res.text();
    let body: any = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (res.ok) return { ok: true, data: body };
    if (res.status === 401) return { ok: false, res: json({ error: "Your login session has expired — refresh the page and try again." }, 401) };
    const message = typeof body?.message === "string" ? body.message : `Request failed (${res.status})`;
    const refused = res.status === 403 || body?.code === "42501" || /row-level security/i.test(message);
    return { ok: false, res: json({ error: refused && /row-level security/i.test(message) ? LOCKED : message }, refused ? 403 : 502) };
  };

  try {
    const params = new URL(request.url).searchParams;
    const action = params.get("action");

    if (action === "upload") {
      const lockboxId = params.get("lockbox") ?? "";
      const name = cleanLockboxFileName(params.get("name"));
      if (!UUID.test(lockboxId)) return json({ error: "Unknown lock box." }, 400);
      if (!name) return json({ error: "The file needs a name." }, 400);

      const folderRes = await db("rpc/location_lockbox_file_folder", { method: "POST", body: JSON.stringify({ p_lockbox: lockboxId }) });
      if (!folderRes.ok) return folderRes.res;
      const folder = String(folderRes.data ?? "");
      const parts = folder.split("/");
      if (parts.length !== 3 || !UUID.test(parts[0]) || parts[1] !== lockboxId || parts[2] !== "") return json({ error: LOCKED }, 403);

      const bytes = new Uint8Array(await request.arrayBuffer());
      if (bytes.byteLength === 0) return json({ error: "The file is empty." }, 400);
      if (bytes.byteLength >= LOCKBOX_MAX_BYTES) return json({ error: "The file is too large (25 MB max)." }, 413);
      const contentType = cleanContentType(request.headers.get("Content-Type"));
      const path = `${folder}${crypto.randomUUID()}-${lockboxStorageName(name)}`;

      const put = await fetch(`${env.supabaseUrl}/storage/v1/object/${BUCKET}/${encodePath(path)}`, {
        method: "POST",
        headers: { ...svc, "Content-Type": contentType, "x-upsert": "false" },
        body: bytes,
      });
      if (!put.ok) return json({ error: `Upload failed (${put.status}): ${(await put.text()).slice(0, 300)}` }, 502);

      const row = await db("location_lockbox_files?select=id,lockbox_id,file_name,storage_path,size_bytes,content_type,uploaded_at,uploaded_by_name", {
        method: "POST",
        headers: { Prefer: "return=representation" },
        body: JSON.stringify({ lockbox_id: lockboxId, file_name: name, storage_path: path, size_bytes: bytes.byteLength, content_type: contentType }),
      });
      if (!row.ok) {
        await fetch(`${env.supabaseUrl}/storage/v1/object/${BUCKET}`, {
          method: "DELETE",
          headers: { ...svc, "Content-Type": "application/json" },
          body: JSON.stringify({ prefixes: [path] }),
        }).catch(() => {});
        return row.res;
      }
      return json({ file: Array.isArray(row.data) ? row.data[0] : row.data });
    }

    if (action === "view") {
      // The bytes, for the in-app preview pop-up (logged as viewed). Sent as
      // a plain download-type so the browser never renders it by itself —
      // the app decides how to show it (pdf.js, a table, an <img> ...).
      const fileId = params.get("file") ?? "";
      if (!UUID.test(fileId)) return json({ error: "File not found." }, 404);
      const found = await db("rpc/location_lockbox_file_download", { method: "POST", body: JSON.stringify({ p_file: fileId, p_view: true }) });
      if (!found.ok) return found.res;
      const path = String(found.data?.path ?? "");
      if (!path) return json({ error: "File not found." }, 404);
      const obj = await fetch(`${env.supabaseUrl}/storage/v1/object/authenticated/${BUCKET}/${encodePath(path)}`, { headers: svc });
      if (!obj.ok || !obj.body) return json({ error: `Couldn't open the file (${obj.status}).` }, 502);
      return new Response(obj.body, {
        status: 200,
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Disposition": "attachment",
          "X-Content-Type-Options": "nosniff",
          "Content-Security-Policy": "sandbox",
          "Cache-Control": "no-store",
        },
      });
    }

    if (action === "url") {
      const fileId = params.get("file") ?? "";
      if (!UUID.test(fileId)) return json({ error: "File not found." }, 404);
      const found = await db("rpc/location_lockbox_file_download", { method: "POST", body: JSON.stringify({ p_file: fileId, p_view: false }) });
      if (!found.ok) return found.res;
      const path = String(found.data?.path ?? "");
      const name = String(found.data?.name ?? "file");
      if (!path) return json({ error: "File not found." }, 404);
      const signed = await fetch(`${env.supabaseUrl}/storage/v1/object/sign/${BUCKET}/${encodePath(path)}`, {
        method: "POST",
        headers: { ...svc, "Content-Type": "application/json" },
        body: JSON.stringify({ expiresIn: 120 }),
      });
      if (!signed.ok) return json({ error: `Couldn't open the file (${signed.status}).` }, 502);
      const { signedURL } = (await signed.json()) as { signedURL: string };
      return json({ url: `${env.supabaseUrl}/storage/v1${signedURL}&download=${encodeURIComponent(name)}` });
    }

    if (action === "remove") {
      const fileId = params.get("file") ?? "";
      if (!UUID.test(fileId)) return json({ error: "File not found." }, 404);
      const removed = await db(`location_lockbox_files?id=eq.${fileId}&select=storage_path`, {
        method: "DELETE",
        headers: { Prefer: "return=representation" },
      });
      if (!removed.ok) return removed.res;
      const path = Array.isArray(removed.data) ? removed.data[0]?.storage_path : null;
      if (!path) return json({ error: LOCKED }, 403);
      const del = await fetch(`${env.supabaseUrl}/storage/v1/object/${BUCKET}`, {
        method: "DELETE",
        headers: { ...svc, "Content-Type": "application/json" },
        body: JSON.stringify({ prefixes: [path] }),
      });
      if (!del.ok) console.error("lockbox-files: the row is gone but the stored file wasn't deleted:", path, del.status);
      return json({ ok: true });
    }

    return json({ error: "Unknown action." }, 400);
  } catch (err) {
    console.error("lockbox-files failed:", err);
    return json({ error: err instanceof Error ? err.message : "Request failed" }, 502);
  }
}
