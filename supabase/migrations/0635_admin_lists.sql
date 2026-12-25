-- ORDER: apply this BEFORE the application change ships
-- 0635: what Admin still has to read. It adds three read commands, no table, and changes nothing that exists.
-- 1. hone_support_overview: support access over all studios, by group, 20 at a time. Until now Admin could only ask per studio.
--    The same facts as hone_support_history (0606), with the studio's name. Opening a part still goes only through open_support_part.
-- 2. hone_texting_records: each studio's newest texting number (status, country and number, as its owner sees them) and every
--    request for the shared number with its answer. No claim, no provider id, no client and no message.
-- 3. hone_studio_card_volume: how much clients paid studios by card through Hone in a period, per currency, before refunds.
--    Only totals: no studio, client, visit or payment is named. This money belongs to the studios and is never Hone revenue.
-- All are for the server only; the app checks the platform administrator before it calls them. None writes.
-- Needs 0606, 0576 and 0073. Rollback: supabase/rollbacks/0635_admin_lists.down.sql.
-- Proved in tests/db/admin-lists-0635.db.test.ts.
begin;
set local lock_timeout = '5s';

-- What this file expects to find. With anything else it stops before it changes something.
do $$
declare f record;
begin
  for f in select * from (values
    ('public.hone_support_state(public.hone_support_sessions)', 'bf61768cb5d8a8d443532e70b077d586')) v(name, body) loop
    if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure(f.name)) is distinct from f.body then
      raise exception '0635: % is not the text this file expects to find', f.name using errcode = '23514';
    end if;
  end loop;
  for f in select n.tbl || '.' || c.col as name from (values
    ('hone_support_sessions', '{answer,answer_by,answered_at,answered_by,answered_by_email,asked_at,ends_at,id,minutes,operator_email,parts,reason,stopped_at,stopped_by,stopped_by_email,stopped_side,studio_id}'),
    ('hone_support_views', '{id,part,session_id,viewed_at}'),
    ('payment_charge_attempts', '{amount_cents,created_at,currency,id,session_id,status,stripe_livemode,studio_id}'),
    ('studio_sms_senders', '{country,created_at,id,phone_number,released_at,status,studio_id}'),
    ('studio_sms_shared_number_requests', '{decided_at,decline_reason,id,requested_at,status,studio_id}'),
    ('studios', '{created_at,id,name,timezone}')) n(tbl, cols), unnest(n.cols::text[]) c(col)
    where not exists (select 1 from pg_catalog.pg_attribute a where a.attrelid = to_regclass('public.' || n.tbl) and a.attname = c.col and a.attnum > 0 and not a.attisdropped) loop
    raise exception '0635: % is missing', f.name using errcode = '23514';
  end loop;
end $$;

create function public.hone_support_overview(p_group text, p_page integer) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  answer jsonb;
begin
  if p_group is null or p_group not in ('open', 'waiting', 'ended', 'stopped', 'not_allowed') then
    raise exception using errcode = '22023', message = 'not_a_group';
  end if;
  with known as (
    select x.id, case public.hone_support_state(x) when 'refused' then 'not_allowed' when 'withdrawn' then 'not_allowed' when 'unanswered' then 'not_allowed'
      else public.hone_support_state(x) end as grp from public.hone_support_sessions x
  ), shown as (
    select s.* from public.hone_support_sessions s join known k on k.id = s.id where k.grp = p_group
     order by s.asked_at desc, s.id limit 20 offset 20 * (least(greatest(coalesce(p_page, 1), 1), 10000) - 1)
  )
  select jsonb_build_object(
    'counts', (select coalesce(jsonb_object_agg(c.grp, c.n), '{}'::jsonb) from (select k.grp, count(*) as n from known k group by k.grp) c),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object(
        'studio_id', s.studio_id, 'studio', t.name, 'timezone', t.timezone,
        'id', s.id, 'operator', s.operator_email, 'reason', s.reason, 'parts', to_jsonb(s.parts), 'minutes', s.minutes,
        'state', public.hone_support_state(s), 'asked_at', s.asked_at, 'answer_by', s.answer_by, 'answered_at', s.answered_at,
        'answered_by', s.answered_by_email, 'ends_at', s.ends_at, 'stopped_at', s.stopped_at, 'stopped_side', s.stopped_side,
        'stopped_by', s.stopped_by_email,
        'views', (select coalesce(jsonb_agg(jsonb_build_object('part', w.part, 'at', w.viewed_at) order by w.viewed_at, w.id), '[]'::jsonb)
          from public.hone_support_views w where w.session_id = s.id)) order by s.asked_at desc, s.id), '[]'::jsonb)
      from public.hone_support_sessions s join shown on shown.id = s.id join public.studios t on t.id = s.studio_id)) into answer;
  return answer;
end $$;

create function public.hone_texting_records() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'senders', (select coalesce(jsonb_agg(to_jsonb(r) order by r.studio_id), '[]'::jsonb) from (
      select distinct on (s.studio_id) s.studio_id, s.status, s.country, s.phone_number
        from public.studio_sms_senders s order by s.studio_id, s.released_at desc nulls first, s.created_at desc) r),
    'requests', (select coalesce(jsonb_agg(to_jsonb(r) order by r.requested_at desc, r.id), '[]'::jsonb) from (
      select q.id, q.studio_id, q.status, q.requested_at, q.decided_at, q.decline_reason from public.studio_sms_shared_number_requests q) r));
$$;

create function public.hone_studio_card_volume(p_live boolean, p_from timestamptz, p_to timestamptz)
returns table (currency text, payments bigint, cents bigint, studios bigint)
language sql stable security definer set search_path = '' as $$
  select upper(a.currency), count(*), sum(a.amount_cents)::bigint, count(distinct a.studio_id)
    from public.payment_charge_attempts a
   where a.status = 'succeeded' and a.stripe_livemode = p_live and a.created_at >= p_from and a.created_at < p_to
   group by upper(a.currency) order by 1;
$$;

revoke all on function public.hone_support_overview(text, integer) from public, anon, authenticated, service_role;
revoke all on function public.hone_texting_records() from public, anon, authenticated, service_role;
revoke all on function public.hone_studio_card_volume(boolean, timestamptz, timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.hone_support_overview(text, integer) to service_role;
grant execute on function public.hone_texting_records() to service_role;
grant execute on function public.hone_studio_card_volume(boolean, timestamptz, timestamptz) to service_role;
commit;
