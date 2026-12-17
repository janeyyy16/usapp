/**
 * Job Postings settings — opened from Add Candidate's Job Posting dropdown
 * (the gear beside it) and from Recruitment Site's "Sites" button.
 *
 *  - Add a job posting: site + title (+ location) in one step, without
 *    leaving the form. It lands on Recruitment Site like "Add Job Posting"
 *    and, from Add Candidate, is picked for the candidate.
 *  - Sites: Zip Recruiter and Indeed are built in; HR can add more
 *    (Facebook, LinkedIn …) — each becomes a group in the dropdown and a tab
 *    on Recruitment Site. A site can be removed only while it has no
 *    postings (the database refuses otherwise — migration 0533).
 */
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, Plus, Trash2, X } from "lucide-react";
import type { HrJobPosting } from "@/lib/supabase/hrJobPostings";
import { jobPostingSiteNameProblem, type JobPostingSite } from "@/lib/jobPostingSites";

export function JobPostingSettingsModal({
  sites,
  sitesMigrationMissing,
  postings,
  initialSiteKey,
  addedPostingNote,
  onAddPosting,
  onAddSite,
  onDeleteSite,
  onClose,
}: {
  sites: JobPostingSite[];
  /** Migration 0533 not run yet — only Zip Recruiter / Indeed, no adding sites. */
  sitesMigrationMissing: boolean;
  postings: HrJobPosting[];
  initialSiteKey?: string;
  /** Extra words after "Added …", e.g. "and picked for this candidate". */
  addedPostingNote?: string;
  onAddPosting: (siteKey: string, jobTitle: string, location: string) => Promise<HrJobPosting>;
  onAddSite: (label: string) => Promise<JobPostingSite>;
  onDeleteSite: (site: JobPostingSite) => Promise<void>;
  onClose: () => void;
}) {
  const [siteKey, setSiteKey] = useState(() => (initialSiteKey && sites.some((s) => s.key === initialSiteKey) ? initialSiteKey : sites[0]?.key ?? "zip_recruiter"));
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [newSite, setNewSite] = useState("");
  const [busy, setBusy] = useState<"posting" | "site" | string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const countBySite = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of postings) m.set(p.platform, (m.get(p.platform) ?? 0) + 1);
    return m;
  }, [postings]);
  const siteLabel = (key: string) => sites.find((s) => s.key === key)?.label ?? key;

  const addPosting = async () => {
    if (!title.trim()) { setError("Type the job title."); return; }
    setBusy("posting"); setError(null); setDone(null);
    try {
      const created = await onAddPosting(siteKey, title.trim(), location.trim());
      setDone(`Added "${created.jobTitle} — ${siteLabel(siteKey)}"${addedPostingNote ? ` ${addedPostingNote}` : ""}.`);
      setTitle(""); setLocation("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't add the job posting.");
    } finally {
      setBusy(null);
    }
  };

  const addSite = async () => {
    const problem = jobPostingSiteNameProblem(newSite, sites);
    if (problem) { setError(problem); return; }
    setBusy("site"); setError(null); setDone(null);
    try {
      const site = await onAddSite(newSite.trim());
      setDone(`${site.label} added — it's a group in the Job Posting dropdown and a tab on Recruitment Site.`);
      setNewSite("");
      setSiteKey(site.key);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't add the site.");
    } finally {
      setBusy(null);
    }
  };

  const removeSite = async (site: JobPostingSite) => {
    if (!window.confirm(`Remove ${site.label} from the job posting sites?`)) return;
    setBusy(site.key); setError(null); setDone(null);
    try {
      await onDeleteSite(site);
      setDone(`${site.label} removed.`);
      if (siteKey === site.key) setSiteKey(sites[0]?.key ?? "zip_recruiter");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't remove the site.");
    } finally {
      setBusy(null);
    }
  };

  const label = "text-[10px] font-semibold uppercase tracking-wide text-muted-foreground";
  const input = "glass-input text-sm py-1.5 px-3 rounded-md w-full";

  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Job Postings settings" className="flex max-h-[88vh] w-full max-w-xl flex-col rounded-lg border border-white/10 bg-slate-900 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3 border-b border-white/10 px-5 py-3">
          <div>
            <h3 className="text-sm font-bold text-white">Job Postings</h3>
            <p className="text-[11px] text-muted-foreground">What the Job Posting dropdown lists. Everything here also shows on Recruitment Site, where postings are edited or removed.</p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-white" aria-label="Close"><X className="h-4 w-4" /></button>
        </div>

        <div className="space-y-5 overflow-y-auto px-5 py-4">
          <section className="space-y-2">
            <h4 className="text-xs font-bold text-slate-200">Add a job posting</h4>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,10rem)_1fr]">
              <div>
                <label className={label}>Site</label>
                <select value={siteKey} onChange={(e) => setSiteKey(e.target.value)} className={input}>
                  {sites.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
              </div>
              <div>
                <label className={label}>Job title</label>
                <input value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void addPosting(); }} placeholder="e.g. Technician Boise" className={input} />
              </div>
            </div>
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <label className={label}>Location (optional)</label>
                <input value={location} onChange={(e) => setLocation(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void addPosting(); }} placeholder="e.g. Boise, ID" className={input} />
              </div>
              <button type="button" onClick={() => void addPosting()} disabled={busy !== null} className="btn inline-flex items-center gap-1.5 px-3 py-1.5 text-sm disabled:opacity-50">
                {busy === "posting" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Add
              </button>
            </div>
          </section>

          <section className="space-y-2">
            <h4 className="text-xs font-bold text-slate-200">Sites</h4>
            <p className="text-[11px] text-muted-foreground">Each site is a group in the Job Posting dropdown and a tab on Recruitment Site. A site can be removed once it has no postings.</p>
            <ul className="divide-y divide-white/5 rounded-md border border-white/10">
              {sites.map((s) => {
                const n = countBySite.get(s.key) ?? 0;
                return (
                  <li key={s.key} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <span className="text-slate-200">{s.label}</span>
                    <span className="flex items-center gap-3">
                      <span className="text-xs tabular-nums text-muted-foreground">{n} posting{n === 1 ? "" : "s"}</span>
                      {s.builtIn ? (
                        <span className="rounded border border-white/10 px-1.5 py-px text-[10px] uppercase tracking-wide text-muted-foreground">Built in</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => void removeSite(s)}
                          disabled={busy !== null || n > 0}
                          title={n > 0 ? "Remove or move its postings on Recruitment Site first" : `Remove ${s.label}`}
                          className="text-red-300 hover:text-red-200 disabled:cursor-not-allowed disabled:opacity-30"
                          aria-label={`Remove ${s.label}`}
                        >
                          {busy === s.key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
            {sitesMigrationMissing ? (
              <p className="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-2 text-xs text-amber-200">Adding sites needs migration 0533 run in Supabase. Postings on Zip Recruiter and Indeed can be added now.</p>
            ) : (
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <label className={label}>New site</label>
                  <input value={newSite} onChange={(e) => setNewSite(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void addSite(); }} placeholder="e.g. Facebook, LinkedIn, Craigslist" maxLength={60} className={input} />
                </div>
                <button type="button" onClick={() => void addSite()} disabled={busy !== null} className="btn inline-flex items-center gap-1.5 px-3 py-1.5 text-sm disabled:opacity-50">
                  {busy === "site" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Plus className="h-3.5 w-3.5" />} Add site
                </button>
              </div>
            )}
          </section>

          {error && <p className="rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-xs text-red-300">{error}</p>}
          {done && <p className="rounded-md border border-green-500/30 bg-green-500/10 px-2.5 py-2 text-xs text-green-200">{done}</p>}
        </div>

        <div className="flex justify-end border-t border-white/10 px-5 py-3">
          <button type="button" onClick={onClose} className="btn px-4 py-1.5 text-sm">Done</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
