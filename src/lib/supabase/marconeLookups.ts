/**
 * Marcone's answers saved for the Marcone Statement cross-check (migration
 * 0529): RAs and invoice lookups. Read by RA # / invoice #, written only
 * through marcone_lookups_save(). Rules: lib/marconeCrossCheck.ts.
 */
import { supabase } from "./client";
import type { MarconeInvoiceInfo, MarconeRa } from "@/lib/marconeCrossCheck";

const CHUNK = 150;

export function isLookupsMigrationMissing(msg: string): boolean {
  return /marcone_(return_authorizations|invoice_lookups|lookups_save)/.test(msg) && /does not exist|schema cache|not find/i.test(msg);
}

const withHint = (msg: string) => (isLookupsMigrationMissing(msg) ? "The Marcone cross-check needs migration 0529 — run it in the Supabase SQL Editor first." : msg);

const str = (v: unknown) => String(v ?? "").trim();
const numOrNull = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);

function mapRa(r: any): MarconeRa {
  return {
    raNo: str(r.ra_no),
    found: r.found !== false,
    enteredDate: str(r.entered_date),
    status: str(r.status),
    trackingNo: str(r.tracking_no),
    referenceNo: str(r.reference_no),
    items: arr(r.items).map((it) => ({
      invoiceNo: str(it.invoice_no),
      lineNo: Number(it.line_no) || 0,
      make: str(it.make),
      partNo: str(it.part_no),
      description: str(it.description),
      returned: Number(it.returned) || 0,
      reason: str(it.reason),
      price: Number(it.price) || 0,
      creditMemo: str(it.credit_memo),
      creditMemoDate: str(it.credit_memo_date),
      approved: !!it.approved,
      rejectReason: str(it.reject_reason),
    })),
    lookedUpAt: str(r.looked_up_at),
  };
}

function mapInvoice(r: any): MarconeInvoiceInfo {
  return {
    invoiceNo: str(r.invoice_no),
    found: r.found !== false,
    error: str(r.error),
    poNumber: str(r.po_number),
    shipToCity: str(r.ship_to_city),
    shipToState: str(r.ship_to_state),
    deliveryCharge: numOrNull(r.delivery_charge),
    salesTax: numOrNull(r.sales_tax),
    totalCharge: numOrNull(r.total_charge),
    shippingMethod: str(r.shipping_method),
    warehouse: str(r.warehouse),
    orderDate: str(r.order_date),
    invoiceDate: str(r.invoice_date),
    status: str(r.status),
    items: arr(r.items).map((it) => ({
      partNo: str(it.part_no),
      description: str(it.description),
      ordered: Number(it.ordered) || 0,
      shipped: Number(it.shipped) || 0,
      returned: Number(it.returned) || 0,
      price: numOrNull(it.price),
      billedPrice: numOrNull(it.billed_price),
      status: str(it.status),
    })),
    lookedUpAt: str(r.looked_up_at),
  };
}

const uniq = (xs: string[]) => [...new Set(xs.map((x) => x.trim()).filter(Boolean))];

/** Saved RAs for these RA #s (read-only). Throws (with the migration hint) when 0529 hasn't been run. */
export async function getMarconeRas(raNos: string[]): Promise<Map<string, MarconeRa>> {
  const out = new Map<string, MarconeRa>();
  const want = uniq(raNos);
  for (let i = 0; i < want.length; i += CHUNK) {
    const { data, error } = await supabase.from("marcone_return_authorizations").select("*").in("ra_no", want.slice(i, i + CHUNK));
    if (error) throw new Error(withHint(error.message));
    for (const r of data ?? []) out.set(str(r.ra_no), mapRa(r));
  }
  return out;
}

/** Saved invoice lookups for these invoice #s (read-only). */
export async function getMarconeInvoices(invoiceNos: string[]): Promise<Map<string, MarconeInvoiceInfo>> {
  const out = new Map<string, MarconeInvoiceInfo>();
  const want = uniq(invoiceNos);
  for (let i = 0; i < want.length; i += CHUNK) {
    const { data, error } = await supabase.from("marcone_invoice_lookups").select("*").in("invoice_no", want.slice(i, i + CHUNK));
    if (error) throw new Error(withHint(error.message));
    for (const r of data ?? []) out.set(str(r.invoice_no), mapInvoice(r));
  }
  return out;
}

/** invoice # → the PO # printed for it on any saved statement (read-only). */
export async function getStatementPosByInvoice(invoiceNos: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const want = uniq(invoiceNos);
  for (let i = 0; i < want.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("distributor_statement_lines")
      .select("document_no, description")
      .eq("section", "invoice")
      .in("document_no", want.slice(i, i + CHUNK));
    if (error) throw new Error(error.message);
    for (const r of data ?? []) {
      const d = str(r.description);
      if (d && !/^REA#/i.test(d)) out.set(str(r.document_no), d);
    }
  }
  return out;
}

/** Saves Marcone's answers (insert or refresh; a "not found" never replaces a found one). */
export async function saveMarconeLookups(ras: MarconeRa[], invoices: MarconeInvoiceInfo[]): Promise<{ ras: number; invoices: number }> {
  if (!ras.length && !invoices.length) return { ras: 0, invoices: 0 };
  const { data, error } = await supabase.rpc("marcone_lookups_save", {
    p_ras: ras.map((r) => ({
      ra_no: r.raNo,
      found: r.found,
      entered_date: r.enteredDate || null,
      status: r.status,
      tracking_no: r.trackingNo,
      reference_no: r.referenceNo,
      items: r.items.map((it) => ({
        invoice_no: it.invoiceNo,
        line_no: it.lineNo,
        make: it.make,
        part_no: it.partNo,
        description: it.description,
        returned: it.returned,
        reason: it.reason,
        price: it.price,
        credit_memo: it.creditMemo,
        credit_memo_date: it.creditMemoDate || null,
        approved: it.approved,
        reject_reason: it.rejectReason,
      })),
    })),
    p_invoices: invoices.map((v) => ({
      invoice_no: v.invoiceNo,
      found: v.found,
      error: v.error,
      po_number: v.poNumber,
      ship_to_city: v.shipToCity,
      ship_to_state: v.shipToState,
      delivery_charge: v.deliveryCharge,
      sales_tax: v.salesTax,
      total_charge: v.totalCharge,
      shipping_method: v.shippingMethod,
      warehouse: v.warehouse,
      order_date: v.orderDate || null,
      invoice_date: v.invoiceDate || null,
      status: v.status,
      items: v.items.map((it) => ({
        part_no: it.partNo,
        description: it.description,
        ordered: it.ordered,
        shipped: it.shipped,
        returned: it.returned,
        price: it.price,
        billed_price: it.billedPrice,
        status: it.status,
      })),
    })),
  });
  if (error) throw new Error(withHint(error.message));
  const r = (data ?? {}) as { ras?: number; invoices?: number };
  return { ras: Number(r.ras) || 0, invoices: Number(r.invoices) || 0 };
}
