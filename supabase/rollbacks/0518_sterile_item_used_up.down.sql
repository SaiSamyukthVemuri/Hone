-- Rollback for 0518 (HON-307). Drops the one-writer trigger, the command, the constraints and the two
-- columns. Any used-up marks recorded after apply are lost (the audit trail in
-- record_keeping_audit_events keeps them). Chart entries are not touched.
begin;
set local lock_timeout = '5s';
drop trigger if exists rk_sterile_items_used_up_one_writer on public.record_keeping_sterile_items;
drop function if exists public.guard_sterile_item_used_up_writer();
drop function if exists public.set_sterile_item_used_up(uuid, uuid, boolean);
alter table public.record_keeping_sterile_items
  drop constraint if exists rk_sterile_items_used_up_by_requires_date,
  drop constraint if exists rk_sterile_items_used_up_by_same_studio_fk,
  drop column if exists used_up_by_practitioner_id,
  drop column if exists used_up_on;
commit;
