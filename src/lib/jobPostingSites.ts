/**
 * Job posting sites — where HR's job postings live (Recruitment Site tabs,
 * Add Candidate's Job Posting dropdown groups). Zip Recruiter and Indeed are
 * built in; HR can add more (migration 0533, hr_job_posting_sites), each
 * stored on a posting by its generated key.
 */

export interface JobPostingSite {
  /** hr_job_posting_sites.id; null for the two built-in sites. */
  id: string | null;
  /** What hr_job_postings.platform stores. */
  key: string;
  label: string;
  builtIn: boolean;
}

export const BUILT_IN_JOB_POSTING_SITES: readonly JobPostingSite[] = [
  { id: null, key: "zip_recruiter", label: "Zip Recruiter", builtIn: true },
  { id: null, key: "indeed", label: "Indeed", builtIn: true },
];

/** Built-in sites first, then the company's own in the order they were added. */
export function withBuiltInSites(added: readonly JobPostingSite[]): JobPostingSite[] {
  const builtInKeys = new Set(BUILT_IN_JOB_POSTING_SITES.map((s) => s.key));
  return [...BUILT_IN_JOB_POSTING_SITES, ...added.filter((s) => !builtInKeys.has(s.key))];
}

/** A site's name for a posting's platform key; an unknown key (site removed, or not loaded yet) shows as "Other site". */
export function jobPostingSiteLabel(sites: readonly JobPostingSite[], key: string): string {
  return sites.find((s) => s.key === key)?.label ?? "Other site";
}

/** Why a new site name can't be used, or null if it's fine — same rules the database enforces (0533). */
export function jobPostingSiteNameProblem(label: string, sites: readonly JobPostingSite[]): string | null {
  const name = label.trim();
  if (!name) return "Type the site's name.";
  if (name.length > 60) return "Keep the name to 60 characters or fewer.";
  const lower = name.toLowerCase();
  if (lower === "branch" || lower === "ziprecruiter" || sites.some((s) => s.label.trim().toLowerCase() === lower)) return `${name} is already on the list.`;
  return null;
}
