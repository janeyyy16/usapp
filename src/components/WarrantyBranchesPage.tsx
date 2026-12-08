/**
 * BizOps → Warranty Company Branches: pick a warranty company (Square Trade,
 * Assurant, GE …) to see which branches handle its tickets, each with its
 * address and the tickets open now. Found from the tickets themselves
 * (src/lib/warrantyBranches.ts) — a branch is listed while it has one of
 * the company's tickets open; nothing to keep up by hand.
 */
import { Fragment, useEffect, useMemo, useState } from "react";
import { WarrantyTicketStatsChart } from "@/components/WarrantyTicketStatsChart";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronDown, ChevronLeft, ChevronRight, Download, RefreshCw } from "lucide-react";
import type { ModuleDef, SubModuleDef } from "@/lib/modules";
import { useSmartBack } from "@/hooks/useSmartBack";
import { useAuth } from "@/lib/auth";
import { BrandedLoader } from "@/components/BrandedLoader";
import { branchMatchKey, sameBranch } from "@/lib/branchName";
import { getLocations, type LocationRow } from "@/lib/supabase/locationManagement";
import { getWarrantyOpenTickets, getWarrantyRecentTickets } from "@/lib/supabase/warrantyBranches";
import {
  buildWarrantyCompanies,
  daysOpen,
  formatBranchAddress,
  type WarrantyCompany,
  type WarrantyOpenTicket,
  type WarrantyTicketRow,
} from "@/lib/warrantyBranches";

const RECENT_DAYS = 60;
const PICK_KEY = "ahs:warranty-branches-company";

const readPick = () => {
  try {
    return localStorage.getItem(PICK_KEY);
  } catch {
    return null;
  }
};
const savePick = (key: string) => {
  try {
    localStorage.setItem(PICK_KEY, key);
  } catch {
    /* private window */
  }
};

const shortDate = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  if (!m) return "";
  // created_at is a timestamp: show the local day; a plain date shows as is.
  if (iso.length > 10) {
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime())) return d.toLocaleDateString("en-US");
  }
  return `${Number(m[2])}/${Number(m[3])}/${m[1]}`;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export function WarrantyBranchesPage({ mod }: { mod: ModuleDef; sub: SubModuleDef }) {
  const navigate = useNavigate();
  const goBack = useSmartBack(() => navigate({ to: "/m/$module", params: { module: mod.slug } }));
  const { allowedLocations } = useAuth();

  const [openRows, setOpenRows] = useState<WarrantyTicketRow[]>([]);
  const [recentRows, setRecentRows] = useState<WarrantyTicketRow[]>([]);
  const [locations, setLocations] = useState<LocationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [recentLoading, setRecentLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [recentError, setRecentError] = useState<string | null>(null);
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [pick, setPick] = useState<string | null>(() => readPick());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  // Open tickets show first; the last-60-days read (bigger) fills in after.
  const load = async () => {
    setLoading(true);
    setRecentLoading(true);
    setError(null);
    setRecentError(null);
    const recent = getWarrantyRecentTickets(RECENT_DAYS).then(
      (rows) => ({ rows, error: null as string | null }),
      (e) => ({ rows: null, error: e instanceof Error ? e.message : String(e) }),
    );
    try {
      const [open, locs] = await Promise.all([getWarrantyOpenTickets(), getLocations().catch(() => [] as LocationRow[])]);
      setOpenRows(open);
      setLocations(locs);
      setLoadedAt(new Date());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
    const r = await recent;
    if (r.rows) setRecentRows(r.rows);
    setRecentError(r.error);
    setRecentLoading(false);
  };

  useEffect(() => {
    void load();
  }, []);

  // Same branch access as Ticket List; tickets with no branch only for those who see every branch.
  const companies = useMemo(() => {
    const allowed = (r: WarrantyTicketRow) =>
      allowedLocations === null || (!!branchMatchKey(r.location) && allowedLocations.some((a) => sameBranch(a, r.location)));
    return buildWarrantyCompanies(openRows.filter(allowed), recentRows.filter(allowed));
  }, [openRows, recentRows, allowedLocations]);

  const company: WarrantyCompany | null = companies.find((c) => c.key === pick) ?? companies[0] ?? null;

  const choose = (key: string) => {
    setPick(key);
    savePick(key);
    setExpanded(new Set());
  };

  const addressOf = (branch: string) => formatBranchAddress(locations.find((l) => sameBranch(l.location, branch)));

  const toggle = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const download = async () => {
    if (!company) return;
    const XLSX = await import("xlsx");
    const wb = XLSX.utils.book_new();
    const branchesAoa: (string | number)[][] = [
      [`BRANCH WITH ${company.label}`],
      ["Area Name", "Address", "Open Tickets", "Oldest Open (days)"],
      ...company.branches.map((b) => [b.branch, addressOf(b.branch), b.open.length, daysOpen(b.open[0]?.createdAt ?? "")]),
    ];
    if (company.noBranch.length) branchesAoa.push(["(No branch)", "", company.noBranch.length, daysOpen(company.noBranch[0].createdAt)]);
    const ws = XLSX.utils.aoa_to_sheet(branchesAoa);
    ws["!cols"] = [{ wch: 18 }, { wch: 60 }, { wch: 13 }, { wch: 18 }];
    XLSX.utils.book_append_sheet(wb, ws, "Branches");
    const ticketAoa: (string | number)[][] = [["Branch", "Ticket #", "Status", "Opened", "Days Open", "Schedule", "Technician"]];
    const addTickets = (branch: string, list: WarrantyOpenTicket[]) => {
      for (const t of list) ticketAoa.push([branch, t.ticketNo, t.status, shortDate(t.createdAt), daysOpen(t.createdAt), shortDate(t.scheduleDate), t.technician]);
    };
    for (const b of company.branches) addTickets(b.branch, b.open);
    addTickets("(No branch)", company.noBranch);
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ticketAoa), "Open Tickets");
    XLSX.writeFile(wb, `branches_${company.label.replace(/[^A-Za-z0-9]+/g, "_")}_${new Date().toLocaleDateString("en-CA")}.xlsx`);
  };

  const ticketTable = (list: WarrantyOpenTicket[]) => (
    <table className="w-full text-[11px]">
      <thead>
        <tr className="text-slate-400">
          <th className="px-2 py-1 text-left font-semibold">Ticket #</th>
          <th className="px-2 py-1 text-left font-semibold">Status</th>
          <th className="px-2 py-1 text-left font-semibold">Opened</th>
          <th className="px-2 py-1 text-right font-semibold">Days open</th>
          <th className="px-2 py-1 text-left font-semibold">Schedule</th>
          <th className="px-2 py-1 text-left font-semibold">Technician</th>
        </tr>
      </thead>
      <tbody>
        {list.map((t) => (
          <tr key={t.ticketNo} className="border-t border-white/5">
            <td className="px-2 py-1">
              <Link to="/ticket/$ticketNo" params={{ ticketNo: t.ticketNo }} className="font-mono text-blue-400 hover:underline">
                {t.ticketNo}
              </Link>
            </td>
            <td className="px-2 py-1 text-slate-200">{t.status}</td>
            <td className="px-2 py-1 text-slate-300">{shortDate(t.createdAt)}</td>
            <td className="px-2 py-1 text-right tabular-nums text-slate-300">{daysOpen(t.createdAt)}</td>
            <td className="px-2 py-1 text-slate-300">{shortDate(t.scheduleDate)}</td>
            <td className="px-2 py-1 text-slate-300">{t.technician}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div className="min-h-screen flex flex-col bg-slate-950 text-white">
      <main className="flex-1 max-w-[1400px] mx-auto w-full px-4 py-3">
        <div className="mb-2 flex items-center gap-3">
          <button type="button" onClick={goBack} className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-slate-800/70 px-2.5 py-1 text-xs text-slate-200 hover:bg-slate-700">
            <ChevronLeft className="h-3.5 w-3.5" /> {mod.label}
          </button>
        </div>

        <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
          <div>
            <h1 className="text-lg font-bold">Warranty Company Branches</h1>
            <p className="mt-0.5 text-[11px] text-slate-400">
              Pick a warranty company to see the branches handling its tickets and the tickets open at each. Found from the tickets automatically — a branch shows while it has one of the company&apos;s tickets open.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {loadedAt && <span className="text-[11px] text-slate-500">As of {loadedAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}</span>}
            <button
              type="button"
              onClick={() => void download()}
              disabled={!company || company.openCount === 0}
              title="Download this company's branches and open tickets as Excel"
              className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-slate-800/70 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <Download className="h-3.5 w-3.5" /> Download
            </button>
            <button type="button" onClick={() => void load()} disabled={loading} className="inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> {loading ? "Loading…" : "Refresh"}
            </button>
          </div>
        </div>

        {error && <p className="mb-2 text-xs text-rose-400">Couldn&apos;t load the tickets: {error}</p>}

        {loading && openRows.length === 0 ? (
          <div className="py-12"><BrandedLoader label="Reading open tickets…" /></div>
        ) : companies.length === 0 ? (
          <div className="rounded-xl border border-white/10 bg-white/5 px-4 py-10 text-center text-sm text-slate-300">No open tickets right now.</div>
        ) : (
          <>
            {/* Company picker — every Work Order Source found on the tickets */}
            <section className="mb-3 rounded-xl border border-white/10 bg-white/5 p-3">
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Warranty company</div>
              <div className="flex flex-wrap gap-1.5">
                {companies.map((c) => {
                  const active = company?.key === c.key;
                  return (
                    <button
                      key={c.key || "none"}
                      type="button"
                      onClick={() => choose(c.key)}
                      aria-pressed={active}
                      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs ${
                        active
                          ? "border-blue-400 bg-blue-600 text-white"
                          : c.openCount === 0
                            ? "border-white/10 text-slate-500 hover:bg-white/5"
                            : "border-white/15 text-slate-200 hover:bg-white/5"
                      }`}
                    >
                      <span className="font-semibold">{c.label}</span>
                      <span className={`tabular-nums ${active ? "text-blue-100" : "text-slate-400"}`}>{c.openCount.toLocaleString()}</span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-2 text-[10px] text-slate-500">The number is the company&apos;s open tickets. Each source is listed as the tickets carry it (Work Order Source).</p>
            </section>

            {company && (
              <>
                <WarrantyTicketStatsChart
                  companyKey={company.key}
                  companyLabel={company.label}
                  seedRows={recentLoading || recentError ? null : recentRows}
                  seedDays={RECENT_DAYS}
                />
                <section className="mb-3 rounded-xl border border-white/10 bg-white/5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-white/10 px-3 py-2">
                    <h2 className="text-sm font-semibold">
                      Branches with {company.label}
                      <span className="ml-2 font-normal text-slate-400">
                        {plural(company.branches.length, "branch", "branches")} · {plural(company.openCount, "open ticket")}
                        {company.noBranch.length > 0 && ` (${company.noBranch.length.toLocaleString()} with no branch)`}
                      </span>
                    </h2>
                    <span className="text-[11px] text-slate-500">Click a branch for its open tickets</span>
                  </div>
                  {company.branches.length === 0 ? (
                    <p className="px-3 py-6 text-center text-xs text-slate-400">No branch has an open {company.label} ticket right now.</p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-white/10 bg-white/5 text-slate-400">
                            <th className="px-3 py-1.5 text-left font-semibold">Area Name</th>
                            <th className="px-3 py-1.5 text-left font-semibold">Address</th>
                            <th className="px-3 py-1.5 text-right font-semibold">Open tickets</th>
                            <th className="px-3 py-1.5 text-right font-semibold whitespace-nowrap">Oldest open</th>
                            <th className="px-3 py-1.5 text-right font-semibold whitespace-nowrap">Last {RECENT_DAYS} days</th>
                          </tr>
                        </thead>
                        <tbody>
                          {company.branches.map((b) => {
                            const isOpen = expanded.has(b.key);
                            const address = addressOf(b.branch);
                            return (
                              <Fragment key={b.key}>
                                <tr onClick={() => toggle(b.key)} className={`cursor-pointer border-b border-white/5 ${isOpen ? "bg-blue-600/15" : "hover:bg-white/5"}`}>
                                  <td className="px-3 py-1.5 font-semibold whitespace-nowrap">
                                    {isOpen ? <ChevronDown className="mr-1 inline h-3.5 w-3.5 text-slate-400" /> : <ChevronRight className="mr-1 inline h-3.5 w-3.5 text-slate-400" />}
                                    {b.branch}
                                  </td>
                                  <td className={`px-3 py-1.5 ${address ? "text-slate-300" : "text-slate-600"}`}>{address || "Not in Location Management"}</td>
                                  <td className="px-3 py-1.5 text-right font-semibold tabular-nums">{b.open.length}</td>
                                  <td className="px-3 py-1.5 text-right tabular-nums text-slate-300 whitespace-nowrap">{daysOpen(b.open[0]?.createdAt ?? "")} days</td>
                                  <td className="px-3 py-1.5 text-right tabular-nums text-slate-400">{recentLoading ? "…" : b.recent}</td>
                                </tr>
                                {isOpen && (
                                  <tr className="border-b border-white/10 bg-slate-900/60">
                                    <td colSpan={5} className="px-3 py-2">{ticketTable(b.open)}</td>
                                  </tr>
                                )}
                              </Fragment>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                {company.noBranch.length > 0 && (
                  <section className="mb-3 rounded-xl border border-amber-400/30 bg-amber-500/5">
                    <div className="border-b border-amber-400/20 px-3 py-2 text-sm font-semibold text-amber-100">
                      Open {company.label} tickets with no branch
                      <span className="ml-2 font-normal text-amber-200/80">{plural(company.noBranch.length, "ticket")} — set a branch on the ticket so it shows above</span>
                    </div>
                    <div className="overflow-x-auto px-1 py-1">{ticketTable(company.noBranch)}</div>
                  </section>
                )}

                {recentLoading && (
                  <p className="mb-3 inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                    <RefreshCw className="h-3 w-3 animate-spin" /> Reading the last {RECENT_DAYS} days of tickets…
                  </p>
                )}
                {recentError && <p className="mb-3 text-[11px] text-amber-300">The last {RECENT_DAYS} days didn&apos;t load ({recentError}) — the open tickets above are complete.</p>}

                {company.quiet.length > 0 && (
                  <section className="mb-3 rounded-xl border border-white/10 bg-white/5">
                    <div className="border-b border-white/10 px-3 py-2 text-sm font-semibold text-slate-300">
                      Had {company.label} tickets in the last {RECENT_DAYS} days, none open now
                      <span className="ml-2 font-normal text-slate-500">not counted above</span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-white/10 text-slate-500">
                            <th className="px-3 py-1.5 text-left font-semibold">Area Name</th>
                            <th className="px-3 py-1.5 text-left font-semibold">Address</th>
                            <th className="px-3 py-1.5 text-right font-semibold whitespace-nowrap">Last ticket</th>
                            <th className="px-3 py-1.5 text-right font-semibold whitespace-nowrap">Last {RECENT_DAYS} days</th>
                          </tr>
                        </thead>
                        <tbody>
                          {company.quiet.map((b) => (
                            <tr key={b.key} className="border-b border-white/5 text-slate-400">
                              <td className="px-3 py-1.5 font-medium whitespace-nowrap">{b.branch}</td>
                              <td className="px-3 py-1.5">{addressOf(b.branch)}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums whitespace-nowrap">{shortDate(b.lastTicketAt)}</td>
                              <td className="px-3 py-1.5 text-right tabular-nums">{b.recent}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}
              </>
            )}

            <p className="text-[10px] text-slate-500">
              Open = any status except CL-Data-Closed, CL-Claimed and CL-Cancelled (Need Cancel counts as open). The company is the ticket&apos;s Work Order Source, as Ticket List shows it.
              Addresses come from Location Management.{allowedLocations !== null && " Only your branches are shown."}
            </p>
          </>
        )}
      </main>
    </div>
  );
}
