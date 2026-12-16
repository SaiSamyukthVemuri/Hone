-- 0453. A refund review mark counts for one failure only (Linear HON-199).
--
-- 0443 keys a mark on the refund row and the row's Stripe refund id and event id. A legacy payment_refunds row is rewritten IN PLACE by
-- payment_refunds_mirror_attempt (0393) each time the older refund path runs on the same payment. When that row fails twice and Stripe
-- never returned ids either time, both failures carry the same empty pair, so the first mark kept counting and the second failure read
-- "Refund reviewed" instead of "Refund needs review".
--
-- payment_refunds.failure_seq is a generation number for the row's failures. A trigger moves it forward on every transition into 'failed'
-- and keeps it unchanged on every other write, so no caller can set it. A mark stores the count it was made against and counts only while the row still has that count (and the
-- same Stripe pair, as before).
--
-- Every existing row and every existing mark starts at 1 through the column default, with no row write: payment_refunds_guard refuses a
-- direct write to a legacy row and a mark is insert-only. So every mark that counted before this migration still counts after it, and the
-- next failure of any row moves it to 2.
--
-- The three 0443 functions keep their signatures, so their grants carry over; they are revoked and granted again below so the file states
-- its own posture.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.payment_refund_failure_reviews') is null or to_regclass('public.payment_refunds') is null
     or to_regprocedure('public.mark_payment_refund_reviewed(uuid,uuid)') is null
     or to_regprocedure('public.get_payment_refund_failure_reviews(uuid,uuid[])') is null
     or to_regprocedure('public.payment_refund_failure_reviews_guard()') is null then
    raise exception '0453: a table or function this migration builds on is missing' using errcode = 'check_violation';
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'payment_refunds' and column_name = 'failure_seq') then
    raise exception '0453: payment_refunds.failure_seq already exists' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.payment_refunds add column failure_seq integer not null default 1;
alter table public.payment_refunds add constraint payment_refunds_failure_seq_check check (failure_seq >= 1);

alter table public.payment_refund_failure_reviews add column refund_failure_seq integer not null default 1;
alter table public.payment_refund_failure_reviews alter column refund_failure_seq drop default;

drop index public.payment_refund_failure_reviews_one_per_failure;
create unique index payment_refund_failure_reviews_one_per_failure
  on public.payment_refund_failure_reviews (refund_id, stripe_refund_id, stripe_refund_event_id, refund_failure_seq) nulls not distinct;

create function public.payment_refunds_failure_seq() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.failure_seq := 1;
  elsif new.status = 'failed' and old.status is distinct from 'failed' then
    new.failure_seq := old.failure_seq + 1;
  else
    new.failure_seq := old.failure_seq;
  end if;
  return new;
end;
$$;
create trigger payment_refunds_failure_seq_trg
  before insert or update on public.payment_refunds
  for each row execute function public.payment_refunds_failure_seq();

create or replace function public.payment_refund_failure_reviews_guard() returns trigger
language plpgsql volatile set search_path = pg_catalog, pg_temp
as $$
declare
  r public.payment_refunds%rowtype;
begin
  if tg_op <> 'INSERT' then
    raise exception 'payment_refund_failure_reviews: a review mark is final' using errcode = '23514';
  end if;
  select * into r from public.payment_refunds x where x.id = new.refund_id;
  if not found or r.studio_id is distinct from new.studio_id or r.status <> 'failed'
     or r.stripe_refund_id is distinct from new.stripe_refund_id or r.stripe_refund_event_id is distinct from new.stripe_refund_event_id
     or r.failure_seq is distinct from new.refund_failure_seq then
    raise exception 'payment_refund_failure_reviews: the mark does not match a failed refund' using errcode = '23514';
  end if;
  new.reviewed_at := now();
  return new;
end;
$$;

create or replace function public.mark_payment_refund_reviewed(p_studio_id uuid, p_refund_id uuid)
returns table (result text, reviewed_at timestamptz)
language plpgsql volatile security definer set search_path = pg_catalog, pg_temp
as $$
declare
  actor uuid;
  r public.payment_refunds%rowtype;
  v_at timestamptz;
begin
  actor := public.session_actor_practitioner(p_studio_id);
  if not public.is_studio_owner(p_studio_id) then
    return query select 'not_owner'::text, null::timestamptz; return;
  end if;
  select * into r from public.payment_refunds x where x.id = p_refund_id and x.studio_id = p_studio_id;
  if not found or r.appointment_id is null then
    return query select 'not_found'::text, null::timestamptz; return;
  end if;
  perform pg_advisory_xact_lock(public.appointment_settlement_lock_key(r.appointment_id));
  select * into r from public.payment_refunds x where x.id = p_refund_id for update;
  if r.status <> 'failed' then
    return query select 'not_failed'::text, null::timestamptz; return;
  end if;
  select f.reviewed_at into v_at from public.payment_refund_failure_reviews f
   where f.refund_id = r.id and f.stripe_refund_id is not distinct from r.stripe_refund_id
     and f.stripe_refund_event_id is not distinct from r.stripe_refund_event_id
     and f.refund_failure_seq = r.failure_seq;
  if found then
    return query select 'already_reviewed'::text, v_at; return;
  end if;
  insert into public.payment_refund_failure_reviews (studio_id, refund_id, stripe_refund_id, stripe_refund_event_id, refund_failure_seq, reviewed_by_practitioner_id)
  values (r.studio_id, r.id, r.stripe_refund_id, r.stripe_refund_event_id, r.failure_seq, actor)
  returning payment_refund_failure_reviews.reviewed_at into v_at;
  perform public.write_appointment_audit(r.appointment_id, 'practitioner', actor, 'refund_failure_reviewed', jsonb_build_object('refund_id', r.id));
  return query select 'reviewed'::text, v_at;
end;
$$;

create or replace function public.get_payment_refund_failure_reviews(p_studio_id uuid, p_appointment_ids uuid[])
returns table (refund_id uuid, appointment_id uuid, reviewed_by_name text, reviewed_at timestamptz, studio_time_zone text)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select f.refund_id, r.appointment_id, p.display_name, f.reviewed_at, coalesce(s.timezone, 'America/Toronto')
    from public.payment_refund_failure_reviews f
    join public.payment_refunds r on r.id = f.refund_id and r.studio_id = f.studio_id
    join public.practitioners p on p.id = f.reviewed_by_practitioner_id and p.studio_id = f.studio_id
    join public.studios s on s.id = f.studio_id
   where public.is_studio_owner(p_studio_id)
     and f.studio_id = p_studio_id
     and coalesce(cardinality(p_appointment_ids), 0) <= 200
     and r.appointment_id = any (p_appointment_ids)
     and r.status = 'failed'
     and f.stripe_refund_id is not distinct from r.stripe_refund_id
     and f.stripe_refund_event_id is not distinct from r.stripe_refund_event_id
     and f.refund_failure_seq = r.failure_seq
   order by f.reviewed_at, f.refund_id;
$$;

revoke all privileges on function public.payment_refunds_failure_seq() from public, anon, authenticated, service_role;
revoke all privileges on function public.payment_refund_failure_reviews_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.mark_payment_refund_reviewed(uuid, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.get_payment_refund_failure_reviews(uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.mark_payment_refund_reviewed(uuid, uuid) to authenticated;
grant execute on function public.get_payment_refund_failure_reviews(uuid, uuid[]) to authenticated;

comment on column public.payment_refunds.failure_seq is
  '0453. A generation number for this row''s failures. Moved forward only by payment_refunds_failure_seq, on each transition into failed, so a legacy row rewritten in place by a later older-code failure gets a new value.';
comment on column public.payment_refund_failure_reviews.refund_failure_seq is
  '0453. The refund row''s failure_seq when the mark was made. A mark counts only while the row still has this value.';
comment on table public.payment_refund_failure_reviews is
  '0443, 0453. An owner''s mark that a failed refund was reviewed: who and when, with the refund row''s Stripe refund id, event id and failure generation at the time. Counts only while the refund is still failed with those values. Insert-only, written only by mark_payment_refund_reviewed.';

do $$
begin
  if has_function_privilege('anon', 'public.mark_payment_refund_reviewed(uuid,uuid)', 'execute')
     or has_function_privilege('service_role', 'public.mark_payment_refund_reviewed(uuid,uuid)', 'execute')
     or has_function_privilege('anon', 'public.get_payment_refund_failure_reviews(uuid,uuid[])', 'execute')
     or has_function_privilege('service_role', 'public.get_payment_refund_failure_reviews(uuid,uuid[])', 'execute')
     or has_function_privilege('authenticated', 'public.payment_refund_failure_reviews_guard()', 'execute')
     or has_function_privilege('authenticated', 'public.payment_refunds_failure_seq()', 'execute')
     or has_function_privilege('anon', 'public.payment_refunds_failure_seq()', 'execute')
     or has_function_privilege('service_role', 'public.payment_refunds_failure_seq()', 'execute')
     or not has_function_privilege('authenticated', 'public.mark_payment_refund_reviewed(uuid,uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.get_payment_refund_failure_reviews(uuid,uuid[])', 'execute')
     or has_table_privilege('authenticated', 'public.payment_refund_failure_reviews', 'insert')
     or has_table_privilege('authenticated', 'public.payment_refund_failure_reviews', 'update')
     or has_table_privilege('authenticated', 'public.payment_refunds', 'update') then
    raise exception '0453: the grants are not as intended' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
