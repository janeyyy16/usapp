/**
 * Claims → Marcone Statement (migration 0508): reading Marcone's monthly
 * "CUSTOMER STATEMENT" PDF, and the rules the page uses for its lines.
 *
 * The page turns the PDF into rows of text cells (pdf.js items grouped by
 * line, left to right); parseMarconeStatement() reads those rows:
 *   header        "November 2026 CUSTOMER STATEMENT", Account #,
 *                 "*To Be Applied on 12/15/2026" + the credits amount,
 *                 "Balance Due 12/20/2026" + the amount due
 *   OPEN CREDITS & PAYMENTS   Date · Document · Description · Due Date ·
 *                 Credit Amt. · Remaining Credit · Balance Due, then a
 *                 totals row
 *   OPEN INVOICES Date · Document · Description · Due Date · Invoice Amt.
 *                 · Open · Balance Due, then a totals row
 *   Aged Summary by 11/30/2026 — 30 / 60 / 90 / 120 / 120+ days
 * statementChecks() adds the lines up against the statement's own totals,
 * so a misread page shows before anything is saved.
 *
 * A line's Description is our PO # ("1008652324-12-SL": ticket # then the
 * branch code, sometimes "-2" for a second order) or a Marcone RA #
 * ("7220516" on a credit, "REA#7197253" on a return fee).
 */
import { BRANCH_ABBREV } from "./branchDisplay";

/** Who can see and upload statements — same as the OOW Monthly Report (0508's distributor_statements_can_access). */
export const STATEMENT_ROLES = ["CLAIMS", "CLAIMS_MANAGER", "CLAIMS_TEAM_LEADER", "FINANCE", "ACCOUNTING_MANAGER", "ADMIN", "SUPERADMIN", "IT", "SUPERSUPERADMIN"];

export type StatementSection = "credit" | "invoice";

export interface StatementLine {
  section: StatementSection;
  lineNo: number;
  docDate: string; // YYYY-MM-DD
  documentNo: string;
  description: string;
  dueDate: string; // YYYY-MM-DD
  /** Credit Amt. (negative) / Invoice Amt. */
  amount: number;
  /** Remaining Credit / Open. */
  openAmount: number;
  balanceDue: number;
}

export interface StatementAged {
  d30: number;
  d60: number;
  d90: number;
  d120: number;
  d120plus: number;
}

export interface ParsedStatement {
  distributor: "Marcone";
  accountNo: string;
  /** YYYY-MM-01 */
  statementMonth: string;
  title: string;
  creditsApplyDate: string;
  /** Header "To Be Applied" amount — negative, as printed. */
  creditsTotal: number;
  balanceDueDate: string;
  balanceDue: number;
  /** The credits section's own totals row (Credit Amt.), when printed. */
  creditsListedTotal: number | null;
  /** The invoices section's totals row: Invoice Amt. / Open / Balance Due. */
  invoicesListedTotal: number | null;
  invoicesListedOpen: number | null;
  invoicesListedBalanceDue: number | null;
  agedAsOf: string;
  aged: StatementAged | null;
  lines: StatementLine[];
  /** Rows with an amount on them that weren't read as a line — shown before saving. */
  skipped: string[];
}

export const round2 = (n: number) => Math.round(n * 100) / 100;

const DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const MONEY_RE = /^\(?-?\$[\d,]+\.\d{2}\)?$/;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** "10/29/2026" → "2026-10-29"; "" when it isn't a date. */
export function statementDate(s: string): string {
  const m = DATE_RE.exec(s.trim());
  return m ? `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}` : "";
}

/** "($266.64)" → -266.64, "$1,618.17" → 1618.17; NaN when it isn't an amount. */
export function statementMoney(s: string): number {
  const t = s.trim();
  if (!MONEY_RE.test(t)) return NaN;
  const n = Number(t.replace(/[()$,]/g, ""));
  return t.startsWith("(") || t.startsWith("-") ? -Math.abs(n) : n;
}

const isMoney = (s: string) => MONEY_RE.test(s.trim());
const isDate = (s: string) => DATE_RE.test(s.trim());

/** A statement line's cells → the line, or null when the row isn't one. */
function readLine(cells: string[], section: StatementSection, lineNo: number): StatementLine | null {
  if (cells.length < 6 || !isDate(cells[0]) || !/^\d{5,}$/.test(cells[1].trim())) return null;
  // The due date is the next date after the document #; the description is whatever sits between.
  let due = -1;
  for (let i = 2; i < cells.length; i++) {
    if (isDate(cells[i])) {
      due = i;
      break;
    }
  }
  if (due < 0) return null;
  const amounts = cells.slice(due + 1).filter((c) => c.trim() !== "" && !/^select$/i.test(c.trim()));
  if (amounts.length < 3 || !amounts.slice(0, 3).every(isMoney)) return null;
  return {
    section,
    lineNo,
    docDate: statementDate(cells[0]),
    documentNo: cells[1].trim(),
    description: cells.slice(2, due).map((c) => c.trim()).filter(Boolean).join(" "),
    dueDate: statementDate(cells[due]),
    amount: statementMoney(amounts[0]),
    openAmount: statementMoney(amounts[1]),
    balanceDue: statementMoney(amounts[2]),
  };
}

/**
 * Reads a Marcone customer statement from its rows of text cells.
 * Throws when it isn't one (no "CUSTOMER STATEMENT" heading, not Marcone,
 * or no lines at all).
 */
export function parseMarconeStatement(rows: string[][]): ParsedStatement {
  const clean = rows.map((r) => r.map((c) => c.replace(/\s+/g, " ").trim()).filter((c) => c !== ""));
  const texts = clean.map((r) => r.join(" "));
  const all = texts.join("\n");
  if (!/CUSTOMER STATEMENT/i.test(all)) throw new Error("This isn't a customer statement — no \"CUSTOMER STATEMENT\" heading on it.");
  if (!/marcone/i.test(all)) throw new Error("This statement isn't from Marcone.");

  const out: ParsedStatement = {
    distributor: "Marcone",
    accountNo: "",
    statementMonth: "",
    title: "",
    creditsApplyDate: "",
    creditsTotal: 0,
    balanceDueDate: "",
    balanceDue: 0,
    creditsListedTotal: null,
    invoicesListedTotal: null,
    invoicesListedOpen: null,
    invoicesListedBalanceDue: null,
    agedAsOf: "",
    aged: null,
    lines: [],
    skipped: [],
  };

  let section: StatementSection | null = null;
  let waitAccount = false;
  let waitBalance = false;
  let waitAged = false;
  const counts: Record<StatementSection, number> = { credit: 0, invoice: 0 };

  for (let i = 0; i < clean.length; i++) {
    const cells = clean[i];
    const text = texts[i];
    if (!cells.length) continue;

    const title = /([A-Za-z]+)\s+(\d{4})\s+CUSTOMER STATEMENT/i.exec(text);
    if (title && !out.statementMonth) {
      const m = MONTHS.indexOf(title[1].toLowerCase());
      if (m >= 0) out.statementMonth = `${title[2]}-${String(m + 1).padStart(2, "0")}-01`;
      out.title = `${title[1]} ${title[2]} CUSTOMER STATEMENT`;
      continue;
    }
    const apply = /To Be Applied on\s+(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(text);
    if (apply) {
      out.creditsApplyDate = statementDate(apply[1]);
      waitAccount = /^Account\b/i.test(text);
      continue;
    }
    if (waitAccount) {
      // "162468 | ($91,369.52)"
      if (/^\d{3,}$/.test(cells[0]) && cells.length >= 2 && isMoney(cells[1])) {
        out.accountNo = cells[0];
        out.creditsTotal = statementMoney(cells[1]);
        waitAccount = false;
        continue;
      }
    }
    const due = /Balance Due\s+(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(text);
    if (due && !section) {
      out.balanceDueDate = statementDate(due[1]);
      waitBalance = true;
      continue;
    }
    if (waitBalance && cells.length === 1 && isMoney(cells[0])) {
      out.balanceDue = statementMoney(cells[0]);
      waitBalance = false;
      continue;
    }
    if (/^OPEN CREDITS/i.test(text)) {
      section = "credit";
      continue;
    }
    if (/^OPEN INVOICES/i.test(text)) {
      section = "invoice";
      continue;
    }
    const aged = /^Aged Summary by\s+(\d{1,2}\/\d{1,2}\/\d{4})/i.exec(text);
    if (aged) {
      out.agedAsOf = statementDate(aged[1]);
      section = null;
      waitAged = true;
      continue;
    }
    if (waitAged && /^USD$/i.test(cells[0]) && cells.length >= 6 && cells.slice(1, 6).every(isMoney)) {
      const [d30, d60, d90, d120, d120plus] = cells.slice(1, 6).map(statementMoney);
      out.aged = { d30, d60, d90, d120, d120plus };
      waitAged = false;
      continue;
    }
    if (!section) continue;

    const line = readLine(cells, section, counts[section] + 1);
    if (line) {
      counts[section]++;
      out.lines.push(line);
      continue;
    }
    // The section's totals row: only amounts.
    if (cells.every(isMoney)) {
      const n = cells.map(statementMoney);
      if (section === "credit" && n.length >= 1) out.creditsListedTotal = n[0];
      if (section === "invoice" && n.length >= 3) {
        out.invoicesListedTotal = n[0];
        out.invoicesListedOpen = n[1];
        out.invoicesListedBalanceDue = n[2];
      } else if (section === "invoice" && n.length >= 1) out.invoicesListedTotal = n[0];
      continue;
    }
    if (cells.some(isMoney)) out.skipped.push(cells.join(" | "));
  }

  if (!out.lines.length) throw new Error("No statement lines were found on it.");
  if (!out.statementMonth) {
    // No heading month: use the latest line date's month.
    const last = out.lines.map((l) => l.docDate).sort().pop() ?? "";
    out.statementMonth = last ? `${last.slice(0, 7)}-01` : "";
  }
  return out;
}

export interface StatementTotals {
  credits: number;
  creditOpen: number;
  invoices: number;
  invoiceOpen: number;
  balanceDue: number;
  creditCount: number;
  invoiceCount: number;
}

export function statementTotals(lines: Pick<StatementLine, "section" | "amount" | "openAmount" | "balanceDue">[]): StatementTotals {
  const t: StatementTotals = { credits: 0, creditOpen: 0, invoices: 0, invoiceOpen: 0, balanceDue: 0, creditCount: 0, invoiceCount: 0 };
  for (const l of lines) {
    if (l.section === "credit") {
      t.credits += l.amount;
      t.creditOpen += l.openAmount;
      t.creditCount++;
    } else {
      t.invoices += l.amount;
      t.invoiceOpen += l.openAmount;
      t.invoiceCount++;
    }
    t.balanceDue += l.balanceDue;
  }
  for (const k of ["credits", "creditOpen", "invoices", "invoiceOpen", "balanceDue"] as const) t[k] = round2(t[k]);
  return t;
}

export interface StatementCheck {
  label: string;
  ok: boolean;
  detail: string;
}

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });
const same = (a: number, b: number) => Math.abs(round2(a) - round2(b)) < 0.005;

/** The read lines added up against the statement's own totals. */
export function statementChecks(p: ParsedStatement): StatementCheck[] {
  const t = statementTotals(p.lines);
  const out: StatementCheck[] = [];
  const add = (label: string, got: number, want: number | null) => {
    if (want === null) return;
    out.push({ label, ok: same(got, want), detail: same(got, want) ? usd(got) : `lines add up to ${usd(got)}, the statement says ${usd(want)}` });
  };
  add(`Credits (${t.creditCount} lines) = the credits total`, t.credits, p.creditsListedTotal);
  add("Credits = To Be Applied", t.creditOpen, p.creditsTotal || null);
  add(`Invoices (${t.invoiceCount} lines) = the invoices total`, t.invoices, p.invoicesListedTotal);
  add("Open on invoices = the Open total", t.invoiceOpen, p.invoicesListedOpen);
  add("Balance Due on the lines = Balance Due", t.balanceDue, p.balanceDue || null);
  if (p.aged) {
    const aged = round2(p.aged.d30 + p.aged.d60 + p.aged.d90 + p.aged.d120 + p.aged.d120plus);
    add("Aged summary = open invoices + credits", aged, round2(t.invoiceOpen + t.creditOpen));
  }
  if (p.skipped.length) out.push({ label: "Rows not read", ok: false, detail: `${p.skipped.length} row${p.skipped.length === 1 ? "" : "s"} with an amount weren't read as a line` });
  return out;
}

// ── PO # → ticket # and branch ─────────────────────────────────────────

const CODE_TO_BRANCH: Record<string, string> = Object.fromEntries(Object.entries(BRANCH_ABBREV).map(([loc, code]) => [code, loc]));

/** "1008515321-10-NV an" / "26001175133DF-SV, 2" / "O-3343398915BL -MG" → the PO # alone, upper-case. */
export function cleanStatementPo(description: string): string {
  return description
    .toUpperCase()
    .replace(/\s*-\s*/g, "-")
    .replace(/,.*$/, "")
    .replace(/\s+(AN|AND)(\s.*)?$/, "")
    .trim()
    .replace(/\s+/g, "");
}

/** A Marcone RA # on the line: "7220516" (a credit) or "REA#7197253" (a return fee). */
export function statementRaNo(description: string): string | null {
  const t = description.trim().toUpperCase();
  const m = /^(?:REA#\s*)?(\d{7})$/.exec(t);
  return m ? m[1] : null;
}

/**
 * What a line is, from its Description:
 *   return       a credit for a returned part — Description is the RA # (Marcone's Return Authorization)
 *   po-credit    any other credit — Description is our PO #
 *   shipping     a shipping charge — "REA#" + the RA # (Marcone's charge for shipping a returned part)
 *   po-invoice   any other invoice — Description is our PO #
 */
export type StatementLineType = "return" | "po-credit" | "shipping" | "po-invoice";

export const STATEMENT_LINE_TYPE_LABEL: Record<StatementLineType, string> = {
  return: "Returned part",
  "po-credit": "Credit on PO",
  shipping: "Shipping charge",
  "po-invoice": "Invoice on PO",
};

export function statementLineType(l: Pick<StatementLine, "section" | "description">): StatementLineType {
  const d = l.description.trim();
  if (l.section === "credit") return /^\d{7}$/.test(d) ? "return" : "po-credit";
  return /^REA#/i.test(d) ? "shipping" : "po-invoice";
}

export interface StatementPo {
  /** Ticket #s to look up, best first ("SA-5135936-1117" → also "SA-5135936"; "…DFB" → also "…DF"). */
  ticketCandidates: string[];
  /** Branch code on the PO ("SL"), "" when there isn't one. */
  branchCode: string;
  /** Location for that code ("St. Louis"), "" when unknown. */
  branch: string;
}

/** Reads a line's Description as our PO #: ticket # + branch code (+ "-2" for another order). */
export function statementPo(description: string): StatementPo {
  const po = cleanStatementPo(description);
  const parts = po.split("-");
  let at = -1;
  for (let k = parts.length - 1; k > 0; k--) {
    if (CODE_TO_BRANCH[parts[k]]) {
      at = k;
      break;
    }
  }
  if (at < 0) return { ticketCandidates: [], branchCode: "", branch: "" };
  const code = parts[at];
  const head = parts.slice(0, at);
  const cands: string[] = [];
  const push = (t: string) => {
    if (t && !cands.includes(t)) cands.push(t);
  };
  push(head.join("-"));
  // "26001274446DFB" → "26001274446DF", "26001378835HSB" → "26001378835HS"
  if (/(DF|HS)B$/.test(head[head.length - 1] ?? "")) push([...head.slice(0, -1), head[head.length - 1].slice(0, -1)].join("-"));
  // "SA-5135936-1117" → "SA-5135936"
  if (head.length >= 3) push(head.slice(0, -1).join("-"));
  return { ticketCandidates: cands, branchCode: code, branch: CODE_TO_BRANCH[code] ?? "" };
}

// ── Tying lines to AHS ─────────────────────────────────────────────────

/** An AHS part line (parts table) that can carry a statement document #. */
export interface StatementPartRef {
  id: string;
  ticketId: string | null;
  partNo: string;
  status: string;
  /** "79116297-6": Marcone's invoice # then the line. */
  invoiceNo: string;
  creditNo: string;
  raNo: string;
  /** For the part invoices list (partInvoiceRows): when it was invoiced / ordered, the API's credit stamp and source, cost. */
  invoiceDate?: string;
  poDate?: string;
  creditedAt?: string;
  creditSource?: string;
  creditAmount?: number | null;
  description?: string;
  price?: number;
  qty?: number;
}

export interface StatementTicketRef {
  id: string;
  ticketNo: string;
  location: string;
  status: string;
}

export interface StatementLineMatch {
  /** The line's ticket(s) in AHS: from the part lines below, else from the PO #. */
  tickets: StatementTicketRef[];
  /** AHS part lines carrying this line's invoice # (invoices), credit # (credits) or RA #. */
  parts: StatementPartRef[];
  partVia: "invoice" | "credit" | "ra" | null;
  /** The ticket's branch, else the PO's branch code's; "" when neither. */
  branch: string;
}

/** "79116297-6" → "79116297". */
export const statementInvoiceKey = (s: string) => (s ?? "").trim().split("-")[0].trim();

/** A ticket's branch, or "" when it isn't one ("Unknown" on 40 tickets, 12/15) — the PO code's branch is used then. */
export const realBranch = (b: string | null | undefined) => {
  const t = String(b ?? "").trim();
  return /^(unknown|n\/?a|none|tbd|-+|\?+)$/i.test(t) ? "" : t;
};

export const statementLineKey = (l: Pick<StatementLine, "section" | "lineNo">) => `${l.section}:${l.lineNo}`;

/** Every ticket # worth looking up for these lines (from their PO #s). */
export function statementTicketCandidates(lines: Pick<StatementLine, "description">[]): string[] {
  const out = new Set<string>();
  for (const l of lines) for (const t of statementPo(l.description).ticketCandidates) out.add(t);
  return [...out];
}

/**
 * Ties each line to AHS: invoices by the part line's invoice # (before its
 * "-line"), credits by the part line's Credit #, RA lines by the part's
 * RA #; the ticket comes from those part lines, else from the PO #.
 * ticketsByNo is keyed by upper-case ticket #.
 */
export function matchStatementLines(
  lines: StatementLine[],
  parts: StatementPartRef[],
  ticketsByNo: Map<string, StatementTicketRef>,
  ticketsById: Map<string, StatementTicketRef>,
): Map<string, StatementLineMatch> {
  const index = (key: (p: StatementPartRef) => string) => {
    const m = new Map<string, StatementPartRef[]>();
    for (const p of parts) {
      const k = key(p);
      if (!k) continue;
      const list = m.get(k);
      if (list) list.push(p);
      else m.set(k, [p]);
    }
    return m;
  };
  const byInvoice = index((p) => statementInvoiceKey(p.invoiceNo));
  const byCredit = index((p) => statementInvoiceKey(p.creditNo));
  const byRa = index((p) => (/^\d{7}$/.test(p.raNo.trim()) ? p.raNo.trim() : ""));

  const out = new Map<string, StatementLineMatch>();
  for (const l of lines) {
    let ps: StatementPartRef[] = [];
    let via: StatementLineMatch["partVia"] = null;
    const own = (l.section === "invoice" ? byInvoice : byCredit).get(l.documentNo) ?? [];
    if (own.length) {
      ps = own;
      via = l.section === "invoice" ? "invoice" : "credit";
    } else {
      const ra = statementRaNo(l.description);
      const byRaNo = ra ? byRa.get(ra) ?? [] : [];
      if (byRaNo.length) {
        ps = byRaNo;
        via = "ra";
      }
    }
    const tickets: StatementTicketRef[] = [];
    for (const p of ps) {
      const t = p.ticketId ? ticketsById.get(p.ticketId) : undefined;
      if (t && !tickets.some((x) => x.id === t.id)) tickets.push(t);
    }
    const po = statementPo(l.description);
    if (!tickets.length) {
      for (const c of po.ticketCandidates) {
        const t = ticketsByNo.get(c.toUpperCase());
        if (t) {
          tickets.push(t);
          break;
        }
      }
    }
    out.set(statementLineKey(l), { tickets, parts: ps, partVia: via, branch: realBranch(tickets[0]?.location) || po.branch });
  }
  // A line that only names an RA # (an REA# shipping charge, a returned-part credit) with no
  // ticket of its own takes the ticket / branch another line with the same RA # was tied to.
  const tiedByRa = new Map<string, StatementLineMatch>();
  for (const l of lines) {
    const ra = statementRaNo(l.description);
    const m = out.get(statementLineKey(l));
    if (ra && m && m.tickets.length && !tiedByRa.has(ra)) tiedByRa.set(ra, m);
  }
  for (const l of lines) {
    const ra = statementRaNo(l.description);
    const m = out.get(statementLineKey(l));
    const from = ra ? tiedByRa.get(ra) : undefined;
    if (m && from && !m.tickets.length) out.set(statementLineKey(l), { ...m, tickets: from.tickets, branch: m.branch || from.branch });
  }
  return out;
}

// ── Credits lined up with invoices ──────────────────────────────────────

/** How a credit was lined up with an invoice — best first. */
export type CreditLinkVia = "part" | "ra" | "po" | "ticket";

export const CREDIT_LINK_LABEL: Record<CreditLinkVia, string> = {
  part: "same AHS part (its Credit #)",
  ra: "returned part (its RA #)",
  po: "same PO #",
  ticket: "same ticket",
};

export interface LinedUpCredit {
  credit: StatementLine;
  /** Part of the credit applied to this invoice (positive). */
  amount: number;
  via: CreditLinkVia;
}

/**
 * credited  — the credits lined up cover what's open on the invoice
 * partly    — some credit lined up, some still owed
 * none      — no credit lined up: still owed (paid or credited later, it drops off the statement)
 */
export type InvoiceCreditState = "credited" | "partly" | "none";

export const INVOICE_CREDIT_STATE_LABEL: Record<InvoiceCreditState, string> = {
  credited: "Credited",
  partly: "Partly credited",
  none: "Not credited",
};

export interface InvoiceLineup {
  invoice: StatementLine;
  credits: LinedUpCredit[];
  /** Credit lined up (positive). */
  credited: number;
  /** Open on the invoice less the credit lined up — never below 0. */
  remaining: number;
  state: InvoiceCreditState;
}

export interface CreditLineupResult {
  /** Every invoice on a PO (shipping charges aren't lined up), by statementLineKey. */
  invoices: Map<string, InvoiceLineup>;
  /** Credit still not lined up with any invoice (positive), by the credit's statementLineKey. */
  creditLeft: Map<string, number>;
  /** The invoices each credit was lined up with, by the credit's statementLineKey. */
  creditTo: Map<string, { invoice: StatementLine; amount: number; via: CreditLinkVia }[]>;
}

const LINK_RANK: Record<CreditLinkVia, number> = { part: 0, ra: 1, po: 2, ticket: 3 };

/**
 * Lines up the open credits with the open invoices they belong to:
 *   part    the invoice's AHS part line carries the credit's Credit #
 *   ra      the invoice's AHS part line carries the RA # a returned-part credit is for
 *   po      same PO # (ticket # + branch code) on both
 *   ticket  both tie to the same AHS ticket
 * Each credit's amount is used once: the best links first, then oldest
 * invoice / oldest credit first, never more than what's open on the invoice.
 * `matches` comes from matchStatementLines (an empty map lines up by PO # only).
 */
export function lineUpCredits(lines: StatementLine[], matches: Map<string, StatementLineMatch>): CreditLineupResult {
  const invoices = lines.filter((l) => statementLineType(l) === "po-invoice");
  const credits = lines.filter((l) => l.section === "credit");
  const left = new Map<string, number>(credits.map((c) => [statementLineKey(c), round2(Math.abs(c.openAmount))]));
  const owed = new Map<string, number>(invoices.map((i) => [statementLineKey(i), round2(Math.max(0, i.openAmount))]));

  const group = <T,>(items: T[], keys: (t: T) => string[]) => {
    const m = new Map<string, T[]>();
    for (const t of items) for (const k of new Set(keys(t))) if (k) (m.get(k) ?? m.set(k, []).get(k)!).push(t);
    return m;
  };
  const creditsByDoc = group(credits, (c) => [c.documentNo.trim()]);
  const creditsByRa = group(credits, (c) => [statementLineType(c) === "return" ? statementRaNo(c.description) ?? "" : ""]);
  const creditsByPo = group(credits, (c) => [statementLineType(c) === "po-credit" ? cleanStatementPo(c.description) : ""]);
  const creditsByTicket = group(credits, (c) => matches.get(statementLineKey(c))?.tickets.map((t) => t.id) ?? []);

  type Link = { inv: StatementLine; cr: StatementLine; via: CreditLinkVia };
  const links = new Map<string, Link>(); // best link per invoice + credit
  const add = (inv: StatementLine, cr: StatementLine, via: CreditLinkVia) => {
    const k = `${statementLineKey(inv)}|${statementLineKey(cr)}`;
    const had = links.get(k);
    if (!had || LINK_RANK[via] < LINK_RANK[had.via]) links.set(k, { inv, cr, via });
  };
  for (const inv of invoices) {
    const m = matches.get(statementLineKey(inv));
    const ownParts = m?.partVia === "invoice" ? m.parts : [];
    for (const p of ownParts) {
      const doc = statementInvoiceKey(p.creditNo);
      if (doc) for (const cr of creditsByDoc.get(doc) ?? []) add(inv, cr, "part");
      const ra = /^\d{7}$/.test(p.raNo.trim()) ? p.raNo.trim() : "";
      if (ra) for (const cr of creditsByRa.get(ra) ?? []) add(inv, cr, "ra");
    }
    const po = cleanStatementPo(inv.description);
    if (po) for (const cr of creditsByPo.get(po) ?? []) add(inv, cr, "po");
    for (const t of m?.tickets ?? []) for (const cr of creditsByTicket.get(t.id) ?? []) add(inv, cr, "ticket");
  }

  const ordered = [...links.values()].sort(
    (a, b) =>
      LINK_RANK[a.via] - LINK_RANK[b.via] ||
      a.inv.docDate.localeCompare(b.inv.docDate) ||
      a.inv.lineNo - b.inv.lineNo ||
      a.cr.docDate.localeCompare(b.cr.docDate) ||
      a.cr.lineNo - b.cr.lineNo,
  );
  const applied = new Map<string, LinedUpCredit[]>();
  const creditTo = new Map<string, { invoice: StatementLine; amount: number; via: CreditLinkVia }[]>();
  for (const { inv, cr, via } of ordered) {
    const ik = statementLineKey(inv);
    const ck = statementLineKey(cr);
    const amount = round2(Math.min(owed.get(ik) ?? 0, left.get(ck) ?? 0));
    if (amount <= 0) continue;
    owed.set(ik, round2((owed.get(ik) ?? 0) - amount));
    left.set(ck, round2((left.get(ck) ?? 0) - amount));
    (applied.get(ik) ?? applied.set(ik, []).get(ik)!).push({ credit: cr, amount, via });
    (creditTo.get(ck) ?? creditTo.set(ck, []).get(ck)!).push({ invoice: inv, amount, via });
  }

  const out = new Map<string, InvoiceLineup>();
  for (const inv of invoices) {
    const k = statementLineKey(inv);
    const cs = applied.get(k) ?? [];
    const credited = round2(cs.reduce((s, c) => s + c.amount, 0));
    const remaining = round2(Math.max(0, inv.openAmount - credited));
    out.set(k, { invoice: inv, credits: cs, credited, remaining, state: remaining <= 0.005 ? "credited" : credited > 0 ? "partly" : "none" });
  }
  return { invoices: out, creditLeft: left, creditTo };
}

// ── Closed since the previous statement ─────────────────────────────────

/** paid — gone from this month's statement with no credit lined up for it; credited — a credit lined up for it is gone too. */
export type ClosedHow = "paid" | "credited";

export interface ClosedInvoice {
  /** The invoice as it was on the previous statement. */
  invoice: StatementLine;
  how: ClosedHow;
}

/**
 * Invoices open on the previous statement (same account) that are gone from
 * this one — Marcone only lists open items, so they were paid or credited.
 * "credited" when a credit lined up with it last month (by PO #) is gone too.
 */
export function closedSincePrevious(prevLines: StatementLine[], lines: StatementLine[]): ClosedInvoice[] {
  const nowDocs = new Set(lines.filter((l) => l.section === "invoice").map((l) => l.documentNo.trim()));
  const nowCredits = new Set(lines.filter((l) => l.section === "credit").map((l) => l.documentNo.trim()));
  const prev = lineUpCredits(prevLines, new Map());
  const out: ClosedInvoice[] = [];
  for (const l of prevLines) {
    if (l.section !== "invoice" || nowDocs.has(l.documentNo.trim())) continue;
    const lu = prev.invoices.get(statementLineKey(l));
    const creditGone = !!lu?.credits.some((c) => !nowCredits.has(c.credit.documentNo.trim()));
    out.push({ invoice: l, how: creditGone ? "credited" : "paid" });
  }
  return out.sort((a, b) => a.invoice.docDate.localeCompare(b.invoice.docDate) || a.invoice.lineNo - b.invoice.lineNo);
}

// ── Part invoices: sitting, returned or credited back ───────────────────

/**
 * credited  — credited back: the credit the hourly Marcone API check stamped on the part (credited_at),
 *             a Credit # / credit amount entered on it, or a credit for it on the Marcone statement
 *             (a credit document = its Credit #, or a returned-part credit for its RA #)
 * returned  — sent back (RA - … / Defective), no credit yet
 * sitting   — never used on a job (not Used / Claimed / PAID), not returned, no credit
 */
export type PartInvoiceState = "credited" | "returned" | "sitting";

export const PART_INVOICE_STATE_LABEL: Record<PartInvoiceState, string> = {
  sitting: "Sitting — not used",
  returned: "Returned — no credit yet",
  credited: "Credited back",
};

export interface PartInvoiceRow {
  part: StatementPartRef;
  state: PartInvoiceState;
  /** Days since it was invoiced (or ordered, when the invoice date is blank); null with neither. */
  days: number | null;
  /** Part price × qty. */
  value: number;
  /** Its invoice is still open on the statement being viewed. */
  invoiceOpen: boolean;
  /** The credit for it on the statement being viewed (its Credit # as the document, or its RA #), if any. */
  statementCredit: StatementLine | null;
}

const daysBetweenIso = (from: string, to: string) => Math.floor((Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000);

/** Credited back, by the part itself: the API's credit stamp, a Credit #, or a credit amount. */
export const isPartCredited = (p: StatementPartRef) => !!p.creditedAt || !!p.creditNo.trim() || (p.creditAmount ?? 0) > 0;

/**
 * Every Marcone part line with an invoice # that is sitting unused, was
 * returned, or has been credited back — by the part alone (its status and
 * its credit), not by the statement's PO #s. A used / claimed part with no
 * credit isn't listed. Not credited first, oldest first.
 */
export function partInvoiceRows(
  parts: StatementPartRef[],
  lines: StatementLine[],
  today: string,
  isUsed: (status: string) => boolean,
  isReturned: (status: string) => boolean,
): PartInvoiceRow[] {
  const openDocs = new Set(lines.filter((l) => l.section === "invoice").map((l) => l.documentNo.trim()));
  const creditByDoc = new Map<string, StatementLine>();
  const creditByRa = new Map<string, StatementLine>();
  for (const l of lines) {
    if (l.section !== "credit") continue;
    creditByDoc.set(l.documentNo.trim(), l);
    const ra = statementLineType(l) === "return" ? statementRaNo(l.description) : null;
    if (ra && !creditByRa.has(ra)) creditByRa.set(ra, l);
  }
  const rank: Record<PartInvoiceState, number> = { sitting: 0, returned: 1, credited: 2 };
  const out: PartInvoiceRow[] = [];
  for (const p of parts) {
    const inv = statementInvoiceKey(p.invoiceNo);
    if (!inv) continue;
    const ra = p.raNo.trim();
    const statementCredit = creditByDoc.get(statementInvoiceKey(p.creditNo)) ?? (/^\d{7}$/.test(ra) ? creditByRa.get(ra) ?? null : null);
    const credited = isPartCredited(p) || !!statementCredit;
    const state: PartInvoiceState | null = credited ? "credited" : isReturned(p.status) ? "returned" : isUsed(p.status) ? null : "sitting";
    if (!state) continue;
    const since = p.invoiceDate || p.poDate || "";
    out.push({
      part: p,
      state,
      days: since ? daysBetweenIso(since, today) : null,
      value: round2((p.price ?? 0) * (p.qty ?? 1)),
      invoiceOpen: openDocs.has(inv),
      statementCredit,
    });
  }
  return out.sort((a, b) => rank[a.state] - rank[b.state] || (b.days ?? -1) - (a.days ?? -1) || a.part.partNo.localeCompare(b.part.partNo));
}

/** "2026-11-01" → "November 2026". */
export function statementMonthLabel(month: string): string {
  if (!month) return "";
  const d = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1);
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}
