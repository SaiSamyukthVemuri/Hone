# Runbook: Twilio account suspension, and pausing one studio's texts

Hone sends every studio's texts through **one Hone Twilio account**. Each studio has its own Messaging Service and approved number
(HON-93). If one studio's traffic draws carrier filtering or a Twilio compliance action, Twilio may suspend the **whole account**. That
stops every studio's texts, including STOP and HELP replies.

This runbook covers how to:

- see it coming;
- stop one studio quickly;
- stop everything if you must;
- recover in a safe order.

It names environment variables and code paths only. It contains no studio, person, phone number or Twilio identifier, and you must keep
them out of anything you write while following it.

Authority:

- Production writes (the pause command, env changes, deploys) need Sam's per-change authorization.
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
- An account suspension shows up in Hone as every send failing at once with an authentication or account error, across all studios.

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

The pause does **not** cover:

- the owner's sender-setup test text;
- waitlist phone verification (Twilio Verify).

For those, remove the studio from the allowlist (2b), which gates both for every studio.

**Known gap:** the Verify start and the provisioning test text do not read the pause state yet. They will once the allowlist change (#1998) and this change meet. Until then, use the allowlist for those two.

### 2b. Narrow the allowlist (needs a redeploy)

`HONE_SMS_STUDIO_ALLOWLIST` (`lib/sms/studio-allowlist.ts`) is a strict, comma-separated list of studio UUIDs. What unset means
depends on what it gates:

- **Texts from Hone's shared number:** since the shared-sender change (HON-93), unset, empty or malformed refuses every studio.
  Before it, unset or empty kept every studio on the shared number. Either way, never empty or unset it to stop texts: use the
  all-zero value in 2c. A malformed value refuses every studio and raises a critical alert.
- **Verify starts and provisioning test texts:** unset, empty or malformed means no studio is on the list.

It ships with the studio allowlist change (#1998). Until that change is deployed, this lever does not exist.

What the list decides depends on the kind of studio:

- **A studio with an approved sender row of its own** texts from that row. The list does **not** stop its appointment, waitlist
  or join-acknowledgement texts. To stop them, pause the studio (2a): the pause is the only stop that needs no deploy for this
  kind of studio.
- **A studio with no approved row** texts only if it is on the list and its verified payment country is Canada
  (enforced in code) and in `HONE_SMS_SHARED_SENDER_COUNTRIES` (default `CA`). It then texts from Hone's shared number (`TWILIO_FROM_NUMBER`), to phones in
  those countries only (`docs/runbooks/sms-p0-activation.md` §2b). Removing it from the list stops those texts after a redeploy; to
  stop them for every such studio, see the table in 2c. Its emails are
  unaffected. A pause (2a) also stops them, without a deploy.
- **Every studio**: the list still gates provisioning test texts (`adoptExistingStudioSmsSender`, `provisionStudioSmsSender`), and
  Twilio Verify starts (`runStartMobileVerification`) for a studio without its own approved number. A studio with its own approved
  number starts Verify without being listed (Sam, 11 Dec 2026); pause it (2a) to stop that.

To use it:

- Env changes reach a running deployment only after a **redeploy**.
- Afterwards, verify the running deployment rather than assume the change took effect.

### 2c. Is there a global kill switch?

**There is no single hot switch.** A runtime-mutable switch is owner decision D7, which has not been taken (see
`lib/waitlist/mobile-verification/arming.ts`).

The global stop is a pause of every studio with an approved row (2a, no deploy), plus these env changes and a redeploy:

| Stops | Change |
|---|---|
| Texts from Hone's shared number for studios with no approved row, Verify, test texts | set `HONE_SMS_STUDIO_ALLOWLIST` to `00000000-0000-0000-0000-000000000000` (a list naming no real studio) and redeploy, or pause each of those studios (2a, no deploy) |
| Texts from a studio's own approved number | pause that studio (2a); the allowlist does not stop them |
| Waitlist phone verification | unset `HONE_MOBILE_VERIFICATION_LIVE` |
| Owner sender setup (number purchase and adoption, test texts) | unset `HONE_SMS_PROVISIONING_LIVE` |

**Never empty or unset `HONE_SMS_STUDIO_ALLOWLIST` to stop texts.** Before the shared-sender change (HON-93) is deployed, unset or
empty keeps every studio on the shared number. After it, unset or empty refuses every studio, but the production build gate
(`shared-sms-number-env` in `scripts/check-production-env-gates.mjs`) then fails the next production build, and an unset value
raises a critical ops alert at run time. The all-zero value is a well-formed list that names no studio, so it stops shared-number
texts both before and after that change, with no alert and a passing build.

**Do not unset `TWILIO_AUTH_TOKEN` or `TWILIO_ACCOUNT_SID` to stop sending.**

- The inbound STOP/START route (`app/api/twilio/inbound-sms/route.ts`) and the delivery-status route both validate Twilio's signature
  with `TWILIO_AUTH_TOKEN`.
- Without it, STOP webhooks are refused and STOPs stop being recorded.

Preview deployments never send. `outboundSmsFence` in `lib/sms/twilio.ts` blocks sends on any Vercel environment other than production,
unless an operator sets `HONE_SMS_NON_PRODUCTION_SENDS=allow`. Its coverage of Verify and test texts ships with #1998. It covers:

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
- So a STOP or START sent to Hone's shared number acts on the shared number only, never on a studio's own number.

The list is append-only.

### 2e. STOP and START are per number

A STOP blocks texts to that phone from the number it was sent to, and a START to the same number lifts it (Sam, 11 Dec 2026). A STOP
to Hone's shared number does not block a studio's own number, and a STOP to one studio's number does not block another studio.
Waitlist texts follow the same rule: a STOP stops them from that number only, and a START to the same number turns them back on. A STOP whose number is unknown blocks every number and
no START lifts it. When a studio is deleted, a STOP sent to its former number stays keyed to that number and blocks nothing else.

## 3. What clients and studios experience

- **Clients.**
  - Paused or allowlist-removed studio: no texts. Email confirmations and reminders keep going.
  - Account-wide suspension: no texts from any studio. STOP replies may not be answered by Twilio, but the inbound route still records
    every STOP it receives.
  - Waitlist sign-ups that need phone verification cannot verify while Verify is stopped.
- **Studios.**
  - Texts are skipped silently. Practitioners are not shown skip reasons today.
  - An owner setting up a number sees the setup refused while the studio is outside the allowlist or provisioning is off.

## 4. Communication

- Tell Sam first, with:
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
4. Re-arm `HONE_MOBILE_VERIFICATION_LIVE` and `HONE_SMS_PROVISIONING_LIVE` if they were unset, then redeploy.
5. Resume the offending studio last, and only after its campaign is `verified` again and its content issue is fixed:

   ```bash
   node scripts/sms-studio-pause.mjs --studio <studio uuid> --resume --actor <your handle> --reason "<why>"
   ```

6. Watch `sms_delivery_failed` for that studio for the next sends.

## 8. When to move to per-studio subaccounts

This is a product decision for Sam (Privacy review, 6 Dec, §3.4). These are the criteria to bring him:

- Any account-level suspension, or a credible threat of one, caused by a single studio.
- The number of studios grows to the point where one studio's mistake affecting everyone is no longer acceptable.
- A studio's traffic profile differs sharply from the others (volume, purpose, content).

The cost of moving:

- Twilio credentials per subaccount.
- Inbound STOP/HELP signature validation must use the right subaccount's token and fail closed. This is not yet confirmed.
- Number and Messaging Service migration per studio.
