import { describe, expect, it } from "vitest";
import { buildWarrantyCompanies, daysOpen, formatBranchAddress, warrantyCompanyKey, warrantyTicketStats, WARRANTY_STATS_OTHER, WARRANTY_STATS_NO_BRANCH, type WarrantyTicketRow } from "./warrantyBranches";

const row = (p: Partial<WarrantyTicketRow> & { ticketNo: string }): WarrantyTicketRow => ({
  source: "SQUARE TRADE",
  sourceEdited: false,
  location: "Atlanta",
  status: "OP-Ready for Service",
  createdAt: "2026-11-20T15:00:00Z",
  ...p,
});

describe("warrantyCompanyKey", () => {
  it("merges spellings", () => {
    expect(warrantyCompanyKey("*SPPN")).toBe("SPPN");
    expect(warrantyCompanyKey("Centricity")).toBe("CENTRICITY");
    expect(warrantyCompanyKey("  square   trade ")).toBe("SQUARE TRADE");
    expect(warrantyCompanyKey("")).toBe("");
  });
});

describe("buildWarrantyCompanies", () => {
  it("lists a branch only while it has an open ticket; Need Cancel is open, closed statuses aren't", () => {
    const open = [
      row({ ticketNo: "A1", location: "Atlanta" }),
      row({ ticketNo: "A2", location: "Atlanta", status: "CL-Need Cancel" }),
      row({ ticketNo: "B1", location: "Birmingham", status: "CL-Data-Closed" }),
      row({ ticketNo: "B2", location: "Birmingham", status: "CL-Cancelled" }),
      row({ ticketNo: "B3", location: "Birmingham", status: "CL-Claimed" }),
    ];
    const [st] = buildWarrantyCompanies(open, []);
    expect(st.label).toBe("SQUARE TRADE");
    expect(st.branches.map((b) => [b.branch, b.open.length])).toEqual([["Atlanta", 2]]);
    expect(st.openCount).toBe(2);
  });

  it("merges branch spellings and keeps open tickets oldest first", () => {
    const open = [
      row({ ticketNo: "J2", location: "Jackson, MS", createdAt: "2026-11-25T10:00:00Z" }),
      row({ ticketNo: "J1", location: "Jackson,MS", createdAt: "2026-11-01T10:00:00Z" }),
    ];
    const [st] = buildWarrantyCompanies(open, []);
    expect(st.branches).toHaveLength(1);
    expect(st.branches[0].open.map((t) => t.ticketNo)).toEqual(["J1", "J2"]);
  });

  it("uses the Work Order Source as Ticket List shows it (Electrolux prefix, SP codes, hand edits win)", () => {
    const open = [
      row({ ticketNo: "1007123456-10", source: "ASSURANT SOLUTIONS" }),
      row({ ticketNo: "555", source: "I565" }),
      row({ ticketNo: "1008000001", source: "ASSURANT SOLUTIONS", sourceEdited: true }),
    ];
    const labels = Object.fromEntries(buildWarrantyCompanies(open, []).map((c) => [c.label, c.openCount]));
    expect(labels).toEqual({ ELECTROLUX: 1, "SQUARE TRADE": 1, "ASSURANT SOLUTIONS": 1 });
  });

  it("keeps open tickets with no branch apart, still counted in the company's total", () => {
    const open = [row({ ticketNo: "N1", location: "" }), row({ ticketNo: "A1" })];
    const [st] = buildWarrantyCompanies(open, []);
    expect(st.branches.map((b) => b.branch)).toEqual(["Atlanta"]);
    expect(st.noBranch.map((t) => t.ticketNo)).toEqual(["N1"]);
    expect(st.openCount).toBe(2);
  });

  it("lists branches with recent tickets but none open as quiet, newest first", () => {
    const open = [row({ ticketNo: "A1", location: "Atlanta" })];
    const recent = [
      row({ ticketNo: "A1", location: "Atlanta" }),
      row({ ticketNo: "D1", location: "Destin", status: "CL-Cancelled", createdAt: "2026-11-16T12:00:00Z" }),
      row({ ticketNo: "H1", location: "Asheville", status: "CL-Data-Closed", createdAt: "2026-11-02T12:00:00Z" }),
      row({ ticketNo: "H2", location: "Asheville", status: "CL-Data-Closed", createdAt: "2026-10-20T12:00:00Z" }),
    ];
    const [st] = buildWarrantyCompanies(open, recent);
    expect(st.branches.map((b) => [b.branch, b.recent])).toEqual([["Atlanta", 1]]);
    expect(st.quiet.map((b) => [b.branch, b.recent, b.lastTicketAt.slice(0, 10)])).toEqual([
      ["Destin", 1, "2026-11-16"],
      ["Asheville", 2, "2026-11-02"],
    ]);
  });

  it("counts a ticket once even if read twice", () => {
    const [st] = buildWarrantyCompanies([row({ ticketNo: "A1" }), row({ ticketNo: "A1" })], []);
    expect(st.openCount).toBe(1);
  });

  it("sorts companies by open tickets, No source last, and drops companies with nothing open or recent", () => {
    const open = [
      row({ ticketNo: "G1", source: "GE" }),
      row({ ticketNo: "G2", source: "GE" }),
      row({ ticketNo: "S1" }),
      row({ ticketNo: "X1", source: "" }),
      row({ ticketNo: "X2", source: "" }),
      row({ ticketNo: "X3", source: "" }),
      row({ ticketNo: "C1", source: "AIG WARRANTY", status: "CL-Claimed" }),
    ];
    expect(buildWarrantyCompanies(open, []).map((c) => c.label)).toEqual(["GE", "SQUARE TRADE", "No source"]);
  });
});

describe("formatBranchAddress", () => {
  it("joins the parts, leaving blanks and stray commas out", () => {
    expect(formatBranchAddress({ address1: "11040 Lin Valle Dr,", address2: "Suite D", city: "St. Louis", state: "MO", zipCode: "63123" })).toBe(
      "11040 Lin Valle Dr, Suite D, St. Louis, MO 63123",
    );
    expect(formatBranchAddress({ address1: "649 Burke Ave", address2: "", city: "Jonesboro", state: "AR", zipCode: "72401" })).toBe("649 Burke Ave, Jonesboro, AR 72401");
    expect(formatBranchAddress(undefined)).toBe("");
  });
});

describe("daysOpen", () => {
  it("counts whole days, never negative", () => {
    const now = new Date("2026-12-01T12:00:00Z");
    expect(daysOpen("2026-11-21T12:00:00Z", now)).toBe(10);
    expect(daysOpen("2026-12-02T12:00:00Z", now)).toBe(0);
    expect(daysOpen("", now)).toBe(0);
  });
});

describe("warrantyTicketStats", () => {
  const rows = [
    row({ ticketNo: "S1", location: "Atlanta", createdAt: "2026-11-02T15:00:00Z" }),
    row({ ticketNo: "S2", location: "Atlanta", createdAt: "2026-11-02T20:00:00Z" }),
    row({ ticketNo: "S2", location: "Atlanta", createdAt: "2026-11-02T20:00:00Z" }), // same ticket twice
    row({ ticketNo: "S3", location: "Jackson,MS", createdAt: "2026-11-03T15:00:00Z" }),
    row({ ticketNo: "S4", location: "Jackson, MS", createdAt: "2026-12-01T15:00:00Z" }),
    row({ ticketNo: "S5", location: "", createdAt: "2026-12-01T15:00:00Z" }),
    row({ ticketNo: "G1", source: "GE", location: "Atlanta", createdAt: "2026-11-02T15:00:00Z" }),
    row({ ticketNo: "S6", location: "Atlanta", createdAt: "2026-10-31T15:00:00Z" }), // before the range
  ];

  it("counts the picked company's tickets per day, by branch, with every day listed", () => {
    const s = warrantyTicketStats(rows, "SQUARE TRADE", "daily", "2026-11-01", "2026-11-04");
    expect(s.points.map((p) => p.label)).toEqual(["11/01", "11/02", "11/03", "11/04"]);
    expect(s.points.map((p) => p.TOTAL)).toEqual([0, 2, 1, 0]);
    expect(s.lines.map((l) => [l.label, l.total])).toEqual([["Atlanta", 2], ["Jackson, MS", 1]]);
    expect(s.total).toBe(3);
  });

  it("counts per month, keeps one Jackson, MS line and a No branch line", () => {
    const s = warrantyTicketStats(rows, "SQUARE TRADE", "monthly", "2026-11-01", "2026-12-31");
    expect(s.points.map((p) => [p.label, p.TOTAL])).toEqual([["Nov 2026", 3], ["Dec 2026", 2]]);
    const jackson = s.lines.find((l) => l.label === "Jackson, MS")!;
    expect(jackson.total).toBe(2);
    expect(s.lines.find((l) => l.key === WARRANTY_STATS_NO_BRANCH)?.total).toBe(1);
  });

  it("adds the quieter branches up into Other branches", () => {
    const many = ["Atlanta", "Atlanta", "Atlanta", "Memphis", "Memphis", "Mobile", "Tampa"].map((location, i) => row({ ticketNo: `M${i}`, location, createdAt: "2026-11-05T15:00:00Z" }));
    const s = warrantyTicketStats(many, "SQUARE TRADE", "daily", "2026-11-05", "2026-11-05", 3);
    expect(s.lines.map((l) => [l.key === WARRANTY_STATS_OTHER ? "other" : l.label, l.total])).toEqual([["Atlanta", 3], ["Memphis", 2], ["other", 2]]);
    expect(s.points[0][WARRANTY_STATS_OTHER]).toBe(2);
    expect(s.points[0].TOTAL).toBe(7);
  });
});
