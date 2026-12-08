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
    out.set(statementLineKey(l), { tickets, parts: ps, partVia: via, branch: tickets[0]?.location || po.branch });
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

/** "2026-11-01" → "November 2026". */
export function statementMonthLabel(month: string): string {
  if (!month) return "";
  const d = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)) - 1, 1);
  return d.toLocaleDateString("en-US", { month: "long", year: "numeric" });
}
