-- =====================================================================
-- 0503 — Remove 0500's "eBay order takes stock" trigger (Angelo's 0502 does it).
--
-- 0500 (ebay_order_takes_stock) and Angelo's 0502 (ebay_shipped_order_takes_
-- truck_stock, his 0499) were both run, and both take a Shipped order's Qty
-- off Truck Stock when it has no Listed listing — so a new order would come
-- off twice. 0502 is the one kept: it also puts the order on Truck Stock →
-- Sold (and flags it there when nothing could be taken).
--
-- This drops 0500's trigger, function, index and its two ebay_orders columns
-- (stock_taken / stock_row_id). An order 0500 took stock for (none when this
-- was written) first gets it back, and its Sold line is redone, so every
-- order ends up taken off exactly once. No other order or Truck Stock row
-- changes. Run once in the Supabase SQL Editor. Safe to rerun. If it says
-- "lock timeout", just run it again.
-- =====================================================================

set lock_timeout = '5s';

drop trigger if exists trg_ebay_orders_take_stock on ebay_orders;

do $$
declare
  o record;
  n integer := 0;
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'ebay_orders' and column_name = 'stock_taken') then
    return;
  end if;
  for o in execute 'select id, stock_row_id, stock_taken from ebay_orders where stock_taken > 0' loop
    if o.stock_row_id is not null then
      update truck_stock set quantity = quantity + o.stock_taken where id = o.stock_row_id;
    end if;
    -- Redo its Sold line now that 0500's units are back (0502 takes them once).
    perform ebay_order_unsold(o.id);
    perform ebay_order_to_sold(o.id);
    n := n + 1;
  end loop;
  raise notice 'Orders 0500 had taken stock for (given back, redone by 0502): %', n;
end;
$$;

drop function if exists ebay_order_takes_stock();
drop index if exists idx_ebay_orders_stock_row;
alter table ebay_orders drop column if exists stock_row_id;
alter table ebay_orders drop column if exists stock_taken;

reset lock_timeout;

notify pgrst, 'reload schema';
