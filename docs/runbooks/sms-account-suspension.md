# Runbook: Twilio account suspension, and pausing one studio's texts

Hone uses **two parent accounts at Twilio**: the older one (Hone's shared number and every number bought before `0650`) and the commercial
one, where each new studio has a **subaccount of its own** with its own number and Messaging Service. If one studio's traffic draws carrier
filtering or a Twilio compliance action, Twilio may suspend its subaccount alone, or a parent account with everything in it. Everything on
the suspended account stops, STOP and HELP replies included. The rest goes on, and Hone never sends one account's texts through another (§9).

This runbook covers how to:

- see it coming;
- stop one studio quickly;
- stop everything if you must;
- recover in a safe order.

It names environment variables and code paths only. It contains no studio, person, phone number or Twilio identifier, and you must keep
them out of anything you write while following it.

Authority:

- Production writes (the pause command, env changes, deploys) need the owner's per-change authorization.
- Read-only checks do not.

## 1. Detection

**Signals Hone already produces:**

- **`sms_delivery_failed` ops alerts.**
  - Raised by `app/api/twilio/message-status/route.ts` for every undelivered or failed message.
  - Each alert carries `studioId`, `purpose`, `provider_status` and `provider_error_code`.
  - A spike concentrated on one studio is the main early signal.
  - Look up each `provider_error_code` in Twilio's error dictionary. Carrier-filtering and blocked-content codes point at content or
    registration. Unregistered-number codes point at a campaign problem.
- **`sms_send_failed` log lines** from `lib/sms/send-appointment.ts`, and their waitlist equivalents. These are refusals at send time.
- **21610.** This code means the recipient has unsubscribed. Hone records it as a STOP on that sender
  (`PROVIDER_UNSUBSCRIBED_ERROR`, `lib/sms/consent-ledger-store.ts`). A rising 21610 rate for one studio suggests unwanted messages.
- **`sms_outbound_messages`.** Skipped sends are recorded here with their reason:
  - `no_approved_sender`: the sender is not approved, or the studio is paused.
  - `studio_not_allowlisted`.
  - `stopped`.
- **Campaign status.**
  - The 0229 binding (`studio_sms_sender_campaign_bindings.campaign_status`) records what Twilio reported for a studio's campaign:
    `verified`, `pending`, `in_progress`, `failed`, `suspended`, `unrecognized` or `none`.
  - Only `verified` sends (`resolve_approved_studio_sms_sender`, 0423).
  - The automatic sync that would record a SUSPENDED or FAILED campaign is not built yet; it is slice 3 of the sender picker plan. Until it
    exists, check the campaign's status in the Twilio console (Messaging, then Regulatory Compliance).

**Signals from Twilio:**

- Email or console notices of a compliance review, a campaign suspension, or an account suspension.
- An account suspension shows up in Hone as every send failing at once with an authentication or account error, across all studios of
  that account.

## 2. Immediate actions

### 2a. One studio is the problem: pause that studio (no deploy)

Migration `0427` adds an audited per-studio pause:

- `set_studio_sms_pause` is the writer.
- `studio_sms_pause_state` is the reader.
- The history is kept in `studio_sms_pause_events`.

A paused studio resolves no approved sender, so from the next send:

- appointment confirmations and reminders,
- waitlist invitations,
- and join acknowledgements

for that studio are skipped (`no_approved_sender`). Other studios are untouched.

```bash
read -rs HONE_OPS_DB_URL && export HONE_OPS_DB_URL
node scripts/sms-studio-pause.mjs --studio <studio uuid> --state
node scripts/sms-studio-pause.mjs --studio <studio uuid> --pause --actor <your handle> --reason "<why, no client data>"
unset HONE_OPS_DB_URL
```

The command prints the result (`paused`, or `already_paused`) and the state it read back. The reason is stored verbatim, so never put a
client name, a phone number or message text in it.

The pause also refuses the owner's sender-setup test text and new waitlist phone checks (Twilio Verify) for that studio
(`lib/sms/provisioning.ts`, `lib/waitlist/mobile-verification-flow.ts`).

### 2b. Narrow the allowlist (needs a redeploy)

`HONE_SMS_STUDIO_ALLOWLIST` (`lib/sms/studio-allowlist.ts`) is a strict, comma-separated list of studio UUIDs. What unset means
depends on what it gates:

- **Texts from Hone's shared number:** since the shared-sender change (HON-93), malformed refuses every studio; unset or empty
  puts no studio on the list. A Canadian studio that is not on the list keeps texting until it is paused (2a), or the shared
  number is closed for all of them, at `/admin/texting`.
  Before it, unset or empty kept every studio on the shared number. Either way, never empty or unset it to stop texts: use the
  all-zero value in 2c. A malformed value refuses every studio and raises a critical alert.
- **Verify starts:** unset, empty or malformed means no studio is on the list.
- **Text setup and its test text** have separate controls. For the US pilot only a single canonical studio
  in `HONE_SMS_OWN_NUMBER_STUDIOS` can start. The invitation cannot substitute for a current paid plan.
  Preserve already-held numbers and all Canadian arrangements.

It ships with the texting release. Until that release is deployed, this lever does not exist.

What the list decides depends on the kind of studio:

- **A studio with an approved sender row of its own** texts from that row. The list does **not** stop its appointment, waitlist
  or join-acknowledgement texts. To stop them, pause the studio (2a): the pause is the only stop that needs no deploy for this
  kind of studio.
- **A studio with no approved row** texts only if it is on the list and its verified payment country is Canada
  (enforced in code) and in `HONE_SMS_SHARED_SENDER_COUNTRIES` (default `CA`). It then texts from Hone's shared number (`TWILIO_FROM_NUMBER`), to Canadian
  phones only (`docs/runbooks/sms-p0-activation.md` §2b). Removing it from the list stops those texts after a redeploy; to
  stop them for every such studio, see the table in 2c. Its emails are
  unaffected. A pause (2a) also stops them, without a deploy.
- **Every studio**: the list still gates
  Twilio Verify starts (`runStartMobileVerification`) for a studio without its own approved number. A studio with its own approved
  number starts Verify without being listed (owner decision, 11 Dec 2026); pause it (2a) to stop that.

To use it:

- Env changes reach a running deployment only after a **redeploy**.
- Afterwards, verify the running deployment rather than assume the change took effect.

### 2c. Is there a global kill switch?

**There is no single hot switch.** A runtime-mutable switch is owner decision D7, which has not been taken (see
`lib/waitlist/mobile-verification/arming.ts`).

The global stop is a pause of every studio with an approved row (2a, no deploy), plus these env changes and a redeploy:

| Stops | Change |
|---|---|
| Texts from Hone's shared number for the studios on the list, Verify | set `HONE_SMS_STUDIO_ALLOWLIST` to `00000000-0000-0000-0000-000000000000` (a list naming no real studio) and redeploy, or pause each of those studios (2a, no deploy) |
| Texts from Hone's shared number for every Canadian studio that is not on the list | close the shared number at `/admin/texting`; no deploy, emails go on |
| Texts from Hone's shared number for one such studio | pause that studio at `/admin/texting`; the list does not stop it |
| Texts from a studio's own approved number | pause that studio (2a); the allowlist does not stop them |
| Texts from every studio's own number on the commercial account | unset `TWILIO_HONE_SENDING_ENABLED` and redeploy; STOP requests are still received. Keep the account and token set |
| Waitlist phone verification | unset `HONE_MOBILE_VERIFICATION_LIVE` |
| Owner sender setup (number purchase and adoption, test texts) | unset `TWILIO_HONE_REGISTRATION_ENABLED` and redeploy. Removing a name from `HONE_SMS_OWN_NUMBER_STUDIOS` only stops a studio from before 23 December 2026 |

**Never empty or unset `HONE_SMS_STUDIO_ALLOWLIST` to stop texts.** Before the shared-sender change (HON-93) is deployed, unset or
empty keeps every studio on the shared number. After it, unset or empty lists nobody, but the production build gate
(`shared-sms-number-env` in `scripts/check-production-env-gates.mjs`) then fails the next production build, and an unset value
raises a critical ops alert at run time. The all-zero value is a well-formed list that names no studio, so it stops shared-number
texts both before and after that change, with no alert and a passing build. After it, a Canadian
studio that is not on the list keeps texting until it is paused, or the shared number is closed, at `/admin/texting`.

**Do not unset `TWILIO_AUTH_TOKEN` or `TWILIO_ACCOUNT_SID` to stop sending.**

- The inbound STOP/START route (`app/api/twilio/inbound-sms/route.ts`) and the delivery-status route both validate Twilio's signature
  with `TWILIO_AUTH_TOKEN`.
- Without it, STOP webhooks are refused and STOPs stop being recorded.

Preview deployments never send. `outboundSmsFence` in `lib/sms/twilio.ts` blocks sends on any Vercel environment other than production,
unless an operator sets `HONE_SMS_NON_PRODUCTION_SENDS=allow`. It covers:

- appointment and waitlist texts;
- Verify challenges;
- provisioning test texts.

### 2d. Hone's shared number is listed as a platform number

Before any studio moves off Hone's shared number, list the shared number and its Messaging Service once. This is the launch gate in `docs/runbooks/sms-p0-activation.md` §2a, which also reads both back:

```bash
read -rs HONE_OPS_DB_URL && export HONE_OPS_DB_URL
node scripts/sms-platform-number.mjs --actor <your handle> --phone <the shared number> --service <its Messaging Service id>
unset HONE_OPS_DB_URL
```

This does two things (0427):

- A listed number or Messaging Service can never become a studio's sender. Every claim, adoption or activation that tries is
  refused by the database.
- A listed shared number stays distinct from a studio's own number. Check the shared hold in §2e before interpreting a STOP or START.

The list is append-only.

### 2e. STOP and START are per number

With `HONE_SMS_SHARED_NUMBER_HOLD_UNTIL` unset or before that day, a shared STOP blocks every number.
A dedicated STOP also blocks the shared number. A valid START or UNSTOP clears only its own known STOP.
Two independent STOPs need two restarts. A carried block remains on the new number after a shared restart.
Incomplete or conflicting evidence keeps delivery blocked. Follow `docs/runbooks/sms-p0-activation.md` §2b
before any change to the hold.

Outside the hold, a STOP affects only its own sender. Waitlist texts follow the same rule: a STOP stops them from that number only,
and a START to that number still requires valid permission. A STOP whose number is unknown blocks every number and
no START lifts it. A studio deletion never grants new permission.

## 3. What clients and studios experience

- **Clients.**
  - Paused or allowlist-removed studio: no texts. Email confirmations and reminders keep going.
  - Account-wide suspension: no texts from any studio on that account. STOP replies may not be answered by Twilio, but the inbound route still records
    every STOP it receives.
  - Waitlist sign-ups that need phone verification cannot verify while Verify is stopped.
- **Studios.**
  - Texts are skipped silently. Practitioners are not shown skip reasons today.
  - An owner setting up a number sees the setup refused while the studio is outside the allowlist or provisioning is off.

## 4. Communication

- Tell the owner first, with:
  - the signal;
  - the affected studio, by internal reference only;
  - the action taken and when.
- Tell the affected studio owner directly that texts are paused and emails continue. Do not name other studios.
- Do not tell clients individually. Their appointments are unaffected and email continues.
- Record the pause reason in the command (2a). For an env change, record the reason in the deploy note.

## 5. Finding the offending studio

1. Group recent `sms_delivery_failed` alerts by `studioId` and `provider_error_code`.
2. Compare each studio's share of failures with its share of sends.
3. Check that studio's campaign status in the Twilio console. Also check the status recorded in the 0229 binding.
4. Check recent 21610 and STOP volume for that studio's number.
5. Review that studio's message purposes and timing against its registered campaign use case.

Pause the studio (2a) as soon as one studio clearly stands out. Investigate after.

## 6. Twilio appeal

1. Open a ticket with Twilio Support from the account console and reference the notice.
2. State the remediation: which studio was paused, and when (from `studio_sms_pause_state`).
3. Show the consent model:
   - per studio, phone and purpose consent with exact wording;
   - STOP and START per sender.
4. Provide the campaign's opt-in description and sample messages as registered. Do not send client data.
5. Ask for the account, or the campaign, to be reinstated. Keep the studio paused until Twilio confirms.

## 7. Recovery order

1. Twilio confirms the account, or campaign, is reinstated.
2. Confirm inbound STOP handling works (the inbound route answers and records), before any outbound text resumes.
3. Restore `HONE_SMS_STUDIO_ALLOWLIST` for the unaffected studios, then redeploy and verify.
4. Re-arm `HONE_MOBILE_VERIFICATION_LIVE` if it was unset, then redeploy. The switches of the commercial account are separate, see
   `sms-p0-activation.md` §2d.
5. Resume the offending studio last, and only after its campaign is `verified` again and its content issue is fixed:

   ```bash
   node scripts/sms-studio-pause.mjs --studio <studio uuid> --resume --actor <your handle> --reason "<why>"
   ```

6. Watch `sms_delivery_failed` for that studio for the next sends.

## 8. Subaccounts

Decided on 24 December 2026: every new studio that gets a number of its own (today US studios) has a subaccount of its own under Hone's commercial account.
One studio's suspension then stops that studio alone. A suspension of the parent account stops all of them. Numbers bought before `0650`
stay on the older account; none is moved by itself.

## 9. An account on the commercial side is suspended

- **One studio's subaccount.** Twilio answers its requests with an error (code 20005 for an account that is not active,
  https://www.twilio.com/docs/api/errors/20005). Hone records each text as not sent and raises `sms_send_failed`. Emails go on, and so do
  the texts of every other studio.
  1. Pause the studio (2a).
  2. Record the suspension, so Hone stops using the account and forgets its key. In the database console, with the owner's yes:
     `select public.set_studio_twilio_account_state('<studio uuid>', 'suspended');` It answers `suspended`. Only an operator can do this;
     the application has no right to.
  3. Then §6. When Twilio opens the subaccount again, the same command with `'active'`, then resume the studio (§7, step 5).
- **The parent account.** Every studio's own number stops at once.
  1. Turn `TWILIO_HONE_SENDING_ENABLED` and `TWILIO_HONE_REGISTRATION_ENABLED` off and redeploy, so Hone stops sending and buying. The daily
     check goes on and warns once a day for each studio. Keep the account id and token set, so a STOP that Twilio still passes on can be verified.
  2. Then §6 with that account.
- **A STOP while an account is suspended or closed** counts as always, when Twilio passes it on. **Not known:** whether it does. Its public
  pages do not say. Before sending opens again, compare the account's message log with Hone's records.

## 10. A studio closes

Hone has no command that closes a studio's texting or gives a number back to Twilio. Nothing happens by itself: until somebody pauses the
studio, reminders of appointments that are still booked go on, and its own number goes on costing its monthly fee.

1. **Pause the studio (2a).** From then on no text goes out for it, from its own number or the shared one. Do this for every studio that closes.
2. **Studio on Hone's shared number:** done. Never release the shared number: other studios text from it.
3. **Studio with its own number:** wait until no STOP or START for its texts can still matter, at the earliest the day after its last text,
   and agree the day with the owner. Then release the number by hand, below.

### Give a studio's number back (Twilio Console)

Needs the owner's yes. Source: https://www.twilio.com/docs/usage/manage-unused-resources.

1. Read the studio's `account_owner` and `account_sid` on its sender. At the top of the Console, open that account: for `hone`, the subaccount
   with that id under the commercial account. Compare the whole id.
2. Check the pause: `node scripts/sms-studio-pause.mjs --studio <studio uuid> --state` says paused.
3. **Tell the studio's owner before you release.** When the number is gone, the next daily check also writes to the owner that Hone is looking
   into their number.
4. Open Communications, then Phone numbers & senders, then Buy and manage. Find the studio's number under My inventory. Compare all its digits,
   and write down the Messaging Service it belongs to. If the number has an emergency address, remove the address first.
5. Open the menu next to it, choose Release Number, type the number, and confirm. Twilio stops the monthly charge at once. The number can be
   restored for 10 days, then it can go to somebody else.
6. Leave the number's Messaging Service and the subaccount until those 10 days are over. Deleting a service cannot be undone, and neither
   can closing a subaccount. Then open Communications, Messaging, Services, find the service you wrote down, check that it has no number,
   and delete it.
7. Keep the studio paused. Hone still shows the number on the studio's row. The next daily check sees that the number is not on the account,
   records it as suspended and tells Hone once. The studio cannot get another number until an engineer has ended that row.
8. Close the subaccount last, after the row is ended: in the Console, then in Hone with
   `select public.set_studio_twilio_account_state('<studio uuid>', 'closed');`. It answers `release_the_number_first` while the row is still in
   use. A closed account is never opened again.

## 11. Texts to a studio's number that could not be checked

An incoming text counts only when its Twilio signature was checked with the key of the studio's own subaccount. When Twilio does not give that
key in time, Hone answers with an error, Twilio tries again up to three times, and Hone marks the account. Every five minutes
`/api/cron/sms-inbound-recovery` reads the marked accounts' incoming texts from Twilio. It records every missed STOP once, even when
a later START already has a receipt. A receipt can also mean the START was ignored. The check stays open while a receipt is missing.
Every account in use is read four times a day as well, for texts sent while Hone itself could not be reached.

**A missed START is never applied.** Hone records its message ID without restoring permission. The same rule applies to START and UNSTOP
sent to an unassigned, reserved or released number. Retrying one of those messages after assignment cannot undo a later STOP. If recovery
records a STOP after a client tried to restart texts, the client must send a fresh START to the assigned number. Existing consent and
delivery checks still apply. Hone sends no reply during recovery.

**Nothing is sent for that studio in the meantime.** A server keeps a studio's key for up to 10 minutes (`lib/sms/subaccount-key.ts`), so
another one could still send while the STOP waits. Twilio does not close that gap: by default it repeats only when it cannot connect, not
after an error answer; Hone's number settings ask for three repeats after an error, and all of them fall within 15 seconds
(https://www.twilio.com/docs/usage/webhooks/webhooks-connection-overrides, read 25 Dec 2026). So while the account is marked or its texts are
being read, `reserve_studio_texts` (0660) answers `unchecked_texts` to every server, and nothing is sent until the reading has finished.
Emails go on, a reminder is tried again, and an appointment confirmation held back in that time is not texted later. The reading four times a
day holds texts back for as long as it runs too.

Three limits of this. A text can still leave in the seconds before the mark is saved. If the mark itself cannot be saved, or Hone cannot be
reached at all, a STOP is found only by the reading four times a day. An account whose texts cannot be read stays closed for sending until
they can, and `sms_inbound_not_recovered` says so.

- **`texts_held_unchecked`** (warning, once a day for each account): the studio wanted to send a text while it was held back. The sending raises
  it, not the job, so it also comes when the job does not run. If it comes for longer than a few minutes, look at the cron log of
  `/api/cron/sms-inbound-recovery`. The test site runs no scheduled jobs: there somebody has to call that address with its secret, or the
  studio stays silent.

- **`sms_inbound_recovered`** reports the number of STOPs confirmed during recovery in `recovered`. The `starts_left` count includes
  a missed START or UNSTOP only when it was the last keyword for that phone and a currently assigned destination. Recovery stores
  its receipt without lifting a STOP. This warning can accompany an incomplete check. Verify the checkpoint before resuming.
- **`twilio_inbound_start_record_failed`** requires checking the receipt before reassigning the number. If storage failed, preserve
  the hold until the missing event has been reconciled. A silent response alone does not establish that the receipt was stored.
- **A client says they texted START and still gets nothing:** if a STOP was being recovered in the same seconds, it was recorded last. The
  client texts START once more.
- **`sms_inbound_not_recovered`** (critical, by email, once a day for each account): the list could not be read or a text not be recorded.
  Pause the studio (2a) if it lasts longer than an hour, because a STOP may be waiting. Check that `TWILIO_HONE_ACCOUNT_SID` and
  `TWILIO_HONE_AUTH_TOKEN` are right (`node scripts/sms-hone-account-readiness.mjs`) and that the subaccount is open at Twilio. Hone goes on
  trying by itself. If Twilio gives no answer for days, read the messages in the Console and record each STOP by hand (§6 of
  `sms-p0-activation.md`).
- **`sms_inbound_unchecked_not_noted`** (log only): the mark could not be saved. The reading four times a day covers it.

**Open item: a deleted studio.** `set_studio_twilio_account_state` finds the account by its studio. The account of a studio that was deleted
keeps its row in `studio_twilio_accounts`, without a studio, and cannot be marked suspended or closed in Hone. Close the subaccount before the
studio is deleted. If it is too late, close it in the Twilio Console and give the last four characters of its id to an engineer.

## 12. A limit of texts or cost is reached

For studios with a subaccount of their own only. No limit, count, stop or alert here ever touches the older account or the shared number: the
send path asks nothing for them, and the count tables can only hold a studio's own subaccount (`tests/lib/sms/texting-limits.test.ts`,
`tests/db/studio-texting-limits-0660.db.test.ts`).

| Limit (US dollars, GMT) | Alert | Texts stop |
|---|---|---|
| One studio, one month | 25 | above 75 |
| All of these studios together, one month | 200 | above 500 |
| One studio, one day | 400 message parts (80 percent) | after 500 parts |

At a stop, emails go on, the studio's text settings page tells its owner, and answers to STOP, START and HELP still go out. A day opens again
at midnight GMT, a month on the first.

- **`texting_limit_near`** (warning) and **`texting_limit_stopped`** (critical, by email): once for each limit and its day or month. `limit`
  names it, `studio` is the studio's id. Only operators can read them.
- **How the cost is known.** Three times a day Hone looks which accounts still need the day's reading, and reads each month's cost from Twilio
  up to the day before yesterday. The days after that are counted by Hone at 0.02 dollars a part. The dearest published part costs 0.017
  (0.0083 and a carrier fee of 0.0087, Twilio's price pages for the US and Canada, November 2026), so texts that Hone sends cannot run past a
  stop between two readings. Incoming texts and the number's rent are in Twilio's figure only and come with the next reading.
- **`texting_cost_not_read`** (warning, once a day): the figures of some accounts could not be read. The limits go on with Hone's own count.
- **See it all:** `select * from public.texting_cost_overview();` for this month, or with a day of another month. Empty amounts mean not read.
- **Raise a limit.** Look first why it was reached: a loop or a misused form is stopped with a pause (2a), not with a higher limit. Then, with
  the owner's yes, in the database console, for example
  `update public.texting_limit_settings set studio_month_stop_usd = 100, updated_at = now();`. It counts for every studio, at once, without a
  deploy. The database refuses an alert above its stop, and a studio's stop above the stop for all.

## 13. Buying numbers: Hone's limit, and what Twilio refuses

- **`texting_number_bought`** (critical, by email; once for each number). Hone bought a studio's number. `studio_id` names the studio. A
  toll-free number costs about 2.15 US dollars a month until it is given back.
- **`texting_number_limit_reached`** (critical, by email; once a day for each limit). A studio could not get a number, because Hone buys at
  most 5 numbers in 24 hours (`day_limit`) and holds at most 25 (`held_limit`), for all studios together (0723). Nothing was bought. The
  studio keeps its details and presses again later.
- **Change a limit.** Look first at `select * from public.studio_number_purchases order by allowed_at desc;`: are these real studios? Then, with
  the owner's yes, in the database console, for example
  `update public.texting_limit_settings set numbers_per_day = 10, updated_at = now();` or `numbers_held = 50`. It counts at once, without a
  deploy. **0 stops every purchase**; numbers that are there go on.
- **What counts.** Each permission to buy counts, also when Twilio's answer was lost, because the number may be there. A number that somebody
  else took does not. A number that was given back leaves the total, not the last 24 hours. A deleted studio's number stays in the total.

- **`sms_number_not_bought`** (critical, by email; once a day for each account). `status` and `twilio_code` are Twilio's answer. Nothing was
  bought. The studio's request is parked with its number: the owner presses the same button again and it goes on, or gets another number when
  that one was sold meanwhile.
- **`sms_form_not_opened`** (critical, by email; once a day for each account and form). Twilio did not open the form a studio fills in inside
  Hone: `form` is `toll_free` (the check of the number) or `business_profile` (the business behind it), `status` is Twilio's answer. The
  studio sees that it can try again later, and its emails go on. 401 or 403: the account's keys or its approval as a provider; 404: Twilio
  has not opened that form for the account; 5xx: Twilio itself.
- **Look at the balance first:** Twilio Console, Hone's account, *Billing*. All subaccounts draw on that one balance. Twilio's pages name no
  error code for an empty balance (read in December 2026), so every refusal is told and the code has to be looked up.
- **How far 20 dollars go** (Twilio's price pages for the US and Canada, November 2026): a toll-free number is 2.15 dollars a month, so 20 dollars
  pay the first month of nine numbers and leave 0.65. The price pages list no fee for the toll-free verification. A text costs 0.0083 and the
  carrier's fee, so one busy studio at its 75 dollar limit needs several top-ups a month. Raise the automatic top-up before the first group
  of studios starts.
