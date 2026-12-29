-- ORDER: apply this BEFORE the application change ships
-- It is independent of every other pending file, and an older or a newer application works with it.
-- 0654: the recovery sweep of operator alerts for new studios (0413) keeps to its limit. The rows were chosen in a subselect with
-- "limit ... for update skip locked" inside the update. PostgreSQL may run such a subselect again for each row of the update, and
-- each time it skips the rows this command has just claimed and gives the next ones, so a run could claim every owed alert.
-- Seen with a limit of 2 and 3 owed: 3 claimed. The choice now stands in a materialized list, which is read once.
-- Everything else in the command is the one of 0413: the same rows, order, states and answer. No saved row changes.
-- Rights stay as they are, because the command is replaced and not made new; they are said again here all the same.
-- Rollback: supabase/rollbacks/0654_signup_alert_claim_limit.down.sql puts the command of 0413 back.
-- Proved in tests/db/studio-signup-alerts.db.test.ts.
begin;
set local lock_timeout = '5s';

create or replace function public.claim_due_signup_alerts(p_limit integer, p_studio_ids uuid[] default null)
returns table (studio_id uuid, attempt_id uuid, delivery_key uuid)
language sql security definer
set search_path = pg_catalog, pg_temp
as $$
  -- Past the provider's key window: a stale claim may have been accepted under a key the provider no longer remembers.
  update public.studio_signup_alerts a
     set status = 'unconfirmed'
   where a.status = 'sending'
     and a.last_attempted_at < now() - interval '15 minutes'
     and a.first_attempted_at <= now() - interval '23 hours';

  with due as materialized (
    select s.studio_id
      from public.studio_signup_alerts s
     where (s.status = 'pending'
            or (s.status = 'sending'
                and s.last_attempted_at < now() - interval '15 minutes'
                and s.first_attempted_at > now() - interval '23 hours'))
       and (p_studio_ids is null or s.studio_id = any(p_studio_ids))
       and exists (
         select 1 from public.practitioners p
          where p.studio_id = s.studio_id
            and p.role = 'owner'
            and p.active
            and p.user_id is not null)
     order by s.activated_at, s.studio_id
     limit greatest(1, least(coalesce(p_limit, 1), 50))
     for update skip locked)
  update public.studio_signup_alerts a
     set status = 'sending',
         attempt_id = gen_random_uuid(),
         first_attempted_at = coalesce(a.first_attempted_at, now()),
         last_attempted_at = now(),
         attempts = a.attempts + 1
    from due
   where a.studio_id = due.studio_id
     and (a.status = 'pending'
          or (a.status = 'sending'
              and a.last_attempted_at < now() - interval '15 minutes'
              and a.first_attempted_at > now() - interval '23 hours'))
  returning a.studio_id, a.attempt_id, a.delivery_key;
$$;

revoke execute on function public.claim_due_signup_alerts(integer, uuid[]) from public, anon, authenticated;
grant execute on function public.claim_due_signup_alerts(integer, uuid[]) to service_role;

commit;
