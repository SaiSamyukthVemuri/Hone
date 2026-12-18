-- Rollback for 0561 (HON-135 / HON-152). Drops the care-shortcut commands, the one-writer trigger function and the
-- three tables. Any shortcuts and recorded care actions are lost with them; take a data export first if any exist.
begin;
set local lock_timeout = '5s';
drop function if exists public.record_session_care_actions(uuid, uuid, uuid[], uuid[], text[], uuid[], uuid);
drop function if exists public.reorder_studio_care_shortcuts(uuid, uuid[]);
drop function if exists public.set_studio_care_shortcut_archived(uuid, timestamptz, boolean);
drop function if exists public.rename_studio_care_shortcut(uuid, timestamptz, text);
drop function if exists public.create_studio_care_shortcut(uuid, text);
drop table if exists public.session_care_action_requests;
drop table if exists public.session_care_actions;
drop table if exists public.studio_care_shortcuts;
drop function if exists public.guard_care_shortcut_writer();
commit;
