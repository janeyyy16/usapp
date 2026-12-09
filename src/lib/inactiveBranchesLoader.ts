/**
 * Branches marked inactive in Location Management (migration 0513), loaded
 * into the app's inactive list (locations.ts registerInactiveBranches) —
 * once per session, started at sign-in (auth.tsx), like the ZIP coverage
 * (zipCoverageLoader.ts). `force` re-reads it (Location Management, right
 * after a branch is marked inactive or active).
 *
 * If it can't be read (e.g. before 0513 is run) the list stays as it was —
 * Dallas and Louisville to start with.
 */
import { getInactiveBranchNames } from "./supabase/locationManagement";
import { registerInactiveBranches } from "./locations";

let loading: Promise<string[]> | null = null;

/** Resolves to the inactive branch names. */
export function ensureInactiveBranches(force = false): Promise<string[]> {
  if (loading && !force) return loading;
  const p = getInactiveBranchNames().then((names) => {
    registerInactiveBranches(names);
    return names;
  });
  loading = p;
  p.catch(() => {
    if (loading === p) loading = null; // try again next time
  });
  return p;
}
