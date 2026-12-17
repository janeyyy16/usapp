/**
 * Staff Requisitions (migration 0535) — a department asks HR for people;
 * HR approves / rejects, types in who was hired, marks it Done.
 *
 * Filed from a Staff Requisition page in each department's module by its
 * managers / team leads (or Admin / Super Admin / IT). HR works them on the
 * HR Dashboard's Staff Requisitions tab. The database (0535) enforces the
 * same rules; these copies drive what the screens offer.
 */
import { ROLE_DEPARTMENT_BREAKDOWN, ROLE_OPTIONS } from "./roleLabels";
import { ACTIVE_LOCATIONS } from "./locations";

export type StaffReqDepartment = "csr" | "logistics" | "accounting" | "claims" | "branch_technician" | "triage" | "bizops";
export type StaffReqStatus = "submitted" | "approved" | "rejected" | "done" | "cancelled";

export const STAFF_REQ_DEPARTMENTS: readonly {
  key: StaffReqDepartment;
  label: string;
  /** modules.ts slug of the module the department files from. */
  moduleSlug: string;
  /** ROLE_DEPARTMENT_BREAKDOWN department its positions come from. */
  roleDepartment: string;
  /** Managers / team leads who may file. */
  filerRoles: readonly string[];
}[] = [
  { key: "csr", label: "CSR", moduleSlug: "csr", roleDepartment: "CSR", filerRoles: ["CSR_TEAM_LEADER", "CSR_MANAGER"] },
  { key: "logistics", label: "Logistics", moduleSlug: "parts", roleDepartment: "Parts", filerRoles: ["PARTS_TEAM_LEADER", "PARTS_MANAGER"] },
  { key: "accounting", label: "Accounting", moduleSlug: "accounting", roleDepartment: "Accounting", filerRoles: ["ACCOUNTING_MANAGER"] },
  { key: "claims", label: "Claims", moduleSlug: "claims", roleDepartment: "Claims", filerRoles: ["CLAIMS_TEAM_LEADER", "CLAIMS_MANAGER"] },
  {
    key: "branch_technician",
    label: "Branch / Technician",
    moduleSlug: "branch-technician",
    roleDepartment: "Technician",
    filerRoles: ["TECHNICIAN_MANAGER", "BRANCH_MANAGER", "SENIOR_BRANCH_MANAGER", "TECHNICAL_ASSISTANT_DIRECTOR", "TECHNICAL_DIRECTOR"],
  },
  { key: "triage", label: "Triage", moduleSlug: "triage", roleDepartment: "Triage", filerRoles: ["TRIAGE_MANAGER"] },
  { key: "bizops", label: "BizOps", moduleSlug: "bizops", roleDepartment: "BizOps", filerRoles: ["BIZOPS_TEAM_LEADER", "BIZOPS_MANAGER", "BIZOPS_SENIOR_MANAGER"] },
];

/** Admin / Super Admin / IT file for any department and work requests like HR. */
const ADMIN_ROLES = new Set(["ADMIN", "SUPERADMIN", "SUPERSUPERADMIN", "IT"]);
const HR_ROLES = new Set(["HR", "HR_MANAGER"]);

const norm = (r: string | null | undefined) => String(r ?? "").trim().toUpperCase().replace(/\s+/g, "_");
const held = (role: string | null | undefined, extraRoles?: readonly string[] | null) => [role, ...(extraRoles ?? [])].map(norm).filter(Boolean);

export const staffReqDepartment = (key: string | null | undefined) => STAFF_REQ_DEPARTMENTS.find((d) => d.key === key) ?? null;
export const staffReqDepartmentForModule = (moduleSlug: string | null | undefined) => STAFF_REQ_DEPARTMENTS.find((d) => d.moduleSlug === moduleSlug) ?? null;
export const staffReqDepartmentLabel = (key: string | null | undefined) => staffReqDepartment(key)?.label ?? String(key ?? "");

/** May this person file for the department? HR alone can't (they do the hiring). */
export function canFileStaffRequisition(department: StaffReqDepartment, role: string | null | undefined, extraRoles?: readonly string[] | null): boolean {
  const roles = held(role, extraRoles);
  if (roles.some((r) => ADMIN_ROLES.has(r))) return true;
  const dept = staffReqDepartment(department);
  return !!dept && roles.some((r) => dept.filerRoles.includes(r));
}

/** HR (HR, HR Manager) or Admin / Super Admin / IT — approve, reject, enter hires, mark done. */
export function canWorkStaffRequisitions(role: string | null | undefined, extraRoles?: readonly string[] | null): boolean {
  return held(role, extraRoles).some((r) => HR_ROLES.has(r) || ADMIN_ROLES.has(r));
}

/** The department's positions — role display names, the same text Hiring and Staff Needed use. */
export function staffReqPositionOptions(department: StaffReqDepartment): string[] {
  const dept = staffReqDepartment(department);
  if (!dept) return [];
  return ROLE_OPTIONS.filter((o) => ROLE_DEPARTMENT_BREAKDOWN[o.value]?.department === dept.roleDepartment).map((o) => o.label);
}

/** Active branches (Philippines included) plus Mexico. */
export function staffReqBranchOptions(): string[] {
  return [...ACTIVE_LOCATIONS.filter((l) => l !== "Philippines").sort(), "Philippines", "Mexico"];
}

export const STAFF_REQ_STATUS_LABEL: Record<StaffReqStatus, string> = {
  submitted: "Waiting for HR",
  approved: "Approved — hiring",
  rejected: "Rejected",
  done: "Done",
  cancelled: "Cancelled",
};

/** Openings still to fill. */
export const staffReqOpenings = (r: { headcount: number; hires: unknown[] }) => Math.max(r.headcount - r.hires.length, 0);
