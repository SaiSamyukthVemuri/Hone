# SMS-03 reminder generation cutover

Migration 0501 changes how appointment reminder claims are settled. The earlier reminder worker can still call the original commands, but its result carries neither a start time nor a claim token. If it settles after a move, it can mark the new time as reminded without adding a delivery history row. The same gap applies to email and SMS.

## Apply before deploying

1. Obtain approval for the exact release and migration. Check the target has migration 0501 pending and the reviewed `move_appointment_core` body from 0220. Confirm the runtime uses the legacy email reminder transport by checking that `public.inspect_appointment_email_operation(uuid,uuid,text)` is absent. If the operation authority is active, it needs generation-aware dispatch before this release.
2. Pause the scheduler for `GET /api/cron/appointment-reminders` and hold manual invocations of that route. Leave the other schedules and delivery callbacks running. The paused route also performs bounded lead-alert recovery, so verify recovery after resuming.
3. Wait for old invocations and their provider work to finish. Verify from the scheduler and runtime logs that no invocation is in flight. Use a read-only count to check for recent 24h and 2h claims on both channels. A five-minute claim lease expiring alone does not establish that the worker stopped.
4. Apply the authorized 0501 file while the appointment reminder route remains paused. Verify the four slots, access controls, history backfill and deployment fingerprint required by the release procedure.
5. Deploy the generation-aware application. Verify both channels on the synthetic stack with fake providers, including reschedule after an existing delivery, independent reminders for the new time, and refused dispatch after a move during preparation. Resume only once the scheduler will target the verified deployment. Check its next normal heartbeat and reconcile any due windows missed during the pause. The normal windows still decide which reminders are due.

## Roll back the application first

Pause and drain the same reminder route. If removal of the schema is authorized, preserve the delivery history in the approved release evidence or backup before the rollback. Deploy the prior application and keep the route paused. Apply the exact 0501 rollback after the application has stopped calling the generation-aware commands. Verify the original function body, claim columns, and old application pairing before resuming the schedule. The rollback restores current-slot behavior and drops the delivery history for earlier appointment times.

A move can still commit after the last currency read or while a provider processes a request already sent. The transport does not run inside a database lock. The generation-aware result can record the prior delivery without stamping the new appointment time.
