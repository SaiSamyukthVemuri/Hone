-- ORDER: apply this BEFORE the application change ships
-- Separate GA rollout after the 15-stage follow-up. Requires the reviewed V6 schema.
-- Existing studio backfill is a separate, mode-bound operation. Explicit false remains valid.
begin;
set local lock_timeout = '5s';
lock table public.studios in access exclusive mode;
do $$
begin
  if (select pg_get_expr(d.adbin, d.adrelid)
      from pg_attribute a join pg_attrdef d on (d.adrelid,d.adnum)=(a.attrelid,a.attnum)
      where a.attrelid='public.studios'::regclass and a.attname='booking_steps_v6_enabled'
        and a.atttypid='boolean'::regtype and a.attnotnull) is distinct from 'false'
     or (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.booking_card_requirement_met(uuid,uuid,uuid)')
         and prosecdef and prorettype = 'boolean'::regtype) is distinct from '333c319b57357510c5bda2869ce195ed'
     or (select md5(prosrc) from pg_proc where oid = to_regprocedure('public.booking_card_eligible(public.studios,text)')
         and prosecdef and prorettype = 'boolean'::regtype) is distinct from '1f38a72d0f3a6aaae84cf4161690092c'
     or exists (select from public.studios where booking_all_card_mode is not null) then
    raise exception 'Unexpected Portal rollout predecessor';
  end if;
end $$;
alter table public.studios alter column booking_steps_v6_enabled set default true;
commit;
