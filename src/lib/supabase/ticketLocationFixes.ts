/**
 * Corrected map pins from "Report Wrong Location" (migration 0537) — one per
 * ticket, used by Work Planner and Work Map before any geocoding. The
 * customer's address itself is never changed. Each save / undo is also
 * written to the ticket's history.
 */
import { supabase } from "./client";
import { logTicketAuditEntry } from "./tickets";

export interface TicketLocationFix {
  ticketId: string;
  ticketNo: string;
  lat: number;
  lng: number;
  addressUsed: string | null;
  reportedByName: string | null;
  reportedAt: string;
}

/** 42P01 / PGRST205 — migration 0537 hasn't been run yet. */
function isMissingTable(error: { code?: string } | null): boolean {
  return error?.code === "42P01" || error?.code === "PGRST205";
}

export const TICKET_LOCATION_FIX_MIGRATION_MISSING = "Saving a corrected location needs migration 0537 in Supabase — run it, then try again.";

function fromRow(r: any): TicketLocationFix {
  return { ticketId: r.ticket_id, ticketNo: r.ticket_no, lat: Number(r.lat), lng: Number(r.lng), addressUsed: r.address_used ?? null, reportedByName: r.reported_by_name ?? null, reportedAt: r.reported_at };
}

/** Every corrected pin for the company, by ticket id — empty (not an error) before migration 0537. */
export async function getTicketLocationFixes(): Promise<Map<string, TicketLocationFix>> {
  const out = new Map<string, TicketLocationFix>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("ticket_location_fixes")
      .select("ticket_id, ticket_no, lat, lng, address_used, reported_by_name, reported_at")
      .range(from, from + 999);
    if (isMissingTable(error)) return out;
    if (error) throw error;
    for (const r of data ?? []) out.set(r.ticket_id, fromRow(r));
    if (!data || data.length < 1000) break;
  }
  return out;
}

const fmtPoint = (lat: number | null | undefined, lng: number | null | undefined) =>
  lat == null || lng == null ? "no pin" : `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

/** Saves (or replaces) the ticket's corrected pin and notes it in the ticket's history. */
export async function saveTicketLocationFix(input: {
  ticketId: string;
  ticketNo: string;
  lat: number;
  lng: number;
  addressUsed: string;
  previous: { lat: number; lng: number } | null;
  reportedBy: string | null;
  reportedByName: string;
}): Promise<TicketLocationFix> {
  const { data, error } = await supabase
    .from("ticket_location_fixes")
    .upsert(
      {
        ticket_id: input.ticketId,
        ticket_no: input.ticketNo,
        lat: input.lat,
        lng: input.lng,
        address_used: input.addressUsed,
        previous_lat: input.previous?.lat ?? null,
        previous_lng: input.previous?.lng ?? null,
        reported_by: input.reportedBy,
        reported_by_name: input.reportedByName,
      },
      { onConflict: "ticket_id" }
    )
    .select("ticket_id, ticket_no, lat, lng, address_used, reported_by_name, reported_at");
  if (isMissingTable(error)) throw new Error(TICKET_LOCATION_FIX_MIGRATION_MISSING);
  if (error) throw error;
  // A write the database quietly refuses comes back with no rows — say so instead of "Saved".
  if (!data?.length) throw new Error("The corrected location wasn't saved — this account can't change it.");
  await logTicketAuditEntry({
    ticketId: input.ticketId,
    action: "Location reported wrong",
    field: "Map location",
    beforeValue: fmtPoint(input.previous?.lat, input.previous?.lng),
    afterValue: `${input.addressUsed} (${fmtPoint(input.lat, input.lng)})`,
    changedBy: input.reportedBy,
  }).catch((err) => console.warn("[location fix] history entry failed (the pin was saved):", err));
  return fromRow(data[0]);
}

/** Removes the corrected pin — the map goes back to finding it from the address. */
export async function deleteTicketLocationFix(fix: TicketLocationFix, changedBy: string | null): Promise<void> {
  const { data, error } = await supabase.from("ticket_location_fixes").delete().eq("ticket_id", fix.ticketId).select("ticket_id");
  if (isMissingTable(error)) throw new Error(TICKET_LOCATION_FIX_MIGRATION_MISSING);
  if (error) throw error;
  if (!data?.length) throw new Error("The corrected location wasn't removed — this account can't change it.");
  await logTicketAuditEntry({
    ticketId: fix.ticketId,
    action: "Location correction undone",
    field: "Map location",
    beforeValue: `${fix.addressUsed ?? "corrected pin"} (${fmtPoint(fix.lat, fix.lng)})`,
    afterValue: "from the address again",
    changedBy,
  }).catch((err) => console.warn("[location fix] history entry failed (the pin was removed):", err));
}
