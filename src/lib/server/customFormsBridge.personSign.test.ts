import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./jotformBridge", () => ({
  getGoogleAccessToken: async () => "token",
  uploadFileToStorage: async (_bucket: string, _token: string, path: string) => `https://storage.test/${path}`,
}));
vi.mock("./discordNotify", () => ({ postDiscordSubmissionNotice: vi.fn(), postDiscordTestMessage: vi.fn() }));
vi.mock("./notificationLogServer", () => ({ bellForNonHrRecipients: vi.fn(), routedRecipientsServer: vi.fn(async () => []) }));

import { companySignersPending, handleCustomFormsRequest } from "./customFormsBridge";

const ENV = {
  VITE_SUPABASE_URL: "https://db.test",
  SUPABASE_SERVICE_KEY: "key",
  VITE_FIREBASE_PROJECT_ID: "p",
  FIREBASE_SERVICE_ACCOUNT_EMAIL: "sa@test",
  FIREBASE_SERVICE_ACCOUNT_PRIVATE_KEY: "pk",
  VITE_FIREBASE_STORAGE_BUCKET: "bucket",
};
const field = (id: string, type: string, label: string, over: Record<string, unknown> = {}) => ({ id, name: id, type, label, required: true, config: {}, ...over });
const FORM = {
  id: "form-1", company_id: "c1", title: "Offer of Employment — Erick", description: null, notify_firebase_uids: [], document_template: null, drive_upload_enabled: false, discord_webhook_url: null,
  fields: [
    field("letter", "paragraph", ""),
    field("emp_sig", "signature", "Signature"),
    field("emp_date", "datePicker", "Date"),
    field("emp_name", "shortText", "Name", { defaultValue: "Erick" }),
    field("co_head", "heading", "", { fillBy: "company", required: false, config: { text: "SIGNED FOR US APPLIANCE REPAIR", signer: { name: "Justin Lee" } } }),
    field("co_sig", "signature", "Signature", { fillBy: "company" }),
    field("co_date", "datePicker", "Date", { fillBy: "company" }),
    field("co_name", "shortText", "Name", { fillBy: "company", required: false, hidden: true }),
  ],
};
const SUB_ID = "11111111-2222-3333-4444-555555555555";
const TOKEN = "abcdefghijklmnopqrstuvwxyz012345";
const JUSTIN_SIG = { url: "https://storage.test/justin.png", path: "x", fileName: "s.png", mimeType: "image/png", size: 5 };

let sub: Record<string, any>;
let patches: Array<{ url: string; body: any }>;
beforeEach(() => {
  sub = {
    id: SUB_ID, company_id: "c1", form_id: "form-1", form_title: FORM.title, submitter_name: "Erick",
    responses: { emp_name: "Erick", co_sig: JUSTIN_SIG, co_date: "2026-12-18" }, person_token: TOKEN, person_signed_at: null, completed_at: null,
  };
  patches = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/rest/v1/hr_custom_forms?")) return new Response(JSON.stringify([FORM]));
    if (u.includes("/rest/v1/hr_custom_form_submissions") && init?.method === "PATCH") {
      const body = JSON.parse(String(init.body));
      patches.push({ url: u, body });
      // The database only matches while it's still unsigned with this token.
      if (sub.person_signed_at || !u.includes(`person_token=eq.${TOKEN}`)) return new Response("[]");
      sub = { ...sub, ...body };
      return new Response(JSON.stringify([sub]));
    }
    if (u.includes("/rest/v1/hr_custom_form_submissions?")) return new Response(JSON.stringify(u.includes(`id=eq.${SUB_ID}`) ? [sub] : []));
    return new Response("[]");
  });
});
afterEach(() => vi.unstubAllGlobals());

const url = (t = TOKEN, id = SUB_ID) => `https://app.test/api/custom-forms?sign=${id}&t=${t}`;
const sign = async (responses: Record<string, unknown>, withSignature = true, t = TOKEN) => {
  const fd = new FormData();
  fd.append("responses", JSON.stringify(responses));
  fd.append("submitterName", "Erick");
  if (withSignature) fd.append("file_emp_sig", new File([new Uint8Array([1, 2, 3])], "sig.png", { type: "image/png" }));
  return handleCustomFormsRequest(new Request(url(t), { method: "POST", body: fd }), ENV);
};

describe("person's link for a form the company signed first", () => {
  it("refuses a wrong or missing token, and an unknown submission", async () => {
    expect((await handleCustomFormsRequest(new Request(url("x".repeat(32))), ENV)).status).toBe(404);
    expect((await handleCustomFormsRequest(new Request(url("")), ENV)).status).toBe(404);
    expect((await handleCustomFormsRequest(new Request(url(TOKEN, "99999999-2222-3333-4444-555555555555")), ENV)).status).toBe(404);
    sub.person_token = null;
    expect((await handleCustomFormsRequest(new Request(url()), ENV)).status).toBe(404);
  });

  it("shows the document with the company's signature once the company has signed", async () => {
    const res = await handleCustomFormsRequest(new Request(url()), ENV);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.waitingOn).toEqual([]);
    expect(body.signed).toBe(false);
    expect(body.responses.co_sig).toEqual(JUSTIN_SIG);
    expect(body.personName).toBe("Erick");
  });

  it("waits for the company to sign first", async () => {
    sub.responses = { emp_name: "Erick" };
    const body = await (await handleCustomFormsRequest(new Request(url()), ENV)).json();
    expect(body.waitingOn).toEqual(["Justin Lee"]);
    const res = await sign({ emp_date: "2026-12-18", emp_name: "Erick" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/waiting for Justin Lee/);
    expect(patches).toHaveLength(0);
  });

  it("saves only the person's part, keeps the company's signature, and completes it", async () => {
    const res = await sign({ emp_date: "2026-12-18", emp_name: "Erick", co_sig: "forged", co_date: "1999-01-01" });
    expect(res.status).toBe(200);
    expect(patches).toHaveLength(1);
    const saved = patches[0].body;
    expect(saved.responses.co_sig).toEqual(JUSTIN_SIG);
    expect(saved.responses.co_date).toBe("2026-12-18");
    expect(saved.responses.emp_sig.url).toMatch(/^https:\/\/storage\.test\/companies\/c1\/custom-forms\/form-1\/11111111-2222-3333-4444-555555555555\//);
    expect(saved.responses.emp_date).toBe("2026-12-18");
    expect(saved.person_signed_at).toBeTruthy();
    expect(saved.completed_at).toBe(saved.person_signed_at);
    expect(patches[0].url).toContain("person_signed_at=is.null");
  });

  it("needs the person's signature", async () => {
    const res = await sign({ emp_date: "2026-12-18", emp_name: "Erick" }, false);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Signature/);
    expect(patches).toHaveLength(0);
  });

  it("can't be signed twice", async () => {
    expect((await sign({ emp_date: "2026-12-18", emp_name: "Erick" })).status).toBe(200);
    const again = await sign({ emp_date: "2026-12-19", emp_name: "Someone else" });
    expect(again.status).toBe(409);
    expect(sub.responses.emp_date).toBe("2026-12-18");
    const page = await (await handleCustomFormsRequest(new Request(url()), ENV)).json();
    expect(page.signed).toBe(true);
  });
});

describe("companySignersPending", () => {
  it("lists each company signer whose part isn't signed, in order", () => {
    const twoSigners = [
      field("hr_head", "heading", "", { fillBy: "company", required: false, config: { text: "HUMAN RESOURCES" } }),
      field("hr_sig", "signature", "Signature", { fillBy: "company" }),
      field("ceo_head", "heading", "", { fillBy: "company", required: false, config: { text: "CEO", signer: { name: "Justin Lee" } } }),
      field("ceo_sig", "signature", "Signature", { fillBy: "company" }),
    ] as never[];
    expect(companySignersPending(twoSigners, {})).toEqual(["HUMAN RESOURCES", "Justin Lee"]);
    expect(companySignersPending(twoSigners, { hr_sig: JUSTIN_SIG })).toEqual(["Justin Lee"]);
    expect(companySignersPending(twoSigners, { hr_sig: JUSTIN_SIG, ceo_sig: JUSTIN_SIG })).toEqual([]);
  });
});
