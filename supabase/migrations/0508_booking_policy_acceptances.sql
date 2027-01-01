-- 0508 · Booking policy acceptance records: what a client accepted when they confirmed a booking.
--
-- HELD · PREPARE-ONLY. Never applied without explicit per-change approval.
-- ORDER: apply this BEFORE the application change ships. The booking finish step calls
-- confirm_public_booking_hold_with_policy, which this file creates.
--
-- Purpose (Sam, 17 Dec 2026). Until now the booking policy was a checkbox with no stored record. This keeps, per
-- booked appointment, the policy the client accepted, so a studio owner can show it in a dispute.
--   1. booking_policy_acceptances: one row per appointment booked with the policy accepted. It holds the studio,
--      client and appointment, the exact cancellation and no-show wording, the studio's policy version label and the
--      SHA-256 of that wording (the same canonical form as 0056, 0176 and buildPolicySnapshot), the fee terms in
--      effect at that moment, the acceptance time, and the evidence: the typed name where one was given and the
--      salted SHA-256 of the IP and user agent (hashFingerprint, as client_consent_signatures). Never a raw IP.
--      Each row carries its own wording, so an owner's later policy edit leaves every earlier record unchanged:
--      the rows are the version history.
--   2. A row is never changed once written (trigger, any role). Delete is left alone, as in 0440, so a studio,
--      client or appointment delete still cascades; no API role holds DELETE.
--   3. confirm_public_booking_hold_with_policy(...): service role only. It locks the studio row (the same first lock
--      confirm_public_booking_hold takes), and when the studio has a policy it refuses with 'policy_changed', before
--      the booking, unless p_policy_hash equals the hash of the wording now stored. Then it calls the unchanged
--      confirm_public_booking_hold and, if that created the appointment, writes the record in the same transaction.
--      A studio with no policy text books exactly as before and gets no record. Nothing is ever accepted for a client
--      who did not send the hash of the wording they were shown.
--   4. Owners read their studio's records (RLS, is_studio_owner). Receptionists, other practitioners, other studios
--      and anon read nothing.
--
-- Fee terms: a studio with no cancellation fee rules keeps its older single late-cancellation setting in the record,
-- marked in_force = false, because the late-cancellation fee runs only from configured rules (loadCancellationFeeRules).
--
-- Not covered: bookings made before this ships have no record and none is invented. The cancel and reschedule
-- acknowledgements (0056) are untouched; manual fee eligibility still reads only those.
--
-- Destructive operations: none. One table, two functions and one trigger are created. No existing table, function,
-- grant or row is changed.
--
-- Rollback: supabase/rollbacks/0508_booking_policy_acceptances.down.sql. It refuses while any record exists,
-- because dropping the table destroys acceptance evidence.

begin;

set local lock_timeout = '5s';

create table public.booking_policy_acceptances (
  id uuid primary key default gen_random_uuid(),
  studio_id uuid not null references public.studios (id) on delete cascade,
  client_id uuid not null,
  appointment_id uuid not null references public.appointments (id) on delete cascade,
  accepted_at timestamptz not null default now(),
  policy_version text,
  cancellation_policy_text text not null,
  no_show_policy_text text not null,
  policy_sha256 text not null check (policy_sha256 ~ '^[0-9a-f]{64}$'),
  fee_terms jsonb not null check (jsonb_typeof(fee_terms) = 'object'),
  typed_name text check (typed_name is null or char_length(typed_name) between 1 and 200),
  ip_hash text check (ip_hash is null or ip_hash ~ '^[0-9a-f]{64}$'),
  user_agent_hash text check (user_agent_hash is null or user_agent_hash ~ '^[0-9a-f]{64}$'),
  constraint booking_policy_acceptances_one_per_appointment unique (appointment_id),
  constraint booking_policy_acceptances_same_studio_client_fk
    foreign key (studio_id, client_id) references public.clients (studio_id, id) on delete cascade
);
create index booking_policy_acceptances_client_idx on public.booking_policy_acceptances (studio_id, client_id, accepted_at desc);

create function public.booking_policy_acceptances_immutable()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'booking_policy_acceptances: a policy acceptance cannot be changed once written' using errcode = '42501';
end;
$$;

create trigger booking_policy_acceptances_immutable
  before update on public.booking_policy_acceptances
  for each row execute function public.booking_policy_acceptances_immutable();

create function public.confirm_public_booking_hold_with_policy(
  p_hold_id uuid,
  p_client_id uuid,
  p_cancellation_token_hash text,
  p_notes text default null,
  p_referral_source text default null,
  p_first_visit_sms_phone text default null,
  p_first_visit_marketing_consent boolean default null,
  p_policy_hash text default null,
  p_typed_name text default null,
  p_ip_hash text default null,
  p_user_agent_hash text default null
)
returns table (
  result text, appointment_id uuid, starts_at timestamptz, ends_at timestamptz,
  duration_minutes integer, practitioner_id uuid, created_at timestamptz,
  first_visit_sms_consent_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_studio_id uuid;
  v_studio record;
  v_has_policy boolean := false;
  v_hash text;
  v_terms jsonb;
  v_row record;
begin
  select h.studio_id into v_studio_id from public.public_booking_holds h
   where h.id = p_hold_id and h.client_id = p_client_id;

  if v_studio_id is not null then
    select s.cancellation_policy_text, s.no_show_policy_text, s.policy_version,
           s.late_cancel_fee_enabled, s.late_cancel_fee_mode, s.late_cancel_fee_cents, s.late_cancel_fee_percent_bp,
           s.no_show_fee_enabled, s.no_show_fee_mode, s.no_show_fee_cents, s.no_show_fee_percent_bp
      into v_studio
      from public.studios s where s.id = v_studio_id for update;
    v_has_policy := btrim(coalesce(v_studio.cancellation_policy_text, '')) <> ''
                 or btrim(coalesce(v_studio.no_show_policy_text, '')) <> '';
  end if;

  if v_has_policy then
    v_hash := encode(extensions.digest(
      coalesce(v_studio.cancellation_policy_text, '') || E'\n---\n' || coalesce(v_studio.no_show_policy_text, ''),
      'sha256'), 'hex');
    if p_policy_hash is distinct from v_hash then
      return query select 'policy_changed'::text, null::uuid, null::timestamptz, null::timestamptz, null::integer,
                          null::uuid, null::timestamptz, null::timestamptz;
      return;
    end if;
    v_terms := jsonb_build_object(
      'currency', (select j.payment_currency from public.studio_payment_jurisdictions j where j.studio_id = v_studio_id),
      'late_cancel', coalesce(
        (select jsonb_build_object(
                  'source', 'cancellation_fee_rules', 'revision', r.revision, 'enabled', r.enabled,
                  'notice_hours', r.notice_hours, 'notice_mode', r.notice_mode, 'notice_value', r.notice_value,
                  'same_day_mode', r.same_day_mode, 'same_day_value', r.same_day_value,
                  'rules_match_policy', r.policy_snapshot_hash = v_hash)
           from public.studio_cancellation_fee_rules r where r.studio_id = v_studio_id),
        jsonb_build_object(
          'source', 'studio_setting', 'enabled', v_studio.late_cancel_fee_enabled, 'in_force', false,
          'mode', v_studio.late_cancel_fee_mode,
          'cents', v_studio.late_cancel_fee_cents, 'percent_bp', v_studio.late_cancel_fee_percent_bp)),
      'no_show', jsonb_build_object(
        'source', 'studio_setting', 'enabled', v_studio.no_show_fee_enabled, 'mode', v_studio.no_show_fee_mode,
        'cents', v_studio.no_show_fee_cents, 'percent_bp', v_studio.no_show_fee_percent_bp));
  end if;

  select c.* into v_row
    from public.confirm_public_booking_hold(p_hold_id, p_client_id, p_cancellation_token_hash, p_notes,
                                            p_referral_source, p_first_visit_sms_phone,
                                            p_first_visit_marketing_consent) c;

  if v_has_policy and v_row.result = 'created' then
    insert into public.booking_policy_acceptances
      (studio_id, client_id, appointment_id, policy_version, cancellation_policy_text, no_show_policy_text,
       policy_sha256, fee_terms, typed_name, ip_hash, user_agent_hash)
    values
      (v_studio_id, p_client_id, v_row.appointment_id, v_studio.policy_version,
       coalesce(v_studio.cancellation_policy_text, ''), coalesce(v_studio.no_show_policy_text, ''),
       v_hash, v_terms, nullif(btrim(coalesce(p_typed_name, '')), ''), p_ip_hash, p_user_agent_hash);
  end if;

  return query select v_row.result::text, v_row.appointment_id, v_row.starts_at, v_row.ends_at,
                      v_row.duration_minutes, v_row.practitioner_id, v_row.created_at,
                      v_row.first_visit_sms_consent_at;
end;
$$;

alter table public.booking_policy_acceptances enable row level security;

revoke all on table public.booking_policy_acceptances from public, anon, authenticated, service_role;
grant select on table public.booking_policy_acceptances to authenticated, service_role;

create policy "booking_policy_acceptances: owners read their studio records"
  on public.booking_policy_acceptances for select to authenticated
  using (public.is_studio_owner(studio_id));

revoke execute on function public.confirm_public_booking_hold_with_policy(
  uuid, uuid, text, text, text, text, boolean, text, text, text, text) from public;
revoke execute on function public.confirm_public_booking_hold_with_policy(
  uuid, uuid, text, text, text, text, boolean, text, text, text, text) from anon;
revoke execute on function public.confirm_public_booking_hold_with_policy(
  uuid, uuid, text, text, text, text, boolean, text, text, text, text) from authenticated;
grant execute on function public.confirm_public_booking_hold_with_policy(
  uuid, uuid, text, text, text, text, boolean, text, text, text, text) to service_role;

revoke execute on function public.booking_policy_acceptances_immutable() from public;
revoke execute on function public.booking_policy_acceptances_immutable() from anon;
revoke execute on function public.booking_policy_acceptances_immutable() from authenticated;
revoke execute on function public.booking_policy_acceptances_immutable() from service_role;

commit;
