-- Rollback of 0522 (HON-311). Refuses while any studio has either waitlist client email switched on, then drops both switch
-- columns. Writes no data. The 0514 claim rows for these emails stay; they hold ids and state only.
begin;
set local lock_timeout = '5s';

do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'studios'
                   and column_name = 'send_waitlist_invitation_reminder_email') then
    raise exception '0522 rollback: 0522 is not applied; refusing' using errcode = '55000';
  end if;
  if exists (select 1 from public.studios where send_waitlist_invitation_reminder_email or send_waitlist_withdrawn_email) then
    raise exception '0522 rollback: a studio has a waitlist client email switched on; turn it off first' using errcode = '55000';
  end if;
end;
$$;

alter table public.studios
  drop column send_waitlist_invitation_reminder_email,
  drop column send_waitlist_withdrawn_email;

commit;
