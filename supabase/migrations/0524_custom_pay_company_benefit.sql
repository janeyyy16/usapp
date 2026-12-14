-- =====================================================================
-- 0524 — Company-benefit flag on technician custom pay lines.
--
-- A deduction line (Reimbursement type, negative amount) is "company-
-- benefit" when it's for tools, equipment, damage, shortages or chargebacks.
-- Under FLSA "free and clear" such a deduction can't take a workweek's pay
-- below the minimum wage; the Tech Activity Report and the payroll table
-- warn when it does. Unchecked = taxes, insurance, garnishments, 401(k),
-- loan / advance paybacks — not counted.
--
-- On by default (the safe side) for new and existing lines. Pre-tax
-- insurance lines are never counted, whatever the flag says. Ignored on
-- includable and positive lines.
--
-- Warning only — it changes no pay. Run once in the Supabase SQL Editor.
-- Safe to run again.
-- =====================================================================

alter table tech_custom_pay_items
  add column if not exists company_benefit boolean not null default true;

notify pgrst, 'reload schema';
