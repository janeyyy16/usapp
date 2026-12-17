/**
 * Staff Requisitions — reads and the 0535 actions, plus their bell
 * notifications: a new request goes to whoever Admin → Notification
 * Organizer routes "staff_requisition_submitted" to (HR by default); every
 * HR step (approved, rejected, names entered, done, cancelled) goes to
 * whoever filed it.
 */
import { supabase } from "./client";
import { createNotification } from "./notifications";
import { staffReqDepartment, staffReqDepartmentLabel, type StaffReqDepartment, type StaffReqStatus } from "@/lib/staffRequisitions";

export interface StaffReqHire {
  name: string;
  addedBy: string | null;
  addedAt: string | null;
}
export interface StaffReqStep {
  at: string;
  by: string;
  action: string;
  detail: string | null;
}
export interface StaffRequisition {
  id: string;
  department: StaffReqDepartment;
  position: string;
  branch: string;
  headcount: number;
  reason: "new" | "replacement";
  replacing: string | null;
  neededBy: string | null;
  priority: "normal" | "urgent";
  notes: string | null;
  status: StaffReqStatus;
  requestedBy: string | null;
  requestedByName: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  rejectReason: string | null;
  handledBy: string | null;
  handledByName: string | null;
  hires: StaffReqHire[];
  staffNeededAdded: number;
  doneByName: string | null;
  doneAt: string | null;
  history: StaffReqStep[];
  createdAt: string;
}

const fromRow = (r: any): StaffRequisition => ({
  id: r.id,
  department: r.department,
  position: r.position,
  branch: r.branch,
  headcount: r.headcount,
  reason: r.reason,
  replacing: r.replacing,
  neededBy: r.needed_by,
  priority: r.priority,
  notes: r.notes,
  status: r.status,
  requestedBy: r.requested_by,
  requestedByName: r.requested_by_name,
  decidedByName: r.decided_by_name,
  decidedAt: r.decided_at,
  rejectReason: r.reject_reason,
  handledBy: r.handled_by,
  handledByName: r.handled_by_name,
  hires: ((r.hires ?? []) as any[]).map((h) => ({ name: h.name, addedBy: h.added_by ?? null, addedAt: h.added_at ?? null })),
  staffNeededAdded: r.staff_needed_added ?? 0,
  doneByName: r.done_by_name,
  doneAt: r.done_at,
  history: ((r.history ?? []) as any[]).map((s) => ({ at: s.at, by: s.by, action: s.action, detail: s.detail ?? null })),
  createdAt: r.created_at,
});

/** 0535 not run yet: the table / functions don't exist. */
const isMissing = (e: { message?: string; code?: string }) =>
  ["PGRST202", "PGRST205", "42P01", "42883"].includes(e.code ?? "") || /could not find the (function|table)|does not exist/i.test(e.message ?? "");
export const STAFF_REQ_MIGRATION_MISSING = "Staff Requisitions need migration 0535 — run it in the Supabase SQL Editor first.";
const toError = (e: { message: string; code?: string }) => new Error(isMissing(e) ? STAFF_REQ_MIGRATION_MISSING : e.message);

/** Newest first; the database only returns what this person may see. */
export async function getStaffRequisitions(opts: { department?: StaffReqDepartment } = {}): Promise<StaffRequisition[]> {
  let q = supabase.from("staff_requisitions").select("*").order("created_at", { ascending: false }).limit(1000);
  if (opts.department) q = q.eq("department", opts.department);
  const { data, error } = await q;
  if (error) throw toError(error);
  return (data ?? []).map(fromRow);
}

/** Requests waiting for HR — the HR Dashboard button's count. 0 if unavailable. */
export async function countWaitingStaffRequisitions(): Promise<number> {
  const { count, error } = await supabase.from("staff_requisitions").select("id", { count: "exact", head: true }).eq("status", "submitted");
  return error ? 0 : count ?? 0;
}

const rpc = async <T,>(fn: string, args: Record<string, unknown>): Promise<T> => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw toError(error);
  return data as T;
};

// ---------- notifications ----------
const hrLink = "/m/hr/hr-dashboard?tab=staffRequisitions";
const deptLink = (d: StaffReqDepartment) => `/m/${staffReqDepartment(d)?.moduleSlug ?? "dashboard"}/staff-requisition`;
const what = (r: Pick<StaffRequisition, "headcount" | "position" | "branch">) => `${r.headcount} × ${r.position} — ${r.branch}`;

async function notifyRequester(r: StaffRequisition, me: { id: string | null; name: string | null }, body: string, eventKey: string) {
  if (!r.requestedBy || r.requestedBy === me.id) return;
  try {
    await createNotification({ recipientId: r.requestedBy, senderId: me.id, senderName: me.name, body, linkTo: deptLink(r.department), eventKey });
  } catch (err) {
    console.warn("[staff requisition] notify failed:", err);
  }
}

// ---------- actions ----------
export interface NewStaffRequisition {
  department: StaffReqDepartment;
  position: string;
  branch: string;
  headcount: number;
  reason: "new" | "replacement";
  replacing?: string;
  neededBy?: string;
  priority: "normal" | "urgent";
  notes?: string;
}

export async function submitStaffRequisition(input: NewStaffRequisition, me: { id: string | null; name: string | null }): Promise<string> {
  const id = await rpc<string>("staff_requisition_submit", {
    p_department: input.department,
    p_position: input.position,
    p_branch: input.branch,
    p_headcount: input.headcount,
    p_reason: input.reason,
    p_replacing: input.replacing?.trim() || null,
    p_needed_by: input.neededBy || null,
    p_priority: input.priority,
    p_notes: input.notes?.trim() || null,
  });
  try {
    const { routedRecipientIds } = await import("@/lib/notify");
    const ids = await routedRecipientIds("staff_requisition_submitted", [me.id]);
    const urgent = input.priority === "urgent" ? "URGENT — " : "";
    const body = `📋 ${urgent}New staff requisition from ${me.name || "a manager"} (${staffReqDepartmentLabel(input.department)}): ${what(input)}. Review it on HR → Staff Requisitions.`;
    await Promise.allSettled(ids.map((recipientId) => createNotification({ recipientId, senderId: me.id, senderName: me.name, body, linkTo: hrLink, eventKey: "hr.staff_requisition_submitted" })));
  } catch (err) {
    console.warn("[staff requisition] HR notify failed:", err);
  }
  return id;
}

export async function decideStaffRequisition(r: StaffRequisition, approve: boolean, reason: string, me: { id: string | null; name: string | null }): Promise<void> {
  await rpc("staff_requisition_decide", { p_id: r.id, p_approve: approve, p_reason: approve ? null : reason });
  await notifyRequester(
    r,
    me,
    approve
      ? `✅ Your staff requisition (${what(r)}) was approved by ${me.name || "HR"} — HR is hiring.`
      : `❌ Your staff requisition (${what(r)}) was rejected by ${me.name || "HR"}. Reason: ${reason.trim()}`,
    "hr.staff_requisition_update"
  );
}

/** Saves the full list of hired names; the requester hears about the new ones. */
export async function setStaffRequisitionHires(r: StaffRequisition, names: string[], me: { id: string | null; name: string | null }): Promise<string[]> {
  const added = (await rpc<string[] | null>("staff_requisition_set_hires", { p_id: r.id, p_names: names })) ?? [];
  if (added.length > 0) {
    await notifyRequester(r, me, `🎉 Hired for your staff requisition (${what(r)}): ${added.join(", ")}.`, "hr.staff_requisition_update");
  }
  return added;
}

export async function markStaffRequisitionDone(r: StaffRequisition, me: { id: string | null; name: string | null }): Promise<void> {
  await rpc("staff_requisition_mark_done", { p_id: r.id });
  await notifyRequester(
    r,
    me,
    `✔️ Your staff requisition (${what(r)}) is done — hired: ${r.hires.map((h) => h.name).join(", ") || "see the request"}.`,
    "hr.staff_requisition_update"
  );
}

export async function cancelStaffRequisition(r: StaffRequisition, reason: string, me: { id: string | null; name: string | null }): Promise<void> {
  await rpc("staff_requisition_cancel", { p_id: r.id, p_reason: reason.trim() || null });
  await notifyRequester(r, me, `🚫 Your staff requisition (${what(r)}) was cancelled by ${me.name || "HR"}${reason.trim() ? `: ${reason.trim()}` : "."}`, "hr.staff_requisition_update");
}

export async function setStaffRequisitionHandler(r: StaffRequisition, profileId: string | null): Promise<void> {
  await rpc("staff_requisition_set_handler", { p_id: r.id, p_profile_id: profileId });
}
