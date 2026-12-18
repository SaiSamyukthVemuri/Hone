-- 0559: the client Paused status (Sam, 18 Dec 2026: standard Active, Paused and Archived only, no custom groups).
-- ORDER: apply this BEFORE the application change ships. The app reads clients.paused_at.
--
-- Status is derived, never stored: archived_at set is Archived; otherwise paused_at set is Paused; otherwise Active.
-- Archive keeps its own columns and safeguards (0050, 0087, 0375). Archiving a paused client keeps paused_at, so
-- restoring it returns the client to Paused. Pausing writes through the existing clients update policy, exactly as
-- archive does, so no function, grant or policy is added.
begin;
set local lock_timeout = '5s';

alter table public.clients
  add column paused_at timestamptz,
  add column paused_by uuid;

alter table public.clients
  add constraint clients_paused_by_same_studio_fk
  foreign key (paused_by, studio_id)
  references public.practitioners (id, studio_id)
  on delete restrict;

alter table public.clients
  add constraint clients_paused_by_needs_paused_at
  check (paused_by is null or paused_at is not null);

commit;
