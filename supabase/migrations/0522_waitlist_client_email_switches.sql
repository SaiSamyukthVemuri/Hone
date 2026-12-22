-- 0522. Owner switches and service-role reads for two waitlist client emails: the invitation reminder and the withdrawn/removed
-- notice (Linear HON-311).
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
-- THE READS. The emails run on the service-role client, which holds nothing on new_client_waitlist_entries (0185),
-- new_client_waitlist_invitations (0188) or waitlist_followups (0325), so a direct read is refused. Three read-only SECURITY
-- DEFINER functions replace it, callable by service_role only:
--   read_waitlist_invitation_for_client_email(studio, invitation): one invitation and its entry, both of that studio.
--   read_waitlist_entry_for_client_email(studio, entry): one entry of that studio, and the invitation its release withdrew.
--   list_waitlist_invitations_to_remind(...): the ids of the invitations due a reminder, a page at a time in (expires_at, id)
--     order. It leaves out studios with the switch off and invitations already reminded or out of attempts, so finished rows
--     never fill a page.
-- None returns a token hash, a name, a phone number, a decline answer or any free text.
--
-- GRANTS. The columns inherit the studios table's existing row-level security and grants: the owner's own session writes them
-- through the owner-checked waitlist settings action, the same path as send_waitlist_invitation_sms. EXECUTE on the reads is
-- revoked from public, anon, authenticated and service_role by name, then granted to service_role.
-- Dedupe for both emails uses the 0514 claim store (client_email_sends), which must be applied first; this migration adds no
-- table.
--
-- ROLLBACK. supabase/rollbacks/0522_waitlist_client_email_switches.down.sql. It refuses while any studio has either switch on,
-- then drops the reads and both columns. Writes no data.
begin;
set local lock_timeout = '5s';

do $$
begin
  if to_regclass('public.client_email_sends') is null then
    raise exception '0522: apply 0514 (client_email_sends) first' using errcode = 'check_violation';
  end if;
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

create function public.read_waitlist_invitation_for_client_email(p_studio_id uuid, p_invitation_id uuid)
returns table (
  id uuid,
  entry_id uuid,
  issued_at timestamptz,
  expires_at timestamptz,
  redeemed_at timestamptz,
  expired_at timestamptz,
  released_at timestamptz,
  declined_at timestamptz,
  closed_at timestamptz,
  delivery_disposition text,
  superseded boolean,
  entry_status text,
  entry_email text,
  withdrawal_requested boolean
)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select i.id, i.entry_id, i.issued_at, i.expires_at, i.redeemed_at, i.expired_at, i.released_at, i.declined_at, i.closed_at,
         i.delivery_disposition,
         exists (select 1 from public.new_client_waitlist_invitations n
                  where n.entry_id = i.entry_id and n.studio_id = i.studio_id and n.id <> i.id and n.issued_at >= i.issued_at),
         e.status, e.email,
         exists (select 1 from public.waitlist_followups f
                  where f.entry_id = i.entry_id and f.studio_id = i.studio_id and f.kind = 'withdrawal' and f.status <> 'kept')
    from public.new_client_waitlist_invitations i
    join public.new_client_waitlist_entries e on e.id = i.entry_id and e.studio_id = i.studio_id
   where p_studio_id is not null and p_invitation_id is not null
     and i.id = p_invitation_id and i.studio_id = p_studio_id;
$$;

create function public.read_waitlist_entry_for_client_email(p_studio_id uuid, p_entry_id uuid)
returns table (
  id uuid,
  status text,
  email text,
  released_at timestamptz,
  removed_at timestamptz,
  redeemed boolean,
  withdrawal_requested boolean,
  withdrawn_invitation_id uuid
)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select e.id, e.status, e.email, e.released_at, e.removed_at,
         exists (select 1 from public.new_client_waitlist_invitations r
                  where r.entry_id = e.id and r.studio_id = e.studio_id and r.redeemed_at is not null),
         exists (select 1 from public.waitlist_followups f
                  where f.entry_id = e.id and f.studio_id = e.studio_id and f.kind = 'withdrawal' and f.status <> 'kept'),
         (select w.id from public.new_client_waitlist_invitations w
           where w.entry_id = e.id and w.studio_id = e.studio_id and w.released_at = e.released_at
           order by w.issued_at desc, w.id limit 1)
    from public.new_client_waitlist_entries e
   where p_studio_id is not null and p_entry_id is not null
     and e.id = p_entry_id and e.studio_id = p_studio_id;
$$;

create function public.list_waitlist_invitations_to_remind(
  p_expires_after timestamptz,
  p_expires_by timestamptz,
  p_issued_by timestamptz,
  p_after_expires_at timestamptz,
  p_after_id uuid,
  p_limit integer
) returns table (id uuid, studio_id uuid, expires_at timestamptz)
language sql stable security definer set search_path = pg_catalog, pg_temp
as $$
  select i.id, i.studio_id, i.expires_at
    from public.new_client_waitlist_invitations i
    join public.studios s on s.id = i.studio_id and s.send_waitlist_invitation_reminder_email
    join public.new_client_waitlist_entries e on e.id = i.entry_id and e.studio_id = i.studio_id and e.status = 'invited'
   where i.redeemed_at is null and i.expired_at is null and i.released_at is null and i.declined_at is null and i.closed_at is null
     and i.delivery_disposition in ('accepted', 'unknown')
     and i.expires_at > p_expires_after and i.expires_at <= p_expires_by and i.issued_at <= p_issued_by
     and (p_after_expires_at is null or p_after_id is null or (i.expires_at, i.id) > (p_after_expires_at, p_after_id))
     and not exists (
       select 1 from public.client_email_sends c
        where c.studio_id = i.studio_id and c.template_key = 'waitlist_invitation_reminder'
          and c.dedupe_key = 'invitation:' || i.id::text
          and (c.status = 'sent' or c.attempts >= 3))
   order by i.expires_at, i.id
   limit least(greatest(coalesce(p_limit, 0), 0), 500);
$$;

revoke all privileges on function public.read_waitlist_invitation_for_client_email(uuid, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.read_waitlist_entry_for_client_email(uuid, uuid) from public, anon, authenticated, service_role;
revoke all privileges on function public.list_waitlist_invitations_to_remind(timestamptz, timestamptz, timestamptz, timestamptz, uuid, integer) from public, anon, authenticated, service_role;
grant execute on function public.read_waitlist_invitation_for_client_email(uuid, uuid) to service_role;
grant execute on function public.read_waitlist_entry_for_client_email(uuid, uuid) to service_role;
grant execute on function public.list_waitlist_invitations_to_remind(timestamptz, timestamptz, timestamptz, timestamptz, uuid, integer) to service_role;

commit;
