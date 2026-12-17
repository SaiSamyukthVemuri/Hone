-- 0522. Owner switches for two waitlist client emails: the invitation reminder and the withdrawn/removed notice (Linear HON-311).
-- ORDER: apply this BEFORE the application change ships
--
-- WHY. Sam (17 Dec 2026) asked for both emails as owner choices that ship disabled. The studio owner turns each one on or off
-- in waitlist settings. Both columns default to false, so no studio sends either email after the apply.
--
-- NOTHING ACTIVATES THEM. The application sends neither email unless HONE_WAITLIST_CLIENT_EMAILS_ENABLED is exactly "true" in
-- the deployment, which is Sam's separate activation decision. With that unset an owner's switch is saved but sends nothing,
-- and the settings screen says so ("Not active yet"). The application also treats a missing column (this migration not
-- applied) as off.
--
-- GRANTS. No new function. The columns inherit the studios table's existing row-level security and grants: the owner's own
-- session writes them through the owner-checked waitlist settings action, the same path as send_waitlist_invitation_sms.
-- Dedupe for both emails uses the 0514 claim store (client_email_sends); this migration adds no table.
--
-- ROLLBACK. supabase/rollbacks/0522_waitlist_client_email_switches.down.sql. It refuses while any studio has either switch on,
-- then drops both columns. Writes no data.
begin;
set local lock_timeout = '5s';

do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'studios'
               and column_name in ('send_waitlist_invitation_reminder_email', 'send_waitlist_withdrawn_email')) then
    raise exception '0522: a waitlist client email switch already exists on public.studios' using errcode = 'check_violation';
  end if;
end;
$$;

alter table public.studios
  add column send_waitlist_invitation_reminder_email boolean not null default false,
  add column send_waitlist_withdrawn_email boolean not null default false;

comment on column public.studios.send_waitlist_invitation_reminder_email is
  'Remind a waitlist invitee once before their invitation expires (HON-311). Owner choice, default off; sends nothing until the deployment activates waitlist client emails.';
comment on column public.studios.send_waitlist_withdrawn_email is
  'Tell a waitlist person when the studio withdraws their invitation or removes them (HON-311). Owner choice, default off; sends nothing until the deployment activates waitlist client emails.';

commit;
