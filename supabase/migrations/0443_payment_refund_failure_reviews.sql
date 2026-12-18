-- 0443. An owner marks a failed refund reviewed (Sam, 7 Dec 2026; Linear HON-159).
--
-- A failed refund on a billed visit reads "Refund needs review" until another refund follows it on the same payment. The owner can now
-- mark that failure reviewed: Hone records who marked it and when, the row and the payments panel say "Refund reviewed by <name> on
-- <date>", and the failed refund stays in the payment history.
--
-- WHAT A MARK POINTS AT. A non-legacy payment_refunds row is final once failed, and a retry is a NEW row, so the refund id alone names one
-- failure. A legacy row mirrors the attempt's own refund columns and is updated IN PLACE by payment_refunds_mirror_attempt (0393), so its id
-- survives a later older-code refund. The mark therefore also stores the row's Stripe refund id and event id, and a mark counts only while
-- the row is still failed with that same pair. A later refund that fails again needs review again.
--
-- No amount or currency column: the table is not money-shaped, so the 0393 jurisdiction universe check is unaffected.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.payment_refunds') is null or to_regclass('public.practitioners') is null or to_regclass('public.appointment_audit') is null
     or to_regprocedure('public.is_studio_owner(uuid)') is null or to_regprocedure('public.session_actor_practitioner(uuid)') is null
     or to_regprocedure('public.appointment_settlement_lock_key(uuid)') is null
     or to_regprocedure('public.write_appointment_audit(uuid,text,uuid,text,jsonb)') is null then
    raise exception '0443: a table or function this migration builds on is missing' using errcode = 'check_violation';
  end if;
  if to_regclass('public.payment_refund_failure_reviews') is not null then
    raise exception '0443: payment_refund_failure_reviews already exists' using errcode = 'check_violation';
  end if;
end;
$$;

create table public.payment_refund_failure_reviews (
  id                          uuid primary key default gen_random_uuid(),
  studio_id                   uuid not null references public.studios (id) on delete cascade,
  refund_id                   uuid not null references public.payment_refunds (id) on delete restrict,
  stripe_refund_id            text,
  stripe_refund_event_id      text,
  reviewed_by_practitioner_id uuid not null,
  reviewed_at                 timestamptz not null default now(),
  constraint payment_refund_failure_reviews_reviewer_fk foreign key (reviewed_by_practitioner_id, studio_id)
    references public.practitioners (id, studio_id) on delete restrict
);
create unique index payment_refund_failure_reviews_one_per_failure
  on public.payment_refund_failure_reviews (refund_id, stripe_refund_id, stripe_refund_event_id) nulls not distinct;
create index payment_refund_failure_reviews_studio_idx on public.payment_refund_failure_reviews (studio_id);

-- Insert-only. The mark must name a failed refund of the same studio, with the row's current Stripe pair; the server stamps the time.
create function public.payment_refund_failure_reviews_guard() returns trigger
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
     or r.stripe_refund_id is distinct from new.stripe_refund_id or r.stripe_refund_event_id is distinct from new.stripe_refund_event_id then
    raise exception 'payment_refund_failure_reviews: the mark does not match a failed refund' using errcode = '23514';
  end if;
  new.reviewed_at := now();
  return new;
end;
$$;
create trigger payment_refund_failure_reviews_guard_trg
  before insert or update or delete on public.payment_refund_failure_reviews
  for each row execute function public.payment_refund_failure_reviews_guard();

-- Owner only. The caller's membership is resolved first (session_actor_practitioner raises for a receptionist, an inactive member and a
-- stranger), then ownership; then the refund, under the visit's settlement lock.
create function public.mark_payment_refund_reviewed(p_studio_id uuid, p_refund_id uuid)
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
     and f.stripe_refund_event_id is not distinct from r.stripe_refund_event_id;
  if found then
    return query select 'already_reviewed'::text, v_at; return;
  end if;
  insert into public.payment_refund_failure_reviews (studio_id, refund_id, stripe_refund_id, stripe_refund_event_id, reviewed_by_practitioner_id)
  values (r.studio_id, r.id, r.stripe_refund_id, r.stripe_refund_event_id, actor)
  returning payment_refund_failure_reviews.reviewed_at into v_at;
  perform public.write_appointment_audit(r.appointment_id, 'practitioner', actor, 'refund_failure_reviewed', jsonb_build_object('refund_id', r.id));
  return query select 'reviewed'::text, v_at;
end;
$$;

-- Owner only: the marks that still count (the refund is still failed with the same Stripe pair) on up to 200 visits.
create function public.get_payment_refund_failure_reviews(p_studio_id uuid, p_appointment_ids uuid[])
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
   order by f.reviewed_at, f.refund_id;
$$;

alter table public.payment_refund_failure_reviews enable row level security;
create policy "payment_refund_failure_reviews_owner_select" on public.payment_refund_failure_reviews for select to authenticated
  using (public.is_studio_owner(payment_refund_failure_reviews.studio_id));
revoke all on public.payment_refund_failure_reviews from public, anon, authenticated, service_role;
grant select on public.payment_refund_failure_reviews to authenticated;

revoke all privileges on function public.payment_refund_failure_reviews_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.mark_payment_refund_reviewed(uuid, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.get_payment_refund_failure_reviews(uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.mark_payment_refund_reviewed(uuid, uuid) to authenticated;
grant execute on function public.get_payment_refund_failure_reviews(uuid, uuid[]) to authenticated;

comment on table public.payment_refund_failure_reviews is
  '0443. An owner''s mark that a failed refund was reviewed: who and when, with the refund row''s Stripe refund id and event id at the time. Counts only while the refund is still failed with that pair. Insert-only, written only by mark_payment_refund_reviewed.';
comment on function public.mark_payment_refund_reviewed(uuid, uuid) is
  '0443. Owner only: marks a failed refund reviewed once, records the practitioner and time, and writes an appointment audit row.';
comment on function public.get_payment_refund_failure_reviews(uuid, uuid[]) is
  '0443. Owner only: the review marks that still count on up to 200 visits, with the reviewer''s name and the studio time zone.';

do $$
begin
  if has_function_privilege('anon', 'public.mark_payment_refund_reviewed(uuid,uuid)', 'execute')
     or has_function_privilege('service_role', 'public.mark_payment_refund_reviewed(uuid,uuid)', 'execute')
     or has_function_privilege('anon', 'public.get_payment_refund_failure_reviews(uuid,uuid[])', 'execute')
     or has_function_privilege('service_role', 'public.get_payment_refund_failure_reviews(uuid,uuid[])', 'execute')
     or has_function_privilege('authenticated', 'public.payment_refund_failure_reviews_guard()', 'execute')
     or not has_function_privilege('authenticated', 'public.mark_payment_refund_reviewed(uuid,uuid)', 'execute')
     or has_table_privilege('authenticated', 'public.payment_refund_failure_reviews', 'insert')
     or has_table_privilege('authenticated', 'public.payment_refund_failure_reviews', 'update')
     or has_table_privilege('authenticated', 'public.payment_refund_failure_reviews', 'delete') then
    raise exception '0443: the grants are not as intended' using errcode = 'check_violation';
  end if;
end;
$$;

commit;
