# SMS P0 — production activation and Willow acceptance

**Scope:**
- SMS-00 (#812, migrations `0206` and `0207`);
- SMS-02 (#818, replacing #813);
- SMS-01 (#819, replacing #814, migration `0208`): waitlist invitation texts and recorded consent;
- SMS-04 (migration `0210`): a phone number required on every new public waitlist signup, the version-2 text question, and the one waitlist join acknowledgement text.

**Status (2026-10-10).**
- **Done:**
  - `0206` and `0207` were applied to production (§1);
  - SMS-00 merged as `46a1db9e`;
  - SMS-02 merged and deployed as `1bdc10ba`.
  - Willow's confirmation and 24h/2h reminder switches were already on before SMS-02. SMS-02 changed their send path, not the switches.
  - `0208` was applied and verified on production on 2026-10-10 (§1b), migration-first, before the SMS-01 merge.
  - SMS-01 merged and deployed as `4564383c` (2026-10-10).
  - WAIT #820's `0209` was applied on 2026-10-10 (A1) and #820 merged as `0e16257e`. Production was then merged into the SMS-04 branch, so `0210` is the only pending migration.
  - `0210` was applied and verified on production on 2026-10-11 (A4, §1c), migration-first from #822's reviewed head `3096e1f4`, before the SMS-04 merge.
- **Pending:**
  1. Willow's consent backfill (§5);
  2. the controlled tests (§3);
  3. Willow's waitlist switch (§4);
  4. SMS-04: its merge and deploy (`0210` is applied, §1c).

Every step that touches production — a migration apply, a deploy, a studio switch, a real message — needs the operator's explicit approval **at that step**. Approval of one step is not approval of the next.

Related: [migration-first-process.md](./migration-first-process.md) · [../08_EMAIL_SMS_AND_CRON.md](../08_EMAIL_SMS_AND_CRON.md) · [../10_DEPLOYMENT_AND_ENV.md](../10_DEPLOYMENT_AND_ENV.md)

---

## 0. Order

| # | Unit | Migration | Gate | Status |
|---|---|---|---|---|
| 1 | **SMS-00 (#812)** | `0206`, `0207` | **Migration first:** apply each from the exact reviewed head (§1), then merge. | **Done.** Applied 2026-10-09; merged as `46a1db9e`. |
| 2 | **SMS-02 (#818)**, replacing the closed #813 | none | After SMS-00. A new PR from a new branch, with fresh CI and one exact-head review (operator decision D5(A): a retargeted PR cannot become shepherd-ready). | **Done.** Merged and deployed as `1bdc10ba`. |
| 3 | **SMS-01 (#819)**, replacing the closed #814 | **`0208`** | After SMS-02. **Migration first: apply and verify `0208` (§1b) from the exact reviewed head, then merge and deploy the application.** The new public signup calls `join_new_client_waitlist_with_sms_answer`, which exists only after `0208`, so deploying first makes every durable public waitlist join fail. | **Done.** `0208` applied and verified 2026-10-10; merged and deployed as `4564383c`. |
| 4 | **SMS-04**, required phone and the join text | **`0210`** | After SMS-01 and WAIT #820's `0209`, **both done**: `0209` was applied on 2026-10-10 and #820 merged as `0e16257e`, so `0210` is the only pending migration. **Migration first: apply and verify `0210` (§1c) from the exact reviewed head, then merge and deploy the application.** The new public signup calls `join_new_client_waitlist_with_phone_and_sms_answer`, which exists only after `0210`, so deploying first makes every durable public waitlist join fail. `0208`'s command stays, so the deployed application keeps working (and keeps recording v1) until the new one replaces it. | **`0210` applied and verified 2026-10-11** (A4, from `3096e1f4`). Merge and deploy pending. |
| 5 | **G3: client SMS consent and opt-out guard** (draft, `fix/g3-client-sms-field-guard`) | **`0211`** | Independent of activation; no application change depends on it. **Migration first: apply and verify `0211` from the exact reviewed head, then merge.** The trigger binds only raw member writes to the four client SMS fields, which no screen makes; the public booking command, the public booking action and the STOP route keep working. | **Applied** to production 2026-10-12 from `481e60c6` (migration-first); **not merged**. See the migration ledger. |


| 6 | **SMS-SENDER-REG-01**, per-number US registration evidence | **`0217`** | **Migration first:** after `0216`, apply and verify the exact reviewed source through the approved ordered prefix before its console/readiness callers deploy. Records support evidence only; it neither registers a number nor activates a send path. | Pending-ness is derived below. Hosted apply, provider registration and activation remain separate operator approvals. |
| 7 | **SMS-CLAIM-RECOVERY-01**, definitive unpurchased-claim release and number reservation | **`0226`** | **Migration first:** after `0225`, apply and verify the exact reviewed source before recovery callers deploy. Preserve owner-only release, definitive pre-purchase refusal and provider-resource reconciliation; unknown purchase outcomes are not releasable. Live-number reservation must precede competing claims. | Pending-ness is derived below. No release, purchase, adoption or provisioning is authorized by this row. |
| 8 | **SMS-CAMPAIGN-BINDING-01 (HON-50 G4a)**, recorded Messaging Service/campaign binding | **`0229`** | **Migration first:** after `0228` and the `0217` registration foundation, apply and verify the exact reviewed source before binding/readiness callers deploy. Preserve the sender/number compare-and-set and `0217` snapshot keys; evidence does not activate messaging. | Pending-ness is derived below. Provider observation, campaign configuration and cutover remain separately held. |
| 9 | **SMS-STOP-PREFLIGHT-RECORD-01 (HON-50 G6)**, complete recorded inbound STOP checklist | **`0230`** | **Migration first:** after `0229`, apply and verify the exact reviewed source before recorded-preflight callers deploy. Preserve every prior snapshot key, exact checklist/version and stale-observation refusal. A stored record is not proof of a live provider check unless that check was actually performed. | Pending-ness is derived below. Live inbound/provider checks, sender activation and real messages remain separately held. |
| 10 | **SMS consent renewal**, the first of two releases: clients can agree to texts again | **`0409`, `0410`, `0423`, `0426`, `0427`, `0428`, `0449`, `0458`, `0650`, `0730`, `0731`** | **Migration first:** apply all eleven in number order as one approved package, from an isolated bundle and never from the repository tree (§1d), then merge the application change that offers the renewal. Appointment texts keep today's sender and today's rule. After `0410`, a waitlist invitation to a client whose permission the studio recorded goes by email, not text. After `0650`, setting up a new texting number is refused until the studio has its own provider account. Each rollback refuses for its own reasons only, `0730`'s never refuses, and several delete records without a warning. `0731`'s refuses after one ordinary contact edit (§1d has the table). Before any studio moves to its own number, pass the launch gate (§2a). Rows 10a to 21n describe the files one by one. | Pending-ness is derived below. No studio switch, provider change or real message is authorized by this row. |
| 10a | **Texting self-serve PR1**, consent per studio + phone + purpose, STOP/START keyed (sender number, phone) | **`0409`**, **`0410`** | **Apply first**, in the first step (§1d, and *Two steps* below): apply and verify `0409` then `0410` from the exact reviewed head. The new application requires both phone-wide suppression checks and affirmative evidence for the current client, studio, number and purpose. No appointment text leaves on a row stamp or an incomplete read. STOP remains in force and staff-recorded waitlist invitations go by email until the client personally opts into SMS. | Pending-ness is derived below. Hosted apply is a separate operator approval. |
| 11 | **HON-93, per-studio sender for every appointment and waitlist text** | **`0423`** | **Apply first** (same release): after `0410` and the `0229` campaign binding, apply and verify `0423` (the approved-sender lookup, `service_role` only) from the exact reviewed head. Before it is applied, the deployed send path reads the missing lookup as not applied and uses Hone's shared sender as today; a sender read that FAILS (not merely absent) still sends nothing. After it, a studio with its own sender that is `active` with a `verified` campaign binding for the same number and Messaging Service texts from that sender, whether or not it is on the allowlist. A studio with no such sender texts from Hone's shared `TWILIO_FROM_NUMBER` only if it is listed in `HONE_SMS_STUDIO_ALLOWLIST` and not paused; otherwise it sends no SMS and its email is unaffected. STOP and START are read for the number the text is sent from. | Pending. |
| 12 | **HON-93, consent renewal read and practitioner-requested source** | **`0426`** | **Apply first** (same release): after `0423`, apply and verify `0426` from the exact reviewed head. Before it is applied the deployed code reads consent without `last_version` and decides no renewal. It redefines `sms_send_permission_facts` (adds `last_version` per consent) and adds `record_sms_consent`'s 7-argument form carrying the consent source; the 6-argument form stays as a wrapper that records `public_booking`, so a booking on the earlier code still records consent while `0426` is applied ahead of the deploy. | Pending. |
| 13 | **HON-93, studio SMS pause and Hone's platform numbers** | **`0427`** | **Apply first** (same release): after `0426`, apply and verify `0427` from the exact reviewed head. Before it is applied the deployed code reads the missing pause and legacy-sender functions as not paused and no legacy sender. It adds the operator pause (`set_studio_sms_pause`, `studio_sms_pause_state`, `service_role` only; history in `studio_sms_pause_events`), makes `resolve_approved_studio_sms_sender` return no sender for a paused studio, and adds the platform-number list (`sms_platform_numbers`) whose trigger refuses Hone's own number or Messaging Service as a studio sender. STOP and START are per sending number (owner decision, 11 Dec 2026): a STOP to the shared number blocks the shared number only. Apply it BEFORE any studio moves from the shared number to its own. Then pass the **launch gate (§2a)** before the first studio is provisioned. See `docs/runbooks/sms-account-suspension.md`. | Pending. |
| 14 | **HON-93, a waitlist client chooses texts or email only** | **`0428`**, **`0476`** | **Apply first.** After `0427`, apply and verify `0428`, then apply and verify `0476` before merging. Use the approved out-of-order package and signed evidence for both versions on the exact head. Verify the service-only sender lookup. A different sender must leave that invitation email only. Keep the choice page and studio sender changes on hold until both reads pass. Owner decision, 7 Dec 2026: a STOP stays suppressed; only the client's own START to the studio's number lifts it for that number, and a Verify code is never sent to a suppressed number. `0428` records the client's choice from an emailed link (`waitlist_sms_reconsent_attempts`, `waitlist_sms_reconsent_events`, append-only; `service_role`-only functions): texts (START, then a code) or email only. The page and its answers are the same whether or not the number sent STOP. Email only skips that entry's waitlist texts; the invitation email always goes. **Rollback limit:** an application older than this release does not read the choice, so it would text an entry that chose email only. Before rolling the application back past this release after `0428` is applied, count `waitlist_sms_reconsent_events` rows whose choice is email only (read-only); if any exist, pause each of those studios with the operator pause (`set_studio_sms_pause`) first. The studio's own waitlist text setting is not enough: its owner can turn it back on. Rolling `0428` itself back is refused (55000) until those studios are paused. The wording is a placeholder pending copy approval. | Pending. |
| 15 | **HON-93, owner number setup: consent record, confirmed texting identity and test-number result** | **`0429`** | **Apply first** (same release): after `0427`, apply and verify `0429` from the exact reviewed head. It adds the append-only owner-consent record and its writer, the studio's confirmed texting name and HELP contact that writer sets, and the short-lived record of a Twilio Verify result for the owner's test number (no code is stored), all `service_role` only. It redefines `sms_help_studio_for_number` so a HELP reply names the confirmed texting name and gives only a confirmed HELP contact. Deploying without it makes the picker refuse every setup (the consent write and the verification record fail), which is the safe direction. | Pending. |
| 16 | **HON-219, a toll-free number is approved by its toll-free verification** | **`0458`** | **Apply first** (same release): after `0429`, apply and verify `0458` from the exact reviewed head. It redefines `resolve_approved_studio_sms_sender` with one added branch: an active sender whose number is toll-free is approved once its `0217` `toll_free_verification` row for that sender and that number is `approved` (the campaign branch and the pause are unchanged). It lets a `rejected` registration carry its carrier codes, and restates `0217`'s writer with only that input check changed, `service_role` only. The campaign sweep then records each toll-free sender's verification. Deploying without it leaves every toll-free sender unapproved (those studios send email only) and the sweep's write of a rejection with codes is refused, which is the safe direction. | Pending. |
| 17 | **HON-219, a toll-free number waits for its verification, then starts on its approval** | **`0463`** | **Migration first:** after `0458`, apply and verify `0463` from the exact reviewed head, then merge and deploy. It adds the sender status `awaiting_verification` (a bought toll-free number, in the studio's own Messaging Service, with no lease and no test text) and `carrier_verified_at`, which 0191's readiness check accepts as the proof for a toll-free number only; `park_studio_sms_toll_free_for_verification` and `activate_verified_studio_sms_sender`, `service_role` only; and the sweep batch also picks waiting senders. The application uses what it adds, so it is apply-first. Applying it before the application ships changes nothing for the current application: no sender is ever parked in the new status, and the sweep batch returns the same senders. | Pending. |
| 18 | **HON-219, a registered business verifies its own business profile** | **`0464`** | **Migration first:** after `0463`, apply and verify `0464` from the exact reviewed head, then merge and deploy. It adds `studio_sms_customer_profiles` (one Twilio secondary customer profile per studio; `service_role` select only) and its one writer `record_studio_sms_customer_profile`, `service_role` only, which never replaces a studio's profile with another. The application uses what it adds, so it is apply-first. Applying it before the application ships changes nothing for the current application, which never reads the table. | Pending. |
| 19 | **Allowlist alarm daily claim (HON-93)**, one operator alert per studio per UTC day | **`0513`** | **Migration first:** apply and verify the unique index on `ops_alerts` before the alarm change deploys. Until then the alarm keeps its read-then-insert check. The apply refuses if two alarms for one studio already exist on one UTC day. No row changes. | Pending-ness is derived below. Hosted apply is a separate operator approval. |
| 20 | **HON-93, requests for Hone's shared number (used no more)** | **`0576`** | **Migration first,** because later files build on it. Row 21e replaced the request and the approval: no screen writes one, and an old approval turns no text on. The table stays as a record. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21 | **HON-93, the Twilio account that owns each sender is stored** | **`0650`** | **Migration first:** after `0576`, apply and verify `0650` from the exact reviewed head, then merge and deploy. It adds `studio_twilio_accounts` (one Twilio subaccount for each studio, under Hone's commercial account) and three columns on `studio_sms_senders`: `account_owner` (`legacy` or `hone`), `account_sid` and `account_country`. Every sender that holds a number when it is applied becomes `legacy`; the database writes the owner of every later one when a claim is made, and never changes it. Before the apply, run the two counts of §2e and stop when a row is not expected. From the apply on, a studio without a subaccount of its own cannot begin to set a number up, so the application before this release cannot buy one that nobody would own; its owner sees that the set-up did not start. The application before this release never reads these and goes on as before; a studio on the shared number has no sender row and is not touched. Its way back is refused while a `hone` sender or a subaccount exists. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21b | **HON-93, what texting costs and the limits that stop it** | **`0660`** | **Migration first:** after `0650`, before the merge. It adds three tables and six commands and changes nothing that exists; the application before this release never reads them. The application of this release sends no text from a studio's own subaccount without them. The listed studio, and every studio's own number on the older account, are not counted and have no limit; `0663` counts the other studios on the shared number. Its way back comes before `0650`'s, and is refused once a part was counted or a cost was read. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21c | **HON-93, texting starts without a person at Hone** | **`0661`** | **Migration first:** after `0660`, before the merge. It adds two tables and six commands and changes nothing that exists. The moment it is applied is the cut-off: a studio created before it gets no email about setting up texts, so neither the apply nor the deploy sends anything to a studio of today. Its way back is refused once an email was opened or an owner stopped the reminders. | Pending-ness is derived below. Hosted apply is a separate owner approval, and so is the wording of the emails. |
| 21d | **HON-93, the texts an owner chose start with the approval** | **`0662`** | **Migration first:** after `0661`, before the merge. It adds one table, four functions and one trigger on the studios' own numbers. It switches nothing on when it is applied, and only a studio created after `0661` can record a choice. Its way back is refused while a choice waits for the approval. | Pending-ness is derived below. Hosted apply is a separate owner approval, and so is the wording of the emails. |
| 21e | **HON-93, a Canadian studio texts from the shared number by itself** | **`0663`** | **Migration first:** after `0662`, before the merge. It adds three tables, one rule (`shared_texting_state`) and one switch for the whole of Canada, which is closed. Nobody texts by this rule until the owner opens the switch at `/admin/texting`. The first opening writes down the studios that exist at that moment (`studios_made_before` of `0661`) and starts none of them: the page must say 0 studios. The database's own trigger turns confirmations and 24-hour reminders on only for a Canadian studio made after the first opening. The application of this release sends from the shared number for a listed studio only while `0663` is missing. Its way back is refused once an owner agreed or a text was counted. | Pending-ness is derived below. Hosted apply is a separate owner approval, and so is the opening. |
| 21f | **HON-214, no second text to a number a US carrier refused** | **`0449`** | **Apply first** (same release). It needs only objects that are hosted already, so it takes its place in number order. Twilio reports error 30034 after it has billed the text; `0449` keeps that sender and a digest of that number, and every later text of the studio from that sender to that number is held back before it is sent or billed. A block is no opt-out and changes no consent. **A block has no end:** when a sender is registered with the US carriers later, somebody has to remove its old blocks, or those numbers stay without texts. If the application is live first, it reads the missing command as "not blocked" and sends as before. Nothing is backfilled. Its way back is refused while blocks exist, unless their exact count is confirmed. | Pending-ness is derived below. Hosted apply is a separate owner approval. |

| 21g | **The Privacy Policy and the SMS Terms get a day of their own** | **`0664`** | **Migration first:** after `0596` and `0663`, before the merge. It adds the later day to the versions the database accepts. The day in the file, on the pages and in `lib/legal/policy-dates.ts` is the day of the merge; `scripts/set-policy-publish-day.mjs --privacy` sets all of them, and `--privacy-check` stops the release on any other day. On the way back the application goes first. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21h | **The notices about setting up texts are the owner's** | **`0720`** | **Migration first:** after `0568` and `0664`, before the merge. It adds the three notice types of the texting set-up to the two rules of `0568`, and refuses to commit when those rules are not exactly the ones `0568` wrote. It changes no row. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21i | **HON-214, no text for 90 days to a number that can't receive any** | **`0721`** | **After `0449`, before its application.** Twilio reports error 30006 for a landline or a carrier that it can't reach, after it has billed the text. `0721` lets the table of `0449` keep such a number too, for every sender of the studio. The studio's owner reads it on the visit and on the client's overview. The block and the line end when the client gets another number, or 90 days after the last 30006. 30005 blocks nothing, because it can be a phone that is off. Without it the application treats a 30006 as it does today. Its way back goes before the one of `0449` and is refused while there are 30006 rows, unless their exact count is confirmed. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21j | **HON-93, a studio's own number needs a plan** | **`0722`** | **Migration first:** after `0458`, `0650` and `0663`, before the merge, and before the first US studio may text. A number in an account that Hone opened texts only while the studio's plan runs, by the same function as the shared number (`studio_has_running_plan`): a paid plan or an accepted agreement, with the same days of grace as in billing. A number of the older account is not asked. The texts stop and start again with the plan, and STOP, START and HELP go on. The studio's page then says that texts come with a plan, and `/admin/texting` says "Number costs money, studio has no plan". Nothing gives a number back by itself: that is a step at Hone with its own approval. If the application is live first, `/admin/texting` says for each such studio that its state could not be read. Its way back lets these numbers text without a plan again, and goes before the ways back of `0663` and `0650`: with `0663` taken back first, a number that needs a plan sends nothing, because nobody can read the plan. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21k | **HON-93, a limit on how many numbers Hone buys** | **`0723`** | **Migration first:** after `0191`, `0605`, `0650` and `0660`, before the merge, and before `TWILIO_HONE_REGISTRATION_ENABLED` opens. Right before each purchase Hone asks the database, one purchase at a time: a current paid plan for the one designated US studio, no plan override, at most 5 numbers in 24 hours, and at most 25 held. A second try of the same request counts once. A refused studio keeps its details and its chosen number and can press again. How to change the limits: sms-account-suspension.md, §13. Without the file nothing is bought, because an answer that can't be read buys nothing. Its way back goes before the one of `0660` and is refused once a number was bought. **After the first bought number `0723` is not taken back:** the way back is then the older application with `TWILIO_HONE_REGISTRATION_ENABLED` off, and the file stays. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21l | **HON-219, shared STOP origin** | **`0730`** | **Migration first.** After `0426`, `0427`, `0428`, `0449`, `0458` and `0650`. Reverse `0730` before removing a dependency in rehearsal. Rehearse both orders of two independent STOPs and each START direction. A copied STOP still blocks the new number. An independent STOP or uncertain origin keeps the shared number blocked. |
| 21m | **A timed reminder belongs to one start time** | **`0507`** | **Migration first.** Pause and let both reminder workers finish before the apply and keep them paused until the new application is live. Each 24-hour and two-hour reminder, by text and by email, is claimed for the start it was made for, and a staff change of time rearms only those four. It replaces the function that moves an appointment and refuses to apply when that function is not the reviewed one. A worker of the older application can still claim a new start. Its way back is refused once a timed reminder or a rearmed appointment exists. It stops the reminder emails of every studio, not only texts, while the workers are paused, and it closes a reminder that already failed: see *Two steps* below. Apply it directly before `0737`. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21n | **Clients renew their own agreement to appointment texts** | **`0731`** | **Migration first.** After `0409`, `0426`, `0471` and `0730`. A client can agree again to texts from their own signed-in page. A changed contact retires an old link. No old agreement is inferred and no client starts to get texts by the apply. Its way back is refused once a renewal or a changed contact is recorded. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21o | **HON-93, which US studios may set up a number, and who pays** | **`0732`** | **Migration first.** After `0191`, `0427`, `0429`, `0576`, `0605`, `0650`, `0660`, `0663`, `0722` and `0723`. It adds an append-only record of operator decisions and of number orders. The record is empty after the apply, which keeps the earlier single-studio pilot. Buying, filing and sending each stay closed by default. No role of the application can add a decision. Its way back is refused once a decision or an order exists. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21p | **HON-93, Canadian studios are admitted to the shared number in steps** | **`0733`** | **Migration first.** After `0663`, and in one release with `0732`. The mode after the apply is `legacy`, which keeps the rule of row 21e. An operator can later limit new studios to a named list or open it to all. Studios that already text by the rule keep it. Its way back is refused once a mode or a list is set. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21q | **HON-248, texts about a cancelled or moved appointment** | **`0734`** | **Migration first.** After `0220`, `0427`, `0449`, `0650`, `0721`, `0730` and `0731`. Both switches of a studio are off after the apply, and a client must agree to these texts separately. Existing appointments are not filled in. The emails about a change stay. Its way back is refused once a switch, an agreement or a text exists. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21r | **Owners see what became of their texts and emails** | **`0735`** | **Migration first.** It adds one read for the studio's owner of the last 14 days, without message text, client or provider ids. It writes nothing. Take the application back before its way back. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21s | **One delivery slot for each client email about a visit or the waitlist** | **`0736`** | **Migration first, for every studio, also those without texts.** After `0212`, `0221`, `0409`, `0449`, `0471`, `0730`, `0731`, `0734` and `0735`. The new application asks for a slot before it sends a confirmation, a cancellation, a change of time or a waitlist email. If the application is live without it, these emails are held back. Its way back is refused once a slot was used, and already once a client was sent a portal link: each new link records the contact it was made for (`notice_contact_revision`). Expect that within minutes of the apply. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21t | **A STOP on the shared number also holds for the studio's own number** | **`0737`** | **Migration first.** After `0458`, `0507` and `0734`. When a studio's own number is approved, the STOPs on the shared number are copied to it if the studio may have texted before. A lost reply or an open attempt now counts as texted. Nothing is copied again for a number that is approved already. Its way back keeps every STOP. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21u | **HON-257, a signed STOP is recorded in one step** | **`0738`** | **Migration first.** After `0737`. The STOP and the mark on the client are saved together, and a STOP that could not be saved in full keeps blocking texts until it is repaired. Nothing is filled in. Its way back is refused while such a record exists. | Pending-ness is derived below. Hosted apply is a separate owner approval. |
| 21v | **One US texting pilot that Hone pays for** | **`0740`** | **Migration first.** After `0409`, `0426`, `0429`, `0507`, `0660`, `0662`, `0730`, `0731`, `0732`, `0734` and `0738`. It offers, buys, files and sends nothing. An offer is an operator decision with its own approval. Deploy it together with the application of this release, never with a reminder worker that knows only `0507`. Its way back is refused once an offer exists. | Pending-ness is derived below. Hosted apply is a separate owner approval. |

**Two steps (rows 10 to 21v), in this one order.** The first step is #2776: eleven files, with no change to what the application does. The second is the texting release, #2421: the other 24 files and the application that uses them. The second has two parts, so that the reminder workers stand still for four files only.

1. **First step, with the workers running, apply 11 files:** `0409`, `0410`, `0423`, `0426`, `0427`, `0428`, `0449`, `0458`, `0650`, `0730` and `0731`. How: §1d. Then #2776 merges. Today's application keeps booking, reminding and taking STOPs after them (rehearsed, §9). Days may pass before the next step, but first read *What changes for studios* below.
2. **Right before the second step, repeat the STOP copy** of §1d, with its own approval.
3. **Second step, with the workers running, apply 20 files:** `0429`, `0463`, `0464`, `0476`, `0513`, `0576`, `0660`, `0661`, `0662`, `0663`, `0664`, `0720`, `0721`, `0722`, `0723`, `0732`, `0733`, `0734`, `0735` and `0736`. Use an isolated bundle as in §1d: what production has by then, plus these. Today's application still works after them, and staff can still move and cancel visits (rehearsed, §9). `0664` fixes the day of the release, see below. Choose a quiet time. `0734` makes bookings, moves and cancellations wait for the moment it runs. If the push stops with `40P01` or `55P03`, that file changed nothing: do a new dry run, check that it lists exactly the files that are left, and run the same push again. Any other error: **stop and report it**.
4. **Pause both reminder workers and wait until a run that has started is done.** Both are one job outside this repository, the one that calls `/api/cron/appointment-reminders` every 15 minutes. Turn that job off.
5. **With the workers paused, apply 4 files:** `0507`, `0737`, `0738` and `0740`. `0737`, `0738` and `0740` need `0507` or each other, so none of them can go earlier.
6. Read the 24 versions back, post the signed `hone/production-apply` status on the same commit and edit the PR description, which starts a new `production apply evidence` check. No other check runs again. Merge, and wait until the production deployment is live.
7. Turn the job on again. Read one complete run on the admin page, then do §6.

No file of the second step has to go before one of the first: where two files change the same function, the later number is still applied later. Both orders give the same tables, functions, rules and rights on a local copy of production's database; only the place of the column `carrier_verified_at` within its table differs, and nothing reads columns by place.

If the deployment cannot go live, keep the workers paused and repair the deployment. Resume them on the older application only through the rollback of §2d, where all texting is off first: the way back of `0507` is refused as soon as a visit is moved.

**What the pause costs.** The job sends the 24-hour and two-hour reminder **emails** of every studio, also of studios that never text, and the texts. It sends the alerts about new leads too. Nothing catches up on the emails: a two-hour email goes out only while the visit is 105 to 135 minutes away, and a 24-hour email only while it is 23 to 25 hours away. A pause of more than about 15 minutes can lose two-hour emails, and one of more than about 1 hour 45 minutes can lose 24-hour emails. Count them first (§0a), and choose a time with few visits. Before step 4 have everything of step 6 ready: checks green on the exact commit, approvals given, the time the last production deployment took known. The pause lasts four files plus step 6.

**A reminder that already failed is not tried again.** `0507` cannot know what an earlier attempt did, so it closes every reminder that was tried or claimed for its present start time. Count them in §0a.

**What changes for studios.** After the first 11 files today's application no longer sends a waitlist text on a permission that the studio recorded for a client. Everybody else is texted as before until the new application is live. From then on a client gets texts only with a recorded number and wording. During any interval on the older application, apply the older-build safeguards in §7 to all affected studios. That application trusts client stamps and can send to a changed number. Hold cutover if those safeguards would disrupt existing delivery. Verify continuity, reconcile the window in §6 and verify all other release gates before deployment.

**The day of the Privacy Policy and the SMS Terms** is the day of the release. As the last change before the approval request, on that day, run `node scripts/set-policy-publish-day.mjs --privacy YYYY-MM-DD` and commit. Run `node scripts/set-policy-publish-day.mjs --privacy-check` directly before the first file of the second step and again before the merge. It stops unless the pages and `0664` name today, Toronto time. Once `0664` is applied its day is fixed, so apply and merge on the same day. The production build cannot check this: it also runs on every later day, and a failed build here would only make the pause longer.

**The two switches for US numbers.** Until all 35 migrations through `0740` have passed isolated rehearsal, been approved, applied and verified, and this application is live with checks on both senders, `TWILIO_HONE_REGISTRATION_ENABLED` and `TWILIO_HONE_SENDING_ENABLED` stay off. Registration requires separate owner approval for one designated paying US studio. The single canonical studio ID in `HONE_SMS_OWN_NUMBER_STUDIOS` limits entry. It grants no free plan. A purchase, a filing and live sending require separate approvals. Keep the existing Canadian sender, switches and allowlist intact. Do not send until the exact number is verified and the checks in §2d pass.

After the same deploy, also count the STOPs that the older application took and the ledger does not have: §6, *STOPs the older application took*.

**Historical consent before applying `0409`.** The owner approved qualification on 30 December. Preserve proof tied to the same studio, client, purpose and current number. The old booking stamp alone has no agreed number. No conversion runs. Reformatting a number retains a binding. Changing or removing it retires the binding even if the previous number returns. Keep STOPs. Use email until personal reconfirmation. Run §6 for every affected studio. Report potential lost deliveries, due reminders and missing email coverage before requesting the production window. A loss is a stop condition.

**Whether a migration is still pending is DERIVED, never restated:** run `npm run migration:state` on the head. A unit's migration-first gate holds while it reads **MIGRATION-FIRST PENDING** for that unit's migration.

Merging and deploying the five original units (rows 1–5) **sends nothing new by itself**:
- every new path is behind a studio switch that defaults off;
- every recipient must have recorded consent and no STOP. For prospects verification is optional (§5);
- non-production deployments are fenced.

## 0a. Counts before the release window (read-only)

Run these on production with the release's own approval for a read, before the first file is applied. Each one reads only and returns
only counts: no name, phone, email or id. They need nothing from this release. Put the results in the approval request.

**Reminders the pause would hold.** Set the two times to when the workers stop and when they start again. An email in
`lost_at_most` is not sent later by anybody; the count assumes the worst moment between two runs of the job. The texts are the most that could be due:
quiet hours can move a text, and not every client may be texted. Choose the window with the lowest `lost_at_most`.

```sql
with pause as (select '<pause start>'::timestamptz as p, '<pause end>'::timestamptz as r, interval '15 minutes' as tick),
kinds(channel, kind, opens, closes) as (values
  ('email', '24h', interval '25 hours', interval '23 hours'), ('email', '2h', interval '135 minutes', interval '105 minutes'),
  ('text', '24h', interval '35 hours', interval '14 hours'), ('text', '2h', interval '5 hours', interval '-15 minutes')),
due as (
  select k.channel, k.kind, a.starts_at - k.opens as opens, a.starts_at - k.closes as closes
    from kinds k cross join public.appointments a
    join public.studios s on s.id = a.studio_id
    join public.clients c on c.id = a.client_id and c.studio_id = a.studio_id
   where a.status = 'confirmed' and c.archived_at is null
     and case k.channel || k.kind
           when 'email24h' then s.send_24h_reminders and a.reminder_24h_sent_at is null and coalesce(c.email, c.pending_email, '') <> ''
           when 'email2h' then s.send_2h_reminders and a.reminder_2h_sent_at is null and coalesce(c.email, c.pending_email, '') <> ''
           when 'text24h' then s.send_24h_sms_reminders and a.sms_reminder_24h_sent_at is null and c.sms_consent_at is not null
           when 'text2h' then s.send_2h_sms_reminders and a.sms_reminder_2h_sent_at is null and c.sms_consent_at is not null
         end)
select k.channel, k.kind, count(d.opens) filter (where d.opens < pause.r and d.closes > pause.p) as due_in_the_pause,
       case k.channel when 'email' then count(d.opens) filter (where d.opens > pause.p - pause.tick and d.closes < pause.r + pause.tick) end as lost_at_most
  from pause cross join kinds k left join due d on d.channel = k.channel and d.kind = k.kind
 group by k.channel, k.kind order by k.channel, k.kind;
```

**Reminders that already failed once.** `0507` closes each of these for its present start time, so nobody tries it again. Only a change of
time opens it. Phone or email these clients yourself if the number is small.

```sql
select v.channel, v.kind, count(*) filter (where v.attempts > 0) as failed_before, count(*) filter (where v.attempts = 0) as claimed_without_a_result
  from public.appointments a
  cross join lateral (values
    ('email', '24h', a.reminder_24h_sent_at, a.reminder_24h_claimed_at, a.reminder_24h_send_attempts, interval '23 hours'),
    ('email', '2h', a.reminder_2h_sent_at, a.reminder_2h_claimed_at, a.reminder_2h_send_attempts, interval '105 minutes'),
    ('text', '24h', a.sms_reminder_24h_sent_at, a.sms_reminder_24h_claimed_at, a.sms_reminder_24h_send_attempts, interval '14 hours'),
    ('text', '2h', a.sms_reminder_2h_sent_at, a.sms_reminder_2h_claimed_at, a.sms_reminder_2h_send_attempts, interval '-15 minutes')
  ) as v(channel, kind, sent, claimed, attempts, closes)
 where a.status = 'confirmed' and a.starts_at - v.closes > now() and v.sent is null and (v.attempts > 0 or v.claimed is not null)
 group by v.channel, v.kind order by v.channel, v.kind;
```

**What would stop `0458`.** It stops when both counts are above 0: a studio already has an approved toll-free number, and a STOP from before this
release is not tied to a number yet. Then run `attribute_legacy_sms_stops` after `0427` and before `0458` (§2a). Nothing is lost when it
stops: the file is rolled back whole.

```sql
select (select count(*) from public.studio_sms_senders s
         where s.status = 'active' and s.messaging_service_sid is not null and s.phone_number ~ '^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$'
           and exists (select 1 from public.studio_sms_sender_registrations r
                        where r.sender_id = s.id and r.studio_id = s.studio_id and r.phone_number = s.phone_number
                          and r.kind = 'toll_free_verification' and r.status = 'approved')) as approved_toll_free_numbers,
       (select count(*) from public.clients c where c.sms_opted_out_at is not null and c.sms_opt_out_source = 'twilio_stop' and c.phone is not null)
     + (select count(*) from public.new_client_waitlist_entries w where w.sms_opted_out_at is not null and w.sms_opt_out_source = 'twilio_stop' and w.phone is not null)
         as stops_without_a_number;
```

**Clients who would lose their texts.** One row per studio with a texting switch on, without its name. The new application texts a client only when it has a
recorded number and wording. Before this release nobody has that, so every client here goes back to email until they agree again in
person. A client in `without_email` would get nothing.

```sql
select row_number() over (order by count(*) desc) as studio, count(*) as lose_texts, count(*) filter (where not c.has_email) as without_email,
       count(*) filter (where c.upcoming) as with_a_visit_ahead, count(*) filter (where c.upcoming and not c.has_email) as with_a_visit_ahead_without_email
  from public.studios s
  join lateral (
    select coalesce(k.email, k.pending_email, '') <> '' as has_email,
           exists (select 1 from public.appointments a where a.client_id = k.id and a.studio_id = s.id and a.status = 'confirmed' and a.starts_at > now()) as upcoming
      from public.clients k
     where k.studio_id = s.id and k.archived_at is null and k.sms_phone is not null and k.sms_consent_at is not null and k.sms_opted_out_at is null
  ) c on true
 where s.send_confirmation_sms or s.send_24h_sms_reminders or s.send_2h_sms_reminders or s.send_waitlist_invitation_sms
 group by s.id order by studio;
```

## 1. Apply `0206` (operator) — DONE 2026-10-09, with `0207`

**Done.** `0206` was applied from the reviewed #812 head on 2026-10-09, and `0207` (the serialized invitation claim) from `2998b6a3` the same night. Both are recorded in `docs/production/migration-state.json` and the ledger. The steps are kept as the record of what was run.

1. Re-run `npm run migration:state` on the reviewed head. Repo max `0206`, hosted `0205`, **MIGRATION-FIRST PENDING**.
   - SMS-00's `0206` landed first. The parked WAIT-v4 PR0 candidate's local-only `0206` was never pushed and holds no claim, so it re-derives its number.
2. Confirm the linked project ref is the production Hone project, as in `migration-first-process.md`.
3. Apply, then verify on production:

```sql
select max(version) from supabase_migrations.schema_migrations;            -- '0206'
select relrowsecurity from pg_class where oid = 'public.sms_outbound_messages'::regclass;  -- true
select count(*) from pg_policies where tablename = 'sms_outbound_messages';                -- 0
select has_table_privilege('authenticated','public.sms_outbound_messages','SELECT'),
       has_table_privilege('service_role','public.sms_outbound_messages','SELECT');        -- false, false
select has_function_privilege('authenticated','public.settle_sms_message(uuid,text,text,integer,text)','EXECUTE'),
       has_function_privilege('service_role','public.settle_sms_message(uuid,text,text,integer,text)','EXECUTE'); -- false, true
select count(*) filter (where send_waitlist_invitation_sms) from public.studios;            -- 0
```

4. In the **same change**, record the apply: `docs/production/migration-state.json` (`hosted_migration_max` → `0206`) and the ledger's current block.

## 1b. Apply and verify `0208` (operator) — BEFORE the SMS-01 merge and deploy — DONE 2026-10-10

**Done.** Applied on 2026-10-10 from the reviewed #819 head `82d2ef1a`, and verified read-only. It is recorded in `docs/production/migration-state.json` and the ledger. The steps are kept as the record of what was run.

`0208_waitlist_sms_consent_practitioner_and_signup_answer.sql` is forward-only and writes no data. It is safe with the application already deployed: everything it adds is nullable or new, and that application calls neither of its commands. It must be applied **before** SMS-01's application deploys, because that application's signup calls `join_new_client_waitlist_with_sms_answer`.

1. **Derive the state.** On the exact reviewed head, run `npm run migration:state`. Expect repo max `0208`, hosted `0207`, **MIGRATION-FIRST PENDING**, next free `0209`.
2. **Use a throwaway worktree.** Work in a detached worktree at that head, never a shared checkout. Run `supabase link --project-ref alhhybgqdmcdyzpybykj`, then confirm `supabase/.temp/project-ref` and the project name **Hone**, never Hone Staging, as `migration-first-process.md` describes.
3. **Check the file.** Its sha256 must equal the value recorded in the reviewed PR.
4. **List the migrations.** `supabase migration list --linked` must show `0208` as the only local-only row, and no remote-only row.
5. **Dry-run.** `supabase db push --linked --dry-run` must list exactly `0208_waitlist_sms_consent_practitioner_and_signup_answer.sql`.
6. **Preflight (read-only).** The count of entries with `sms_consent_source = 'practitioner'` must be 0; otherwise 0208's own preflight refuses. Note the consents and entries totals.
7. **Apply once.** Run `supabase db push --linked --yes`, with no `--include-all`. Capture the exit code and the apply window.
8. **Verify on production (read-only):**

```sql
select max(version) from supabase_migrations.schema_migrations;                       -- '0208'
select count(*) from supabase_migrations.schema_migrations where version = '0208';   -- 1
select count(*) from information_schema.columns
 where table_schema = 'public' and table_name = 'new_client_waitlist_entries'
   and is_nullable = 'YES'
   and column_name in ('sms_consent_recorded_by_practitioner_id', 'sms_consent_scope',
                       'sms_consent_evidence_ref', 'sms_consent_given_on');           -- 4
select pg_get_functiondef('public.new_client_waitlist_entries_transition_guard()'::regprocedure)
       ~ 'may not be replaced or cleared';                                            -- true (write-once)
select has_function_privilege('anon','public.join_new_client_waitlist_with_sms_answer(uuid, text, text, text, boolean, boolean)','EXECUTE'),
       has_function_privilege('service_role','public.join_new_client_waitlist_with_sms_answer(uuid, text, text, text, boolean, boolean)','EXECUTE');  -- false, true
select has_function_privilege('authenticated','public.record_waitlist_sms_consent_by_practitioner(uuid, uuid, uuid, text, text, boolean, date)','EXECUTE'),
       has_function_privilege('service_role','public.record_waitlist_sms_consent_by_practitioner(uuid, uuid, uuid, text, text, boolean, date)','EXECUTE');  -- false, true
select count(*) from public.new_client_waitlist_entries where sms_consent_source = 'practitioner';  -- 0
select count(*) filter (where send_waitlist_invitation_sms) from public.studios;     -- 0
```

   The consents and entries totals must match step 6, and every studio's SMS switches must be unchanged.
9. **Clean up.** Remove `supabase/.temp`, then delete the worktree.
10. **Record it in a change on the SMS-01 PR:** `docs/production/migration-state.json` (`hosted_migration_max` → `0208`) and the ledger's current block, giving PARITY and next free `0209`. That moves the PR head, so it needs fresh CI and an exact-head review before the merge approval.

## 1c. Apply and verify `0210` (operator) — AFTER WAIT #820's `0209`, BEFORE the SMS-04 merge and deploy — DONE 2026-10-11

**Done.** Applied on 2026-10-11 (A4) from the reviewed #822 head `3096e1f4`, and verified read-only. It is recorded in `docs/production/migration-state.json` and the ledger. The steps are kept as the record of what was run.

`0210_sms_waitlist_join_acknowledgement.sql` is forward-only and writes no data. It adds:
- the signup command `join_new_client_waitlist_with_phone_and_sms_answer`, which requires a phone and records v2;
- the join-text claim `claim_waitlist_join_ack_sms`;
- the ledger's fifth purpose, with its subject column, checks and once-per-entry index;
- the widened wording-version check (v1 or v2).

`0208`'s signup command is kept, so the deployed application keeps working through the apply.

1. **Order (done).** `0209` was applied on 2026-10-10 and #820 merged as `0e16257e`. Production was then merged into the SMS-04 branch, whose census must read hosted `0209` and repo max `0210`, with only `0210` pending.
2. **The same procedure as §1b**, steps 2 to 9:
   - a throwaway worktree at the exact reviewed head;
   - the linked project confirmed as **Hone** (`alhhybgqdmcdyzpybykj`);
   - the file's sha256 equal to the reviewed value;
   - `supabase migration list --linked` showing `0210` as the only local-only row;
   - a dry run listing exactly `0210_sms_waitlist_join_acknowledgement.sql`;
   - one `supabase db push --linked --yes`, with no `--include-all`;
   - read-only verification, then clean-up.
3. **Verify (read-only):**

```sql
select max(version) from supabase_migrations.schema_migrations;                       -- '0210'
select has_function_privilege('anon','public.join_new_client_waitlist_with_phone_and_sms_answer(uuid, text, text, text, boolean, boolean)','EXECUTE'),
       has_function_privilege('service_role','public.join_new_client_waitlist_with_phone_and_sms_answer(uuid, text, text, text, boolean, boolean)','EXECUTE');  -- false, true
select has_function_privilege('authenticated','public.claim_waitlist_join_ack_sms(uuid, uuid)','EXECUTE'),
       has_function_privilege('service_role','public.claim_waitlist_join_ack_sms(uuid, uuid)','EXECUTE');  -- false, true
select pg_get_constraintdef(oid) from pg_constraint
 where conname = 'new_client_waitlist_entries_sms_consent_text_version_check';      -- v1 or v2
select count(*) from public.sms_outbound_messages where waitlist_entry_id is not null;  -- 0
select count(*) filter (where send_waitlist_invitation_sms) from public.studios;     -- unchanged
```

   The entries and consents totals, every studio's SMS switches and the ledger row count must be unchanged.
4. **Record it in a change on the SMS-04 PR:** `docs/production/migration-state.json` (`hosted_migration_max` → `0210`) and the ledger's current block. That moves the PR head, so it needs fresh CI and an exact-head review before the merge approval.

## 1d. Apply the eleven text-consent migrations (operator) — BEFORE the change that offers the renewal

`0409`, `0410`, `0423`, `0426`, `0427`, `0428`, `0449`, `0458`, `0650`, `0730` and `0731`, in that order, as one approved package.

1. **Count first, read-only.** Run the four statements of `scripts/ops/sms-consent-before-apply-checks.sql` one at a time. They return counts only.
   - **Approved senders and STOPs to copy.** If `approved_toll_free` and `stops_to_copy` are both above 0, **do not start**: `0458` refuses (`55000`, `run attribute_legacy_sms_stops before approving a studio number`). `0409` to `0449` would stay applied and `0458` to `0731` would not.
   - If `verified_campaign` and `stops_to_copy` are both above 0, the apply succeeds. From then on a write to that studio's number, campaign or toll-free record is refused (`55000`) when it would leave the number active and approved, for example a repeated campaign check that is still verified, or opening a suspended number again. Suspending or releasing the number, and recording that an approval was lost, still pass. This lasts until the old STOPs have been given their number. Decide that first.
   - **Set-up in progress.** A number set-up must finish **before** `0650`. If `being_set_up` is above 0, **do not start**. Report it and settle it first, because a set-up that crashed stays in this count. A set-up that ends after `0650` leaves a number with no recorded owner, and the texting release then does not use it. If `waiting_for_another_try` is above 0, find out first whether that attempt already bought a number. If its number was already saved here, `0650` records the old account as its owner and the next try still works. Otherwise the next try is refused after `0650` until the studio has its own Twilio account, and it would look for the number there, not in the account that bought it.
   - **Studio-recorded permission.** `texted_today` is how many waitlist clients get an email instead of a text invitation after `0410`.
2. **Use an isolated bundle, never the repository tree.** The bundle's migrations folder holds exactly the versions production has (`docs/production/migration-state.json`) plus these eleven. Nine of the eleven sit below the hosted maximum, so the push needs `--include-all`. From the repository tree that flag would also push `0319`, `0375`, `0384`, `0443` and `0453`.
3. **Dry run.** It must list exactly the eleven files, in number order. Anything more, less or different: **stop**.
4. **Apply once, then read back.** Each file is its own transaction. If one fails, the files before it stay applied and the files after it do not run. Today's application keeps working at every one of those points.
   - **`0409` may be applied while clients book.** It no longer takes a full lock on `clients`. In 45 trials on a local copy, with about 20 bookings a second, no write was lost, nothing deadlocked and `0409` always applied. The longest write took 0.1 s. All eleven together ran four times under the same load with no lost write, and the longest write took 0.2 s.
   - **A transaction that stays open makes bookings wait.** If one has changed a client and is still open, `0409` waits up to 5 s for it and new client writes wait behind `0409`. With a transaction open for 12 s, `0409` stopped with `55P03`, the longest write took 5.0 s and none was lost.
   - **One case still deadlocks.** A transaction that locks a client first and then changes the studio, while `0409` runs, was ended with `40P01` in 3 of 3 tries on a local copy, and `0409` applied. That transaction was built for the test. No path of the application takes the two locks in that order.
   - If the push stops with `40P01` (deadlock) or `55P03` (lock timeout), that file changed nothing. Do a new dry run, check that it lists exactly the files that are left, and run the same push again. Any other error: **stop and report it**.
   - After `0650` the database refuses a new number set-up for a studio without its own Twilio account. No screen of today's application starts one.

**Going back.** Go in reverse number order, `0731` first. **If one refuses, stop. Do not run the lower ones.** They would remove columns that the functions still in place read. **Choose a quiet minute for `0409`'s rollback.** It needs full locks on `clients` and `studios`. In 10 tries under the same load it deadlocked every time: 7 times it rolled back and changed nothing, and in 9 of the 10 a booking or waitlist signup was refused.

`0731`'s rollback refuses as soon as one client who once agreed to texts has had a phone, email, archive or STOP change. That is an ordinary edit, so plan as if this rollback is not available. Each rollback protects only what its row says. **Export what the last column names before you run one.**

| Rollback | Refuses while | Deletes without refusing |
|---|---|---|
| `0731` | a client has a renewal revision (any phone, email, archive or STOP change after an old agreement), or an agreement came from the client portal | nothing |
| `0730` | **never** | no row. The send check no longer says which Twilio accounts a STOP concerns |
| `0650` | a studio has a Twilio account row, in any state, or a sender is owned by `hone` | the recorded owner (`legacy`) and country of every older number, also of released ones |
| `0458` | a rejected registration carries a reason | no row. A toll-free number no longer counts as approved, so that studio no longer texts from it |
| `0449` | a carrier block (30034) is recorded, unless `hone.confirm_0449_block_count` is set to the exact total. Then it deletes the blocks | every note of which number a text was sent from and to |
| `0428` | a waitlist client's **latest** choice is email only **and** that studio is not paused | **all** waitlist choices and attempts: every "texts" choice, and the email-only choices of paused studios |
| `0427` | a studio is paused now | the whole pause history, Hone's own number list, the record of which number the old STOPs were given to, and the marks of copied STOPs. The old STOPs go back to "number not known" and block every number again. STOPs already copied to a studio's number stay |
| `0426` | an agreement was recorded through a renewal link the studio sent (`practitioner_requested`) | nothing |
| `0423` | a STOP or START is stored without its plain number | the number hashes and the record of the hash runs |
| `0410` | a STOP exists other than those `0410` itself copied (one carried to a studio's own number counts as other), one that it copied no longer has its client or waitlist stamp, or a STOP is held | the copied STOPs (their stamps stay on the rows), every START and every message receipt |
| `0409` | any agreement is recorded, current or ended | nothing |

`0428` and `0427` work against each other. Pausing a studio lets `0428`'s rollback pass, and `0427`'s then refuses until the studio is resumed. Resuming it texts its email-only clients again, because their choices are gone.

**If saving a client fails because of the new trigger**, run `scripts/ops/sms-renewal-trigger-remove.sql` with its own approval. It closes renewal, so no open offer can be saved, and then removes only the trigger `invalidate_sms_renewal_on_contact_change`. It writes no row, so every agreement and STOP stays. Turning renewal on again needs a new migration; the file says what it must do first.

**Required before the next texting release: repeat the STOP copy.** `0410` copies the STOPs that exist at that moment, once. Until the next release today's application writes a STOP on the client or waitlist row only. That row stays blocked, but the new records do not know the STOP. No later migration repeats the copy: `0737` and `0738` of #2421 both say `No backfill` (line 3 of each file). Right before that release, with its own approval:

- Run section 4 of `0410` (the one `insert into public.sms_keyword_events … select`) again. It adds only the stamps it has not copied, and a second run adds nothing.
- The copy reads the phone that is on the row **now**. It misses, or gives to the wrong phone, a STOP in these cases:
  - the phone had no client or waitlist row;
  - an earlier STOP had already stamped the row, so there is no new stamp;
  - the client's phone was changed after the STOP and before the copy. The copy then records the STOP for the new phone, and the phone that sent it has none;
  - the client or waitlist entry was deleted before the copy.
- The first copy, in `0410` itself, has the same gaps. Compare with the provider's inbound log, as the release's own runbook describes.

## 2. Configuration check (read-only; names, never values)

- **Production must have:**
  - `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`;
  - `TWILIO_FROM_NUMBER` is the approved shared number. When `TWILIO_MESSAGING_SERVICE_SID` is set, verify before deploying that its Twilio Sender Pool contains the exact number the studio already texting currently uses. Run `node scripts/sms-sender-preflight.mjs` with the four `TWILIO_*` values in its environment: it only reads (GET) the Messaging Service's numbers and prints PASS or FAIL with the last 4 digits. `TWILIO_FROM_NUMBER` must be written exactly as `+1` and ten digits; the production build fails on any other form. Supply both on the same target. Messages carry both values, and Hone checks STOP against that number. Keep the existing deployment if the number, membership or historical STOP sender differs. A missing usable number refuses shared sending;
  - **`HONE_SMS_STUDIO_ALLOWLIST`** is **required** once HON-93's shared-number change is deployed: it fails closed (malformed means no studio uses the shared number; unset or empty lists nobody, and the rule of 0663 decides for every other studio), and a production build without a well-formed value fails. Set it BEFORE that deploy, as in §2b. **`HONE_SMS_SHARED_SENDER_COUNTRIES`** is optional (default `CA`);
    - **Value:** only the studio ids approved for the shared number (today one, §2b), and nothing else, on the Production target. Every other studio without an approved number of its own texts only when the rule of 0663 says so (§2b).
    - **Read-back after setting it:** the value is non-empty; every comma-separated entry is a 36-character UUID; no quotes, spaces, trailing comma or other characters; it is on Production only (Preview stays unset); and the listed ids match the studios approved for the shared number, including every studio a read-only query shows texting in the last 30 days. One bad entry refuses every studio. Then confirm one reminder from the texting studio is recorded sent, not skipped `no_approved_sender`;
  - **`SMS_PHONE_HASH_KEYS` and `SMS_PHONE_HASH_ACTIVE_KEY`** (0423): set both together, as a sensitive variable, **before this release is deployed**. Without them `0738` records no STOP and no START. The webhook answers 500, and a STOP is kept only as a hold without its message id, and only when a client or waitlist row has that phone. A phone with no such row gets no block, and no START lifts a hold. The production build of the live site fails when both are unset, when one is set without the other, and on a malformed value (`sms-phone-hash-env`). The test site may leave both unset. Still read both names back in step 2 of the deployment sequence. At run time a malformed value skips every text and answers every inbound STOP with 500. A different key in Production and in Preview; the operator generates them (`openssl rand -base64 32`), and the escrow copy is held by the owner only. After 0423 is applied, and with the owner's authorization for the target database, run `scripts/sms-keyword-hash-backfill.mjs` (dry run, then `--apply`, then `--verify`). **The database URL is a credential and never goes on the command line** (the script refuses `--db-url`): the owner types it with `read -rs HONE_BACKFILL_DB_URL`, runs `export HONE_BACKFILL_DB_URL`, runs the one command, then `unset HONE_BACKFILL_DB_URL`. The same goes for the keys: set only in that one shell; the contract migration that drops the plaintext column is proposed only when `--verify` reports `contract_allowed: true`.
  - **`TWILIO_WEBHOOK_BASE_URL`** = `https://hone.care`. Without it no delivery reports are requested: sends still work, but outcomes stop at `accepted` / `unknown`.
- **Who may start the setup.** Limit the pilot to the designated paying US studio. A missing, ambiguous or different designation cannot open a new purchase. Recheck eligibility just before placing the order. Reopening an existing account to correct a filing must never buy a second number. In the setup the owner ticks that they accept the SMS Terms; Hone saves the account, the time, the wording version, both exact texts and the date of the SMS Terms page (`lib/sms/setup-consent.ts`). A studio that already texts keeps its texts and is asked nothing.
- **A US studio's own number is a toll-free number that the owner chooses,** on Hone's commercial Twilio account, §2d. The page lists five free numbers at a time, with no area code. Hone buys the chosen number or none: when it was taken meanwhile, the owner is told and chooses again. A Canadian studio is offered none: it uses Hone's shared number (next point). A Canadian local number stays closed in the code (`lib/sms/own-number-countries.ts`): it needs a carrier registration of its own, and Twilio has published no way for an application to file one. A studio that already has its own approved number keeps it.
- **A new Canadian studio texts from Hone's shared Canadian number by itself** (owner decision, 25 December 2026) until Canadian studios can have numbers of their own. One switch for the whole of Canada opens it, at `/admin/texting`; no setting, request or approval exists for a studio. The rule is in §2b.
- **Old names are read no more:** `HONE_SMS_PROVISIONING_LIVE`, `HONE_TWILIO_PRIMARY_PROFILE_SID`, `HONE_SMS_TOLLFREE_NOTIFICATION_EMAIL`, `HONE_SMS_CANADIAN_OWN_NUMBERS` and every `TWILIO_US_*` name. Leave them unset: an application rolled back to the release before this one reads the first three again, and would buy numbers on the older account. The readiness check in §2d names each one that is still set.
- **`HONE_SMS_NON_PRODUCTION_SENDS` must be unset everywhere**, previews especially: they run against the production database.
- **No Twilio Console change is needed.** The StatusCallback is set per message. `/api/twilio/message-status` verifies the signature with the existing Auth Token.

## 2a. LAUNCH GATE: list Hone's shared number before the first studio is provisioned (operator, explicit approval)

**After `0427` is applied and before the first studio is provisioned**, list Hone's shared number AND its Messaging Service in
`sms_platform_numbers`. Until both are listed, a studio could claim, adopt or activate the shared number or service as its own sender,
and a STOP or START sent to the shared number would then act on that studio's sender too. Use E.164 exactly (`+` and country code, no spaces), copied from the
Twilio Console, never typed from memory. This is a production write: it needs the owner's per-change authorization.

1. Confirm `supabase/.temp/project-ref` names the production project.
2. Register both identities in one call (the database URL is typed, never put on the command line):

   ```bash
   read -rs HONE_OPS_DB_URL && export HONE_OPS_DB_URL
   node scripts/sms-platform-number.mjs --actor <your handle> --phone <the shared number, E.164> --service <its Messaging Service id>
   unset HONE_OPS_DB_URL
   ```

   It prints the result and which identities it added, e.g. `{"result":"registered","added":["phone","messaging_service"]}`.
   Expect `registered` with both in `added` the first time, or `already_registered` (nothing added) on a repeat. If only one of the
   two was listed before, `added` names the other. Anything else, including `registered_held_by_studio`, stops here:
   see `docs/runbooks/sms-account-suspension.md` §2d. A rerun is no way around it: on a repeat the command also returns
   `registered_held_by_studio` while a studio still holds any of the identities, and exits non-zero.
3. Read both back, read-only:

   ```bash
   npx --yes supabase@2.102.0 db query --linked "select phone_e164, messaging_service_sid, actor, created_at from public.sms_platform_numbers order by id;"
   ```

   The number must equal the Twilio Console's shared number exactly, and the Messaging Service id must equal its `MG…` id exactly.
   **If either is missing or differs, do not provision any studio.** The list is append-only: a wrong entry is reported, not edited.
4. Name the shared number as the sender of every pre-stack STOP. Before this stack the shared number was Hone's only sender, so 0410's
   backfilled STOPs (sender unknown) were all sent to it. The database refuses to approve any studio's own number until this is done.
   In the same transaction the command first records each of those STOPs once more with no sender. They therefore still block every
   number and no START lifts them, which is what the SMS Terms say about a STOP sent to the shared number before the day in §2b. When
   `SMS_PHONE_HASH_KEYS` is set, run the hash backfill first: the command refuses with `hash_the_old_stops_first` while an old STOP has
   no hash beside newer ones that have. Use
   exactly the value of `TWILIO_FROM_NUMBER`: the shared fallback refuses to send from any other number once one is named, and the name
   cannot be changed.

   ```bash
   read -rs HONE_OPS_DB_URL && export HONE_OPS_DB_URL
   node scripts/sms-platform-number.mjs --attribute-legacy-stops --actor <your handle> --phone <TWILIO_FROM_NUMBER, exactly>
   unset HONE_OPS_DB_URL
   ```

   Expect `{"result":"attributed","rows":<n>,"kept":<n>}` the first time, with the two counts equal, and `already_attributed` with two
   zeros on a repeat. Anything else changed nothing and stops here.
   Read it back with `select public.sms_legacy_stop_sender();` through `db query --linked`.

## 2b. The shared Canadian notification number (HON-93, 12 Dec 2026)

Hone's shared number (`TWILIO_FROM_NUMBER`, with `TWILIO_MESSAGING_SERVICE_SID` when configured) is a **notification-only** sender for
studios that have no approved number of their own:

- **Studio eligibility:** the studio is listed in `HONE_SMS_STUDIO_ALLOWLIST`, or the rule of `0663` (`shared_texting_state`) says
  `on`: the owner's switch for Canada is open, the country is confirmed as Canada, a plan runs (paid, or an accepted agreement), the
  studio is not closed or paused, it has no approved number of its own, and texts are turned on. A studio made after the first
  opening has them on, also when it is made while Canada is closed again; one that was here then (`studios_made_before`, a list nobody
  can change) turns them on itself in Settings, once. The answer is worked out for each text and stored
  nowhere, so it ends by itself when one of these ends. The daily, monthly and total limits of `0660` count these studios.
- **To stop one studio,** pause it at `/admin/texting` (`docs/runbooks/sms-account-suspension.md`, 2a). **To stop them all,** close
  Canada there; the page says beforehand how many studios it stops. Emails go on, and the listed studio is touched by neither.
- **One STOP counts for every studio on the number.** A client who replies STOP gets no text from any of them, and their emails go on.
  What several studios may send from this one number is Twilio's to say; ask it beside the work, before many studios join.
- **Country eligibility:** the studio's verified payment country (`studio_payment_jurisdictions.payment_country`, the authority 0214
  defines; never the timezone) is in `HONE_SMS_SHARED_SENDER_COUNTRIES` (default `CA`). A studio with no verified jurisdiction row
  is refused. The recipient is bounded too: a text from the shared number goes only to a phone with a Canadian area code
  (`lib/sms/ca-us-area-codes.json`), and only while `CA` is listed. Any other phone is refused before the provider call
  (`sms_destination_outside_sender_scope`). An appointment text to one is skipped earlier still (`outside_sender_scope`): no ledger
  row, no attempt spent, no alert.
- A studio must pass **both**, and the code refuses every studio whose verified payment country is not Canada, whatever either
  setting says: a US studio, a studio with no or an unreadable jurisdiction never texts from the shared number (its email
  continues). The shared number texts Canadian phones only, whatever the list says (owner decision, 13 Dec 2026); a US phone is
  refused before the provider call. `US` in the list widens nothing, and `US` alone switches the shared number off. A US studio
  needs its own approved number.
- **An approved per-studio sender always wins** (toll-free or 10DLC, US or Canada); it is never subject to either list.
- **Notification only:** an inbound reply other than STOP, START or HELP is dropped, as before.
- **What changes for a studio on the older account with this release** (updated 29 Dec 2026):

  | | Change | Who decided |
  |---|---|---|
  | a | Both accounts honour all listed opt-outs, including REVOKE, OPTOUT and plain requests such as “please stop”. The older account keeps its HELP wording and sends no new opt-out reply. Only a verified START or UNSTOP to the same number can restore previously consented texts, subject to the other holds. | Owner, 29 Dec 2026 |
  | b | A waitlist invitation is not texted in quiet hours; it goes by email only. | Owner, 13 Dec 2026 |
  | c | The shared number texts Canadian phones only. | Owner, 13 Dec 2026 |
  | d | Texts require current phone-bound consent for that client and purpose. Old stamps are counted for personal reconfirmation (§6). | Compare each studio before and after. Hold on any unexplained loss. |
  | e | A verified START or UNSTOP to the shared number lifts its known STOP from this release. If nothing resumes, the shared number sends no reply. The shared hold remains while `HONE_SMS_SHARED_NUMBER_HOLD_UNTIL` is empty. | START: owner, 25 Dec 2026. The reach: a later decision of its own |
  | f | None on release day. Texts use a texting name only after the studio confirmed one; `0429` starts that table empty. | Part of the release |
  | U1, U2 | None. The pages a text links to (manage, intake, thank-you, invitation) are byte for byte those of production `0066ba594c` (`tests/app/older-account-pages.test.ts`). The studio's name as a heading, "To stop texts from …" and the short footer appear for a studio on an account of its own, and for one with no texting number at all. | Owner condition, 25 Dec 2026 |
  | U3 | Email only for staff-recorded waitlist consent. The client must personally opt in to get invitation texts. | Approved 29 Dec 2026 |
  | U4 | Email after a phone change until the client consents again for the new number. | Approved 29 Dec 2026 |
  | U5 | None. The line "We couldn't turn on text reminders, so your appointment reminders will come by email." after a booking never appears on the older account. | Owner condition, 25 Dec 2026 |
  | U6 | The public pages are the same for every studio, so `/privacy`, `/terms`, `/sms-terms` and `/sms-consent` change for all. Each sentence holds for both accounts; the shared number's exceptions are printed as exceptions. | The owner approves the pages |
  | N1 | For the owner of the studio: "Text-message preferences" and "Text-message setup" are one page, "Text messages"; the old address leads there. | The owner approves the release |
  | N2 | For staff: a client who gets no texts for want of a consent has a card "Texts paused" with "Request text consent" on the Messages tab. | The owner approves the release |
  | N3 | For staff: a waitlist consent the owner recorded says "not used for texts: they need to opt in themselves". Follows U3. | With U3 |

  **Verify both approved rules on both accounts.** A staff note is evidence of what staff recorded. It cannot replace
  the client's own waitlist choice. After a number changes, confirm the new number gets no text until the client ticks
  the box again or answers a consent request. Verify the email path in both cases. A fresh yes cannot lift a STOP.
  No stamp-only transfer is permitted. Preserve legitimate current agreements and report any reduction in delivery.
  Preserve valid STOPs even after a number leaves service. Ignore START and UNSTOP to reserved, released or
  unassigned destinations. Do not restore permission, send a reply or let a missed restart hide a STOP during recovery.

  Both accounts apply the same opt-out rules to signed replies and provider history. Missing or mismatched recipient
  evidence cannot restore texting. A provider STOP found without its matching ledger entry holds delivery.
  During the shared hold, a dedicated send needs shared history. A shared send also needs history from each linked
  dedicated account for this phone. Incomplete history, an unreadable link or an account change during the check
  holds that send. A missing inbound key returns 503 for later recovery (`sms-account-suspension.md`).
  Before mixed operation, reconcile prior inbound gaps for each sender in the approved environment. An erased or
  never-recorded link cannot identify a previous account. Do not infer the absence of a STOP from missing links.
- **Until the day in `HONE_SMS_SHARED_NUMBER_HOLD_UNTIL`, a STOP reaches as far as today** (`lib/sms/shared-number-day.ts`; unset keeps
  it so). A STOP to the shared number stops texts to that phone from every studio, and a STOP to a studio's own number stops the shared
  number too. START or UNSTOP must reach the number that got the STOP. Two independent STOPs require two restarts.
- **START on the shared number works from this release on, without a setting (owner, 25 Dec 2026).** Each STOP carries its own proof. The
  released application records the number a STOP was sent to, and only such a STOP can be lifted. `0410` records every earlier STOP without
  a number, and no START lifts one of those, also not after a second STOP. A STOP that arrives after `0410` and before the new application
  leaves only the mark on the client, so it counts as old too. So does an opt-out that only Twilio knows (error 21610). A START gives nobody
  a consent. On the shared number a START that brings nothing back gets no answer, as today, also when it lifts a new STOP while an older
  one still stands.
- **Stop conditions.** (1) Set no day in `HONE_SMS_SHARED_NUMBER_HOLD_UNTIL` before a STOP from before that day keeps blocking every number,
  a studio's own number included. Today's code would stop doing that on the day. (2) Do not replace `TWILIO_FROM_NUMBER` by another number
  before STOPs on the old one keep reaching the studios' own numbers. (3) Never call the database function `attribute_legacy_sms_stops`
  directly, only through `scripts/sms-platform-number.mjs`: the script first keeps a copy of each old STOP without a number, and only that
  copy keeps START from lifting it. (4) Before the first studio gets a number of its own, count the old STOPs without a number:
  `select count(*) from public.sms_keyword_events where sender_e164 is null and kind = 'stop' and source = 'legacy_row_opt_out';`
  While it is not 0, the database refuses to approve any studio's own number.
- **From that day STOP and START are per number (0427).** A STOP to the shared number stops texts to that phone from **every** studio that
  uses the shared number; a START to it restores them. A STOP to a studio's own number never touches the shared number.
- **The carry (0427, 0458):** a STOP still standing on the shared number is copied onto a studio's own number when that number is
  approved (10DLC or toll-free), so the phone stays stopped after the studio moves off the shared number; a START to the new number
  lifts it for that number only. Once the studio's own number has a keyword row or a carry marker, the studio never falls back to
  the shared number. A copied block on the new number does not create another independent STOP on the original.
  During the hold, a START on the shared number can restore shared delivery when only its copy remains on the
  dedicated number. The copy still blocks dedicated delivery. An independent STOP on either side or an ambiguous
  origin keeps the shared send blocked. Check the permission facts returned by `0730` before any activation.
- **HELP** on the older account is answered with the same words as before this release (`OLDER_ACCOUNT_HELP_REPLY`), which name Hone support
  (`support@hone.care`). A number on a studio's own account names the studio. Every outbound template names the studio.
- **Consent wording follows the account, not the day.** A client of a studio on the older account (the shared number, or a number bought
  there) goes on reading version 2, with the same links as before, also after that day. So does a client whose studio's account cannot be
  read. Everyone else reads version 4. Tests: `tests/lib/sms/shared-number-hold.test.ts`, "which words a client sees". The record keeps
  the words and version the page showed. If the studio's name changed while the page was open, the tick records nothing and the client gets
  email. **Obtain approval for appointment version 4 and waitlist reconsent version 5 before production.** The new
  waitlist wording explains the shared hold and separate restarts. Retain the prior versions as historical evidence.
  Appointment wording for the older account remains version 2. Compare the appointment forms below.

  | | Version 2 (today; stays on the older account) | Version 4 (studios on an account of their own) |
  |---|---|---|
  | The tick | Text me appointment confirmations and reminders from Hone on behalf of [studio]. | I agree to receive appointment confirmations, changes, reminders and requested waitlist notifications from [studio] through Hone. |
  | Line 1 | Appointment confirmations and reminders only. Messages: usually up to 3 messages per booking (a confirmation and two reminders); a rescheduled booking starts again. | Message frequency varies. Message and data rates may apply. Reply STOP to opt out or HELP for help. |
  | Line 2 | Msg & data rates may apply. Reply HELP for help, STOP to opt out. | Consent is optional and is not required to book. |
  | Line 3 | Consent isn't a condition of booking. Email will still be used for appointment messages. | Waitlist texts go only to people who also ask for them on the studio's waitlist. |
  | Links | Privacy Policy, Terms | Privacy Policy, Text messaging terms |

**Production value (operator; never in git or public text):** `HONE_SMS_STUDIO_ALLOWLIST` = the id of the Canadian studio
that texts today. One id is a complete value; more ids are separated by commas. `HONE_SMS_SHARED_SENDER_COUNTRIES` unset (= `CA`)
or `CA`. Another Canadian studio needs no entry: the rule above decides for it. A list entry changes none of its texting switches. The US studio is not listed, and would be refused if it were.

**Deployment sequence that keeps the studio texting today (in this order):**

1. **Immediately before the deploy, re-verify (read-only) that every studio that texts from the shared number has a
   `studio_payment_jurisdictions` row with `payment_country = 'CA'`.** A studio without one is refused from the shared number.
2. **Set the environment first.** In the Vercel Production environment set `HONE_SMS_STUDIO_ALLOWLIST` to the id of the Canadian
   studio that texts today (and `HONE_SMS_SHARED_SENDER_COUNTRIES` unset or `CA`). `HONE_SMS_SHARED_NUMBER_HOLD_UNTIL` stays
   empty (row e above); a day is a later decision of the owner. Set `SMS_PHONE_HASH_KEYS` and `SMS_PHONE_HASH_ACTIVE_KEY` too. Read back the names and the id
   count (never print the ids). The application before this release ignores these values, so setting them early changes nothing.
3. **Apply the migrations of rows 10 to 21v** in the order under *Two steps* (§0), each verified.
4. **Merge and deploy the application at once.** Its production build fails if step 2 was skipped (`shared-sms-number-env` in
   `scripts/check-production-env-gates.mjs`), and at run time an unset list raises the critical `sms_studio_allowlist_unset` alert.
5. **Verify:** the next text from the texting studio leaves from the shared number (`sms_outbound_messages` row `accepted`), and no
   `sms_studio_allowlist_*` or `sms_shared_sender_countries_malformed` alert exists.

Rollback requires the safeguards in §7 before reverting the deployment. Do not unset the allowlist to restore the earlier rule.

## 2d. Hone's commercial Twilio account (each studio's own number)

Hone uses two parent accounts at Twilio. The `TWILIO_*` names are the older one: Hone's shared number, the waitlist phone check and every
number bought before `0650`. The `TWILIO_HONE_*` names are the commercial one: every new US studio gets a
subaccount of its own there, with its own toll-free number, Messaging Service and verification. The owner stored on the sender picks the
account, never the studio's country or the client's phone, and one account is never tried in place of another. Only
`lib/sms/twilio-account.ts` reads either set.

| Name | What it does | Without it |
|---|---|---|
| `TWILIO_HONE_ACCOUNT_SID`, `TWILIO_HONE_AUTH_TOKEN` | the commercial parent account. Hone uses it to make subaccounts and to read their keys, for nothing else | setup and texting from studios' own numbers are closed; STOP and delivery reports for them cannot be verified |
| `TWILIO_HONE_PRIMARY_PROFILE_SID` | Hone's approved primary business profile | a registered business cannot open its profile; sole proprietors are not affected |
| `TWILIO_HONE_NOTIFICATION_EMAIL` | a Hone address that receives Twilio's verification updates | the verification form does not open |
| `TWILIO_HONE_REGISTRATION_ENABLED` | exactly `true`: studios can get a number and send their request. **Each number costs money from then on** | closed |
| `TWILIO_HONE_SENDING_ENABLED` | exactly `true`: approved numbers on this account send | closed; the owner sees an approved number that is not sending yet |

- A missing or malformed commercial account setting closes commercial sending. Shared delivery for an unrelated
  phone remains independent. During the shared hold, a phone linked to a dedicated account also needs that
  account's history. Unreadable linked history holds the text. If both names hold the same account, the commercial
  side closes and Hone raises `sms_hone_account_same_as_legacy`.
- **Subaccounts.** Hone makes one at the owner's first setup step, never at sign-up. Its name at Twilio is a random reference, so one that
  was made and not saved is found again instead of made twice. Its key is read from the parent when it is needed, kept in memory for ten
  minutes at most, and never stored or logged.
- **When `TWILIO_HONE_SENDING_ENABLED` opens,** a studio approved earlier is told "Texting is ready" by the next check
  (`sms-campaign-binding-sync`, three a day), once, however often the check runs. Nobody has to tell them by hand.
- **A new auth token on the parent must reach Vercel and be deployed at once.** Hone cannot read a subaccount's key with the old one, so a
  STOP sent to a studio's own number cannot be verified until then. Twilio's own STOP block still holds. A new token on a subaccount
  needs nothing: when a signature does not fit the key in memory, Hone reads the key again, once a minute at most.
- **Not yet proved with Twilio:** which key signs the messages of a subaccount. Hone accepts only the key of the account stored for that
  number. Prove it with the first studio's own number, after `TWILIO_HONE_REGISTRATION_ENABLED` opened and before the sending switch does:
  1. When the number is there, text START to it from the owner's phone. An incoming text needs no approval; it costs about a cent. While the
     sending switch is off, Hone records what comes in and answers nothing, so this proves the record and not a reply. The carrier may send
     its own answer to STOP and START on a toll-free number. Do not use HELP: it is not recorded, so it can prove nothing about Hone.
  2. Hone's answer to Twilio is 200 when the stored account's key signed it. In the Twilio Console, open that subaccount, then Monitor, Logs,
     Errors: there must be no error 11200 for `/api/twilio/inbound-sms`. With one, stop: the sending switch stays off.
  3. Text STOP, then START, and look at the rows of both in `sms_keyword_events` for that number.
  4. Suspend the subaccount in the Console, text STOP again, and note whether Twilio still posts it. Then set the subaccount active again.
- **Known limit:** each check starts new studios for 20 seconds. An account that answers slowly, without failing, can use that time up.
  The studios after it wait for the next of the day's three checks, where they come first. Look at `stopped_early` in the job's answer.
- **To stop this side, turn the two switches off. Never remove the account and token while a number on it is alive:** Twilio would keep
  posting STOP requests for that number, and Hone could no longer verify them. With both switches off, STOP, START, HELP, delivery
  reports and the check of Twilio's answers keep working.
- **Not settings, on purpose:** a sender number or Messaging Service for the commercial account (each studio has its own, and a global one
  could replace it), a webhook address of its own (every account posts to the same two addresses, and the posted account picks the key),
  and Verify: codes leave the older account only, so the waitlist page that sends one is closed for US studios. Their waitlist
  emails carry no link to it, the page answers that the link can't be used, and the code sender itself refuses a studio that is not
  Canadian. Their clients get waitlist texts by saying Yes on the join form, and email otherwise.
- **Webhook addresses, the same for every account:** `https://hone.care/api/twilio/inbound-sms` and
  `https://hone.care/api/twilio/message-status`. Hone sets both on each studio's Messaging Service, and names the second again on each message.
- **Check what is set, names only:** `node scripts/sms-hone-account-readiness.mjs` prints present or absent and whether the form is right,
  never a value, and stops when an old name is still set. It needs `TWILIO_ACCOUNT_SID` as well, to see that the two accounts differ. The
  controlled check of the real account is `node scripts/sms-hone-account-check.mjs`; every step that costs money or submits something
  refuses to run without the owner's exact words.
- **Alerts:** `sms_sender_account_unknown` (a studio's number has no stored owner, so nothing was asked of Twilio and no text went out),
  `sms_sender_account_mismatch` (the account about to be used is not the one stored on the sender; Hone stopped before asking Twilio),
  `sms_studio_subaccount_unclear` (a studio's subaccount could not be told apart from another; setup stopped before anything was
  bought) and `twilio_inbound_number_on_other_account` (a text arrived from one account for a number of another).
- **When `sms_sender_account_unknown` or `sms_sender_account_mismatch` arrives:** read the sender's `account_owner` and `account_sid`, and
  find in the Twilio Console which account holds the number. Never change the stored values by hand: the database refuses it. An empty owner is
  written by the studio's next claim, while no number was bought on the row. A number can lack one only when its set-up was running while
  `0650` was applied, which is why §2e stops the apply then: give that number back, end the row, and let the studio start again.
- **When `twilio_inbound_number_on_other_account` arrives:** a STOP in that text was recorded and needs nothing. A START was **not** recorded:
  the client stays stopped, and got no reply.
  1. The alert names which parent account posted, and the message id. Look the message up in that account's Twilio Console to see the
     number and whether the text was START.
  2. Find why that account holds the number: a number bought or moved by hand, or `TWILIO_HONE_ACCOUNT_SID` naming the wrong account. Put
     the number or the setting right first, or the next text is refused in the same way.
  3. **Never record the START for the client.** Once it is right, the studio may ask the client, in person, by phone or by email, to send
     START to the number again if they still want texts. Until then nothing is sent to them.
- **Rollback after dedicated traffic.** The older build is the one that was live before this release. It knows none of
  the US switches, the pause and the studio allowlist, and it texts every studio whose choices are on from the shared
  Canadian number. So do steps 1 to 5 while this release is still live:
  1. Turn both US switches off and deploy that. Keep the commercial account and its token, so that incoming STOPs are still taken.
  2. Pause each studio that has its own US number (sms-account-suspension.md, §2a).
  3. **List each paused studio that still has a texting choice on, read-only.**
     ```sql
     select s.id as studio_id
       from public.studios s
      where (s.send_confirmation_sms or s.send_24h_sms_reminders or s.send_2h_sms_reminders or s.send_waitlist_invitation_sms)
        and (select e.action from public.studio_sms_pause_events e where e.studio_id = s.id order by e.id desc limit 1) = 'paused';
     ```
  4. **Turn off all four texting choices of each studio on that list.** Write down which were on. Then run step 3 again: no rows.
     ```sql
     update public.studios
        set send_confirmation_sms = false, send_24h_sms_reminders = false, send_2h_sms_reminders = false, send_waitlist_invitation_sms = false
      where id = '<studio id>';
     ```
  5. Confirm that the owner cannot turn them on again on the older build. The build of 1 Jan 2027 refuses it only for a studio
     created on or after 23 Dec 2026 (UTC). The owner of an earlier studio can turn them on there. If a paused studio is that
     old, **stop here**: keep this release live with its studios paused, and correct forward.
  6. Turn off the job that calls `/api/cron/appointment-reminders` and wait until a run that has started is done. Go back to
     the older build. While it is live, run step 3 again: no rows. Then turn the job on again, so that appointment emails go
     on by their own choices. What the pause costs: §0. On the older build a reminder email that fails is not tried again.

  Preserve email-only choices (§7). If one of these conditions cannot be proved, hold the rollback and correct forward.
  Keep unrelated Canadian studios on their existing sender. Never roll back the database as part of application recovery.
  The older build refuses what Twilio posts for a US number, so a STOP sent there is only in that account's Twilio log.
  Before reopening, follow §7 to reconcile inbound history, including any gaps on the older build. Verify both STOP
  orders and both restart directions against the resulting state.

## 2e. Counts before `0650` is applied (read-only)

Both print counts only, never a studio, a number or a name. Run them right before the apply, with the exact files of the release.

**A. Every sender in use.** Each row must be one the operator expects. Stop when `set_up_is_running` is above 0: a number bought during the
apply would have no owner. Wait for that set-up to end, or end it, and count again.

```sql
select s.status,
       coalesce(j.payment_country, 'none') as country,
       count(*) filter (where s.phone_number_sid is not null) as becomes_legacy,
       count(*) filter (where s.phone_number_sid is null) as gets_its_owner_later,
       count(*) filter (where s.phone_number_sid is null and s.status = 'provisioning') as set_up_is_running
  from public.studio_sms_senders s
  left join public.studio_payment_jurisdictions j on j.studio_id = s.studio_id
 group by 1, 2 order by 1, 2;
```

**B. Older toll-free numbers that still wait for their approval.** After this release Hone opens the toll-free form only in a studio's own
subaccount, so such a number could no longer be finished in Hone. Zero rows: nothing to do.

```sql
select s.status, coalesce(r.status, 'nothing recorded') as verification, count(*)
  from public.studio_sms_senders s
  left join public.studio_sms_sender_registrations r
    on r.sender_id = s.id and r.phone_number = s.phone_number and r.kind = 'toll_free_verification'
 where s.status <> 'released'
   and coalesce(s.phone_number, s.claimed_phone_number) ~ '^\+1(800|833|844|855|866|877|888)'
   and r.status is distinct from 'approved'
 group by 1, 2 order by 1, 2;
```

If there is a row, the operator finishes the verification by hand in the older account's Twilio Console, for that number. Nothing changes for
the studio: its number, its account and its texts stay. The daily check reads the approval from the older account and turns the sender on.

## 3. Controlled live test (operator's own phone, explicit approval)

Use a controlled studio, never Willow, and an operator-owned client and phone with recorded consent.

| Test | Expectation |
|---|---|
| Confirmation | Book on production → one SMS → ledger row `accepted` → `delivered` |
| 24h reminder | An appointment ~24h out; the next cron fire sends **one** reminder in the studio's local time, and its manage link opens |
| Move before the send | Move an appointment whose reminder has **not** gone out yet → its next reminder names the **new** time (the helper re-reads the start after the claim) |
| Cancel | Cancel before the window → no reminder |
| STOP | Reply STOP → `clients.sms_opted_out_at` stamped → no further SMS |
| Waitlist (only after `0208` is applied, SMS-01 is deployed, and the controlled studio's waitlist switch is on) | Invite a consenting test prospect (verification optional, §5) → **one** text with the secure link and the email's deadline |
| Join text (only after `0210` is applied, SMS-04 is deployed, and the controlled studio's waitlist switch is on) | A NEW public join with the test number and **Yes** → **one** text: "`<Studio>`: you've joined our waitlist. We'll contact you when you're invited to book. Reply STOP to opt out." A resubmission with the same email sends none. A **No** joins (a phone is still required) and gets none. A blank or invalid phone is refused by the form and the server. |

Ledger check after each test:

```sql
select purpose, status, skip_reason, provider_error_code, claimed_at, settled_at, provider_status_at
  from public.sms_outbound_messages
 where studio_id = '<controlled studio id>'
 order by claimed_at desc limit 20;
```

## 4. Enable for Willow (operator SQL, explicit approval)

There is no owner-facing switch yet (follow-up). Enable per studio.

**Willow's 24h and 2h reminder switches (and confirmations) were already on before SMS-02**, and they are unchanged. The first statement below is for any other studio. Willow's remaining step is the waitlist switch, and only **after** `0208` is applied (§1b), SMS-01 is deployed, and the consent backfill is applied and verified (§5). Each of those is its own approval.

```sql
-- SMS-02: appointment reminders (24h and 2h are separate switches)
update public.studios set send_24h_sms_reminders = true, send_2h_sms_reminders = true
 where id = '<studio id>';
-- SMS-01: waitlist invitation texts
update public.studios set send_waitlist_invitation_sms = true
 where id = '<willow studio id>';
```

Each switch only *permits*. Delivery still requires:
- the recipient's consent;
- for prospects, consent recorded with their stored number; verification is optional (§5);
- no STOP;
- a production deployment.

**SMS-04: what the waitlist switch also permits, once `0210` is applied and SMS-04 is deployed.**
- The same switch permits the one join text, for **new** public joins only.
- **Turning it on sends nothing by itself.** No job texts existing entries. An invitation text goes only with an owner's "Invite to book", and a join text only in the request that created a new entry.
- Nobody already on the waitlist ever gets a join text, whatever their consent.

## 5. SMS-01 eligibility: consent and no STOP (verification optional)

Since Roadmap v1.25 (operator decision D4(2), 2026-10-08), `prospectMayReceiveSms` allows a text on **recorded consent and no STOP**. A verified mobile is optional strengthening, never a gate, because OTP / Twilio Verify is not a WAIT launch prerequisite. Mobile verification itself stays dormant (`HONE_MOBILE_VERIFICATION_LIVE`, the Twilio Verify service, the WAIT-04B capability flag), and SMS-01 does not need it.

**What still protects the prospect:**
- **Consent bound to one number.** Consent is recorded only beside a phone, and a stored phone can never be replaced or cleared (0202/0203). The claim reads both from one locked row, so the text goes to the number the consent was given with.
- **STOP.** It is phone-wide and terminal, and reaches prospect rows through the inbound route. Since 0208 the sender also re-reads it phone-wide just before texting, so a row created after the STOP is covered; a failed read is `skipped` / `suppression_check_failed`. The invitation text and the join text read it again before their one retry.
- **Phone validation.** A number that does not normalise is recorded `skipped` / `invalid_phone` and never tried.
- **The production fence.** Previews and other non-production deployments record `skipped` / `non_production_deployment`.
- **Quiet hours (owner decision, 13 Dec 2026).** Texts leave only between 8 AM and 9 PM in the studio's own timezone.
  - Reminders move into the window or are skipped.
  - A waitlist invitation issued outside the window goes by **email only**, immediately as always. Its text is recorded
    `skipped` / `quiet_hours` and is never sent later, so the invitation's 48-hour clock is unchanged. A studio with no usable
    timezone is treated as quiet.
  - Booking confirmations and waitlist join acknowledgements stay immediate: they answer the client's own action.
  - A link-free morning text for an invitation still valid is a planned follow-up, not built.

**Accepted residual.** Nobody proves the number reaches the person. A mistyped number, or a join that pairs someone's name and email with a phone the submitter controls, receives the invitation text and its booking link. STOP ends it.

**Correction (2026-10-09).** An earlier revision said the join form and the completion panel showed "Check this is your own mobile number. If you agree to texts, they'll go to this number." They did not: those two surfaces (`WaitlistJoinForm`, `CompleteProfilePanel`) are not routed in production. The **live** form is `app/book/[slug]/NewClientWaitlistForm.tsx`, and it shows that note only from 0208's change onward.

**How consent is recorded (0208, applied 2026-10-10; its application change is pending).** Until SMS-01's application is deployed, **no live path records prospect consent**: the live form never asked, so no prospect is textable. 0208 adds the only two paths:
- **The signup answer.** The live form asks the approved sentence with Yes / No, neither preselected. A Yes is recorded on the new entry (`public_form`, v1). A No joins the same way and records nothing.
- **The owner's record of consent given outside Hone** (`/settings/waitlist`): source `practitioner`, who recorded it, scope `waitlist_operational`, an evidence reference, the recording time, and the day they agreed only when known.

Existing Willow prospects who agreed directly with the studio are recorded through the second path, from the bounded backfill packet (`/srv/hone/handoffs/SMS_01_CONSENT_PATCH_AND_WILLOW_BACKFILL_2026-10-09.md`), after 0208 is applied. **0208 is migration-first:** apply it before deploying the application that calls its commands.

**SMS-04 (0210): a required phone, the version-2 question, and the join text.**
- **The signup.**
  - Name, email and phone number are required for every **new** public signup, whatever the answer. The form and the server action both apply `normalizePhoneForSms`, and the command refuses an unsendable number too. There is no verification code.
  - The question is version 2: "May we text you about joining this waitlist and any appointment offered from it? Reply STOP at any time to opt out." A Yes is recorded as `waitlist_sms_operational_v2`. v1 answers keep v1.
  - A No still joins, with the same entry, emails and place.
  - Existing entries, email-only ones included, are untouched.
- **The join text** goes once to a **genuinely new** public join. Each of these must hold:
  - its own v2 Yes, recorded in the join itself;
  - the join less than 15 minutes old;
  - the studio's waitlist texts on;
  - no earlier join text for that entry;
  - no join text that may have reached the same number in the last 24 hours, in any studio. This holds atomically even for simultaneous joins: claims for one number are serialised by a transaction-level advisory lock, and each wait is capped at 5 s;
  - then the same checks as the invitation text: STOP phone-wide, a usable number, and the production fence.
- **Who never gets it:**
  - people already waiting;
  - consent recorded by the owner or the backfill;
  - a v1 Yes;
  - a No;
  - a resubmission.
- **The text** carries no link. The booking link only comes with an invitation.

## 6. Monitoring

```sql
-- outcomes in the last day
select purpose, status, skip_reason, count(*)
  from public.sms_outbound_messages
 where claimed_at > now() - interval '1 day'
 group by 1,2,3 order by 1,2,3;

-- ambiguous attempts nobody has reported on
select id, purpose, studio_id, claimed_at
  from public.sms_outbound_messages
 where status in ('unknown','claimed') and claimed_at < now() - interval '1 hour';

-- D1(a), the accepted residual duplicate window: more than one attempt that may
-- have reached the provider for one appointment's reminder. Expect zero rows;
-- any row is a duplicate, or an attempt whose outcome needs reading.
select appointment_id, purpose, count(*) as attempts
  from public.sms_outbound_messages
 where purpose in ('appointment_reminder_24h', 'appointment_reminder_2h')
   and status not in ('skipped', 'refused')
 group by 1, 2
having count(*) > 1;

-- SMS-04: join texts in the last day, and never more than one per entry (expect zero rows)
select status, skip_reason, count(*)
  from public.sms_outbound_messages
 where purpose = 'waitlist_join_acknowledgement' and claimed_at > now() - interval '1 day'
 group by 1, 2 order by 1, 2;
select waitlist_entry_id, count(*) from public.sms_outbound_messages
 where purpose = 'waitlist_join_acknowledgement'
 group by 1 having count(*) > 1;
```

- **`ops_alerts`:** `sms_delivery_failed` (one per undelivered/failed message) and `sms_send_failed` (a send gave up: refused, ambiguous, or out of attempts).
- **Heartbeat:** the admin page's reminder heartbeat carries the SMS attempted/succeeded/failed counts.

### A STOP Hone could not record (`twilio_inbound_stop_record_failed`)

- **Warning:** the STOP was not written to the ledger, but every client and waitlist row with that number was held. Those rows stay
  blocked on every sender. The route answered 500; when Twilio's retry records the STOP, the hold gives way to it. No action.
- **Critical (paged):** the STOP was not recorded **and** the hold failed, or a client or waitlist scan failed, so some row with that
  number may still be textable. The alert carries the inbound MessageSid, the request's `fallback_stamp_at`, and the studio ids whose
  rows matched (empty when the scan failed). It never carries the phone. Act the same day:
  1. In the Twilio console (Monitor → Messaging logs), open the MessageSid and read the sender's number. Do not copy it into a
     ticket, alert or chat.
  2. Read the client and waitlist-entry ids with that number (read-only), in the alert's studios, or in every studio when the
     alert says a scan failed.
  3. With the owner's per-change approval for a production write, hold them:
     `select public.record_sms_stop_holds('<MessageSid>', '<fallback_stamp_at>', array[<client ids>]::uuid[], array[<entry ids>]::uuid[]);`
     Use the exact fallback stamp time so a later ledger retry can account for that row stamp. If an older alert lacks this field,
     use the timestamp confirmed for that MessageSid, or keep the row stopped and escalate the missing provenance. The writer is
     service role only. The hold stays in force until the ledger records the STOP. START alone cannot release an unresolved hold.
  4. Reply to the alert with the counts held, never ids or the phone.
- **Twilio retry.** By default Twilio retries an inbound webhook only when it cannot connect, not on a 500. Each inbound URL must
  carry the connection override `#rc=3&rp=ct,5xx` (up to 3 retries, on connection failure or 5xx). Twilio leaves the fragment out
  of the signature, so validation is unchanged. Set it on the shared number's (or its Messaging Service's) "A message comes in"
  URL in the Twilio console. A studio sender the picker provisions gets it automatically (`lib/sms/sender-picker.ts`), and adopting
  an existing Messaging Service requires its inbound URL to carry it.

### STOPs the older application took (after the deploy, and after any rollback)

The application before this release stamps the matching client and waitlist rows on a STOP. It never writes the ledger. So the ledger
misses each STOP that arrived between the apply of `0410` and the deploy, or while a rollback was live. The row stamp still blocks that
row on every number. Two things go wrong until the STOP is recorded. The client's later START cannot lift the stamp. A phone with no
row at the time, or with a row already stamped by an earlier STOP, has no trace of the new STOP.

**Count them, read-only, straight after the deploy.** The output is two counts, with no client details:

```sql
with stamped as (
  select 'client' as row_kind, public.sms_normalized_phone(c.phone) as phone, c.sms_opted_out_at as stamped_at
    from public.clients c where c.sms_opt_out_source = 'twilio_stop' and c.sms_opted_out_at is not null
  union all
  select 'waitlist entry', public.sms_normalized_phone(w.phone), w.sms_opted_out_at
    from public.new_client_waitlist_entries w where w.sms_opt_out_source = 'twilio_stop' and w.sms_opted_out_at is not null
)
select k.row_kind,
       count(s.row_kind) filter (where s.phone is not null) as stamps_with_no_ledger_stop,
       count(s.row_kind) filter (where s.phone is null) as stamps_with_no_usable_phone
  from (values ('client'), ('waitlist entry')) k(row_kind)
  left join stamped s on s.row_kind = k.row_kind and not exists (
    select 1 from public.sms_keyword_events e
     where e.kind = 'stop' and (e.phone_e164 = s.phone or (e.phone_hash is not null and s.phone is not null))
       and (date_trunc('milliseconds', e.occurred_at) = date_trunc('milliseconds', s.stamped_at)
            or exists (select 1 from public.sms_stop_holds h
                        where h.message_sid = e.message_sid
                          and date_trunc('milliseconds', h.held_at) = date_trunc('milliseconds', s.stamped_at))))
 group by k.row_kind order by k.row_kind;
```

This is the rule the send check uses (`stamp_explained` in `0426`), with one difference. A hashed ledger row shows no phone number, so it
is matched by its exact time, or by the hold that step 2 below writes.
A stamp with no usable phone needs nothing: that row cannot be texted.

**Find their message ids, read-only.** The older application wrote each one in the audit log. Set the start to when `0410` was applied, or
to when the rollback began. The output is message ids and times only. An empty list while the count above is not 0 means the start is too late:

```sql
select a.metadata->>'twilio_message_sid' as message_sid, min(a.created_at) as received_about
  from public.audit_logs a
 where a.action = 'sms_opt_out' and a.metadata->>'source' = 'twilio_stop' and a.created_at >= '<start>'
   and not exists (select 1 from public.sms_inbound_receipts r where r.message_sid = a.metadata->>'twilio_message_sid')
 group by 1 order by 2;
```

The audit log lists only STOPs that stamped a row. Twilio's inbound log is the full list, and after a rollback it is the one to use (§7).

**Record each one, oldest first.** The writer is `public.record_sms_keyword`, the command the inbound route also uses. `scripts/sms-record-stop.mjs` calls it.
Each write needs the owner's per-change approval. For each message id:

1. Open the message in the Twilio console (Monitor → Messaging logs). Read its From (the client) and its To (the number they texted).
   Keep both out of tickets, chats and command lines.
2. Tie the row stamps to the message, so that they do not outlast it. This prints a count only, and 0 or empty means no row was stamped:

   ```sql
   select sum(public.record_sms_stop_holds('<MessageSid>', x.stamped_at, x.client_ids, x.entry_ids)) as rows_held
     from (
       select s.stamped_at,
              array_agg(s.id) filter (where s.row_kind = 'client') as client_ids,
              array_agg(s.id) filter (where s.row_kind = 'new_client_waitlist_entry') as entry_ids
         from (
           select 'client' as row_kind, c.id, c.sms_opted_out_at as stamped_at
             from public.clients c where c.sms_opt_out_source = 'twilio_stop'
           union all
           select 'new_client_waitlist_entry', w.id, w.sms_opted_out_at
             from public.new_client_waitlist_entries w where w.sms_opt_out_source = 'twilio_stop'
         ) s
        where exists (
          select 1 from public.audit_logs a
           where a.action = 'sms_opt_out' and a.entity_type = s.row_kind and a.entity_id = s.id
             and a.metadata->>'twilio_message_sid' = '<MessageSid>'
             and a.created_at between s.stamped_at - interval '10 minutes' and s.stamped_at + interval '10 minutes')
        group by s.stamped_at
     ) x;
   ```

3. Record the STOP with the tool. It needs the application's complete phone keyring (`SMS_PHONE_HASH_KEYS` and
   `SMS_PHONE_HASH_ACTIVE_KEY`) in the environment of the approved operator runtime, as the continuity check below does. Type each
   number at its silent prompt, as `+` and digits. Without `--apply` it only reads:

   ```bash
   read -rs HONE_OPS_DB_URL && export HONE_OPS_DB_URL
   read -rs STOP_FROM
   read -rs STOP_TO
   printf '%s\n' "$STOP_FROM" "$STOP_TO" | node scripts/sms-record-stop.mjs --message-sid <MessageSid> --sent-to known
   printf '%s\n' "$STOP_FROM" "$STOP_TO" | node scripts/sms-record-stop.mjs --message-sid <MessageSid> --sent-to known --apply
   unset STOP_FROM STOP_TO HONE_OPS_DB_URL
   ```

   Which number it was sent to decides what the STOP blocks:
   - **The shared number, before the day in §2b:** use `--sent-to unknown` and pipe `STOP_FROM` only. The STOP blocks every number, and no
     START lifts it.
   - **A studio's own number:** use `--sent-to known` with that number. Before the day in §2b, first run it once more with the shared number
     as `STOP_TO` and the message id followed by `shared`.
   - **The shared number, from that day on:** use `--sent-to known` with the shared number.

   The dry run answers `would_record`. With `--apply` the answer is `recorded`, or `duplicate` when this STOP is already there for this
   phone. Repeating it is safe. Every other answer wrote nothing and exits 1:
   - `refused_from_is_a_hone_number` or `refused_to_is_not_a_hone_number`: the From and the To are swapped or mistyped, or the shared
     number is not listed yet (§2a).
   - `refused_id_used_for_something_else`: that message id is on file for another phone, or it was not a STOP. Check the id and the From.
   - `refused_a_key_is_missing`: the ledger holds rows under a key that is not in the keyring. Add the retained key.
   - `refused_waits_for_a_signed_retry`: this release holds that STOP and only Twilio's own signed retry may complete it. Its rows stay
     blocked. Leave it and escalate.

   **Only while neither phone hash key has ever been set**, for example in the rehearsal of §9, the same write in plain SQL is below. It
   stores the plain number, so never use it once the keys are set. The database refuses it (55000) as soon as the ledger holds a hashed row.
   Put it in a file only you can read, run it with `--file`, then delete it. Write the To in place of `null` where the list above says `known`:

   ```sql
   select public.record_sms_keyword(null, '<From>', 'stop', '<MessageSid>') as recorded;
   ```

4. Run the count again. A stamp that still has no ledger STOP keeps blocking its row. Leave it, and report how many are left.

An old STOP without a known receiving number remains in force across all senders. A new consent or a START
cannot lift it. A known STOP recorded under this release has different evidence. During the shared hold, a
shared STOP blocks every sender and a dedicated STOP blocks that sender and the shared number. A START
or UNSTOP applies only to its own number. Two independent STOPs need two restarts. A carried block stays
on the new number until its own restart. See §2b before considering any end to the hold.

A late STOP counts from the moment it is recorded. If the person already sent START, keep the block until
another valid restart. Never create consent from a restart.

### Consents the older application took (after the deploy, and after any rollback)

The previous application stores a booking stamp without proof of the phone number the client agreed to.
Keep that evidence. For each allowlisted studio, count the gap beginning at the apply or rollback and ending
when the new application became active. Use the approved read-only procedure and retain aggregate counts.

```bash
node scripts/sms-consent-gap.mjs --studio <uuid> --from <when 0409 was applied, or the rollback began> --to <when this release went live>
```

The tool refuses writes. Run it again to verify unchanged counts. Check `missing_from_the_ledger`
and `missing_without_email` before reopening. Never copy a stamp, infer consent from delivery or use START
as personal agreement. A client with no verified email or text channel requires an approved follow-up plan.
Otherwise use email until personal reconfirmation. A reminder still in its window may run after reconfirmation.
Never replay a booking confirmation. Review `public_booking_sms_consent_ledger_failed` separately.

### Compare texting before and after

For each studio that already texts, take one time and use it for both runs:

```bash
node scripts/sms-continuity-check.mjs sql --studio <uuid> --phase before --at <time>
node scripts/sms-continuity-check.mjs sql --studio <uuid> --phase after --at <time>
node scripts/sms-continuity-check.mjs compare before.json after.json
```

The first two print one read-only statement each for plaintext ledgers. Run the first before `0409` and the second after
deployment and the two recoveries above. Keep the approved aggregate output as JSON. Use the same timestamp.
If phone hashing is configured or a hashed keyword has ever been recorded, **replace the second statement** with
the following read inside the approved application boundary. It requires separate permission for a scoped read. Never
copy contacts, keys, connection strings or query parameters into a terminal transcript, log or support ticket.

```bash
node scripts/sms-continuity-check.mjs read --studio <uuid> --phase after --at <time>
```

The operator runtime supplies `HONE_OPS_DB_URL` and the application's complete retained phone keyring in memory.
Use the approved read-only operator connection with visibility into both ledgers. A service role by itself
cannot read the private waitlist ledger. A permission error or row filtering stops the check. Never change
grants or policies to obtain a result.
First verify the active and historical key identities against the approved deployment. The command normalizes the
selected studio's numbers in a single read-only snapshot, computes the matching evidence in memory and binds it by
stable client order. No keys go to SQL. The result contains the same counts, settings and sender suffix as the
plaintext check. Never save the input rows or enable parameter logging. A missing key, failed read or incomplete
result stops comparison. Do not retry by omitting the keyring or supplying empty hashes.
Check both keyword history and verified waitlist text choices for missing keys, even for an empty studio.
This is a before-and-after check for the shared rollout, before mixing senders. It conservatively counts
standing copies as stopped. It cannot certify delivery after an account transition. Rehearse the actual
send gates for independent and copied STOPs separately. A malformed result or multiple rows stop the check.

Compare only the aggregate before and after results. The comparison prints one line per value and exits 1 on any
unexplained change. A `STOP` line means do not go on.
Bookings, cancellations and new consents after `--at` do not count. A client who sent STOP, changed phone, was archived or was moved to
another time between the two runs still changes a count: find that change before accepting it.

## 7. Rollback

- **Per studio, immediate:** turn the switches off (§4 with `false`). The next cron fire, or the next invitation, sends nothing.
- **No data rollback is needed.** None of the three migrations writes data:
  - `0206` is additive, with no trigger on any existing table;
  - `0207` redefines one function;
  - `0208` adds nullable columns and two `service_role` commands, and replaces checks and a guard that every existing row already satisfies.

  Rolling the application back after `0208` is safe: the earlier application calls neither command. The ledger holds no body or phone number. The consent backfill's records are a separate, approved write, and consent evidence is write-once.
- **`0210` writes no data either.** Rolling the SMS-04 application back is safe: the earlier application calls `0208`'s signup command, which `0210` leaves in place, and never calls the join-text claim. Turning the waitlist switch off stops join texts at once.

### Rolling the application back over the texting stack (HON-93)

A STOP taken by this release keeps working after a rollback: its inbound route stamps every matching client row on every STOP, so an older application refuses those clients. A STOP taken by the older application during the rollback is not in the ledger, so it must be recorded before rolling forward (next step). These limits remain. Each one leaves texting stricter, or needs the operator check named here before the rollback:

- **After any rollback, before rolling forward: record the STOPs that arrived meanwhile.** The older application writes no ledger row. It leaves nothing at all for a phone with no client or waitlist row, or for a row that an earlier STOP already stamped, even if the client has since sent START. It also does not read a plain request such as "stop texting me".
  1. Read-only first. In the Twilio console (Monitor → Messaging logs), list the inbound messages to every number Hone sends from (the shared number and each studio's own), from the moment the rollback went live. Note the MessageSid of each message that is an opt-out word or a plain request to stop (`SMS_OPT_OUT_KEYWORDS` in `lib/sms/keywords.ts`, and the rule in `lib/sms/plain-stop.ts`; its examples are the two lists in `tests/app/api/twilio-inbound-plain-stop.test.ts`). Keep no phone number and no message text.
  2. Drop the ones the ledger already has: `select m.sid from (values ('<MessageSid>'), ('<MessageSid>')) m(sid) where not exists (select 1 from public.sms_inbound_receipts r where r.message_sid = m.sid);`
  3. Record the rest oldest first with `scripts/sms-record-stop.mjs`, as in §6, *STOPs the older application took*. Record the STOPs only, never a START: a client who sent both stays stopped.
  4. Roll forward. Then list once more from step 1 up to the moment the deploy went live, and record any that arrived in between.
- **Before returning to an older application**, hold registration and sending on both routes. The old build
  relies on row stamps and can send pending reminders to a changed number. Inventory every affected studio,
  including any paused studio. Under separate window authority, record and disable all four older-build SMS
  switches for each, block re-enablement, prove no sends and verify email continuity before switching builds.
  A studio pause alone is insufficient on an older build. Hold if coverage is incomplete. Do not modify the
  Canadian sender or silently suspend delivery for a live studio. Preserve ledgers and all evidence.
- **START does not clear row stamps** (documented, fails closed). A START lifts the STOP in the ledger only. After a rollback to main, a client who sent START stays stopped there and gets email. A new yes does not lift the stamp either.
- **Bookings during rollback.** Count the gap again under §6. Keep these clients on email until each personally reconfirms the current phone. Retain the binding and STOP ledgers. Reconcile failed deliveries, all inbound opt-outs and outstanding reminders before any authorized restoration.
- **Below this release after `0427` is applied: the operator pause is not read** (documented, not changed). The older application does not call `studio_sms_pause_state`. Before this rollback, turn off every switch (§4) for each paused studio; a paused studio's switches stay off until it is unpaused.
- **Below this release after `0428` is applied: an email-only choice is not read** (documented, not changed). The older application would text an entry that chose email only. Before this rollback, count (read-only) the `waitlist_sms_reconsent_events` rows with choice `email_only`; if any exist, pause each of those studios with the operator pause (`set_studio_sms_pause`) first; it stops all of that studio's texts in this release until resumed. The application before this release does not read the pause (above), so also turn every texting switch of that studio off, and check them while the older application is live. The studio's own waitlist text setting is not enough: its owner can turn it back on. Rolling `0428` itself back is refused (55000) until those studios are paused, and resuming one after either rollback texts its email-only clients again. Before removing the `0476` lookup or deploying a version that ignores it, pause every studio with sender-bound choices using `set_studio_sms_pause`. Removing the lookup discards the number restriction even though the records remain. Prefer keeping both migrations. Before any separately approved `0428` reversal, export the complete choice history under restricted access. Reapplying the migration cannot restore deleted choices. Keep sends paused until both the choices and sender restrictions have been restored and verified.

## 8. Willow acceptance (real device, the Willow owner)

- [ ] A 24h and a 2h reminder arrive for a real appointment, in Willow's local time, with a working manage link.
- [ ] Moving an appointment **before** its reminder goes out produces a reminder naming the new time. Cancelling it stops the reminders.
- [ ] STOP stops texts. Email reminders continue.
- [ ] An invited, consenting prospect receives exactly one text. Its link opens the invitation, and its deadline matches the email.
- [ ] (SMS-04) A NEW joiner who answers Yes receives exactly one join text. A resubmission and a No receive none, and nobody already waiting receives one.
- [ ] No duplicate text in any of the above (ledger: one `accepted` per message).
- [ ] An undelivered text appears as an `sms_delivery_failed` alert.

## 9. Rehearse the release for a studio that already texts (local stack only)

```bash
E2E_SUPABASE_URL=... HONE_LOCAL_DB_URL=... node scripts/rehearse-texting-continuity.mjs --today <checkout of the live application> --out <new folder>
```

The database must have the migrations production has and none of this release's. The run seeds one Canadian studio on the shared number,
drives both applications against a fake Twilio, and stops at the first difference from `tests/db/rehearsal/texting-continuity/expected.ts`.
It applies both steps in the three parts of *Two steps*, repeats the STOP copy between the steps, and checks today's application after each part: a booking on the public form,
confirmation, reminder and waitlist texts, a STOP, and a visit that staff move and one that they cancel, each with its email to the client.
After the move and the cancellation only the moved visit gets a reminder, at its new time. The STOPs of all parts are then recovered as in §6.
The run calls the application's own actions inside one process, signed in as the studio's owner. It does not press the buttons in a browser.
`REHEARSAL_TWO_HOUR_TEXTS=off` gives that studio no two-hour texts; `REHEARSAL_HOLD_UNTIL=YYYY-MM-DD` sets the shared number's day.
It also runs that studio beside a US studio with its own approved number while the commercial account is present, on, and failing.
The run ends with *Rollback after dedicated traffic* (§2d): after US texts, both US switches off, the paused studios' choices off by the SQL printed
there, then the live application again. No US text goes out, the US client still gets the email, and the Canadian studio texts as it does today.
It runs the recovery SQL of §6 as printed there, so a change to that SQL is tested by running this again.

## Known limitations (deliberate, follow-ups)

- **Accepted for P0 by operator decision (2026-10-08), carried by SMS-03 (`docs/13`):**
  - **D1(a), the residual duplicate window.** An invocation that dies, or a `record_sms_result` that errors, in the one round trip after Twilio accepted can lead to one repeat reminder about 15 minutes later. It is monitored by the §6 query.
  - **D2(a), the in-flight cancel/move window (Codex P1 4224110906).** A cancel or move that commits while the provider call is in flight is not seen. The window is typically under a second, and the email reminder has the same one.
- **D4(2): prospect numbers are not verified (§5).** This is accepted under Roadmap v1.25.

- **A move after a reminder already went out gets no new reminder** (email and SMS, unchanged from before SMS-02). Specified follow-up **SMS-03** in `docs/13_BACKLOG_AND_DECISIONS.md`, with its design, required tests and acceptance criteria. Willow acceptance should not move an already-reminded appointment and expect a second reminder.
- **No owner UI for the SMS switches:** SQL only (§4).
- **The practitioner's invitation result shows the email's disposition.** The text's outcome lives in the ledger.
- **An attempt Twilio never reports on stays `unknown`** (§6 query).
- **Per-studio senders (#716) are still held:** all SMS use the shared platform sender, per the 2026-09-18 decision.
- **SMS-04: one join text per number per 24 hours, across studios.** Two people sharing a number, or one person joining two studios in a day, get one join text. Each still gets the email acknowledgement.
- **SMS-04: the join text belongs to the joining request.** If that request's post-response work never runs within 15 minutes, no join text is sent later. The email acknowledgement is unaffected.
- **SMS-04: `0208`'s signup command is kept** for the rollout window. Retiring it is a later, separate migration.
