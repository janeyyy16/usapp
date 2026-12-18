import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/client", () => ({ supabase: {} }));

import {
  awaitingPerson, companyPartSigned, companySignerLabel, newPersonToken, personPresetAnswers, personSignPath, personStepNeeded, submissionStage,
} from "./customFormCompanyFirst";
import type { CustomFormField } from "@/lib/formElements";
import type { CustomFormResponseValue } from "@/lib/supabase/customForms";

const field = (id: string, type: string, label: string, over: Partial<CustomFormField> = {}): CustomFormField =>
  ({ id, type, name: id, label, required: false, hidden: false, readonly: false, config: {}, validation: {}, ...over }) as CustomFormField;

// Offer of Employment: the person signs; Justin Lee signs the company part.
const offer = {
  fields: [
    field("letter", "paragraph", ""),
    field("emp_sig", "signature", "Signature", { required: true }),
    field("emp_date", "datePicker", "Date", { required: true }),
    field("emp_name", "shortText", "Name", { required: true, defaultValue: "Erick Alejandro Chavarria Padilla" }),
    field("co_head", "heading", "", { fillBy: "company", config: { text: "SIGNED FOR US APPLIANCE REPAIR", signer: { profileIds: ["p-justin"], name: "Justin Lee" } } }),
    field("co_sig", "signature", "Signature", { fillBy: "company", required: true }),
    field("co_date", "datePicker", "Date", { fillBy: "company", required: true }),
    field("co_name", "shortText", "Name", { fillBy: "company", hidden: true, defaultValue: "Justin Gho Lee" }),
  ],
};
// TN letter: only the person's (optional) printed name — nothing for them to sign.
const tnLetter = {
  fields: [
    field("letter", "paragraph", ""),
    field("emp_name", "shortText", "Name", { defaultValue: "Erick Alejandro Chavarria Padilla" }),
    field("co_head", "heading", "", { fillBy: "company", config: { text: "SIGNED FOR US APPLIANCE REPAIR", signer: { profileIds: ["p-justin"], name: "Justin Lee" } } }),
    field("co_sig", "signature", "Signature", { fillBy: "company", required: true }),
    field("co_date", "datePicker", "Date", { fillBy: "company", required: true }),
  ],
};
const sig = { url: "https://storage.test/sig.png", path: "p", fileName: "s.png", mimeType: "image/png", size: 10 };

describe("company signs first", () => {
  it("knows whether the person has anything to sign", () => {
    expect(personStepNeeded(offer)).toBe(true);
    expect(personStepNeeded(tnLetter)).toBe(false);
  });

  it("saves the person's preset answers, never the company's or a signature", () => {
    expect(personPresetAnswers(offer)).toEqual({ emp_name: "Erick Alejandro Chavarria Padilla" });
    expect(personPresetAnswers(tnLetter)).toEqual({ emp_name: "Erick Alejandro Chavarria Padilla" });
  });

  it("names who signs for the company", () => {
    expect(companySignerLabel(offer)).toBe("Justin Lee");
    expect(companySignerLabel({ fields: [field("s", "signature", "Signature", { fillBy: "company", required: true })] })).toBe("the company");
  });

  it("moves from the company, to the person, to complete", () => {
    const base = { responses: { emp_name: "Erick" } as Record<string, CustomFormResponseValue>, completedAt: null, personToken: "tok", personSignedAt: null };
    expect(submissionStage(offer, base)).toBe("company");
    expect(companyPartSigned(offer, base.responses)).toBe(false);

    const companySigned = { ...base, responses: { ...base.responses, co_sig: sig, co_date: "2026-12-18" } };
    expect(companyPartSigned(offer, companySigned.responses)).toBe(true);
    expect(submissionStage(offer, companySigned)).toBe("person");
    expect(awaitingPerson(companySigned)).toBe(true);

    const done = { ...companySigned, personSignedAt: "2026-12-18T15:00:00Z", completedAt: "2026-12-18T15:00:00Z" };
    expect(submissionStage(offer, done)).toBe("complete");
    expect(awaitingPerson(done)).toBe(false);
  });

  it("an ordinary submission (person first) is never waiting on the person", () => {
    const sub = { responses: { emp_sig: sig, co_sig: sig, co_date: "2026-12-18" } as Record<string, CustomFormResponseValue>, completedAt: null, personToken: null, personSignedAt: null };
    expect(awaitingPerson(sub)).toBe(false);
    expect(submissionStage(offer, sub)).toBe("company");
    expect(submissionStage(undefined, sub)).toBe("complete");
  });

  it("makes long URL-safe link secrets, different every time", () => {
    const a = newPersonToken();
    const b = newPersonToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{32}$/);
    expect(a).not.toBe(b);
    expect(personSignPath({ id: "sub-1", personToken: a })).toBe(`/sign-form/sub-1?t=${a}`);
    expect(personSignPath({ id: "sub-1", personToken: null })).toBeNull();
  });
});
