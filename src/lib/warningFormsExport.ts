/**
 * HR → Sent Warning Forms → Download Excel. Two sheets, from the forms the
 * list is showing (its search and filters apply):
 * - People: one row per person — how many warnings, by level and status,
 *   and when (first / latest / every date).
 * - Warnings: one row per form — level, dates, who issued it, reasons,
 *   description, corrective actions, previous warnings listed, who signed
 *   and when, status.
 * A cancelled warning is listed but doesn't count, same as the chips above
 * the list (1st warning / 2nd warning …).
 */
import type { SignableDocument, SignatureSlot } from "./supabase/signableDocuments";
import type { WarningFormData, WarningFormReasons } from "./warningFormTemplate";
import type { ReportSheet } from "./styledReportExport";

const SLOTS: { slot: SignatureSlot; label: string }[] = [
  { slot: "employee", label: "Employee" },
  { slot: "manager", label: "Manager" },
  { slot: "senior_manager", label: "Senior Manager" },
  { slot: "hr_staff", label: "HR" },
  { slot: "executive", label: "Executive" },
];

const STATUS: Record<string, string> = {
  pending_signature: "Awaiting Signature",
  signed: "Signed, not confirmed",
  confirmed: "Confirmed",
  cancelled: "Cancelled",
};

const CATEGORY: Record<string, string> = {
  time_card_warning: "Time Card Warning",
  employee_error_manipulation: "Employee Error/Manipulation",
};

/** "2026-12-22" → "12/22/2026" without a time zone shift; anything else as is. */
export function dateOnly(value: string | null | undefined): string {
  const m = String(value ?? "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[2]}/${m[3]}/${m[1]}` : String(value ?? "");
}

/** A saved timestamp as the viewer's local date (and time), like the list shows it. */
function stamp(iso: string | null | undefined, withTime = false): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const date = `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}/${d.getFullYear()}`;
  if (!withTime) return date;
  const h = d.getHours();
  return `${date} ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** The "Reason(s) for Warning" boxes ticked on the form. */
export function warningReasonLabels(r: Partial<WarningFormReasons> | null | undefined): string[] {
  if (!r) return [];
  const out: string[] = [];
  if (r.absence) out.push("Absence");
  if (r.tardiness) out.push("Tardiness");
  if (r.inappropriateBehavior) out.push("Inappropriate Behavior");
  if (r.insubordination) out.push("Insubordination");
  if (r.policyViolation) out.push("Policy Violation");
  if (r.equipmentDamage) out.push("Equipment Damage");
  if (r.other) out.push(r.otherText?.trim() ? `Other: ${r.otherText.trim()}` : "Other");
  return out;
}

const dataOf = (doc: SignableDocument) => (doc.formData ?? {}) as unknown as Partial<WarningFormData>;
/** Same person key as the list's chips: profile id, else the name. */
const personKey = (doc: SignableDocument) => {
  const d = dataOf(doc);
  return d.employeeId || (d.employeeName || "").trim().toLowerCase();
};
/** The warning's own date (the form's Warning Date), else when it was created. */
const whenOf = (doc: SignableDocument) => {
  const w = dataOf(doc).warningDate;
  return /^\d{4}-\d{2}-\d{2}$/.test(w ?? "") ? `${w}T12:00:00` : doc.createdAt;
};

/** Who signed (and when), and who it's waiting on — same names as the Signers column. */
export function warningSigners(doc: SignableDocument): { signed: string; waiting: string } {
  const d = dataOf(doc);
  const signed: string[] = [];
  let waiting = "";
  for (const { slot, label } of SLOTS) {
    const sig = doc.signatures?.[slot];
    const paper = d.paperSigners?.[slot];
    if (sig) signed.push(`${label}: ${sig.name || "—"}${sig.signedAt ? ` (${stamp(sig.signedAt)})` : ""}`);
    else if (paper) signed.push(`${label}: ${paper} (on the signed copy)`);
    else if (doc.status === "pending_signature" && doc.recipientSlot === slot) {
      const name = d.recipientNames?.[slot] || d.recipientName || doc.recipientName || (slot === "employee" ? d.employeeName : "") || "—";
      waiting = `${label}: ${name}`;
    }
  }
  return { signed: signed.join("\n"), waiting };
}

export function warningFormsSheets(docs: SignableDocument[], opts: { scope: string; now?: Date }): ReportSheet[] {
  const now = opts.now ?? new Date();
  // Oldest first per person, so "No." counts their warnings 1, 2, 3 …
  const ordered = [...docs].sort((a, b) => {
    const na = (dataOf(a).employeeName || "").toLowerCase();
    const nb = (dataOf(b).employeeName || "").toLowerCase();
    return na.localeCompare(nb) || personKey(a).localeCompare(personKey(b)) || whenOf(a).localeCompare(whenOf(b)) || a.createdAt.localeCompare(b.createdAt);
  });

  type Person = { name: string; role: string; branch: string; count: number; levels: Record<string, number>; confirmed: number; open: number; cancelled: number; dates: string[]; first: string; latest: string };
  const people = new Map<string, Person>();
  const detailRows: (string | number | null)[][] = [];
  for (const doc of ordered) {
    const d = dataOf(doc);
    const key = personKey(doc) || doc.id;
    const p = people.get(key) ?? { name: d.employeeName || "—", role: "", branch: "", count: 0, levels: {}, confirmed: 0, open: 0, cancelled: 0, dates: [], first: "", latest: "" };
    // Role / branch as on their newest form.
    p.role = d.role || p.role;
    p.branch = d.branch || p.branch;
    const counted = doc.status !== "cancelled";
    if (counted) {
      p.count++;
      if (d.level) p.levels[d.level] = (p.levels[d.level] ?? 0) + 1;
      if (doc.status === "confirmed") p.confirmed++;
      else p.open++;
      const when = whenOf(doc);
      if (!p.first) p.first = when;
      p.latest = when;
      p.dates.push(`${d.warningDate ? dateOnly(d.warningDate) : stamp(doc.createdAt)}${d.level ? ` (${d.level})` : ""}`);
    } else {
      p.cancelled++;
    }
    people.set(key, p);

    const signers = warningSigners(doc);
    const previous = (d.previousWarnings ?? [])
      .filter((w) => (w?.cause ?? "").trim())
      .map((w, i) => `${i + 1}. ${dateOnly(w.date)}${w.issuedBy ? ` · ${w.issuedBy}` : ""} · ${w.cause.trim()}`)
      .join("\n");
    detailRows.push([
      d.employeeName || "—",
      d.role || "",
      d.branch || "",
      counted ? p.count : null,
      d.level ? `${d.level} Warning` : "",
      dateOnly(d.warningDate) || "",
      stamp(doc.createdAt, true),
      doc.createdByName ?? "",
      warningReasonLabels(d.reasons).join(", "),
      CATEGORY[d.warningCategory ?? ""] ?? "",
      (d.description ?? "").trim(),
      (d.correctiveActions ?? "").trim(),
      previous,
      STATUS[doc.status] ?? doc.status,
      signers.signed,
      signers.waiting,
      stamp(doc.signedAt),
      stamp(doc.confirmedAt),
      stamp(doc.cancelledAt),
      d.paperCopy ? "Yes" : "",
    ]);
  }

  const personRows = [...people.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .map((p) => [
      p.name,
      p.role,
      p.branch,
      p.count,
      p.levels["1st"] ?? 0,
      p.levels["2nd"] ?? 0,
      p.levels["3rd"] ?? 0,
      p.confirmed,
      p.open,
      p.cancelled,
      p.first ? stamp(p.first) : "",
      p.latest ? stamp(p.latest) : "",
      p.dates.join(", "),
    ]);

  const counted = docs.filter((d) => d.status !== "cancelled").length;
  const subtitle = `${opts.scope} · ${people.size} ${people.size === 1 ? "person" : "people"} · ${counted} warning${counted === 1 ? "" : "s"}${docs.length > counted ? ` (+${docs.length - counted} cancelled)` : ""} · downloaded ${stamp(now.toISOString(), true)}`;
  const countFmt = '0;-0;"–"';

  return [
    {
      name: "People",
      title: "Warnings by Person",
      subtitle,
      note: "Warnings = signed or awaiting signatures; cancelled ones are listed separately and don't count. Dates are the form's Warning Date.",
      columns: [
        { header: "Employee", width: 28 },
        { header: "Role", width: 20 },
        { header: "Branch", width: 18 },
        { header: "Warnings", width: 11, align: "right", total: true, numFmt: countFmt },
        { header: "1st", width: 7, align: "right", total: true, numFmt: countFmt },
        { header: "2nd", width: 7, align: "right", total: true, numFmt: countFmt },
        { header: "3rd", width: 7, align: "right", total: true, numFmt: countFmt },
        { header: "Confirmed", width: 11, align: "right", total: true, numFmt: countFmt },
        { header: "Not Confirmed Yet", width: 12, align: "right", total: true, numFmt: countFmt, wrap: true },
        { header: "Cancelled", width: 11, align: "right", total: true, numFmt: countFmt },
        { header: "First Warning", width: 13 },
        { header: "Latest Warning", width: 13 },
        { header: "Warning Dates", width: 44, wrap: true },
      ],
      rows: personRows,
      totalsRow: true,
    },
    {
      name: "Warnings",
      title: "Warning Forms — Details",
      subtitle,
      note: "One row per form, oldest first for each person. No. = which of their warnings it is (cancelled ones aren't numbered). Created = when the form was made in AHS.",
      columns: [
        { header: "Employee", width: 26 },
        { header: "Role", width: 18 },
        { header: "Branch", width: 16 },
        { header: "No.", width: 6, align: "right" },
        { header: "Level", width: 12 },
        { header: "Warning Date", width: 13 },
        { header: "Created", width: 19 },
        { header: "Issued By", width: 22 },
        { header: "Reason(s)", width: 28, wrap: true },
        { header: "Report Category", width: 20, wrap: true },
        { header: "Description", width: 50, wrap: true },
        { header: "Corrective Actions", width: 40, wrap: true },
        { header: "Previous Warnings Listed", width: 44, wrap: true },
        { header: "Status", width: 20 },
        { header: "Signed By", width: 40, wrap: true },
        { header: "Waiting On", width: 26, wrap: true },
        { header: "All Signed On", width: 13 },
        { header: "Confirmed On", width: 13 },
        { header: "Cancelled On", width: 13 },
        { header: "Signed Copy", width: 10, align: "center" },
      ],
      rows: detailRows,
      statusColumn: 13,
      statusStyles: {
        Confirmed: { fill: "FFDCFCE7", font: "FF166534" },
        "Signed, not confirmed": { fill: "FFDBEAFE", font: "FF1E40AF" },
        "Awaiting Signature": { fill: "FFFEF9C3", font: "FF854D0E" },
        Cancelled: { fill: "FFF1F5F9", font: "FF64748B" },
      },
    },
  ];
}
