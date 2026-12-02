import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase/client", () => ({ supabase: {} }));

import { canApproveTruckStockPull, handlesBranch } from "./truckStockNotify";
import { diffBranches } from "./supabase/partsManagerBranches";

describe("handlesBranch", () => {
  it("counts the Office Location and the Parts Manager Branches, ignoring case and spaces", () => {
    expect(handlesBranch("Atlanta", [], "Atlanta")).toBe(true);
    expect(handlesBranch("Atlanta", ["Memphis", "Nashville"], " memphis ")).toBe(true);
    expect(handlesBranch("Atlanta", ["Memphis"], "Richmond")).toBe(false);
    expect(handlesBranch(null, ["Memphis"], "Memphis")).toBe(true);
    expect(handlesBranch("", [], "")).toBe(false);
    expect(handlesBranch("Atlanta", undefined, null)).toBe(false);
  });
});

describe("canApproveTruckStockPull", () => {
  it("lets a Parts Manager act on their extra branches too", () => {
    expect(canApproveTruckStockPull("PARTS_MANAGER", [], "Atlanta", "Memphis")).toBe(false);
    expect(canApproveTruckStockPull("PARTS_MANAGER", [], "Atlanta", "Memphis", ["Memphis"])).toBe(true);
    expect(canApproveTruckStockPull("PARTS_TEAM_LEADER", ["PARTS_MANAGER"], "Tallahassee", "Mobile", ["mobile"])).toBe(true);
    expect(canApproveTruckStockPull("PARTS_MANAGER", [], "Atlanta", "Atlanta")).toBe(true);
  });

  it("every branch Parts role approves for its own branch (Parts, Parts Team Leader, Parts Manager)", () => {
    expect(canApproveTruckStockPull("PARTS", [], "Columbus", "Columbus")).toBe(true);
    expect(canApproveTruckStockPull("PARTS", ["EBAY"], "Mobile", "mobile ")).toBe(true);
    expect(canApproveTruckStockPull("PARTS_TEAM_LEADER", [], "Atlanta", "Atlanta")).toBe(true);
    expect(canApproveTruckStockPull("TECHNICIAN", ["PARTS"], "Raleigh", "Raleigh")).toBe(true);
    // ...but not another branch's stock, unless it's one of their Parts Manager Branches.
    expect(canApproveTruckStockPull("PARTS", [], "Columbus", "Montgomery")).toBe(false);
    expect(canApproveTruckStockPull("PARTS", [], "Columbus", "Montgomery", ["Montgomery"])).toBe(true);
  });

  it("non-Parts roles can't, even with the branch (Parts Order / Parts Ebay are office roles)", () => {
    expect(canApproveTruckStockPull("CSR_AGENT", [], "Atlanta", "Memphis", ["Memphis"])).toBe(false);
    expect(canApproveTruckStockPull("TECHNICIAN", [], "Atlanta", "Atlanta")).toBe(false);
    expect(canApproveTruckStockPull("BRANCH_MANAGER", ["TECHNICIAN_MANAGER"], "San Antonio", "San Antonio")).toBe(false);
    expect(canApproveTruckStockPull("PARTS_ORDER", [], "Atlanta", "Atlanta")).toBe(false);
    expect(canApproveTruckStockPull("EBAY", [], "Mobile", "Mobile")).toBe(false);
  });

  it("Admin / SuperAdmin still act on any branch", () => {
    expect(canApproveTruckStockPull("ADMIN", [], "", "Memphis")).toBe(true);
    expect(canApproveTruckStockPull("TECHNICIAN", ["SUPERADMIN"], "", "Memphis")).toBe(true);
  });
});

describe("diffBranches", () => {
  it("adds the new ones and removes the dropped ones", () => {
    expect(diffBranches(["Memphis", "Nashville"], ["Nashville", "Richmond"])).toEqual({ add: ["Richmond"], remove: ["Memphis"] });
  });

  it("ignores case, spaces and duplicates", () => {
    expect(diffBranches(["Memphis"], [" memphis ", "Mobile", "mobile", ""])).toEqual({ add: ["Mobile"], remove: [] });
  });

  it("clears everything", () => {
    expect(diffBranches(["Memphis", "Mobile"], [])).toEqual({ add: [], remove: ["Memphis", "Mobile"] });
  });
});
