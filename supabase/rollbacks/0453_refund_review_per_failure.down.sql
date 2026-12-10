begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from public.payment_refund_failure_reviews f
              group by f.refund_id, f.stripe_refund_id, f.stripe_refund_event_id having count(*) > 1) then
    raise exception '0453 rollback: a refund has a mark for more than one failure with the same Stripe pair; refusing' using errcode = '55000';
  end if;
end;
$$;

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
     or r.stripe_refund_id is distinct from new.stripe_refund_id or r.stripe_refund_event_id is distinct from new.stripe_refund_event_id then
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
   order by f.reviewed_at, f.refund_id;
$$;

drop trigger payment_refunds_failure_seq_trg on public.payment_refunds;
drop function public.payment_refunds_failure_seq();

drop index public.payment_refund_failure_reviews_one_per_failure;
create unique index payment_refund_failure_reviews_one_per_failure
  on public.payment_refund_failure_reviews (refund_id, stripe_refund_id, stripe_refund_event_id) nulls not distinct;
alter table public.payment_refund_failure_reviews drop column refund_failure_seq;
alter table public.payment_refunds drop constraint payment_refunds_failure_seq_check;
alter table public.payment_refunds drop column failure_seq;

revoke all privileges on function public.payment_refund_failure_reviews_guard() from public, anon, authenticated, service_role;
revoke all privileges on function public.mark_payment_refund_reviewed(uuid, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.get_payment_refund_failure_reviews(uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.mark_payment_refund_reviewed(uuid, uuid) to authenticated;
grant execute on function public.get_payment_refund_failure_reviews(uuid, uuid[]) to authenticated;

comment on table public.payment_refund_failure_reviews is
  '0443. An owner''s mark that a failed refund was reviewed: who and when, with the refund row''s Stripe refund id and event id at the time. Counts only while the refund is still failed with that pair. Insert-only, written only by mark_payment_refund_reviewed.';

commit;
