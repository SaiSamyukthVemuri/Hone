-- Rollback of 0654: the command of 0413 again, which can claim more alerts than its limit. Loses no row.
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

  update public.studio_signup_alerts a
     set status = 'sending',
         attempt_id = gen_random_uuid(),
         first_attempted_at = coalesce(a.first_attempted_at, now()),
         last_attempted_at = now(),
         attempts = a.attempts + 1
   where a.studio_id in (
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
     and (a.status = 'pending'
          or (a.status = 'sending'
              and a.last_attempted_at < now() - interval '15 minutes'
              and a.first_attempted_at > now() - interval '23 hours'))
  returning a.studio_id, a.attempt_id, a.delivery_key;
$$;

commit;
