import { afterEach, describe, expect, it } from "vitest";
import { ACTIVE_LOCATIONS, DEFAULT_INACTIVE_BRANCHES, INACTIVE_BRANCHES, isInactiveBranch, LOCATIONS, registerInactiveBranches } from "@/lib/locations";

describe("inactive branches (Location Management, migration 0513)", () => {
  afterEach(() => registerInactiveBranches(DEFAULT_INACTIVE_BRANCHES));

  it("starts as Dallas and Louisville", () => {
    expect([...INACTIVE_BRANCHES].sort()).toEqual(["Dallas", "Louisville"]);
    expect(ACTIVE_LOCATIONS).not.toContain("Dallas");
    expect(ACTIVE_LOCATIONS).toContain("Memphis");
    expect(ACTIVE_LOCATIONS.length).toBe(LOCATIONS.length - 2);
  });

  it("follows what Location Management marked inactive, updating the same list objects", () => {
    const listBefore = ACTIVE_LOCATIONS;
    registerInactiveBranches(["Dallas", "Louisville", "Jackson,MS"]);
    expect(ACTIVE_LOCATIONS).toBe(listBefore);
    expect(ACTIVE_LOCATIONS).not.toContain("Jackson, MS");
    expect(INACTIVE_BRANCHES.has("Jackson, MS")).toBe(true);
    expect(isInactiveBranch("jackson ms")).toBe(true);
    expect(isInactiveBranch("Jackson, TN")).toBe(false);
  });

  it("marking a branch active again puts it back", () => {
    registerInactiveBranches(["Louisville"]);
    expect(ACTIVE_LOCATIONS).toContain("Dallas");
    expect(isInactiveBranch("Dallas")).toBe(false);
    expect(isInactiveBranch("Louisville")).toBe(true);
  });

  it("blank names are never inactive", () => {
    expect(isInactiveBranch("")).toBe(false);
    expect(isInactiveBranch(null)).toBe(false);
  });
});
