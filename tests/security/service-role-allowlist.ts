
export type ServiceRoleAllowlistEntry = {
  path: string;
  purpose: string;
  why: string;
  scopeGuard: string;
  justificationOnly?: true;
};
export const SERVICE_ROLE_ALLOWLIST: ServiceRoleAllowlistEntry[] = [
  {
    path: "lib/sms/owner-delivery-notice.ts",
    purpose: "Tell the owner when a client's US number cannot be texted from the number this studio's texts actually leave from.",
    why: "resolve_approved_studio_sms_sender is service_role only. The read runs only for the studio's owner and only for that studio, and returns the sending number and service, never another studio's.",
    scopeGuard: "if (!isOwner) return null;",
  },
  {
    path: "lib/waitlist/mobile-verification/twilio-verify-provider.ts",
    purpose: "Refuse a phone code for any studio that the older Twilio account does not serve, because codes leave that account only.",
    why: "Which account owns a studio's sender (0650) is readable by service_role alone, and the waitlist page has no session. servedByLegacyAccount passes only the studio id its caller already resolved and reads one yes or no. No DML; an unreadable answer sends no code.",
    scopeGuard: "legacyAccountServes(createAdminClient(), studioId)",
  },
  {
    path: "lib/sms/subaccount-key.ts",
    purpose: "Ask whether an account id is a studio's own Twilio subaccount and still in use, before its key is used to text, read or check a Twilio signature.",
    why: "0650's studio_twilio_account is EXECUTE-granted to service_role alone, and a Twilio webhook has no session. subaccountKey reads one row by the exact account id, after its shape is checked, and only the studio id and the state. No DML; an unknown account gets no key and Twilio is not asked; a suspended or closed one gives its key only to check an incoming text.",
    scopeGuard: "\"studio_twilio_account\", [{ p_studio_id: null, p_account_sid: accountSid }]",
  },
  {
    path: "app/(app)/settings/messages/email-templates/logo-actions.ts",
    purpose: "Store or remove a studio's email logo in the public studio-email-assets bucket.",
    why: "The bucket has no client object policy, so only the server writes it. Each action refuses a non-owner before any storage call, writes only under studio/<the server-derived studio id>/ with a random name, and records the path through the owner's own session command (save_studio_email_branding), which re-checks ownership. Removal deletes only a path under that same prefix.",
    scopeGuard: "studio/${studio.id}/",
  },
  {
    path: "lib/sms/texting-limits.ts",
    purpose: "Count the parts of one text against the limits of the studio before it is sent, or refuse it.",
    why: "0660's reserve_studio_texts and 0663's reserve_shared_texts are EXECUTE-granted to service_role alone, and texts leave from cron jobs and public pages without a session. reserveText takes the account sendSmsSafely was given from the stored sender and the number of parts; the answer is one of a few words. No table DML; an unreadable answer sends nothing, and the studio on Hone's list is never asked about.",
    scopeGuard: "\"reserve_studio_texts\", [{ p_account_sid: account.accountSid, p_parts: parts }]",
  },
  {
    path: "lib/billing/receipt-number-issue.ts",
    purpose: "Issue or read a client's frozen receipt number and snapshot for the client portal.",
    why: "Portal sessions have no Supabase identity, so the portal calls issue_client_payment_receipt, granted to service_role only. The studio and client come from the validated portal session, and the SQL command re-checks that the payment's appointment belongs to that client of that studio before issuing. The owner path uses the signed-in client, not service_role.",
    scopeGuard: "p_client_id: clientId",
  },
  {
    path: "lib/portal/receipts.ts",
    purpose: "List and render the signed-in portal client's own payment receipts.",
    why: "Portal sessions have no Supabase identity, and service_role has no SELECT on the payment ledger tables. The studio and client come only from the validated portal session; browser input supplies only the receipt source and payment id. The list comes from list_client_payment_receipts and each non-card receipt from issue_client_payment_receipt, both service_role-only SQL commands that scope to that studio and client. A receipt is rendered only from a snapshot whose client matches the session. Nothing else is read or written.",
    scopeGuard: "p_client_id: session.clientId",
  },
  {
    path: "lib/portal/part-paid.ts",
    purpose: "Show the signed-in portal client what they paid and what is left on their own part-paid visits.",
    why: "Portal sessions have no Supabase identity, and service_role has no SELECT on the visit bills, external payments or refunds. The studio and client come only from the validated portal session; there is no browser input. The one read is list_client_part_paid_visits (0585), a read-only SQL command granted to service_role only, which scopes to that client of that studio and returns nothing for an archived client or a studio whose portal is off. Nothing is written.",
    scopeGuard: "p_client_id: session.clientId",
  },
  {
    path: "lib/commissions/own-source.ts",
    purpose: "Read one practitioner's own commission records for their earnings page.",
    why: "The records behind a shared visit can show what a colleague earns, so practitioners cannot read them through RLS. The server reads them for the signed-in person's own id only, the command checks the studio, the rollout, the owner's switch and that the person is active, and the page renders only that person's lines.",
    scopeGuard: "signedInPractitionerId",
  },
  {
    path: "lib/supabase/invitation-destination.ts",
    purpose: "Preserve an explicit studio purchase when the buyer has only team invitations.",
    why: "Invitees cannot read team rows through RLS before acceptance. The check uses the verified signed-in address, returns only a routing decision for that account, and reads only one existing operator-origin invitation ID.",
    scopeGuard: "user.id !== userId",
  },
  {
    path: "app/api/cron/subscription-emails/route.ts",
    purpose: "Send the due sandbox billing notice to the configured test inbox.",
    why: "The authenticated scheduler claims one notice, rechecks its invoice and recipient, and records provider acceptance under the same lease.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "lib/subscriptions/send-notices.ts",
    purpose: "Send the due subscription emails, from the scheduler or right after the signed webhook saved them.",
    why: "The database leases each email to one caller. The webhook names one purchase, taken from its verified Stripe event; the invoice and the recipient are checked again before the send.",
    scopeGuard: "claim_hone_purchase_notice",
  },
  {
    path: "app/api/cron/subscription-retention/route.ts",
    purpose: "Delete signup attempts that never became a paid studio, 30 days after their last activity.",
    why: "Only the authenticated scheduler runs it. The database command keeps paid studios, Stripe-linked rows and any invoice or notice, and touches no sign-in account.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "lib/subscriptions/owner-billing.ts",
    purpose: "Read the owner's Stripe customer and subscription ids for the server-side portal and invoice calls.",
    why: "The signed-in status call no longer returns provider ids. The command returns them only for a user id the server has just verified, and only for that studio's active owner.",
    scopeGuard: "read_hone_billing_provider_ids",
  },
  {
    path: "lib/subscriptions/studio-offer.ts",
    purpose: "Read the $1 price an owner accepted, so the plan page and the restart show it.",
    why: "The agreement tables have no browser access. The page and the restart action pass the studio id they resolved from the session after the owner check; it reads one row and writes nothing.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/subscriptions/subscription-change.ts",
    purpose: "Finish an owner’s persisted tier change or cancellation.",
    why: "Only the service worker can claim a pending decision. It uses the customer, studio purchase and subscription from that decision and checks the Stripe result before applying it.",
    scopeGuard: "claim_hone_subscription_change",
  },
  {
    path: "app/(app)/settings/subscription/offer-actions.ts",
    purpose: "Accept Hone's new offer for the signed-in owner's own studio.",
    why: "accept_current_offer is service-only. The action takes the user from the session, checks that they own the selected studio and that the offer is the one on screen, and the command checks owner, studio and version again.",
    scopeGuard: "studio.id !== studioId",
  },
  {
    path: "app/(app)/settings/subscription/actions.ts",
    purpose: "Reserve a replacement subscription for a canceled studio.",
    why: "The server verifies the selected studio and active owner. The service-only claim checks the original billing owner again and rotates an expired intent only after checking its session at Stripe.",
    scopeGuard: "requireOwnerBilling",
  },
  {
    path: "app/api/billing/webhook/route.ts", purpose: "Apply a verified platform subscription invoice atomically.",
    why: "Only the signed test-mode invoice handler can invoke the single transaction for its existing attempt.",
    scopeGuard: "acceptBillingInvoice",
  },
  {
    path: "app/(auth)/no-access/checkout-action.ts", purpose: "Reserve or resume one paid signup for the verified owner.",
    why: "The service-only claim checks the authenticated user and membership. Browser input cannot select a user or price ID.",
    scopeGuard: "auth.auth.getUser",
  },
  {
    path: "lib/subscriptions/paid-awaiting-acceptance.ts",
    purpose: "Tell /no-access that an owner's payment was bound (0424) to the studio the operator made first, so it stops waiting and sends them to accept the owner invitation.",
    why: "hone_owner_signup_state is service_role only (0424). The page asks it only about the signed-in user's own verified email, and only when that user's one pending invitation (my_pending_invitation, row-scoped) is an owner's; it returns booleans and counts, never another account's data.",
    scopeGuard: "hone_owner_signup_state",
  },
  {
    path: "lib/sms/client-consent-state.ts",
    purpose: "HON-93 chart: show whether a client's texts are paused for want of a current agreement, with a Request text consent button.",
    why: "0426's sms_send_permission_facts is EXECUTE-granted to service_role alone. loadClientTextConsentState creates the admin client only for a client with a textable number and passes it only to resolveStudioSmsSender and readSmsPermissionFacts for the server-resolved studio and the phone of a client the member already read through their own RLS-scoped client. Returns one of two state names and, while the legacy-consent grace keeps the client's reminders going, the grace end date; never a phone. No table DML.",
    scopeGuard: "readClientTextConsent(createAdminClient(), studio, client)",
  },
  {
    path: "app/(app)/clients/[id]/sms-consent-request-actions.ts",
    purpose: "HON-93 Request text consent: email a client a signed link to agree to the current text wording themselves.",
    why: "Mirrors Send portal link: the client is read WHERE studio_id = the practitioner's studio (issueSmsConsentRequest), rate-limited per practitioner and client. It writes nothing; it cannot record consent (tests/security/sms-consent-writer-guard.test.ts).",
    scopeGuard: "issueSmsConsentRequest(createAdminClient(), {",
  },
  {
    path: "app/text-consent/[token]/page.tsx",
    purpose: "HON-93 public renewal page: show a client the studio's request, from a signed expiring link.",
    why: "No session exists on this public page; the HMAC token (lib/sms/consent-request-token.ts) names the studio and client, and loadSmsConsentRequest reads only that client WHERE studio_id matches and the studio row, returning the display name and a masked number. No DML.",
    scopeGuard: "loadSmsConsentRequest(createAdminClient(), token, new Date())",
  },
  {
    path: "app/text-consent/[token]/actions.ts",
    purpose: "HON-93 public renewal submit: record the client's own agreement to the current wording.",
    why: "No session exists; the signed token binds studio, client and the number on file. The only write is record_sms_consent (service_role only, 0426) with source practitioner_requested, after the client ticked the box; rate-limited per token and IP.",
    scopeGuard: "confirmSmsConsentRequest(\n    createAdminClient(),",
  },
  {
    path: "app/waitlist-texts/[token]/page.tsx",
    purpose: "HON-93 / 0428 public page: offer a waitlist client two choices for one studio, texts (START then a code) or email only, from a signed expiring link.",
    why: "No session exists on this public page; the HMAC token (lib/sms/waitlist-reconsent-token.ts) names the studio and entry and binds the number. loadWaitlistReconsent reads that entry's number through the service_role-only 0428 reader, the studio's name, and 0428's state; it returns the name and the last four digits. No DML.",
    scopeGuard: "loadWaitlistReconsent(db, readReconsentStudio(db), token, new Date())",
  },
  {
    path: "app/waitlist-texts/[token]/actions.ts",
    purpose: "HON-93 / 0428 public steps: send a Verify code on the client's request and record their texts choice once the code is approved, or record email only.",
    why: "No session exists; the signed token binds studio, entry and number, and every step is rate limited per token. The code goes through the shared Verify flow (IP and entry gates, allowlist, 0427 pause, STOP check) after 0428's begin_waitlist_sms_reconsent; the only writes are record_waitlist_sms_reconsent after the provider approved the code, and record_waitlist_sms_email_only (both service_role only). Neither lifts a STOP.",
    scopeGuard: "limitTokenRoute({ routeClass: \"cancel_submit\", token, headers: h })",
  },
  {
    path: "lib/sms/studio-pause.ts",
    purpose: "HON-93 / 0427: read whether an operator paused one studio's SMS, before a waitlist Verify code or a provisioning or adoption test text; and whether the studio has its own approved, unpaused sender, before a waitlist Verify code.",
    why: "0427's studio_sms_pause_state is EXECUTE-granted to service_role alone. studioSmsPaused passes only the studio id its caller already resolved (the verification context's studio, or the provisioning input's studio) and reads one boolean; readStudioSmsPauseState reads the same boolean for the shared-sender fallback with its caller's service-role client; on a chain without 0427 (deploy before apply) the reads answer not paused and no legacy sender, the state production has today. studioHasApprovedOwnSender calls 0427's resolve_approved_studio_sms_sender (service_role only) for that one studio and reads only whether exactly one sender row came back. readLegacyStopSender calls 0427's sms_legacy_stop_sender (service_role only) with its caller's service-role client and reads one number, the shared number pre-stack STOPs were attributed to. No table DML; a failed read counts as paused for sending and is never shown as a pause.",
    scopeGuard: "rpcAcrossStackSignatures(admin, \"studio_sms_pause_state\", [{ p_studio_id: studioId }])",
  },
  {
    path: "lib/email/render/published-snapshot.ts",
    purpose: "Read whether a studio turned on its own email templates, and its published wording and branding, when a client email is sent.",
    why: "Read-only. Sends run from crons, public booking and server actions with no owner session. Each read is scoped by the server-derived studio id of the email being sent and the fixed template key; only the published row is read, never a draft, and any failure sends the code email unchanged.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/billing/visit-payment-chart.ts",
    purpose: "Choose which chart checkout uses when a visit has two: the one that already holds the visit's card payment.",
    why: "Read-only. A staff member who opens checkout has no RLS read on payment attempts. The charts come first, read by studio and appointment, and the attempts are read only for those charts and the same server-derived studio. It returns one chart id and no payment detail.",
    scopeGuard: ".eq(\"studio_id\", args.studioId)",
  },
  {
    path: "lib/billing/appointment-card-guard.ts",
    purpose: "HON-255: read a visit's card charge attempts (and its charts, deleted ones included) so a second card charge, or deleting a chart that holds card money, is refused.",
    why: "Read-only. Called only after the owner-gated prepare action, the session-payment executor, or the delete action has resolved the studio server-side and proved the session is visible. A deleted chart's payment must still be seen, and a staff practitioner deleting a chart has no RLS read on payment attempts. Every query is scoped by the server-derived studio id and by the appointment or session id; it writes nothing and returns only a verdict.",
    scopeGuard: ".eq(\"studio_id\", args.studioId)",
  },
  {
    path: "lib/billing/card-declined-email.ts",
    purpose: "HON-285: email a client once when a late-cancellation or no-show fee charge on their saved card is declined, off unless the studio's operator-controlled switch is on.",
    why: "Runs inside the Stripe payment_failed webhook, which has no user session, after the decline is verified and recorded. Reads one charge attempt, its studio, client and appointment, every query scoped by the attempt's own studio id, and calls only the two service-role claim commands of 0514 (claim_client_email_send, record_client_email_result). Writes no business row; a failure never changes the reconciliation.",
    scopeGuard: "[\"studio_id\", studioId]",
  },
  {
    path: "app/(app)/clients/[id]/consent-request-actions.ts",
    purpose: "HON-286: the studio owner's \"Ask to sign\" button emails a client one link to sign the consent forms that need attention, off unless HONE_CONSENT_REQUEST_EMAIL_ENABLED is true.",
    why: "Runs only after the env gate, the signed-in practitioner and studio are resolved server-side and the actor is an active owner. lib/consent/consent-request-email.ts reads that studio, the client, the active non-card consent templates, the client's latest signatures, intake and next visit, every query scoped by the server-derived studio id, and calls only the two service-role claim commands of 0514 (claim_client_email_send, record_client_email_result) because those have no authenticated grant. The only write outside the claim store is the open intake's link-issued stamp, the same one the intake resend makes. It never writes a consent signature.",
    scopeGuard: "studioId: studio.id",
  },
  {
    path: "lib/billing/refund-confirmation-email.ts",
    purpose: "HON-311: email a client once when a refund of their payment settles (card or recorded cash/e-transfer, full or partial), off unless HONE_CLIENT_REFUND_EMAIL_ENABLED is exactly true.",
    why: "Runs after a refund settles: in the owner's refund actions (studio resolved server-side), the refund runner, and the Stripe refund webhook, which has no user session. Reads one settled refund (no reason column) and its external payment only through 0557's studio-scoped service-role reads (read_payment_refund_for_email, read_payment_refund_ids_for_email), then its card payment, appointment, studio and client, every query scoped by the server-derived studio id, and calls only the two service-role claim commands of 0514. Writes no business row; a failure never changes the refund.",
    scopeGuard: "[\"studio_id\", studioId]",
  },
  {
    path: "lib/portal/presentation-server.ts",
    purpose: "Render only published client portal copy, or the owner's classic-portal choice, for one studio.",
    why: "Portal sessions have no Supabase authenticated identity. The route resolves the studio from its validated portal session, then reads only that studio's published copy and classic flag; service_role cannot select the draft column.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/audit/governed-writes.ts",
    purpose: "SEC-003: only the existing archive/unarchive and owner-export audit emissions after direct member INSERT closure.",
    why: "Internal server-only existing archive/unarchive and owner-export writers. Session getUser and exact active actor/user/studio checks precede service-client construction; archive additionally checks exact client via RLS and export requires owner plus bounded registry metadata. Final membership FOR UPDATE and hardcoded audit insertion are in two explicit narrow service-only 0242 commands under their same existing trusted non-runtime owner. Owner/context/ACL and runtime MEMBER/SET assumptions are checked fail-closed;0178 keeps service_role SELECT-only on practitioner identity, with no new UPDATE grant. There is no separate app-read/direct-INSERT authority decision. Missing/refused/malformed commands fail closed, no old API/table fallback. New command EXECUTE capability needs explicit source/ACL approval; no user/table grants. No generic caller-supplied action/entity/actor metadata. Export refuses bytes on failure; archive failures, including thrown audit reads/transport, return the curated best-effort refusal so committed state/revalidation/redirect survive.",
    scopeGuard: "freshAuditMembership",
  },
  {
    path: "app/(app)/settings/integrations/text-messaging/actions.ts",
    purpose:
      "HON-93 (e) owner number picker: the sole application caller of 0191's claim / lease / finalize / fail commands, through createProvisioningStore.",
    why: "0191 grants provisioning commands to service_role only. Every action resolves the studio and acting practitioner through getCurrentPractitionerWithStudio() and refuses non-owners before creating the admin client. The claim re-derives the active owner and keeps one live sender per studio. A saved setup retry rereads the matching sender through the owner's session and the service-only registration snapshot. It uses the stored service ID server-side and runs the existing adoption checks and test text. The same studio scope applies to 0429 consent and verification. Successful live setup runs the campaign check, which uses checked_at-guarded campaign evidence or the updated_at-guarded toll-free registration write. Toll-free verification checks the owner and reads the sender through that session before requesting a verification session. This file performs no table DML. The owner-only customer profile flow uses the studio from the session and service-only profile storage.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/integrations/text-messaging/turn-on-actions.ts",
    purpose: "HON-93: the owner of an existing Canadian studio turns its texts on, through 0663's turn_on_shared_texting.",
    why: "0663 grants its commands to service_role only. The action resolves the studio and acting practitioner through getCurrentPractitionerWithStudio() and refuses non-owners before creating the admin client. The studio and owner come from the session, never the form. The command re-derives the active owner and asks the rule of 0663 again. This file performs no table DML.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/integrations/text-messaging/simulator-actions.ts",
    purpose: "HON-93 synthetic Kappa only: the owner's simulated carrier answers, texts, delivery reports and replies.",
    why: "simulatorOwner() refuses unless the build carries KAPPA_OWNER_ACCEPTANCE and the signed-in practitioner owns the studio, before the admin client is built. The studio comes from the session; the appointment and client are read through that session. The admin client drives only the existing service-only SMS commands, and one read of the studio's own ledger row. The STOP check looks up another studio on the shared number and returns only whether the phone is stopped there, never which studio. No real provider is reached: sends happen only inside simulateTexts, from a synthetic 555 number, and webhooks are signed with a per-process random key.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/integrations/text-messaging/page.tsx",
    purpose:
      "HON-93 slice 4: whether the owner's active number is APPROVED, from 0423's resolve_approved_studio_sms_sender, so the page never says a number is sending while its carrier campaign is pending.",
    why: "The page calls requirePractitionerWithStudio() and refuses non-owners before reading the sender through the owner's session. The admin reader uses the server-derived studio for the approval verdict and reconciles recovery with the same sender row. The 0226 read rechecks the owner and returns the bound number of an unfinished claim. The page passes the safe recovery fields to the setup form and keeps the service ID server-side. The admin client executes only definer reads. The owner-only customer profile flow uses the studio from the session and service-only profile storage.",
    scopeGuard: "requirePractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/waitlist/profile-actions.ts",
    purpose:
      "WAIT-04A owner surface — the sole caller of set_waitlist_entry_availability, create_practitioner_waitlist_entry and import_legacy_waitlist_entry (all migration 0193).",
    why: "All three commands are `security definer` and EXECUTE on each is granted to service_role ALONE — revoked by name from public, anon, authenticated AND service_role first, so no browser role can reach them and this module is the only application path. The action resolves the studio and the acting practitioner server-side via getCurrentPractitionerWithStudio() and passes the server-derived studio.id + practitioner.user_id; the browser supplies a preference, a name, an email, a phone, a provenance and a date, and never a studio_id, user_id or role. Each command independently re-derives membership AND owner role from (studio_id, user_id) through new_client_waitlist_resolve_owner, and set_waitlist_entry_availability additionally scopes the entry by BOTH id and studio_id so a cross-studio id is simply not found. `authenticated` holds SELECT and nothing else on new_client_waitlist_entries (0185) and column-SELECT only on new_client_waitlist_entry_preferences (0193), so there is no direct-DML alternative to any of this. This file performs no waitlist DML of its own and reads no table through the admin client.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/waitlist/over-invite/actions.ts",
    purpose:
      "Owner-confirmed invite beyond the estimate: creates the owner's one batch, runs only THAT batch's first rounds, stops it, and runs the owner's separately confirmed retries.",
    why: "The batch commands (create, preview, claim, settle, replace, stop) are `security definer` with EXECUTE granted to service_role ALONE, so no browser role reaches them and this module is the only application path. Every action resolves the studio and the acting practitioner server-side via getCurrentPractitionerWithStudio() and refuses a non-owner before anything runs; the form supplies a selection, a service and a window, never a studio, user or role id. The confirm action's rounds are claimed in `scoped` mode (its own batch AND its own owner, checked in the database against the batch's studio), never the unscoped claim, which only the background route may use. The retry targets are read through the OWNER's session (RLS) from the batches shown, never posted. This file performs no waitlist DML of its own.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/waitlist/over-invite/page.tsx",
    purpose: "Owner-only page for the over-invite flow: the consultation-fit estimate and a read-only preview of the selection (no recipient, no write).",
    why: "computeConsultationFit and the preview command are read-only helpers that need the service client. The page resolves the studio and the practitioner server-side via requirePractitionerWithStudio() and renders only an owner notice for a non-owner; every call is scoped to that studio and that owner. Persisted progress is read through the owner's own session (RLS), not this client, and the chooser receives names only.",
    scopeGuard: "requirePractitionerWithStudio",
  },
  {
    path: "lib/waitlist/over-invite-deliver.ts",
    purpose: "Delivery of one invitation email for a batch item: the studio's sender details and the observed-delivery record.",
    why: "Internal server-only helper used by the worker and the owner's retry after the claim or replace has authorised the item. The service client reads only the studio's own sender row, by the studio id the item itself names. It does NOT read the waitlist entries: service_role has no table privilege there, so the recipient address comes from the admit command's own answer, or, on a retry, from the owner's own session reader (RLS) passed in by the caller. Nothing here returns an address, a name or a token to a caller. It sends only the existing invitation email, with no SMS path.",
    scopeGuard: ".eq(\"id\", studioId)",
  },
  {
    path: "lib/waitlist/batch-send-check-live.ts",
    purpose: "The background batch run's send-time re-check of an item's opening: has the window ended, and is any consultation still bookable in it.",
    why: "Server-only, reached only from the over-invite runner in background mode (behind the cron route's CRON_SECRET check). The service client reads only the studio's slug, timezone and buffer, by the studio id the claimed item itself names; availability comes from the existing public slot reader. It does NOT read the waitlist entries or any client data, and returns only a verdict.",
    scopeGuard: ".eq(\"id\", studioId)",
  },
  {
    path: "lib/waitlist/over-invite-run.ts",
    purpose: "Server-side runner for the over-invite batch: claims rounds (scoped to one batch and owner, or the background round-robin), and settles each item.",
    why: "The claim, admit, settle and replace commands are `security definer` with EXECUTE granted to service_role ALONE. Callers are exactly two: the owner's confirm action (scoped mode, its own batch and owner) and the background route behind its CRON_SECRET check (background mode). The claim modes are a closed pair and any other shape claims nothing before reaching the database; every settle names the item's own studio and entry, and the database refuses a mismatch.",
    scopeGuard: "ClaimMode",
  },
  {
    path: "app/(app)/settings/waitlist/consent-actions.ts",
    purpose:
      "0208 owner surface — the sole caller of record_waitlist_sms_consent_by_practitioner, and a phone-wide STOP read before it.",
    why: "record_waitlist_sms_consent_by_practitioner is `security definer` with EXECUTE granted to service_role ALONE (revoked by name from public, anon, authenticated and service_role first). The action resolves the studio and the acting practitioner server-side via getCurrentPractitionerWithStudio() and passes the server-derived studio.id + practitioner.user_id; the browser supplies an entry id and the owner's three answers, never a studio_id, user_id, role, source or timestamp. The command re-derives membership AND owner role from (studio_id, user_id), scopes the entry by BOTH id and studio_id, locks it, and refuses STOP, existing consent, no phone and inactive entries. Before it runs, the action reads the entry's number through the OWNER'S OWN session client (0185's owner SELECT policy, scoped by id AND studio_id), then checks it through lookupPhoneWideSuppression, which reads opted-out clients and waitlist_prospect_suppression_candidates (0202, service_role-only) across every studio on purpose: STOP is phone-wide on Hone's shared sender, exactly as the STOP route applies it. What leaves the server is a refusal message, never another studio's row. A failed read refuses too. This file performs no table DML.",
    scopeGuard: "record_waitlist_sms_consent_by_practitioner",
  },
  {
    path: "app/(app)/settings/waitlist/window-capacity-actions.ts",
    purpose: "HON-7 owner-only estimate of how many consultations fit the window being offered.",
    why:
      "Reads the studio's slug, timezone and buffer, the canonical public slot list for the " +
      "selected service and dates. The COUNT of live invitations across all services is read through the " +
      "owner's own SESSION client (RLS owner policy), not this admin client: service_role has no SELECT " +
      "on that table. It writes " +
      "nothing and reserves nothing. The studio comes from getCurrentPractitionerWithStudio() " +
      "and the action returns { ok: false } for any non-owner before it constructs the admin " +
      "client; the browser supplies only a service id, a window length and weekdays, each " +
      "validated. This is a \"use server\" module, so it exposes the estimate and nothing else; " +
      "the live-invitation read is a head count scoped by studio_id from the session.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "lib/waitlist/times-feedback-owner.ts",
    purpose: "HON-7 / 0319 owner-side count, list and acknowledge of 'these times don't work' replies.",
    why:
      "count_/list_/acknowledge_waitlist_times_feedback are `security definer` with EXECUTE granted to " +
      "service_role ALONE (revoked by name from public, anon, authenticated and service_role first), and " +
      "waitlist_times_feedback has RLS on, no policy and no grant. This module issues RPC only and never " +
      ".from(). It is NOT a \"use server\" module and is imported only by the owner-gated settings page and " +
      "the owner-gated replies page/action, each of which passes the studio id and practitioner.user_id from " +
      "the session -- never a form field -- and each of which refuses a non-owner before calling it. Every " +
      "command re-derives ownership through new_client_waitlist_resolve_owner regardless. The count selects " +
      "no text; only the list returns a recipient's note, and nothing here logs a row or an error body.",
    scopeGuard: "count_waitlist_times_feedback",
  },
  {
    path: "lib/waitlist/followups-owner.ts",
    purpose: "HON-7 (0325): the owner's decline and withdrawal follow-up reads and commands.",
    why:
      "Every function passes the studio and the verified actor user id to a service_role-only command that re-derives " +
      "the owner role inside (new_client_waitlist_resolve_owner). The callers take both from the session (getUser), " +
      "never from a form field, and each refuses a non-owner before calling. Only readFollowUps returns the " +
      "recipient's answers, and only to the owner-gated settings page; the status read returns no name and no " +
      "answer. An unreadable result is unknown, never an empty list, and nothing here logs a row or an error body. " +
      "exportDeclineAnswersPage is the one export call site: the owner-only studio export (exportStudioDataAction) passes the " +
      "session user after its role refusal, the function (export_waitlist_decline_answers) re-derives ownership and returns zero " +
      "rows to anyone else, the raw table is never read, and an error carries no body.",
    scopeGuard: "p_actor_user_id",
  },
  {
    path: "lib/waitlist/client-notices.ts",
    purpose: "HON-311: the waitlist invitation reminder and the withdrawn/removed notice to a prospect, off unless HONE_WAITLIST_CLIENT_EMAILS_ENABLED is exactly true and the studio's own 0522 switch is on.",
    why: "Runs from the unscheduled cron sweep (no user session) and after the owner's own release or remove succeeded (studio resolved server-side). Reads the studio row by id and, through 0522's read-only functions, one invitation or entry of that studio; the sweep's list returns ids only, and each id is then read again under its own studio. Calls only the two service-role claim commands of 0514. Writes no business row; a failure never changes the release or removal.",
    scopeGuard: "p_studio_id: studioId",
  },
  {
    path: "lib/waitlist/decline-owner-email.ts",
    purpose: "HON-7 item 4: send, retry and report the owner email on a waitlist decline.",
    why:
      "waitlist_decline_owner_emails (0325) has RLS on, no policy and no browser grant; service_role may select and " +
      "update only, and inserts happen inside the decline function. The module touches ids, statuses, counts and dates, " +
      "never the invitee, and re-resolves each recipient as an active owner of the row's own studio with a confirmed " +
      "email before sending. The only reader outside the cron route is the owner-gated settings page, through " +
      "loadDeclineEmailStatus(studio.id, actor) after its role refusal; the studio id comes from the session. Off unless " +
      "HONE_WAITLIST_DECLINE_OWNER_EMAIL_ENABLED is exactly \"true\" and a SINCE instant is set.",
    scopeGuard: "recipient_practitioner_id",
  },
  {
    path: "app/api/cron/waitlist-decline-owner-email/route.ts",
    purpose: "HON-7 item 4: cron backstop for the owner decline email.",
    why:
      "Rejects any request without the CRON_SECRET bearer (isAuthorizedCronRequest) before building a client, then calls " +
      "dispatchDeclineOwnerEmail, which is inert while the flag is off, and runRetentionForCron (0326), which runs the scheduled erase " +
      "of overdue waitlist answers whatever the flag says. It returns counts only.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "app/api/cron/sweep-note-drafts/route.ts",
    purpose: "HON-130: scheduled retention sweep of autosaved note drafts (expired drafts and cleared rows).",
    why:
      "Rejects any request without the CRON_SECRET bearer (isAuthorizedCronRequest, a constant-time compare) before building a client, then calls the " +
      "service_role-only sweep_client_note_drafts() command, which deletes by updated_at in small skip-locked batches and returns a COUNT. It never reads " +
      "or returns draft text and never touches the clinical or budget tables.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "app/api/cron/sms-test-verification-purge/route.ts",
    purpose: "HON-93 0429: purges owner test-number verifications an hour past their start, on a clock as well as by each new start.",
    why:
      "Rejects any request without the CRON_SECRET bearer (isAuthorizedCronRequest) before building a client. It calls one command, " +
      "purge_expired_studio_sms_test_verifications (security definer, EXECUTE for service_role only), which deletes rows an hour past their start " +
      "and returns a COUNT. It reads no row, no number hash and no studio, and answers only that count.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "app/api/cron/sms-inbound-recovery/route.ts",
    purpose: "HON-93 0650: reads from Twilio the STOP and START texts to a studio's own number that could not be checked when they arrived.",
    why:
      "Rejects any request without the CRON_SECRET bearer (isAuthorizedCronRequest) before building a client. recoverInboundTexts claims one account at a time " +
      "through claim_twilio_inbound_check, reads that account's own message list with that account's key, asks unrecorded_twilio_messages which have no receipt, " +
      "and posts those to the inbound route signed like any other text, so that route's rules and receipt stay the only writer. It answers counts only.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "lib/sms/inbound-recovery.ts",
    purpose: "HON-93 0650: marks a subaccount whose incoming text could not be checked, so its texts are read from Twilio.",
    why:
      "A Twilio webhook has no session. noteUncheckedInbound calls note_unchecked_twilio_inbound (service_role only) with the posted account id; it sets one time stamp " +
      "on a subaccount Hone made and nothing on any other. The text itself is neither stored nor obeyed.",
    scopeGuard: "\"note_unchecked_twilio_inbound\", [{ p_account_sid: accountSid.trim() }]",
  },
  {
    path: "app/api/cron/sms-campaign-binding-sync/route.ts",
    purpose: "HON-93 slice 3: records each active studio sender's carrier-campaign status through 0229, so 0423 can tell an approved sender from a waiting one.",
    why:
      "Rejects any request without the CRON_SECRET bearer (isAuthorizedCronRequest) before building a client, and builds none unless live provisioning " +
      "is armed (TWILIO_HONE_REGISTRATION_ENABLED plus credentials). syncCampaignBindings lists studio ids with an active sender through studio_sms_campaign_sweep_batch (0429, service_role only), reads each studio's live sender " +
      "through get_live_studio_sms_sender_registration_state, and writes only through record_studio_sms_campaign_binding (service_role only, checked_at " +
      "guarded) or, for a toll-free number (HON-219), record_studio_sms_sender_registration (0217/0458, service_role only, compare-and-set on the " +
      "sender, the number and the record's updated_at). A failed read writes nothing. It returns counts only.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "app/api/cron/texting-setup/route.ts",
    purpose: "HON-93 0661: every ten minutes, asks Twilio about numbers that wait for its answer, then sends the owner's emails about setting up texts.",
    why:
      "Rejects any request without the CRON_SECRET bearer (isAuthorizedCronRequest) before building a client. It runs the same syncCampaignBindings as the daily look, " +
      "with the list from studio_sms_waiting_sweep_batch (0661, service_role only), so an answer is recorded and a number activated by the same commands. It returns counts only.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "lib/email/send-texting-email.ts",
    purpose: "HON-93 0661: sends a studio's owner the news about its texting number and up to three reminders to finish setting up.",
    why:
      "Runs from the cron route and after an owner's own check, never with a browser value. claim_studio_texting_email (0661, service_role only) picks the studio, the kind and the " +
      "owner's address; finish_studio_texting_email records the result under the lease it handed out. It reads no client.",
    scopeGuard: "claim_studio_texting_email",
  },
  {
    path: "app/api/cron/stuck-fee-sweep/route.ts",
    purpose: "Monitoring for the manual-fee feature: a non-mutating sweep that raises the critical ops alert for a stuck fee attempt.",
    why:
      "Rejects any request without the CRON_SECRET bearer (isAuthorizedCronRequest) before building a client, then calls " +
      "sweepStuckFeeAttempts, which only READS payment_charge_attempts and ops_alerts and writes only an ops_alerts row through " +
      "recordOpsAlertDurably. It never updates an attempt and never calls Stripe. It returns counts only.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "lib/waitlist/retention-run.ts",
    purpose: "HON-7 (0326): the daily route's scheduled erase of overdue waitlist decline answers, and the early crons' health check.",
    why:
      "Called only from cron routes that reject any request without the CRON_SECRET bearer before reaching it. The cleanup and failure-record " +
      "functions are service_role only and take no studio, client or id: they work on rows already past their deadline. Everything this module " +
      "returns, logs or alerts is a count, an age or an error class; it never reads an answer, a name or an id. It never throws.",
    scopeGuard: "runRetentionForCron",
  },
  {
    path: "lib/waitlist/retention-health.ts",
    purpose: "HON-7 (0326): read the erase heartbeat and raise deduped critical ops alerts when the daily erase is missed, failed or overdue.",
    why:
      "Reads waitlist_retention_health() (service_role only; counts, timestamps and an outcome word, nothing personal) and reads ops_alerts only " +
      "to dedupe its own event names inside a 23 hour window. Called only from cron routes after their CRON_SECRET check. Alerts carry counts, " +
      "ages in hours and an error class, never a studio, client, answer or id. It never throws.",
    scopeGuard: "waitlist_retention_health",
  },
  {
    path: "lib/sms/allowlist-alarm.ts",
    purpose: "HON-93: alert the operator once per studio per UTC day when a studio that texted in the last 30 days is refused only by HONE_SMS_STUDIO_ALLOWLIST.",
    why:
      "Runs only from the appointment SMS send path after the allowlist refused that studio, and only in production. Every read is scoped to " +
      "that one studio id: one sms_outbound_messages existence check over the last 30 days, and one ops_alerts read of its own event for " +
      "that studio since UTC midnight to dedupe. The alert carries the studio id and the refusal reason only, never a phone number or client. " +
      "It never throws and never changes the refusal.",
    scopeGuard: "input.studioId",
  },
  {
    path: "app/(app)/calendar/[id]/manual-fee-actions.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/calendar/actions.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/calendar/appointment-repair-actions.ts",
    purpose:
      "APPOINTMENT BOUNDARY B4 — governed appointment repair: revert_appointment_outcome (owner-only terminal -> confirmed) and set_appointment_notes_if_current (member notes correction with an exact expected snapshot).",
    // The scopeGuard is the RPC NAME rather than the generic
    // `getCurrentPractitionerWithStudio` that appears in nearly every
    // authenticated action, following the PR B1 tightening applied to
    // move-appointment-actions.ts. If this file ever stops going through the
    // governed command — for example by reintroducing a direct appointments
    // UPDATE — the allowlist test fails rather than silently continuing to
    // vouch for a justification that is no longer true.
    why: "Both write actions derive the studio and active practitioner server-side and call service-role-only commands. The commands recheck membership and scope appointments by id and studio id. The notes command compares the original saved text under the appointment lock before delegating the write and audit to 0173. The conflict reload uses the signed-in client and appointment RLS. This file performs no appointment DML of its own.",
    scopeGuard: "revert_appointment_outcome",
  },
  {
    path: "app/(app)/calendar/check-practitioner/actions.ts",
    purpose: "Owner-only explicit practitioner correction for one open appointment (the 'check the practitioner' list).",
    why: "The action resolves the studio + active practitioner server-side via getCurrentPractitionerWithStudio() and refuses any non-owner before any read; the browser supplies only an appointment id and a target practitioner id, both UUID-validated. The appointment, and its live linked sessions (a treatment record refuses the change), are read through the admin client filtered by BOTH id and the server-derived studio_id, and the only write is the move_or_reassign_appointment RPC (service_role-only), which independently re-validates the owner, the target (same studio, active) and the appointment state, and writes the audit row. This file performs no appointment DML of its own, sends no client email and writes no payment data.",
    scopeGuard: "move_or_reassign_appointment",
  },
  {
    path: "app/(app)/calendar/edit-appointment-actions.ts",
    purpose: "HON-302 Edit appointment: load the form (services, practitioners, client price rows, blocking state), suggest start times that fit a new length, and save through edit_appointment.",
    why: "Every action resolves the studio and active practitioner server-side via getCurrentPractitionerWithStudio() and scopes every read and the RPC to studio.id; a non-owner is refused unless the appointment is their own, and only the owner receives prices. The browser never supplies a studio, actor or role. The only write is the edit_appointment RPC (service_role-only; EXECUTE revoked from public, anon and authenticated in 0517), which re-derives the actor's role, re-checks the expected values, eligibility, availability and protected states in one transaction, and writes the audit row. This file performs no appointment DML of its own.",
    scopeGuard: "edit_appointment",
  },
  {
    path: "app/(app)/calendar/move-appointment-actions.ts",
    purpose: "Practitioner Move/reassign appointment — authorized available-slot lookup + the atomic move (move_or_reassign_appointment).",
    why: "Both actions resolve the studio + active practitioner server-side via getCurrentPractitionerWithStudio() and scope every read/RPC to studio.id + practitioner.id; the browser never supplies a studio_id/practitioner_id. The move goes only through move_or_reassign_appointment (service_role-only; EXECUTE revoked from public/anon/authenticated), which re-derives the actor's role, re-validates target-practitioner membership and the availability contract inside one transaction, and the slot lookup only excludes the appointment's OWN server-derived reservation.",
    scopeGuard: "move_or_reassign_appointment",
  },
  {
    path: "app/(app)/clients/[id]/sessions/[sessionId]/whole-session-copy-actions.ts",
    purpose: "Whole-session 'Copy areas & settings' commit (0157) — the single writer for a reviewed batch.",
    why: "The action resolves the studio + active practitioner server-side via getCurrentPractitionerWithStudio() and asserts session lineage before calling copy_session_setup (service_role-only, revoked from authenticated so the browser cannot call it directly); it passes the server-derived studio.id + practitioner.id (never a browser-supplied id), and the RPC independently re-checks membership + source/target invariants.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/api/google-calendar/oauth/callback/route.ts",
    purpose: "Google Calendar Phase A OAuth callback (authenticated, browser-called with the session).",
    why: "After auth.getUser() + single-use state consumption, the practitioner is re-checked and the connection persisted scoped to the state-bound studio/practitioner/user; every admin query filters those ids.",
    scopeGuard: "userId: user.id",
  },
  {
    path: "lib/google-calendar/connection.ts",
    purpose: "Google Calendar Phase A connection metadata + service-role writes (ciphertext table is browser-inaccessible).",
    why: "Callers pass the authenticated studio_id + practitioner_id (resolved via getCurrentPractitionerWithStudio in the actions/callback); every read/write is scoped to both ids so a row can never cross studios.",
    scopeGuard: '.eq("studio_id", studioId)',
  },
  {
    path: "lib/google-calendar/state.ts",
    purpose: "Google Calendar Phase A OAuth state/PKCE store (default-deny table, service-role only).",
    why: "State is looked up by the SHA-256 state hash and consumed single-use only after the nonce + calling user match the stored binding (user_mismatch reject); no browser role can read the table.",
    scopeGuard: "user_mismatch",
  },
  {
    path: "lib/google-calendar/sync/connection-store.ts",
    purpose: "Google Calendar Phase B2.1 worker ConnectionStore — service-role reads/writes of the connection + ciphertext for the background sync worker (dormant; not activated).",
    why: "Every read/write is re-derived by (connectionId, studioId) — the worker never trusts a job payload's ids alone — so a connection/secret can never cross studios; the ciphertext table stays browser-inaccessible.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/google-calendar/sync/link-transition-store.ts",
    purpose: "Google Calendar Phase B2.3-c1 worker link store — service-role reads of calendar_event_links/appointments + the transactional calendar_event_link_transition RPC (dormant; not activated, no route).",
    why: "Link/appointment reads are studio-scoped and the transition RPC itself re-validates studio/connection/entity binding + the claim token in one transaction; it never transitions the outbox (record_calendar_sync_result stays the sole outbox authority).",
    scopeGuard: '.eq("studio_id", studioId)',
  },
  {
    path: "app/(app)/calendar/postcare-auto-send.ts",
    purpose: "Fail-soft postcare auto-send helper (migration 0110), called from the completion actions after the caller's studio is already resolved.",
    why: "Service-role read/claim/record for the postcare send-state columns; the studioId is passed in by the authenticated completion action and EVERY query is scoped to it.",
    scopeGuard: '.eq("studio_id", studioId)',
  },
  {
    path: "app/(app)/clients/[id]/images/actions.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "lib/images/client-portrait.ts",
    purpose: "Sign the client identification portrait (0231) for the profile header.",
    why: "Signing a private-bucket object needs the service role (storage is service-role only since 0093). The row is first read through the RLS client scoped to the caller's studio + client + client-scope + unarchived, and its path must pass validateTreatmentImagePath before the admin client signs it with the shared 60 s TTL: the Photos tab's own trust boundary.",
    scopeGuard: "validateTreatmentImagePath",
  },
  {
    path: "app/(app)/clients/[id]/images/sign-treatment-image.ts",
    purpose:
      "FETT photos (HON-43): the ONE treatment-photo URL signer, shared by getTreatmentImageSignedUrlAction (View larger), GET /api/clients/[clientId]/images/[imageId]/signed-url (photo-cell re-mint) and the profile Photos tab (signTreatmentImagesTogether, the same checks for up to one tab of photos).",
    why: "Storage signing only (createSignedUrl, createSignedUrls), never a table read or write through the admin client. Every caller resolves the studio from the session first; the signer then reads the row through the caller's RLS client scoped to that studio.id (and the route's clientId) and not archived, and validateTreatmentImagePath binds the stored path to that studio and client before the service-role client signs the path that verified read returned. No bucket or path is taken from input.",
    scopeGuard: "validateTreatmentImagePath",
  },
  {
    path: "app/(app)/clients/[id]/images/page.tsx",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via requirePractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: "requirePractitionerWithStudio",
  },
  {
    path: "app/(app)/clients/[id]/intake/actions.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/clients/[id]/pinned-notes-actions.ts",
    purpose: "Authenticated practitioner server action.",
    why: "editClientPinnedNoteAction service-role UPDATE after the caller's studio is resolved via getCurrentPractitionerWithStudio(); the update is scoped to (id, studio_id = that studio.id, client_id) plus an optimistic-concurrency guard on the note text (client_pinned_notes has no UPDATE RLS policy).",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/clients/[id]/portal-messages-actions.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/clients/[id]/sessions/[sessionId]/actions.ts",
    purpose:
      "Remove pass — the audited soft-delete of ONE electrolysis/laser entry (0114 columns).",
    why: "Migration 0169 (L18 FINAL) left `authenticated` with SELECT only on electrolysis_entries/laser_entries, so the soft-delete UPDATE must run as service_role. Service_role bypasses RLS, so isolation is carried entirely by the code path: getCurrentPractitionerWithStudio() resolves an ACTIVE practitioner + studio server-side (never browser-supplied), assertSessionVisible(studio.id, clientId, sessionId) proves the session belongs to that studio AND the route client through the AUTHENTICATED client, and the mutation is then pinned to `.eq(\"id\")` (primary key, so at most one row) + `.eq(\"session_id\")` (the proved session; session_id is NOT NULL and FK-constrained, and neither pass table has its own studio_id/client_id) + `.is(\"deleted_at\", null)`. Exactly one changed row is required; zero is a safe failure. The table name is constrained by a two-member union type, never caller-supplied.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/clients/[id]/sessions/[sessionId]/payment-actions.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/visit-payment-actions.ts",
    purpose: "Authenticated OWNER server action (split payments, HON-123).",
    why: "Service-role reads the visit's card attempts and writes the prepared attempt row (the card wall in 0394 caps its amount under the visit lock); the studio comes from getCurrentPractitionerWithStudio() and every query is scoped to that studio.id.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "lib/billing/visit-payments.ts",
    purpose: "Split-payments read helper (HON-123).",
    why: "Service-role reads the rollout switch and the visit's card attempts, which the owner session cannot read through RLS; invoked only by owner actions and always scoped to the caller-supplied studio_id and appointment_id.",
    scopeGuard: "p_studio: studioId",
  },
  {
    path: "lib/billing/platform-fee-settlement.ts",
    purpose: "Compares the platform fee of a payment in Canada or the US with Stripe and returns the part that belongs to a refund (HON-90).",
    why: "Runs from the signed Stripe webhook, the daily cron and an owner's refund, where no session can read or write the fee columns. The payment is found by studio, connected account, charge and mode together; only record_platform_fee_state (service_role only) writes what Stripe returned. The daily check for lost disputes reads the accounts that have a payment with the fee (platform_fee_accounts) and asks only those.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/billing/platform-fee-acceptance.ts",
    purpose: "Whether a studio owner in Canada or the US accepted the platform fee, and whether it is on (HON-90).",
    why: "The acceptance and setting tables grant SELECT to service_role only. Three single-row reads (acceptance, setting, exemption) and one yes or no (studio_took_card_payment), all for the studio the server resolved for an owner; it writes nothing.",
    scopeGuard: '.eq("studio_id", studioId)',
  },
  {
    path: "app/(app)/settings/payments/platform-fee-actions.ts",
    purpose: "Saves the studio owner's acceptance of the platform fee (HON-90).",
    why: "open_studio_platform_fee and accept_studio_platform_fee are service_role only. The studio and person come from the signed-in owner, never from the form, and the database checks again that this person is an active owner. The first one switches the fee on, only for a studio that never took a live card payment; the second switches nothing on.",
    scopeGuard: "p_studio_id: studio.id",
  },
  {
    path: "lib/billing/payment-partial-refund.ts",
    purpose: "Partial card refund runner (HON-122).",
    why: "Service-role reads the refunded attempt and records Stripe's outcome through finish_payment_refund (service_role only); the refund row is read by the owner action under RLS first and every query is scoped to that row's studio_id.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/billing/refund-review-flag.ts",
    purpose: "Webhook refund-review flag for a split-payment card payment (HON-122).",
    why: "Service-role calls flag_payment_refund_review (service_role only), called from the signed Stripe webhook after the event is bound to its attempt; the database derives the studio and currency from the ATTEMPT (never the caller) and decides under the visit lock.",
    scopeGuard: "p_attempt_id",
  },
  {
    path: "app/(app)/settings/availability/actions.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/consent/actions.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/services/practitioner-actions.ts",
    purpose: "HON-48 A1: the owner chooses which practitioners offer each service, through the locked whole-set set_service_practitioners_locked command (0563).",
    why: "setServicePractitionersAction refuses a non-owner, then checks with the signed-in client that the service is the session studio's and every chosen id is an active practitioner of it, and only then calls the service-role-only RPC with the server-derived studio + actor ids; the RPC re-validates active owner, same-studio service, active same-studio practitioners and the kept owner under the studio lock, and replaces the set in one transaction.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/team/actions.ts",
    purpose: "Owner team management — practitioner deactivation via the locked set_practitioner_active_locked command (Part 4 Item 2).",
    why: "removePractitionerAction resolves the owner + studio server-side (assertOwner → getCurrentPractitionerWithStudio) then calls the service-role-only locked RPC with the server-derived studio + actor ids; the RPC re-validates active-owner and same-studio target.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/team/receptionist-actions.ts",
    purpose: "Owner team management: deactivate or reactivate a front-desk receptionist through the set_studio_receptionist_active command.",
    why: "setReceptionistActiveAction resolves the signed-in practitioner and studio on the server (getCurrentPractitionerWithStudio), refuses anyone who is not the owner BEFORE any database call, then calls the service-role-only command with the server-derived studio id and owner id (only the receptionist id and the wanted state come from the form). The command re-verifies the active owner in the database and answers not_found for a receptionist of another studio, so a forged id cannot reach across studios. It writes the one row's active flag; it reads no client data.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/payments/actions.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/payments/return/page.tsx",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via requirePractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: "requirePractitionerWithStudio",
  },
  {
    path: "app/(auth)/login/actions.ts",
    purpose: "Pre-auth practitioner magic-link request.",
    why: "No studio context exists yet. The service-role read is a constant-response practitioner-existence check that prevents account enumeration; it writes nothing and sends the link via signInWithOtp.",
    scopeGuard: "signInWithOtp",
  },
  {
    path: "app/admin/actions.ts",
    purpose: "Operator-only admin console surface.",
    why: "No practitioner session; gated by the ADMIN_EMAILS/isAdmin operator check. Cross-studio access is intentional for support/ops, so service-role is required.",
    scopeGuard: "isAdmin",
  },
  {
    path: "lib/audit/admin-actions.ts",
    purpose: "Admin action audit log — sole writer + reader of admin_action_events (migration 0113).",
    why: "admin_action_events is RLS-locked to service-role (a cross-studio, append-only OPERATOR audit log — no tenant scope by design; there is no is_admin() SQL function). Called only from isAdmin-gated /admin server code; it records/reads audit rows and stores no secrets/PII (metadata is allowlisted + redacted before insert).",
    scopeGuard: "admin_action_events",
  },
  {
    path: "lib/commercial/closed-studio.ts",
    purpose: "The name of the studio that Hone closed, for the page a person of its team sees after signing in.",
    why: "The person has no active place, so no policy lets them read the studio. The page passes the id of the signed-in person from auth.getUser, the command answers one name only for a studio whose team list holds that id, and it writes nothing.",
    scopeGuard: "closed_studio_of_person",
  },
  {
    path: "app/admin/business-actions.ts",
    purpose: "Operator-only: load or remove the sample of the Kappa test site, and compare Hone's money record with Stripe.",
    why: "No practitioner session; the tables have no client grant. Each action calls requirePlatformAdmin before the service client exists. The sample actions are also refused unless the server runs as the Kappa test site, and touch only hone_sample_rows. The comparison reads Hone's own Stripe account and only adds facts. All are written to the operator audit log.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "lib/admin/business/book-reads.ts",
    purpose: "Operator-only figures of Hone's own business: subscription money and tax, Hone's fee, the history of subscriptions, and how many people use Hone.",
    why: "Cross-studio by design. It calls the platform admin check before the service client exists. It selects the fee and never the treatment amount, counts people by id without a name or an address, reads no client and no visit, and writes nothing.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "lib/admin/business/tax-review-reads.ts",
    purpose: "Operator-only: paid subscription invoices without tax, and what the operator recorded about them and about Hone's own tax registrations.",
    why: "Hone's own billing records, which have no client grant. It calls the platform admin check before the service client exists, reads no client of a studio, and writes nothing.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/taxes/review-actions.ts",
    purpose: "Operator-only: record what the operator found about an invoice without tax or about a tax registration of Hone.",
    why: "The review tables have no client grant. Each action calls requirePlatformAdmin first, accepts only an invoice of the list or a known place, adds one row and an operator audit line without the registration number, and never calls Stripe. In the sample it writes only to hone_sample_rows.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/revenue/page.tsx",
    purpose: "Admin: who is exempt from Hone's platform fee. The figures come from lib/admin/business.",
    why: "No practitioner session; gated by the requirePlatformAdmin operator check before any read. Cross-studio access is the point, so service-role is required. It writes nothing.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/rollouts/page.tsx",
    purpose: "Operator-only rollout control page: reads the platform rollout mode and pilot studio NAMES, and operator display labels.",
    why: "No practitioner session; the platform tables have no client grant at all, and pilot studios are cross-studio by nature. Gated by the platform-admin check on the page (and the layout); it shows names only, never an id, owner email or clinical data.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/terms-notice/page.tsx",
    purpose: "Admin Terms notice: who gets the email about new Terms, who does not and why, and what happened to each email.",
    why: "Owners of every studio and Hone's outbox are read across studios, and no studio login may read them; the page refuses anybody who is not a platform admin first.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/(app)/settings/integrations/text-messaging/TextsToTurnOn.tsx",
    purpose: "Show an existing Canadian studio's owner the button that turns its texts on, on the settings and getting-started pages.",
    why: "0663's shared_texting_state is service_role-only. Both pages render it for the owner of the session's studio only; it reads one word for that studio, no client data, and writes nothing.",
    scopeGuard: "ownerCanTurnOnTexts(createAdminClient(), studioId)",
  },
  {
    path: "lib/subscriptions/tax-admin.ts",
    purpose: "Operator-only Admin page Taxes: studio NAMES for Hone's own subscriptions, the history of tax changes, and the owner email owed before a first charge with tax.",
    why: "No practitioner session, and the billing tables have no client grant: the names and the owed email go through service-role-only database functions. The only callers are the three Taxes pages, behind requirePlatformAdmin, and their actions, which re-check isAdmin and pass the actor from the session.",
    scopeGuard: "p_attempts",
  },
  {
    path: "lib/rollouts/admin-commands.ts",
    purpose: "Operator-only platform rollout commands (set mode, add or remove a pilot studio, log a blocked attempt).",
    why: "The commands are service-role-only database functions that audit every change in the same transaction. The only callers are the admin server actions, which re-check isAdmin and pass the actor taken from the authenticated session.",
    scopeGuard: "p_actor_user_id",
  },
  {
    path: "lib/team-seats/front-desk-rollout.ts",
    purpose: "The Team page's per-request read of whether Front Desk is switched on for the owner's own studio, to decide whether to offer a receptionist invitation.",
    why: "The platform rollout tables have no client grant, so the read is a service-role-only command that answers one boolean for the studio the page derived from the signed-in owner. It is read-only, never cached, and decides only what to offer: the database guard still refuses the invitation itself.",
    scopeGuard: "platform_rollout_enabled_for",
  },
  {
    path: "lib/billing/tax/settings-card-server.ts",
    purpose: "Settings → Payment setup's per-request read of whether studio taxes (HON-137) are switched on for the owner's own studio, to decide whether to show the read-only Taxes card.",
    why: "The platform rollout tables have no client grant, so the read is a service-role-only command that answers one boolean for the studio the page derived from the signed-in owner. It runs only after the owner check, is read-only and fails closed; the taxes themselves are read with the owner's session under RLS.",
    scopeGuard: "platform_rollout_enabled_for",
  },
  {
    path: "lib/billing/tax/sale-tax-rate-server.ts",
    purpose: "Checkout's read of the tax rate and label for one visit (HON-137 PR 4b), so the card and settlement forms can show the price, the tax and the total before anything is recorded.",
    why: "studio_tax_active and appointment_sale_tax_rate are service-role-only commands over the rollout and tax tables, which have no client grant. Callers pass the studio derived from the signed-in member and that studio's own appointment; the read returns one rate and label, writes nothing, and fails closed. The recorded tax is always recomputed by the database.",
    scopeGuard: "loadAppointmentSaleTax(createAdminClient(), studioId, appointmentId)",
  },
  {
    path: "lib/rollouts/charting-rollout.ts",
    purpose: "The server's per-request read of whether a studio is enabled for xCell MultiPlex and New view.",
    why: "The platform rollout tables have no client grant, so the read is a service-role-only command that answers one boolean for the studio the CALLER derived from its own authenticated scope. It is read-only, never cached, and fails closed.",
    scopeGuard: "platform_rollout_enabled_for",
  },
  {
    path: "app/admin/ops-alerts/page.tsx",
    purpose: "Operator-only admin console surface.",
    why: "No practitioner session; gated by the requirePlatformAdmin operator check. Cross-studio access is intentional for support/ops, so service-role is required.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/leads/page.tsx",
    purpose: "Operator-only list of demo requests, early-access signups and the state of their alert emails.",
    why: "No practitioner session; gated by the platform admin check before any read. The two lead tables belong to no studio and have no browser read. It also reads studio names and owner emails, to say which leads became studios.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/studios/page.tsx",
    purpose: "Operator-only studio directory: the last sign-in of the studios on the shown page. Sorted by money, it also shows what each studio paid Hone.",
    why: "No practitioner session; gated by the platform admin check. It reads sign-in times of staff accounts only, never a client. The money comes through the Admin book read, which holds only amounts paid to Hone.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/subscriptions/page.tsx",
    purpose: "Operator-only list of Hone's own subscriptions, with studio names, and of payments on hold.",
    why: "No practitioner session, and the billing tables have no client grant: the rows come from service-role-only read commands. Gated by the platform admin check before any read; it writes nothing.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/studios/[id]/subscription-section.tsx",
    purpose: "Operator-only section with one studio's Hone subscription.",
    why: "No practitioner session; it calls the platform admin check itself before the read, passes the studio of the page to a service-role-only read command and writes nothing.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "lib/admin/studios.ts",
    purpose: "Operator-only facts of every studio for the directory and the Overview: name, owner, invitation, plan, state and last work.",
    why: "Cross-studio by design. It calls the platform admin check before the service client exists, reads counts and times only, never a client or a visit, and writes nothing.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "lib/admin/texting-reads.ts",
    purpose: "Operator-only texting state of each studio that started: its number, carrier state and answered requests.",
    why: "Cross-studio by design. The platform admin check runs before the service client exists. The sender rows come from a service-role-only read command without provider ids. No client, consent or message is selected, and nothing is written.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "lib/admin/business/card-volume.ts",
    purpose: "Operator-only total of card payments that studios took through Hone in a period, per currency.",
    why: "Cross-studio by design. The platform admin check runs before the service client exists. Only totals leave the database: no studio, client, visit or payment is named, and nothing is written.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "lib/admin/support-reads.ts",
    purpose: "Operator-only list of support access over all studios.",
    why: "Cross-studio by design. The platform admin check runs before the service client exists. The support tables have no grant, so a service-role-only read command answers. It opens no part of a studio and writes nothing.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "lib/admin/issue-reads.ts",
    purpose: "Operator-only Operations: open and closed alerts, the history of closed groups, and the state of a receipt email.",
    why: "Cross-studio by design. Every read calls the platform admin check before the service client exists. No client, amount or card is selected, and nothing is written.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "lib/admin/attention-reads.ts",
    purpose: "Operator-only Overview: how many alerts, stuck payments, failed emails and demo requests wait.",
    why: "Cross-studio by design. It calls the platform admin check before the service client exists, reads counts without rows, and writes nothing.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/payments/manual-review/page.tsx",
    purpose: "Operator-only admin console surface.",
    why: "No practitioner session; gated by the ADMIN_EMAILS/isAdmin operator check. Cross-studio access is intentional for support/ops, so service-role is required.",
    scopeGuard: "isAdmin",
  },
  {
    path: "app/admin/studios/[id]/page.tsx",
    purpose: "Operator-only admin console surface.",
    why: "No practitioner session; gated by the ADMIN_EMAILS/isAdmin operator check. Cross-studio access is intentional for support/ops, so service-role is required.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "lib/admin/studio-page-reads.ts",
    purpose: "Operator-only facts of one studio: its team, its suspension, its pause, its deletion request and what a decision would touch.",
    why: "The four tables of 0632 have no browser access, and hone_studio_impact is service-role only. The loader calls requirePlatformAdmin before a client exists. It returns counts, never a client or a chart.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "lib/commercial/server.ts",
    purpose: "Operator-only studio agreements: drafts, offers, invitations and the lists that show them.",
    why: "The four hone_studio tables have no browser access at all and every command is service-role only. Each action calls commercialOperator, which refuses anybody who is not a platform admin before a service client exists; each loader calls requirePlatformAdmin first.",
    scopeGuard: "isAdmin",
  },
  {
    path: "app/admin/studios/[id]/offer/page.tsx",
    purpose: "Operator-only page that changes an offer the owner has not accepted.",
    why: "No practitioner session; gated by the platform admin check. It reads one studio's name, address, timezone and owner email to fill the form.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/studios/[id]/support/page.tsx",
    purpose: "Operator-only page that asks a studio's owner for support access and shows its history.",
    why: "No practitioner session; gated by the platform admin check. It reads one studio's name and timezone; the history comes from a service-role-only command.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "lib/support-access/operator.ts",
    purpose: "Operator-only reads of support access: its history, and a part the owner allowed.",
    why: "No practitioner session; both functions call the platform admin check before a service client exists. open_support_part itself checks the studio, the operator, the part, the owner's yes, Stop and the end time, and records the view (0606).",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/studios/[id]/end-access/page.tsx",
    purpose: "Operator-only page that ends one studio's complimentary access after a notice of 90 days.",
    why: "No practitioner session; gated by the platform admin check. It reads one studio's name, timezone and the sign-in address of its owner to show the notice.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/studios/[id]/actions.ts",
    purpose: "Operator-only admin console surface (resend onboarding welcome email, send a new owner invitation).",
    why: "No practitioner session; gated by the ADMIN_EMAILS/isAdmin operator check. Reads the target studio and its owner invitations + stamps studio_onboarding via service role for any studio, so service-role is required. A new owner invitation goes through the service-role-only expire_pending_invitations and hone_admin_invite_studio_owner commands, for that studio and its owner address only.",
    scopeGuard: "isAdmin",
  },
  {
    path: "app/(auth)/accept-invitation/actions.ts",
    purpose: "Authoritative invitation-acceptance adapter (existing-user onboarding).",
    why: "The user is being provisioned and has no practitioner session yet; the acceptance command admin_accept_pending_invitation is service-role ONLY (browser roles revoked). The adapter validates the current-policy checkbox and resolves the user from the verified session (auth.getUser), then passes ONLY that session user id, plus, for the HON-212 chooser and the single-invitation form, an invitation id that must be among the session user's own invitations (my_pending_invitations) — the command self-derives the email + policy versions, refuses an id for any other address or an expired one, and accepts no email, studio or role from the browser.",
    scopeGuard: "auth.getUser",
  },
  {
    path: "lib/onboarding/state.ts",
    purpose: "Trusted onboarding completion + celebration adapters (wizard).",
    why: "completed_at / celebrated_at / status='completed' / the 'done' marker are PROTECTED fields — a SECURITY INVOKER guard trigger blocks any direct browser write. Completion + celebration are therefore the service-role-ONLY commands admin_complete_onboarding / admin_mark_onboarding_celebrated (public/anon/authenticated execute revoked). The adapter passes ONLY the session user id (resolved server-side by the owner-gated action) + the studio id; each command re-verifies IN-DB that the user is an ACTIVE OWNER of that studio AND onboarding_v2 is enabled, and accepts no role/status/timestamp/step state from the browser.",
    scopeGuard: "admin_complete_onboarding",
  },
  {
    path: "app/api/cron/appointment-reminders/route.ts",
    purpose: "Scheduled, session-less cron / heartbeat.",
    why: "Runs with no user session; authorized by the CRON_SECRET bearer. Service-role is required; each row is studio-scoped in-query.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "app/api/cron/materialize-recurring-breaks/route.ts",
    purpose: "Scheduled, session-less cron / heartbeat.",
    why: "Runs with no user session; authorized by the CRON_SECRET bearer. Service-role is required; each row is studio-scoped in-query.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "app/api/cron/calendar-reconcile/route.ts",
    purpose: "Google Calendar Phase B2.3-b reconciliation sweep (session-less; dormant — no cron registration).",
    why: "Runs with no user session; authorized by the CRON_SECRET bearer (isAuthorizedCronRequest). Never trusts a browser-supplied id — the eligible studio set is derived server-side and every reconcile read/actuation is studio-scoped; it only orchestrates the existing repair RPCs + prunes PHI-free telemetry, never enabling the worker or any flag.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "lib/google-calendar/sync/worker-runtime.ts",
    purpose: "Google Calendar Phase B2.3-c2 worker-drain runtime — the server-only seam behind /api/cron/calendar-sync (dormant; route unscheduled, worker OFF).",
    why: "The admin client is built only after handleWorkerRoute authenticates the CRON_SECRET bearer (isAuthorizedCronRequest, before any admin client). It drives ONLY the service-role-only claim_calendar_sync_op / record_calendar_sync_result RPCs (the claim RPC self-gates on worker_enabled and re-derives every tenant id from the row — the route supplies NO caller-selected studio/connection/provider id) plus a studio-scoped google_calendar_outbound_sync_enabled read; the handler re-validates tenant + destination before any op.",
    scopeGuard: "isAuthorizedCronRequest",
  },
  {
    path: "lib/stripe/studio-platform.ts",
    purpose: "HON-90: resolves which Stripe platform account owns a studio: the platform RECORDED on its connected account (0402), else its jurisdiction row.",
    why: "Server-only helper called by trusted server code with a studio id the caller already resolved (a session studio, an attempt row, a verified event binding); never a request value. It reads the account binding (id presence and the recorded platform) of one studio's settings and returns a verdict, never an id, and it reads the studio's jurisdiction through the one existing reader.",
    scopeGuard: "readAccountBinding",
  },
  {
    path: "app/api/stripe/webhook/route.ts",
    purpose: "Stripe webhook handler.",
    why: "No user session; authenticated by Stripe signature verification (constructEvent). Rows are resolved by the verified event's ids.",
    scopeGuard: "constructEvent",
  },
  {
    path: "app/api/twilio/inbound-sms/route.ts",
    purpose: "Twilio inbound-SMS webhook.",
    why: "No user session; authenticated by the Twilio signature (x-twilio-signature). The client is resolved by the sending phone number.",
    scopeGuard: "x-twilio-signature",
  },
  {
    path: "app/api/twilio/message-status/route.ts",
    purpose: "SMS-00 Twilio delivery-status callback.",
    why: "No user session; authenticated by the Twilio signature (x-twilio-signature) over the full URL, whose query carries the ledger row id. The admin client is built only after the signature verifies, and drives ONLY the service-role-only record_sms_delivery_status command, which re-derives studio and subject from the addressed row and refuses a SID that does not match it.",
    scopeGuard: "x-twilio-signature",
  },
  {
    path: "app/book/[slug]/actions.ts",
    purpose: "Public, unauthenticated token-scoped route/query.",
    why: "No session; the bearer signed/hashed token is verified (verifyCancellationToken) and resolves the exact appointment/intake/portal row. Scope comes from the verified token, so service-role is required.",
    scopeGuard: ".eq(\"studio_id\", studio.id)",
  },
  {
    path: "app/actions/demo.ts",
    purpose:
      "LEAD-ALERT-01 (#826) public /demo request: the sole caller of record_platform_demo_request (0213), which saves the demo request and its operator alert intent in one transaction; then schedules deliverPlatformLeadAlert after the response.",
    why: "Unauthenticated public surface with no session. The command is service_role-only (EXECUTE revoked from public/anon/authenticated) so that a client cannot create alert intents directly and bypass the form's rate limit. The action validates name and email, runs the shared limiter BEFORE the call, and passes exactly the columns the form always saved; the browser supplies only those bounded fields and never a recipient, status or id.",
    scopeGuard: "record_platform_demo_request",
  },
  {
    path: "app/actions/waitlist.ts",
    purpose:
      "LEAD-ALERT-01 (#826) public early-access signup: the sole caller of record_platform_early_access_signup (0213), which saves the address and its operator alert intent together, or reports a duplicate and creates nothing; then schedules deliverPlatformLeadAlert after the response.",
    why: "Unauthenticated public surface with no session. The command is service_role-only so a client cannot create alert intents directly; the action normalizes and validates the address and rate-limits BEFORE the call. A duplicate still reads as success, so the answer is no membership oracle. The browser supplies one address and nothing else.",
    scopeGuard: "record_platform_early_access_signup",
  },
  {
    path: "lib/platform-alerts/signup-alert-server.ts",
    purpose:
      "HON-84 one-per-studio signup email: claims and settles the studio's 0413 signup alert record through the service_role-only commands, after the acceptance/sign-in response (activation path) or from #1878's paid provisioning (by studio).",
    why: "studio_signup_alerts grants nothing to any API role; the three 0413 definer commands are granted to service_role alone. The activation path passes only the signed-in account id the session already proved, and the claim returns rows only for studios that account is an active owner of. It writes no membership, takes recipients only from server env (SIGNUP_ALERT_RECIPIENTS) and logs fixed codes only.",
    scopeGuard: "claim_owner_signup_alerts",
  },
  {
    path: "lib/platform-leads/alert-delivery.ts",
    purpose:
      "LEAD-ALERT-01 (#826) operator lead-alert worker: claims, settles, expires, records configuration blockers on and requeues platform_lead_alerts through the 0213 service_role-only commands, after the saving action's response and from the CRON_SECRET-gated sweep.",
    why: "platform_lead_alerts grants nothing to anon/authenticated and only SELECT to service_role; every write is a 0213 definer command granted to service_role alone. The worker runs with no user session (after() and cron), never writes a lead, takes the recipient only from server env allowlisted against ADMIN_EMAILS, and logs ids and codes only.",
    scopeGuard: "claim_platform_lead_alert",
  },
  {
    path: "app/book/[slug]/waitlist-actions.ts",
    purpose:
      "WAIT-02 public new-client waitlist join — the sole caller of join_new_client_waitlist (migration 0185), reached since 0210 through join_new_client_waitlist_with_phone_and_sms_answer (the successor of 0208's join_new_client_waitlist_with_sms_answer), which wraps 0204's guarded join, requires a sendable phone and records the visitor's explicit SMS answer on the entry it creates; and, with the same server-built client after the commit, the sole caller of claim_waitlist_join_ack_sms (0210) through lib/waitlist/delivery/join-ack-sms.ts.",
    why: "Unauthenticated public surface: there is no session to satisfy RLS, and `authenticated` holds SELECT only on new_client_waitlist_entries while `anon` and `service_role` hold NOTHING on the table (0185), so no client role can write it at all. The action resolves the studio server-side from the public slug (getStudioBySlug), re-derives the waitlist gate from the SERVER-RESOLVED slug, and passes that studio.id as the command's tenant argument; the browser supplies only a lookup slug and bounded contact fields. join_new_client_waitlist is service_role-only (EXECUTE revoked from public/anon/authenticated), validates and normalizes its own input, owns the studio-scoped duplicate rule atomically, and writes exactly one table. 0208's wrapper is service_role-only by the same revoke-by-name pattern; it refuses an unanswered SMS question, adds nothing to the guarded join's authority, and stamps consent (public_form, v1, its own clock) only on an entry that join has just created, never on an existing one.",
    scopeGuard: "join_new_client_waitlist_with_phone_and_sms_answer",
  },
  {
    path: "lib/booking/page-review.ts",
    purpose: "Public booking page robots: is this self-serve studio's page still awaiting an operator review (0437, AUD1878-07)?",
    why: "Session-less public page with no RLS identity; studio_booking_page_reviews is service-role only (0437). It reads one boolean-like column for the studio named by the page's own slug and returns only noindex or nothing.",
    scopeGuard: ".eq(\"studios.slug\", slug)",
  },
  {
    path: "app/admin/studios/[id]/platform-fee-section.tsx",
    purpose: "Operator-only admin console surface (exemption from the platform fee and its totals, 0597).",
    why: "No practitioner session; gated by requirePlatformAdmin in the component itself and on the page. The fee tables and platform_fee_totals are service-role only (0597); amounts are totals of the studio, never a client's payment.",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/admin/studios/[id]/platform-fee-exemption-actions.ts",
    purpose: "Operator-only admin console surface (record or end an exemption from the platform fee, 0597).",
    why: "No practitioner session; gated by the ADMIN_EMAILS/isAdmin operator check. set_studio_platform_fee_exemption is service_role only; the actor is the signed-in operator, never form input, and ending an exemption starts no fee.",
    scopeGuard: "isAdmin",
  },
  {
    path: "app/admin/studios/[id]/booking-page-review.tsx",
    purpose: "Operator-only admin console surface (booking page review state, 0437).",
    why: "No practitioner session; gated by requirePlatformAdmin in the component itself and on the page. studio_booking_page_reviews is service-role only (0437).",
    scopeGuard: "requirePlatformAdmin",
  },
  {
    path: "app/book/[slug]/page.tsx",
    purpose: "Public booking / portal / token-scoped read.",
    why: "Session-less or portal-session path that cannot satisfy member RLS; the query is explicitly studio/client scoped (see scopeGuard). A booking quote reads one service from the session’s studio, after the caller validates bookability or resolves that client’s own hold. It looks up only custom-rule names for that client to suppress the list price when a rule applies.",
    scopeGuard: ".eq(\"studio_id\", studio.id)",
  },
  {
    path: "app/(app)/settings/waitlist/actions.ts",
    purpose:
      "WAIT-02 operator removal of a new-client waitlist entry — the sole caller of remove_new_client_waitlist_entry (migration 0185).",
    why: "The action resolves the studio + active practitioner server-side via getCurrentPractitionerWithStudio() and passes the server-derived studio.id + practitioner.user_id; the browser supplies only an entry id, never a studio_id, user_id or role. `authenticated` holds SELECT and nothing else on new_client_waitlist_entries (0185), so there is no direct-DML route to remove; the transition goes only through remove_new_client_waitlist_entry (service_role-only; EXECUTE revoked from public/anon/authenticated), which independently re-derives membership AND owner role from (studio_id, user_id), scopes the entry by BOTH id and studio_id so a cross-studio id is not found, locks the row, and owns the waiting -> removed transition. This file performs no waitlist DML of its own.",
    scopeGuard: "remove_new_client_waitlist_entry",
  },
  {
    path: "lib/waitlist/invite-to-book-adapter.ts",
    purpose:
      "WAIT-03 B4 practitioner Invite-to-book — the sole caller of admit_new_client_waitlist_entry (migration 0193), and of release_new_client_waitlist_entry for Cancel invitation.",
    why: "The adapter resolves the studio + acting practitioner server-side via getCurrentPractitionerWithStudio() and refuses a non-owner before any command runs; the browser supplies an entry id and product scope only — never a studio_id, user_id, role, round id, claim state or allowance count. `authenticated` holds SELECT and nothing else on new_client_waitlist_entries (0185), so there is no direct-DML route: the transition goes only through admit_new_client_waitlist_entry (service_role-only), which independently re-derives membership AND owner role from (studio_id, auth user id), scopes the entry by BOTH id and studio_id so a cross-studio id is not found, takes the studio and entry locks in the canonical order, and owns the claim-then-issue compound atomically. This file performs no waitlist DML of its own, and it discards the raw token the command returns rather than surfacing it to a practitioner view.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/calendar-feed/[token]/route.ts",
    purpose: "Public, unauthenticated token-scoped route/query.",
    why: "No session; the bearer signed/hashed token is verified (token_hash) and resolves the exact appointment/intake/portal row. Scope comes from the verified token, so service-role is required.",
    scopeGuard: "token_hash",
  },
  {
    path: "app/cancel/[token]/actions.ts",
    purpose: "Public, unauthenticated token-scoped route/query.",
    why: "No session; the bearer signed/hashed token is verified (verifyCancellationToken) and resolves the exact appointment/intake/portal row. Scope comes from the verified token, so service-role is required.",
    scopeGuard: "verifyCancellationToken",
  },
  {
    path: "app/intake/[token]/actions.ts",
    purpose: "Public, unauthenticated token-scoped route/query.",
    why: "No session; the bearer signed/hashed token is verified (verifyIntakeToken) and resolves the exact appointment/intake/portal row. Scope comes from the verified token, so service-role is required.",
    scopeGuard: "verifyIntakeToken",
  },
  {
    path: "lib/intake/load-for-token.ts",
    purpose: "Public, unauthenticated token-scoped route/query.",
    why: "No session; the bearer signed/hashed token is verified (verifyIntakeToken) and resolves the exact appointment/intake/portal row. Scope comes from the verified token, so service-role is required.",
    scopeGuard: "verifyIntakeToken",
  },
  {
    path: "app/manage/[token]/actions.ts",
    purpose: "Public, unauthenticated token-scoped route/query.",
    why: "No session; the bearer signed/hashed token is verified (verifyCancellationToken) and resolves the exact appointment/intake/portal row. Scope comes from the verified token, so service-role is required.",
    scopeGuard: "verifyCancellationToken",
  },
  {
    path: "app/portal/consent-actions.ts",
    purpose: "Client-portal consent signing (thin wrapper over the shared ceremony).",
    why: "Constructs the service-role client and hands it to recordConsentSignature (lib/consent/sign-consent-form.ts), which owns every query. Identity is NOT client-supplied: getCurrentPortalSession() resolves (studioId, clientId) and those server-resolved values are what the core scopes its clients / consent_form_templates lookups and its client_consent_signatures INSERT to. The core is deliberately NOT on this inventory because it constructs no client of its own — the allowlist should keep naming the surfaces that resolve identity.",
    scopeGuard: "getCurrentPortalSession",
  },
  {
    path: "app/portal/login/actions.ts",
    purpose: "Public, unauthenticated token-scoped route/query.",
    why: "No session; the bearer signed/hashed token is verified (hashToken) and resolves the exact appointment/intake/portal row. Scope comes from the verified token, so service-role is required.",
    scopeGuard: "hashToken",
  },
  {
    path: "app/portal/payment-method-actions.ts",
    purpose: "Payment / consent ledger helper.",
    why: "Invoked by authenticated actions and the signature-verified webhook; uses service-role for the payment_charge_attempts / consent RPCs and write-throughs. Scoped by the caller-supplied studio_id/client_id/appointment_id.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "app/portal/portal-message-actions.ts",
    purpose: "Public booking / portal / token-scoped read.",
    why: "Session-less or portal-session path that cannot satisfy member RLS; the query is explicitly studio/client scoped (see scopeGuard). Service-role reads the tenant-scoped rows.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "app/portal/rebook-actions.ts",
    purpose:
      "EMERG-PORTAL-REBOOK-01 — the portal-authenticated rebooking authority: the client and studio reads it scopes by the portal session, the slot generation it drives, and the create_public_appointment commit.",
    why:
      "SERVICE-ROLE BYPASSES RLS, so the scoping here is carried by the queries themselves rather than by a policy. It is required because a portal client holds NO Supabase auth session — the client portal is a separate realm keyed on the hone_portal_session cookie (lib/portal/session.ts) — and migration 0173 restricts services SELECT to authenticated studio MEMBERS, so the RLS-bound reads return an EMPTY result for a portal client rather than an error. " +
      "STUDIO AND CLIENT IDENTITY ARE RESOLVED FROM hone_portal_session: getCurrentPortalSession() hashes the httpOnly cookie, matches it against a non-expired, non-revoked client_portal_sessions row, and yields (studioId, clientId). " +
      "BROWSER INPUT SUPPLIES NEITHER studioId NOR clientId: the FormData carries serviceId, startsAt and an optional note and nothing else, the session is resolved BEFORE any submitted value is read, and tests/source-guards/portal-rebook-identity.test.ts forbids every submitted-identity shape with negative controls proving each rule fires. " +
      "EVERY ADMIN QUERY IS EXPLICITLY SCOPED TO THOSE SESSION-DERIVED VALUES: the clients read filters id = session.clientId AND studio_id = session.studioId AND archived_at IS NULL; the studios read filters id = session.studioId; the service menu, the submitted-service validation and the duration all come from the single studio-scoped loader getPortalBookableServices(session.studioId, session.clientId), which filters studio_id AND active = true, so a cross-studio or inactive service is ABSENT rather than rejected; its free-consultation eligibility reads appointments (status completed) and live non-void sessions filtered by studio_id = session.studioId AND client_id = session.clientId, then the no_show appointments among THOSE sessions' linked appointment ids (studio-scoped) and session_blocks / electrolysis_entries / laser_entries filtered to THOSE session ids, selecting ids only (no clinical content). " +
      "The appointment itself is written ONLY by create_public_appointment (migration 0170), granted to service_role alone, which independently re-validates studio/client/service tenancy, the archived-client rule, the service active rule and the full public availability contract under the studio lock — so the service-role client here cannot widen what that command accepts, and it exposes no duration, status, practitioner or override parameter for this caller to set.",
    scopeGuard: "requirePortalSessionForAction",
  },
  {
    path: "app/portal/verify/[token]/actions.ts",
    purpose: "Consume a fresh client sign-in proof or request a replacement email.",
    why: "A hashed bearer token identifies a studio/client pair. Sign-in also requires the current normalized email, active client and studio, an unexpired link and a successful atomic single-use claim. Recovery only sends to the registered mailbox on that same active studio/client record. Both public login rate limits apply and the browser cannot choose a recipient.",
    scopeGuard: "hashToken",
  },
  {
    path: "app/portal/verify/[token]/page.tsx",
    purpose: "Read-only check of a client portal email link.",
    why: "The hash identifies the linked studio/client pair server-side. Direct entry requires a matching active session and active client. Otherwise only a valid sign-in POST form or a generic recovery surface is rendered.",
    scopeGuard: "hashToken",
  },
  {
    path: "app/reschedule/[token]/actions.ts",
    purpose: "Public, unauthenticated token-scoped route/query.",
    why: "No session; the bearer signed/hashed token is verified (verifyCancellationToken) and resolves the exact appointment/intake/portal row. Scope comes from the verified token, so service-role is required.",
    scopeGuard: "verifyCancellationToken",
  },
  {
    path: "app/invitation/[token]/actions.ts",
    purpose:
      "WAIT-03 B3 recipient invitation experience: server actions behind the public invitation link.",
    why:
      "PUBLIC and unauthenticated by design -- the caller is a prospective client " +
      "holding an emailed link, so there is no session to scope by and RLS has no " +
      "identity to work with. Every service-role read here happens only AFTER " +
      "resolveInvitation() has returned a LIVE invitation, and each one is keyed by " +
      "ids taken from THAT row (studio_id, scope_service_id) rather than " +
      "from anything the caller supplied, so the blast radius is the single " +
      "invitation the token already proves possession of. Only TWO reads are " +
      "presentation lookups off tables: the studio's slug/name/timezone and the " +
      "offered service's name/duration. THE INVITED PERSON'S IDENTITY IS NOT ONE " +
      "OF THEM. 0185 revokes every table privilege on new_client_waitlist_entries " +
      "from service_role by name, so name/email/phone are obtained ONLY through " +
      "0192's resolve_waitlist_invitation_recipient_identity(token, capability), a " +
      "service_role-only command that re-proves the recipient capability inside its " +
      "own locked transaction and returns those three fields or nothing. Bearer " +
      "possession of the link resolves no identity. " +
      "Nothing here mutates: booking and declining are delegated to the B2 " +
      "authority and the shared public booking action, both of which re-validate " +
      "recipient proof inside their own locked transactions.",
    scopeGuard: "resolveInvitation",
  },
  {
    path: "lib/waitlist/mobile-verification-server.ts",
    purpose:
      "WAIT B2b server authority that promotes a waitlist prospect's mobile to " +
      "verified after a provider-confirmed possession proof.",
    why:
      "0203 revokes EXECUTE on mark_waitlist_mobile_verified from public, anon and " +
      "authenticated BY NAME and grants it to service_role alone, so there is no RLS " +
      "path to the command and service_role is the only way to call it. The row is " +
      "unreachable by any other route: 0185 revoked ALL privileges on " +
      "new_client_waitlist_entries from every role including service_role, and 0203's " +
      "amended transition guard admits exactly one writer for mobile_verified_at -- a " +
      "row-scoped, transaction-local permit the command sets immediately before its " +
      "UPDATE. A permit for one entry authorizes no other, and a REST client cannot " +
      "compose set_config with a write in one transaction, so only a DEFINER body can " +
      "hold both. " +
      "THE WRITE IS NOT REACHABLE BY ASSERTION. It happens only after the provider " +
      "returns `approved`; every other provider outcome returns before any write " +
      "exists to make, so a client-submitted code cannot construct verified evidence. " +
      "The command then re-checks the phone as a compare-and-set on the exact stored " +
      "string, so a caller that resolved the wrong entry is refused by the database " +
      "rather than trusted. This module resolves no identity of its own: the entry and " +
      "its stored phone arrive already resolved, and there is deliberately no " +
      "phone-only entry point because that would be a waitlist-membership oracle.",
    scopeGuard: "p_entry_id: target.entryId",
  },
  {
    path: "lib/waitlist/profile-completion-server.ts",
    purpose:
      "WAIT-04B server authority for completing a legacy waitlist profile from a " +
      "capability grant.",
    why:
      "0202 revokes EXECUTE on complete_waitlist_profile_by_grant from public, anon " +
      "and authenticated BY NAME and grants it to service_role alone, so there is no " +
      "RLS path to the command and service_role is the only way to call it at all. " +
      "The table itself is unreachable either way: 0185 revoked ALL privileges on " +
      "new_client_waitlist_entries from every role including service_role, and granted " +
      "back only SELECT to authenticated -- so this module holds no DML on the row it " +
      "causes to be written, and the write can only happen inside the command. " +
      "THE CALLER NEVER NAMES THE ROW. The command takes no entry id, no email and no " +
      "joined-at; it resolves the entry by hashing the capability itself, under the " +
      "canonical studio -> entry lock order, and re-checks validity, revocation, " +
      "expiry and lifecycle under those locks. A forged submission may therefore " +
      "choose nothing but which token to present. The token is passed to the database " +
      "and nowhere else -- never logged, never returned, never used as a key -- and " +
      "every refusal collapses to one code so a holder cannot learn whether a token " +
      "was valid but spent.",
    scopeGuard: "p_raw_token: input.capabilityToken",
  },
  {
    path: "lib/booking/waitlist-invitation.ts",
    purpose:
      "WAIT-03B B2 server authority for scoped new-client waitlist invitations.",
    why:
      "The accepted B1/B1.5c commands are granted to service_role ALONE -- anon and " +
      "authenticated are revoked from every one of them by name -- so there is no " +
      "RLS path to reach them and service_role is the only way to call them at all. " +
      "Two distinct guards apply. issue/revoke/expire are practitioner-authorised: " +
      "studio and actor come from getCurrentPractitionerWithStudio() and are never " +
      "taken from the caller, so a practitioner cannot act into a studio they are " +
      "not an active member of. resolve/begin/complete/redeem/decline are PUBLIC and " +
      "guarded by secrets, not by a session: a 64-hex invitation token plus, for " +
      "either mutation, a short-lived recipient capability that the database " +
      "validates INSIDE its own locked transaction. A THIRD shape was added by " +
      "WAIT-03: record_new_client_waitlist_conversion carries no session and no " +
      "secret of its own, because it is not a caller-initiated command -- it is " +
      "the bookkeeping tail of a redemption that has ALREADY happened, and every " +
      "argument is server-derived (studio from the server-resolved slug, entry " +
      "from the locked redemption's own return, client from this server's " +
      "resolution). The browser names none of them. The command re-scopes by " +
      "(entry_id, studio_id) and independently requires a redeemed invitation, " +
      "so it can neither reach another studio's queue nor convert an entry " +
      "nobody accepted. This module never derives tenancy, admission or " +
      "recipient identity itself.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "lib/billing/manual-fee-eligibility.ts",
    purpose: "Payment / consent ledger helper.",
    why: "Invoked by authenticated actions and the signature-verified webhook; uses service-role for the payment_charge_attempts / consent RPCs and write-throughs. Scoped by the caller-supplied studio_id/client_id/appointment_id.",
    scopeGuard: ".eq(\"studio_id\", args.studioId)",
  },
  {
    path: "lib/billing/payment-receipt.ts",
    purpose: "Payment / consent ledger helper.",
    why: "Invoked by authenticated actions and the signature-verified webhook; uses service-role for the payment_charge_attempts / consent RPCs and write-throughs. Scoped by the caller-supplied studio_id/client_id/appointment_id.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/billing/payment-receipt-view.ts",
    purpose: "Read-only receipt documents for individual card attempts and receipt periods.",
    why: "The owner loaders require an owner before reading; the single view scopes the attempt by id, studio and client, and the period view reads attempts under owner RLS in the same scope. The portal loader takes the studio and client only from the validated portal session, scopes the attempt to both, and gets its tax and refunds from issue_client_payment_receipt and client_card_receipt_refunds, which re-check that client in SQL. Identity and card last-four lookups are scoped to the studio and client, plus Stripe mode for cards. No loader writes a payment row.",
    scopeGuard: '.eq("studio_id", args.studioId)',
  },
  {
    path: "lib/billing/payment-refund.ts",
    purpose: "Payment / consent ledger helper.",
    why: "Invoked by authenticated actions and the signature-verified webhook; uses service-role for the payment_charge_attempts / consent RPCs and write-throughs. Scoped by the caller-supplied studio_id/client_id/appointment_id.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/billing/payment-webhook-reconciliation.ts",
    purpose: "Payment / consent ledger helper.",
    why: "Invoked by authenticated actions and the signature-verified webhook; uses service-role for the payment_charge_attempts / consent RPCs and write-throughs. Scoped by the caller-supplied studio_id/client_id/appointment_id.",
    scopeGuard: '.eq("id",',
  },
  {
    path: "lib/billing/session-payment-charge.ts",
    purpose: "Payment / consent ledger helper.",
    why: "Invoked by authenticated actions and the signature-verified webhook; uses service-role for the payment_charge_attempts / consent RPCs and write-throughs. Scoped by the caller-supplied studio_id/client_id/appointment_id.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/billing/close-declined-fee-attempt.ts",
    purpose: "Payment ledger helper (owner-only Close declined attempt).",
    why: "Invoked only by the owner-authenticated closeDeclinedFeeAttemptAction; uses service-role to read and update the one payment_charge_attempts row. Scoped by studio_id and attempt id; it cancels only the PaymentIntent already stored on that row (never creates one) through the single cancelPaymentIntentConfirmed call site.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/billing/cancel-declined-session-intent.ts",
    purpose: "Payment ledger helper (close the original Stripe attempt of a failed, declined session payment).",
    why: "Invoked only by the signature-verified payment_intent.payment_failed handler after the attempt is recorded failed; uses service-role to read the one payment_charge_attempts row and record stripe_status canceled on it. Scoped by studio_id and attempt id; it cancels only the intent stored on that row after verifying identity, never another attempt, and never writes the failed status.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/billing/session-payment-eligibility.ts",
    purpose: "Payment / consent ledger helper.",
    why: "Invoked by authenticated actions and the signature-verified webhook; uses service-role for the payment_charge_attempts / consent RPCs and write-throughs. Scoped by the caller-supplied studio_id/client_id/appointment_id.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/billing/payment-jurisdiction-server.ts",
    purpose:
      "PAY-CCY-02 (0214): the one server read of a studio's payment country and charge currency.",
    why: "studio_payment_jurisdictions grants SELECT to service_role ONLY (revoked from public, anon and authenticated by name) and has no RLS policy, so there is no browser-role path to it by design. The read is a single SELECT of two columns scoped by the caller's server-resolved studio id (callers obtain it from getCurrentPractitionerWithStudio or an already studio-scoped helper); it writes nothing, and a failed or unparseable read is returned as unknown, never defaulted to Canada.",
    scopeGuard: '.eq("studio_id", studioId)',
  },
  {
    path: "lib/booking/public-slot-range.ts",
    purpose: "Public availability read across a DATE RANGE, resolved once.",
    why:
      "Identical authority to the single-date public slot read it factors out of " +
      "app/book/[slug]/actions.ts: a session-less public caller cannot satisfy member " +
      "RLS, so the studio row, its readiness, the service duration and the per-day " +
      "availability are read with service-role. It ADDS no authority -- same tables, " +
      "same tenant scoping, same past-time filter, and the studio's own public booking " +
      "horizon still bounds which dates are queried. It exists because the per-date " +
      "action rate-limits itself, so covering a whole invitation window with it drained " +
      "the caller's own quota and silently dropped the remaining days; the throttle now " +
      "wraps the operation once, in the caller, and this helper deliberately applies " +
      "none of its own -- every caller must hold that gate.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/booking/new-client-admission.ts",
    purpose: "Public booking: read the studio's NEW-CLIENT admission mode.",
    why:
      "A PUBLIC visitor has no session, and `studios` RLS is members-read for " +
      "`authenticated` only - so the RLS-scoped client returns NO ROW, which " +
      "maybeSingle reports as { data: null, error: null } rather than an error. " +
      "A stored WAITLIST or CLOSED then fell silently back to the legacy env " +
      "list and the studio went on taking bookings. The narrowing is the " +
      "projection and the key: ONE column, by the SERVER-RESOLVED studio id " +
      "(never a slug or anything the browser supplies). The public booking page " +
      "already reads this same row this way via getStudioBySlug.",
    scopeGuard: '.eq("id", studio.id)',
  },
  {
    path: "lib/booking/queries.ts",
    purpose: "Public booking / portal / token-scoped read.",
    why: "Session-less or portal-session path that cannot satisfy member RLS; the query is explicitly studio/client scoped (see scopeGuard). Service-role reads the tenant-scoped rows.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/consent/current-card-authorization.ts",
    purpose: "Payment / consent ledger helper.",
    why: "Invoked by authenticated actions and the signature-verified webhook; uses service-role for the payment_charge_attempts / consent RPCs and write-throughs. Scoped by the caller-supplied studio_id/client_id/appointment_id.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/consent/queries.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/subscriptions/notice-stall-alert.ts",
    purpose: "HON-70: raise one critical operator alert when the subscription-emails cron stops on a notice that needs reconciliation.",
    why: "Runs only inside the CRON_SECRET-authorized subscription-emails cron, with no user session. Reads ops_alerts for an open alert of its own event and records one operator-only alert with no address or studio id. Writes nothing else.",
    scopeGuard: "NOTICE_STALL_EVENT",
  },
  {
    path: "lib/cron/reminder-heartbeat.ts",
    purpose: "Scheduled, session-less cron / heartbeat.",
    why: "Runs with no user session; authorized by the CRON_SECRET bearer. Service-role is required; each row is studio-scoped in-query.",
    scopeGuard: "CRON_SECRET",
  },
  {
    path: "lib/google-calendar/sync/reconcile-heartbeat.ts",
    purpose: "Google Calendar Phase B2.3-b reconcile-sweep heartbeat health alert (session-less; NOT wired to a cron in this phase).",
    why: "Reads ONLY the non-tenant ops_alerts table filtered by event for dedupe (no studio/client data) and records a PHI-free stale/missing alert via recordOpsAlert; fail-open, write-mostly, no cross-studio read.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/intake/queries.ts",
    purpose: "Public booking / portal / token-scoped read.",
    why: "Session-less or portal-session path that cannot satisfy member RLS; the query is explicitly studio/client scoped (see scopeGuard). Service-role reads the tenant-scoped rows.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "lib/intake/consent-gate.ts",
    purpose:
      "Live consent forms inside the client intake — resolve the studio's live treatment/photo templates for render, and re-resolve them at the final submit gate.",
    why: "The public intake is token-authenticated with no Supabase session, so it cannot satisfy member RLS on consent_form_templates. READ-ONLY: this module never inserts, updates or deletes, and never touches client_consent_signatures. The studio_id is taken from the intake row the verified token addresses — never from the request — and every query filters that studio_id plus is_live/status/form_type, so a token can only ever resolve its own studio's live forms.",
    scopeGuard: '.eq("studio_id", studioId)',
  },
  {
    path: "lib/notifications/practitioner-notifications.ts",
    purpose: "Operational practitioner-notification writer.",
    why: "Called from anonymous / token-bearing flows that cannot satisfy the is_studio_member RLS predicate; writes a notification stamped with the caller-supplied studio_id (no cross-studio read).",
    scopeGuard: "studio_id: input.studioId",
  },
  {
    path: "lib/ops/job-health/alerts.ts",
    purpose: "Job health: read ops_alerts to raise one alert per job problem, and close it when the job works again.",
    why: "Runs from cron routes after their CRON_SECRET check, and from the admin job health page after requirePlatformAdmin. It reads only the job events it names, writes nothing unless HONE_JOB_HEALTH_ALERTS_ENABLED is exactly true, and closes only its own alerts and the reminder scheduler's state alerts. Alerts carry a job name, times and counts, never a studio, client or id.",
    scopeGuard: "STATE_EVENTS",
  },
  {
    path: "lib/ops/job-health/measure.ts",
    purpose: "Job health: count the work each daily job left behind.",
    why: "Read-only, and called only by a cron route after its CRON_SECRET check. The queues it counts are readable by service_role alone. It returns one number and an outcome word; no studio, client, lead, path or id leaves it.",
    scopeGuard: "PHOTO_COUNT_LIMIT",
  },
  {
    path: "lib/ops/alerts.ts",
    purpose: "Append-only operator ops-alert log.",
    why: "Written from any surface (including session-less paths); details are redacted (redactSafeDetails) to keep PII/secrets out. Write-only, no cross-studio read.",
    scopeGuard: "redactSafeDetails",
  },
  {
    path: "lib/payment-methods/card-on-file.ts",
    purpose:
      "Dashboard Today roster: bounded batch read of which of TODAY'S clients hold an active card in the CURRENT Stripe mode.",
    why:
      "Read-only, and service-role for the same reason every other client_payment_methods reader is (eligibility, charge, receipt, card-authorization): that table has no exercised authenticated Data-API path. studioId is resolved server-side from getCurrentPractitionerWithStudio() by the caller and pinned with .eq(\"studio_id\", studioId); the row set is additionally bounded by .in(\"client_id\", ...) to the server-loaded roster. It SELECTS client_id only — no Stripe customer/payment-method/SetupIntent/account id ever leaves the server.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/payment-methods/in-flight-charge.ts",
    purpose: "Portal read of whether the client has a charge in flight.",
    why: "Called by the portal page and the portal card-setup action after the portal session is verified; reads only ids from payment_charge_attempts scoped to the session's studio_id and client_id, and writes nothing.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/payment-methods/queries.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/payment-methods/refresh-card-authorization-pointer.ts",
    purpose: "Payment / consent ledger helper.",
    why: "Invoked by authenticated actions and the signature-verified webhook; uses service-role for the payment_charge_attempts / consent RPCs and write-throughs. Scoped by the caller-supplied studio_id/client_id/appointment_id.",
    scopeGuard: ".eq(\"studio_id\", args.studioId)",
  },
  {
    path: "lib/portal-messages/queries.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/portal-messages/replies-queries.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/portal/queries.ts",
    purpose: "Public booking / portal / token-scoped read.",
    why: "Session-less or portal-session path that cannot satisfy member RLS; the query is explicitly studio/client scoped (see scopeGuard). Service-role reads the tenant-scoped rows.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "app/(app)/clients/[id]/portal-link-actions.ts",
    purpose: "Practitioner 'Send portal link' — issue a portal magic link for a known client.",
    why: "Authenticated practitioner action (studio resolved via getCurrentPractitionerWithStudio); the client lookup + magic-link insert are explicitly scoped to that studio.id — a client in another studio is not found.",
    scopeGuard: '.eq("studio_id", studio.id)',
  },
  {
    path: "lib/portal/session.ts",
    purpose: "Public, unauthenticated token-scoped route/query.",
    why: "No session; the bearer signed/hashed token is verified (hashToken) and resolves the exact appointment/intake/portal row. Scope comes from the verified token, so service-role is required.",
    scopeGuard: "hashToken",
  },
  {
    path: "lib/stripe/account.ts",
    purpose: "Authenticated practitioner server action/query.",
    why: "Service-role write/read-through after the caller's studio is resolved via getCurrentPractitionerWithStudio(); every query is scoped to that studio.id.",
    scopeGuard: ".eq(\"studio_id\", params.studioId)",
  },
  {
    path: "lib/treatment-time/queries.ts",
    purpose: "Public booking / portal / token-scoped read.",
    why: "Session-less or portal-session path that cannot satisfy member RLS; the query is explicitly studio/client scoped (see scopeGuard). Service-role reads the tenant-scoped rows.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
  {
    path: "lib/conversion/dispatch.ts",
    purpose: "Fire-and-forget booking-conversion dispatch from the public (session-less) booking action.",
    why: "Reads the studio's enabled tracking providers + writes delivery status, all explicitly scoped to the booking's studio_id. Sends nothing unless consent + an enabled provider config + a decryptable token all hold; never throws.",
    scopeGuard: '.eq("studio_id"',
  },
  {
    path: "app/(app)/settings/tracking/actions.ts",
    purpose: "Authenticated OWNER settings action.",
    why: "Owner-gated via getCurrentPractitionerWithStudio() (role === 'owner'); every write is scoped to that studio.id. Encrypts the provider token before storing; never persists a raw token.",
    scopeGuard: "getCurrentPractitionerWithStudio",
  },
  {
    path: "app/(app)/settings/integrations/marketing/page.tsx",
    purpose: "Authenticated OWNER settings page (redacted status read).",
    why: "Owner-gated via requirePractitionerWithStudio(); reads only redacted provider status (never encrypted_server_token) scoped to studio.id.",
    scopeGuard: "requirePractitionerWithStudio",
  },
  {
    path: "app/(app)/clients/[id]/sessions/[sessionId]/session-photos.ts",
    purpose: "Sign this visit's treatment photos for the session chart page (FETT photos, read-only).",
    why: "Signing a private-bucket object needs the service role (storage is service-role only since 0093). Rows are first read through the RLS client scoped to the caller's studio + client + session, unarchived, and each path must pass validateTreatmentImagePath before the admin client signs it with the shared 60 s TTL: the Photos tab's own trust boundary.",
    scopeGuard: "validateTreatmentImagePath",
  },
  {
    path: "lib/billing/appointment-payment-state.ts",
    purpose: "Owner display path: read the visible appointments' clients' custom prices for the free-visit determination.",
    why: "client_pricing is owner-only through the Data API (0303). The loader refuses a non-owner viewer before any read, then reads the studio and client taken from an RLS-scoped row (never an argument) on the service role.",
    scopeGuard: "viewerIsOwner",
  },
  {
    path: "lib/billing/appointment-settlement.ts",
    purpose: "Owner-only quote: read one visible appointment's client's custom price.",
    why: "client_pricing is owner-only through the Data API (0303). The loader refuses a non-owner viewer before any read, then reads the studio and client taken from an RLS-scoped row (never an argument) on the service role.",
    scopeGuard: "viewerIsOwner !== true",
  },
  {
    path: "lib/billing/authoritative-session-payment.ts",
    purpose: "Owner-only authoritative amount: read the scoped session's client's custom price.",
    why: "client_pricing is owner-only through the Data API (0303). The loader refuses a non-owner viewer before any read, then reads the studio and client taken from an RLS-scoped row (never an argument) on the service role.",
    scopeGuard: "viewerIsOwner !== true",
  },
  {
    path: "app/book/[slug]/signup-actions.ts",
    purpose: "Portal V6: request an emailed sign-up link before a first booking.",
    why: "Anonymous by design and pre-proof. It stores only the hash of a fresh random link token for the studio resolved from the public slug, rate limited, and answers the same whether or not the email is a client. It reads no client row.",
    scopeGuard: "hashToken(rawToken)",
  },
  {
    path: "app/portal/signup/[token]/actions.ts",
    purpose: "Portal V6: consume an emailed sign-up link and open a portal session.",
    why: "The hashed bearer token is claimed once, atomically, by consume_portal_signup_link, which resolves the only studio and client this session may hold. The browser supplies no studio or client id.",
    scopeGuard: "hashToken(token)",
  },
  {
    path: "app/book/[slug]/visit/page.tsx",
    purpose: "Portal V6: the signed-in client's booking page.",
    why: "A portal client has no Supabase auth session, so member RLS returns nothing. Studio and client come from the portal session, and every read is scoped by both.",
    scopeGuard: '.eq("client_id", clientId)',
  },
  {
    path: "app/book/[slug]/visit/finish/page.tsx",
    purpose: "Portal V6: the signed-in client's held time, intake and forms.",
    why: "A portal client has no Supabase auth session, so member RLS returns nothing. Studio and client come from the portal session, and every read is scoped by both.",
    scopeGuard: '.eq("studio_id", studio.id)',
  },
  {
    path: "app/portal/PortalOpenHoldNotice.tsx",
    purpose: "Portal V6: show a signed-in client their own open booking hold with a link to finish it.",
    why: "A portal client has no Supabase auth session. The studio and client come from the portal session; the read is scoped by both and returns only the hold id and the studio slug.",
    scopeGuard: "loadAnyOpenHold(createAdminClient(), { studioId, clientId })",
  },
  {
    path: "app/book/[slug]/visit/finish/actions.ts",
    purpose: "Portal V6: submit the client's intake, record the consents still owed, then confirm the held time.",
    why: "A portal session, or a first-visit booking session bound to one hold, gives studio and client; a first-visit session may act only on its own hold. The intake token is resolved on the server for that client, and the action signs only the templates still owed to that client while that client's own open hold exists.",
    scopeGuard: "requireBookingAccessForAction",
  },
  {
    path: "app/book/[slug]/first-visit-actions.ts",
    purpose: "HON-142: a new client lists practitioners and times, then books inline without an email detour.",
    why: "No session exists yet. The studio comes from the public slug; reads are scoped to that studio and service; the start command creates a fresh isolated client and a booking-scoped session bound to its hold and never accepts a client id from the browser.",
    scopeGuard: "start_first_visit_booking",
  },
  {
    path: "app/book/[slug]/first-visit-card-actions.ts",
    purpose: "Save a card during the cardholder's booking and check durable settlement of the setup.",
    why: "The active first-visit session selects the isolated client and hold. An intent alone grants no access. Each read is bound to the hold and account.",
    scopeGuard: "await getFirstVisitCapability()",
  },
  {
    path: "lib/booking/verify-saved-card.ts",
    purpose: "Verify booking eligibility against the studio account without charging or returning card details.",
    why: "Payment methods are private. The server verifies the booking principal, client, mode, account and customer. Desk identity supplies its studio.",
    scopeGuard: '.eq("studio_id", studioId).eq("client_id", clientId)',
  },
  {
    path: "lib/booking/first-visit-card.ts",
    purpose: "Resolve public card collection settings for one studio.",
    why: "The public booking page has no staff session. Only an enabled connected account and matching publishable key are exposed.",
    scopeGuard: '.eq("studio_id", studioId)',
  },
  {
    path: "lib/booking/first-visit-capability.ts",
    purpose: "HON-142: resolve the booking-scoped session cookie of a new client to its own hold.",
    why: "A first-visit client has no Supabase auth session. The hashed cookie token selects one session row, which resolves only when it is booking scoped, live, bound to a hold and belongs to an isolated new client of the same studio.",
    scopeGuard: '.eq("session_token_hash", tokenHash)',
  },
  {
    path: "lib/booking/first-visit-setup.ts",
    purpose: "HON-142: the live consent forms and booking policies a new client sees before booking.",
    why: "Read for an anonymous booking page; both reads are scoped to the one studio resolved from the public slug and return only live, active form text and the studio's booking policies.",
    scopeGuard: '.eq("studio_id", studioId)',
  },
  {
    path: "lib/booking/required-steps.ts",
    purpose: "Portal V6: which intake and consents a client still owes before booking.",
    why: "Called only with studio and client from a portal session. Every read is scoped by studio and client.",
    scopeGuard: '.eq("client_id", clientId)',
  },
  {
    path: "app/(app)/settings/forms/intake-preview/actions.ts",
    purpose: "Owner saves the studio's added intake questions (0468).",
    why: "studio_intake_questions is service-role only (0468). The action refuses anyone but an active owner first, then writes only the owner's own studio row, guarded by the revision the owner read.",
    scopeGuard: ".eq(\"studio_id\", studio.id)",
  },
  {
    path: "app/(app)/settings/forms/intake-preview/page.tsx",
    purpose: "Owner reads the studio's added intake questions for the preview.",
    why: "studio_intake_questions is service-role only (0468). The page refuses anyone but an active owner before the read, and reads only the owner's own studio row.",
    scopeGuard: ".eq(\"studio_id\", studio.id)",
  },
  {
    path: "app/portal/PortalDocuments.tsx",
    purpose: "Portal lists the client's own intake, consent and receipt documents.",
    why: "Portal V6 (#2249). A portal client holds no Supabase auth session (the realm is the hone_portal_session cookie), so RLS-bound reads return nothing; the service role is required and every query carries the studio and client resolved from the session, never from browser input. The component takes studioId and clientId only from the portal page, which resolved them from the session.",
    scopeGuard: ".eq(\"client_id\", clientId)",
  },
  {
    path: "app/portal/PortalNotifications.tsx",
    purpose: "Portal reads the client's reminder choices and what the studio offers.",
    why: "Portal V6 (#2249). A portal client holds no Supabase auth session (the realm is the hone_portal_session cookie), so RLS-bound reads return nothing; the service role is required and every query carries the studio and client resolved from the session, never from browser input. studioId and clientId come only from the portal page, which resolved them from the session.",
    scopeGuard: "loadReminderChoiceState(admin, studioId, clientId)",
  },
  {
    path: "app/portal/documents/[kind]/[id]/route.ts",
    purpose: "Portal downloads one of the client's own documents as a PDF.",
    why: "Portal V6 (#2249). A portal client holds no Supabase auth session (the realm is the hone_portal_session cookie), so RLS-bound reads return nothing; the service role is required and every query carries the studio and client resolved from the session, never from browser input. The route resolves the session first and filters every read by its studio and client; responses are no-store.",
    scopeGuard: "requirePortalSessionForAction",
  },
  {
    path: "app/portal/notification-actions.ts",
    purpose: "Portal saves one reminder choice for the client.",
    why: "Portal V6 (#2249). A portal client holds no Supabase auth session (the realm is the hone_portal_session cookie), so RLS-bound reads return nothing; the service role is required and every query carries the studio and client resolved from the session, never from browser input. The action resolves the session before reading any submitted value and writes only that client's row.",
    scopeGuard: "requirePortalSessionForAction",
  },
  {
    path: "app/portal/profile-actions.ts",
    purpose: "Portal saves the client's own editable profile fields through portal_edit_profile.",
    why: "Portal V6 (#2249). A portal client holds no Supabase auth session (the realm is the hone_portal_session cookie), so RLS-bound reads return nothing; the service role is required and every query carries the studio and client resolved from the session, never from browser input. The command re-checks the live, unrevoked session row (p_session) against the studio and client in the database.",
    scopeGuard: "p_session",
  },
  {
    path: "app/portal/profile-photo-actions.ts",
    purpose: "Portal identification-photo action (held: 0467 unapplied, HONE_PORTAL_ID_PHOTO_ENABLED off).",
    why: "Portal V6 (#2249). A portal client holds no Supabase auth session (the realm is the hone_portal_session cookie), so RLS-bound reads return nothing; the service role is required and every query carries the studio and client resolved from the session, never from browser input. The action resolves the session before any submitted value is read.",
    scopeGuard: "requirePortalSessionForAction",
  },
  {
    path: "lib/portal/profile-photo.ts",
    purpose: "Portal identification-photo commands and the private object deletion queue (held with 0375 and 0467).",
    why: "Portal V6 (#2249). Photo commands use the studio and client from the portal session and re-check the live session row (p_session) in the database. The separately gated, bearer-authenticated cron drains due paths returned by the service-role-only queue, which excludes paths referenced by current photos. The cron returns counts only.",
    scopeGuard: "p_session",
  },
  {
    path: "lib/portal/profile-server.ts",
    purpose: "Portal reads the client's own profile fields.",
    why: "Portal V6 (#2249). A portal client holds no Supabase auth session (the realm is the hone_portal_session cookie), so RLS-bound reads return nothing; the service role is required and every query carries the studio and client resolved from the session, never from browser input. It takes the resolved PortalSession object, never loose ids, and filters by its studio and client.",
    scopeGuard: ".eq(\"studio_id\", session.studioId)",
  },
  {
    path: "lib/portal/visit-history.ts",
    purpose: "Portal reads the client's own recent visits.",
    why: "Portal V6 (#2249). A portal client holds no Supabase auth session (the realm is the hone_portal_session cookie), so RLS-bound reads return nothing; the service role is required and every query carries the studio and client resolved from the session, never from browser input. Callers pass the session's studio and client; every read filters on both.",
    scopeGuard: ".eq(\"client_id\", clientId)",
  },
  {
    path: "lib/practice-finance/stripe-records.ts",
    purpose: "Books: stores Stripe's own balance records of one studio's connected account, and how far they were read.",
    why: "record_practice_stripe_records is service-role only, so a browser can never write a fee. The studio id comes from the signed-in owner's own studio or from the daily check, never from browser input. The account and mode are read from that studio's payment settings, and the command refuses an account that is not this studio's. It only reads from Stripe.",
    scopeGuard: ".eq(\"studio_id\", studio.id)",
  },
  {
    path: "lib/practice-finance/stripe-fee-check.ts",
    purpose: "Books: the daily check that reads Stripe's fee records for the studios whose owner chose to use them.",
    why: "Runs only from the bearer-authenticated cron, behind HONE_BOOKS_STRIPE_FEES. It lists studios with a start date, then reads and stores one studio at a time. It writes Stripe's records and ops alerts only, and returns counts only.",
    scopeGuard: "stripe_fees_from",
  },
  {
    path: "lib/insurance/documents.ts",
    purpose: "Sign one insurance upload or one minute of viewing, check an uploaded file and mark it ready.",
    why: "A file is hidden from everyone, its uploader included, until the server has read it and confirmed its real type and size. The bucket is service-role only, as for client photos (0093): an upload is signed only for the path insurance_document_start just returned, and a viewing link only after insurance_note_use allowed and noted it for this person. The caller has passed the insurance role check for the studio, and the path is built from that studio id and the document id.",
    scopeGuard: "checkedStudioId",
  },
  {
    path: "lib/insurance/visit-copay.ts",
    purpose: "Read whether an insurer covers one visit, and the client's part of it.",
    why: "insurance_visit_copay is service-role only (0671), so a browser can never ask about a visit's insurance directly. It only reads, for one visit of one studio, and the studio id is always the signed-in person's own, or the portal session's, never browser input. A failed read is logged with its error code alone and comes back as unreadable, which stops the payment and hides the balance.",
    scopeGuard: "p_studio_id: studioId",
  },
  {
    path: "lib/insurance/prepared-charge.ts",
    purpose: "Check a prepared card charge against the visit's insurance again before the card is charged.",
    why: "Only an owner's session can read payment_charge_attempts (0254), and for anyone else a missing row would look like nothing to refuse. This reads one attempt's status, visit and amounts by its id and the signed-in person's own studio id, changes nothing, and can only refuse the charge: a failed read refuses too.",
    scopeGuard: ".eq(\"studio_id\", studioId)",
  },
];
