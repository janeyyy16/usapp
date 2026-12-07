-- =====================================================================
-- 0508 — Claims → Marcone Statement: the monthly customer statement.
--
-- Marcone's API has no statement / open-invoice lookup, so Claims uploads
-- the monthly "CUSTOMER STATEMENT" PDF on the page; the page reads it and
-- saves it here:
--   distributor_statements      one row per statement (account + month):
--                               credits to be applied (date, amount),
--                               balance due (date, amount), invoice total,
--                               aged summary.
--   distributor_statement_lines every line of it — Open Credits & Payments
--                               (section 'credit') and Open Invoices
--                               (section 'invoice'), as printed: date,
--                               document #, description (our PO # / RA #),
--                               due date, amount, remaining / open, balance due.
-- Uploading the same account + month again replaces that statement.
-- Amounts are as printed: credits negative.
--
-- Writes go through distributor_statement_save() (one transaction, so a
-- statement is never half-saved). Access: Claims, Accounting (Finance),
-- Admin, Super Admin — same as the OOW Monthly Report.
--
-- New tables and functions only — nothing else is changed, no data touched.
-- Safe to run again. Run once in the Supabase SQL Editor.
-- (0507 is held for the Truck Stock give-back fix.)
-- =====================================================================

create or replace function distributor_statements_can_access()
returns boolean language sql stable security definer set search_path = public as $$
  select is_claims() or is_finance() or is_admin() or is_company_superadmin() or is_superadmin();
$$;

create table if not exists distributor_statements (
  id                 uuid primary key default gen_random_uuid(),
  company_id         uuid not null references companies(id) on delete cascade,
  distributor        text not null default 'Marcone',
  account_no         text not null default '',
  statement_month    date not null,            -- 1st of the statement's month
  title              text not null default '', -- "November 2026 CUSTOMER STATEMENT"
  credits_apply_date date,                     -- "*To Be Applied on 12/15/2026"
  credits_total      numeric(12,2) not null default 0,  -- negative, as printed
  balance_due_date   date,
  balance_due        numeric(12,2) not null default 0,
  invoices_total     numeric(12,2) not null default 0,
  credit_count       integer not null default 0,
  invoice_count      integer not null default 0,
  aged_as_of         date,
  aged_30            numeric(12,2),
  aged_60            numeric(12,2),
  aged_90            numeric(12,2),
  aged_120           numeric(12,2),
  aged_120_plus      numeric(12,2),
  file_name          text,
  uploaded_by        uuid references profiles(id) on delete set null,
  uploaded_by_name   text,
  uploaded_at        timestamptz not null default now(),
  unique (company_id, distributor, account_no, statement_month)
);

create table if not exists distributor_statement_lines (
  id           uuid primary key default gen_random_uuid(),
  statement_id uuid not null references distributor_statements(id) on delete cascade,
  company_id   uuid not null references companies(id) on delete cascade,
  section      text not null check (section in ('credit', 'invoice')),
  line_no      integer not null,
  doc_date     date,
  document_no  text not null default '',
  description  text not null default '',
  due_date     date,
  amount       numeric(12,2) not null default 0,  -- Credit Amt. (negative) / Invoice Amt.
  open_amount  numeric(12,2) not null default 0,  -- Remaining Credit / Open
  balance_due  numeric(12,2) not null default 0
);

create index if not exists idx_distributor_statement_lines_statement on distributor_statement_lines(statement_id, section, line_no);
create index if not exists idx_distributor_statement_lines_document on distributor_statement_lines(company_id, document_no);

alter table distributor_statements enable row level security;
alter table distributor_statement_lines enable row level security;

drop policy if exists distributor_statements_select on distributor_statements;
create policy distributor_statements_select on distributor_statements
  for select using (company_id = auth_company_id() and distributor_statements_can_access());

-- Deleting a statement removes its lines (on delete cascade).
drop policy if exists distributor_statements_delete on distributor_statements;
create policy distributor_statements_delete on distributor_statements
  for delete using (company_id = auth_company_id() and distributor_statements_can_access());

drop policy if exists distributor_statement_lines_select on distributor_statement_lines;
create policy distributor_statement_lines_select on distributor_statement_lines
  for select using (company_id = auth_company_id() and distributor_statements_can_access());

-- Save (or replace) one statement with all its lines. p_statement: the
-- header fields by column name; p_lines: [{section, line_no, doc_date,
-- document_no, description, due_date, amount, open_amount, balance_due}].
-- Returns the statement id.
create or replace function distributor_statement_save(p_statement jsonb, p_lines jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := auth_company_id();
  v_id      uuid;
  v_name    text := (select coalesce(nullif(btrim(display_name), ''), email) from profiles where id = auth_profile_id());
  v_dist    text := coalesce(nullif(btrim(p_statement->>'distributor'), ''), 'Marcone');
  v_account text := coalesce(btrim(p_statement->>'account_no'), '');
  v_month   date := (p_statement->>'statement_month')::date;
begin
  if v_company is null or not distributor_statements_can_access() then
    raise exception 'Only Claims, Accounting and Admin can save statements.';
  end if;
  if v_month is null then
    raise exception 'The statement has no month.';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'The statement has no lines.';
  end if;

  delete from distributor_statements
   where company_id = v_company and distributor = v_dist and account_no = v_account
     and statement_month = date_trunc('month', v_month)::date;

  insert into distributor_statements (
    company_id, distributor, account_no, statement_month, title,
    credits_apply_date, credits_total, balance_due_date, balance_due, invoices_total,
    credit_count, invoice_count, aged_as_of, aged_30, aged_60, aged_90, aged_120, aged_120_plus,
    file_name, uploaded_by, uploaded_by_name, uploaded_at
  ) values (
    v_company, v_dist, v_account, date_trunc('month', v_month)::date, coalesce(p_statement->>'title', ''),
    (p_statement->>'credits_apply_date')::date, coalesce((p_statement->>'credits_total')::numeric, 0),
    (p_statement->>'balance_due_date')::date, coalesce((p_statement->>'balance_due')::numeric, 0),
    coalesce((p_statement->>'invoices_total')::numeric, 0),
    (select count(*) from jsonb_array_elements(p_lines) e where e->>'section' = 'credit'),
    (select count(*) from jsonb_array_elements(p_lines) e where e->>'section' = 'invoice'),
    (p_statement->>'aged_as_of')::date,
    (p_statement->>'aged_30')::numeric, (p_statement->>'aged_60')::numeric, (p_statement->>'aged_90')::numeric,
    (p_statement->>'aged_120')::numeric, (p_statement->>'aged_120_plus')::numeric,
    nullif(btrim(p_statement->>'file_name'), ''), auth_profile_id(), v_name, now()
  )
  returning id into v_id;

  insert into distributor_statement_lines (
    statement_id, company_id, section, line_no, doc_date, document_no, description, due_date, amount, open_amount, balance_due
  )
  select v_id, v_company, l.section, l.line_no, l.doc_date, coalesce(l.document_no, ''), coalesce(l.description, ''), l.due_date,
         coalesce(l.amount, 0), coalesce(l.open_amount, 0), coalesce(l.balance_due, 0)
    from jsonb_to_recordset(p_lines) as l(
      section text, line_no integer, doc_date date, document_no text, description text, due_date date,
      amount numeric, open_amount numeric, balance_due numeric
    );

  return v_id;
end;
$$;

revoke all on function distributor_statement_save(jsonb, jsonb) from public, anon;
grant execute on function distributor_statement_save(jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';
