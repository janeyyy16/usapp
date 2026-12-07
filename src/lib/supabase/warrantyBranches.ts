/**
 * Reads for BizOps → Warranty Company Branches (src/lib/warrantyBranches.ts).
 * Two light reads of `tickets` (company-scoped by RLS), no customers:
 *   - getWarrantyOpenTickets: every ticket not in a closed status (the page
 *     drops anything statusGroupOf doesn't call open, so the filter only
 *     saves download) — about 2,300 rows;
 *   - getWarrantyRecentTickets: every ticket created in the last `days`, any
 *     status — larger (about 8,700 for 60 days), so the page shows the open
 *     tickets first and adds this when it arrives.
 */
import { supabase } from "./client";
import { selectAllPages } from "./selectAllPages";
import { sanitizeLocation } from "@/lib/servicePowerPayloads";
import type { WarrantyTicketRow } from "@/lib/warrantyBranches";

// The closed statuses tickets actually carry (CL-Completed kept for older rows).
const CLOSED_STATUSES = ["CL-Data-Closed", "CL-Cancelled", "CL-Claimed", "CL-Completed"];

const toRow = (r: any): WarrantyTicketRow => ({
  ticketNo: String(r.ticket_no ?? ""),
  source: String(r.ticket_source ?? ""),
  sourceEdited: Boolean(r.source_edited_by_user),
  location: sanitizeLocation(String(r.location ?? "")),
  status: String(r.status ?? ""),
  createdAt: String(r.created_at ?? ""),
  scheduleDate: r.schedule_date ? String(r.schedule_date) : "",
  technician: String(r.technician ?? ""),
});

export async function getWarrantyOpenTickets(): Promise<WarrantyTicketRow[]> {
  const { data, error } = await selectAllPages<any>(() =>
    supabase
      .from("tickets")
      .select("id, ticket_no, ticket_source, source_edited_by_user, location, status, created_at, schedule_date, technician")
      .not("status", "in", `(${CLOSED_STATUSES.map((s) => `"${s}"`).join(",")})`)
      .order("id"),
  );
  if (error) throw new Error(error.message);
  return data.map(toRow);
}

export async function getWarrantyRecentTickets(days: number): Promise<WarrantyTicketRow[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const { data, error } = await selectAllPages<any>(() =>
    supabase
      .from("tickets")
      .select("id, ticket_no, ticket_source, source_edited_by_user, location, status, created_at")
      .gte("created_at", since)
      .order("id"),
  );
  if (error) throw new Error(error.message);
  return data.map(toRow);
}
