-- 0423 DOWN: drop the approved-sender lookup. Roll the APPLICATION back first (the send path calls it; without it no studio can send).
-- 0194's resolve_active_studio_sms_sender is untouched. IDEMPOTENT.
begin;
set local lock_timeout = '5s';

drop function if exists public.resolve_approved_studio_sms_sender(uuid);

commit;
