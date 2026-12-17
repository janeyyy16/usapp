import { describe, expect, it } from "vitest";
import {
  employmentStatusLabel,
  isSeparated,
  withEarlierNote,
  withMasterListStatus,
  withQuitStopped,
  withSeparationDate,
} from "./employeeSeparation";

describe("isSeparated", () => {
  it("is true for every status but Active", () => {
    for (const s of ["inactive", "terminated", "resigned", "cancelled", "withdrawn", "Resigned"]) expect(isSeparated(s)).toBe(true);
    for (const s of ["active", "", null, undefined, "  "]) expect(isSeparated(s)).toBe(false);
  });
});

describe("withMasterListStatus", () => {
  it("Terminated fills the Termination Date with the effective date and keeps the rest", () => {
    const info = withMasterListStatus({ hireDate: "2026-11-23", employmentStatus: "active" as const }, "terminated", "2026-12-08");
    expect(info).toEqual({ hireDate: "2026-11-23", employmentStatus: "terminated", employmentStatusDate: "2026-12-08", terminateDate: "2026-12-08" });
  });

  it("a later status replaces an old Termination Date (Jose: 12/16 from Quit/Stopped → 12/08)", () => {
    const info = withMasterListStatus({ employmentStatus: "inactive" as const, employmentStatusDate: "2026-12-16", terminateDate: "2026-12-16" }, "terminated", "2026-12-08");
    expect(info.terminateDate).toBe("2026-12-08");
  });

  it("Active clears the Termination Date", () => {
    const info = withMasterListStatus({ employmentStatus: "resigned" as const, terminateDate: "2026-12-03" }, "active", "2026-12-17");
    expect(info.employmentStatus).toBe("active");
    expect(info.terminateDate).toBeUndefined();
  });
});

describe("withSeparationDate", () => {
  it("moves the Termination Date with the Separation Date for someone who left", () => {
    expect(withSeparationDate({ employmentStatus: "resigned" as const, employmentStatusDate: "2026-12-16", terminateDate: "2026-12-16" }, "2026-12-03")).toEqual({
      employmentStatus: "resigned",
      employmentStatusDate: "2026-12-03",
      terminateDate: "2026-12-03",
    });
  });

  it("leaves the Termination Date alone for someone still active, or when the date is cleared", () => {
    expect(withSeparationDate({ employmentStatus: "active" as const }, "2026-12-03").terminateDate).toBeUndefined();
    expect(withSeparationDate({ employmentStatus: "resigned" as const, terminateDate: "2026-12-03" }, "").terminateDate).toBe("2026-12-03");
  });
});

describe("withQuitStopped", () => {
  it("someone still working becomes Inactive as of the date left", () => {
    const r = withQuitStopped({ hireDate: "2026-12-01", employmentStatus: "active" as const }, "2026-12-10");
    expect(r.keptStatus).toBeNull();
    expect(r.previousStatus).toBe("active");
    expect(r.info).toEqual({ hireDate: "2026-12-01", employmentStatus: "inactive", employmentStatusDate: "2026-12-10", terminateDate: "2026-12-10" });
  });

  it("no status yet counts as still working", () => {
    const r = withQuitStopped({}, "2026-12-10");
    expect(r.previousStatus).toBeNull();
    expect(r.info.employmentStatus).toBe("inactive");
  });

  it("keeps Resigned and its date, filling the missing Termination Date with the status date (Ronald)", () => {
    const r = withQuitStopped({ employmentStatus: "resigned" as const, employmentStatusDate: "2026-12-03" }, "2026-12-16");
    expect(r.keptStatus).toBe("resigned");
    expect(r.info).toEqual({ employmentStatus: "resigned", employmentStatusDate: "2026-12-03", terminateDate: "2026-12-03" });
  });

  it("keeps Terminated and an existing Termination Date", () => {
    const r = withQuitStopped({ employmentStatus: "terminated" as const, employmentStatusDate: "2026-12-08", terminateDate: "2026-12-08" }, "2026-12-16");
    expect(r.info).toEqual({ employmentStatus: "terminated", employmentStatusDate: "2026-12-08", terminateDate: "2026-12-08" });
  });

  it("uses the date left when a separated status has no date at all", () => {
    expect(withQuitStopped({ employmentStatus: "withdrawn" as const }, "2026-12-16").info.terminateDate).toBe("2026-12-16");
  });
});

describe("withEarlierNote", () => {
  it("keeps an earlier note after the new reason", () => {
    expect(withEarlierNote("Quit", "Late twice")).toBe("Quit (earlier note: Late twice)");
  });
  it("doesn't repeat the same note, and keeps the earlier note when no reason is given", () => {
    expect(withEarlierNote("Quit", "Quit")).toBe("Quit");
    expect(withEarlierNote("Quit", null)).toBe("Quit");
    expect(withEarlierNote("  ", "Late twice")).toBe("Late twice");
  });
});

describe("employmentStatusLabel", () => {
  it("capitalizes", () => {
    expect(employmentStatusLabel("resigned")).toBe("Resigned");
    expect(employmentStatusLabel(null)).toBe("");
  });
});
