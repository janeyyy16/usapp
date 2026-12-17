import { describe, expect, it } from "vitest";
import {
  canFileStaffRequisition,
  canWorkStaffRequisitions,
  staffReqBranchOptions,
  staffReqDepartmentForModule,
  staffReqOpenings,
  staffReqPositionOptions,
  STAFF_REQ_DEPARTMENTS,
} from "./staffRequisitions";
import { MODULES } from "./modules";

describe("canFileStaffRequisition", () => {
  it("managers / team leads of that department", () => {
    expect(canFileStaffRequisition("branch_technician", "BRANCH_MANAGER")).toBe(true);
    expect(canFileStaffRequisition("branch_technician", "TECHNICIAN_MANAGER")).toBe(true);
    expect(canFileStaffRequisition("csr", "CSR_TEAM_LEADER")).toBe(true);
    expect(canFileStaffRequisition("logistics", "PARTS_MANAGER")).toBe(true);
  });
  it("not staff, not another department, not HR, not the generic Manager", () => {
    expect(canFileStaffRequisition("branch_technician", "TECHNICIAN")).toBe(false);
    expect(canFileStaffRequisition("csr", "CSR_AGENT")).toBe(false);
    expect(canFileStaffRequisition("logistics", "CSR_MANAGER")).toBe(false);
    expect(canFileStaffRequisition("csr", "HR")).toBe(false);
    expect(canFileStaffRequisition("accounting", "MANAGER")).toBe(false);
  });
  it("an extra role counts; Admin / IT anywhere", () => {
    expect(canFileStaffRequisition("logistics", "HR", ["PARTS_MANAGER"])).toBe(true);
    expect(canFileStaffRequisition("triage", "IT")).toBe(true);
    expect(canFileStaffRequisition("bizops", "admin")).toBe(true);
  });
});

describe("canWorkStaffRequisitions", () => {
  it("HR, HR Manager, Admin, IT", () => {
    for (const r of ["HR", "HR_MANAGER", "ADMIN", "SUPERADMIN", "IT"]) expect(canWorkStaffRequisitions(r)).toBe(true);
    for (const r of ["BRANCH_MANAGER", "CSR_MANAGER", null]) expect(canWorkStaffRequisitions(r)).toBe(false);
  });
});

describe("positions and branches", () => {
  it("each department lists its own roles by display name", () => {
    expect(staffReqPositionOptions("branch_technician")).toEqual(expect.arrayContaining(["Technician", "Tech Manager", "Branch Manager"]));
    expect(staffReqPositionOptions("branch_technician")).not.toContain("CSR Associate");
    expect(staffReqPositionOptions("csr")).toContain("CSR Associate");
    for (const d of STAFF_REQ_DEPARTMENTS) expect(staffReqPositionOptions(d.key).length).toBeGreaterThan(0);
  });
  it("branches include Philippines and Mexico, not inactive ones", () => {
    const b = staffReqBranchOptions();
    expect(b).toEqual(expect.arrayContaining(["Asheville", "Philippines", "Mexico"]));
    expect(b).not.toContain("Dallas");
  });
  it("openings left", () => {
    expect(staffReqOpenings({ headcount: 3, hires: [{}] })).toBe(2);
    expect(staffReqOpenings({ headcount: 1, hires: [{}, {}] })).toBe(0);
  });
});

describe("every department's module has the Staff Requisition page", () => {
  it.each(STAFF_REQ_DEPARTMENTS.map((d) => [d.label, d.moduleSlug] as const))("%s", (_label, slug) => {
    const mod = MODULES.find((m) => m.slug === slug);
    expect(mod).toBeTruthy();
    expect(mod!.submodules.some((s) => (s as { custom?: string }).custom === "staff-requisition")).toBe(true);
    expect(staffReqDepartmentForModule(slug)?.moduleSlug).toBe(slug);
  });
  it("HR's module doesn't (HR can't file)", () => {
    expect(MODULES.find((m) => m.slug === "hr")!.submodules.some((s) => (s as { custom?: string }).custom === "staff-requisition")).toBe(false);
  });
});
