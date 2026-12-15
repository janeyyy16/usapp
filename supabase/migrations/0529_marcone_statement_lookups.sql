-- =====================================================================
-- 0529 — Marcone Statement: Marcone's own answers, saved for the
-- AHS ↔ Marcone cross-check.
--
-- The statement only prints one total per invoice, and an REA# shipping
-- charge / RA credit only names the RA #, so many lines have no branch.
-- "Check with Marcone" on the page asks Marcone's API (read-only) and
-- saves the answers here, so each RA / invoice is asked about once:
--
--   marcone_return_authorizations  one row per RA #: when it was entered,
--                                  its status, and the parts returned on
--                                  it — each with the ORIGINAL invoice #
--                                  it was bought on and its credit memo.
--   marcone_invoice_lookups        one row per invoice #: our PO # (ends in
--                                  the branch code), ship-to city / state,
--                                  delivery charge, sales tax, total, ship
--                                  method, warehouse, and its part lines.
--
-- The page then ties each REA# / RA credit to a branch from both sides
-- (AHS: the part with that RA #, the part on the original invoice, the
-- part with the credit memo; Marcone: the original invoice's PO #) and
-- flags any line where they don't agree.
--
-- Ship-to keeps only city and state (no name or street).
-- Writes go through marcone_lookups_save() only. Same access as the
-- statement itself (distributor_statements_can_access, 0508).
--
-- New tables and a function only — nothing else is changed, no data
-- touched. Safe to run again. Run once in the Supabase SQL Editor.
-- =====================================================================

create table if not exists marcone_return_authorizations (
  id            uuid primary key default gen_random_uuid(),
  company_id    uuid not null references companies(id) on delete cascade,
  ra_no         text not null,
  -- false: Marcone had no RA with this # when asked.
  found         boolean not null default true,
  entered_date  date,
  status        text,
  tracking_no   text,
  reference_no  text,
  -- [{invoice_no, line_no, make, part_no, description, returned, reason, price,
  --   credit_memo, credit_memo_date, approved, reject_reason}]
  items         jsonb not null default '[]'::jsonb,
  looked_up_at  timestamptz not null default now(),
  looked_up_by  uuid references profiles(id) on delete set null,
  unique (company_id, ra_no)
);

create table if not exists marcone_invoice_lookups (
  id              uuid primary key default gen_random_uuid(),
  company_id      uuid not null references companies(id) on delete cascade,
  invoice_no      text not null,
  -- false: Marcone had no order for this invoice # when asked.
  found           boolean not null default true,
  error           text,
  po_number       text,
  ship_to_city    text,
  ship_to_state   text,
  delivery_charge numeric(12,2),
  sales_tax       numeric(12,2),
  total_charge    numeric(12,2),
  shipping_method text,
  warehouse       text,
  order_date      date,
  invoice_date    date,
  status          text,
  -- [{part_no, description, ordered, shipped, returned, price, billed_price, status}]
  items           jsonb not null default '[]'::jsonb,
  looked_up_at    timestamptz not null default now(),
  looked_up_by    uuid references profiles(id) on delete set null,
  unique (company_id, invoice_no)
);

alter table marcone_return_authorizations enable row level security;
alter table marcone_invoice_lookups enable row level security;

drop policy if exists marcone_return_authorizations_select on marcone_return_authorizations;
create policy marcone_return_authorizations_select on marcone_return_authorizations
  for select using (company_id = auth_company_id() and distributor_statements_can_access());

drop policy if exists marcone_invoice_lookups_select on marcone_invoice_lookups;
create policy marcone_invoice_lookups_select on marcone_invoice_lookups
  for select using (company_id = auth_company_id() and distributor_statements_can_access());

-- Save Marcone's answers (insert or refresh). p_ras: [{ra_no, found,
-- entered_date, status, tracking_no, reference_no, items}]; p_invoices:
-- [{invoice_no, found, error, po_number, ship_to_city, ship_to_state,
-- delivery_charge, sales_tax, total_charge, shipping_method, warehouse,
-- order_date, invoice_date, status, items}]. A "not found" answer never
-- replaces one that was found. Returns {ras, invoices} saved.
create or replace function marcone_lookups_save(p_ras jsonb, p_invoices jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_company uuid := auth_company_id();
  v_me      uuid := auth_profile_id();
  v_ras     jsonb := coalesce(p_ras, '[]'::jsonb);
  v_inv     jsonb := coalesce(p_invoices, '[]'::jsonb);
  n_ras     integer := 0;
  n_inv     integer := 0;
begin
  if v_company is null or not distributor_statements_can_access() then
    raise exception 'Only Claims, Accounting and Admin can check statements with Marcone.';
  end if;
  if jsonb_typeof(v_ras) <> 'array' or jsonb_typeof(v_inv) <> 'array' then
    raise exception 'Expected lists of RAs and invoices.';
  end if;
  if jsonb_array_length(v_ras) + jsonb_array_length(v_inv) > 5000 then
    raise exception 'Too many at once (5,000 max).';
  end if;

  insert into marcone_return_authorizations (company_id, ra_no, found, entered_date, status, tracking_no, reference_no, items, looked_up_at, looked_up_by)
  select distinct on (btrim(r.ra_no))
         v_company, btrim(r.ra_no), coalesce(r.found, true), r.entered_date,
         nullif(btrim(r.status), ''), nullif(btrim(r.tracking_no), ''), nullif(btrim(r.reference_no), ''),
         case when jsonb_typeof(r.items) = 'array' then r.items else '[]'::jsonb end,
         now(), v_me
    from jsonb_to_recordset(v_ras) as r(ra_no text, found boolean, entered_date date, status text, tracking_no text, reference_no text, items jsonb)
   where nullif(btrim(r.ra_no), '') is not null
   order by btrim(r.ra_no), coalesce(r.found, true) desc
  on conflict (company_id, ra_no) do update set
         found = excluded.found, entered_date = excluded.entered_date, status = excluded.status,
         tracking_no = excluded.tracking_no, reference_no = excluded.reference_no, items = excluded.items,
         looked_up_at = excluded.looked_up_at, looked_up_by = excluded.looked_up_by
   where excluded.found or not marcone_return_authorizations.found;
  get diagnostics n_ras = row_count;

  insert into marcone_invoice_lookups (company_id, invoice_no, found, error, po_number, ship_to_city, ship_to_state,
                                       delivery_charge, sales_tax, total_charge, shipping_method, warehouse,
                                       order_date, invoice_date, status, items, looked_up_at, looked_up_by)
  select distinct on (btrim(i.invoice_no))
         v_company, btrim(i.invoice_no), coalesce(i.found, true), nullif(btrim(i.error), ''), nullif(btrim(i.po_number), ''),
         nullif(btrim(i.ship_to_city), ''), nullif(btrim(i.ship_to_state), ''),
         i.delivery_charge, i.sales_tax, i.total_charge, nullif(btrim(i.shipping_method), ''), nullif(btrim(i.warehouse), ''),
         i.order_date, i.invoice_date, nullif(btrim(i.status), ''),
         case when jsonb_typeof(i.items) = 'array' then i.items else '[]'::jsonb end,
         now(), v_me
    from jsonb_to_recordset(v_inv) as i(invoice_no text, found boolean, error text, po_number text, ship_to_city text, ship_to_state text,
                                        delivery_charge numeric, sales_tax numeric, total_charge numeric, shipping_method text, warehouse text,
                                        order_date date, invoice_date date, status text, items jsonb)
   where nullif(btrim(i.invoice_no), '') is not null
   order by btrim(i.invoice_no), coalesce(i.found, true) desc
  on conflict (company_id, invoice_no) do update set
         found = excluded.found, error = excluded.error, po_number = excluded.po_number,
         ship_to_city = excluded.ship_to_city, ship_to_state = excluded.ship_to_state,
         delivery_charge = excluded.delivery_charge, sales_tax = excluded.sales_tax, total_charge = excluded.total_charge,
         shipping_method = excluded.shipping_method, warehouse = excluded.warehouse,
         order_date = excluded.order_date, invoice_date = excluded.invoice_date, status = excluded.status, items = excluded.items,
         looked_up_at = excluded.looked_up_at, looked_up_by = excluded.looked_up_by
   where excluded.found or not marcone_invoice_lookups.found;
  get diagnostics n_inv = row_count;

  return jsonb_build_object('ras', n_ras, 'invoices', n_inv);
end;
$$;

revoke all on function marcone_lookups_save(jsonb, jsonb) from public, anon;
grant execute on function marcone_lookups_save(jsonb, jsonb) to authenticated;

notify pgrst, 'reload schema';
