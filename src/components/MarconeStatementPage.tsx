/**
 * Claims → Marcone Statement (custom: "marcone-statement", migration 0508).
 * Marcone's monthly CUSTOMER STATEMENT in AHS: credits to be applied,
 * balance due, aged summary, every Open Credit & Payment and Open Invoice
 * line — each tied to its AHS ticket (by the PO #) and to the AHS part
 * lines that carry its invoice # / Credit # / RA #. A month is added by
 * uploading the statement PDF; it's read in the browser, checked against
 * the statement's own totals, then saved. Rules: lib/distributorStatement.ts.
 *
 * "Check with Marcone" (0529) looks the statement's RAs and invoices up on
 * Marcone's API (read-only) and saves the answers: each REA# charge / RA
 * credit gets its branch from AHS and from Marcone, compared, and each
 * invoice its delivery charge, tax and total. Rules: lib/marconeCrossCheck.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, ChevronLeft, Download, Loader2, PackageX, RefreshCw, Search, ShieldCheck, Square, Trash2, Upload, X, XCircle } from "lucide-react";
import { toast } from "sonner";
import type { ModuleDef, SubModuleDef } from "@/lib/modules";
import { useSmartBack } from "@/hooks/useSmartBack";
import { useAuth } from "@/lib/auth";
import { BrandedLoader } from "@/components/BrandedLoader";
import { withIncludedRoles } from "@/lib/roleLabels";
import { uniqueBranches } from "@/lib/branchName";
import { distributorInvoiceRef, isReturnedPart, isUsedPart, matchInvoiceLine } from "@/lib/distributorPartClaims";
import { forgetDistributorInvoices, lookupDistributorInvoice, type DistributorInvoice } from "@/lib/distributorInvoiceCheck";
import {
  PART_INVOICE_STATE_LABEL,
  isPartCredited,
  STATEMENT_LINE_TYPE_LABEL,
  STATEMENT_ROLES,
  matchStatementLines,
  partInvoiceRows,
  parseMarconeStatement,
  round2,
  statementChecks,
  statementInvoiceKey,
  statementLineKey,
  statementLineType,
  statementMonthLabel,
  statementPo,
  statementRaNo,
  statementTicketCandidates,
  statementTotals,
  type ParsedStatement,
  type PartInvoiceRow,
  type PartInvoiceState,
  type StatementLine,
  type StatementLineMatch,
  type StatementLineType,
  type StatementPartRef,
  type StatementSection,
  type StatementTicketRef,
} from "@/lib/distributorStatement";
import {
  deleteStatement,
  getMarconePartRefs,
  getStatementLines,
  getStatements,
  getStatementTickets,
  isStatementMigrationMissing,
  saveStatement,
  type SavedStatement,
} from "@/lib/supabase/distributorStatements";
import {
  RA_BRANCH_LABEL,
  RA_REVIEW_STATES,
  branchLabel,
  invoiceCrossCheck,
  invoiceFromApi,
  invoiceNotFound,
  isRaLine,
  raBranchChecker,
  raFromApi,
  raLookupRange,
  raNotFound,
  type InvoiceCrossCheck,
  type MarconeInvoiceInfo,
  type MarconeRa,
  type RaBranchCheck,
  type RaBranchState,
} from "@/lib/marconeCrossCheck";
import { marconeFindReturnAuthorizations, marconeOrderByInvoice } from "@/lib/marconeApi";
import { getMarconeInvoices, getMarconeRas, getStatementPosByInvoice, isLookupsMigrationMissing, saveMarconeLookups } from "@/lib/supabase/marconeLookups";

const usd = (n: number) => Math.abs(n).toLocaleString("en-US", { style: "currency", currency: "USD" });
/** As printed: negatives in brackets. */
const money = (n: number) => (round2(n) < 0 ? `(${usd(n)})` : usd(n));
const mdy = (iso: string) => (iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : "");
const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;
const ROW_CAP = 400;

type Tab = StatementSection | "parts" | "branch";
/** Part invoices tab: one state, or "open" = sitting + returned (not credited yet). */
type PartFilter = "" | "open" | PartInvoiceState;
/** Which parts: invoiced in the statement's month (default), with an invoice / credit on this statement, or every month. */
type PartScope = "month" | "statement" | "all";

const PART_STATE_TONE: Record<PartInvoiceState, string> = {
  sitting: "border-amber-400/40 bg-amber-500/15 text-amber-200",
  returned: "border-violet-400/40 bg-violet-500/15 text-violet-200",
  credited: "border-emerald-400/40 bg-emerald-500/15 text-emerald-200",
};
const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
/** Live Marcone answer for one invoice (null = not asked yet). */
type ApiCheck = { loading: true } | { loading: false; invoice: DistributorInvoice };
const API_CONCURRENCY = 4; // same as Marcone & Encompass Parts
type AhsFilter = "" | "no-ticket" | "no-part";
type SortKey = "docDate" | "documentNo" | "description" | "ticket" | "branch" | "dueDate" | "amount" | "balanceDue" | "delivery";

/** A line's kind on the page: the statement's own type, or a return label once Marcone shows an invoice on a PO # is one (isReturnLabel). */
type LineKind = StatementLineType | "return-label";
const LINE_KIND_LABEL: Record<LineKind, string> = { ...STATEMENT_LINE_TYPE_LABEL, "return-label": "Return label" };

const NO_BRANCH = "(no branch)";
const branchOf = (m: StatementLineMatch | undefined) => branchLabel(m?.branch);

/** Cross-check filter: RA lines (REA# charges, RA credits) by how their branch was found; invoice lines by Marcone's answer. */
type CheckFilter = "" | "ra-confirmed" | "ra-one-side" | "ra-review" | "ra-unchecked" | "inv-flagged" | "inv-unchecked";
const CHECK_FILTER_LABEL: Record<Exclude<CheckFilter, "">, string> = {
  "ra-confirmed": "RA: AHS + Marcone agree",
  "ra-one-side": "RA: one side only",
  "ra-review": "RA: needs review",
  "ra-unchecked": "RA: not checked on Marcone",
  "inv-flagged": "Invoice: doesn't match Marcone / AHS",
  "inv-unchecked": "Invoice: not checked on Marcone",
};
const raFilterHit = (f: CheckFilter, s: RaBranchState) =>
  f === "ra-confirmed" ? s === "confirmed" : f === "ra-one-side" ? s === "ahs" || s === "marcone" : f === "ra-review" ? RA_REVIEW_STATES.includes(s) : f === "ra-unchecked" ? s === "unchecked" : false;
const RA_STATE_TONE: Record<RaBranchState, string> = {
  confirmed: "border-emerald-400/40 bg-emerald-500/15 text-emerald-200",
  ahs: "border-sky-400/40 bg-sky-500/15 text-sky-200",
  marcone: "border-sky-400/40 bg-sky-500/15 text-sky-200",
  conflict: "border-rose-400/50 bg-rose-500/15 text-rose-200",
  split: "border-rose-400/50 bg-rose-500/15 text-rose-200",
  none: "border-amber-400/40 bg-amber-500/15 text-amber-200",
  unchecked: "border-white/15 bg-white/5 text-slate-400",
};
const RA_STATE_SHORT: Record<RaBranchState, string> = {
  confirmed: "✓ AHS + Marcone",
  ahs: "AHS",
  marcone: "Marcone",
  conflict: "AHS ≠ Marcone",
  split: "2+ branches",
  none: "Review",
  unchecked: "Not checked",
};
const MARCONE_CONCURRENCY = 4;
/** "Not found" answers are asked again after a week (Marcone may have been behind). */
const NOT_FOUND_RECHECK_MS = 7 * 86_400_000;

/** Runs `work` over items a few at a time; stops taking new items once `stop()` is true. */
async function inPool<T>(items: T[], concurrency: number, stop: () => boolean, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !stop()) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
}

export function MarconeStatementPage({ mod }: { mod: ModuleDef; sub: SubModuleDef }) {
  const navigate = useNavigate();
  const goBack = useSmartBack(() => navigate({ to: "/m/$module", params: { module: mod.slug } }));
  const { role, extraRoles } = useAuth();
  const canAccess = withIncludedRoles([role, ...extraRoles]).some((r) => STATEMENT_ROLES.includes(r));

  const [statements, setStatements] = useState<SavedStatement[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [lines, setLines] = useState<StatementLine[]>([]);
  const [linesFor, setLinesFor] = useState("");
  const [parts, setParts] = useState<StatementPartRef[] | null>(null);
  const [tickets, setTickets] = useState<{ byNo: Map<string, StatementTicketRef>; byId: Map<string, StatementTicketRef> } | null>(null);
  const [loading, setLoading] = useState(true);
  const [linesLoading, setLinesLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ahsError, setAhsError] = useState<string | null>(null);
  const [needsMigration, setNeedsMigration] = useState(false);

  const [tab, setTab] = useState<Tab>("invoice");
  const [search, setSearch] = useState("");
  const [branch, setBranch] = useState("");
  const [balanceOnly, setBalanceOnly] = useState(false);
  const [ahsFilter, setAhsFilter] = useState<AhsFilter>("");
  const [typeFilter, setTypeFilter] = useState<LineKind | "">("");
  const [partFilter, setPartFilter] = useState<PartFilter>("open");
  const [partScope, setPartScope] = useState<PartScope>("month");
  const [apiChecks, setApiChecks] = useState<Record<string, ApiCheck>>({});
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 } | null>(null);
  const [showAll, setShowAll] = useState(false);

  // Marcone's saved answers for the cross-check (0529): RAs, invoice lookups, and
  // the PO # printed for an RA's original invoice on any saved statement.
  const [mRas, setMRas] = useState<Map<string, MarconeRa>>(() => new Map());
  const [mInvoices, setMInvoices] = useState<Map<string, MarconeInvoiceInfo>>(() => new Map());
  const [stmtPos, setStmtPos] = useState<Map<string, string>>(() => new Map());
  const [lookupsFor, setLookupsFor] = useState("");
  const [lookupsError, setLookupsError] = useState<string | null>(null);
  const [lookupsMissing, setLookupsMissing] = useState(false);
  const [mCheck, setMCheck] = useState<null | { phase: "ras" | "invoices"; done: number; total: number; failed: number }>(null);
  const stopCheck = useRef(false);
  const [checkFilter, setCheckFilter] = useState<CheckFilter>("");

  const fileInput = useRef<HTMLInputElement>(null);
  const [upload, setUpload] = useState<{ fileName: string; reading: boolean; parsed?: ParsedStatement; error?: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const selected = statements.find((s) => s.id === selectedId) ?? null;

  const load = async (pick?: string) => {
    setLoading(true);
    setError(null);
    try {
      const list = await getStatements();
      setStatements(list);
      setNeedsMigration(false);
      setSelectedId((cur) => {
        const want = pick ?? cur;
        return list.some((s) => s.id === want) ? want : list[0]?.id ?? "";
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setNeedsMigration(isStatementMigrationMissing(msg) || /migration 0508/.test(msg));
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (canAccess) void load();
    else setLoading(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canAccess]);

  // The selected statement's lines, then the AHS part lines + tickets they tie to.
  useEffect(() => {
    if (!selectedId) {
      setLines([]);
      setLinesFor("");
      return;
    }
    let cancelled = false;
    (async () => {
      setLinesLoading(true);
      setTickets(null);
      setAhsError(null);
      try {
        const ls = await getStatementLines(selectedId);
        if (cancelled) return;
        setLines(ls);
        setLinesFor(selectedId);
        setShowAll(false);
        try {
          const ps = parts ?? (await getMarconePartRefs());
          if (cancelled) return;
          if (!parts) setParts(ps);
          const docs = new Set(ls.map((l) => l.documentNo));
          const ras = new Set(ls.map((l) => statementRaNo(l.description)).filter(Boolean) as string[]);
          // Every part with an invoice #, Credit # or RA # — the RA cross-check reaches parts on other statements' invoices.
          const ticketIds = ps
            .filter((p) => docs.has(statementInvoiceKey(p.invoiceNo)) || docs.has(statementInvoiceKey(p.creditNo)) || ras.has(p.raNo.trim()) || !!statementInvoiceKey(p.invoiceNo) || !!p.creditNo.trim() || !!p.raNo.trim())
            .map((p) => p.ticketId)
            .filter(Boolean) as string[];
          const t = await getStatementTickets(statementTicketCandidates(ls), ticketIds);
          if (!cancelled) setTickets(t);
        } catch (e) {
          if (!cancelled) setAhsError(e instanceof Error ? e.message : String(e));
        }
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (!cancelled) setLinesLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // Marcone's saved answers for this statement's lines (read-only; nothing is asked of Marcone here).
  useEffect(() => {
    if (!linesFor || linesFor !== selectedId) return;
    let cancelled = false;
    const ls = lines;
    (async () => {
      try {
        const ras = await getMarconeRas(ls.filter(isRaLine).map((l) => statementRaNo(l.description) ?? ""));
        const raInvoices = [...ras.values()].flatMap((r) => r.items.map((i) => i.invoiceNo)).filter(Boolean);
        const lineInvoices = ls.filter((l) => statementLineType(l) === "po-invoice").map((l) => statementInvoiceKey(l.documentNo));
        const invoices = await getMarconeInvoices([...lineInvoices, ...raInvoices]);
        const pos = await getStatementPosByInvoice(raInvoices.filter((i) => !invoices.get(i)?.found));
        if (cancelled) return;
        setMRas(ras);
        setMInvoices(invoices);
        setStmtPos(pos);
        setLookupsError(null);
        setLookupsMissing(false);
        setLookupsFor(linesFor);
      } catch (e) {
        if (cancelled) return;
        const msg = e instanceof Error ? e.message : String(e);
        setLookupsMissing(isLookupsMigrationMissing(msg) || /migration 0529/.test(msg));
        setLookupsError(msg);
        setLookupsFor(linesFor);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [linesFor, selectedId]);

  const matches = useMemo(
    () => (parts && tickets ? matchStatementLines(lines, parts, tickets.byNo, tickets.byId) : new Map<string, StatementLineMatch>()),
    [lines, parts, tickets],
  );
  const ahsReady = !!(parts && tickets);

  // Each REA# charge / RA credit: its branch from AHS and from Marcone, compared (lib/marconeCrossCheck.ts).
  const raChecks = useMemo(() => {
    const out = new Map<string, RaBranchCheck>();
    if (!parts || !tickets) return out;
    const check = raBranchChecker({ ras: mRas, invoices: mInvoices, statementPos: stmtPos, parts, ticketsById: tickets.byId });
    for (const l of lines) {
      const ra = isRaLine(l) ? statementRaNo(l.description) : null;
      if (ra) out.set(statementLineKey(l), check(ra, matches.get(statementLineKey(l))));
    }
    return out;
  }, [lines, matches, parts, tickets, mRas, mInvoices, stmtPos]);
  // Each invoice on a PO: Marcone's answer (delivery charge, tax, total, PO #) and what doesn't match.
  const invoiceChecks = useMemo(() => {
    const out = new Map<string, InvoiceCrossCheck>();
    for (const l of lines) {
      if (statementLineType(l) !== "po-invoice") continue;
      const k = statementLineKey(l);
      out.set(k, invoiceCrossCheck(l, matches.get(k), mInvoices.get(statementInvoiceKey(l.documentNo))));
    }
    return out;
  }, [lines, matches, mInvoices]);
  /** The branch a line counts under: an RA line's agreed branch, else the AHS ticket's, else the PO code's. */
  const lineBranch = useCallback(
    (l: StatementLine) => {
      const k = statementLineKey(l);
      const rc = raChecks.get(k);
      return rc ? rc.branch : branchOf(matches.get(k));
    },
    [raChecks, matches],
  );
  const kindOf = useCallback((l: StatementLine): LineKind => (invoiceChecks.get(statementLineKey(l))?.returnLabel ? "return-label" : statementLineType(l)), [invoiceChecks]);
  const totals = useMemo(() => statementTotals(lines), [lines]);

  // Marcone parts with an invoice # that are sitting unused, were returned, or have been credited back (by the part itself).
  const allPartRows = useMemo(
    () => (parts && tickets ? partInvoiceRows(parts, lines, todayIso(), isUsedPart, isReturnedPart) : []),
    [parts, tickets, lines],
  );
  // Scoped to the statement: by default only parts invoiced in its month (ordered that month when there's no invoice date).
  const statementYm = selected?.statementMonth.slice(0, 7) ?? "";
  const monthName = selected ? statementMonthLabel(selected.statementMonth).split(" ")[0] : "";
  const partRows = useMemo(
    () =>
      allPartRows.filter((r) =>
        partScope === "all" ? true : partScope === "statement" ? r.invoiceOpen || !!r.statementCredit : (r.part.invoiceDate || r.part.poDate || "").slice(0, 7) === statementYm,
      ),
    [allPartRows, partScope, statementYm],
  );
  const partTotals = useMemo(() => {
    const t: Record<PartInvoiceState, { count: number; value: number }> = { sitting: { count: 0, value: 0 }, returned: { count: 0, value: 0 }, credited: { count: 0, value: 0 } };
    for (const r of partRows) {
      t[r.state].count++;
      t[r.state].value = round2(t[r.state].value + r.value);
    }
    return t;
  }, [partRows]);
  const notCreditedParts = partTotals.sitting.count + partTotals.returned.count;
  const notCreditedValue = round2(partTotals.sitting.value + partTotals.returned.value);

  // "Check on Marcone": the invoice looked up live on Marcone's API (read-only), a few at a time.
  const apiInFlight = useRef(new Set<string>());
  const runApiChecks = async (refs: string[], again = false) => {
    if (again) {
      forgetDistributorInvoices(refs.map((r) => `Marcone|${r}`));
      setApiChecks((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !refs.includes(k))));
    }
    const todo = [...new Set(refs)].filter((r) => r && !apiInFlight.current.has(r) && (again || !apiChecks[r]));
    if (!todo.length) return;
    todo.forEach((r) => apiInFlight.current.add(r));
    setApiChecks((prev) => ({ ...prev, ...Object.fromEntries(todo.map((r) => [r, { loading: true } as ApiCheck])) }));
    let next = 0;
    const worker = async () => {
      while (next < todo.length) {
        const ref = todo[next++];
        const invoice = await lookupDistributorInvoice("Marcone", ref);
        apiInFlight.current.delete(ref);
        setApiChecks((prev) => ({ ...prev, [ref]: { loading: false, invoice } }));
      }
    };
    await Promise.all(Array.from({ length: Math.min(API_CONCURRENCY, todo.length) }, worker));
  };
  const notInAhs = useMemo(() => (ahsReady ? lines.filter((l) => !matches.get(statementLineKey(l))?.tickets.length) : []), [ahsReady, lines, matches]);
  const notInAhsTotals = useMemo(() => statementTotals(notInAhs), [notInAhs]);
  // Credits for returned parts: the Description is the RA # (Marcone's Return Authorization).
  const returns = useMemo(() => {
    const ls = lines.filter((l) => statementLineType(l) === "return");
    const ras = new Set(ls.map((l) => l.description.trim()));
    const onAhs = new Set(ls.filter((l) => matches.get(statementLineKey(l))?.parts.length).map((l) => l.description.trim()));
    return { count: ls.length, amount: round2(ls.reduce((s, l) => s + l.openAmount, 0)), ras: ras.size, onAhs: onAhs.size };
  }, [lines, matches]);
  // Shipping charges (REA# + the RA #) — what returns cost us in shipping. Per branch when
  // the RA # ties to a ticket (an AHS part with it, or the same RA's returned-part credit).
  const shipping = useMemo(() => {
    const byBranchShip = new Map<string, { amount: number; count: number }>();
    const states: Record<RaBranchState, number> = { confirmed: 0, ahs: 0, marcone: 0, conflict: 0, split: 0, none: 0, unchecked: 0 };
    let amount = 0;
    let tied = 0;
    for (const l of lines) {
      if (statementLineType(l) !== "shipping") continue;
      const b = lineBranch(l) || NO_BRANCH;
      if (b !== NO_BRANCH) tied++;
      const rc = raChecks.get(statementLineKey(l));
      if (rc) states[rc.state]++;
      amount += l.openAmount;
      const g = byBranchShip.get(b) ?? { amount: 0, count: 0 };
      g.amount += l.openAmount;
      g.count++;
      byBranchShip.set(b, g);
    }
    const count = [...byBranchShip.values()].reduce((s, g) => s + g.count, 0);
    const review = states.conflict + states.split + states.none;
    return { amount: round2(amount), count, tied, byBranch: byBranchShip, states, review };
  }, [lines, lineBranch, raChecks]);
  const shippingHere = branch ? shipping.byBranch.get(branch) ?? { amount: 0, count: 0 } : { amount: shipping.amount, count: shipping.count };

  // Delivery charges on this statement's invoices, from Marcone's invoice lookups (the statement prints one total per invoice).
  const delivery = useMemo(() => {
    const byBranchDel = new Map<string, { amount: number; count: number }>();
    let invoices = 0;
    let checked = 0;
    let found = 0;
    let flagged = 0;
    let amount = 0;
    let tax = 0;
    const labels = { count: 0, amount: 0, byBranch: new Map<string, { amount: number; count: number }>() };
    for (const l of lines) {
      if (statementLineType(l) !== "po-invoice") continue;
      invoices++;
      const c = invoiceChecks.get(statementLineKey(l));
      if (c?.flags.length) flagged++;
      if (!c?.info) continue;
      checked++;
      if (!c.info.found) continue;
      found++;
      if (c.returnLabel) {
        // A return label's charge is the label — not delivery of parts, not an REA# charge.
        const lb = lineBranch(l) || NO_BRANCH;
        const lg = labels.byBranch.get(lb) ?? { amount: 0, count: 0 };
        lg.amount += c.info.deliveryCharge ?? 0;
        lg.count++;
        labels.byBranch.set(lb, lg);
        labels.count++;
        labels.amount += c.info.deliveryCharge ?? 0;
        continue;
      }
      const d = c.info.deliveryCharge ?? 0;
      amount += d;
      tax += c.info.salesTax ?? 0;
      const b = lineBranch(l) || NO_BRANCH;
      const g = byBranchDel.get(b) ?? { amount: 0, count: 0 };
      g.amount += d;
      g.count++;
      byBranchDel.set(b, g);
    }
    return { invoices, checked, found, flagged, amount: round2(amount), tax: round2(tax), byBranch: byBranchDel, parts: found - labels.count, labels: { ...labels, amount: round2(labels.amount) } };
  }, [lines, invoiceChecks, lineBranch]);
  const deliveryHere = branch ? delivery.byBranch.get(branch) ?? { amount: 0, count: 0 } : { amount: delivery.amount, count: delivery.parts };
  const labelsHere = branch ? delivery.labels.byBranch.get(branch) ?? { amount: 0, count: 0 } : { amount: delivery.labels.amount, count: delivery.labels.count };

  const branchOptions = useMemo(() => {
    const set = new Set<string>();
    for (const l of lines) set.add(lineBranch(l) || NO_BRANCH);
    return [...set].sort((a, b) => (a === NO_BRANCH ? 1 : b === NO_BRANCH ? -1 : a.localeCompare(b)));
  }, [lines, lineBranch]);

  const sectionLines = useMemo(() => lines.filter((l) => l.section === tab), [lines, tab]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = sectionLines.filter((l) => {
      const k = statementLineKey(l);
      const m = matches.get(k);
      if (balanceOnly && round2(l.balanceDue) === 0) return false;
      if (typeFilter && kindOf(l) !== typeFilter) return false;
      if (branch && (lineBranch(l) || NO_BRANCH) !== branch) return false;
      if (ahsFilter === "no-ticket" && (!ahsReady || m?.tickets.length)) return false;
      if (ahsFilter === "no-part" && (!ahsReady || m?.parts.length)) return false;
      if (checkFilter) {
        const rc = raChecks.get(k);
        const ic = invoiceChecks.get(k);
        if (checkFilter.startsWith("ra-") ? !rc || !raFilterHit(checkFilter, rc.state) : checkFilter === "inv-flagged" ? !ic?.flags.length : !ic || !!ic.info) return false;
      }
      if (!q) return true;
      const rc = raChecks.get(k);
      return [
        l.documentNo,
        l.description,
        mdy(l.docDate),
        ...(m?.tickets.map((t) => t.ticketNo) ?? []),
        ...(m?.parts.map((p) => p.partNo) ?? []),
        ...(rc?.ra?.items.map((i) => i.invoiceNo) ?? []),
        invoiceChecks.get(k)?.info?.poNumber ?? "",
      ].some((v) => v.toLowerCase().includes(q));
    });
    if (!sort) return filtered;
    const val = (l: StatementLine): string | number => {
      const m = matches.get(statementLineKey(l));
      if (sort.key === "ticket") return m?.tickets[0]?.ticketNo ?? "";
      if (sort.key === "branch") return lineBranch(l);
      if (sort.key === "delivery") {
        const c = invoiceChecks.get(statementLineKey(l));
        return c && !c.returnLabel ? c.info?.deliveryCharge ?? -1 : -1;
      }
      return l[sort.key];
    };
    return [...filtered].sort((a, b) => {
      const va = val(a);
      const vb = val(b);
      const c = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb), undefined, { numeric: true });
      return c * sort.dir || a.lineNo - b.lineNo;
    });
  }, [sectionLines, matches, ahsReady, search, branch, balanceOnly, ahsFilter, typeFilter, sort, checkFilter, raChecks, invoiceChecks, lineBranch, kindOf]);
  const shownTotals = useMemo(() => statementTotals(shown), [shown]);
  const shownDelivery = useMemo(
    () =>
      round2(
        shown.reduce((s, l) => {
          const c = invoiceChecks.get(statementLineKey(l));
          return s + (c && !c.returnLabel ? c.info?.deliveryCharge ?? 0 : 0);
        }, 0),
      ),
    [shown, invoiceChecks],
  );
  const visibleRows = showAll ? shown : shown.slice(0, ROW_CAP);

  const byBranch = useMemo(() => {
    const m = new Map<string, { invoices: number; invoiceAmt: number; balanceDue: number; shipping: number; shippingCount: number; credits: number; creditAmt: number }>();
    for (const l of lines) {
      const b = lineBranch(l) || NO_BRANCH;
      const g = m.get(b) ?? { invoices: 0, invoiceAmt: 0, balanceDue: 0, shipping: 0, shippingCount: 0, credits: 0, creditAmt: 0 };
      if (l.section === "invoice") {
        g.invoices++;
        g.invoiceAmt += l.openAmount;
        g.balanceDue += l.balanceDue;
        if (statementLineType(l) === "shipping") {
          g.shipping += l.openAmount;
          g.shippingCount++;
        }
      } else {
        g.credits++;
        g.creditAmt += l.openAmount;
      }
      m.set(b, g);
    }
    return [...m.entries()]
      .map(([b, g]) => ({
        branch: b,
        ...g,
        delivery: round2(delivery.byBranch.get(b)?.amount ?? 0),
        deliveryCount: delivery.byBranch.get(b)?.count ?? 0,
        labels: round2(delivery.labels.byBranch.get(b)?.amount ?? 0),
        labelCount: delivery.labels.byBranch.get(b)?.count ?? 0,
      }))
      .sort((a, b) => (a.branch === NO_BRANCH ? 1 : b.branch === NO_BRANCH ? -1 : b.invoiceAmt - a.invoiceAmt));
  }, [lines, lineBranch, delivery]);

  // ── Check with Marcone (read-only lookups; the answers are saved for everyone, 0529) ──
  // 1. RAs on this statement's REA# charges / RA credits: one date-range lookup, then one at a time for any older RA.
  // 2. Invoices: each RA's original invoices whose PO # isn't known yet, then every invoice on the statement (delivery charge).
  const toCheck = useMemo(() => {
    const raNos = [...new Set(lines.filter(isRaLine).map((l) => statementRaNo(l.description) ?? "").filter(Boolean))];
    const stale = (i: MarconeInvoiceInfo | undefined) => !i || (!i.found && Date.now() - Date.parse(i.lookedUpAt || "") > NOT_FOUND_RECHECK_MS);
    const raInvoices = [...new Set([...raChecks.values()].flatMap((c) => c.invoicesToLookUp))];
    const lineInvoices = [...new Set(lines.filter((l) => statementLineType(l) === "po-invoice").map((l) => statementInvoiceKey(l.documentNo)))].filter((i) => stale(mInvoices.get(i)));
    return { ras: raNos.filter((r) => !mRas.has(r)), invoices: [...new Set([...raInvoices, ...lineInvoices])] };
  }, [lines, raChecks, mRas, mInvoices]);

  const runMarconeCheck = async () => {
    if (mCheck || lookupsMissing) return;
    stopCheck.current = false;
    const stop = () => stopCheck.current;
    const ras = new Map(mRas);
    const invs = new Map(mInvoices);
    const pos = new Map(stmtPos);
    let failed = 0;
    let firstError = "";
    try {
      // 1. RAs
      let missing = toCheck.ras.filter((r) => !ras.has(r));
      if (missing.length) {
        setMCheck({ phase: "ras", done: 0, total: missing.length, failed: 0 });
        const range = raLookupRange(lines.filter((l) => isRaLine(l) && missing.includes(statementRaNo(l.description) ?? "")));
        if (range) {
          const res = await marconeFindReturnAuthorizations(range);
          if (!res.success) throw new Error(`Marcone RA lookup failed: ${res.error}`);
          const got = (res.data ?? []).map(raFromApi).filter((r): r is MarconeRa => !!r);
          // Every RA in the range is saved — later statements need them too.
          for (let i = 0; i < got.length; i += 500) await saveMarconeLookups(got.slice(i, i + 500), []);
          for (const r of got) ras.set(r.raNo, r);
          setMRas(new Map(ras));
        }
        missing = missing.filter((r) => !ras.has(r));
        let done = toCheck.ras.length - missing.length;
        let pending: MarconeRa[] = [];
        const flush = async () => {
          if (!pending.length) return;
          const batch = pending;
          pending = [];
          await saveMarconeLookups(batch, []);
          setMRas(new Map(ras));
        };
        setMCheck({ phase: "ras", done, total: toCheck.ras.length, failed });
        await inPool(missing, MARCONE_CONCURRENCY, stop, async (raNo) => {
          const res = await marconeFindReturnAuthorizations({ raNumber: Number(raNo) });
          if (res.success) {
            const r = (res.data ?? []).map(raFromApi).find((x) => x?.raNo === raNo) ?? raNotFound(raNo);
            ras.set(raNo, r);
            pending.push(r);
          } else {
            failed++;
            firstError ||= res.error ?? "";
          }
          done++;
          setMCheck({ phase: "ras", done, total: toCheck.ras.length, failed });
          if (pending.length >= 25) await flush();
        });
        await flush();
      }
      if (stop()) {
        toast.message("Stopped — what was looked up so far is saved.");
        return;
      }

      // 2. Invoices: the RAs' original invoices first (their PO # gives the branch), then the statement's own.
      const checker = raBranchChecker({ ras, invoices: invs, statementPos: pos, parts: parts ?? [], ticketsById: tickets?.byId ?? new Map() });
      const raInvoices = [...new Set(lines.filter(isRaLine).flatMap((l) => checker(statementRaNo(l.description) ?? "").invoicesToLookUp))];
      const printed = await getStatementPosByInvoice(raInvoices);
      for (const [k, v] of printed) pos.set(k, v);
      setStmtPos(new Map(pos));
      const raSet = new Set(raInvoices);
      const todo = [...new Set([...raInvoices.filter((i) => !pos.has(i)), ...toCheck.invoices.filter((i) => !raSet.has(i))])];
      if (todo.length) {
        let done = 0;
        let pending: MarconeInvoiceInfo[] = [];
        const flush = async () => {
          if (!pending.length) return;
          const batch = pending;
          pending = [];
          await saveMarconeLookups([], batch);
          setMInvoices(new Map(invs));
        };
        setMCheck({ phase: "invoices", done, total: todo.length, failed });
        await inPool(todo, MARCONE_CONCURRENCY, stop, async (inv) => {
          const res = await marconeOrderByInvoice(inv);
          if (res.success) {
            const info = res.notFound ? invoiceNotFound(inv, "Order not found.") : invoiceFromApi(inv, res.data ?? []);
            invs.set(inv, { ...info, lookedUpAt: new Date().toISOString() });
            pending.push(info);
          } else {
            failed++;
            firstError ||= res.error ?? "";
          }
          done++;
          setMCheck({ phase: "invoices", done, total: todo.length, failed });
          if (pending.length >= 25) await flush();
        });
        await flush();
      }
      if (stop()) toast.message("Stopped — what was looked up so far is saved.");
      else if (failed) toast.warning(`Checked with Marcone — ${plural(failed, "lookup")} didn't go through${firstError ? ` (${firstError})` : ""}. Run it again to retry those.`);
      else toast.success("Checked with Marcone — saved for everyone.");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (isLookupsMigrationMissing(msg)) setLookupsMissing(true);
      toast.error(msg);
      setMRas(new Map(ras));
      setMInvoices(new Map(invs));
    } finally {
      setMCheck(null);
    }
  };

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s?.key === key ? (s.dir === 1 ? { key, dir: -1 } : null) : { key, dir: key === "amount" || key === "balanceDue" ? -1 : 1 }));

  // ── Upload ──
  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    setUpload({ fileName: file.name, reading: true });
    try {
      const bytes = await file.arrayBuffer();
      const { pdfTextRows } = await import("@/lib/pdfTextRows");
      const rows = await pdfTextRows(bytes);
      setUpload({ fileName: file.name, reading: false, parsed: parseMarconeStatement(rows) });
    } catch (e) {
      setUpload({ fileName: file.name, reading: false, error: e instanceof Error ? e.message : "Couldn't read that PDF." });
    }
  };

  const saveUpload = async () => {
    if (!upload?.parsed) return;
    setSaving(true);
    try {
      const id = await saveStatement(upload.parsed, upload.fileName);
      toast.success(`${statementMonthLabel(upload.parsed.statementMonth)} statement saved — ${plural(upload.parsed.lines.length, "line")}`);
      setUpload(null);
      setLinesFor("");
      await load(id);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!selected) return;
    if (!confirm(`Delete the ${statementMonthLabel(selected.statementMonth)} statement (account ${selected.accountNo}, ${plural(selected.creditCount + selected.invoiceCount, "line")})? You can upload it again later.`)) return;
    try {
      await deleteStatement(selected.id);
      toast.success("Statement deleted");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Delete failed");
    }
  };

  const exportXlsx = async () => {
    if (!selected) return;
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    const summary = [
      ["Marcone", selected.title || `${statementMonthLabel(selected.statementMonth)} CUSTOMER STATEMENT`],
      ["Account", selected.accountNo],
      [`To Be Applied on ${mdy(selected.creditsApplyDate)}`, selected.creditsTotal],
      [`Balance Due ${mdy(selected.balanceDueDate)}`, selected.balanceDue],
      ["Open invoices", totals.invoiceOpen, `${totals.invoiceCount} invoices`],
      ["Open credits & payments", totals.creditOpen, `${totals.creditCount} credits`],
      ["Shipping charges (REA#)", shipping.amount, `${shipping.count} charges · ${shipping.tied} with a branch · ${shipping.states.confirmed} AHS + Marcone agree · ${shipping.review} to review`],
      ["Delivery charges on parts invoices (Marcone)", delivery.amount, `${delivery.parts} parts invoices · ${delivery.found} of ${delivery.invoices} invoices checked on Marcone`],
      ["Return labels (Marcone REAReturn on a PO #)", delivery.labels.amount, `${delivery.labels.count} labels — not delivery, not REA# charges`],
      ["Sales tax on invoices (Marcone)", delivery.tax, `${delivery.found} of ${delivery.invoices} invoices checked on Marcone`],
      ...(selected.aged ? [[], [`Aged Summary by ${mdy(selected.agedAsOf)}`], ["30 Day", "60 Day", "90 Day", "120 Day", "120+ Days"], [selected.aged.d30, selected.aged.d60, selected.aged.d90, selected.aged.d120, selected.aged.d120plus]] : []),
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(summary), "Summary");
    const crossCheckText = (l: StatementLine) => {
      const k = statementLineKey(l);
      const rc = raChecks.get(k);
      if (rc) return RA_BRANCH_LABEL[rc.state];
      const ic = invoiceChecks.get(k);
      if (!ic) return "";
      return ic.flags.length ? ic.flags.map((f) => f.text).join("; ") : ic.info ? (ic.info.found ? "Matches Marcone" : "Not found on Marcone") : "Not checked on Marcone";
    };
    const sheet = (section: StatementSection) => {
      const inv = section === "invoice";
      const head = [
        "Date", "Document", "Description", "Type", "AHS Ticket", "Branch", "Due Date", inv ? "Invoice Amt." : "Credit Amt.", inv ? "Open" : "Remaining Credit", "Balance Due", "AHS part lines",
        ...(inv ? ["Delivery (Marcone)", "Return label (Marcone)", "Sales tax (Marcone)", "Marcone total", "Marcone PO #", "Ship method"] : []),
        "Cross-check",
      ];
      const body = lines
        .filter((l) => l.section === section)
        .map((l) => {
          const k = statementLineKey(l);
          const m = matches.get(k);
          const info = invoiceChecks.get(k)?.info;
          const found = info?.found ? info : null;
          const label = !!invoiceChecks.get(k)?.returnLabel;
          return [
            mdy(l.docDate), l.documentNo, l.description, LINE_KIND_LABEL[kindOf(l)], m?.tickets.map((t) => t.ticketNo).join(", ") ?? "", lineBranch(l), mdy(l.dueDate), l.amount, l.openAmount, l.balanceDue, m?.parts.map((p) => p.partNo).join(", ") ?? "",
            ...(inv ? [label ? "" : found?.deliveryCharge ?? "", label ? found?.deliveryCharge ?? "" : "", found?.salesTax ?? "", found?.totalCharge ?? "", found?.poNumber ?? "", found?.shippingMethod ?? ""] : []),
            crossCheckText(l),
          ];
        });
      const ws = XLSX.utils.aoa_to_sheet([head, ...body]);
      ws["!cols"] = [10, 11, 22, 14, 16, 14, 10, 12, 14, 12, 24, ...(inv ? [12, 12, 12, 12, 22, 12] : []), 30].map((wch) => ({ wch }));
      return ws;
    };
    XLSX.utils.book_append_sheet(wb, sheet("credit"), "Open Credits & Payments");
    XLSX.utils.book_append_sheet(wb, sheet("invoice"), "Open Invoices");
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.aoa_to_sheet([
        ["Branch", "Invoices", "Open", "Balance Due", "Shipping charges (REA#)", "Delivery charges (Marcone)", "Return labels (Marcone)", "Credits", "Credit Amt."],
        ...byBranch.map((b) => [b.branch, b.invoices, round2(b.invoiceAmt), round2(b.balanceDue), round2(b.shipping), b.deliveryCount ? b.delivery : "", b.labelCount ? b.labels : "", b.credits, round2(b.creditAmt)]),
      ]),
      "By Branch",
    );
    const raLines = lines.filter((l) => raChecks.has(statementLineKey(l)));
    if (raLines.length) {
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.aoa_to_sheet([
          ["Type", "Document", "RA #", "Amount", "Cross-check", "Branch counted", "AHS says", "Marcone says", "Original invoice(s)", "Returned part(s)", "How"],
          ...raLines.map((l) => {
            const rc = raChecks.get(statementLineKey(l))!;
            return [
              STATEMENT_LINE_TYPE_LABEL[statementLineType(l)], l.documentNo, rc.raNo, l.openAmount, RA_BRANCH_LABEL[rc.state], rc.branch,
              rc.ahsBranches.join(", "), rc.marconeBranches.join(", "),
              [...new Set(rc.ra?.items.map((i) => i.invoiceNo) ?? [])].join(", "),
              [...new Set(rc.ra?.items.map((i) => i.partNo) ?? [])].join(", "),
              rc.evidence.map((e) => `${e.source === "ahs" ? "AHS" : "Marcone"}: ${e.branch} — ${e.how}`).join(" | "),
            ];
          }),
        ]),
        "RA cross-check",
      );
    }
    if (partRows.length) {
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.aoa_to_sheet([
          ["State", "Ticket", "Branch", "Part #", "Description", "Part status", "Invoice #", "Invoiced", "Days", "Value", "RA #", "Credit #", "Credited", "Credit amount", "Credit from", "Invoice open on statement", "Marcone API (live check)"],
          ...partRows.map((r) => {
            const t = r.part.ticketId ? tickets?.byId.get(r.part.ticketId) : undefined;
            return [
              PART_INVOICE_STATE_LABEL[r.state], t?.ticketNo ?? "", t?.location ?? "", r.part.partNo, r.part.description ?? "", r.part.status, r.part.invoiceNo,
              mdy(r.part.invoiceDate || r.part.poDate || ""), r.days ?? "", r.value, r.part.raNo, r.part.creditNo, r.part.creditedAt ? mdy(r.part.creditedAt.slice(0, 10)) : "",
              r.part.creditAmount ?? "",
              [r.part.creditedAt ? (r.part.creditSource ? `${r.part.creditSource} API` : "API") : isPartCredited(r.part) ? "entered on the part" : "", r.statementCredit ? `statement credit ${r.statementCredit.documentNo}` : ""].filter(Boolean).join(" + "),
              r.invoiceOpen ? "Open" : "",
              apiVerdict(r, apiChecks).text,
            ];
          }),
        ]),
        partScope === "month" ? `Part invoices ${monthName}`.slice(0, 31) : partScope === "statement" ? "Part invoices on statement" : "Part invoices all months",
      );
    }
    XLSX.writeFile(wb, `marcone_statement_${selected.accountNo}_${selected.statementMonth.slice(0, 7)}.xlsx`);
  };

  const header = (
    <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
      <div>
        <h1 className="text-lg font-bold">Marcone Statement</h1>
        <p className="mt-0.5 text-[11px] text-slate-400">
          Marcone&apos;s monthly customer statement — credits to be applied, balance due, aging, and every open credit and invoice tied to its AHS ticket. Upload the statement PDF to add a month.
        </p>
      </div>
      {canAccess && !needsMigration && (
        <div className="flex flex-wrap items-center gap-2">
          <input ref={fileInput} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => { void pickFile(e.target.files?.[0]); e.target.value = ""; }} />
          <button type="button" onClick={() => fileInput.current?.click()} className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/40 bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500">
            <Upload className="h-3.5 w-3.5" /> Upload statement PDF
          </button>
          <button type="button" onClick={() => { setLinesFor(""); void load(); }} disabled={loading} className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> {loading ? "Loading…" : "Refresh"}
          </button>
        </div>
      )}
    </div>
  );

  const th = (key: SortKey, label: string, right = false) => (
    <th className={`px-2 py-2 font-semibold text-slate-400 whitespace-nowrap ${right ? "text-right" : "text-left"}`}>
      <button type="button" onClick={() => toggleSort(key)} className="hover:text-white">
        {label}{sort?.key === key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}
      </button>
    </th>
  );

  return (
    <div className="min-h-screen flex flex-col bg-slate-950 text-white">
      <main className="flex-1 max-w-[1700px] mx-auto w-full px-4 py-3">
        <div className="flex items-center gap-3 mb-2">
          <button type="button" onClick={goBack} className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-slate-800/70 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700">
            <ChevronLeft className="h-3.5 w-3.5" /> {mod.label}
          </button>
        </div>
        {header}

        {!canAccess ? (
          <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-10 text-center text-sm text-slate-300">Marcone statements are for Claims, Accounting and Admin.</div>
        ) : needsMigration ? (
          <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 px-4 py-6 text-sm text-amber-100">
            <AlertTriangle className="mr-2 inline h-4 w-4" />
            Marcone Statement needs migration <span className="font-mono">0508_distributor_statements.sql</span> — run it in the Supabase SQL Editor, then Refresh.
          </div>
        ) : loading && statements.length === 0 ? (
          <div className="py-12"><BrandedLoader label="Loading statements…" /></div>
        ) : statements.length === 0 ? (
          <div className="rounded-xl border border-dashed border-white/15 bg-white/5 px-4 py-12 text-center text-sm text-slate-300">
            {error ? <p className="mb-2 text-xs text-rose-400">Error: {error}</p> : null}
            No statements yet. Upload Marcone&apos;s monthly customer statement PDF to add the first month.
          </div>
        ) : (
          <>
            {error && <p className="mb-2 text-xs text-rose-400">Error: {error}</p>}

            {/* Which statement */}
            <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
              <select value={selectedId} onChange={(e) => setSelectedId(e.target.value)} aria-label="Statement" className="rounded-md border border-white/15 bg-slate-950 px-2 py-1.5 text-sm font-semibold text-white focus:outline-none focus:border-blue-500">
                {statements.map((s) => (
                  <option key={s.id} value={s.id}>
                    {statementMonthLabel(s.statementMonth)} · account {s.accountNo}
                  </option>
                ))}
              </select>
              {selected && (
                <span className="text-slate-400">
                  Uploaded {selected.uploadedAt ? new Date(selected.uploadedAt).toLocaleString("en-US", { month: "numeric", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : ""}
                  {selected.uploadedByName ? ` by ${selected.uploadedByName}` : ""}
                  {selected.fileName ? ` · ${selected.fileName}` : ""}
                </span>
              )}
              <div className="ml-auto flex items-center gap-2">
                {ahsReady && notCreditedParts > 0 && (
                  <button
                    type="button"
                    onClick={() => { setTab("parts"); setPartFilter("open"); }}
                    title="Marcone parts we were invoiced for that are sitting unused or were sent back, with no credit yet"
                    className="inline-flex items-center gap-1.5 rounded-md border border-amber-400/50 bg-amber-500/15 px-2.5 py-1 font-semibold text-amber-200 hover:bg-amber-500/25"
                  >
                    <PackageX className="h-3.5 w-3.5" /> Not credited yet{partScope === "month" ? ` (${monthName})` : partScope === "statement" ? " (on this statement)" : ""}: {plural(notCreditedParts, "part")} · {money(notCreditedValue)}
                  </button>
                )}
                <button type="button" onClick={() => void exportXlsx()} disabled={!selected || linesFor !== selectedId} title="Download as Excel (Summary, Open Credits & Payments, Open Invoices with Marcone delivery / tax, By Branch, RA cross-check)" className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-slate-800/70 px-2.5 py-1 text-slate-200 hover:bg-slate-700 disabled:opacity-40">
                  <Download className="h-3.5 w-3.5" /> Excel
                </button>
                <button type="button" onClick={() => void remove()} disabled={!selected} title="Delete this statement" className="rounded-md border border-white/15 bg-slate-800/70 p-1.5 text-rose-300 hover:bg-rose-500/20 disabled:opacity-40">
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {selected && (
              <>
                {/* The statement's header, as Marcone prints it */}
                <div className="mb-3 grid grid-cols-2 gap-2 md:grid-cols-5 xl:grid-cols-9">
                  <Card label="Account" value={selected.accountNo} sub={selected.title || `${statementMonthLabel(selected.statementMonth)} CUSTOMER STATEMENT`} />
                  <Card label={`To be applied on ${mdy(selected.creditsApplyDate)}`} value={money(selected.creditsTotal)} sub={plural(selected.creditCount, "open credit")} tone="emerald" />
                  <Card label={`Balance due ${mdy(selected.balanceDueDate)}`} value={money(selected.balanceDue)} sub="open invoices less the credits" tone="amber" strong />
                  <Card label="Open invoices" value={money(selected.invoicesTotal)} sub={plural(selected.invoiceCount, "invoice")} />
                  <Card
                    label="Returned parts (RA credits)"
                    value={money(returns.amount)}
                    sub={`${plural(returns.count, "credit")} · ${plural(returns.ras, "RA")}${ahsReady ? ` · ${returns.onAhs} on AHS parts` : ""}`}
                    tone="emerald"
                    onClick={returns.count ? () => { setTab("credit"); setTypeFilter("return"); setAhsFilter(""); setBranch(""); setShowAll(false); } : undefined}
                  />
                  <Card
                    label={branch ? `Shipping charges · ${branch}` : "Shipping charges (REA#)"}
                    value={money(shippingHere.amount)}
                    sub={
                      branch
                        ? `${plural(shippingHere.count, "charge")} here · ${money(shipping.amount)} all branches`
                        : `${plural(shipping.count, "charge")}${ahsReady ? ` · ${shipping.tied} with a branch (${shipping.states.confirmed} AHS + Marcone agree)${shipping.review ? ` · ${shipping.review} to review` : ""}` : ""}`
                    }
                    tone="amber"
                    onClick={shipping.count ? () => { setTab("invoice"); setTypeFilter("shipping"); setAhsFilter(""); setCheckFilter(""); setBalanceOnly(false); setShowAll(false); } : undefined}
                  />
                  <Card
                    label={branch ? `Delivery charges · ${branch}` : "Delivery charges (parts invoices)"}
                    value={delivery.found ? money(deliveryHere.amount) : "—"}
                    sub={
                      lookupsMissing
                        ? "needs migration 0529"
                        : delivery.invoices
                          ? `${plural(deliveryHere.count, "parts invoice")}${branch ? " here" : ""} · ${delivery.found.toLocaleString()} of ${plural(delivery.invoices, "invoice")} checked on Marcone${delivery.found ? ` · tax ${money(delivery.tax)}` : ""}${labelsHere.count ? ` · return labels ${plural(labelsHere.count, "invoice")} ${money(labelsHere.amount)} not included` : ""}`
                          : "no invoices on a PO"
                    }
                    tone="amber"
                  />
                  <Card
                    label="No ticket in AHS"
                    value={ahsReady ? plural(notInAhs.length, "line") : "…"}
                    sub={ahsReady ? `${money(notInAhsTotals.invoiceOpen)} invoiced · ${money(notInAhsTotals.creditOpen)} credits` : "checking AHS…"}
                    tone={notInAhs.length ? "rose" : undefined}
                    onClick={ahsReady && notInAhs.length ? () => { setAhsFilter("no-ticket"); setBranch(""); setBalanceOnly(false); setTypeFilter(""); if (tab === "branch") setTab("invoice"); } : undefined}
                  />
                  {selected.aged ? (
                    <div className="rounded-lg border border-white/10 bg-white/5 px-3 py-2">
                      <p className="text-[10px] uppercase tracking-wide text-slate-400">Aged by {mdy(selected.agedAsOf)}</p>
                      <table className="mt-1 w-full text-[11px] tabular-nums">
                        <tbody>
                          {([["30 day", selected.aged.d30], ["60 day", selected.aged.d60], ["90 day", selected.aged.d90], ["120 day", selected.aged.d120], ["120+", selected.aged.d120plus]] as const).map(([k, v]) => (
                            <tr key={k} className={round2(v) === 0 ? "text-slate-500" : "text-slate-200"}>
                              <td>{k}</td>
                              <td className="text-right">{money(v)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Card label="Aged summary" value="—" sub="not on this statement" />
                  )}
                </div>

                {ahsError && <p className="mb-2 text-xs text-amber-300">Couldn&apos;t check AHS tickets / parts: {ahsError}</p>}

                <CrossCheckStrip
                  missing={lookupsMissing}
                  error={lookupsMissing ? null : lookupsError}
                  loaded={lookupsFor === selectedId && ahsReady}
                  shipping={shipping}
                  delivery={delivery}
                  toCheck={toCheck}
                  running={mCheck}
                  onRun={() => void runMarconeCheck()}
                  onStop={() => { stopCheck.current = true; }}
                  onFilter={(f, type) => {
                    setCheckFilter(f);
                    setTab("invoice");
                    setTypeFilter(type);
                    setAhsFilter("");
                    setBalanceOnly(false);
                    setShowAll(false);
                  }}
                />

                <section className="rounded-xl border border-white/10 bg-white/5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 px-3 py-2">
                    <div className="inline-flex overflow-hidden rounded-md border border-white/15 text-xs">
                      {([
                        ["invoice", `Open Invoices (${totals.invoiceCount.toLocaleString()})`],
                        ["credit", `Open Credits & Payments (${totals.creditCount.toLocaleString()})`],
                        ["parts", `Part invoices${ahsReady ? ` (${partRows.length.toLocaleString()})` : ""}`],
                        ["branch", "By Branch"],
                      ] as const).map(([k, label]) => (
                        <button key={k} type="button" onClick={() => { setTab(k); setShowAll(false); setTypeFilter(""); setCheckFilter(""); if (k !== "invoice") setBalanceOnly(false); }} className={`px-3 py-1.5 font-semibold ${tab === k ? "bg-blue-600 text-white" : "text-slate-300 hover:bg-white/5"}`}>
                          {label}
                        </button>
                      ))}
                    </div>
                    {(tab === "invoice" || tab === "credit") && (
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch" className="rounded-md border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500">
                          <option value="">All branches</option>
                          {branchOptions.map((b) => <option key={b} value={b}>{b}</option>)}
                        </select>
                        <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value as LineKind | "")} aria-label="Type" className="rounded-md border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500">
                          <option value="">All types</option>
                          {(tab === "credit" ? (["return", "po-credit"] as const) : (["po-invoice", "return-label", "shipping"] as const)).map((t) => (
                            <option key={t} value={t}>{LINE_KIND_LABEL[t]}</option>
                          ))}
                        </select>
                        <select value={ahsFilter} onChange={(e) => setAhsFilter(e.target.value as AhsFilter)} aria-label="AHS" disabled={!ahsReady} className="rounded-md border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500 disabled:opacity-50">
                          <option value="">All lines</option>
                          <option value="no-ticket">No ticket in AHS</option>
                          <option value="no-part">{tab === "credit" ? "Credit # not on an AHS part" : "Invoice # not on an AHS part"}</option>
                        </select>
                        <select value={checkFilter} onChange={(e) => setCheckFilter(e.target.value as CheckFilter)} aria-label="Cross-check" title="AHS ↔ Marcone cross-check" disabled={!ahsReady} className="rounded-md border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500 disabled:opacity-50">
                          <option value="">Any cross-check</option>
                          {(tab === "credit" ? (["ra-confirmed", "ra-one-side", "ra-review", "ra-unchecked"] as const) : (["ra-confirmed", "ra-one-side", "ra-review", "ra-unchecked", "inv-flagged", "inv-unchecked"] as const)).map((f) => (
                            <option key={f} value={f}>{CHECK_FILTER_LABEL[f]}</option>
                          ))}
                        </select>
                        {tab === "invoice" && (
                          <label className="inline-flex items-center gap-1.5 text-slate-300">
                            <input type="checkbox" checked={balanceOnly} onChange={(e) => setBalanceOnly(e.target.checked)} className="accent-blue-500" /> Balance due only
                          </label>
                        )}
                        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="document, PO #, ticket, part #…" className="w-56 rounded-md border border-white/15 bg-slate-950 px-2 py-1 text-white focus:outline-none focus:border-blue-500" />
                      </div>
                    )}
                  </div>

                  {linesLoading && linesFor !== selectedId ? (
                    <div className="py-10"><BrandedLoader label="Loading statement lines…" /></div>
                  ) : tab === "parts" ? (
                    <PartInvoicesTab
                      rows={partRows}
                      totals={partTotals}
                      ready={ahsReady}
                      tickets={tickets}
                      filter={partFilter}
                      setFilter={setPartFilter}
                      statementLabel={selected ? statementMonthLabel(selected.statementMonth) : ""}
                      scope={partScope}
                      setScope={setPartScope}
                      monthName={monthName}
                      allCount={allPartRows.length}
                      apiChecks={apiChecks}
                      onCheck={(refs, again) => void runApiChecks(refs, again)}
                    />
                  ) : tab === "branch" ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-white/10 bg-white/5 text-slate-400">
                            <th className="px-3 py-2 text-left font-semibold">Branch</th>
                            <th className="px-3 py-2 text-right font-semibold">Invoices</th>
                            <th className="px-3 py-2 text-right font-semibold">Open</th>
                            <th className="px-3 py-2 text-right font-semibold">Balance Due</th>
                            <th className="px-3 py-2 text-right font-semibold" title="REA# shipping charges for returned parts">Shipping</th>
                            <th className="px-3 py-2 text-right font-semibold" title="Delivery charges on the branch's parts invoices, from Marcone's invoice lookups (Check with Marcone)">Delivery</th>
                            <th className="px-3 py-2 text-right font-semibold" title="Return labels: invoices on the branch's PO #s whose only line is Marcone's REAReturn (Check with Marcone) — kept apart from delivery and from REA# charges">Return labels</th>
                            <th className="px-3 py-2 text-right font-semibold">Credits</th>
                            <th className="px-3 py-2 text-right font-semibold">Credit Amt.</th>
                          </tr>
                        </thead>
                        <tbody>
                          {byBranch.map((b) => (
                            <tr key={b.branch} onClick={() => { setBranch(b.branch); setTab("invoice"); }} className="cursor-pointer border-b border-white/5 text-slate-200 hover:bg-white/5" title={`Show ${b.branch}'s lines`}>
                              <td className={`px-3 py-1.5 ${b.branch === NO_BRANCH ? "text-slate-400 italic" : "font-medium"}`}>{b.branch}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums">{b.invoices || ""}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums">{b.invoices ? money(b.invoiceAmt) : ""}</td>
                              <td className={`px-3 py-1.5 text-right tabular-nums ${round2(b.balanceDue) ? "text-amber-300" : "text-slate-500"}`}>{b.invoices ? money(b.balanceDue) : ""}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums text-amber-200" title={b.shippingCount ? plural(b.shippingCount, "shipping charge") : undefined}>{b.shippingCount ? money(b.shipping) : ""}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums text-amber-200" title={b.deliveryCount ? `${plural(b.deliveryCount, "invoice")} checked on Marcone` : undefined}>{b.deliveryCount ? money(b.delivery) : ""}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums text-violet-200" title={b.labelCount ? plural(b.labelCount, "return label") : undefined}>{b.labelCount ? money(b.labels) : ""}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums">{b.credits || ""}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums text-emerald-300">{b.credits ? money(b.creditAmt) : ""}</td>
                            </tr>
                          ))}
                          <tr className="border-t border-white/15 bg-white/5 font-semibold text-white">
                            <td className="px-3 py-1.5">Total</td>
                            <td className="px-3 py-1.5 text-right tabular-nums">{totals.invoiceCount.toLocaleString()}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums">{money(totals.invoiceOpen)}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums text-amber-300">{money(totals.balanceDue)}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums text-amber-200">{money(shipping.amount)}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums text-amber-200" title={`${delivery.found.toLocaleString()} of ${plural(delivery.invoices, "invoice")} checked on Marcone`}>{delivery.found ? money(delivery.amount) : ""}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums text-violet-200" title={plural(delivery.labels.count, "return label")}>{delivery.labels.count ? money(delivery.labels.amount) : ""}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums">{totals.creditCount.toLocaleString()}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums text-emerald-300">{money(totals.creditOpen)}</td>
                          </tr>
                        </tbody>
                      </table>
                      <p className="border-t border-white/10 px-3 py-1.5 text-[11px] text-slate-400">
                        Branch is the AHS ticket&apos;s branch, else the branch code on the PO #. REA# shipping charges and RA credits take their RA&apos;s branch only when AHS and Marcone name one branch between them (AHS: the part with the RA #, the part on the original invoice, the part with the credit memo; Marcone: the original invoice&apos;s PO #) — lines where they disagree, or nothing names one, stay in {NO_BRANCH}. Delivery = Marcone&apos;s delivery charge on the branch&apos;s parts invoices; Return labels = invoices on its PO #s whose only line is Marcone&apos;s REAReturn (both from Check with Marcone). Click a branch to see its lines.
                      </p>
                    </div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-white/10 bg-white/5">
                            {th("docDate", "Date")}
                            {th("documentNo", "Document")}
                            {th("description", "Description")}
                            <th className="px-2 py-2 text-left font-semibold text-slate-400 whitespace-nowrap">Type</th>
                            {th("ticket", "AHS Ticket")}
                            {th("branch", "Branch")}
                            {th("dueDate", "Due Date")}
                            {th("amount", tab === "credit" ? "Credit Amt." : "Invoice Amt.", true)}
                            {tab === "invoice" && th("delivery", "Delivery", true)}
                            <th className="px-2 py-2 text-right font-semibold text-slate-400 whitespace-nowrap">{tab === "credit" ? "Remaining Credit" : "Open"}</th>
                            {th("balanceDue", "Balance Due", true)}
                            <th className="px-2 py-2 text-left font-semibold text-slate-400 whitespace-nowrap">AHS part lines</th>
                          </tr>
                        </thead>
                        <tbody>
                          {shown.length === 0 ? (
                            <tr>
                              <td colSpan={tab === "invoice" ? 12 : 11} className="px-4 py-10 text-center text-slate-400">No lines match these filters.</td>
                            </tr>
                          ) : (
                            visibleRows.map((l, i) => {
                              const k = statementLineKey(l);
                              const m = matches.get(k);
                              const rc = raChecks.get(k);
                              const ic = invoiceChecks.get(k);
                              return (
                                <tr key={k} className={`border-b border-white/5 hover:bg-white/5 ${i % 2 ? "bg-white/[0.02]" : ""}`}>
                                  <td className="px-2 py-1 tabular-nums text-slate-300">{mdy(l.docDate)}</td>
                                  <td className="px-2 py-1 font-mono text-slate-200">{l.documentNo}</td>
                                  <td className="px-2 py-1 font-mono text-slate-200">{l.description}</td>
                                  <td className="px-2 py-1"><TypeChip type={kindOf(l)} /></td>
                                  <td className="px-2 py-1"><TicketCell line={l} match={m} ready={ahsReady} /></td>
                                  <td className="px-2 py-1 text-slate-300">
                                    {rc ? <RaBranchCell check={rc} /> : <InvoiceBranchCell branch={branchOf(m)} check={ic} />}
                                  </td>
                                  <td className="px-2 py-1 tabular-nums text-slate-300">{mdy(l.dueDate)}</td>
                                  <td className={`px-2 py-1 text-right tabular-nums ${l.amount < 0 ? "text-emerald-300" : "text-slate-200"}`}>{money(l.amount)}</td>
                                  {tab === "invoice" && (
                                    <td className="px-2 py-1 text-right tabular-nums">
                                      <DeliveryCell check={ic} />
                                    </td>
                                  )}
                                  <td className="px-2 py-1 text-right tabular-nums text-slate-300">{money(l.openAmount)}</td>
                                  <td className={`px-2 py-1 text-right tabular-nums ${round2(l.balanceDue) ? "font-semibold text-amber-300" : "text-slate-500"}`}>{money(l.balanceDue)}</td>
                                  <td className="px-2 py-1"><PartsCell match={m} ready={ahsReady} section={l.section} /></td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                        {shown.length > 0 && (
                          <tfoot>
                            <tr className="border-t border-white/15 bg-white/5 font-semibold text-white">
                              <td colSpan={7} className="px-2 py-1.5">
                                {shown.length === sectionLines.length ? "Total" : `Total of ${plural(shown.length, "line")} shown`}
                              </td>
                              <td className="px-2 py-1.5 text-right tabular-nums">{money(tab === "credit" ? shownTotals.credits : shownTotals.invoices)}</td>
                              {tab === "invoice" && <td className="px-2 py-1.5 text-right tabular-nums text-amber-200" title="Delivery charges on the lines shown that were checked on Marcone">{shownDelivery ? money(shownDelivery) : ""}</td>}
                              <td className="px-2 py-1.5 text-right tabular-nums">{money(tab === "credit" ? shownTotals.creditOpen : shownTotals.invoiceOpen)}</td>
                              <td className="px-2 py-1.5 text-right tabular-nums text-amber-300">{money(shownTotals.balanceDue)}</td>
                              <td />
                            </tr>
                          </tfoot>
                        )}
                      </table>
                      {shown.length > visibleRows.length && (
                        <div className="border-t border-white/10 px-3 py-2 text-center">
                          <button type="button" onClick={() => setShowAll(true)} className="rounded-md border border-white/15 bg-slate-800/70 px-3 py-1 text-xs text-slate-200 hover:bg-slate-700">
                            Show all {shown.length.toLocaleString()} lines (showing {visibleRows.length.toLocaleString()})
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </section>
              </>
            )}
          </>
        )}
      </main>

      {upload && (
        <UploadModal
          upload={upload}
          existing={upload.parsed ? statements.find((s) => s.accountNo === upload.parsed!.accountNo && s.statementMonth === upload.parsed!.statementMonth) ?? null : null}
          saving={saving}
          onPickAgain={() => fileInput.current?.click()}
          onClose={() => !saving && setUpload(null)}
          onSave={() => void saveUpload()}
        />
      )}
    </div>
  );
}

function Card({ label, value, sub, tone, strong, onClick }: { label: string; value: string; sub?: string; tone?: "emerald" | "amber" | "rose"; strong?: boolean; onClick?: () => void }) {
  const color = tone === "emerald" ? "text-emerald-300" : tone === "amber" ? "text-amber-300" : tone === "rose" ? "text-rose-300" : "text-white";
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      {...(onClick ? { type: "button" as const, onClick, title: "Show these lines" } : {})}
      className={`rounded-lg border px-3 py-2 text-left ${strong ? "border-amber-400/40 bg-amber-500/10" : "border-white/10 bg-white/5"} ${onClick ? "hover:bg-white/10" : ""}`}
    >
      <p className="text-[10px] uppercase tracking-wide text-slate-400">{label}</p>
      <p className={`mt-0.5 text-lg font-bold tabular-nums ${color}`}>{value}</p>
      {sub && <p className="text-[11px] text-slate-400">{sub}</p>}
    </Tag>
  );
}

const TYPE_TONE: Record<LineKind, string> = {
  "return-label": "border-violet-400/30 bg-violet-500/10 text-violet-200",
  return: "border-emerald-400/30 bg-emerald-500/10 text-emerald-200",
  "po-credit": "border-sky-400/30 bg-sky-500/10 text-sky-200",
  shipping: "border-amber-400/30 bg-amber-500/10 text-amber-200",
  "po-invoice": "border-white/10 bg-white/5 text-slate-300",
};
const TYPE_TITLE: Record<LineKind, string> = {
  "return-label": "Return shipping label billed on our PO # — Marcone's invoice has one line, part REAReturn, and the label is its delivery charge. Kept apart from delivery and from REA# charges.",
  return: "Credit for a returned part — the Description is Marcone's RA # (Return Authorization)",
  "po-credit": "Credit with our PO # as the Description",
  shipping: "Shipping charge for a returned part (REA# + the RA #)",
  "po-invoice": "Invoice with our PO # as the Description",
};

function TypeChip({ type }: { type: LineKind }) {
  return <span className={`whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10px] ${TYPE_TONE[type]}`} title={TYPE_TITLE[type]}>{LINE_KIND_LABEL[type]}</span>;
}

function TicketCell({ line, match, ready }: { line: StatementLine; match: StatementLineMatch | undefined; ready: boolean }) {
  if (!ready) return <span className="text-slate-600">…</span>;
  const ts = match?.tickets ?? [];
  if (ts.length) {
    return (
      <span className="inline-flex flex-wrap gap-x-1.5">
        {ts.slice(0, 2).map((t) => (
          <Link key={t.id} to="/ticket/$ticketNo" params={{ ticketNo: t.ticketNo }} className="font-mono text-blue-400 hover:underline" title={[t.status, t.location].filter(Boolean).join(" · ")}>
            {t.ticketNo}
          </Link>
        ))}
        {ts.length > 2 && <span className="text-slate-400" title={ts.slice(2).map((t) => t.ticketNo).join(", ")}>+{ts.length - 2}</span>}
      </span>
    );
  }
  const po = statementPo(line.description);
  if (po.ticketCandidates.length) return <span className="font-mono text-rose-300/80" title="No ticket with this # in AHS">{po.ticketCandidates[0]} ✕</span>;
  const ra = statementRaNo(line.description);
  if (ra) return <span className="text-slate-500" title="Marcone Return Authorization # — no AHS part line has it, so the returned part isn't tied to a ticket">RA {ra}</span>;
  return <span className="text-slate-600">—</span>;
}

function PartsCell({ match, ready, section }: { match: StatementLineMatch | undefined; ready: boolean; section: StatementSection }) {
  if (!ready) return null;
  const ps = match?.parts ?? [];
  if (!ps.length) return <span className="text-slate-600" title={section === "credit" ? "No AHS part line has this Credit # or RA #" : "No AHS part line has this invoice #"}>—</span>;
  const what = match?.partVia === "invoice" ? "invoice #" : match?.partVia === "credit" ? "Credit #" : "RA #";
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/30 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-200" title={`This ${what} is on: ${ps.map((p) => `${p.partNo}${p.status ? ` (${p.status})` : ""}`).join(", ")}`}>
      <CheckCircle2 className="h-3 w-3" />
      {ps.length === 1 ? ps[0].partNo : `${ps.length} parts`}
    </span>
  );
}

/** An REA# charge / RA credit: the branch AHS and Marcone agree on (or both sides when they don't), and how it was found. */
function RaBranchCell({ check }: { check: RaBranchCheck }) {
  const ra = check.ra;
  const title = [
    `${RA_BRANCH_LABEL[check.state]} — RA ${check.raNo}`,
    ra
      ? ra.found
        ? `Marcone RA entered ${mdy(ra.enteredDate)}${ra.status ? ` (${ra.status})` : ""}: ${ra.items.map((i) => `${i.partNo || "?"} from invoice ${i.invoiceNo || "?"}${i.reason ? ` — ${i.reason}` : ""}`).join("; ") || "no parts listed"}`
        : "Marcone has no RA with this #"
      : "Not checked on Marcone yet — use Check with Marcone",
    ...check.evidence.map((e) => `${e.source === "ahs" ? "AHS" : "Marcone"}: ${e.branch} — ${e.how}`),
    check.invoicesToLookUp.length ? `Still to look up on Marcone: invoice ${check.invoicesToLookUp.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
  const both = [...new Set([...check.ahsBranches, ...check.marconeBranches])];
  const label = check.branch || (check.state === "conflict" || check.state === "split" ? both.join(" / ") : "");
  return (
    <span className="inline-flex flex-wrap items-center gap-1" title={title}>
      {label && <span className={check.branch ? "" : "text-rose-200"}>{label}</span>}
      <span className={`whitespace-nowrap rounded-full border px-1.5 py-px text-[10px] ${RA_STATE_TONE[check.state]}`}>{RA_STATE_SHORT[check.state]}</span>
    </span>
  );
}

/** An invoice's branch, with a warning when the AHS ticket's branch isn't the PO code's. */
function InvoiceBranchCell({ branch, check }: { branch: string; check: InvoiceCrossCheck | undefined }) {
  const flag = check?.flags.find((f) => f.kind === "branch");
  return (
    <span className="inline-flex items-center gap-1">
      {branch}
      {flag && (
        <span title={flag.text} className="text-rose-300">
          <AlertTriangle className="h-3 w-3" />
        </span>
      )}
    </span>
  );
}

/** Marcone's delivery charge for an invoice, with tax / total / PO in the tooltip and a warning when Marcone and the statement differ. */
function DeliveryCell({ check }: { check: InvoiceCrossCheck | undefined }) {
  if (!check) return null;
  const info = check.info;
  if (!info) return <span className="text-slate-600" title="Not checked on Marcone yet — use Check with Marcone">…</span>;
  if (!info.found) return <span className="text-amber-300/80" title={`Marcone: ${info.error || "not found"}`}>n/a</span>;
  if (check.returnLabel) {
    return (
      <span className="whitespace-nowrap text-violet-300/80" title={`Return label, not delivery — Marcone's only line is REAReturn; the ${money(info.deliveryCharge ?? 0)} is the label (${info.shippingMethod || "?"})`}>
        label
      </span>
    );
  }
  const flags = check.flags.filter((f) => f.kind !== "branch");
  const title = [
    `Delivery ${money(info.deliveryCharge ?? 0)} · sales tax ${money(info.salesTax ?? 0)} · Marcone total ${info.totalCharge == null ? "?" : money(info.totalCharge)}`,
    [info.shippingMethod, info.warehouse ? `from ${info.warehouse}` : ""].filter(Boolean).join(" "),
    info.poNumber ? `PO ${info.poNumber}` : "",
    info.shipToCity ? `Ship to ${info.shipToCity}${info.shipToState ? `, ${info.shipToState}` : ""}` : "",
    ...flags.map((f) => `⚠ ${f.text}`),
  ]
    .filter(Boolean)
    .join("\n");
  return (
    <span className={`inline-flex items-center justify-end gap-1 ${flags.length ? "text-rose-300" : "text-amber-200"}`} title={title}>
      {flags.length > 0 && <AlertTriangle className="h-3 w-3" />}
      {money(info.deliveryCharge ?? 0)}
    </span>
  );
}

/**
 * The AHS ↔ Marcone cross-check at a glance, and "Check with Marcone":
 * looks this statement's RAs and invoices up on Marcone (read-only) and
 * saves the answers for everyone (0529). Counts open the lines they count.
 */
function CrossCheckStrip({
  missing,
  error,
  loaded,
  shipping,
  delivery,
  toCheck,
  running,
  onRun,
  onStop,
  onFilter,
}: {
  missing: boolean;
  error: string | null;
  loaded: boolean;
  shipping: { count: number; states: Record<RaBranchState, number>; review: number };
  delivery: { invoices: number; found: number; checked: number; flagged: number; labels: { count: number; amount: number } };
  toCheck: { ras: string[]; invoices: string[] };
  running: { phase: "ras" | "invoices"; done: number; total: number; failed: number } | null;
  onRun: () => void;
  onStop: () => void;
  onFilter: (f: CheckFilter, type: LineKind | "") => void;
}) {
  if (missing) {
    return (
      <div className="mb-3 rounded-xl border border-amber-400/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
        <AlertTriangle className="mr-1.5 inline h-3.5 w-3.5" />
        The AHS ↔ Marcone cross-check needs migration <span className="font-mono">0529_marcone_statement_lookups.sql</span> — run it in the Supabase SQL Editor, then Refresh. The rest of the page works without it.
      </div>
    );
  }
  const s = shipping.states;
  const chip = (n: number, label: string, tone: string, f: CheckFilter, type: LineKind | "", title: string) =>
    n > 0 ? (
      <button key={`${f}|${type}`} type="button" onClick={() => onFilter(f, type)} title={title} className={`rounded-full border px-2 py-0.5 hover:brightness-125 ${tone}`}>
        {n.toLocaleString()} {label}
      </button>
    ) : null;
  const left = toCheck.ras.length + toCheck.invoices.length;
  const pct = running && running.total ? Math.round((running.done / running.total) * 100) : 0;
  return (
    <div className="mb-3 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-[11px]">
      <div className="flex flex-wrap items-center gap-1.5">
        <ShieldCheck className="h-3.5 w-3.5 text-emerald-300" />
        <span className="mr-1 font-semibold text-white">AHS ↔ Marcone</span>
        {!loaded ? (
          <span className="text-slate-400">checking what&apos;s saved…</span>
        ) : (
          <>
            {shipping.count > 0 && <span className="text-slate-400">REA# charges:</span>}
            {chip(s.confirmed, "agree", RA_STATE_TONE.confirmed, "ra-confirmed", "shipping", "AHS and Marcone name the same branch")}
            {chip(s.ahs + s.marcone, "one side only", RA_STATE_TONE.ahs, "ra-one-side", "shipping", "Only AHS, or only Marcone, names a branch — counted under it")}
            {chip(shipping.review, "to review", RA_STATE_TONE.conflict, "ra-review", "shipping", "AHS and Marcone name different branches, the RA's parts are from 2+ branches, or nothing names one — not counted under a branch")}
            {chip(s.unchecked, "not checked", RA_STATE_TONE.unchecked, "ra-unchecked", "shipping", "Not looked up on Marcone yet")}
            {delivery.invoices > 0 && <span className="ml-2 text-slate-400">Invoices:</span>}
            {delivery.invoices > 0 && (
              <span className="text-slate-300" title="Invoices on a PO looked up on Marcone (delivery charge, tax, total, PO #)">
                {delivery.found.toLocaleString()} of {delivery.invoices.toLocaleString()} checked
              </span>
            )}
            {chip(delivery.labels.count, `return labels ${money(delivery.labels.amount)}`, "border-violet-400/40 bg-violet-500/15 text-violet-200", "", "return-label", "Invoices on a PO # whose only line is Marcone's REAReturn — return shipping labels, kept apart from delivery and from REA# charges")}
            {chip(delivery.flagged, "don't match", RA_STATE_TONE.conflict, "inv-flagged", "po-invoice", "Marcone's total or PO # isn't the statement's, or the AHS ticket's branch isn't the PO code's")}
            {chip(delivery.invoices - delivery.checked, "not checked", RA_STATE_TONE.unchecked, "inv-unchecked", "po-invoice", "Not looked up on Marcone yet")}
          </>
        )}
        <span className="ml-auto flex items-center gap-2">
          {running ? (
            <>
              <span className="text-slate-300">
                <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />
                {running.phase === "ras" ? "RAs" : "Invoices"} {running.done.toLocaleString()} / {running.total.toLocaleString()}
                {running.failed ? <span className="text-orange-300"> · {running.failed} failed</span> : null}
              </span>
              <span className="h-1.5 w-28 overflow-hidden rounded-full bg-white/10">
                <span className="block h-full bg-emerald-500" style={{ width: `${pct}%` }} />
              </span>
              <button type="button" onClick={onStop} className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-slate-800/70 px-2 py-0.5 text-slate-200 hover:bg-slate-700" title="Stop after the lookups already asked — what's done is saved">
                <Square className="h-3 w-3" /> Stop
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onRun}
              disabled={!loaded || left === 0}
              title="Look this statement's RAs and invoices up on Marcone (read-only) and save the answers for everyone. About a minute per 500 invoices."
              className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400/40 bg-emerald-600 px-2.5 py-1 font-semibold text-white hover:bg-emerald-500 disabled:border-white/15 disabled:bg-slate-800/70 disabled:text-slate-400"
            >
              <Search className="h-3 w-3" />
              {left === 0 ? "Checked with Marcone" : `Check with Marcone (${[toCheck.ras.length ? plural(toCheck.ras.length, "RA") : "", toCheck.invoices.length ? plural(toCheck.invoices.length, "invoice") : ""].filter(Boolean).join(" · ")})`}
            </button>
          )}
        </span>
      </div>
      {error && <p className="mt-1 text-amber-300">Couldn&apos;t read the saved Marcone answers: {error}</p>}
    </div>
  );
}

/** The part's invoice on Marcone's API right now: credited (its line shows units returned — Marcone counts a return there only once it's credited) or not. */
function apiVerdict(r: PartInvoiceRow, checks: Record<string, ApiCheck>): { kind: "none" | "loading" | "error" | "credited" | "not-credited" | "missing"; text: string; detail: string } {
  const ref = distributorInvoiceRef("Marcone", r.part.invoiceNo);
  if (!ref) return { kind: "none", text: "", detail: "This invoice # isn't in Marcone's format, so it can't be looked up" };
  const c = checks[ref];
  if (!c) return { kind: "none", text: "", detail: "Not checked yet" };
  if (c.loading) return { kind: "loading", text: "Checking…", detail: "" };
  const inv = c.invoice;
  if (inv.transient) return { kind: "error", text: "Couldn't check", detail: inv.error || "" };
  if (!inv.found) return { kind: "missing", text: "Invoice not found", detail: inv.error || "" };
  const line = matchInvoiceLine(inv.lines, r.part.partNo);
  if (!line) return { kind: "missing", text: "Part not on invoice", detail: `Marcone invoice ${inv.invoiceNumber || ref} has: ${inv.lines.map((l) => l.partNumbers[0]).filter(Boolean).join(", ") || "no lines"}` };
  const status = line.status || inv.status;
  if (line.returned > 0) {
    return {
      kind: "credited",
      text: `Credited · ${line.returned} returned`,
      detail: `${status}${r.state === "credited" ? "" : " — not in AHS yet; the hourly Marcone check will stamp the credit on the part"}`,
    };
  }
  return { kind: "not-credited", text: "Not credited", detail: `${line.qty} × ${line.unitPrice == null ? "?" : money(line.unitPrice)} · ${status} · 0 returned` };
}

const API_TONE: Record<ReturnType<typeof apiVerdict>["kind"], string> = {
  none: "text-slate-500",
  loading: "text-slate-400",
  error: "text-orange-300",
  missing: "text-amber-300",
  credited: "text-emerald-300",
  "not-credited": "text-rose-300",
};

/**
 * Part invoices: every Marcone part line with an invoice # that is sitting
 * unused, was returned, or has been credited back — by the part alone.
 * "Check on Marcone" asks Marcone's API (read-only) whether each invoice's
 * part has been credited, ahead of the hourly check.
 */
function PartInvoicesTab({
  rows,
  totals,
  ready,
  tickets,
  filter,
  setFilter,
  statementLabel,
  scope,
  setScope,
  monthName,
  allCount,
  apiChecks,
  onCheck,
}: {
  scope: PartScope;
  setScope: (s: PartScope) => void;
  monthName: string;
  allCount: number;
  rows: PartInvoiceRow[];
  totals: Record<PartInvoiceState, { count: number; value: number }>;
  ready: boolean;
  tickets: { byId: Map<string, StatementTicketRef> } | null;
  filter: PartFilter;
  setFilter: (f: PartFilter) => void;
  statementLabel: string;
  apiChecks: Record<string, ApiCheck>;
  onCheck: (refs: string[], again?: boolean) => void;
}) {
  const [branch, setBranch] = useState("");
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<"days" | "value">("days");
  if (!ready) return <div className="py-10"><BrandedLoader label="Reading AHS parts…" /></div>;
  const ticketOf = (r: PartInvoiceRow) => (r.part.ticketId ? tickets?.byId.get(r.part.ticketId) ?? null : null);
  const branchName = (r: PartInvoiceRow) => {
    const loc = ticketOf(r)?.location ?? "";
    return loc ? uniqueBranches([loc])[0] ?? loc : NO_BRANCH;
  };
  const branches = [...new Set(rows.map(branchName))].sort((a, b) => (a === NO_BRANCH ? 1 : b === NO_BRANCH ? -1 : a.localeCompare(b)));
  const q = search.trim().toLowerCase();
  const rank: Record<PartInvoiceState, number> = { sitting: 0, returned: 1, credited: 2 };
  const shown = rows
    .filter((r) => (filter === "" ? true : filter === "open" ? r.state !== "credited" : r.state === filter))
    .filter((r) => !branch || branchName(r) === branch)
    .filter((r) => !q || [r.part.partNo, r.part.invoiceNo, r.part.raNo, r.part.creditNo, r.part.description ?? "", r.part.status, ticketOf(r)?.ticketNo ?? ""].some((v) => v.toLowerCase().includes(q)))
    .sort((a, b) => rank[a.state] - rank[b.state] || (sortBy === "value" ? b.value - a.value : (b.days ?? -1) - (a.days ?? -1)) || a.part.partNo.localeCompare(b.part.partNo));
  const shownValue = round2(shown.reduce((s, r) => s + r.value, 0));
  // Only parts not credited yet are asked about — a credit on the part or on the statement already answers it.
  const refs = [...new Set(shown.filter((r) => r.state !== "credited").map((r) => distributorInvoiceRef("Marcone", r.part.invoiceNo)).filter(Boolean))];
  const verdicts = shown.map((r) => apiVerdict(r, apiChecks));
  const checking = verdicts.filter((v) => v.kind === "loading").length;
  const apiCreditedNotInAhs = shown.filter((r, i) => verdicts[i].kind === "credited" && r.state !== "credited").length;
  const chip = (key: PartFilter, label: string, tone: string, title: string) => (
    <button key={key || "all"} type="button" onClick={() => setFilter(key)} title={title} className={`rounded-full border px-2 py-0.5 ${tone} ${filter === key ? "ring-2 ring-white/60" : "opacity-85 hover:opacity-100"}`}>
      {label}
    </button>
  );
  return (
    <div>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-white/10 px-3 py-2 text-[11px]">
        {chip("open", `Not credited yet ${(totals.sitting.count + totals.returned.count).toLocaleString()} · ${money(totals.sitting.value + totals.returned.value)}`, "border-rose-400/40 bg-rose-500/15 text-rose-200", "Sitting unused or returned, with no credit yet")}
        {(["sitting", "returned", "credited"] as const).map((st) =>
          chip(st, `${PART_INVOICE_STATE_LABEL[st]} ${totals[st].count.toLocaleString()} · ${money(totals[st].value)}`, PART_STATE_TONE[st], st === "credited" ? "Credited: on the part (stamped by the hourly Marcone API check, or a Credit # entered on it) or on the Marcone statement — not asked about on Marcone" : st === "returned" ? "Sent back (RA - … / Defective), no credit yet" : "Never used on a job (not Used / Claimed / PAID), not returned, no credit"),
        )}
        {chip("", "All", filter === "" ? "border-blue-400 bg-blue-600 text-white" : "border-white/15 text-slate-300 hover:bg-white/5", "Every part listed here")}
        <select
          value={scope}
          onChange={(e) => setScope(e.target.value as PartScope)}
          aria-label="Which parts"
          title="Which parts to list"
          className="ml-2 rounded-md border border-white/15 bg-slate-950 px-2 py-0.5 text-white focus:outline-none focus:border-blue-500"
        >
          <option value="month">Invoiced in {monthName}</option>
          <option value="statement">On the {statementLabel} statement</option>
          <option value="all">All months ({allCount.toLocaleString()})</option>
        </select>
        <select value={branch} onChange={(e) => setBranch(e.target.value)} aria-label="Branch" className="rounded-md border border-white/15 bg-slate-950 px-2 py-0.5 text-white focus:outline-none focus:border-blue-500">
          <option value="">All branches</option>
          {branches.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
        <select value={sortBy} onChange={(e) => setSortBy(e.target.value as "days" | "value")} aria-label="Sort" className="rounded-md border border-white/15 bg-slate-950 px-2 py-0.5 text-white focus:outline-none focus:border-blue-500">
          <option value="days">Oldest first</option>
          <option value="value">Highest value first</option>
        </select>
        <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="part #, invoice #, ticket, RA #…" className="w-48 rounded-md border border-white/15 bg-slate-950 px-2 py-0.5 text-white focus:outline-none focus:border-blue-500" />
        <span className="ml-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => onCheck(refs)}
            disabled={!refs.length || checking > 0}
            title="Look the not-credited parts' invoices up on Marcone's API now (read-only) — a part line with units returned has been credited. Parts already credited (on the part or on the statement) aren't asked about."
            className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-slate-800/70 px-2 py-0.5 text-slate-200 hover:bg-slate-700 disabled:opacity-40"
          >
            {checking ? <Loader2 className="h-3 w-3 animate-spin" /> : <Search className="h-3 w-3" />} {checking ? `Checking ${checking}…` : `Check not credited on Marcone (${refs.length.toLocaleString()} invoice${refs.length === 1 ? "" : "s"})`}
          </button>
          {refs.some((r) => apiChecks[r] && !("loading" in apiChecks[r] && apiChecks[r].loading)) && !checking && (
            <button type="button" onClick={() => onCheck(refs, true)} className="rounded-md px-1.5 py-0.5 text-slate-400 hover:bg-white/5 hover:text-white" title="Ask Marcone again for these invoices">Check again</button>
          )}
        </span>
      </div>
      <p className="border-b border-white/10 px-3 py-1.5 text-[11px] text-slate-400">
        {scope === "month" ? <>Parts invoiced in {monthName} (ordered that month when there&apos;s no invoice date). </> : scope === "statement" ? <>Parts whose invoice is open on the {statementLabel} statement, or whose credit is on it. </> : null}
        By the part&apos;s own invoice: <span className="text-emerald-300">Credited back</span> = the credit is on the part (stamped by the hourly Marcone API check, or a Credit # entered on it) or on the Marcone statement (its Credit #, or a returned-part credit for its RA #) — no need to ask Marcone; <span className="text-violet-300">Returned</span> = RA - … / Defective, no credit yet; <span className="text-amber-300">Sitting</span> = never used on a job, no credit. Used / claimed parts with no credit aren&apos;t listed.
        {apiCreditedNotInAhs > 0 && <span className="ml-1 font-semibold text-emerald-300">{plural(apiCreditedNotInAhs, "part")} already credited on Marcone — the hourly check will stamp {apiCreditedNotInAhs === 1 ? "it" : "them"}.</span>}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-white/10 bg-white/5 text-slate-400">
              <th className="px-2 py-2 text-left font-semibold">State</th>
              <th className="px-2 py-2 text-left font-semibold">Ticket</th>
              <th className="px-2 py-2 text-left font-semibold">Branch</th>
              <th className="px-2 py-2 text-left font-semibold">Part #</th>
              <th className="px-2 py-2 text-left font-semibold">Description</th>
              <th className="px-2 py-2 text-left font-semibold">Part status</th>
              <th className="px-2 py-2 text-left font-semibold">Invoice #</th>
              <th className="px-2 py-2 text-left font-semibold">Invoiced</th>
              <th className="px-2 py-2 text-right font-semibold">Days</th>
              <th className="px-2 py-2 text-right font-semibold">Value</th>
              <th className="px-2 py-2 text-left font-semibold">RA #</th>
              <th className="px-2 py-2 text-left font-semibold">Credit</th>
              <th className="px-2 py-2 text-left font-semibold" title={`Is the invoice still open on the ${statementLabel} statement?`}>On statement</th>
              <th className="px-2 py-2 text-left font-semibold">Marcone API</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 ? (
              <tr><td colSpan={14} className="px-4 py-10 text-center text-slate-400">No parts match these filters.</td></tr>
            ) : (
              shown.map((r, i) => {
                const t = ticketOf(r);
                const v = verdicts[i];
                const ref = distributorInvoiceRef("Marcone", r.part.invoiceNo);
                return (
                  <tr key={r.part.id} className={`border-b border-white/5 hover:bg-white/5 ${i % 2 ? "bg-white/[0.02]" : ""}`}>
                    <td className="px-2 py-1"><span className={`whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10px] ${PART_STATE_TONE[r.state]}`}>{PART_INVOICE_STATE_LABEL[r.state]}</span></td>
                    <td className="px-2 py-1">{t ? <Link to="/ticket/$ticketNo" params={{ ticketNo: t.ticketNo }} className="font-mono text-blue-400 hover:underline" title={t.status}>{t.ticketNo}</Link> : <span className="text-slate-600">—</span>}</td>
                    <td className="px-2 py-1 text-slate-300">{branchName(r) === NO_BRANCH ? "" : branchName(r)}</td>
                    <td className="px-2 py-1 font-mono text-slate-200">{r.part.partNo}</td>
                    <td className="max-w-[200px] truncate px-2 py-1 text-slate-300" title={r.part.description}>{r.part.description}</td>
                    <td className="px-2 py-1 text-slate-300">{r.part.status || "—"}</td>
                    <td className="px-2 py-1 font-mono text-slate-200">{r.part.invoiceNo}</td>
                    <td className="px-2 py-1 tabular-nums text-slate-300">{mdy(r.part.invoiceDate || r.part.poDate || "")}</td>
                    <td className={`px-2 py-1 text-right tabular-nums ${r.state === "credited" ? "text-slate-500" : (r.days ?? 0) >= 60 ? "font-semibold text-rose-300" : (r.days ?? 0) >= 30 ? "text-amber-300" : "text-slate-300"}`}>{r.days ?? ""}</td>
                    <td className="px-2 py-1 text-right tabular-nums text-slate-200">{r.value ? money(r.value) : ""}</td>
                    <td className="px-2 py-1 font-mono text-slate-300">{r.part.raNo}</td>
                    <td className="px-2 py-1 text-slate-300">
                      {r.state === "credited" ? (
                        <span className="inline-flex flex-wrap items-center gap-x-1.5 whitespace-nowrap text-emerald-300">
                          {isPartCredited(r.part) && (
                            <span title={r.part.creditedAt ? `Stamped by the ${r.part.creditSource || "Marcone"} API check ${new Date(r.part.creditedAt).toLocaleString("en-US")}` : "Credit # / amount entered on the part"}>
                              {[r.part.creditNo, r.part.creditAmount ? money(r.part.creditAmount) : "", r.part.creditedAt ? mdy(r.part.creditedAt.slice(0, 10)) : ""].filter(Boolean).join(" · ") || "Credited"}
                              {r.part.creditedAt ? " · API" : ""}
                            </span>
                          )}
                          {r.statementCredit && (
                            <span className="rounded border border-emerald-400/30 bg-emerald-500/10 px-1 py-px text-[10px]" title={`On the ${statementLabel} statement: credit ${r.statementCredit.documentNo} (${r.statementCredit.description}, ${mdy(r.statementCredit.docDate)})`}>
                              Statement {r.statementCredit.documentNo} · {money(Math.abs(r.statementCredit.amount))}
                            </span>
                          )}
                        </span>
                      ) : (
                        <span className="text-slate-600">—</span>
                      )}
                    </td>
                    <td className="px-2 py-1 text-slate-300">{r.invoiceOpen ? "Open" : <span className="text-slate-500" title="Not on this statement — already paid, or invoiced after it">—</span>}</td>
                    <td className="px-2 py-1">
                      {r.state === "credited" && v.kind === "none" ? (
                        <span className="whitespace-nowrap text-slate-500" title={r.statementCredit ? "Credited on the Marcone statement — no need to ask Marcone" : "Credited on the part — no need to ask Marcone"}>Not needed</span>
                      ) : v.kind === "none" ? (
                        ref ? (
                          <button type="button" onClick={() => onCheck([ref])} className="rounded border border-white/15 px-1.5 py-px text-[10px] text-slate-300 hover:bg-white/10" title="Look this invoice up on Marcone's API now">Check</button>
                        ) : (
                          <span className="text-slate-600" title={v.detail}>—</span>
                        )
                      ) : (
                        <span className={`whitespace-nowrap ${API_TONE[v.kind]}`} title={v.detail}>{v.text}</span>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
          {shown.length > 0 && (
            <tfoot>
              <tr className="border-t border-white/15 bg-white/5 font-semibold text-white">
                <td colSpan={9} className="px-2 py-1.5">{plural(shown.length, "part")}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{money(shownValue)}</td>
                <td colSpan={4} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </div>
  );
}

function UploadModal({
  upload,
  existing,
  saving,
  onPickAgain,
  onClose,
  onSave,
}: {
  upload: { fileName: string; reading: boolean; parsed?: ParsedStatement; error?: string };
  existing: SavedStatement | null;
  saving: boolean;
  onPickAgain: () => void;
  onClose: () => void;
  onSave: () => void;
}) {
  const p = upload.parsed;
  const checks = p ? statementChecks(p) : [];
  const failed = checks.filter((c) => !c.ok).length;
  const t = p ? statementTotals(p.lines) : null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-white/15 bg-slate-900 p-4 text-sm text-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-3 flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold">Upload Marcone statement</h2>
            <p className="text-[11px] text-slate-400">{upload.fileName}</p>
          </div>
          <button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="rounded-md p-1 text-slate-400 hover:bg-white/10 hover:text-white"><X className="h-4 w-4" /></button>
        </div>

        {upload.reading ? (
          <p className="flex items-center gap-2 py-6 text-slate-300"><Loader2 className="h-4 w-4 animate-spin" /> Reading the PDF…</p>
        ) : upload.error || !p || !t ? (
          <div className="rounded-lg border border-rose-400/40 bg-rose-500/10 px-3 py-3 text-rose-100">
            <XCircle className="mr-1.5 inline h-4 w-4" /> {upload.error ?? "Couldn't read that PDF."}
            <p className="mt-1 text-[11px] text-rose-200/80">Upload the statement PDF as Marcone sends it (the &quot;CUSTOMER STATEMENT&quot; with Open Credits &amp; Payments and Open Invoices).</p>
          </div>
        ) : (
          <>
            <dl className="mb-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
              <dt className="text-slate-400">Statement</dt>
              <dd className="font-semibold">{statementMonthLabel(p.statementMonth)} · account {p.accountNo || "?"}</dd>
              <dt className="text-slate-400">To be applied on {mdy(p.creditsApplyDate)}</dt>
              <dd className="tabular-nums text-emerald-300">{money(p.creditsTotal)}</dd>
              <dt className="text-slate-400">Balance due {mdy(p.balanceDueDate)}</dt>
              <dd className="tabular-nums font-semibold text-amber-300">{money(p.balanceDue)}</dd>
              <dt className="text-slate-400">Lines read</dt>
              <dd>{plural(t.creditCount, "credit")} · {plural(t.invoiceCount, "invoice")}</dd>
            </dl>
            <ul className="mb-3 space-y-1 rounded-lg border border-white/10 bg-white/5 px-3 py-2 text-xs">
              {checks.map((c) => (
                <li key={c.label} className="flex items-start gap-1.5">
                  {c.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />}
                  <span>
                    {c.label} <span className={c.ok ? "text-slate-400" : "text-amber-200"}>— {c.detail}</span>
                  </span>
                </li>
              ))}
            </ul>
            {p.skipped.length > 0 && (
              <details className="mb-3 text-[11px] text-amber-200">
                <summary className="cursor-pointer">Rows not read ({p.skipped.length})</summary>
                <ul className="mt-1 max-h-32 overflow-y-auto font-mono text-slate-300">{p.skipped.map((s, i) => <li key={i}>{s}</li>)}</ul>
              </details>
            )}
            {existing && (
              <p className="mb-3 rounded-md border border-amber-400/30 bg-amber-500/10 px-2 py-1.5 text-xs text-amber-100">
                Replaces the {statementMonthLabel(existing.statementMonth)} statement for account {existing.accountNo}
                {existing.uploadedByName ? ` uploaded by ${existing.uploadedByName}` : ""}.
              </p>
            )}
            {failed > 0 && <p className="mb-3 text-xs text-amber-200">Some totals don&apos;t match — check the PDF is the whole statement before saving.</p>}
          </>
        )}

        <div className="flex justify-end gap-2">
          {!upload.reading && (upload.error || !p) && (
            <button type="button" onClick={onPickAgain} className="rounded-md border border-white/15 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700">Pick another PDF</button>
          )}
          <button type="button" onClick={onClose} disabled={saving} className="rounded-md border border-white/15 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700">Cancel</button>
          {p && !upload.error && (
            <button type="button" onClick={onSave} disabled={saving} className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 ${failed ? "bg-amber-600 hover:bg-amber-500" : "bg-emerald-600 hover:bg-emerald-500"}`}>
              {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {saving ? "Saving…" : failed ? "Save anyway" : existing ? "Replace statement" : "Save statement"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
