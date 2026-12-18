/**
 * "Company signs first" for custom forms (migration 0536, 2026-12-18): HR
 * starts a copy of a two-party form for one person (e.g. Offer of
 * Employment — Erick …), the company signer (Justin Lee) signs it first from
 * /complete-form/<id>, and then the person signs their own part from a
 * no-login link /sign-form/<id>?t=<token>, which completes it. A form the
 * person doesn't sign (e.g. a company-only letter that only prints their
 * name) is complete as soon as the company has signed.
 *
 * See CustomFormsPanel ("Sign first"), saveCompanyPart
 * (customFormCompletion.ts), SignCustomFormPage and the server bridge's
 * `?sign=` branch (customFormsBridge.ts).
 */
import { ELEMENT_REGISTRY } from "@/lib/formElements";
import { inSigningOrder, isSignerSectionComplete, signerSectionName, splitSignerSections } from "@/lib/customFormSections";
import { companyFields, type CustomForm, type CustomFormResponseValue, type CustomFormSubmission } from "@/lib/supabase/customForms";

/** The person's own fields (not "Filled in by: Company"), shown and answerable. */
function personAnswerFields(form: Pick<CustomForm, "fields">) {
  return form.fields.filter((f) => f.fillBy !== "company" && !f.hidden && ELEMENT_REGISTRY[f.type]?.kind !== "structural");
}

/** The person has something to do on this form — a signature, or any required answer. */
export function personStepNeeded(form: Pick<CustomForm, "fields">): boolean {
  return personAnswerFields(form).some((f) => f.type === "signature" || f.required);
}

/** The person's preset answers (e.g. their printed name) — saved when the company starts the form. Never files/signatures. */
export function personPresetAnswers(form: Pick<CustomForm, "fields">): Record<string, CustomFormResponseValue> {
  return Object.fromEntries(
    form.fields
      .filter((f) => f.fillBy !== "company" && !ELEMENT_REGISTRY[f.type]?.isFileField && ELEMENT_REGISTRY[f.type]?.kind !== "structural")
      .filter((f) => f.defaultValue !== undefined && f.defaultValue !== null && f.defaultValue !== "")
      .map((f) => [f.id, f.defaultValue as CustomFormResponseValue])
  );
}

/** Every company part is signed. */
export function companyPartSigned(form: Pick<CustomForm, "fields">, responses: Record<string, unknown>): boolean {
  return splitSignerSections(companyFields(form)).every((s) => isSignerSectionComplete(s, responses));
}

/** The person still has to sign from their link. */
export function awaitingPerson(submission: Pick<CustomFormSubmission, "personToken" | "personSignedAt" | "completedAt">): boolean {
  return !!submission.personToken && !submission.personSignedAt && !submission.completedAt;
}

export type SubmissionStage = "company" | "person" | "complete";

/**
 * Where a submission is: waiting on the company's signature(s), on the
 * person (company signed first, the person's link is next), or complete.
 * A form with no company part is complete once submitted.
 */
export function submissionStage(
  form: Pick<CustomForm, "fields"> | undefined,
  submission: Pick<CustomFormSubmission, "responses" | "completedAt" | "personToken" | "personSignedAt">
): SubmissionStage {
  if (submission.completedAt || !form || companyFields(form).length === 0) return "complete";
  if (awaitingPerson(submission) && companyPartSigned(form, submission.responses)) return "person";
  return "company";
}

/** Who signs for the company, in signing order (e.g. ["Justin Lee"]) — ["the company"] for one unnamed part. */
export function companySignerLabel(form: Pick<CustomForm, "fields">): string {
  const sections = splitSignerSections(companyFields(form));
  if (!sections.length) return "the company";
  if (sections.length === 1 && !sections[0].heading?.config?.signer?.name) return "the company";
  return inSigningOrder(sections).map(signerSectionName).join(", then ");
}

/** A secret for the person's no-login link — 24 random bytes, URL-safe. */
export function newPersonToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The person's link, relative — prefix getAppUrl(). */
export function personSignPath(submission: Pick<CustomFormSubmission, "id" | "personToken">): string | null {
  return submission.personToken ? `/sign-form/${submission.id}?t=${encodeURIComponent(submission.personToken)}` : null;
}
