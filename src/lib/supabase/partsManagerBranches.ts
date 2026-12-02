/**
 * Branch -> notified-role reverse lookup for the Parts hub's "Done"
 * button — a manager can cover more than one branch (e.g. two smaller
 * branches sharing one manager): profiles.branch_access (see
 * parseBranchAccess in lib/locations.ts) plus the Parts Manager Branches
 * an Admin added on the user's page (migration 0492, functions below).
 *
 * Which role(s) count as "the branch manager" is itself configurable —
 * see notificationRoleGates.ts's "parts_done_digest" trigger (defaults
 * to Parts Manager) — so this takes the effective role list as a param
 * instead of hardcoding PARTS_MANAGER.
 */
import { supabase } from "./client";
import { parseBranchAccess } from "@/lib/locations";

/**
 * The branch Parts roles that approve Truck Stock requests for their own
 * branch (+ their Parts Manager Branches). 12-02: the owner asked that
 * everyone with Parts can approve, not just Parts Managers. Parts Order /
 * Parts Ebay are left out: they're office roles, not a branch's stock keeper.
 * Lives here (not truckStockNotify.ts) so the user page can use it without
 * pulling in the notification code.
 */
export const TRUCK_STOCK_BRANCH_APPROVER_ROLES = ["PARTS", "PARTS_TEAM_LEADER", "PARTS_MANAGER"] as const;

/** Whether any of these roles is a branch Parts role (see TRUCK_STOCK_BRANCH_APPROVER_ROLES). */
export function holdsBranchPartsRole(primaryRole: string | null | undefined, extraRoles: readonly (string | null | undefined)[] | null | undefined): boolean {
  return [primaryRole, ...(extraRoles ?? [])].some((r) =>
    (TRUCK_STOCK_BRANCH_APPROVER_ROLES as readonly string[]).includes(String(r ?? "").trim().toUpperCase()),
  );
}

export interface PartsManagerBranches {
  firebaseUid: string;
  branches: string[]; // already expanded — parseBranchAccess turns "*" into every LOCATIONS entry
}

export async function getPartsManagerBranchRoster(roles: string[]): Promise<PartsManagerBranches[]> {
  if (roles.length === 0) return [];
  const orClause = roles.map((r) => `role.eq.${r},extra_roles.cs.{${r}}`).join(",");
  const [{ data, error }, extra] = await Promise.all([
    supabase
      .from("profiles")
      .select("id, firebase_uid, role, extra_roles, branch_access")
      .eq("is_active", true)
      .or(orClause),
    getPartsManagerExtraBranches(),
  ]);
  if (error) {
    console.error("getPartsManagerBranchRoster error:", error.message);
    return [];
  }
  return (data ?? [])
    .filter((r: any) => r.firebase_uid)
    .map((r: any) => ({
      firebaseUid: r.firebase_uid as string,
      // Branch Access plus the Parts Manager Branches an admin added (0492).
      branches: Array.from(new Set([...parseBranchAccess(r.branch_access), ...(extra.get(r.id) ?? [])])),
    }));
}

/**
 * Parts Manager Branches (migration 0492): the EXTRA branches a Parts
 * Manager handles besides their Office Location (profiles.assigned_branch).
 * Set by an Admin on the user's page. Truck Stock approvals / receiving /
 * bell notifications count them the same as the Office Location.
 */

/** profile id -> extra branches, for everyone in the company. Empty if the table isn't there yet (0492 not run). */
export async function getPartsManagerExtraBranches(): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const { data, error } = await supabase.from("parts_manager_branches").select("profile_id, branch").limit(5000);
  if (error) {
    console.warn("getPartsManagerExtraBranches skipped:", error.message);
    return out;
  }
  for (const r of data ?? []) {
    const list = out.get(r.profile_id as string) ?? [];
    list.push(String(r.branch ?? "").trim());
    out.set(r.profile_id as string, list);
  }
  return out;
}

/** One person's extra branches, sorted. Empty if none (or the table isn't there yet). */
export async function getPartsManagerExtraBranchesFor(profileId: string): Promise<string[]> {
  if (!profileId) return [];
  const { data, error } = await supabase.from("parts_manager_branches").select("branch").eq("profile_id", profileId);
  if (error) {
    console.warn("getPartsManagerExtraBranchesFor skipped:", error.message);
    return [];
  }
  return Array.from(new Set((data ?? []).map((r: any) => String(r.branch ?? "").trim()).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b),
  );
}

/** What to add / remove to go from `current` to `next` (case-insensitive, trimmed). */
export function diffBranches(current: string[], next: string[]): { add: string[]; remove: string[] } {
  const key = (b: string) => b.trim().toLowerCase();
  const cur = new Set(current.map(key));
  const nxt = new Set(next.map(key));
  const add: string[] = [];
  const seen = new Set<string>();
  for (const b of next) {
    if (!b.trim() || cur.has(key(b)) || seen.has(key(b))) continue;
    seen.add(key(b));
    add.push(b.trim());
  }
  const remove = current.filter((b) => !nxt.has(key(b)));
  return { add, remove };
}

/** Replace a person's extra branches with `branches`. Admin / SuperAdmin / IT only (the database refuses anyone else). */
export async function setPartsManagerExtraBranches(profileId: string, branches: string[]): Promise<void> {
  const { data: rows, error: readError } = await supabase.from("parts_manager_branches").select("id, branch").eq("profile_id", profileId);
  if (readError) throw new Error(readError.message);
  const current = (rows ?? []).map((r: any) => String(r.branch ?? ""));
  const { add, remove } = diffBranches(current, branches);
  const removeKeys = new Set(remove.map((b) => b.trim().toLowerCase()));
  const removeIds = (rows ?? []).filter((r: any) => removeKeys.has(String(r.branch ?? "").trim().toLowerCase())).map((r: any) => r.id as string);
  if (removeIds.length) {
    const { data, error } = await supabase.from("parts_manager_branches").delete().in("id", removeIds).select("id");
    if (error) throw new Error(error.message);
    if ((data ?? []).length !== removeIds.length) throw new Error("Not allowed to remove Parts Manager branches (Admin / SuperAdmin only).");
  }
  if (add.length) {
    const { error } = await supabase.from("parts_manager_branches").insert(add.map((branch) => ({ profile_id: profileId, branch })));
    if (error) throw new Error(error.message);
  }
}

/**
 * Groups the given branches by which manager(s) cover them. A manager
 * covering 2 of the touched branches appears once, with both branches
 * listed, so they get one combined notification instead of two. Any
 * branch nobody's branch_access covers comes back in
 * unassignedBranches so the caller can fall back to notifying the
 * whole role pool for it, instead of silently dropping it.
 */
export async function groupBranchesByManager(branches: string[], roles: string[]): Promise<{
  byManager: Map<string, string[]>;
  unassignedBranches: string[];
}> {
  const roster = await getPartsManagerBranchRoster(roles);
  const byManager = new Map<string, string[]>();
  const covered = new Set<string>();
  for (const branch of branches) {
    const managers = roster.filter((m) => m.branches.includes(branch));
    for (const m of managers) {
      const list = byManager.get(m.firebaseUid) ?? [];
      list.push(branch);
      byManager.set(m.firebaseUid, list);
      covered.add(branch);
    }
  }
  const unassignedBranches = branches.filter((b) => !covered.has(b));
  return { byManager, unassignedBranches };
}
