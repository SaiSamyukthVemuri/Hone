-- ORDER: apply this BEFORE the application change ships
-- 0518 (HON-307): mark a sterile item (probe lot) as used up, and undo it.
--
-- A finished lot is not discarded stock (0182) and not expired: the box was
-- used. Today it keeps appearing in charting and in "Reselect this probe"
-- (HON-305). This adds the structured fact and who recorded it:
--
--   used_up_on                  NULL = not marked; a date = marked used up
--   used_up_by_practitioner_id  the practitioner who marked it (same studio)
--
-- The application treats a used-up lot as not current stock (isCurrentStock),
-- exactly like an expired or discarded one. Nothing is backfilled and no row
-- is changed: every existing lot reads as not used up. Past chart entries keep
-- their lot link and snapshot (session_blocks is not touched).
--
-- set_sterile_item_used_up is the attributed path: it records the acting
-- practitioner from the session and the studio's local date, and undo clears
-- both. Permissions follow the existing record-keeping roles: any active
-- member of the studio (the 0085 member update policy). The 0086 audit
-- trigger is column-generic, so marking and undoing are audited with no change
-- here. RLS is unchanged.
begin;
set local lock_timeout = '5s';

alter table public.record_keeping_sterile_items
  add column if not exists used_up_on date,
  add column if not exists used_up_by_practitioner_id uuid;

alter table public.record_keeping_sterile_items
  add constraint rk_sterile_items_used_up_by_same_studio_fk
  foreign key (used_up_by_practitioner_id, studio_id)
  references public.practitioners (id, studio_id)
  on delete restrict;

alter table public.record_keeping_sterile_items
  add constraint rk_sterile_items_used_up_by_requires_date
  check (used_up_by_practitioner_id is null or used_up_on is not null);

comment on column public.record_keeping_sterile_items.used_up_on is
  'Migration 0518 (HON-307). NULL = not marked used up; a date = the studio-local day a practitioner marked the lot used up. Removes it from current stock choices; history, lot trace and past chart links are kept.';

create or replace function public.set_sterile_item_used_up(
  p_studio_id uuid,
  p_item_id   uuid,
  p_used_up   boolean
)
returns table (result text, used_up_on date)
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  v_actor uuid;
  v_current date;
  v_today date;
begin
  if p_used_up is null then
    raise exception 'set_sterile_item_used_up: p_used_up is required' using errcode = '22004';
  end if;
  if not public.is_studio_member(p_studio_id) then
    return query select 'not_member'::text, null::date;
    return;
  end if;
  v_actor := public.session_actor_practitioner(p_studio_id);

  select i.used_up_on into v_current
    from public.record_keeping_sterile_items i
   where i.id = p_item_id and i.studio_id = p_studio_id
   for update;
  if not found then
    return query select 'not_found'::text, null::date;
    return;
  end if;

  if p_used_up then
    if v_current is not null then
      return query select 'unchanged'::text, v_current;
      return;
    end if;
    select (now() at time zone s.timezone)::date into v_today
      from public.studios s where s.id = p_studio_id;
    update public.record_keeping_sterile_items i
       set used_up_on = coalesce(v_today, current_date),
           used_up_by_practitioner_id = v_actor
     where i.id = p_item_id and i.studio_id = p_studio_id;
    return query select 'marked'::text, coalesce(v_today, current_date);
    return;
  end if;

  if v_current is null then
    return query select 'unchanged'::text, null::date;
    return;
  end if;
  update public.record_keeping_sterile_items i
     set used_up_on = null,
         used_up_by_practitioner_id = null
   where i.id = p_item_id and i.studio_id = p_studio_id;
  return query select 'undone'::text, null::date;
end;
$$;

-- Authenticated-only command (CLAUDE.md §5): revoke from every role that must
-- not call it, then grant the caller.
revoke execute on function public.set_sterile_item_used_up(uuid, uuid, boolean) from public;
revoke execute on function public.set_sterile_item_used_up(uuid, uuid, boolean) from anon;
revoke execute on function public.set_sterile_item_used_up(uuid, uuid, boolean) from service_role;
grant execute on function public.set_sterile_item_used_up(uuid, uuid, boolean) to authenticated;

commit;
