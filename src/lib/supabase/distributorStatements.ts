/** Marcone statements (migration 0508) — Claims → Marcone Statement. Rules: lib/distributorStatement.ts. */
import { supabase } from "./client";
import type { ParsedStatement, StatementLine, StatementPartRef, StatementTicketRef } from "@/lib/distributorStatement";

export interface SavedStatement {
  id: string;
  distributor: string;
  accountNo: string;
  statementMonth: string;
  title: string;
  creditsApplyDate: string;
  creditsTotal: number;
  balanceDueDate: string;
  balanceDue: number;
  invoicesTotal: number;
  creditCount: number;
  invoiceCount: number;
  agedAsOf: string;
  aged: { d30: number; d60: number; d90: number; d120: number; d120plus: number } | null;
  fileName: string;
  uploadedByName: string;
  uploadedAt: string;
}

const PAGE = 1000;

export function isStatementMigrationMissing(msg: string): boolean {
  return /distributor_statement/.test(msg) && /does not exist|schema cache|not find/i.test(msg);
}

const withHint = (msg: string) =>
  isStatementMigrationMissing(msg) ? "Marcone Statement needs migration 0508 — run it in the Supabase SQL Editor first." : msg;

const num = (v: unknown) => Number(v) || 0;

function mapStatement(r: any): SavedStatement {
  const aged = r.aged_30 === null && r.aged_60 === null && r.aged_90 === null ? null : { d30: num(r.aged_30), d60: num(r.aged_60), d90: num(r.aged_90), d120: num(r.aged_120), d120plus: num(r.aged_120_plus) };
  return {
    id: r.id,
    distributor: r.distributor ?? "Marcone",
    accountNo: r.account_no ?? "",
    statementMonth: r.statement_month ?? "",
    title: r.title ?? "",
    creditsApplyDate: r.credits_apply_date ?? "",
    creditsTotal: num(r.credits_total),
    balanceDueDate: r.balance_due_date ?? "",
    balanceDue: num(r.balance_due),
    invoicesTotal: num(r.invoices_total),
    creditCount: num(r.credit_count),
    invoiceCount: num(r.invoice_count),
    agedAsOf: r.aged_as_of ?? "",
    aged,
    fileName: r.file_name ?? "",
    uploadedByName: r.uploaded_by_name ?? "",
    uploadedAt: r.uploaded_at ?? "",
  };
}

/** Every saved statement, newest month first. Throws (with the migration hint) when the tables are missing. */
export async function getStatements(): Promise<SavedStatement[]> {
  const { data, error } = await supabase
    .from("distributor_statements")
    .select("*")
    .order("statement_month", { ascending: false })
    .order("account_no", { ascending: true });
  if (error) throw new Error(withHint(error.message));
  return (data ?? []).map(mapStatement);
}

/** One statement's lines, credits then invoices, in printed order. */
export async function getStatementLines(statementId: string): Promise<StatementLine[]> {
  const all: StatementLine[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("distributor_statement_lines")
      .select("section, line_no, doc_date, document_no, description, due_date, amount, open_amount, balance_due")
      .eq("statement_id", statementId)
      .order("section", { ascending: true })
      .order("line_no", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(withHint(error.message));
    for (const r of data ?? []) {
      all.push({
        section: r.section === "credit" ? "credit" : "invoice",
        lineNo: num(r.line_no),
        docDate: r.doc_date ?? "",
        documentNo: r.document_no ?? "",
        description: r.description ?? "",
        dueDate: r.due_date ?? "",
        amount: num(r.amount),
        openAmount: num(r.open_amount),
        balanceDue: num(r.balance_due),
      });
    }
    if (!data || data.length < PAGE) break;
  }
  return all;
}

/** Saves the statement with all its lines (replaces the same account + month). Returns its id. */
export async function saveStatement(p: ParsedStatement, fileName: string): Promise<string> {
  const header = {
    distributor: p.distributor,
    account_no: p.accountNo,
    statement_month: p.statementMonth,
    title: p.title,
    credits_apply_date: p.creditsApplyDate || null,
    credits_total: p.creditsTotal,
    balance_due_date: p.balanceDueDate || null,
    balance_due: p.balanceDue,
    invoices_total: p.invoicesListedTotal ?? p.lines.filter((l) => l.section === "invoice").reduce((s, l) => s + l.amount, 0),
    aged_as_of: p.agedAsOf || null,
    aged_30: p.aged?.d30 ?? null,
    aged_60: p.aged?.d60 ?? null,
    aged_90: p.aged?.d90 ?? null,
    aged_120: p.aged?.d120 ?? null,
    aged_120_plus: p.aged?.d120plus ?? null,
    file_name: fileName,
  };
  const lines = p.lines.map((l) => ({
    section: l.section,
    line_no: l.lineNo,
    doc_date: l.docDate || null,
    document_no: l.documentNo,
    description: l.description,
    due_date: l.dueDate || null,
    amount: l.amount,
    open_amount: l.openAmount,
    balance_due: l.balanceDue,
  }));
  const { data, error } = await supabase.rpc("distributor_statement_save", { p_statement: header, p_lines: lines });
  if (error) throw new Error(withHint(error.message));
  return String(data);
}

export async function deleteStatement(id: string): Promise<void> {
  const { data, error } = await supabase.from("distributor_statements").delete().eq("id", id).select("id");
  if (error) throw new Error(withHint(error.message));
  if (!data?.length) throw new Error("Not deleted — it was already removed, or you don't have access to delete it.");
}

/** Marcone part lines in AHS that carry an invoice #, Credit # or RA # (read-only). */
export async function getMarconePartRefs(): Promise<StatementPartRef[]> {
  const out: StatementPartRef[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase
      .from("parts")
      .select("id, ticket_id, part_no, part_desc, status, invoice_no, invoice_date, po_date, credit_no, ra_no, credited_at, credit_source, credit_amount, part_price, quantity")
      .ilike("part_dist", "marcone%")
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) {
      out.push({
        id: r.id,
        ticketId: r.ticket_id ?? null,
        partNo: r.part_no ?? "",
        status: r.status ?? "",
        invoiceNo: r.invoice_no ?? "",
        creditNo: r.credit_no ?? "",
        raNo: r.ra_no ?? "",
        invoiceDate: r.invoice_date ?? "",
        poDate: r.po_date ?? "",
        creditedAt: r.credited_at ?? "",
        creditSource: r.credit_source ?? "",
        creditAmount: r.credit_amount == null ? null : Number(r.credit_amount),
        description: r.part_desc ?? "",
        price: Number(r.part_price) || 0,
        qty: Number(r.quantity) || 1,
      });
    }
    if (!data || data.length < PAGE) break;
  }
  return out;
}

const mapTicket = (t: any): StatementTicketRef => ({ id: t.id, ticketNo: t.ticket_no ?? "", location: t.location ?? "", status: t.status ?? "" });

/** Tickets by ticket # (keyed upper-case) and by id (read-only). */
export async function getStatementTickets(ticketNos: string[], ticketIds: string[]): Promise<{ byNo: Map<string, StatementTicketRef>; byId: Map<string, StatementTicketRef> }> {
  const byNo = new Map<string, StatementTicketRef>();
  const byId = new Map<string, StatementTicketRef>();
  const keep = (rows: any[] | null) => {
    for (const r of rows ?? []) {
      const t = mapTicket(r);
      byNo.set(t.ticketNo.toUpperCase(), t);
      byId.set(t.id, t);
    }
  };
  const nos = Array.from(new Set(ticketNos.map((t) => t.trim()).filter(Boolean)));
  for (let i = 0; i < nos.length; i += 100) {
    const { data, error } = await supabase.from("tickets").select("id, ticket_no, location, status").in("ticket_no", nos.slice(i, i + 100));
    if (error) throw new Error(error.message);
    keep(data);
  }
  const ids = Array.from(new Set(ticketIds.filter((id) => id && !byId.has(id))));
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await supabase.from("tickets").select("id, ticket_no, location, status").in("id", ids.slice(i, i + 100));
    if (error) throw new Error(error.message);
    keep(data);
  }
  return { byNo, byId };
}
