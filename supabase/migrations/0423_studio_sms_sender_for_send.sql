-- ---------------------------------------------------------------------------
-- 0423 -- THE APPROVED SENDER A STUDIO'S TEXTS LEAVE FROM (HON-93)
-- ---------------------------------------------------------------------------
--
-- 0194's `resolve_active_studio_sms_sender` returns only the Messaging Service
-- id, and its return type cannot be widened in place. Sending needs the number
-- as well, because 0410 keys STOP and START to the number a client texted, so a
-- STOP to one studio's number must not block another's.
--
-- Product rule (Sam, 5 Dec 2026): a studio without an APPROVED sender sends NO
-- SMS. There is no fallback to Hone's own number, for appointment or waitlist
-- texts. For US texting, APPROVED means two things together:
--
--   1. the sender is `active` -- 0191's readiness CHECK proves the number was
--      bought, attached to a Messaging Service and test-sent successfully; and
--   2. the A2P campaign recorded for THAT sender (0229) is `verified`, was
--      checked for the same number and the same Messaging Service the sender
--      holds now. A binding checked for another number or service proves
--      nothing about this one.
--
-- The whole approval predicate is the WHERE clause below, in one place. Relaxing
-- it to "active only" is a one-clause change to this function.
--
-- Returns a SET, like 0194: one live row per studio is guaranteed by
-- studio_sms_senders_one_live_per_studio, and a set lets a violated invariant
-- surface as ambiguity for the caller to refuse rather than as a silently
-- chosen first row. Zero rows means "no approved sender": a configuration
-- fact, never an error. No claim key, lease, phone_number_sid or other studio.

begin;
set local lock_timeout = '5s';

create or replace function public.resolve_approved_studio_sms_sender(
  p_studio_id uuid
)
returns table (messaging_service_sid text, phone_number text)
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select s.messaging_service_sid, s.phone_number
    from public.studio_sms_senders s
    join public.studio_sms_sender_campaign_bindings b
      on b.sender_id = s.id
     and b.studio_id = s.studio_id
   where s.studio_id = p_studio_id
     and s.status = 'active'
     and s.phone_number is not null
     and s.messaging_service_sid is not null
     and b.campaign_status = 'verified'
     and b.phone_number = s.phone_number
     and b.messaging_service_sid = s.messaging_service_sid;
$$;

comment on function public.resolve_approved_studio_sms_sender(uuid) is
  'HON-93. The APPROVED sender a studio''s outbound SMS must leave from: its messaging_service_sid AND its number. Approved = status active AND the sender''s 0229 campaign binding is verified for the same number and Messaging Service. Zero rows means no approved sender, so the studio sends no SMS (no Hone-wide fallback). Returns a set so a broken one-live-sender invariant surfaces as ambiguity. service_role only.';

-- Supabase's ALTER DEFAULT PRIVILEGES grants EXECUTE to anon, authenticated AND
-- service_role at function-create time; every one is revoked by name first.
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from public;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from anon;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from authenticated;
revoke execute on function public.resolve_approved_studio_sms_sender(uuid) from service_role;
grant execute on function public.resolve_approved_studio_sms_sender(uuid) to service_role;

commit;
