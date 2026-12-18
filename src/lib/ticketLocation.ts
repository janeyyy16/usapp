/**
 * Where a ticket's map pin goes (2026-12-18). 15% of recent tickets have a
 * customer address that's only a city — no street, state or ZIP — so the
 * map looked up just "HUNTINGDON," and got Huntingdon, PA for a Jackson, TN
 * branch customer (Huntingdon, TN is ~50 mi from Jackson). Two rules fix
 * that without anyone clicking:
 *   1. only a town on file: ask for the namesake NEAREST the branch office
 *      (Huntingdon, TN for Jackson, TN; Fairview Heights, IL for St. Louis),
 *      then "town, branch state" as the backup; a missing state on a fuller
 *      address is taken from the branch;
 *   2. a match more than MAX_MILES_FROM_BRANCH from the branch office isn't
 *      this branch's customer — the next lookup is tried instead.
 * "Report Wrong Location" (Work Planner) re-runs this without the cache, or
 * takes a typed correction, and saves the pin for that ticket
 * (src/lib/supabase/ticketLocationFixes.ts, migration 0537).
 */
import { haversineMiles, type LatLng } from "@/lib/mapEngine";

/** Farther than this from the branch office = not this branch's customer, so not a believable pin. */
export const MAX_MILES_FROM_BRANCH = 200;

export interface TicketAddressParts {
  street?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
}

const clean = (v: string | null | undefined) => String(v ?? "").replace(/\s+/g, " ").replace(/^[\s,]+|[\s,]+$/g, "").trim();

/**
 * The ticket's address as lookups, most precise first. A missing state is
 * filled from the branch (`branchState`); a ZIP keeps only its first five
 * digits. A bare city with no state at all is the last resort.
 */
export function ticketAddressQueries(parts: TicketAddressParts, branchState = ""): { queries: string[]; state: string; stateFromBranch: boolean } {
  const street = clean(parts.street);
  const city = clean(parts.city);
  const ownState = clean(parts.state).toUpperCase();
  const state = ownState || clean(branchState).toUpperCase();
  const zip = (/\d{5}/.exec(clean(parts.zip)) ?? [""])[0];
  const stateZip = [state, zip].filter(Boolean).join(" ");
  const queries: string[] = [];
  if (street && city) queries.push([street, city, stateZip].filter(Boolean).join(", "));
  if (street && !city && stateZip) queries.push(`${street}, ${stateZip}`);
  if (city && stateZip) queries.push(`${city}, ${stateZip}`);
  if (city && state && zip) queries.push(`${city}, ${state}`);
  if (zip) queries.push(zip);
  // Only a city on file: the branch's state is a guess (Memphis serves
  // Southaven, MS too), so the bare city is tried as well — the distance
  // check keeps the famous far-away namesake out.
  if (city && !zip && !ownState) queries.push(city);
  return { queries: [...new Set(queries)], state, stateFromBranch: !ownState && !!state };
}

/** A lookup the map can make: the text, and optionally a point to prefer matches near (the branch office). */
export interface TicketLookup { query: string; near: LatLng | null }

/** Only a town on file — no street, state or ZIP. */
export function isTownOnly(parts: TicketAddressParts): boolean {
  return !!clean(parts.city) && !clean(parts.street) && !clean(parts.state) && !/\d{5}/.test(clean(parts.zip));
}

/**
 * The lookups to try, in order. Only a town on file and the branch office
 * known: that town nearest the office, then "town, branch state". Anything
 * else: ticketAddressQueries' list as plain lookups.
 */
export function ticketLookups(parts: TicketAddressParts, branchState: string, office: LatLng | null): TicketLookup[] {
  const city = clean(parts.city);
  if (office && isTownOnly(parts)) {
    const state = clean(branchState).toUpperCase();
    return [{ query: city, near: office }, ...(state ? [{ query: `${city}, ${state}`, near: null }] : [])];
  }
  return ticketAddressQueries(parts, branchState).queries.map((query) => ({ query, near: null }));
}

export type TicketGeocode = (query: string, near?: LatLng | null) => Promise<(LatLng & { approximate?: boolean }) | null>;

export interface LocatedTicket extends LatLng {
  /** The lookup that produced it, e.g. "HUNTINGDON, TN". */
  query: string;
  approximate: boolean;
  /** Miles from the branch office — null when the office isn't known. */
  milesFromBranch: number | null;
}

/** Miles from the office, rounded — null without an office. */
export function milesFrom(office: LatLng | null | undefined, point: LatLng): number | null {
  return office ? Math.round(haversineMiles(office, point)) : null;
}

/**
 * Where the ticket goes. A town-only address: the first lookup that lands
 * within MAX_MILES_FROM_BRANCH of the branch office (they're in order of
 * trust — the namesake nearest the office first). Anything else: the first
 * exact address match in range, else the first town-level one in range.
 * `geocode` is the caller's — the map's cached/throttled one, or a fresh
 * one for Report Wrong Location.
 */
export async function locateTicket(geocode: TicketGeocode, parts: TicketAddressParts, branchState: string, office: LatLng | null): Promise<LocatedTicket | null> {
  const townOnly = isTownOnly(parts);
  let best: LocatedTicket | null = null;
  for (const { query, near } of ticketLookups(parts, branchState, office)) {
    const hit = await geocode(query, near);
    if (!hit) continue;
    const miles = milesFrom(office, hit);
    if (miles != null && miles > MAX_MILES_FROM_BRANCH) continue;
    const located: LocatedTicket = { lat: hit.lat, lng: hit.lng, query: near ? `${query} (nearest the branch)` : query, approximate: !!hit.approximate, milesFromBranch: miles };
    if (townOnly || !located.approximate) return located;
    if (!best) best = located;
  }
  return best;
}
