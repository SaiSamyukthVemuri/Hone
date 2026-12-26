-- ORDER: apply this BEFORE the application change ships, after 0601 and 0603
-- 0658: a paid plan never takes a receptionist's place away without a word.
-- An owner opens a Solo Checkout for the studio they have (0601), then invites or activates a receptionist, then the payment
-- arrives. Opening the purchase counts the front desk, the payment did not: it paid for the studio and withdrew the place that
-- the plan does not include. Now the payment is held for the operator with seat_limit, as for a practitioner too many, and the
-- receptionist keeps the place. The operator can link the purchase once the team fits.
-- The rule stands in one function that opening, payment and operator all ask: Solo has no receptionist; Studio has one, or as
-- many as the studio's own places. Open invitations count.
-- The payment and the operator's answer take the front desk lock of 0390 before they count, so an invitation at the same moment
-- comes wholly before or wholly after. That lock stays the last one: purchase, studio plan, owner, front desk.
-- No row changes. A studio without a receptionist gets the same answer as before.
-- Rollback: supabase/rollbacks/0658_front_desk_at_payment.down.sql, before those of 0603 and 0601.
-- Proved in tests/db/front-desk-at-payment-0658.db.test.ts.
begin;
set local lock_timeout = '5s';

do $check$
declare
  v_pin record;
begin
  for v_pin in select * from (values
    ('public.hone_paid_attempt_blocker(text,uuid,text)', '101e6cb3eb2664db8016002e33db82e1'),
    ('public.hone_finish_studio_plan(uuid,text,text,text)', 'b216d7a138ff896f31e1306ffbe71797'),
    ('public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz)', 'fa73fb9987e4f846e87565d095092582'),
    ('public.resolve_held_hone_signup(uuid,text,uuid,text)', '71923862fc6b2b3494318df68ae2a2c4')
  ) as p(signature, body) loop
    if (select md5(prosrc) from pg_catalog.pg_proc where oid = to_regprocedure(v_pin.signature)) is distinct from v_pin.body then
      raise exception '0658: % is not the one from 0601 and 0603', v_pin.signature using errcode = '23514';
    end if;
  end loop;
end;
$check$;

-- The same key as 0390, 0387 and 0599.
create function public.hone_lock_front_desk(p_studio uuid) returns void
language sql security definer set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('hone:front-desk-seats:' || p_studio::text, 0));
$$;
revoke all on function public.hone_lock_front_desk(uuid) from public, anon, authenticated, service_role;

create or replace function public.hone_paid_attempt_blocker(p_plan text, p_target uuid, p_country text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when exists (select 1 from public.studio_payment_jurisdictions j where j.studio_id = p_target
                 and (j.payment_country, j.payment_currency) is distinct from (p_country, public.hone_signup_currency(p_country))) then 'studio_currency'
    when (select count(*) from public.practitioners p where p.studio_id = p_target and p.active)
       + (select count(*) from public.pending_invitations i where i.studio_id = p_target and i.status = 'pending'
          and i.role is distinct from 'receptionist' and i.expires_at > now())
       > case p_plan when 'solo' then 1 else 3 end then 'seat_limit'
    when (select count(*) from public.studio_receptionists r where r.studio_id = p_target and r.active)
       + (select count(*) from public.pending_invitations i where i.studio_id = p_target and i.status = 'pending'
          and i.role = 'receptionist' and i.expires_at > now())
       > case p_plan when 'solo' then 0 else greatest(1, public.front_desk_seat_limit(p_target)) end then 'seat_limit'
    when exists (select 1 from public.hone_studio_agreements a where a.studio_id = p_target and a.state in ('sent', 'accepted')
                 and (a.free_ends_at is null or a.free_ends_at > now()))
     and not exists (select 1 from public.hone_access_ending(p_target) e where e.ends_at <= now()) then 'studio_has_agreement'
  end;
$$;

do $migration$
declare
  v_change record;
  v_definition text;
begin
  for v_change in select * from (values
    ('public.hone_finish_studio_plan(uuid,text,text,text)',
      $a$reason := nullif(public.hone_paid_attempt_blocker(a.plan, a.target_studio_id, a.payment_country), 'studio_has_agreement');$a$,
      $a$perform public.hone_lock_owner_signup((select u.email from auth.users u where u.id = a.user_id));
    perform public.hone_lock_front_desk(a.target_studio_id);
    reason := nullif(public.hone_paid_attempt_blocker(a.plan, a.target_studio_id, a.payment_country), 'studio_has_agreement');$a$),
    ('public.apply_hone_billing_invoice(text,uuid,uuid,text,text,text,text,text,timestamptz)',
      $a$reason := public.hone_paid_attempt_blocker(a.plan, candidates[1], a.payment_country);$a$,
      $a$perform public.hone_lock_front_desk(candidates[1]);
      reason := public.hone_paid_attempt_blocker(a.plan, candidates[1], a.payment_country);$a$),
    ('public.resolve_held_hone_signup(uuid,text,uuid,text)',
      $a$if not (p_studio = any(public.hone_paid_attempt_candidates(a.user_id, verified_email)))$a$,
      $a$perform public.hone_lock_owner_signup(verified_email);
    perform public.hone_lock_front_desk(p_studio);
    if not (p_studio = any(public.hone_paid_attempt_candidates(a.user_id, verified_email)))$a$)
  ) as c(signature, before, after) loop
    select pg_get_functiondef(p.oid) into v_definition from pg_proc p where p.oid = to_regprocedure(v_change.signature) and p.prosecdef;
    if v_definition is null or length(v_definition) - length(replace(v_definition, v_change.before, '')) <> length(v_change.before) then
      raise exception '0658: % differs from the reviewed implementation', v_change.signature using errcode = '23514';
    end if;
    execute replace(v_definition, v_change.before, v_change.after);
  end loop;
end;
$migration$;

commit;
