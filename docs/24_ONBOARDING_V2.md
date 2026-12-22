# 24 — First-time studio onboarding (v2)

Guided first-run experience for a new studio **owner**: welcome email → auto-opening
resumable dashboard wizard → pinned setup-progress card → celebration, plus an
admin invite/onboarding status view and an existing-account invitation
reconciliation path.

**Status (verified 2026-07-27):**

- **Migrations 0140–0141 are APPLIED to production.** *(An earlier revision of this line said
  they were "repo-only (not hosted-applied)" — that is superseded. The production migration
  max is 0157.)*
- PR #459 is **merged and deployed**.
- The feature remains behind a per-studio flag, **default OFF**.
- **`onboarding_v2_enabled` is `true` on the controlled test studio only** — it is `false` on
  **Willow Electrolysis** and on every other studio. *(An earlier revision said "nothing is
  enabled for any production studio"; one controlled tenant now has it on. Willow remains
  untouched, which was and is the important guarantee.)*
- Production evidence: 1 `studio_onboarding` row; 11 `pending_invitations`.
- **Nudges and analytics remain deferred** — not built.
- 0141's guarantee holds and matters: `handle_new_user()` is a NO-OP, so **nothing fabricates
  consent and no membership activates merely because an Auth user was created**.

Self-serve studio creation is **not built** — new studios are provisioned through
[docs/20_NEW_STUDIO_SETUP_RUNBOOK.md](./20_NEW_STUDIO_SETUP_RUNBOOK.md). Practitioner signup
is **invite-only**.

See [capability-register.md §11](./production/capability-register.md) and
[known-limitations.md L8](./production/known-limitations.md).

---

## 1. Feature flag & rollout

`studios.onboarding_v2_enabled` — additive `boolean not null default false`
(migration 0140). While it is not exactly `true`, the studio sees today's
experience byte-for-byte (the legacy getting-started link/footer; no wizard, no
welcome email, no celebration). Pinned by
`tests/app/dashboard/onboarding-flag-off-contract.test.ts`.

- **Operator-controlled.** A `SECURITY INVOKER` guard trigger
  (`guard_onboarding_flag_activation`) rejects any change to the flag by a
  browser role (anon/authenticated, studio owners included) with `42501`.
  Enable it **only** via service role / operator SQL, or at studio-create time
  (the admin wizard checkbox, which inserts with the flag set).
- **Enable one studio (operator):**
  ```sql
  update public.studios set onboarding_v2_enabled = true where id = '<studio-id>';
  ```
  Rollback = set it back to `false` (instant, per studio; no data rewrite).
- Read it as `studio.onboarding_v2_enabled === true` (undefined ⇒ off). The
  owner dashboard reads it off a `select *` studio object, so it is
  deployment-skew-safe; the admin studio-detail page reads it (and
  `studio_onboarding`) separately and tolerates their absence.

## 2. Migrations & deployment order

| # | Adds | Hosted-applied? |
|---|---|---|
| 0140 `studio_onboarding` | flag + `public.studio_onboarding` state table (RLS member-read/owner-write, guard trigger) | **Yes — applied to production** |
| 0141 `onboarding_invitation_reconciliation` | reconcile (authenticated) + `admin_accept` (service-role) + read RPCs + welcome-email claim + centralized policy versions; makes `handle_new_user` a no-op | **Yes — applied to production** |

Both are additive, single-transaction. Required cross-PR apply order (do not
merge/apply out of order):

```
0135–0139  PR #458 (per-practitioner availability)
0140–0141  PR #459 (onboarding: state + reconciliation)   ← this work
0142       PR #460 (internal booking; renumbered from 0141)
```

**Deployment order (APP-FIRST for 0141):**
- **0140** (flag + state table) is a pure additive column/table; the app is
  deployment-skew-safe (reads tolerate the column/table being absent), so 0140
  can go migration-first or app-first.
- **0141 MUST be APP-FIRST.** It replaces `handle_new_user` with a no-op, so
  provisioning + acceptance move to the app (`/auth/callback` reconcile +
  `/accept-invitation`). Deploy the reconciliation-capable app **first**, then
  apply 0141.

**Both deployment orders fail safely** (no data loss either way):
- **App-first (mandated):** during the window the app has reconciliation and the
  old trigger still provisions — no duplication (reconcile sees the invite
  already accepted → `already_linked`). After 0141, new invited users go through
  explicit acceptance. Zero stranding.
- **Migration-first (forbidden operationally):** no-op trigger + an app without
  reconciliation → a new invited user gets no membership and lands on
  `/no-access`, but the invitation stays **pending and fully recoverable** — the
  next sign-in once the app is live provisions them. Safe (a safe page, no
  corruption), just avoidable.
- **Rollback:** reverting 0141 restores the old provisioning trigger; existing
  memberships are untouched. Reverting 0140 leaves the app functional (onboarding
  degrades to off, skew-safe).

## 3. Admin studio creation

`/admin/studios/new` → `createStudioWithOwnerInvite`. New opt-in checkbox
**"Enable guided onboarding"**:

- **Off (default):** byte-for-byte today's — flag stays false, **no** welcome
  email, **no** `studio_onboarding` seed row.
- **On:** sets `onboarding_v2_enabled` at insert, then (best-effort, never blocks
  the create) sends the welcome email and seeds `studio_onboarding`. Emits the
  `studio_created` analytics event regardless.

**Welcome email** (`lib/email/templates/welcome.ts`): ONE truthful invitation
email for **both** new and existing accounts (no account-variant is inferred).
At creation the owner has been **invited**, not added — so the copy says
"you've been invited", mentions using an existing account if they have one, and
notes they'll confirm the current Terms/Privacy when they join. It never claims
access is complete.

## 4. Email delivery / recovery / resend runbook

- **Truthful state machine:** `welcome_email_status` ∈ `not_sent` (never
  attempted / provider unconfigured) → `sending` (a live attempt owns the claim)
  → `sent` (provider accepted) | `failed`. **Never `delivered`** — there is no
  delivery evidence (no Resend webhook / pixel; deliberate clinical-data privacy
  posture). `welcome_email_last_attempted_at` is the last **claim** time;
  `welcome_email_last_sent_at` is set **only on a genuine `sent`**, never on a
  mere attempt.
- **Attempt-id single flight + CAS:** `claim_welcome_email_attempt(p_studio_id)`
  (service-role only) atomically flips `→ sending`, mints a fresh
  `welcome_email_attempt_id`, and returns it to the **winning** caller only
  (NULL to a caller that lost the race). `record_welcome_email_result(studio,
  attempt_id, status)` is a **compare-and-set on `attempt_id`**, so a stale/slow
  attempt can never overwrite a newer retry, and `last_sent_at` is stamped only
  when `status = 'sent'`.
- **Conservative stale fence (15 minutes).** The live-attempt window recovers
  ONLY a crashed attempt (status stuck at `sending`). It is a deliberately large
  15 minutes so a merely **slow** in-flight provider send is never treated as
  stale and can never be duplicated (the earlier 30s window could let a >30s send
  spawn a second delivery). A genuinely stuck attempt self-heals after 15m; faster
  recovery, if ever needed, is an explicit operator action, not a shorter fence.
- **Application result** (`deliverWelcomeEmail` → `WelcomeEmailResult`):
  `sent` | `failed` | `not_configured` (no transport; nothing sent) |
  `already_in_progress` (lost the single-flight race; nothing sent). Every
  Supabase `{ error }` is inspected — a claim/stamp DB failure returns `failed`
  and **never** masquerades as `sent`; a caller that doesn't own the claim never
  reports `sent`.
- **Trusted-only fields:** `welcome_email_status`, `welcome_email_attempt_id`,
  `welcome_email_last_attempted_at`, `welcome_email_last_sent_at` are protected by
  the consolidated `guard_onboarding_lifecycle_fields` trigger — a browser
  (anon/authenticated) INSERT/UPDATE that sets or changes any of them (e.g. forging
  `status='sent'`, or setting/replacing/clearing the attempt id/timestamps) is
  rejected with SQLSTATE 42501. Only the service-role claim/result commands +
  provisioning write them; normal wizard navigation is unaffected.
- **Bounded logging:** failures log only `welcome_email_error:<stage>:<safe_code>`
  (stages `claim`/`send`/`stamp`; codes `write_failed`/`provider_rejected`/
  `provider_exception`). Never the provider error object, recipient address, or
  DB text.
- **Dev/preview:** the transport is null (no key), so nothing sends → the claim
  is reverted to `not_sent` and the result is `not_configured`; status is
  recorded honestly. Studio creation never depends on email.
- **Resend:** admin studio-detail page → **Resend welcome email**
  (`resendWelcomeEmailAction`, operator-only). The operator message distinguishes
  sent / failed / not-configured / already-in-progress and leaks no raw text. The
  **audit outcome** is truthful (closed set from migration 0113): `sent →
  succeeded`, `failed → failed`, `not_configured → blocked`, `already_in_progress
  → blocked` (nothing sent = a prevented/no-op send, not a success); the exact
  result is preserved verbatim in `metadata.delivery_result`.
- **Owner invite state** comes from `pending_invitations` (status and `expires_at`), not from email: Accepted,
  Pending, Expired, Cancelled or None. While it is Expired or Cancelled and nobody has joined, the resend is refused
  and the page offers **Send a new invitation** (`sendNewOwnerInvitationAction`, operator-only): it ends the lapsed
  row with `expire_pending_invitations`, invites the same address through `hone_admin_invite_studio_owner` and sends
  the welcome email once. An owner who already has a studio or a paid signup needs the operator's tick first.
- **Fake transport** (E2E): `HONE_E2E_FAKE_RESEND=1` (server-only, refused in any
  deployed runtime) selects `lib/email/e2e-fake-resend.ts`. Mode is chosen
  **per-recipient** from the `owner_email` local-part prefix — `reject+…` /
  `throw+…` / `failonce+…` (fail once then succeed, proving retry), default
  success — so one server run exercises every outcome; a forcing
  `HONE_E2E_FAKE_RESEND_MODE` env overrides it for unit tests.

## 5. Existing-user invitation reconciliation (migration 0141)

**Provisioning + consent happen at sign-in, with exactly ONE authoritative
acceptance event.** `handle_new_user` is a **no-op** — Auth-user creation
(magic-link OR Google OAuth) never creates a membership or stamps acceptance
(that fabricated consent). This unifies new and existing users: both are
provisioned at sign-in.

**RPC grants (identity always derived internally — the browser passes no
email/studio/role/timestamps/versions):**

| RPC | Caller | Role |
|---|---|---|
| `reconcile_my_pending_invitation()` | `/auth/callback` (authenticated) | `authenticated` |
| `my_pending_invitation()` | `/accept-invitation` page read (authenticated) | `authenticated` |
| **`admin_accept_pending_invitation(p_user_id)`** | `/accept-invitation` server action via the admin client | **`service_role` ONLY** |
| `claim_welcome_email_attempt(p_studio_id)` | send adapter | `service_role` ONLY |
| `link_invited_membership(...)`, `current_terms_version()`, `current_privacy_version()` | internal | no browser execute |

- **`reconcile`** (auto path): links **only** by copying a **single** existing
  practitioner row with **both** current-version terms **and** privacy (the four
  exact values — **never `now()`**). No reusable evidence, or a same-user
  **inactive** target row → `acceptance_required`. Never stamps fresh acceptance.
  **From `0447` (HON-212, operator decision 9 Dec 2026) consent never crosses
  studios:** reconcile no longer copies evidence from a membership at another
  studio, so an invitation from a studio the person is not already an active
  member of always returns `acceptance_required`. Each studio needs its own
  explicit acceptance; a sign-in never silently joins another studio. Only an
  active same-studio membership reconciles silently (`already_linked`).
- **`admin_accept`** (the ONE authoritative acceptance): service-role only, so
  the browser cannot self-accept. The `/accept-invitation` server action
  validates the unchecked-by-default current-policy checkbox, resolves the user
  from the session, and passes **only** that user id. It stamps the **actual
  transaction time** + current versions, and REACTIVATES a same-user inactive
  target row **in place** (UPDATE — never a second INSERT).

**Target-state resolution order** (both RPCs): (1) same-user membership in the
target studio (active → `already_linked`; inactive → reactivate/`acceptance_
required`); (2) **an ACTIVE row held by a different user under the invited email
→ `conflict`**; (3) none → insert. Policy versions are centralized; per-email
advisory xact lock + `FOR UPDATE` for concurrency; `accepted_at` is consumption
time, distinct from the legal `terms_accepted_at`.

**Shared-email conflict policy (no two active practitioners on one login email).**
Two active practitioner rows in one studio sharing a login email is not a
supported product state. The conflict guard therefore keys on an **active**
distinct-user row under the invited email and, critically, `admin_accept` runs
it **unconditionally** — including on the same-user **inactive-row reactivation**
path — so reactivating a caller's inactive row never silently produces a second
active row sharing the email. Such a case returns `conflict`
(→ `/no-access?reason=invite-conflict`) for **operator cleanup**; nothing is
mutated. An *inactive* other-user row is not a hazard (reactivation still leaves
one active row), so it proceeds. `reconcile` and `admin_accept` use the same
active-keyed predicate, so the auto-link and explicit-accept paths agree end to
end. A `user_id` is never overwritten.

**Login page:** the checkbox is an **identity / invitation confirmation**, not a
legal-acceptance control — it confirms the person is using their invited email;
the current Terms/Privacy versions are confirmed later at `/accept-invitation`
(the ONE authoritative acceptance). The un-ticked-box error says exactly that
("Confirm that you're using the email address your studio invitation was sent
to."), never "agree to the Terms of Service and Privacy Policy"; Terms/Privacy
stay as informational links.

**Routing (`/auth/callback`):**

| RPC status | Destination |
|---|---|
| `linked` / `already_linked` (single membership) | `/dashboard` |
| `linked` / `already_linked` (+ `choose_studio`) | clear selection cookie → `/dashboard` → chooser |
| `acceptance_required` | `/accept-invitation` |
| `conflict` | `/no-access?reason=invite-conflict` |
| `ambiguous` (two or more unexpired invitations) | `/accept-invitation` (the invitation chooser, HON-212) |
| `no_invitation` / other | default (`/dashboard`) |

Reconciliation **never blocks sign-in** (failures fall through to the default).

### `/accept-invitation`

Authenticated (the `!user` gate still applies) but exempt from the no-studio gate
in middleware, so a pending-invite user with no membership can reach it. Shows
only safe self-scoped info (studio name + role). An **unchecked-by-default**
current-policy checkbox gates the submit — **no app access before affirmative
consent**.

**Invitation chooser (HON-212).** When the address holds two or more unexpired
pending invitations (possible only after `0447`), the page lists each one from
`my_pending_invitations()` with only the studio name and the role, and the
person picks one. `acceptChosenInvitationAction` takes only an invitation id
from the form: it must be one of the session user's own invitations, and
`admin_accept_pending_invitation(user, id)` re-derives the address from the
session user and refuses an id for another address (`no_invitation`) or an
expired one (`expired`). Email, studio and role are never read from the form.
The single-invitation form also posts the id of the invitation it displays and
accepts by id (from `0447`), so consent given for one studio can only link that
studio; if that invitation is gone by submit time, nothing is linked. Before
`0447` (no by-id functions) the single form keeps the zero-argument accept.
Only the chosen invitation is accepted. The others stay pending until the person
accepts each one on this page: from `0447` reconcile never joins a studio from
consent given at another, so a later sign-in routes the next invitation here
(`acceptance_required`) instead of linking it. If the database reports several
invitations but none is still unexpired by the app's clock, the page asks the
person to refresh rather than saying there is none. Before `0447`
the cross-studio unique index allows one pending invitation per address, so the
chooser cannot be reached; if it is, the missing function fails closed with
"contact the studio or Hone support" and nothing is accepted.

## 6. Multi-studio chooser

Hone supports multiple active memberships. After reconciliation:

- **0 prior memberships** → continue to the new studio.
- **≥1 prior** → **do not auto-select**; the callback clears
  `hone_selected_studio` so the middleware routes 2+ memberships (no valid
  selection) to the chooser (`/no-access?reason=multiple-studios`). Both
  memberships are shown; nothing is auto-picked.

## 7. `/no-access` troubleshooting

Safe, self-scoped copy (no DB/Auth text, no cross-tenant info):

- `?reason=multiple-studios` → the studio chooser.
- `?reason=invite-conflict` → "couldn't finish setting up your access; contact
  the studio or Hone support." (The invited email already has a membership held
  by a different account.)
- `?reason=invite-ambiguous` → more than one pending invitation for the account;
  contact support. Sign-in and acceptance now send this case to the chooser at
  `/accept-invitation` instead (HON-212); the reason stays for old links.
- no reason (0 memberships) → the invite-only gate.

### Invitation expiry and several studios (0447, HON-186)

From migration `0447` an address can hold one pending invitation **per studio**,
so two studios can invite the same person. Each invitation carries `expires_at`,
14 days after it is created (operator decision, 9 Dec 2026); after that it
counts as gone everywhere (acceptance, the signup hook, the chooser list) and
`expire_pending_invitations()` (service role) marks it `expired`, which is final
like `accepted` and `revoked`. Nothing schedules it: Admin calls it when an operator sends a new owner invitation.
On the Team page a lapsed invitation says it expired, and inviting the same address again closes it as `revoked` first. At apply, `0447` first revokes every invitation
still pending that was created more than 14 days earlier (operator decision,
9 Dec 2026), so no stale invitation becomes acceptable again; the invitations
still pending take `expires_at` = apply time + 14 days. The revocation is final
and the rollback does not reopen it; the rollback also revokes every pending
invitation whose `expires_at` has passed before it drops the column, so an
overdue invitation the sweeper never reached cannot become acceptable again.
The admin new-studio wizard blocks an owner address only while one of its
pending invitations is unexpired, at any studio. `my_pending_invitations()` lists the
caller's unexpired invitations, and `reconcile_my_pending_invitation(id)` /
`admin_accept_pending_invitation(user, id)` accept the chosen one. The original
zero-argument calls still work; with more than one unexpired invitation they
pick none and answer `ambiguous`, and the app sends the person to the chooser
(HON-212, §5 `/accept-invitation`). Reconcile also stops reusing consent from
another studio's membership, so a second studio's invitation always waits for
its own explicit acceptance (HON-212, operator decision 9 Dec 2026).

### Setup guide (every studio, owner only)

`lib/onboarding/setup-guide.ts` joins the existing checks into seven steps in a fixed order:
studio details, services, hours, policies, payments, messages, first test booking. It adds no
readiness rule of its own: booking facts come from `getNewClientReadiness`, launch facts from
`launch-completion.ts`, payment facts from `deriveConnectCapability` and `resolveStudioPlatform`.

- **Where.** Top of `/getting-started`; a dashboard card while a needed step is left; and a
  "Next step" bar on a settings page opened from the guide (`?setup=<step>`).
- **Next step.** The first step that is unfinished and can be finished today. A step that waits
  on Stripe or on another step, is not available, or could not be read is shown but never offered.
- **Payments** are optional unless the studio requires a card to book. Then the guide is not
  finished until `readFirstVisitCard` says a card can be saved. With no live card authorization
  form (or more than one), Policies is the next step and opens Consent forms. A failed check
  shows "Could not check".
- **Nothing to offer.** When no step can be finished, the page names and links the step that
  holds setup up.
- **One list.** While the guide shows, `/getting-started` hides the older rows it covers
  (`SETUP_GUIDE_COVERS`) and the older count.
- **The wizard keeps its order.** While it is open the dashboard card is hidden, and
  `/getting-started` offers the wizard's own unfinished step.

## 8. Analytics event catalogue

Server-side only, opaque-id, allowlisted properties (`lib/analytics/server.ts`):

| Event | Actor | Properties | Site |
|---|---|---|---|
| `studio_created` | studio | `studio_id` | `createStudioWithOwnerInvite` |
| `onboarding_wizard_started` | user | `studio_id` | `acknowledgeWelcomeAction` |
| `onboarding_wizard_completed` | user | `studio_id` | `completeOnboardingAction` |
| `setup_step_opened` | studio | `studio_id`, `setup_step`, `setup_steps_done` | `continueSetupAction` |
| `setup_guide_completed` | studio | `studio_id`, `setup_steps_done` | `finishSetupAction` |

`setup_step` is one of seven fixed words (`studio`, `services`, `hours`, `policies`,
`payments`, `messages`, `test_booking`) and `setup_steps_done` is a number from 0 to 7.
Neither event names a person. `setup_step_opened` counts only the guide's main button and the
**Next step** bar. The other links in the guide, and the booking page (it opens in a new tab),
are not counted. An owner can press **Go to dashboard** more than once, so
count `setup_guide_completed` once per studio.

`stripe_account_connected` (existing) already serves as the "stripe connected"
signal. Deferred (not yet emitted): `service_created`,
`availability_configured`, `booking_page_opened`, `first_booking`,
`first_payment`. Welcome-email open/delivered tracking is intentionally **not**
implemented.

**Server-authoritative completion (no client-trusted analytics).**
`completeOnboardingAction` rebuilds the live model server-side
(`getOnboardingSignals` + persisted row → `buildOnboardingModel`) and **refuses**
(`not_ready`) unless the required data steps are genuinely green — a forged /
early / replayed call cannot mark an unbookable studio complete.

**Completion is TRUSTED-SERVER-ONLY.** The browser can never self-complete: the
action resolves the session user + active owner membership, rebuilds the live
model, rejects unless `requiredComplete`, then calls the **service-role**
`admin_complete_onboarding(p_user_id, p_studio_id)` command through the admin
client. That command (migration 0140, `service_role` grant only) re-verifies in
the DB that `p_user_id` is an ACTIVE OWNER of `p_studio_id` AND the flag is on,
and does an `insert … on conflict do update … where completed_at is null`
compare-and-set that stamps `completed_at` exactly once and **returns whether THIS
call performed the transition** (Postgres serializes on the row; the loser of two
concurrent calls gets `transitioned=false`). One consolidated
`guard_onboarding_lifecycle_fields` SECURITY INVOKER trigger additionally blocks
any direct browser (anon/authenticated) write of the trusted lifecycle fields —
**completion/celebration** (`completed_at`, `celebrated_at`, a `status→'completed'`
transition, the `'done'` marker) **and welcome-email** (`welcome_email_status`,
`welcome_email_attempt_id`, `welcome_email_last_attempted_at`,
`welcome_email_last_sent_at`) — on INSERT and UPDATE (set / replace / clear),
with SQLSTATE 42501 and no lifecycle value in the exception. Those fields are set
only by the trusted service-role commands (`admin_complete_onboarding` /
`admin_mark_onboarding_celebrated` / `claim_welcome_email_attempt` /
`record_welcome_email_result`) and provisioning; normal owner navigation
(`current_step`/`skipped_steps`/`dismissed_at`/reopen) is untouched.

**Analytics guarantee.** `onboarding_wizard_completed` is scheduled **iff
`transitioned=true`**, so **exactly one analytics dispatch is scheduled for the
first successful transition** (concurrent losers schedule nothing). Product
analytics are best-effort (fire-and-forget, **no durable outbox**) — this is a
one-dispatch-scheduled guarantee, not a once-delivered one.

`markCelebrationShownAction` is guarded by live required completion (a stray call
cannot consume the one-time stamp) and calls the service-role
`admin_mark_onboarding_celebrated(p_user_id, p_studio_id)` (same owner+flag gate),
which stamps `celebrated_at` exactly once. Neither path ever returns a raw DB
error — fixed owner-facing codes (`complete_failed`/`celebrate_failed`) with a
bounded `onboarding_action_db_error:<op>:<safe_code>` log marker.

## 9. Manual test checklist

Wizard (flag ON studio): first login auto-opens at welcome → walk
service/availability/booking → skip/connect payments → success celebration →
Go to dashboard closes it and hides the card. Close (X) preserves progress; the
pinned card re-opens it. Flag OFF: no wizard, legacy link only.

Reconciliation (existing account): (1) no evidence → `/accept-invitation`,
blocked from the app until consent, then in; (2) valid current-version evidence
at another studio → still `/accept-invitation` (from `0447`, HON-212); (3)
one-studio user + a second invite → explicit acceptance, then the chooser,
nothing auto-selected; (4) stale/one-policy evidence → the
current-policy gate appears; (5) refresh/repeat → no duplicate membership /
invitation / onboarding row; (6) conflicting membership → safe support message;
(7) a same-user **inactive** target membership → explicit accept **reactivates
it in place** (no duplicate row); (7b) a same-user inactive row **plus another
user's ACTIVE row under the invited email** → explicit accept is a **safe
conflict** (`/no-access?reason=invite-conflict`), never a second active row —
an *inactive* other-user row still reactivates safely; (8) the acceptance command
cannot be called by anon or an authenticated browser role; (9) creating an Auth
user (magic-link or OAuth) provisions **nothing** and stamps no acceptance — the
invite stays pending.

New-user provisioning: welcome email → sign in → explicit current-policy
acceptance → membership created → onboarding wizard. The login-page checkbox is
NOT the acceptance control.

Welcome email: one truthful invitation email; send outcome recorded via the
attempt-id state machine (`not_sent`/`sending`/`sent`/`failed`, never
delivered); a second caller during a live attempt sees `already_in_progress`
(nothing sent); a failed attempt can be retried to success; a stale attempt
cannot overwrite a newer result; no duplicate studio/invitation; failures log
only bounded `welcome_email_error:<stage>:<code>` markers (no recipient /
provider / DB text). Driven through the real admin **Resend welcome email** UI
in `e2e/welcome-email-admin.spec.ts`.

**Coverage:** `tests/db/studio-onboarding.db.test.ts`,
`tests/db/invitation-reconciliation.db.test.ts` (A–N + direct-accept-denial,
new-user-consent-provenance, inactive-reactivation, **Defect-5 shared-email
conflict**), `tests/db/welcome-email-claim.db.test.ts` (attempt-id CAS,
stale-cannot-overwrite), `tests/db/new-studio-wizard.db.test.ts`,
`tests/db/invite-only-posture.db.test.ts`, `e2e/onboarding.spec.ts`,
`e2e/invitation-reconciliation.spec.ts` (incl. Defect-5 accept-path conflict),
`e2e/welcome-email-admin.spec.ts` (admin resend contracts),
`e2e/invite-only.spec.ts` (login consent-copy contract),
`tests/db/welcome-email-delivery.db.test.ts` (delayed-provider concurrency →
one delivery), `tests/lib/onboarding/*` (incl. `completion-error-bounded.test.ts`),
`tests/app/dashboard/onboarding-completion-revalidation.test.ts`,
`tests/app/admin/welcome-resend-audit-outcome.test.ts`,
`tests/lib/email/welcome-email.test.ts`,
`tests/lib/email/deliver-welcome-email.test.ts`,
`tests/lib/email/fake-resend-mode.test.ts`,
`tests/app/auth/login-invite-only.test.ts`, `tests/migrations/0140-*`,
`tests/migrations/0141-*`,
`tests/app/dashboard/onboarding-flag-off-contract.test.ts`.
