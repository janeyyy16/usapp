import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleLockboxFilesRequest } from "./lockboxFilesBridge";

const ENV = { VITE_SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_KEY: "service-key", VITE_SUPABASE_ANON_KEY: "anon-key" };
const CO = "11111111-1111-4111-8111-111111111111";
const LB = "22222222-2222-4222-8222-222222222222";
const FILE = "33333333-3333-4333-8333-333333333333";
const LOCKED = "This lock box is locked — enter its code first.";

type Call = { url: string; method: string; headers: Record<string, string>; body: any };
function mockFetch(handler: (c: Call) => Response) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const body = init.body instanceof Uint8Array ? init.body : typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    const c = { url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body };
    calls.push(c);
    return handler(c);
  });
  return calls;
}
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const req = (query: string, init: RequestInit = {}) =>
  new Request(`https://app.test/api/lockbox-files?${query}`, { method: "POST", headers: { Authorization: "Bearer user-jwt", ...(init.headers as any) }, body: init.body ?? "{}" });

// The test runner sets the build-time server settings as globals, which the
// bridge prefers; blank them so only the fake values above are used.
beforeEach(() => {
  vi.stubGlobal("__SUPABASE_URL__", "");
  vi.stubGlobal("__SUPABASE_SERVICE_KEY__", "");
});
afterEach(() => vi.unstubAllGlobals());

describe("lockbox-files bridge", () => {
  it("refuses without a sign-in and touches nothing", async () => {
    const calls = mockFetch(() => json({}));
    const res = await handleLockboxFilesRequest(new Request("https://app.test/api/lockbox-files?action=view&file=" + FILE, { method: "POST" }), ENV);
    expect(res.status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("upload: asks the database as the person, stores in that lock box's folder, saves the row as the person", async () => {
    const calls = mockFetch((c) => {
      if (c.url.endsWith("/rest/v1/rpc/location_lockbox_file_folder")) return json(`${CO}/${LB}/`);
      if (c.url.includes("/storage/v1/object/lockbox-files/")) return json({ Key: "x" });
      if (c.url.includes("/rest/v1/location_lockbox_files")) return json([{ id: FILE, lockbox_id: LB, file_name: c.body.file_name, size_bytes: c.body.size_bytes }], 201);
      return json({ message: "unexpected" }, 500);
    });
    const res = await handleLockboxFilesRequest(req(`action=upload&lockbox=${LB}&name=${encodeURIComponent("Lease 2026.pdf")}`, { body: new Uint8Array([1, 2, 3]), headers: { "Content-Type": "application/pdf" } }), ENV);
    expect(res.status).toBe(200);
    expect((await res.json()).file).toMatchObject({ id: FILE, file_name: "Lease 2026.pdf", size_bytes: 3 });
    const [rpc, put, insert] = calls;
    expect(rpc.headers).toMatchObject({ apikey: "anon-key", Authorization: "Bearer user-jwt" });
    expect(rpc.body).toEqual({ p_lockbox: LB });
    expect(put.headers).toMatchObject({ Authorization: "Bearer service-key", "Content-Type": "application/pdf", "x-upsert": "false" });
    expect(put.url).toMatch(new RegExp(`/storage/v1/object/lockbox-files/${CO}/${LB}/[0-9a-f-]{36}-Lease_2026\\.pdf$`));
    expect(insert.headers).toMatchObject({ Authorization: "Bearer user-jwt", Prefer: "return=representation" });
    expect(put.url.endsWith(insert.body.storage_path)).toBe(true);
  });

  it("upload: a locked lock box stores nothing", async () => {
    const calls = mockFetch(() => json({ code: "42501", message: LOCKED }, 403));
    const res = await handleLockboxFilesRequest(req(`action=upload&lockbox=${LB}&name=a.pdf`, { body: new Uint8Array([1]) }), ENV);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(LOCKED);
    expect(calls).toHaveLength(1);
  });

  it("upload: a folder that isn't this lock box's is refused", async () => {
    const calls = mockFetch(() => json(`${CO}/44444444-4444-4444-8444-444444444444/`));
    const res = await handleLockboxFilesRequest(req(`action=upload&lockbox=${LB}&name=a.pdf`, { body: new Uint8Array([1]) }), ENV);
    expect(res.status).toBe(403);
    expect(calls).toHaveLength(1);
  });

  it("upload: if the row can't be saved, the stored file is deleted again", async () => {
    const calls = mockFetch((c) => {
      if (c.url.endsWith("/rpc/location_lockbox_file_folder")) return json(`${CO}/${LB}/`);
      if (c.url.includes("/rest/v1/location_lockbox_files")) return json({ code: "42501", message: "new row violates row-level security policy" }, 403);
      return json({});
    });
    const res = await handleLockboxFilesRequest(req(`action=upload&lockbox=${LB}&name=a.pdf`, { body: new Uint8Array([1]) }), ENV);
    expect(res.status).toBe(403);
    expect((await res.json()).error).toBe(LOCKED);
    const del = calls.find((c) => c.method === "DELETE");
    expect(del?.body.prefixes[0]).toBe(calls[1].url.split("/lockbox-files/")[1]);
  });

  it("upload: too big or empty", async () => {
    mockFetch((c) => (c.url.endsWith("/rpc/location_lockbox_file_folder") ? json(`${CO}/${LB}/`) : json({})));
    expect((await handleLockboxFilesRequest(req(`action=upload&lockbox=${LB}&name=a.pdf`, { body: new Uint8Array(25 * 1024 * 1024) }), ENV)).status).toBe(413);
    expect((await handleLockboxFilesRequest(req(`action=upload&lockbox=${LB}&name=a.pdf`, { body: new Uint8Array(0) }), ENV)).status).toBe(400);
  });

  it("view: logged as a view, streamed as a plain download type the browser won't render", async () => {
    const calls = mockFetch((c) => {
      if (c.url.endsWith("/rpc/location_lockbox_file_download")) return json({ path: `${CO}/${LB}/x-a.pdf`, name: "a.pdf", type: "application/pdf" });
      if (c.url.includes(`/storage/v1/object/authenticated/lockbox-files/${CO}/${LB}/x-a.pdf`)) return new Response(new Uint8Array([7, 8, 9]));
      return json({}, 500);
    });
    const res = await handleLockboxFilesRequest(req(`action=view&file=${FILE}`), ENV);
    expect(res.status).toBe(200);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([7, 8, 9]));
    expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(res.headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(calls[0].body).toEqual({ p_file: FILE, p_view: true });
    expect(calls[0].headers.Authorization).toBe("Bearer user-jwt");
    expect(calls[1].headers.Authorization).toBe("Bearer service-key");
  });

  it("view / url: locked → refused before Storage", async () => {
    const calls = mockFetch(() => json({ code: "42501", message: LOCKED }, 403));
    expect((await handleLockboxFilesRequest(req(`action=view&file=${FILE}`), ENV)).status).toBe(403);
    expect((await handleLockboxFilesRequest(req(`action=url&file=${FILE}`), ENV)).status).toBe(403);
    expect(calls.every((c) => c.url.includes("/rest/v1/"))).toBe(true);
  });

  it("url: logged as a download, a 2-minute link that downloads under the file's name", async () => {
    const calls = mockFetch((c) => {
      if (c.url.endsWith("/rpc/location_lockbox_file_download")) return json({ path: `${CO}/${LB}/x-a.pdf`, name: "Lease 2026.pdf" });
      if (c.url.includes("/storage/v1/object/sign/lockbox-files/")) return json({ signedURL: "/object/sign/lockbox-files/x?token=t" });
      return json({}, 500);
    });
    const res = await handleLockboxFilesRequest(req(`action=url&file=${FILE}`), ENV);
    expect((await res.json()).url).toBe("https://db.test/storage/v1/object/sign/lockbox-files/x?token=t&download=Lease%202026.pdf");
    expect(calls[0].body).toEqual({ p_file: FILE, p_view: false });
    expect(calls[1].body).toEqual({ expiresIn: 120 });
  });

  it("remove: the database deletes the row as the person first; nothing deleted → Storage untouched", async () => {
    let rows: unknown[] = [];
    const calls = mockFetch((c) => (c.url.includes("/rest/v1/location_lockbox_files") ? json(rows) : json({})));
    expect((await handleLockboxFilesRequest(req(`action=remove&file=${FILE}`), ENV)).status).toBe(403);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: "DELETE", headers: { Authorization: "Bearer user-jwt" } });
    rows = [{ storage_path: `${CO}/${LB}/x-a.pdf` }];
    expect((await handleLockboxFilesRequest(req(`action=remove&file=${FILE}`), ENV)).status).toBe(200);
    expect(calls[2]).toMatchObject({ method: "DELETE", body: { prefixes: [`${CO}/${LB}/x-a.pdf`] }, headers: { Authorization: "Bearer service-key" } });
  });

  it("rejects ids that aren't ids", async () => {
    const calls = mockFetch(() => json({}));
    expect((await handleLockboxFilesRequest(req("action=view&file=../../x"), ENV)).status).toBe(404);
    expect((await handleLockboxFilesRequest(req("action=upload&lockbox=abc&name=a"), ENV)).status).toBe(400);
    expect(calls).toHaveLength(0);
  });
});
