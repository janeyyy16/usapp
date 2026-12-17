/**
 * Staff Requisitions (migration 0535, lib/staffRequisitions.ts):
 *
 *  - StaffRequisitionPage — the "Staff Requisition" page in each
 *    department's module (CSR, Logistics, Accounting, Claims,
 *    Branch/Technician, Triage, BizOps). Managers / team leads (and Admin)
 *    file a request; everyone in the department sees its requests, who was
 *    hired and every step. Whoever filed one can withdraw it while it's
 *    still waiting for HR.
 *  - StaffRequisitionsHrTab — HR Dashboard → Staff Requisitions: approve /
 *    reject, who's handling it, type in who was hired (one per opening),
 *    mark Done, or cancel.
 */
import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Loader2, Plus, RefreshCw, Send, XCircle } from "lucide-react";
import type { ModuleDef, SubModuleDef } from "@/lib/modules";
import { useAuth } from "@/lib/auth";
import { useSmartBack } from "@/hooks/useSmartBack";
import { getCompanyUsers, getMyProfileId } from "@/lib/supabase/users";
import {
  cancelStaffRequisition,
  decideStaffRequisition,
  getStaffRequisitions,
  markStaffRequisitionDone,
  setStaffRequisitionHandler,
  setStaffRequisitionHires,
  submitStaffRequisition,
  STAFF_REQ_MIGRATION_MISSING,
  type StaffRequisition,
} from "@/lib/supabase/staffRequisitions";
import {
  canFileStaffRequisition,
  canWorkStaffRequisitions,
  staffReqBranchOptions,
  staffReqDepartment,
  staffReqDepartmentForModule,
  staffReqDepartmentLabel,
  staffReqOpenings,
  staffReqPositionOptions,
  STAFF_REQ_DEPARTMENTS,
  STAFF_REQ_STATUS_LABEL,
  type StaffReqDepartment,
  type StaffReqStatus,
} from "@/lib/staffRequisitions";
import { ROLE_LABELS } from "@/lib/roleLabels";

type Me = { id: string | null; name: string | null };

const fmtDate = (iso: string | null | undefined) => {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
};
const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

const STATUS_TONE: Record<StaffReqStatus, string> = {
  submitted: "border-amber-500/40 bg-amber-500/10 text-amber-200",
  approved: "border-blue-500/40 bg-blue-500/10 text-blue-200",
  rejected: "border-red-500/40 bg-red-500/10 text-red-200",
  done: "border-green-500/40 bg-green-500/10 text-green-200",
  cancelled: "border-slate-500/40 bg-slate-500/10 text-slate-300",
};
function StatusPill({ status }: { status: StaffReqStatus }) {
  return <span className={`inline-block whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-semibold ${STATUS_TONE[status]}`}>{STAFF_REQ_STATUS_LABEL[status]}</span>;
}

function useMe(): Me & { role: string | null; extraRoles: string[] } {
  const { uid, displayName, role, extraRoles } = useAuth();
  const [id, setId] = useState<string | null>(null);
  useEffect(() => {
    if (!uid) return;
    let live = true;
    getMyProfileId(uid).then((p) => { if (live) setId(p); }).catch(() => {});
    return () => { live = false; };
  }, [uid]);
  return { id, name: displayName, role, extraRoles: extraRoles ?? [] };
}

// ---------------------------------------------------------------------------
// Department page
// ---------------------------------------------------------------------------

export function StaffRequisitionPage({ mod, sub }: { mod: ModuleDef; sub: SubModuleDef }) {
  const navigate = useNavigate();
  const goBack = useSmartBack(() => navigate({ to: "/m/$module", params: { module: mod.slug } }));
  const dept = staffReqDepartmentForModule(mod.slug);
  return (
    <main className="flex-1 max-w-[1400px] mx-auto w-full px-4 sm:px-6 py-8">
      <button type="button" onClick={goBack} className="btn hover:bg-white/15 mb-6">
        <ChevronLeft className="h-4 w-4" /> {mod.label}
      </button>
      {dept ? <DepartmentBoard department={dept.key} title={sub.title} /> : <p className="text-sm text-muted-foreground">Staff Requisition isn't set up for this module.</p>}
    </main>
  );
}

function DepartmentBoard({ department, title }: { department: StaffReqDepartment; title: string }) {
  const me = useMe();
  const canFile = canFileStaffRequisition(department, me.role, me.extraRoles);
  const dept = staffReqDepartment(department)!;
  const [rows, setRows] = useState<StaffRequisition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await getStaffRequisitions({ department }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load requests.");
    } finally {
      setLoading(false);
    }
  }, [department]);
  useEffect(() => { void load(); }, [load]);

  const withdraw = async (r: StaffRequisition) => {
    const reason = window.prompt("Withdraw this request? Add a reason (optional):", "");
    if (reason === null) return;
    try {
      await cancelStaffRequisition(r, reason, me);
      toast.success("Request withdrawn.");
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't withdraw it.");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-xl font-bold text-white"><ClipboardList className="h-5 w-5 text-blue-300" /> {title} — {dept.label}</h1>
          <p className="mt-1 text-xs text-muted-foreground">Ask HR for people for a position and branch. HR approves it, hires, puts the hired names on the request, and marks it done — you get a notification at each step.</p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void load()} className="btn inline-flex items-center gap-1.5 px-3 py-1.5 text-sm"><RefreshCw className="h-3.5 w-3.5" /> Refresh</button>
          {canFile && !formOpen && (
            <button type="button" onClick={() => setFormOpen(true)} className="btn inline-flex items-center gap-1.5 bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-500"><Plus className="h-4 w-4" /> New request</button>
          )}
        </div>
      </div>

      {!canFile && (
        <p className="rounded-md border border-white/10 bg-white/5 px-3 py-2 text-xs text-slate-300">
          Requests are filed by {dept.filerRoles.map((r) => ROLE_LABELS[r] ?? r).join(", ")} or Admin. You can follow your department's requests below.
        </p>
      )}

      {formOpen && (
        <RequestForm
          department={department}
          me={me}
          onCancel={() => setFormOpen(false)}
          onSubmitted={async () => { setFormOpen(false); await load(); }}
        />
      )}

      {error ? (
        <p className={`rounded-md border px-3 py-2 text-sm ${error === STAFF_REQ_MIGRATION_MISSING ? "border-amber-500/30 bg-amber-500/10 text-amber-200" : "border-red-500/30 bg-red-500/10 text-red-300"}`}>{error}</p>
      ) : loading ? (
        <div className="flex items-center gap-2 py-8 text-sm text-slate-400"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
      ) : rows.length === 0 ? (
        <p className="rounded-md border border-white/10 px-3 py-8 text-center text-sm text-slate-400">No requests yet.</p>
      ) : (
        <RequestTable
          rows={rows}
          openId={openId}
          onToggle={(id) => setOpenId((cur) => (cur === id ? null : id))}
          renderDetail={(r) => (
            <RequestDetail r={r}>
              {r.status === "submitted" && r.requestedBy && r.requestedBy === me.id && (
                <button type="button" onClick={() => void withdraw(r)} className="btn px-3 py-1.5 text-sm text-red-200 hover:bg-red-500/10">Withdraw request</button>
              )}
            </RequestDetail>
          )}
        />
      )}
    </div>
  );
}

function RequestForm({ department, me, onCancel, onSubmitted }: { department: StaffReqDepartment; me: Me; onCancel: () => void; onSubmitted: () => Promise<void> }) {
  const positions = useMemo(() => staffReqPositionOptions(department), [department]);
  const branches = useMemo(() => staffReqBranchOptions(), []);
  const [position, setPosition] = useState(positions[0] ?? "");
  const [branch, setBranch] = useState("");
  const [headcount, setHeadcount] = useState(1);
  const [reason, setReason] = useState<"new" | "replacement">("new");
  const [replacing, setReplacing] = useState("");
  const [neededBy, setNeededBy] = useState("");
  const [priority, setPriority] = useState<"normal" | "urgent">("normal");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!position) { setError("Pick the position."); return; }
    if (!branch) { setError("Pick the branch."); return; }
    if (!Number.isInteger(headcount) || headcount < 1 || headcount > 50) { setError("How many: 1 to 50."); return; }
    if (reason === "replacement" && !replacing.trim()) { setError("Say who is being replaced."); return; }
    setSaving(true);
    setError(null);
    try {
      await submitStaffRequisition({ department, position, branch, headcount, reason, replacing, neededBy, priority, notes }, me);
      toast.success("Request sent to HR.");
      await onSubmitted();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't send the request.");
    } finally {
      setSaving(false);
    }
  };

  const label = "mb-1 block text-[10px] font-semibold uppercase tracking-wide text-muted-foreground";
  const input = "glass-input w-full rounded-md px-3 py-1.5 text-sm";
  return (
    <div className="space-y-3 rounded-lg border border-blue-500/30 bg-slate-900/60 p-4">
      <h2 className="text-sm font-bold text-white">New staff requisition</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <label className={label}>Position</label>
          <select value={position} onChange={(e) => setPosition(e.target.value)} className={input}>
            {positions.map((p) => <option key={p} value={p}>{p}</option>)}
          </select>
        </div>
        <div>
          <label className={label}>Branch / location</label>
          <select value={branch} onChange={(e) => setBranch(e.target.value)} className={input}>
            <option value="">Select branch</option>
            {branches.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </div>
        <div>
          <label className={label}>How many</label>
          <input type="number" min={1} max={50} value={headcount} onChange={(e) => setHeadcount(Math.trunc(Number(e.target.value) || 0))} className={input} />
        </div>
        <div>
          <label className={label}>Needed by (optional)</label>
          <input type="date" value={neededBy} onChange={(e) => setNeededBy(e.target.value)} className={input} />
        </div>
        <div>
          <label className={label}>Why</label>
          <select value={reason} onChange={(e) => setReason(e.target.value as "new" | "replacement")} className={input}>
            <option value="new">New position / more people</option>
            <option value="replacement">Replacement</option>
          </select>
        </div>
        {reason === "replacement" && (
          <div>
            <label className={label}>Replacing whom</label>
            <input value={replacing} onChange={(e) => setReplacing(e.target.value)} placeholder="Name of who left" maxLength={200} className={input} />
          </div>
        )}
        <div>
          <label className={label}>Priority</label>
          <select value={priority} onChange={(e) => setPriority(e.target.value as "normal" | "urgent")} className={input}>
            <option value="normal">Normal</option>
            <option value="urgent">Urgent</option>
          </select>
        </div>
      </div>
      <div>
        <label className={label}>Notes (optional)</label>
        <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} placeholder="Anything HR should know — schedule, skills, start date…" className={`${input} resize-none`} />
      </div>
      {error && <p className="rounded-md border border-red-500/30 bg-red-500/10 px-2.5 py-2 text-xs text-red-300">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={saving} className="btn px-4 py-1.5 text-sm">Cancel</button>
        <button type="button" onClick={() => void submit()} disabled={saving} className="btn inline-flex items-center gap-1.5 bg-blue-600 px-4 py-1.5 text-sm text-white hover:bg-blue-500 disabled:opacity-50">
          {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />} Send to HR
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared table + detail
// ---------------------------------------------------------------------------

function RequestTable({
  rows,
  openId,
  onToggle,
  renderDetail,
  showDepartment = false,
}: {
  rows: StaffRequisition[];
  openId: string | null;
  onToggle: (id: string) => void;
  renderDetail: (r: StaffRequisition) => ReactNode;
  showDepartment?: boolean;
}) {
  const cols = showDepartment ? 10 : 9;
  return (
    <div className="overflow-x-auto rounded-lg border border-white/10">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-white/10 bg-white/5 text-left text-[11px] uppercase text-slate-400">
            <th className="w-6 px-2 py-2" />
            <th className="px-3 py-2">Filed</th>
            {showDepartment && <th className="px-3 py-2">Department</th>}
            <th className="px-3 py-2">Position</th>
            <th className="px-3 py-2">Branch</th>
            <th className="px-3 py-2 text-right">Filled</th>
            <th className="px-3 py-2">Needed by</th>
            <th className="px-3 py-2">Filed by</th>
            <th className="px-3 py-2">Hired</th>
            <th className="px-3 py-2">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const open = openId === r.id;
            return (
              <Fragment key={r.id}>
                <tr onClick={() => onToggle(r.id)} className={`cursor-pointer border-b border-white/5 hover:bg-white/5 ${open ? "bg-white/5" : ""}`}>
                  <td className="px-2 py-2 text-slate-400">{open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-300">{fmtDate(r.createdAt)}</td>
                  {showDepartment && <td className="whitespace-nowrap px-3 py-2 text-slate-300">{staffReqDepartmentLabel(r.department)}</td>}
                  <td className="whitespace-nowrap px-3 py-2 font-semibold text-white">
                    {r.position}
                    {r.priority === "urgent" && <span className="ml-1.5 rounded border border-red-500/40 bg-red-500/10 px-1 py-px text-[9px] font-bold uppercase text-red-200">Urgent</span>}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-300">{r.branch}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-slate-200">{r.hires.length} / {r.headcount}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-300">{fmtDate(r.neededBy)}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-300">{r.requestedByName || "—"}</td>
                  <td className="px-3 py-2 text-slate-300">{r.hires.map((h) => h.name).join(", ") || "—"}</td>
                  <td className="px-3 py-2"><StatusPill status={r.status} /></td>
                </tr>
                {open && (
                  <tr className="border-b border-white/10 bg-slate-950/40">
                    <td colSpan={cols} className="px-4 py-3">{renderDetail(r)}</td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RequestDetail({ r, children }: { r: StaffRequisition; children?: ReactNode }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_1fr]">
      <div className="space-y-1.5 text-xs text-slate-300">
        <p><span className="text-slate-500">Asked for:</span> <b className="text-white">{r.headcount} × {r.position}</b> — {r.branch} ({staffReqDepartmentLabel(r.department)})</p>
        <p><span className="text-slate-500">Why:</span> {r.reason === "replacement" ? `Replacement for ${r.replacing || "—"}` : "New position / more people"}</p>
        {r.neededBy && <p><span className="text-slate-500">Needed by:</span> {fmtDate(r.neededBy)}</p>}
        {r.notes && <p className="whitespace-pre-wrap"><span className="text-slate-500">Notes:</span> {r.notes}</p>}
        {r.handledByName && <p><span className="text-slate-500">HR handling it:</span> {r.handledByName}</p>}
        {r.status === "rejected" && r.rejectReason && <p className="text-red-200"><span className="text-slate-500">Rejected:</span> {r.rejectReason}</p>}
        {r.hires.length > 0 && (
          <div>
            <p className="text-slate-500">Hired:</p>
            <ul className="ml-4 list-disc">
              {r.hires.map((h) => <li key={h.name}><b className="text-white">{h.name}</b>{h.addedBy ? <span className="text-slate-500"> — added by {h.addedBy}{h.addedAt ? `, ${fmtWhen(h.addedAt)}` : ""}</span> : null}</li>)}
            </ul>
          </div>
        )}
        {children && <div className="flex flex-wrap gap-2 pt-2">{children}</div>}
      </div>
      <div>
        <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">History</p>
        <ol className="space-y-1 text-xs">
          {r.history.map((s, i) => (
            <li key={i} className="flex gap-2">
              <span className="whitespace-nowrap text-slate-500">{fmtWhen(s.at)}</span>
              <span className="text-slate-200"><b>{s.action}</b>{s.detail ? ` — ${s.detail}` : ""} <span className="text-slate-500">({s.by})</span></span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// HR Dashboard tab
// ---------------------------------------------------------------------------

type StatusFilter = "open" | StaffReqStatus | "all";

export function StaffRequisitionsHrTab({ onCountChange }: { onCountChange?: (waiting: number) => void }) {
  const me = useMe();
  const canWork = canWorkStaffRequisitions(me.role, me.extraRoles);
  const [rows, setRows] = useState<StaffRequisition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [status, setStatus] = useState<StatusFilter>("open");
  const [department, setDepartment] = useState<StaffReqDepartment | "">("");
  const [branch, setBranch] = useState("");
  const [search, setSearch] = useState("");
  const [hrPeople, setHrPeople] = useState<{ id: string; name: string }[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await getStaffRequisitions();
      setRows(list);
      onCountChange?.(list.filter((r) => r.status === "submitted").length);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load requests.");
    } finally {
      setLoading(false);
    }
  }, [onCountChange]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    getCompanyUsers()
      .then((ps) => setHrPeople(ps.filter((p) => p.is_active && [p.role, ...(p.extra_roles ?? [])].some((r) => r === "HR" || r === "HR_MANAGER")).map((p) => ({ id: p.id, name: p.display_name || p.email || "—" })).sort((a, b) => a.name.localeCompare(b.name))))
      .catch(() => {});
  }, []);

  const branches = useMemo(() => [...new Set(rows.map((r) => r.branch))].sort(), [rows]);
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) =>
      (status === "all" || (status === "open" ? r.status === "submitted" || r.status === "approved" : r.status === status)) &&
      (!department || r.department === department) &&
      (!branch || r.branch === branch) &&
      (!q || [r.position, r.branch, r.requestedByName, r.handledByName, r.notes, ...r.hires.map((h) => h.name)].some((v) => (v ?? "").toLowerCase().includes(q)))
    );
  }, [rows, status, department, branch, search]);

  const waiting = rows.filter((r) => r.status === "submitted").length;
  const hiring = rows.filter((r) => r.status === "approved");
  const openingsLeft = hiring.reduce((s, r) => s + staffReqOpenings(r), 0);
  const thisMonth = new Date().toISOString().slice(0, 7);
  const doneThisMonth = rows.filter((r) => r.status === "done" && (r.doneAt ?? "").slice(0, 7) === thisMonth).length;

  const act = async (fn: () => Promise<unknown>, ok: string) => {
    try {
      await fn();
      toast.success(ok);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save.");
    }
  };

  const select = "glass-input rounded-md px-2.5 py-1.5 text-sm";
  return (
    <div className="space-y-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Staff Requisitions</h2>
          <p className="mt-0.5 text-[10px] text-muted-foreground">Requests from the departments. Approve adds the openings to Staff Needed for that position and branch; type in who was hired, then mark it done. Whoever filed it is notified at each step.</p>
        </div>
        <button type="button" onClick={() => void load()} className="btn inline-flex items-center gap-1.5 px-3 py-1.5 text-sm"><RefreshCw className="h-3.5 w-3.5" /> Refresh</button>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        <button type="button" onClick={() => setStatus("submitted")} className="rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-1.5 text-left hover:bg-amber-500/10"><span className="text-slate-400">Waiting for HR</span> <b className="text-amber-200">{waiting}</b></button>
        <button type="button" onClick={() => setStatus("approved")} className="rounded-md border border-blue-500/30 bg-blue-500/5 px-3 py-1.5 text-left hover:bg-blue-500/10"><span className="text-slate-400">Hiring</span> <b className="text-blue-200">{hiring.length}</b> <span className="text-slate-400">· openings left</span> <b className="text-blue-200">{openingsLeft}</b></button>
        <button type="button" onClick={() => setStatus("done")} className="rounded-md border border-green-500/30 bg-green-500/5 px-3 py-1.5 text-left hover:bg-green-500/10"><span className="text-slate-400">Done this month</span> <b className="text-green-200">{doneThisMonth}</b></button>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <select value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)} className={`${select} w-full sm:w-56`}>
          <option value="open">Open (waiting + hiring)</option>
          <option value="submitted">Waiting for HR</option>
          <option value="approved">Approved — hiring</option>
          <option value="done">Done</option>
          <option value="rejected">Rejected</option>
          <option value="cancelled">Cancelled</option>
          <option value="all">All</option>
        </select>
        <select value={department} onChange={(e) => setDepartment(e.target.value as StaffReqDepartment | "")} className={`${select} w-full sm:w-56`}>
          <option value="">All departments</option>
          {STAFF_REQ_DEPARTMENTS.map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
        </select>
        <select value={branch} onChange={(e) => setBranch(e.target.value)} className={`${select} w-full sm:w-56`}>
          <option value="">All branches</option>
          {branches.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search position, name…" className={`${select} w-full sm:w-56`} />
      </div>

      {!canWork && <p className="text-xs text-amber-200">Only HR, HR Manager or Admin can work these requests.</p>}

      {error ? (
        <p className={`rounded-md border px-3 py-2 text-sm ${error === STAFF_REQ_MIGRATION_MISSING ? "border-amber-500/30 bg-amber-500/10 text-amber-200" : "border-red-500/30 bg-red-500/10 text-red-300"}`}>{error}</p>
      ) : loading ? (
        <div className="flex items-center gap-2 py-8 text-sm text-slate-400"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
      ) : shown.length === 0 ? (
        <p className="rounded-md border border-white/10 px-3 py-8 text-center text-sm text-slate-400">{rows.length === 0 ? "No staff requisitions yet." : "Nothing matches these filters."}</p>
      ) : (
        <RequestTable
          rows={shown}
          showDepartment
          openId={openId}
          onToggle={(id) => setOpenId((cur) => (cur === id ? null : id))}
          renderDetail={(r) => (
            <RequestDetail r={r}>
              {canWork && <HrActions r={r} me={me} hrPeople={hrPeople} act={act} />}
            </RequestDetail>
          )}
        />
      )}
    </div>
  );
}

function HrActions({
  r,
  me,
  hrPeople,
  act,
}: {
  r: StaffRequisition;
  me: Me;
  hrPeople: { id: string; name: string }[];
  act: (fn: () => Promise<unknown>, ok: string) => Promise<void>;
}) {
  const [names, setNames] = useState<string[]>(() => Array.from({ length: r.headcount }, (_, i) => r.hires[i]?.name ?? ""));
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try {
      await act(fn, ok);
    } finally {
      setBusy(false);
    }
  };
  const savedNames = r.hires.map((h) => h.name).join("|");
  const typedNames = names.map((n) => n.trim()).filter(Boolean);
  const namesChanged = typedNames.join("|") !== savedNames;

  return (
    <div className="w-full space-y-3 rounded-md border border-white/10 bg-white/5 p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-slate-400">HR handling it:</span>
        <select
          value={r.handledBy ?? ""}
          disabled={busy}
          onChange={(e) => void run(() => setStaffRequisitionHandler(r, e.target.value || null), "Saved.")}
          className="glass-input w-auto rounded-md px-2 py-1 text-xs"
        >
          <option value="">— Nobody yet —</option>
          {hrPeople.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>

      {r.status === "submitted" && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!window.confirm(`Approve ${r.headcount} × ${r.position} — ${r.branch}? This adds ${r.headcount} to Staff Needed for ${r.position} in ${r.branch}.`)) return;
              void run(() => decideStaffRequisition(r, true, "", me), "Approved — added to Staff Needed.");
            }}
            className="btn inline-flex items-center gap-1.5 bg-green-600 px-3 py-1.5 text-sm text-white hover:bg-green-500 disabled:opacity-50"
          >
            <CheckCircle2 className="h-4 w-4" /> Approve
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              const reason = window.prompt("Reason for rejecting (the requester sees it):", "");
              if (reason === null) return;
              if (!reason.trim()) { toast.error("A reason is required to reject."); return; }
              void run(() => decideStaffRequisition(r, false, reason, me), "Rejected.");
            }}
            className="btn inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-red-200 hover:bg-red-500/10 disabled:opacity-50"
          >
            <XCircle className="h-4 w-4" /> Reject
          </button>
        </div>
      )}

      {(r.status === "approved" || r.status === "done") && (
        <div className="space-y-2">
          <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-400">Who was hired ({typedNames.length} of {r.headcount})</p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {names.map((n, i) => (
              <input
                key={i}
                value={n}
                disabled={busy}
                onChange={(e) => setNames((cur) => cur.map((x, j) => (j === i ? e.target.value : x)))}
                placeholder={`Opening ${i + 1} — hired person's name`}
                className="glass-input rounded-md px-2.5 py-1.5 text-sm"
              />
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || !namesChanged}
              onClick={() => void run(() => setStaffRequisitionHires(r, typedNames, me), "Names saved — the requester was notified of new ones.")}
              className="btn px-3 py-1.5 text-sm disabled:opacity-40"
            >
              Save names
            </button>
            {r.status === "approved" && (
              <button
                type="button"
                disabled={busy || r.hires.length === 0 || namesChanged}
                title={namesChanged ? "Save the names first" : r.hires.length === 0 ? "Enter who was hired first" : ""}
                onClick={() => {
                  if (!window.confirm(`Mark this request done? ${r.hires.length} of ${r.headcount} filled: ${r.hires.map((h) => h.name).join(", ")}.`)) return;
                  void run(() => markStaffRequisitionDone(r, me), "Marked done — the requester was notified.");
                }}
                className="btn inline-flex items-center gap-1.5 bg-green-600 px-3 py-1.5 text-sm text-white hover:bg-green-500 disabled:opacity-40"
              >
                <CheckCircle2 className="h-4 w-4" /> Mark done
              </button>
            )}
          </div>
        </div>
      )}

      {(r.status === "submitted" || r.status === "approved") && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            const unfilled = r.status === "approved" ? staffReqOpenings(r) : 0;
            const reason = window.prompt(
              `Cancel this request?${unfilled > 0 ? ` Its ${unfilled} unfilled opening${unfilled === 1 ? "" : "s"} come${unfilled === 1 ? "s" : ""} off Staff Needed.` : ""} Reason (optional):`,
              ""
            );
            if (reason === null) return;
            void run(() => cancelStaffRequisition(r, reason, me), "Cancelled.");
          }}
          className="btn px-3 py-1.5 text-xs text-slate-300 hover:bg-white/10 disabled:opacity-50"
        >
          Cancel request
        </button>
      )}
    </div>
  );
}
