/**
 * BizOps → Warranty Company Branches: which branches handle each warranty
 * company's tickets (Square Trade, Assurant, GE …), found from the tickets
 * themselves — nothing is kept by hand.
 *
 *   - The companies are every Work Order Source the tickets carry (the same
 *     source Ticket List shows: resolveTicketSource), spellings merged
 *     ("*SPPN" = "SPPN", "Centricity" = "CENTRICITY").
 *   - A branch handles a company when it has at least one of its tickets
 *     open now (statusGroupOf = "open"; Need Cancel counts as open).
 *   - Branches that had the company's tickets in the recent window but none
 *     open now are listed apart ("quiet"), with their last ticket date.
 *   - Open tickets with no branch are listed apart too.
 */
import { branchMatchKey } from "./branchName";
import { resolveTicketSource } from "./mfgSource";
import { statusGroupOf } from "./ticketData";

/** One ticket as read for this page (tickets.* columns, location already cleaned). */
export interface WarrantyTicketRow {
  ticketNo: string;
  /** tickets.ticket_source as stored. */
  source: string;
  sourceEdited: boolean;
  location: string;
  status: string;
  /** ISO timestamp. */
  createdAt: string;
  scheduleDate?: string;
  technician?: string;
}

export interface WarrantyOpenTicket {
  ticketNo: string;
  status: string;
  createdAt: string;
  scheduleDate: string;
  technician: string;
}

export interface WarrantyCompanyBranch {
  /** As shown ("Jackson, MS"). */
  branch: string;
  /** branchMatchKey of it. */
  key: string;
  /** Open now, oldest first. */
  open: WarrantyOpenTicket[];
  /** Tickets created in the recent window (any status). */
  recent: number;
  /** Newest ticket's created date seen (ISO), "" if none. */
  lastTicketAt: string;
}

export interface WarrantyCompany {
  /** Merged key ("SQUARE TRADE"); "" = tickets with no source. */
  key: string;
  label: string;
  openCount: number;
  /** Branches with open tickets, most open first. */
  branches: WarrantyCompanyBranch[];
  /** Recent tickets but none open now, newest first. */
  quiet: WarrantyCompanyBranch[];
  /** Open tickets with no branch, oldest first. */
  noBranch: WarrantyOpenTicket[];
}

/** "*SPPN" → "SPPN", "Centricity" → "CENTRICITY", "  square   trade " → "SQUARE TRADE". */
export function warrantyCompanyKey(resolvedSource: string): string {
  return String(resolvedSource ?? "").trim().replace(/^\*+/, "").replace(/\s+/g, " ").toUpperCase();
}

export function warrantyCompanyLabel(key: string): string {
  return key || "No source";
}

const branchLabel = (location: string) => String(location ?? "").trim().replace(/\s*,\s*/g, ", ");

const openTicket = (r: WarrantyTicketRow): WarrantyOpenTicket => ({
  ticketNo: r.ticketNo,
  status: r.status,
  createdAt: r.createdAt,
  scheduleDate: r.scheduleDate ?? "",
  technician: r.technician ?? "",
});

const byCreated = (a: WarrantyOpenTicket, b: WarrantyOpenTicket) => a.createdAt.localeCompare(b.createdAt) || a.ticketNo.localeCompare(b.ticketNo);

/**
 * Group tickets into companies → branches.
 *
 * `openRows` may include closed tickets (they're dropped here by status);
 * `recentRows` are tickets created in the recent window, any status. A
 * ticket in both counts once as open and once as recent.
 */
export function buildWarrantyCompanies(openRows: WarrantyTicketRow[], recentRows: WarrantyTicketRow[]): WarrantyCompany[] {
  type Acc = { key: string; branches: Map<string, WarrantyCompanyBranch>; noBranch: WarrantyOpenTicket[] };
  const companies = new Map<string, Acc>();
  const companyOf = (r: WarrantyTicketRow): Acc => {
    const key = warrantyCompanyKey(resolveTicketSource(r.source, r.ticketNo, r.sourceEdited));
    let c = companies.get(key);
    if (!c) companies.set(key, (c = { key, branches: new Map(), noBranch: [] }));
    return c;
  };
  const branchOf = (c: Acc, location: string): WarrantyCompanyBranch | null => {
    const key = branchMatchKey(location);
    if (!key) return null;
    let b = c.branches.get(key);
    if (!b) c.branches.set(key, (b = { branch: branchLabel(location), key, open: [], recent: 0, lastTicketAt: "" }));
    return b;
  };
  const seen = (b: WarrantyCompanyBranch, createdAt: string) => {
    if (createdAt > b.lastTicketAt) b.lastTicketAt = createdAt;
  };

  const openSeen = new Set<string>();
  for (const r of openRows) {
    if (statusGroupOf(r.status) !== "open" || openSeen.has(r.ticketNo)) continue;
    openSeen.add(r.ticketNo);
    const c = companyOf(r);
    const b = branchOf(c, r.location);
    if (!b) c.noBranch.push(openTicket(r));
    else {
      b.open.push(openTicket(r));
      seen(b, r.createdAt);
    }
  }
  const recentSeen = new Set<string>();
  for (const r of recentRows) {
    if (recentSeen.has(r.ticketNo)) continue;
    recentSeen.add(r.ticketNo);
    const b = branchOf(companyOf(r), r.location);
    if (!b) continue;
    b.recent++;
    seen(b, r.createdAt);
  }

  const out: WarrantyCompany[] = [];
  for (const c of companies.values()) {
    const all = [...c.branches.values()];
    for (const b of all) b.open.sort(byCreated);
    const branches = all
      .filter((b) => b.open.length > 0)
      .sort((a, b) => b.open.length - a.open.length || a.branch.localeCompare(b.branch));
    const quiet = all
      .filter((b) => b.open.length === 0 && b.recent > 0)
      .sort((a, b) => b.lastTicketAt.localeCompare(a.lastTicketAt) || a.branch.localeCompare(b.branch));
    const openCount = branches.reduce((n, b) => n + b.open.length, 0) + c.noBranch.length;
    if (openCount === 0 && quiet.length === 0) continue;
    out.push({ key: c.key, label: warrantyCompanyLabel(c.key), openCount, branches, quiet, noBranch: c.noBranch.sort(byCreated) });
  }
  // Most open first; "No source" last.
  return out.sort((a, b) => Number(!a.key) - Number(!b.key) || b.openCount - a.openCount || a.label.localeCompare(b.label));
}

/** Whole days from an ISO timestamp to `now` (0 for today / the future / blank). */
export function daysOpen(createdAt: string, now: Date = new Date()): number {
  const t = Date.parse(createdAt);
  if (Number.isNaN(t)) return 0;
  return Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
}

/** "Address 1, Address 2, City, ST 12345" — blank parts left out. */
export function formatBranchAddress(l: { address1?: string; address2?: string; city?: string; state?: string; zipCode?: string } | null | undefined): string {
  if (!l) return "";
  const stateZip = [l.state, l.zipCode].map((s) => String(s ?? "").trim()).filter(Boolean).join(" ");
  return [l.address1, l.address2, l.city, stateZip]
    .map((s) => String(s ?? "").trim().replace(/,+$/, ""))
    .filter(Boolean)
    .join(", ");
}
