import { describe, expect, it } from "vitest";
import { normalizeSignatureName, signatureNameMatches } from "./signatureName";

describe("signature name", () => {
  it("ignores case, accents, extra spaces and punctuation", () => {
    expect(normalizeSignatureName("  José  M. Pérez ")).toBe("jose m perez");
    expect(signatureNameMatches("erick alejandro chavarria padilla", "Erick Alejandro Chavarria Padilla")).toBe(true);
    expect(signatureNameMatches("Erick  Alejandro Chavarría Padilla.", "Erick Alejandro Chavarria Padilla")).toBe(true);
  });

  it("needs the whole printed name", () => {
    expect(signatureNameMatches("Erick", "Erick Alejandro Chavarria Padilla")).toBe(false);
    expect(signatureNameMatches("Justin Lee", "Erick Alejandro Chavarria Padilla")).toBe(false);
    expect(signatureNameMatches("", "Erick Alejandro Chavarria Padilla")).toBe(false);
  });

  it("anything goes when nothing is printed", () => {
    expect(signatureNameMatches("Anyone", "")).toBe(true);
    expect(signatureNameMatches("Anyone", undefined)).toBe(true);
    expect(signatureNameMatches("Anyone", "   ")).toBe(true);
  });
});

import { printedNameFields, printedNameText, signatureOverNameCaption } from "./signatureName";
import type { CustomFormField } from "@/lib/formElements/types";

const fld = (id: string, type: string, label: string, over: Partial<CustomFormField> = {}) =>
  ({ id, name: id, type, label, required: false, hidden: false, readonly: false, config: {}, ...over }) as CustomFormField;

describe("signature over printed name", () => {
  // The Offer of Employment's layout: company block (hidden preset name), then the person's block.
  const offer = [
    fld("letter", "paragraph", ""),
    fld("co_head", "heading", ""),
    fld("co_sig", "signature", "Signature", { fillBy: "company" }),
    fld("co_date", "datePicker", "Date", { fillBy: "company" }),
    fld("co_start", "datePicker", "Starting Date", { fillBy: "company" }),
    fld("co_name", "shortText", "Name", { fillBy: "company", hidden: true, defaultValue: "Justin Gho Lee" }),
    fld("emp_head", "heading", ""),
    fld("emp_sig", "signature", "Signature"),
    fld("emp_date", "datePicker", "Date"),
    fld("emp_name", "shortText", "Name", { defaultValue: "Erick" }),
  ];

  it("pairs each signature with the name in its own block", () => {
    const map = printedNameFields(offer);
    expect(map.get("co_sig")?.id).toBe("co_name");
    expect(map.get("emp_sig")?.id).toBe("emp_name");
  });

  it("never reaches past a heading into another signer's block", () => {
    const fields = [fld("a_sig", "signature", "Signature"), fld("b_head", "heading", ""), fld("b_name", "shortText", "Name")];
    expect(printedNameFields(fields).get("a_sig")).toBeUndefined();
  });

  it("uses a signature's chosen name field first", () => {
    const fields = [fld("sig", "signature", "Signature", { config: { nameField: "legal" } }), fld("nick", "shortText", "Name"), fld("legal", "shortText", "Legal name")];
    expect(printedNameFields(fields).get("sig")?.id).toBe("legal");
  });

  it("prints the answer, else the preset, and full names joined", () => {
    expect(printedNameText(offer[5], undefined)).toBe("Justin Gho Lee");
    expect(printedNameText(offer[9], "  Erick Alejandro  ")).toBe("Erick Alejandro");
    expect(printedNameText(fld("n", "fullName", "Full Name"), { first: "Test", last: "Person" })).toBe("Test Person");
    expect(printedNameText(fld("n", "shortText", "Name"), null)).toBe("");
  });

  it("captions the line", () => {
    expect(signatureOverNameCaption("Signature")).toBe("Signature over Printed Name");
    expect(signatureOverNameCaption("")).toBe("Signature over Printed Name");
    expect(signatureOverNameCaption("Employee Signature")).toBe("Employee Signature over Printed Name");
  });
});
