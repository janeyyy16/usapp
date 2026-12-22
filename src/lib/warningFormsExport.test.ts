import { describe, expect, it } from "vitest";
import type { SignableDocument } from "./supabase/signableDocuments";
import { dateOnly, warningFormsSheets, warningReasonLabels, warningSigners } from "./warningFormsExport";

const reasons = { absence: false, tardiness: false, inappropriateBehavior: false, insubordination: false, policyViolation: false, equipmentDamage: false, other: false, otherText: "" };

function doc(over: Partial<SignableDocument> & { data?: Record<string, unknown> }): SignableDocument {
  const { data, ...rest } = over;
  return {
    id: Math.random().toString(36).slice(2),
    companyId: "c",
    documentType: "warning_form",
    formData: { employeeId: "p1", employeeName: "Ann Lee", role: "Technician", branch: "Atlanta", warningDate: "2026-11-02", level: "1st", reasons, description: "", correctiveActions: "", previousWarnings: [], recipientSlot: "employee", recipientName: "Ann Lee", warningCategory: "", ...data },
    signatures: {},
    status: "confirmed",
    recipientId: "p1",
    recipientName: null,
    recipientSlot: "employee",
    pdfUrl: null,
    agentNoteId: null,
    createdBy: "hr",
    createdByName: "HR Person",
    createdAt: "2026-11-02T15:00:00Z",
    signedAt: null,
    confirmedAt: null,
    cancelledAt: null,
    ...rest,
  };
}

describe("warningFormsSheets", () => {
  const docs = [
    doc({ data: { warningDate: "2026-12-01", level: "2nd", reasons: { ...reasons, tardiness: true, other: true, otherText: "Late reports" } }, status: "pending_signature", recipientSlot: "senior_manager", createdAt: "2026-12-01T15:00:00Z" }),
    doc({}),
    doc({ data: { warningDate: "2026-11-20", level: "2nd" }, status: "cancelled", createdAt: "2026-11-20T15:00:00Z" }),
    doc({ data: { employeeId: "p2", employeeName: "Bo Ray", branch: "Mobile" } }),
  ];
  const [people, details] = warningFormsSheets(docs, { scope: "All warning forms", now: new Date("2026-12-22T14:00:00Z") });

  it("one row per person, most warnings first; cancelled listed but not counted", () => {
    expect(people.rows.map((r) => [r[0], r[3], r[4], r[5], r[7], r[8], r[9]])).toEqual([
      ["Ann Lee", 2, 1, 1, 1, 1, 1],
      ["Bo Ray", 1, 1, 0, 1, 0, 0],
    ]);
    expect(people.rows[0].slice(10)).toEqual(["11/02/2026", "12/01/2026", "11/02/2026 (1st), 12/01/2026 (2nd)"]);
    expect(people.subtitle).toMatch(/^All warning forms · 2 people · 3 warnings \(\+1 cancelled\) · downloaded /);
  });

  it("one row per form, oldest first per person, numbered without the cancelled one", () => {
    expect(details.rows.map((r) => [r[0], r[3], r[4], r[5], r[13]])).toEqual([
      ["Ann Lee", 1, "1st Warning", "11/02/2026", "Confirmed"],
      ["Ann Lee", null, "2nd Warning", "11/20/2026", "Cancelled"],
      ["Ann Lee", 2, "2nd Warning", "12/01/2026", "Awaiting Signature"],
      ["Bo Ray", 1, "1st Warning", "11/02/2026", "Confirmed"],
    ]);
    expect(details.rows[2][8]).toBe("Tardiness, Other: Late reports");
    expect(details.columns[details.statusColumn!].header).toBe("Status");
  });
});

describe("helpers", () => {
  it("dates and reasons", () => {
    expect(dateOnly("2026-01-05")).toBe("01/05/2026");
    expect(warningReasonLabels(null)).toEqual([]);
    expect(warningReasonLabels({ ...reasons, absence: true, equipmentDamage: true })).toEqual(["Absence", "Equipment Damage"]);
  });

  it("signers: who signed, the signed copy, who it's waiting on", () => {
    const d = doc({
      status: "pending_signature",
      recipientSlot: "senior_manager",
      signatures: { employee: { name: "Ann Lee", url: "", signedAt: "2026-12-01T15:00:00Z" } },
      data: { paperSigners: { manager: "Max Moe" }, recipientNames: { senior_manager: "Sam Sun" } },
    });
    const s = warningSigners(d);
    expect(s.signed.split("\n")).toEqual([expect.stringMatching(/^Employee: Ann Lee \(12\/0[12]\/2026\)$/), "Manager: Max Moe (on the signed copy)"]);
    expect(s.waiting).toBe("Senior Manager: Sam Sun");
    expect(warningSigners({ ...d, status: "confirmed" }).waiting).toBe("");
  });
});
