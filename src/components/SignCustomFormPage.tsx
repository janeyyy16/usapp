/**
 * The person's no-login signing page for a custom form the company signed
 * first — /sign-form/$submissionId?t=<token> (migration 0536). HR started
 * the form for this person ("Sign first" in Custom Forms), the company
 * signer (e.g. Justin Lee) signed it, and now the person reads the whole
 * document — with the company's signature already on it — and signs their
 * own part, which completes it.
 *
 * Same no-session setup as ApplyFormPage: talks only to /api/custom-forms
 * (`?sign=` — src/lib/server/customFormsBridge.ts handlePersonSign), which
 * checks the token, opens only after the company has signed, and saves
 * only this person's fields.
 */
import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import logo from "@/assets/Admin Hub Solutions Logo no Text.png";
import { ELEMENT_REGISTRY, type CustomFormField } from "@/lib/formElements";
import { CustomFormRenderer, type CustomFormRendererValue } from "@/components/CustomFormRenderer";
import { uploadSubmissionToDriveIfConfigured } from "@/lib/documentTemplates/driveUpload";
import type { DocumentTemplate } from "@/lib/documentTemplates/types";
import type { CustomFormResponseValue } from "@/lib/supabase/customForms";
import { hasOwnLetterhead } from "@/lib/documentTemplates/generate";
import usihsLogo from "@/assets/us-in-home-services-logo.png";

interface SignableForm {
  id: string;
  title: string;
  description: string | null;
  fields: CustomFormField[];
  documentTemplate: DocumentTemplate | null;
  driveUploadEnabled: boolean;
  responses: Record<string, CustomFormResponseValue>;
  personName: string | null;
  /** Company signers still to sign — the page waits until this is empty. */
  waitingOn: string[];
  signed: boolean;
}

export function SignCustomFormPage({ submissionId, token }: { submissionId: string; token: string }) {
  const [form, setForm] = useState<SignableForm | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const api = `/api/custom-forms?sign=${encodeURIComponent(submissionId)}&t=${encodeURIComponent(token)}`;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(api);
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || "Failed to load the document.");
        if (!cancelled) setForm(body as SignableForm);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : "Failed to load the document.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [api]);

  const handleSubmit = async (values: Record<string, CustomFormRendererValue>, submitterName: string | null) => {
    if (!form) return;
    const fd = new FormData();
    const plain: Record<string, unknown> = {};
    for (const field of form.fields) {
      if (field.fillBy === "company") continue;
      const v = values[field.id];
      if (ELEMENT_REGISTRY[field.type]?.isFileField) {
        if (v instanceof File) fd.append(`file_${field.id}`, v);
      } else if (v !== undefined) {
        plain[field.id] = v;
      }
    }
    fd.append("responses", JSON.stringify(plain));
    fd.append("submitterName", submitterName ?? form.personName ?? "");
    const res = await fetch(api, { method: "POST", body: fd });
    const body = (await res.json().catch(() => ({}))) as { error?: string; responses?: Record<string, CustomFormResponseValue> };
    if (!res.ok) throw new Error(body.error || "Failed to sign.");
    setSubmitted(true);
    // Best-effort, like the public form: the finished document to Google Drive when the form files there.
    if (body.responses) void uploadSubmissionToDriveIfConfigured(form.documentTemplate, form, { id: submissionId, responses: body.responses, submittedAt: new Date().toISOString() });
  };

  const asLetter = !!form && hasOwnLetterhead(form.fields);

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-background">
      <div className={`w-full ${asLetter ? "max-w-4xl" : "max-w-2xl"}`}>
        <div className="flex justify-center mb-4">
          <img src={logo} alt="Admin Hub Solutions" className="h-10 w-auto opacity-80" />
        </div>

        {loading ? (
          <div className="panel p-8 text-center text-sm text-muted-foreground flex items-center justify-center gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading document…
          </div>
        ) : error || !form ? (
          <div className="panel p-6 text-sm text-red-300 text-center">{error ?? "This signing link isn't valid."}</div>
        ) : submitted || form.signed ? (
          <div className="panel p-8 text-center">
            <p className="text-base font-semibold">{submitted ? "✅ Signed — thank you!" : "This document is already signed."}</p>
            {submitted && <p className="text-xs text-muted-foreground mt-1">Everyone has signed. HR has the finished document.</p>}
          </div>
        ) : form.waitingOn.length ? (
          <div className="panel p-6 text-center">
            <p className="text-sm font-semibold mb-1">{form.title}</p>
            <p className="text-sm text-muted-foreground">Not ready for you yet — waiting for {form.waitingOn.join(", ")} to sign first. Open this link again once they have.</p>
          </div>
        ) : (
          <div className="panel p-5">
            {!asLetter && <img src={usihsLogo} alt="US In Home Services" className="h-16 w-16 mx-auto mb-3" />}
            <h1 className="text-lg font-bold mb-1">{form.title}</h1>
            <p className="text-sm text-muted-foreground mb-4">Read the document — the company has already signed it. Then sign your part at the bottom.</p>
            <CustomFormRenderer
              fields={form.fields}
              initialValues={form.responses}
              showCompanyPart
              onSubmit={handleSubmit}
              paper={asLetter ? {} : undefined}
            />
          </div>
        )}
      </div>
    </div>
  );
}
