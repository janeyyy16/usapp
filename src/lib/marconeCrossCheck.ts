/**
 * Claims → Marcone Statement: the AHS ↔ Marcone cross-check (migration 0529).
 *
 * The statement prints one total per invoice, and an REA# shipping charge or
 * a returned-part (RA) credit names only the RA #, so those lines had no
 * branch. Marcone's API answers both (read-only, see marconeApi.ts):
 *
 *   RA lookup       RA # → the parts returned on it, each with the ORIGINAL
 *                   invoice # it was bought on and its credit memo.
 *   invoice lookup  invoice # → our PO # (ticket # + branch code), ship-to,
 *                   delivery charge, sales tax, total (= the statement's
 *                   Invoice Amt.).
 *
 * An RA's branch is then read from both sides and compared:
 *   AHS      the AHS part with that RA #, the line's own ticket, the AHS
 *            part on the original invoice (the returned part # first), the
 *            AHS part with the credit memo as its Credit # → its ticket's branch
 *   Marcone  the original invoice's PO # (Marcone's lookup, else the PO #
 *            printed for it on any saved statement) → the branch code
 * confirmed = both name the same branch; ahs / marcone = only one side
 * names one; conflict = they name different branches; split = the RA's
 * parts are from 2+ branches; none = neither names one. Only one agreed
 * branch counts the line under it — the rest are left for review.
 *
 * An invoice line is checked too: Marcone's total = the statement amount,
 * Marcone's PO # = the statement's, and the AHS ticket's branch = the PO
 * code's branch.
 */
import type { MarconeOrderInfoRaw, MarconeRaRaw } from "./marconeApi";
import { BRANCH_ABBREV } from "./branchDisplay";
import { branchMatchKey } from "./branchName";
import { normPartNo } from "./distributorPartClaims";
import {
  cleanStatementPo,
  realBranch,
  round2,
  statementInvoiceKey,
  statementLineType,
  statementPo,
  statementRaNo,
  type StatementLine,
  type StatementLineMatch,
  type StatementPartRef,
  type StatementTicketRef,
} from "./distributorStatement";

// ── What Marcone said (as saved in 0529) ────────────────────────────────

export interface MarconeRaItem {
  /** The original invoice the returned part was bought on. */
  invoiceNo: string;
  lineNo: number;
  make: string;
  partNo: string;
  description: string;
  returned: number;
  reason: string;
  price: number;
  creditMemo: string;
  creditMemoDate: string;
  approved: boolean;
  rejectReason: string;
}

export interface MarconeRa {
  raNo: string;
  /** false: Marcone had no RA with this # when asked. */
  found: boolean;
  enteredDate: string;
  status: string;
  trackingNo: string;
  referenceNo: string;
  items: MarconeRaItem[];
  lookedUpAt?: string;
}

export interface MarconeInvoiceItem {
  partNo: string;
  description: string;
  ordered: number;
  shipped: number;
  returned: number;
  price: number | null;
  billedPrice: number | null;
  status: string;
}

export interface MarconeInvoiceInfo {
  invoiceNo: string;
  /** false: Marcone had no order for this invoice # when asked. */
  found: boolean;
  error: string;
  poNumber: string;
  shipToCity: string;
  shipToState: string;
  deliveryCharge: number | null;
  salesTax: number | null;
  totalCharge: number | null;
  shippingMethod: string;
  warehouse: string;
  orderDate: string;
  invoiceDate: string;
  status: string;
  items: MarconeInvoiceItem[];
  lookedUpAt?: string;
}

const str = (v: unknown) => String(v ?? "").trim();
const day = (v: unknown) => {
  const s = str(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
};
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const num0 = (v: unknown) => numOrNull(v) ?? 0;

/** Marcone's RA answer → what's saved; null when it has no RA #. */
export function raFromApi(raw: MarconeRaRaw): MarconeRa | null {
  const raNo = str(raw.returnAuthorizationId);
  if (!/^\d+$/.test(raNo)) return null;
  return {
    raNo,
    found: true,
    enteredDate: day(raw.enteredDate),
    status: str(raw.status),
    trackingNo: str(raw.trackingNumber),
    referenceNo: str(raw.referenceNumber),
    items: (raw.returnAuthorizationItems ?? []).map((it) => ({
      invoiceNo: statementInvoiceKey(str(it.invoiceNumber)),
      lineNo: num0(it.lineNumber),
      make: str(it.make),
      partNo: str(it.partNumber),
      description: str(it.partDescription),
      returned: num0(it.returned),
      reason: str(it.returnReason),
      price: num0(it.price),
      creditMemo: str(it.creditMemo),
      creditMemoDate: day(it.creditMemoDate),
      approved: !!it.isApproved,
      rejectReason: str(it.rejectReason),
    })),
  };
}

/** An RA # Marcone had no record of. */
export const raNotFound = (raNo: string): MarconeRa => ({ raNo, found: false, enteredDate: "", status: "", trackingNo: "", referenceNo: "", items: [] });

/** Marcone's order answer for one invoice → what's saved (found: false when Marcone had none). */
export function invoiceFromApi(invoiceNo: string, orders: MarconeOrderInfoRaw[]): MarconeInvoiceInfo {
  const inv = statementInvoiceKey(invoiceNo);
  const o = orders.find((x) => statementInvoiceKey(str(x.invoiceNumber)) === inv) ?? orders[0];
  if (!o) return invoiceNotFound(inv, "Order not found.");
  return {
    invoiceNo: inv,
    found: true,
    error: "",
    poNumber: str(o.poNumber),
    shipToCity: str(o.shipTo?.city),
    shipToState: str(o.shipTo?.state),
    deliveryCharge: numOrNull(o.deliveryCharge),
    salesTax: numOrNull(o.salesTax),
    totalCharge: numOrNull(o.totalCharge),
    shippingMethod: str(o.shippingMethod),
    warehouse: str(o.warehouse?.name),
    orderDate: day(o.orderDate),
    invoiceDate: day(o.invoiceDate),
    status: str(o.status),
    items: (o.orderItems ?? []).map((it) => ({
      partNo: str(it.partNumber),
      description: str(it.description),
      ordered: num0(it.ordered),
      shipped: num0(it.shipped),
      returned: num0(it.returned),
      price: numOrNull(it.price),
      billedPrice: numOrNull(it.billedPrice),
      status: str(it.status),
    })),
  };
}

export const invoiceNotFound = (invoiceNo: string, error: string): MarconeInvoiceInfo => ({
  invoiceNo: statementInvoiceKey(invoiceNo),
  found: false,
  error,
  poNumber: "",
  shipToCity: "",
  shipToState: "",
  deliveryCharge: null,
  salesTax: null,
  totalCharge: null,
  shippingMethod: "",
  warehouse: "",
  orderDate: "",
  invoiceDate: "",
  status: "",
  items: [],
});

// ── Branch names ─────────────────────────────────────────────────────────

const KNOWN_BRANCH = new Map(Object.keys(BRANCH_ABBREV).map((b) => [branchMatchKey(b), b]));

/** One spelling per branch: the branch list's ("Jackson,TN" → "Jackson, TN", "St Louis" → "St. Louis"), else as typed with ", " after commas. */
export function branchLabel(branch: string | null | undefined): string {
  const typed = String(branch ?? "").trim().replace(/\s*,\s*/g, ", ");
  if (!typed) return "";
  return KNOWN_BRANCH.get(branchMatchKey(typed)) ?? typed;
}

// ── An RA's branch, from AHS and from Marcone ───────────────────────────

export type RaBranchState = "confirmed" | "ahs" | "marcone" | "conflict" | "split" | "none" | "unchecked";

export const RA_BRANCH_LABEL: Record<RaBranchState, string> = {
  confirmed: "AHS + Marcone agree",
  ahs: "AHS only",
  marcone: "Marcone only",
  conflict: "AHS ≠ Marcone",
  split: "2+ branches",
  none: "No branch found",
  unchecked: "Not checked on Marcone",
};

/** Needs someone to look: the two sides disagree, the RA spans branches, or nothing names a branch. */
export const RA_REVIEW_STATES: RaBranchState[] = ["conflict", "split", "none"];

export interface BranchEvidence {
  source: "ahs" | "marcone";
  branch: string;
  /** Where it came from, in words ("AHS part WR57X10032 on ticket 1008… has RA # 7197253"). */
  how: string;
}

export interface RaBranchCheck {
  raNo: string;
  state: RaBranchState;
  /** The branch the line counts under — set only when AHS and Marcone name exactly one branch between them. */
  branch: string;
  ahsBranches: string[];
  marconeBranches: string[];
  evidence: BranchEvidence[];
  /** Marcone's RA, once asked (found or not); null = not asked yet. */
  ra: MarconeRa | null;
  /** The RA's original invoices whose PO # isn't known yet — look them up on Marcone. */
  invoicesToLookUp: string[];
}

export interface RaCheckContext {
  ras: Map<string, MarconeRa>;
  /** Marcone's invoice lookups, by invoice #. */
  invoices: Map<string, MarconeInvoiceInfo>;
  /** invoice # → the PO # printed for it on any saved statement (Marcone's own document). */
  statementPos: Map<string, string>;
  parts: StatementPartRef[];
  ticketsById: Map<string, StatementTicketRef>;
}

const ticketWord = (t: StatementTicketRef) => `ticket ${t.ticketNo}`;

/** Builds the indexes once; the returned function checks one RA # (with the statement line's own AHS match, if any). */
export function raBranchChecker(ctx: RaCheckContext): (raNo: string, lineMatch?: StatementLineMatch) => RaBranchCheck {
  const group = (key: (p: StatementPartRef) => string) => {
    const m = new Map<string, StatementPartRef[]>();
    for (const p of ctx.parts) {
      const k = key(p);
      if (k) (m.get(k) ?? m.set(k, []).get(k)!).push(p);
    }
    return m;
  };
  const byRa = group((p) => (/^\d{7}$/.test(p.raNo.trim()) ? p.raNo.trim() : ""));
  const byInvoice = group((p) => statementInvoiceKey(p.invoiceNo));
  const byCredit = group((p) => statementInvoiceKey(p.creditNo));

  return (raNo, lineMatch) => {
    const ra = ctx.ras.get(raNo) ?? null;
    const evidence: BranchEvidence[] = [];
    const add = (source: BranchEvidence["source"], branch: string, how: string) => {
      const b = branchLabel(branch);
      if (b && !evidence.some((e) => e.source === source && e.how === how)) evidence.push({ source, branch: b, how });
    };
    const fromParts = (ps: StatementPartRef[], why: (p: StatementPartRef) => string) => {
      for (const p of ps) {
        const t = p.ticketId ? ctx.ticketsById.get(p.ticketId) : undefined;
        if (t && realBranch(t.location)) add("ahs", t.location, `AHS part ${p.partNo || "?"} on ${ticketWord(t)} ${why(p)}`);
      }
    };

    // AHS: the part with this RA #, the line's own ticket.
    fromParts(byRa.get(raNo) ?? [], () => `has RA # ${raNo}`);
    for (const t of lineMatch?.tickets ?? []) if (realBranch(t.location)) add("ahs", t.location, `${ticketWord(t)} (tied to this line in AHS)`);

    const invoicesToLookUp: string[] = [];
    for (const it of ra?.found ? ra.items : []) {
      const inv = it.invoiceNo;
      if (inv) {
        // AHS: the part on the original invoice — the returned part # when it's there.
        const onInvoice = byInvoice.get(inv) ?? [];
        const want = normPartNo(it.partNo);
        const same = want ? onInvoice.filter((p) => normPartNo(p.partNo) === want) : [];
        fromParts(same.length ? same : onInvoice, () => `is on invoice ${inv}${same.length ? "" : ` (returned part ${it.partNo || "?"} isn't on it in AHS)`}`);
        // Marcone: the original invoice's PO #.
        const looked = ctx.invoices.get(inv);
        const po = (looked?.found ? looked.poNumber : "") || ctx.statementPos.get(inv) || "";
        if (po) {
          const b = statementPo(po).branch;
          if (b) add("marcone", b, `PO ${po} on invoice ${inv}${looked?.found ? "" : " (Marcone statement)"}`);
        } else if (!looked && !invoicesToLookUp.includes(inv)) {
          invoicesToLookUp.push(inv);
        }
      }
      // AHS: the part with the credit memo as its Credit #.
      const memo = statementInvoiceKey(it.creditMemo);
      if (memo) fromParts(byCredit.get(memo) ?? [], () => `has Credit # ${memo}`);
    }

    const keys = (source: BranchEvidence["source"]) => {
      const m = new Map<string, string>();
      for (const e of evidence) if (e.source === source && !m.has(branchMatchKey(e.branch))) m.set(branchMatchKey(e.branch), e.branch);
      return m;
    };
    const ahs = keys("ahs");
    const mar = keys("marcone");
    const all = new Map([...ahs, ...mar]);
    let state: RaBranchState;
    if (all.size === 0) state = !ra || invoicesToLookUp.length ? "unchecked" : "none";
    else if (all.size > 1) state = ahs.size <= 1 && mar.size <= 1 ? "conflict" : "split";
    else state = ahs.size && mar.size ? "confirmed" : ahs.size ? "ahs" : "marcone";
    return {
      raNo,
      state,
      branch: all.size === 1 ? [...all.values()][0] : "",
      ahsBranches: [...ahs.values()],
      marconeBranches: [...mar.values()],
      evidence,
      ra,
      invoicesToLookUp,
    };
  };
}

/** RA-only lines (REA# shipping charges, returned-part credits) — their branch comes from the RA cross-check. */
export const isRaLine = (l: Pick<StatementLine, "section" | "description">) => {
  const t = statementLineType(l);
  return (t === "shipping" || t === "return") && !!statementRaNo(l.description);
};

/**
 * The date range for one RA lookup that covers these lines: an REA# charge
 * is dated the day its RA was entered; an RA credit comes 1–77 days later
 * (all 11 statements, 12/15) — so 90 days back from the earliest credit.
 */
export function raLookupRange(lines: Pick<StatementLine, "section" | "description" | "docDate">[]): { startDate: string; endDate: string } | null {
  let start = "";
  let end = "";
  for (const l of lines) {
    if (!l.docDate || !isRaLine(l)) continue;
    const from = statementLineType(l) === "return" ? addDays(l.docDate, -90) : l.docDate;
    if (!start || from < start) start = from;
    if (!end || l.docDate > end) end = l.docDate;
  }
  return start && end ? { startDate: start, endDate: end } : null;
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ── An invoice line against Marcone and AHS ─────────────────────────────

export type InvoiceFlagKind = "total" | "po" | "branch";

export interface InvoiceCrossCheck {
  /** Marcone's answer; null = not looked up yet. */
  info: MarconeInvoiceInfo | null;
  /** A return-shipping label billed on our PO # (see isReturnLabel) — its delivery charge is the label, not delivery of parts. */
  returnLabel: boolean;
  flags: { kind: InvoiceFlagKind; text: string }[];
}

/**
 * Marcone bills a return-shipping label as an invoice on our PO # whose only
 * line is part "REAReturn", with the label's cost as the delivery charge —
 * all 277 "$12.49 on a PO #" invoices on the November statement (12/15).
 * Kept apart from delivery of parts and from the REA# shipping charges.
 */
export function isReturnLabel(info: MarconeInvoiceInfo | null | undefined): boolean {
  return !!info?.found && info.items.length > 0 && info.items.every((i) => normPartNo(i.partNo) === "REARETURN");
}

/** The PO #s are the same order: equal once cleaned, or one is the other cut short on the statement. */
function samePo(a: string, b: string): boolean {
  const x = cleanStatementPo(a);
  const y = cleanStatementPo(b);
  return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x));
}

export function invoiceCrossCheck(line: StatementLine, match: StatementLineMatch | undefined, info: MarconeInvoiceInfo | null | undefined): InvoiceCrossCheck {
  const flags: InvoiceCrossCheck["flags"] = [];
  const poBranch = statementPo(line.description).branch;
  const ahsBranch = realBranch(match?.tickets[0]?.location);
  if (ahsBranch && poBranch && branchMatchKey(ahsBranch) !== branchMatchKey(poBranch)) {
    flags.push({ kind: "branch", text: `AHS ticket ${match?.tickets[0]?.ticketNo} is ${branchLabel(ahsBranch)}, the PO # code says ${branchLabel(poBranch)}` });
  }
  if (info?.found) {
    if (info.totalCharge != null && Math.abs(round2(info.totalCharge) - round2(line.amount)) > 0.005) {
      flags.push({ kind: "total", text: `Marcone's total ${info.totalCharge.toFixed(2)} ≠ statement ${line.amount.toFixed(2)}` });
    }
    if (info.poNumber && !samePo(info.poNumber, line.description)) {
      flags.push({ kind: "po", text: `Marcone's PO ${info.poNumber} ≠ statement ${line.description}` });
    }
  }
  return { info: info ?? null, returnLabel: isReturnLabel(info), flags };
}
