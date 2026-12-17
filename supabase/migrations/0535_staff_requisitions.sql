-- =====================================================================
-- 0535 — Staff Requisitions.
--
-- A department asks HR for people ("Asheville needs 1 Technician"); HR
-- approves or rejects, hires, types in who was hired, then marks it Done.
--
--   * Filed from each department's module (CSR, Logistics, Accounting,
--     Claims, Branch/Technician, Triage, BizOps) by its managers / team
--     leads, or Admin / Super Admin / IT. HR can't file (they do the hiring)
--     unless they also hold one of those roles. The generic Manager /
--     Senior Manager roles can't file (no department).
--   * Seen by: everyone in that department, whoever filed it, HR and
--     Admin / Super Admin / IT.
--   * Worked by HR (HR, HR Manager) and Admin / Super Admin / IT on the HR
--     Dashboard's Staff Requisitions tab: Approve (adds the openings to
--     Staff Needed for that position + branch — Hiring's hire counter then
--     brings it down as before), Reject (reason required), hired names
--     typed in one per opening, Mark Done (at least one name). Cancelling
--     an approved request takes its still-unfilled openings back off Staff
--     Needed. Whoever filed it can withdraw it while it's still waiting.
--   * Every step is kept in the request's history (who, what, when).
--
-- All changes go through the functions below (no direct writes). Nothing
-- existing is changed. Run once in the Supabase SQL Editor. Safe to run again.
-- =====================================================================

create table if not exists staff_requisitions (
  id                  uuid primary key default gen_random_uuid(),
  company_id          uuid not null references companies(id) on delete cascade,
  department          text not null check (department in ('csr', 'logistics', 'accounting', 'claims', 'branch_technician', 'triage', 'bizops')),
  -- Role display name ("Technician"), the same text Hiring / Staff Needed use.
  position            text not null check (btrim(position) <> '' and length(position) <= 80),
  branch              text not null check (btrim(branch) <> '' and length(branch) <= 80),
  headcount           integer not null check (headcount between 1 and 50),
  reason              text not null default 'new' check (reason in ('new', 'replacement')),
  replacing           text check (replacing is null or length(replacing) <= 200),
  needed_by           date,
  priority            text not null default 'normal' check (priority in ('normal', 'urgent')),
  notes               text check (notes is null or length(notes) <= 2000),
  status              text not null default 'submitted' check (status in ('submitted', 'approved', 'rejected', 'done', 'cancelled')),
  requested_by        uuid references profiles(id) on delete set null,
  requested_by_name   text,
  decided_by_name     text,
  decided_at          timestamptz,
  reject_reason       text,
  handled_by          uuid references profiles(id) on delete set null,
  handled_by_name     text,
  -- Who was hired, typed in by HR: [{ "name", "added_by", "added_at" }]
  hires               jsonb not null default '[]'::jsonb,
  -- Openings this request added to Staff Needed when approved (taken back off if cancelled).
  staff_needed_added  integer not null default 0,
  done_by_name        text,
  done_at             timestamptz,
  -- [{ "at", "by", "action", "detail" }]
  history             jsonb not null default '[]'::jsonb,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
create index if not exists idx_staff_requisitions_company_status on staff_requisitions (company_id, status);
create index if not exists idx_staff_requisitions_company_dept on staff_requisitions (company_id, department);

-- ---------- Who is who ----------
-- Department of a role code (roleLabels.ts ROLE_DEPARTMENT_BREAKDOWN; Logistics = Parts).
create or replace function staff_req_role_department(p_role text)
returns text language sql immutable as $$
  select case upper(btrim(coalesce(p_role, '')))
    when 'CSR' then 'csr' when 'CSR_AGENT' then 'csr' when 'CSR_MANAGER' then 'csr' when 'CSR_TEAM_LEADER' then 'csr'
    when 'EBAY' then 'logistics' when 'PARTS' then 'logistics' when 'PARTS_MANAGER' then 'logistics'
    when 'PARTS_ORDER' then 'logistics' when 'PARTS_TEAM_LEADER' then 'logistics'
    when 'ACCOUNTING_MANAGER' then 'accounting' when 'FINANCE' then 'accounting'
    when 'CLAIMS' then 'claims' when 'CLAIMS_MANAGER' then 'claims' when 'CLAIMS_TEAM_LEADER' then 'claims'
    when 'BRANCH_MANAGER' then 'branch_technician' when 'SENIOR_BRANCH_MANAGER' then 'branch_technician'
    when 'TECHNICAL_ASSISTANT_DIRECTOR' then 'branch_technician' when 'TECHNICAL_DIRECTOR' then 'branch_technician'
    when 'TECHNICIAN' then 'branch_technician' when 'TECHNICIAN_MANAGER' then 'branch_technician'
    when 'TRIAGE_MANAGER' then 'triage' when 'TRIAGE_USER' then 'triage'
    when 'BIZOPS_ASSOCIATE' then 'bizops' when 'BIZOPS_MANAGER' then 'bizops'
    when 'BIZOPS_SENIOR_MANAGER' then 'bizops' when 'BIZOPS_TEAM_LEADER' then 'bizops'
    else null end;
$$;

-- Managers / team leads who may file for a department.
create or replace function staff_req_is_filer_role(p_role text, p_department text)
returns boolean language sql immutable as $$
  select case p_department
    when 'csr' then upper(btrim(coalesce(p_role, ''))) in ('CSR_TEAM_LEADER', 'CSR_MANAGER')
    when 'logistics' then upper(btrim(coalesce(p_role, ''))) in ('PARTS_TEAM_LEADER', 'PARTS_MANAGER')
    when 'accounting' then upper(btrim(coalesce(p_role, ''))) in ('ACCOUNTING_MANAGER')
    when 'claims' then upper(btrim(coalesce(p_role, ''))) in ('CLAIMS_TEAM_LEADER', 'CLAIMS_MANAGER')
    when 'branch_technician' then upper(btrim(coalesce(p_role, ''))) in ('TECHNICIAN_MANAGER', 'BRANCH_MANAGER', 'SENIOR_BRANCH_MANAGER', 'TECHNICAL_ASSISTANT_DIRECTOR', 'TECHNICAL_DIRECTOR')
    when 'triage' then upper(btrim(coalesce(p_role, ''))) in ('TRIAGE_MANAGER')
    when 'bizops' then upper(btrim(coalesce(p_role, ''))) in ('BIZOPS_TEAM_LEADER', 'BIZOPS_MANAGER', 'BIZOPS_SENIOR_MANAGER')
    else false end;
$$;

-- The caller's roles (main + extra).
create or replace function staff_req_my_roles()
returns text[] language sql stable security definer set search_path = public as $$
  select coalesce(array_remove(array[p.role] || coalesce(p.extra_roles, '{}'::text[]), null), '{}'::text[])
    from profiles p where p.id = auth_profile_id();
$$;

create or replace function staff_req_is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select is_admin() or is_company_superadmin() or is_superadmin();
$$;

-- HR (HR, HR Manager) or Admin / Super Admin / IT work the requests.
create or replace function staff_req_can_work()
returns boolean language sql stable security definer set search_path = public as $$
  select is_hr() or staff_req_is_admin();
$$;

create or replace function staff_req_can_file(p_department text)
returns boolean language sql stable security definer set search_path = public as $$
  select staff_req_is_admin()
      or exists (select 1 from unnest(coalesce(staff_req_my_roles(), '{}'::text[])) r where staff_req_is_filer_role(r, p_department));
$$;

create or replace function staff_req_in_department(p_department text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from unnest(coalesce(staff_req_my_roles(), '{}'::text[])) r where staff_req_role_department(r) = p_department);
$$;

-- ---------- Read access (no direct writes) ----------
alter table staff_requisitions enable row level security;
alter table staff_requisitions force row level security;
drop policy if exists staff_requisitions_select on staff_requisitions;
create policy staff_requisitions_select on staff_requisitions for select using (
  company_id = auth_company_id()
  and (staff_req_can_work() or requested_by = auth_profile_id() or staff_req_in_department(department))
);
revoke insert, update, delete on staff_requisitions from anon, authenticated;

-- ---------- Helpers for the actions ----------
create or replace function staff_req_my_name()
returns text language sql stable security definer set search_path = public as $$
  select coalesce(nullif(btrim(display_name), ''), email, 'Someone') from profiles where id = auth_profile_id();
$$;

create or replace function staff_req_step(p_action text, p_detail text default null)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('at', now(), 'by', staff_req_my_name(), 'action', p_action, 'detail', nullif(btrim(coalesce(p_detail, '')), ''))));
$$;

-- The caller's own-company request, locked for the change.
create or replace function staff_req_get(p_id uuid)
returns staff_requisitions language plpgsql security definer set search_path = public as $$
declare r staff_requisitions;
begin
  select * into r from staff_requisitions where id = p_id and company_id = auth_company_id() for update;
  if not found then raise exception 'Request not found.' using errcode = 'P0001'; end if;
  return r;
end;
$$;

-- ---------- File a request ----------
create or replace function staff_requisition_submit(
  p_department text, p_position text, p_branch text, p_headcount integer,
  p_reason text default 'new', p_replacing text default null, p_needed_by date default null,
  p_priority text default 'normal', p_notes text default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if auth_profile_id() is null then raise exception 'Sign in first.' using errcode = 'P0001'; end if;
  if not staff_req_can_file(p_department) then
    raise exception 'Only this department''s managers / team leads (or Admin) can file a staff requisition.' using errcode = 'P0001';
  end if;
  if coalesce(p_reason, 'new') = 'replacement' and nullif(btrim(coalesce(p_replacing, '')), '') is null then
    raise exception 'Say who is being replaced.' using errcode = 'P0001';
  end if;
  insert into staff_requisitions (company_id, department, position, branch, headcount, reason, replacing, needed_by, priority, notes,
                                  requested_by, requested_by_name, history)
  values (auth_company_id(), p_department, btrim(p_position), btrim(p_branch), p_headcount, coalesce(p_reason, 'new'),
          nullif(btrim(coalesce(p_replacing, '')), ''), p_needed_by, coalesce(p_priority, 'normal'), nullif(btrim(coalesce(p_notes, '')), ''),
          auth_profile_id(), staff_req_my_name(), staff_req_step('Submitted', p_headcount || ' × ' || btrim(p_position) || ' — ' || btrim(p_branch)))
  returning id into v_id;
  return v_id;
end;
$$;

-- ---------- HR: approve / reject ----------
create or replace function staff_requisition_decide(p_id uuid, p_approve boolean, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r staff_requisitions;
begin
  if not staff_req_can_work() then raise exception 'Only HR can approve or reject a staff requisition.' using errcode = 'P0001'; end if;
  r := staff_req_get(p_id);
  if r.status <> 'submitted' then raise exception 'This request was already %.', r.status using errcode = 'P0001'; end if;
  if p_approve then
    insert into hr_staffing_targets (company_id, position, branch, staff_needed)
    values (r.company_id, r.position, r.branch, r.headcount)
    on conflict (company_id, position, branch) do update set staff_needed = hr_staffing_targets.staff_needed + excluded.staff_needed;
    update staff_requisitions
       set status = 'approved', decided_by_name = staff_req_my_name(), decided_at = now(), staff_needed_added = r.headcount,
           history = history || staff_req_step('Approved', '+' || r.headcount || ' to Staff Needed (' || r.position || ' — ' || r.branch || ')'),
           updated_at = now()
     where id = r.id;
  else
    if nullif(btrim(coalesce(p_reason, '')), '') is null then raise exception 'Give the reason for rejecting.' using errcode = 'P0001'; end if;
    update staff_requisitions
       set status = 'rejected', decided_by_name = staff_req_my_name(), decided_at = now(), reject_reason = btrim(p_reason),
           history = history || staff_req_step('Rejected', btrim(p_reason)), updated_at = now()
     where id = r.id;
  end if;
end;
$$;

-- ---------- HR: who is handling it ----------
create or replace function staff_requisition_set_handler(p_id uuid, p_profile_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r staff_requisitions; v_name text;
begin
  if not staff_req_can_work() then raise exception 'Only HR can assign a staff requisition.' using errcode = 'P0001'; end if;
  r := staff_req_get(p_id);
  if p_profile_id is not null then
    select coalesce(nullif(btrim(display_name), ''), email) into v_name from profiles where id = p_profile_id and company_id = r.company_id;
    if v_name is null then raise exception 'That person isn''t in this company.' using errcode = 'P0001'; end if;
  end if;
  update staff_requisitions
     set handled_by = p_profile_id, handled_by_name = v_name,
         history = history || staff_req_step(case when p_profile_id is null then 'Unassigned' else 'Assigned' end, v_name), updated_at = now()
   where id = r.id;
end;
$$;

-- ---------- HR: the hired names (one per opening) ----------
-- Replaces the list; returns the names that are new, for the requester's notification.
create or replace function staff_requisition_set_hires(p_id uuid, p_names text[])
returns text[] language plpgsql security definer set search_path = public as $$
declare
  r staff_requisitions;
  v_names text[];
  v_old text[];
  v_new text[];
  v_removed text[];
  v_hires jsonb := '[]'::jsonb;
  n text;
begin
  if not staff_req_can_work() then raise exception 'Only HR can enter who was hired.' using errcode = 'P0001'; end if;
  r := staff_req_get(p_id);
  if r.status not in ('approved', 'done') then raise exception 'Approve the request first.' using errcode = 'P0001'; end if;
  -- Trimmed, blanks dropped, duplicates once — in the order HR typed them.
  select coalesce(array_agg(s.name order by s.pos), '{}') into v_names
    from (select btrim(t.x) as name, min(t.o) as pos
            from unnest(coalesce(p_names, '{}')) with ordinality as t(x, o)
           where btrim(t.x) <> ''
           group by btrim(t.x)) s;
  if cardinality(v_names) > r.headcount then
    raise exception 'This request is for % opening%; enter at most that many names.', r.headcount, case when r.headcount = 1 then '' else 's' end using errcode = 'P0001';
  end if;
  if r.status = 'done' and cardinality(v_names) = 0 then raise exception 'A done request keeps at least one name.' using errcode = 'P0001'; end if;
  select coalesce(array_agg(h->>'name'), '{}') into v_old from jsonb_array_elements(r.hires) h;
  -- Keep who / when for names already there, stamp the new ones.
  foreach n in array v_names loop
    v_hires := v_hires || coalesce(
      (select jsonb_build_array(h) from jsonb_array_elements(r.hires) h where h->>'name' = n limit 1),
      jsonb_build_array(jsonb_build_object('name', n, 'added_by', staff_req_my_name(), 'added_at', now()))
    );
  end loop;
  select coalesce(array_agg(x), '{}') into v_new from unnest(v_names) x where not (x = any(v_old));
  select coalesce(array_agg(x), '{}') into v_removed from unnest(v_old) x where not (x = any(v_names));
  update staff_requisitions
     set hires = v_hires,
         history = history
           || case when cardinality(v_new) > 0 then staff_req_step('Hired', array_to_string(v_new, ', ')) else '[]'::jsonb end
           || case when cardinality(v_removed) > 0 then staff_req_step('Name removed', array_to_string(v_removed, ', ')) else '[]'::jsonb end,
         updated_at = now()
   where id = r.id;
  return v_new;
end;
$$;

-- ---------- HR: done ----------
create or replace function staff_requisition_mark_done(p_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare r staff_requisitions;
begin
  if not staff_req_can_work() then raise exception 'Only HR can mark a staff requisition done.' using errcode = 'P0001'; end if;
  r := staff_req_get(p_id);
  if r.status <> 'approved' then raise exception 'Only an approved request can be marked done.' using errcode = 'P0001'; end if;
  if jsonb_array_length(r.hires) = 0 then raise exception 'Enter who was hired first.' using errcode = 'P0001'; end if;
  update staff_requisitions
     set status = 'done', done_by_name = staff_req_my_name(), done_at = now(),
         history = history || staff_req_step('Done', jsonb_array_length(r.hires) || ' of ' || r.headcount || ' filled'), updated_at = now()
   where id = r.id;
end;
$$;

-- ---------- Cancel: the requester while it's waiting, HR while waiting or approved ----------
create or replace function staff_requisition_cancel(p_id uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare r staff_requisitions; v_back integer := 0;
begin
  r := staff_req_get(p_id);
  if staff_req_can_work() then
    if r.status not in ('submitted', 'approved') then raise exception 'This request is already %.', r.status using errcode = 'P0001'; end if;
  elsif r.requested_by = auth_profile_id() then
    if r.status <> 'submitted' then raise exception 'Only a request still waiting for HR can be withdrawn — ask HR to cancel it.' using errcode = 'P0001'; end if;
  else
    raise exception 'Only HR or whoever filed it can cancel this request.' using errcode = 'P0001';
  end if;
  if r.status = 'approved' then
    v_back := greatest(r.staff_needed_added - jsonb_array_length(r.hires), 0);
    if v_back > 0 then
      update hr_staffing_targets set staff_needed = greatest(staff_needed - v_back, 0)
       where company_id = r.company_id and position = r.position and branch = r.branch;
    end if;
  end if;
  update staff_requisitions
     set status = 'cancelled', staff_needed_added = staff_needed_added - v_back,
         history = history || staff_req_step('Cancelled', concat_ws(' — ', nullif(btrim(coalesce(p_reason, '')), ''),
                                                          case when v_back > 0 then '−' || v_back || ' from Staff Needed' end)),
         updated_at = now()
   where id = r.id;
end;
$$;

-- ---------- Who may call what ----------
revoke all on function staff_requisition_submit(text, text, text, integer, text, text, date, text, text) from public, anon;
revoke all on function staff_requisition_decide(uuid, boolean, text) from public, anon;
revoke all on function staff_requisition_set_handler(uuid, uuid) from public, anon;
revoke all on function staff_requisition_set_hires(uuid, text[]) from public, anon;
revoke all on function staff_requisition_mark_done(uuid) from public, anon;
revoke all on function staff_requisition_cancel(uuid, text) from public, anon;
revoke all on function staff_req_get(uuid) from public, anon, authenticated;
grant execute on function staff_requisition_submit(text, text, text, integer, text, text, date, text, text) to authenticated;
grant execute on function staff_requisition_decide(uuid, boolean, text) to authenticated;
grant execute on function staff_requisition_set_handler(uuid, uuid) to authenticated;
grant execute on function staff_requisition_set_hires(uuid, text[]) to authenticated;
grant execute on function staff_requisition_mark_done(uuid) to authenticated;
grant execute on function staff_requisition_cancel(uuid, text) to authenticated;

notify pgrst, 'reload schema';
