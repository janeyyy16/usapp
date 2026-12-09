-- =====================================================================
-- 0513 — Location Management: mark a branch inactive instead of deleting it.
--
-- A branch is no longer deleted from Location Management; it's marked
-- inactive (and can be marked active again). An inactive branch:
--   * keeps its tickets — open and completed — under its name, so
--     history and branch reports still count them;
--   * keeps its ZIP coverage: new tickets from its ZIPs still go to it
--     until someone moves those ZIPs to another branch (Coverage tab);
--   * is left out of the active-branch lists (Branch Daily Report, the
--     Hiring Report, "Add ZIP" on No-Coverage Tickets, ...), the same way
--     Dallas and Louisville already were (they were hard-coded as inactive).
--
-- Adds three columns to location_mgmt_locations:
--   is_active         true unless marked inactive
--   inactive_since    when it was marked inactive
--   inactive_by_name  who marked it inactive
-- and marks the existing Dallas and Louisville rows inactive, matching what
-- the app already does for them. Every other row stays active; no row is
-- deleted, no other table changes, and the usual Location Management
-- update rights apply (no policy changes).
--
-- Run once in the Supabase SQL Editor, after 0512. Safe to rerun.
-- =====================================================================

set lock_timeout = '5s';

alter table location_mgmt_locations add column if not exists is_active boolean not null default true;
alter table location_mgmt_locations add column if not exists inactive_since timestamptz;
alter table location_mgmt_locations add column if not exists inactive_by_name text;

update location_mgmt_locations
   set is_active = false,
       inactive_since = coalesce(inactive_since, now())
 where lower(regexp_replace(location, '[^A-Za-z0-9]', '', 'g')) in ('dallas', 'louisville')
   and is_active;
