/**
 * Absent List → Exceeded → Sick & Days Off (migration 0509): people with 5+
 * sick days this sick-leave year, or 3+ working days off in a row (sick
 * or Unnoticed) — the same alerts as Home's "People with 5 sick days or 3+
 * days off" chip. HR / Admin / Super Admin mark each one Reviewed (shared,
 * so it clears for everyone); the Technical Assistant Director sees
 * technicians, view only. Rules: lib/attendanceAlerts.ts.
 */
import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Check, Loader2, RefreshCw, Undo2 } from "lucide-react";
import { toast } from "sonner";
import { ROLE_LABELS } from "@/lib/roleLabels";
import type { ProfileRow } from "@/lib/supabase/users";
import { clearAttentionCache } from "@/lib/attention";
import { ManagerName } from "@/components/ManagerName";
import { DAY_OFF_REASON_LABEL, DAYS_OFF_LOOKBACK, DAYS_OFF_RUN, SICK_ALERT_DAYS, type AttendanceAlert } from "@/lib/attendanceAlerts";
import {
  loadAttendanceAlerts,
  markAttendanceAlertReviewed,
  undoAttendanceAlertReview,
  type AttendanceAlertReview,
} from "@/lib/supabase/attendanceAlerts";

const mdy = (iso: string) => (iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}` : "");
const md = (iso: string) => (iso ? `${iso.slice(5, 7)}/${iso.slice(8, 10)}` : "");
const fmtDays = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

export function SickDaysOffAlertsTab({ profiles, people, techOnly, canMark }: {
  /** Everyone the page loaded (passed to the loader so it isn't fetched twice). */
  profiles: ProfileRow[];
  /** Who this viewer may see on the page. */
  people: ProfileRow[];
  techOnly: boolean;
  canMark: boolean;
}) {
  const [alerts, setAlerts] = useState<AttendanceAlert[] | null>(null);
  const [reviews, setReviews] = useState<Map<string, AttendanceAlertReview> | null>(null);
  const [reviewsError, setReviewsError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [showReviewed, setShowReviewed] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const load = async () => {
    if (!profiles.length) return;
    setLoading(true);
    setError(null);
    try {
      const r = await loadAttendanceAlerts({ techOnly, profiles });
      setAlerts(r.alerts);
      setReviews(r.reviews);
      setReviewsError(r.reviewsError);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profiles.length, techOnly]);

  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const rows = useMemo(() => {
    const list = (alerts ?? []).filter((a) => byId.has(a.profileId));
    return list
      .map((a) => ({ alert: a, person: byId.get(a.profileId)!, review: reviews?.get(a.key) ?? null }))
      .sort((x, y) => Number(!!x.review) - Number(!!y.review) || y.alert.to.localeCompare(x.alert.to) || (x.person.display_name || "").localeCompare(y.person.display_name || ""));
  }, [alerts, reviews, byId]);
  const waiting = rows.filter((r) => !r.review);
  const shown = showReviewed ? rows : waiting;

  const mark = async (a: AttendanceAlert) => {
    setBusyKey(a.key);
    try {
      await markAttendanceAlertReviewed(a);
      clearAttentionCache();
      toast.success("Marked reviewed");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't mark it reviewed");
    } finally {
      setBusyKey(null);
    }
  };
  const undo = async (key: string) => {
    setBusyKey(key);
    try {
      await undoAttendanceAlertReview(key);
      clearAttentionCache();
      toast.success("Review undone — the alert is back");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't undo it");
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="panel p-4">
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold">Sick &amp; Days Off</h2>
        <span className="text-xs text-slate-400">({waiting.length} to review)</span>
        <div className="ml-auto flex items-center gap-3 text-xs">
          <label className="inline-flex items-center gap-1.5 text-slate-300">
            <input type="checkbox" checked={showReviewed} onChange={(e) => setShowReviewed(e.target.checked)} className="accent-blue-500" /> Show reviewed
          </label>
          <button type="button" onClick={() => void load()} disabled={loading} className="btn btn-sm inline-flex items-center gap-1.5">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>
      <p className="mb-4 text-xs text-slate-400">
        {techOnly ? "Technicians" : "Everyone"} with {SICK_ALERT_DAYS} or more sick days in their sick-leave year (approved and pending sick requests, plus days HR marked Sick), or {DAYS_OFF_RUN} or more working days off in a row in the last {DAYS_OFF_LOOKBACK} days — sick, or HR marked Unnoticed. Rest days and company holidays in between don&apos;t break a run; planned leave doesn&apos;t count. Each alert stays on Home until it&apos;s marked Reviewed{canMark ? "" : " by HR"}.
      </p>
      {reviewsError && (
        <p className="mb-3 rounded-md border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
          <AlertTriangle className="mr-1 inline h-3.5 w-3.5" /> {reviewsError}
        </p>
      )}
      {error && <p className="mb-3 text-xs text-rose-400">Error: {error}</p>}
      {alerts === null ? (
        <p className="py-8 text-center text-sm text-slate-400">{loading || !profiles.length ? "Loading…" : "Nothing loaded yet."}</p>
      ) : shown.length === 0 ? (
        <p className="py-8 text-center text-sm text-slate-500">{rows.length ? "Everything here has been reviewed." : "No one has 5 sick days this year or 3+ days off in a row."}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-white/10 text-left text-slate-400">
                <th className="py-2 pr-3">Name</th>
                <th className="py-2 pr-3">Role</th>
                <th className="py-2 pr-3">Branch</th>
                <th className="py-2 pr-3">Manager</th>
                <th className="py-2 pr-3">Alert</th>
                <th className="py-2 pr-3">Days</th>
                <th className="py-2">Reviewed</th>
              </tr>
            </thead>
            <tbody>
              {shown.map(({ alert: a, person: p, review }) => (
                <tr key={a.key} className={`border-b border-white/5 align-top ${review ? "opacity-60" : ""}`}>
                  <td className="whitespace-nowrap py-2 pr-3 font-medium text-white">{p.display_name || p.email}</td>
                  <td className="whitespace-nowrap py-2 pr-3 text-slate-300">{ROLE_LABELS[p.role] || p.role}</td>
                  <td className="whitespace-nowrap py-2 pr-3 text-slate-300">{p.assigned_branch || "—"}</td>
                  <td className="whitespace-nowrap py-2 pr-3 text-slate-300"><ManagerName name={p.manager_name} people={profiles} /></td>
                  <td className="whitespace-nowrap py-2 pr-3">
                    {a.kind === "sick-year" ? (
                      <span className="rounded-full border border-rose-400/40 bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-200">{fmtDays(a.days)} sick days this year</span>
                    ) : (
                      <span className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-200">{a.days} days off in a row</span>
                    )}
                  </td>
                  <td className="py-2 pr-3 text-xs text-slate-300">
                    {a.kind === "sick-year" ? (
                      <>Sick-leave year {mdy(a.from)} – {mdy(a.to)} · allowance {SICK_ALERT_DAYS}</>
                    ) : (
                      <>
                        <span className="text-slate-400">{mdy(a.from)} – {mdy(a.to)}: </span>
                        {a.dates.map((d, i) => (
                          <span key={d.date} className="whitespace-nowrap">
                            {i ? " · " : ""}{md(d.date)} <span className={d.reason === "no-show" ? "text-rose-300" : "text-slate-400"}>{DAY_OFF_REASON_LABEL[d.reason]}</span>
                          </span>
                        ))}
                      </>
                    )}
                  </td>
                  <td className="whitespace-nowrap py-2 text-xs">
                    {review ? (
                      <span className="inline-flex items-center gap-2 text-emerald-300">
                        <Check className="h-3.5 w-3.5" /> {review.reviewedByName || "Reviewed"} · {new Date(review.reviewedAt).toLocaleDateString("en-US")}
                        {canMark && (
                          <button type="button" onClick={() => void undo(a.key)} disabled={busyKey === a.key} title="Undo — the alert comes back" className="text-slate-400 hover:text-white disabled:opacity-50">
                            <Undo2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </span>
                    ) : canMark && !reviewsError ? (
                      <button type="button" onClick={() => void mark(a)} disabled={busyKey === a.key} className="btn btn-sm inline-flex items-center gap-1.5 bg-emerald-600/80 text-white hover:bg-emerald-500 disabled:opacity-50">
                        {busyKey === a.key ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />} Mark reviewed
                      </button>
                    ) : (
                      <span className="text-amber-300">Waiting for HR</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
