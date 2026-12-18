import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/client", () => ({ supabase: {} }));

import { MAX_MILES_FROM_BRANCH, locateTicket, ticketAddressQueries } from "./ticketLocation";

const JACKSON_TN = { lat: 35.6145, lng: -88.8139 };
const HUNTINGDON_TN = { lat: 36.0006, lng: -88.4281 };
const HUNTINGDON_PA = { lat: 40.4848, lng: -78.0103 };

describe("ticket address lookups", () => {
  it("fills a missing state from the branch (the Huntingdon case)", () => {
    expect(ticketAddressQueries({ city: "HUNTINGDON" }, "TN")).toEqual({ queries: ["HUNTINGDON, TN", "HUNTINGDON"], state: "TN", stateFromBranch: true });
  });

  it("keeps the customer's own state and goes from precise to coarse", () => {
    const r = ticketAddressQueries({ street: "12 Main St", city: "Jackson", state: "ms", zip: "39201-1234" }, "TN");
    expect(r.state).toBe("MS");
    expect(r.stateFromBranch).toBe(false);
    expect(r.queries).toEqual(["12 Main St, Jackson, MS 39201", "Jackson, MS 39201", "Jackson, MS", "39201"]);
  });

  it("a bare city with no state anywhere is the last resort, and nothing gives nothing", () => {
    expect(ticketAddressQueries({ city: "Huntingdon" }, "").queries).toEqual(["Huntingdon"]);
    expect(ticketAddressQueries({}, "TN").queries).toEqual([]);
  });
});

const MEMPHIS = { lat: 35.1495, lng: -90.049 };
const SOUTHAVEN_MS = { lat: 34.989, lng: -90.0126 };
const TENNESSEE_MIDDLE = { lat: 35.86, lng: -86.66 };

describe("locateTicket", () => {
  it("a town-only address asks for the namesake nearest the branch office first (Southaven, MS for Memphis)", async () => {
    const geocode = vi.fn(async (q: string, near?: { lat: number; lng: number } | null) =>
      q === "SOUTHAVEN" && near === MEMPHIS ? { ...SOUTHAVEN_MS, approximate: true } : q === "SOUTHAVEN, TN" ? { ...TENNESSEE_MIDDLE, approximate: true } : null);
    const hit = await locateTicket(geocode, { city: "SOUTHAVEN" }, "TN", MEMPHIS);
    expect(hit).toMatchObject({ ...SOUTHAVEN_MS, query: "SOUTHAVEN (nearest the branch)", approximate: true });
    expect(hit!.milesFromBranch).toBeLessThan(20);
    expect(geocode).toHaveBeenCalledTimes(1);
  });

  it("the branch's state doesn't override a nearer real town across the state line (Fairview Heights, IL for St. Louis)", async () => {
    const STL = { lat: 38.627, lng: -90.1994 };
    const FAIRVIEW_IL = { lat: 38.5889, lng: -89.9904 };
    const SOMEWHERE_MO = { lat: 37.2, lng: -93.3 };
    const geocode = vi.fn(async (q: string, near?: unknown) => (q === "FAIRVIEW HEIGHTS" && near ? { ...FAIRVIEW_IL, approximate: true } : q === "FAIRVIEW HEIGHTS, MO" ? SOMEWHERE_MO : null));
    expect(await locateTicket(geocode, { city: "FAIRVIEW HEIGHTS" }, "MO", STL)).toMatchObject(FAIRVIEW_IL);
  });

  it("falls back to town + branch state when the nearest namesake is still too far", async () => {
    const geocode = vi.fn(async (q: string) => (q === "HUNTINGDON" ? HUNTINGDON_PA : q === "HUNTINGDON, TN" ? { ...HUNTINGDON_TN, approximate: true } : null));
    expect(await locateTicket(geocode, { city: "HUNTINGDON" }, "TN", JACKSON_TN)).toMatchObject({ ...HUNTINGDON_TN, query: "HUNTINGDON, TN" });
  });

  it("an exact address match is taken straight away", async () => {
    const geocode = vi.fn(async () => HUNTINGDON_TN);
    expect(await locateTicket(geocode, { street: "1 Main St", city: "Huntingdon", zip: "38344" }, "TN", JACKSON_TN)).toMatchObject({ query: "1 Main St, Huntingdon, TN 38344", approximate: false });
    expect(geocode).toHaveBeenCalledTimes(1);
  });

  it("never takes a match hundreds of miles from the branch office", async () => {
    // The geocoder knows only the famous Huntingdon for a bare name, the right one when the state is given.
    const geocode = vi.fn(async (q: string) => (q === "HUNTINGDON, TN" ? HUNTINGDON_TN : q === "HUNTINGDON" ? HUNTINGDON_PA : null));
    const hit = await locateTicket(geocode, { city: "HUNTINGDON" }, "TN", JACKSON_TN);
    expect(hit).toMatchObject({ ...HUNTINGDON_TN, query: "HUNTINGDON, TN" });
    expect(hit!.milesFromBranch).toBeGreaterThan(20);
    expect(hit!.milesFromBranch).toBeLessThan(60);
  });

  it("skips a far-away match and tries the next lookup", async () => {
    const geocode = vi.fn(async (q: string) => (q.startsWith("12 Main") ? HUNTINGDON_PA : q === "Huntingdon, TN 38344" ? HUNTINGDON_TN : null));
    const hit = await locateTicket(geocode, { street: "12 Main", city: "Huntingdon", zip: "38344" }, "TN", JACKSON_TN);
    expect(hit?.query).toBe("Huntingdon, TN 38344");
    expect(geocode).toHaveBeenCalledTimes(2);
  });

  it("gives up rather than place a pin that can't be this branch's customer", async () => {
    const geocode = vi.fn(async () => HUNTINGDON_PA);
    expect(await locateTicket(geocode, { city: "HUNTINGDON" }, "", JACKSON_TN)).toBeNull();
    expect(MAX_MILES_FROM_BRANCH).toBe(200);
  });

  it("takes the first match when the branch office isn't known", async () => {
    const geocode = vi.fn(async () => HUNTINGDON_PA);
    expect(await locateTicket(geocode, { city: "HUNTINGDON" }, "", null)).toMatchObject({ query: "HUNTINGDON", milesFromBranch: null });
  });
});
