-- =====================================================================
-- 0500 — A Shipped eBay order with no Listed listing takes the part off
--        Truck Stock by itself.
--
-- SUPERSEDED: Angelo's 0502 does the same (and puts the order on Truck
-- Stock → Sold). Both were run, so 0503 removes this one's trigger and
-- columns. Kept here only as the record of what ran.
--
-- Run AFTER 0477 / 0480 / 0481 / 0482 (uses ebay_part_key,
-- ebay_truck_stock_row and the ahs.ebay_status_sync switch).
--
-- Until now only a listing moved stock: a Shipped order dated 2026-11-25 or
-- later marks the matching Listed listing Sold, and that takes it off Truck
-- Stock (0477). A part sold on eBay that was never entered under Listings
-- changed nothing (the Add Order form said "a Shipped order won't change
-- Part Inventory") — e.g. 11101010010152 at Raleigh on 12/04, set to SOLD
-- by hand with its 1 unit still on the row.
--
-- Now, for a Shipped order dated 2026-11-25 or later:
--   * a Listed listing matches (same branch + part #, listed on or before
--     the order date) → as before: the listing is marked Sold and takes the
--     stock. Nothing here.
--   * no listing matches → the order's Qty comes off the Truck Stock row a
--     listing for that branch + part # would use (ebay_truck_stock_row: the
--     branch's row, or the part # with a description, or the part's one EBAY
--     row elsewhere), never below 0. What was taken and from which row is
--     kept on the order (stock_taken / stock_row_id). A row left at 0 that
--     was IN STOCK or EBAY becomes SOLD (automatic, like 0482).
--   * the order leaving Shipped (Cancelled / Pending / Returned / Refunded),
--     being deleted (incl. undoing an import), or its part # / branch /
--     date / Qty changing puts back exactly what it took — then a changed
--     Shipped order is looked at again. An automatic SOLD row given units
--     back goes to IN STOCK (or EBAY when its listings cover it), as 0482.
--   * editing an order's notes or earnings never moves stock.
-- Orders dated before 2026-11-25 never do this (the Truck Stock workbook
-- already reflects those sales). Every quantity change shows in the row's
-- History (0464) under the person who saved the order.
--
-- No existing order or Truck Stock row changes: the two new columns start
-- at 0 / empty, and only orders added or changed after this runs move stock.
-- Run once in the Supabase SQL Editor. Safe to rerun. ebay_orders is small
-- (one row per sale); the only lock on truck_stock is the foreign key's,
-- held for a moment — 5-second lock timeout, just run it again if it says
-- "lock timeout".
-- =====================================================================

set lock_timeout = '5s';

alter table ebay_orders add column if not exists stock_row_id uuid references truck_stock(id) on delete set null;
alter table ebay_orders add column if not exists stock_taken  integer not null default 0;
create index if not exists idx_ebay_orders_stock_row on ebay_orders(stock_row_id) where stock_row_id is not null;

create or replace function ebay_order_takes_stock()
returns trigger language plpgsql set search_path = public as $$
declare
  v_moved  boolean := false;
  v_check  boolean := true;
  v_row    uuid;
  v_have   integer;
  v_status text;
  v_take   integer;
begin
  if tg_op = 'DELETE' then
    if old.stock_taken > 0 and old.stock_row_id is not null then
      update truck_stock set quantity = quantity + old.stock_taken where id = old.stock_row_id;
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    -- Set only here, never from the app.
    new.stock_taken := 0;
    new.stock_row_id := null;
  else
    v_moved := ebay_part_key(new.part_no) is distinct from ebay_part_key(old.part_no)
            or chain_norm_branch(new.branch) is distinct from chain_norm_branch(old.branch);
    -- What was taken stays as recorded (the app never sends these)…
    new.stock_taken := old.stock_taken;
    new.stock_row_id := old.stock_row_id;
    -- …except the row link is let go when that Truck Stock row was deleted (the
    -- foreign key clears it; nothing to put back then).
    if old.stock_row_id is not null and not exists (select 1 from truck_stock where id = old.stock_row_id) then
      new.stock_row_id := null;
    end if;
    -- No longer the same sale: put back what it took.
    if old.stock_taken > 0
       and (new.status <> 'Shipped' or v_moved
            or new.order_date is distinct from old.order_date
            or new.quantity is distinct from old.quantity) then
      if new.stock_row_id is not null then
        update truck_stock set quantity = quantity + old.stock_taken where id = new.stock_row_id;
      end if;
      new.stock_taken := 0;
      new.stock_row_id := null;
    end if;
    -- Same moments the listing match (0477) looks again, plus a Qty change.
    v_check := old.status is distinct from 'Shipped' or v_moved
            or new.order_date is distinct from old.order_date
            or new.quantity is distinct from old.quantity;
  end if;

  if not (v_check
          and new.status = 'Shipped'
          and new.order_date >= date '2026-11-25'
          and ebay_part_key(new.part_no) is not null
          and new.stock_taken = 0) then
    return new;
  end if;

  -- A listing sells instead (0477's ebay_order_sells_listing, after this):
  -- one this order already sold (unless it's moving to another part / branch),
  -- or a Listed one at its branch for the part, listed on or before the order date.
  if tg_op = 'UPDATE' and not v_moved
     and exists (select 1 from ebay_listings where sold_order_id = new.id and status = 'Sold') then
    return new;
  end if;
  if exists (
    select 1 from ebay_listings l
    where l.company_id = new.company_id
      and l.status = 'Listed'
      and chain_norm_branch(l.branch) = chain_norm_branch(new.branch)
      and ebay_part_key(l.part_no) = ebay_part_key(new.part_no)
      and l.listed_date <= new.order_date
  ) then
    return new;
  end if;

  -- No listing: take the order's Qty off the row a listing would use.
  v_row := ebay_truck_stock_row(new.company_id, new.branch, new.part_no);
  if v_row is null then
    return new;
  end if;
  select quantity, status into v_have, v_status from truck_stock where id = v_row for update;
  v_take := least(greatest(coalesce(new.quantity, 1), 1), greatest(coalesce(v_have, 0), 0));
  if v_take <= 0 then
    return new;
  end if;
  -- Left at 0: IN STOCK / EBAY → SOLD, marked automatic (0482) so giving it back undoes it.
  perform set_config('ahs.ebay_status_sync', 'on', true);
  update truck_stock
     set quantity = quantity - v_take,
         status = case when v_have - v_take <= 0 and v_status in ('in_stock', 'ebay') then 'sold' else status end,
         status_auto_ebay = case when v_have - v_take <= 0 and v_status in ('in_stock', 'ebay') then true else status_auto_ebay end
   where id = v_row;
  perform set_config('ahs.ebay_status_sync', 'off', true);
  new.stock_taken := v_take;
  new.stock_row_id := v_row;
  return new;
end;
$$;

-- Fires after trg_ebay_orders_stamp (names fire in order), so company_id is set;
-- before the row is saved, so what it took is kept on it.
drop trigger if exists trg_ebay_orders_take_stock on ebay_orders;
create trigger trg_ebay_orders_take_stock
  before insert or update or delete on ebay_orders
  for each row execute function ebay_order_takes_stock();

reset lock_timeout;

notify pgrst, 'reload schema';
