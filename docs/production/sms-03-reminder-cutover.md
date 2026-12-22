# SMS-03 reminder generation cutover

Migration 0507 changes how appointment reminder claims are settled. The earlier reminder worker can still call the original commands, but its result carries neither a start time nor a claim token. If it settles after a move, it can mark the new time as reminded without adding a delivery history row. The same gap applies to email and SMS.

## Apply before deploying

1. Obtain approval for the exact release and migration. Check the target has migration 0507 pending and the reviewed `move_appointment_core` body from 0220. Confirm the runtime uses the legacy email reminder transport by checking that `public.inspect_appointment_email_operation(uuid,uuid,text)` is absent. If the operation authority is active, it needs generation-aware dispatch before this release.
2. Choose the time of the pause before anything else. A reminder that falls due during the pause is never sent later: no run looks at a visit again after its window has closed. This is true for email and text, and the app shows nothing. Keep the pause to 30 minutes or less, or start it after 22:00 and end it before 06:30 in the time zone of the studios that send reminders. Run this read-only count for the planned pause first, for all studios together. Set `pause_from` and `pause_to` to the planned start and end, with their time zone:

   ```sql
   with plan as (select timestamptz '2000-01-01 22:05-08' as pause_from, timestamptz '2000-01-01 22:35-08' as pause_to)
   select count(*) filter (where a.starts_at between p.pause_from + interval '105 minutes' and p.pause_to + interval '135 minutes') as due_2h,
          count(*) filter (where a.starts_at between p.pause_from + interval '23 hours' and p.pause_to + interval '25 hours') as due_24h
     from public.appointments a cross join plan p
    where a.status = 'confirmed';
   ```

   The count can be too high, never too low. Choose another time if `due_2h` is not 0. Choose another time if the pause is longer than 30 minutes and `due_24h` is not 0. Confirm that the person doing the release can sign in to the external scheduler and resume the job themselves. Do the synthetic checks of step 5 before the pause. Then pause the scheduler for `GET /api/cron/appointment-reminders` and hold manual invocations of that route. Leave the other schedules and delivery callbacks running. The paused route also performs bounded lead-alert recovery, so verify recovery after resuming.
3. Wait for old invocations and their provider work to finish. Verify from the scheduler and runtime logs that no invocation is in flight. Use a read-only count to check for recent 24h and 2h claims on both channels. A five-minute claim lease expiring alone does not establish that the worker stopped. A run takes no new visit after 45 seconds. If one still shows as running after 10 minutes, resume the schedule and stop here.
4. Apply the authorized 0507 file while the appointment reminder route remains paused. Verify the four slots, access controls, history backfill and deployment fingerprint required by the release procedure. If it fails, nothing was changed, because the file is one transaction: resume the schedule with the earlier application and choose another time.
5. Deploy the generation-aware application only after step 4 is verified. Merging deploys, so the merge comes after the migration. Before the pause, verify both channels on the synthetic stack with fake providers, including reschedule after an existing delivery, independent reminders for the new time, and refused dispatch after a move during preparation. Resume only once the scheduler will target the verified deployment. The first run after the pause can answer 500 with `reminder_scan_incomplete` or `coverage_unconfirmed`. The second run must answer 200. If it does not, use the way back below. A daily health check that runs after more than 45 minutes without a reminder run records `reminder_scheduler_stale`. The normal windows still decide which reminders are due: a reminder whose window is still open goes out, and one whose window has closed does not.

## Stop conditions and the way back

Stop when an old run does not end (step 3), when 0507 fails (step 4), when the build or deploy fails or is not verified (step 5), or when the planned end of the pause is reached with any step still open. Do not extend the pause to investigate.

The way back is the same in every case: make sure the earlier application is live, then resume the schedule. The earlier application can resume at any point, before or after 0507, because it works with 0507 in place. Leave 0507 applied. Investigate after the reminders are running.

| Application | 0507 | Reminders |
|---|---|---|
| Earlier | Not applied | Sent as today |
| Earlier | Applied | Sent, and a moved visit is reminded for its new time. No delivery history is written |
| New | Applied | The intended state |
| New | Not applied | None are sent, by email or text, for any studio. Never let this state meet the schedule |

If the earlier application sent reminders while 0507 was in place, pause and drain it again before the next attempt. With approval for the write, record what it sent just before the new application takes over. Without this, a visit that is moved away and back can be reminded twice. The statement skips every row that already exists:

```sql
insert into public.appointment_reminder_deliveries (appointment_id, studio_id, channel, kind, starts_at, generation, delivered_at)
select a.id, a.studio_id, v.channel, v.kind, a.starts_at, a.reminder_generation, v.sent_at
  from public.appointments a
  cross join lateral (values
    ('email', 'reminder_24h', a.reminder_24h_sent_at),
    ('email', 'reminder_2h',  a.reminder_2h_sent_at),
    ('sms',   'reminder_24h', a.sms_reminder_24h_sent_at),
    ('sms',   'reminder_2h',  a.sms_reminder_2h_sent_at)
  ) as v(channel, kind, sent_at)
 where v.sent_at is not null
on conflict (appointment_id, channel, kind, starts_at) do nothing;
```

## Roll back the application first

Pause and drain the same reminder route. If removal of the schema is authorized, preserve the delivery history in the approved release evidence or backup before the rollback. Deploy the prior application and keep the route paused. Apply the exact 0507 rollback after the application has stopped calling the generation-aware commands. Verify the original function body, claim columns, and old application pairing before resuming the schedule. The rollback restores current-slot behavior and drops the delivery history for earlier appointment times.

A move can still commit after the last currency read or while a provider processes a request already sent. The transport does not run inside a database lock. The generation-aware result can record the prior delivery without stamping the new appointment time.
