-- =====================================================================
-- 0536_custom_form_company_signs_first.sql
-- Custom Forms: "Company signs first" (2026-12-18). HR starts a copy of a
-- two-party form for one person (e.g. an Offer of Employment for a
-- candidate) BEFORE that person fills anything in: the company signer
-- (e.g. Justin Lee) signs first from the usual /complete-form/<id> link,
-- then the person signs their own part from a no-login link
-- /sign-form/<id>?t=<person_token>, and only then is it complete.
--
--   company_first     — the submission was started by the company, not by
--                       the person submitting the form.
--   person_token      — secret for the person's no-login link (null when
--                       the person has nothing to sign on this form, e.g. a
--                       company-only letter: it's complete once the company
--                       has signed).
--   person_signed_at  — when the person signed their part from that link.
--
-- The person's link is served only by the custom-forms server bridge
-- (service role, token checked, company part must be signed first) — no
-- RLS change: HR keeps reading/writing these rows under the existing
-- company-scoped policies. Adds columns only; no existing row changes.
-- Run once in the Supabase SQL Editor.
-- =====================================================================

alter table hr_custom_form_submissions add column if not exists company_first boolean not null default false;
alter table hr_custom_form_submissions add column if not exists person_token text;
alter table hr_custom_form_submissions add column if not exists person_signed_at timestamptz;

create unique index if not exists hr_custom_form_submissions_person_token_key
  on hr_custom_form_submissions (person_token)
  where person_token is not null;
