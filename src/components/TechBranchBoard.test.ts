import { describe, expect, it } from "vitest";
import { groupBranchBoard, trainingDayNumber, type BranchBoardPerson } from "./TechBranchBoard";

const person = (p: Partial<BranchBoardPerson> & { id: string }): BranchBoardPerson => ({
  name: p.id, branch: "Atlanta", roleLabel: null, tierLevel: null, sealStatus: null, isTrainee: false, trainingStart: null, ...p,
});

describe("trainingDayNumber", () => {
  it("counts the start day as day 1", () => {
    expect(trainingDayNumber("2026-12-16", "2026-12-16")).toBe(1);
    expect(trainingDayNumber("2026-12-05", "2026-12-16")).toBe(12);
  });
  it("is null for a missing or future start", () => {
    expect(trainingDayNumber(null, "2026-12-16")).toBeNull();
    expect(trainingDayNumber("2026-12-20", "2026-12-16")).toBeNull();
  });
});

describe("groupBranchBoard", () => {
  it("groups by branch, counts techs/trainees/seal, orders leaders → tiers → trainees", () => {
    const groups = groupBranchBoard([
      person({ id: "t3", tierLevel: "Tier 3" }),
      person({ id: "tr", isTrainee: true, trainingStart: "2026-12-01" }),
      person({ id: "bm", roleLabel: "Branch Manager", sealStatus: "certified" }),
      person({ id: "t1", tierLevel: "Tier 1", sealStatus: "certified" }),
      person({ id: "x", branch: "" }),
      person({ id: "m", branch: "Memphis", sealStatus: "trainee" }),
    ], "2026-12-16");
    expect(groups.map((g) => g.branch)).toEqual(["Atlanta", "Memphis", "No branch assigned"]);
    const atl = groups[0];
    expect(atl.people.map((p) => p.id)).toEqual(["bm", "t1", "t3", "tr"]);
    expect([atl.techs, atl.trainees, atl.seal]).toEqual([3, 1, 2]);
    expect(groups[1].seal).toBe(0);
  });
});
