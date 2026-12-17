-- =====================================================================
-- 0533 — Job posting sites HR can add, besides Zip Recruiter and Indeed.
--
-- Recruitment Site (HR Dashboard) and the Add Candidate form's Job Posting
-- dropdown only knew Zip Recruiter and Indeed (0294's check constraint on
-- hr_job_postings.platform). HR can now add more sites (Facebook,
-- LinkedIn, Craigslist …): each gets its own tab on Recruitment Site and
-- its own group in the Job Posting dropdown.
--
--   * hr_job_posting_sites — one row per added site. `key` is what
--     hr_job_postings.platform stores for it (generated, never shown), so
--     renaming a site never breaks its postings.
--   * hr_job_postings.platform — Zip Recruiter / Indeed as before, or the key
--     of one of the company's own sites (checked by a trigger instead of the
--     old fixed list).
--   * A site that still has job postings can't be removed — remove or move
--     its postings on Recruitment Site first.
--
-- Same company-scoped access as hr_job_postings (0294). Nothing existing is
-- changed or deleted. Run once in the Supabase SQL Editor. Safe to run again.
-- =====================================================================

create table if not exists hr_job_posting_sites (
  id          uuid primary key default gen_random_uuid(),
  company_id  uuid not null references companies(id) on delete cascade,
  key         text not null default ('site_' || replace(gen_random_uuid()::text, '-', '')),
  label       text not null check (btrim(label) <> '' and length(label) <= 60),
  created_by  uuid references profiles(id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (company_id, key)
);
create unique index if not exists idx_hr_job_posting_sites_label on hr_job_posting_sites (company_id, lower(btrim(label)));

-- ---------- Stamp company / who added it; keep the label tidy ----------
create or replace function hr_job_posting_sites_stamp()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.company_id is null then
    new.company_id := auth_company_id();
  end if;
  if tg_op = 'INSERT' and new.created_by is null then
    new.created_by := auth_profile_id();
  end if;
  new.label := btrim(new.label);
  if lower(new.label) in ('zip recruiter', 'ziprecruiter', 'indeed', 'branch') then
    raise exception '% is already on the list.', new.label using errcode = 'P0001';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_hr_job_posting_sites_stamp on hr_job_posting_sites;
create trigger trg_hr_job_posting_sites_stamp before insert or update on hr_job_posting_sites
  for each row execute function hr_job_posting_sites_stamp();

-- ---------- A site with job postings can't be removed ----------
create or replace function hr_job_posting_sites_keep_used()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  n int;
begin
  select count(*) into n from hr_job_postings where company_id = old.company_id and platform = old.key;
  if n > 0 then
    raise exception '% still has % job posting%. Remove them on Recruitment Site first.', old.label, n, case when n = 1 then '' else 's' end
      using errcode = 'P0001';
  end if;
  return old;
end;
$$;
drop trigger if exists trg_hr_job_posting_sites_keep_used on hr_job_posting_sites;
create trigger trg_hr_job_posting_sites_keep_used before delete on hr_job_posting_sites
  for each row execute function hr_job_posting_sites_keep_used();

-- ---------- RLS: company-scoped, same as hr_job_postings (0294) ----------
alter table hr_job_posting_sites enable row level security;
alter table hr_job_posting_sites force row level security;

drop policy if exists hr_job_posting_sites_select on hr_job_posting_sites;
create policy hr_job_posting_sites_select on hr_job_posting_sites
  for select using (company_id = auth_company_id() or is_superadmin());
drop policy if exists hr_job_posting_sites_insert on hr_job_posting_sites;
create policy hr_job_posting_sites_insert on hr_job_posting_sites
  for insert with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists hr_job_posting_sites_update on hr_job_posting_sites;
create policy hr_job_posting_sites_update on hr_job_posting_sites
  for update using (company_id = auth_company_id() or is_superadmin())
              with check (company_id = auth_company_id() or is_superadmin());
drop policy if exists hr_job_posting_sites_delete on hr_job_posting_sites;
create policy hr_job_posting_sites_delete on hr_job_posting_sites
  for delete using (company_id = auth_company_id() or is_superadmin());

-- ---------- hr_job_postings.platform: Zip Recruiter / Indeed, or one of the company's sites ----------
alter table hr_job_postings drop constraint if exists hr_job_postings_platform_check;

create or replace function hr_job_postings_check_platform()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.platform in ('zip_recruiter', 'indeed') then
    return new;
  end if;
  if exists (
    select 1 from hr_job_posting_sites s
     where s.company_id = coalesce(new.company_id, auth_company_id())
       and s.key = new.platform
  ) then
    return new;
  end if;
  raise exception 'Unknown job posting site: %', new.platform using errcode = 'P0001';
end;
$$;
drop trigger if exists trg_hr_job_postings_check_platform on hr_job_postings;
create trigger trg_hr_job_postings_check_platform before insert or update of platform on hr_job_postings
  for each row execute function hr_job_postings_check_platform();

notify pgrst, 'reload schema';
