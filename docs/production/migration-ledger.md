# Hone — Migration Ledger

**Canonical migration ledger.** Regenerate the "applied" column from
`supabase migration list --linked`; regenerate the max from
`ls supabase/migrations/ | tail -1`. Verify filenames directly against
`supabase/migrations` — never reconstruct a migration number or purpose from memory.

Related: [current-state.md](./current-state.md) ·
[capability-register.md](./capability-register.md) ·
[known-limitations.md](./known-limitations.md) ·
[release-changelog.md](./release-changelog.md) ·
[../runbooks/migration-first-process.md](../runbooks/migration-first-process.md) ·
per-rollout closeouts: [0155](../runbooks/0155-probe-inventory-linkage-rollout.md) ·
[0156](../runbooks/0156-conditional-numbing-notes-rollout.md) ·
[0157](../runbooks/0157-whole-session-copy-rollout.md)


## Current state (2027-01-02, after the #2807 applies)

The January 2 production read-back recorded 404 applied versions through `0753`. Repository and hosted maxima are at parity at `0753`. Five repository migrations below the maximum are still pending. The claimed numbers `0670` through `0709`, `0711` through `0727`, `0729`, `0732` through `0742`, `0751` and `0752` stay reserved and unhosted. A matching maximum does not imply matching schemas. The 24-hour read for this batch is due after 2027-01-03T17:17Z and needs separate evidence.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0753**, declared in `docs/production/migration-state.json` after the #2807 applies. |
| **Repo migration max** | **0753** (`0753_practitioner_own_hours.sql`), derived from the source files on this tree. <!-- ledger-derived --> |
| **Remote-only migrations** | See `hosted_without_repo_file` in the canonical record for `0287`, `0302` and `0303`. |
| **Pending migrations** | `0319`, `0375`, `0384`, `0443` and `0453`. Each requires its own approved out-of-order package. `0384` is superseded by `0743` and refuses to run now that `0743` is applied. The ten files of #2807 were applied on 2027-01-02 (see *The #2807 applies*). Do not apply them again. |
| **Next free number** | Next free number is **0754** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by reservation, not by this file. <!-- ledger-derived --> |
| **Project ref** | Canonical Hone production project. |

### The #2807 applies

On 2027-01-02 the owner applied the ten files of [#2807](https://github.com/SaiSamyukthVemuri/Hone/pull/2807) with one sealed command, from an isolated bundle that held exactly the 394 hosted versions plus these ten. Each ran as its own stage and returned APPLIED+VERIFIED with matching history and catalog pins.

| Fact | Value |
|---|---|
| Approved head | `3a0ca0e8ba6d56c6798b1abb816754741054b018` |
| Batch seal | `17027bd772c28d66aa608c3cce875b5a56504a61dd9b70c43c4b1944985de69e` |
| Signed read | 2027-01-02T17:16:55Z |
| History | 394 -> 404 rows, maximum 0731 -> 0753, version-list md5 `65a471aa1d536e01f02402a47b65b824` |
| Separate read-only check | 404 rows, maximum 0753, all ten present |
| Merge after it | #2807 at 2027-01-02T18:08:18Z, `7d19eb4f2a1a6361fc0b955104ae34b3cc6a9c6c` |
| Deployment | `dpl_G5rMLtfDVhRCjHwBG5ZtK5eQtCox`, READY |

| Order | Migration | Rows after it | Maximum | Reconciled (client-side UTC) | SHA-256 of the file |
|---|---|---|---|---|---|
| 1 | `0728_staff_only_services.sql` | 395 | `0731` | 16:10:57 | `9f9d5c5390c5c0089c9873dcca703ac4ebe920a610132df8ac97d3f6696cb215` |
| 2 | `0743_recurring_break_extension_and_closures.sql` | 396 | `0743` | 16:12:26 | `228a327641b9fd5eb86bf4b9d83c256ce0c5b73e357ae10becfaf3051b51328f` |
| 3 | `0744_undo_recorded_payment.sql` | 397 | `0744` | 16:27:42 | `9b63522f25dc5b3e4df03e911c49cce7de6ce9a80755d87665f50e795a0232a8` |
| 4 | `0745_edit_appointment.sql` | 398 | `0745` | 16:29:12 | `1f8c404b91d60a6f1c114c2a77c209b4526a1bb84e4037640a229bad148bc29d` |
| 5 | `0746_owner_studio_country_currency.sql` | 399 | `0746` | 16:30:42 | `f247e8bcb6399b38aa3423cd55c2ecc7554d620ea7d8c361c4f15bc6d2f61d0a` |
| 6 | `0747_clinical_correction_history.sql` | 400 | `0747` | 17:07:56 | `1ed5ee9135424282182e1b427da69ff88ff3ff732624a71e83e5f80af4be5506` |
| 7 | `0748_payment_receipts.sql` | 401 | `0748` | 17:09:25 | `2c6446a40565eeb209307024b029e896421559fa07a648ca3bc6dff79994ee71` |
| 8 | `0749_undo_outcome_fee_guard.sql` | 402 | `0749` | 17:10:56 | `719984a8b1e1c50986bb4b8e9cace18cf13ef164412f49d2d92eeae868f39d9f` |
| 9 | `0750_waitlist_declined_at_write_once.sql` | 403 | `0750` | 17:12:26 | `39037449c95b9809099eb07eaddab68d3f7bfb97e6331e237bab3a96ffe51ec8` |
| 10 | `0753_practitioner_own_hours.sql` | 404 | `0753` | 17:16:54 | `d6a196ff24c8143a886ddc7c462031334aa416688dbfcc0679d7810418663591` |

**What changed:** production can now keep services only staff can book (`0728`), recurring breaks that continue past booked days (`0743`), an owner's undo of a payment recorded by mistake (`0744`, `0749`), edits to an upcoming visit in place (`0745`), the studio's country and currency set by its owner (`0746`), a history of chart corrections (`0747`), numbered payment receipts (`0748`), a decline time that cannot change (`0750`) and a practitioner's own hours (`0753`).

## Previous state (2027-01-01, after the text-consent applies)

The January 1 production read-back recorded 394 applied versions through `0731`. Repository and hosted maxima are at parity at `0731`. Five repository migrations below the maximum are still pending. The claimed numbers `0670` through `0709` and `0711` through `0729` stay reserved and unhosted. A matching maximum does not imply matching schemas. The 24-hour read for this batch is due after 2027-01-02T15:02Z and needs separate evidence.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0731**, declared in `docs/production/migration-state.json` after the text-consent applies. |
| **Repo migration max** | **0731** (`0731_personal_sms_renewal.sql`), derived from the source files on this tree. <!-- ledger-derived --> |
| **Remote-only migrations** | See `hosted_without_repo_file` in the canonical record for `0287`, `0302` and `0303`. |
| **Pending migrations** | `0319`, `0375`, `0384`, `0443` and `0453`. Each requires its own approved out-of-order package. The eleven text-consent files were applied on 2027-01-01 (see *The text-consent applies*). Do not apply them again. |
| **Next free number** | Next free number is **0732** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by reservation, not by this file. <!-- ledger-derived --> |
| **Project ref** | Canonical Hone production project. |

### The text-consent applies

On 2027-01-01 the owner applied the eleven files of [#2776](https://github.com/SaiSamyukthVemuri/Hone/pull/2776) with one sealed command, from an isolated bundle that held exactly the 383 hosted versions plus these eleven. Each ran as its own stage and returned APPLIED+VERIFIED with matching history and catalog pins.

| Fact | Value |
|---|---|
| Approved head | `a9636c2b7173e5e2670289bee1937f47b8de4c7e` |
| Batch seal | `a24b83ebb3876fc2ddd40a6b15ea62c0701f475252f5bcfe86eb218187008ae2` |
| Signed read | 2027-01-01T15:01:46Z |
| History | 383 -> 394 rows, maximum 0710 -> 0731, version-list md5 `e1e28dec3ec8ac5b16fc22d32f300af4` |
| Separate read-only check | 394 rows, maximum 0731, all eleven present |
| Merge after it | #2776 at 2027-01-01T15:04:30Z, `ad6264e7830384709f4e2ae20726f60f920218d2` |
| Deployment | `dpl_492mkJdBhwKvSivgyYXxEjCFwJg8`, READY |

| Order | Migration | Rows after it | Maximum | Reconciled (client-side UTC) | SHA-256 of the file |
|---|---|---|---|---|---|
| 1 | `0409_sms_consent_ledger.sql` | 384 | `0710` | 14:27:54 | `7c4660b79f2475ceb28f7b0836d7e9bc4b0bd9f362860a5bb297545cec6c029c` |
| 2 | `0410_sms_stop_start_ledger.sql` | 385 | `0710` | 14:29:36 | `6aa19c6096ecd3c801da158d6e0fcd6d6c1738f1cdb78696d937867fac87b365` |
| 3 | `0423_studio_sms_sender_for_send.sql` | 386 | `0710` | 14:48:42 | `385c55bfcea4ea1468bcc8d175d77d44d32a9c6f5ce155210a8d6db192b9ea94` |
| 4 | `0426_sms_consent_renewal.sql` | 387 | `0710` | 14:50:16 | `0209bf15da82303b5ab86a21df5e5dec4dae9657f619fbb617e04cc0663aff32` |
| 5 | `0427_studio_sms_pause_and_shared_sender_stops.sql` | 388 | `0710` | 14:52:03 | `f86410a5366fee9a3e04fdfe50846d0e2c1f7f24ef8a9d33febc344766e3a3c5` |
| 6 | `0428_waitlist_sms_reconsent.sql` | 389 | `0710` | 14:53:39 | `b4e372c6c0cac1f502c1ccfbc7214e13d5c3c8af811d50e341c7015d4a4fb40b` |
| 7 | `0449_sms_destination_blocks.sql` | 390 | `0710` | 14:55:14 | `750f28bc15fcb0f7bc079fe123d937c08e7e81cadf2e90f3bf6fa8c3f01f58ef` |
| 8 | `0458_studio_sms_toll_free_approval.sql` | 391 | `0710` | 14:56:48 | `8c8502023b2b23736bcf7552bd2f0130634a39022ab851583e709e5f39ce1e82` |
| 9 | `0650_studio_sms_sender_account.sql` | 392 | `0710` | 14:58:34 | `766d5852e7ffef0ba00990b6f71a238de3c393d8529cf3dfa76e9c5d1a193b19` |
| 10 | `0730_sms_stop_copy_origin.sql` | 393 | `0730` | 15:00:10 | `52c27e65e6244df4ddec49542704837a90fae68a61dacbb24b4296073a3a41a8` |
| 11 | `0731_personal_sms_renewal.sql` | 394 | `0731` | 15:01:44 | `bbb118afa252568d360df4e2c9002372fb7cf5b723d285b544343b841d735700` |

**What changed:** production now has the private records of text agreements and STOP messages, and the commands that let a client renew an agreement. The apply sent no text, turned on no studio and changed no appointment text. Two things changed in the running application: an invitation text to a waitlist client whose permission the studio recorded goes by email instead (`0410`), and setting up a new texting number is refused until the studio has its own provider account (`0650`).

**Before the next texting release:** `0410` copied the existing STOPs once. A STOP taken after the apply is only on the client or waitlist row until that release, so the copy must be repeated first, with its own approval ([runbook](../runbooks/sms-p0-activation.md), section 1d).

**Going back:** plan as if it is not available. One ordinary edit of a phone or email on a client who once agreed to texts makes the `0731` rollback refuse. The way out is `scripts/ops/sms-renewal-trigger-remove.sql`, with its own approval.

## Previous state (2026-12-28, after #2430)

The December 28 production read-back recorded 383 applied versions through `0710`. Version `0319` is pending along with four other repository migrations below the maximum. All 40 claimed numbers from `0670` through `0709` stay reserved and unhosted. A matching maximum does not imply matching schemas. The 24-hour follow-up for this four-stage batch needs separate evidence.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0710**, declared in `docs/production/migration-state.json` after the notification and waitlist changes. |
| **Repo migration max** | **0710** (`0710_notification_text_is_fixed.sql`), derived from the source files on this tree. <!-- ledger-derived --> |
| **Remote-only migrations** | See `hosted_without_repo_file` in the canonical record for `0287`, `0302` and `0303`. |
| **Pending migrations** | `0319`, `0375`, `0384`, `0443` and `0453`. Each requires its own approved out-of-order package. |
| **Next free number** | Next free number is **0711** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by reservation, not by this file. <!-- ledger-derived --> |
| **Project ref** | Canonical Hone production project. |

### December 28 notification and waitlist read-back

The owner ran one sealed batch for [#2430](https://github.com/SaiSamyukthVemuri/Hone/pull/2430). Each stage returned APPLIED+VERIFIED with matching history and catalog pins. The order follows the execution receipt.

| Order | Version | Scope | History rows | Maximum |
|---|---|---|---|---|
| 1 | `0451` | Operator alerts | 380 | `0669` |
| 2 | `0568` | Owner-only notifications | 381 | `0669` |
| 3 | `0710` | Notification update scope | 382 | `0710` |
| 4 | `0367` | Owner waitlist booking counts | 383 | `0710` |

The last stage was `0367`. Its sealed read-back ran from 2026-12-28T20:34:22Z through 20:34:27Z and confirmed the expected version set, one `0367`, the catalog, permissions and existing tax protections. The runner reconciled the marker at 20:34:28Z. All times are client-side UTC. The separate configuration check passed for operator alerts, owner notifications, read status updates, bell access and waitlist counts. The earlier `0596` 24-hour read passed on December 28 at 20:09:30–20:09:32Z and covers the previous batch only. It cannot establish the follow-up for `0367`. Do not reapply any of these stages.

## Previous state (2026-12-27, after the paid sign-up applies)

> **CURRENT RELATIONSHIP** The repository is ahead of the hosted maximum: `0710` is pending. The pending row below lists it and the files below the maximum that production does not have. The 24-hour read after the applies of 2026-12-27 is still open. The unhosted numbers below the maximum are declared in `hosted_out_of_order`. Above `0454` these stay unhosted: `0455` to `0459`, `0462` to `0465`, `0467`, `0473`, `0474`, `0476`, `0478` to `0480`, `0482` to `0489`, `0491` to `0494`, `0496`, `0497`, `0500` to `0504`, `0506`, `0507`, `0509`, `0510`, `0512` to `0515`, `0517`, `0519` to `0525`, `0527` to `0534`, `0537` to `0546`, `0548` to `0557`, `0559` to `0568`, `0576` to `0594`, `0608` to `0651`, `0653`, `0655`, `0657`, `0659` to `0665`, `0667`. Any later application below the maximum requires its own approved out-of-order package.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0669**, as declared in `docs/production/migration-state.json`. See *The paid sign-up applies* below. |
| **Repo migration max** | **0710** (`0710_notification_text_is_fixed.sql`), derived from the source files on this tree. <!-- ledger-derived --> |
| **Remote-only migrations** | See `hosted_without_repo_file` in the canonical migration state for their apply records. |
| **Pending migrations** | Files in this tree and NOT applied: `0710` above the hosted maximum, and below it `0367`, `0568`, `0319`, `0375`, `0384`, `0443`, `0451` and `0453`; each apply below the maximum needs `--include-all`. `0367` (`0367_waitlist_invitation_booking_counts.sql`, the owner's counts of waitlist invitations that became a booking; read only) is NOT applied. It needs `--include-all`, and it is applied before its pull request merges. `0568` (`0568_owner_only_notifications.sql`, aligns the read and mark-read policies of owner notices with the bell, HON-33) and `0710` (`0710_notification_text_is_fixed.sql`, limits direct rights on the notification table to what the application uses) are NOT applied. They go together with `0451`, before the first new studio is invited; `0451` and `0568` need `--include-all`, and no application change waits for them. `0411`, `0490`, `0511` and `0516` were applied on 2026-12-25 (see *The charting applies of 25 December*), and `0596` to `0607`, `0652`, `0654`, `0656`, `0658`, `0666`, `0668` and `0669` on 2026-12-27 (see *The paid sign-up applies*). They are no longer pending. Do not apply them again. The Charting (0518, 0547, 0558, 0573), Books (0569, 0570) and Portal (0466, 0468, 0469, 0470, 0471, 0472, 0495, 0571, 0572) files were applied on 2026-12-21, and 0508 and 0574 on 2026-12-22 (see *The Charting, Books and Portal applies*). 0447, 0481, 0475, 0505, 0526, 0535, 0536 and 0595 were applied on 2026-12-23 (see *The paid subscription applies*), and 0575 on 2026-12-24 (see *The 0575 apply*). They are no longer pending. Do not apply them again. 0574 gives new studios the Portal V6 default and preserves an explicit false. Existing eligible studios require a separate guarded rollout. Keep 0467 and mandatory-card activation separate. The reservation markers `0500` to `0594` are removed because those numbers now sit below the hosted maximum; they stay claimed, and those not applied since are declared unhosted in the `0505` to `0595` rows of `hosted_out_of_order`. The same was done on 2026-12-27 with the markers `0608` to `0651`, `0653`, `0655`, `0657`, `0659` to `0665` and `0667`: they stay claimed and are declared unhosted in the `0652` to `0669` rows. `0442`, `0446`, `0460`, `0461`, `0498` and `0499` were applied on 2026-12-16 (see *The 2026-12-16 tax applies*) and are no longer pending. The reservation markers `0478` to `0497` are removed because those numbers now sit below the hosted maximum; all of them except `0495`, which is now applied, are declared unhosted in the `0498` and `0499` rows of `hosted_out_of_order`. `0492`'s claim was renumbered to `0501` on #2274. **`0319`** (`0319_waitlist_times_unsuitable.sql`, sealed, NOT applied) and **`0375`** (`0375_client_identification_photo_store.sql`, HELD, prepare-only, NOT applied). `0443` (`0443_payment_refund_failure_reviews.sql`, an owner marks a failed refund reviewed) has its file in this tree and is NOT applied; it sits below the hosted maximum, so its apply needs `--include-all`. `0442` (`0442_studio_named_taxes.sql`) and `0446` (`0446_sale_tax.sql`) are applied (see *The 2026-12-16 tax applies*). `0438` (`0438_charge_attempt_status_transitions.sql`, a charge attempt's status only moves forward, HON-167) and `0437`, `0444` and `0445` (their files came to this tree with #1878) were applied in the Stripe batch on 2026-12-13 (see *The Stripe batch PKG-STRIPE*) and are no longer pending; `0437`, `0444` and `0445` have their own rows in `hosted_out_of_order`. `0451` (`0451_ops_alerts_operator_only.sql`, ops alerts readable by Hone operators only, HON-126; first built as the never-applied `0397` of #1853) has its file in this tree and is NOT applied; `0448` to `0450` are claimed numbers with no file in this tree (`0448` for #2184, `0449` for #2187 and `0450` for #2192), declared unhosted below the hosted maximum in the `0454` row of `hosted_out_of_order`; their reservation markers are removed. `0453` (`0453_refund_review_per_failure.sql`, a refund review mark counts for one failure only, HON-199) has its file in this tree and is NOT applied; `0452` is a claimed number with no file in this tree (for #2200), declared unhosted below the hosted maximum in the `0454` row of `hosted_out_of_order`; its reservation marker is removed. `0451` and `0453` sit below the hosted maximum, so their applies need `--include-all`. `0454` (`0454_export_client_intake_forms.sql`, the studio export audit command's file map gains `client_intake_forms.csv`, HON-224) was applied alone on 2026-12-11 (see *The 0454 apply*) and is no longer pending. `0433` (`0433_signup_invite_only_hook.sql`), `0435` (`0435_machine_switches.sql`), `0436` (`0436_studio_identity_guard.sql`), `0440` (`0440_consent_signatures_immutable.sql`) and `0441` (`0441_team_invitations_final.sql`) were applied in batch 2 on 2026-12-10 (see *The 0433 apply* to *The 0435 apply*) and are no longer pending. `0434` and `0439` have no file in this tree and are declared unhosted below the hosted maximum. They are still held by open PRs: `0434` by #2089 and `0439` by #2120. Their files sit below the hosted maximum, so either that ships needs an out-of-order (`--include-all`) apply. `0437` was applied in the Stripe batch on 2026-12-13 (see *The 0437 apply*); its file came to this tree with #1878. `0412`, `0414`, `0415`, `0417` to `0422`, `0425` and `0431` have no file in this tree and are declared unhosted below the hosted maximum. `0416` (`0416_public_practitioner_choice.sql`) and `0432` (`0432_studio_taxes.sql`, the studio taxes foundation) were applied in batch 1 on 2026-12-09 (see *The 0416 apply* and *The 0432 apply*) and are no longer pending. `0365` to `0373` are claimed numbers with no file in this tree and no marker (declared unhosted below the hosted maximum). `0298`, `0313`, `0323`, `0324`, `0325`, `0326`, `0310`, `0327`, `0338`, `0339`, `0340`, `0341`, `0350`, `0351`, `0352`, `0353`, `0354`, `0357`, `0363`, `0364`, `0376`, `0377`, `0378`, `0379`, `0380`, `0381`, `0382`, `0385`, `0386`, `0374` (below the maximum) and `0362` (below the maximum) were applied (the four receptionist migrations `0376` to `0379` of #1764: see *The 0376 apply* to *The 0379 apply*; `0381`: see *The 0381 apply*; `0380` and `0382`: see *The 0380 and 0382 apply*; `0385`: see *The 0385 apply*; and `0386`: see *The 0386 apply*) to production (see the apply entries below and the `hosted_note` in `migration-state.json`), and are no longer pending. `0358` to `0361` are reserved numbers with no file in this tree; the file of the applied `0362` is also not on this tree yet. The files for `0351` to `0354`, `0357` and `0363` are all on this tree. `0393` (`0393_visit_payment_ledger.sql`, the visit payment ledger tables) is applied, out of order below the maximum (see *The 0393 apply*). `0394` (`0394_visit_payment_commands.sql`, the split-payment and partial-refund commands) is applied too, out of order below the maximum (see *The 0394 apply*). |
| **Next free number** | Next free number is **0711** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by reservation, not by this file. <!-- ledger-derived --> |
| **Project ref** | Canonical Hone production project. |


### The paid sign-up applies

On 2026-12-27 the owner applied nineteen files with two sealed commands. The first applied eighteen files in number order, each as its own stage, and moved the maximum from 0595 to 0669. The second applied `0596_policy_version_publish_day.sql` alone; it sits below the new maximum, so it was an out-of-order apply.

| Fact | First command | Second command |
|---|---|---|
| Approved head | `34083dabafb021ffd7cb2961d2fe69bfa25d0ab0` (#2482) | `f866c834d998d0d8c59254f53e192b6737bb59ac` (#2483) |
| Batch seal | `5f030424e7ba2e8898796896553ae0a9193b9319fcfeeed414f5f92bc7519c65` | `63f0c529e140a7055bd0cdf530c1f79a196d9e444dae61e98194b383ccdb3e58` |
| Signed result | 2026-12-27T19:03:24Z | 2026-12-27T19:53:18Z |
| Separate read-only check | 19:11Z: 378 rows, maximum 0669, no 0596 | 19:56Z: 379 rows, 0596 exactly once, version-list md5 `465849ef634eb8745ba5826ac12d5a2e` |
| Merge after it | #2482 at 19:42:04Z, `6f53afa5542e4fd7d868ef8bda9df7db982374aa` | #2483 at 20:18:19Z, `85322b629bac46085fd9c15aa5877a25ca91c245` |
| Deployment | `dpl_FGxYjMgo1VvJgcfa5ACvq9cnQCP8`, READY | `dpl_ReoU6EscaHBDCuMhYsZq9eVnkyE8`, READY |

| Order | Migration | Rows after it (from the package) | Stage seal | SHA-256 of the file |
|---|---|---|---|---|
| 1 | `0597_platform_fee.sql` | 361 | `8e1a2833223c8ebdefbb848c0a5f955fca1b20d7273870d73d8cf35d03d4c548` | `5aa5dc3fea7979cbeb0341ff32a9a36c3486c773e404fc9ec0d50a004c2aa9f9` |
| 2 | `0598_books_stripe_fees.sql` | 362 | `ccbd89cefa0d61d75f33a5f54e69d4183cd6354d6fd4658bc74d351bf4114820` | `79e0d25254830b5c65aa631fa30b6e30847b610357634cffcc8b23b12ef44380` |
| 3 | `0599_studio_agreements.sql` | 363 | `d73deeba80a5b5becc5ede1368c221656914d4a5b6a93c5b5930c55646f7217c` | `61966344b9df47dd27fc7247ebbdc45c49e8f1d91a4c20b37f61a9fef0864b27` |
| 4 | `0600_studio_agreement_rules.sql` | 364 | `9fcf99b497252ceaeb09f18530f020c646a8da9d3c798dddaf19eb333a666ca6` | `74d3725837067902153282ae51372b8a12f50de4d6e1a9d297f7e3963c3794f5` |
| 5 | `0601_plan_for_an_existing_studio.sql` | 365 | `5d7496eebf4ac95131a56be36c621d365aa28df7a89290a57b87413308a317a7` | `fcaa05f29b500f58c4dc712ea892bc22f586ccef7d2306a19f7861320de73800` |
| 6 | `0602_subscription_tax_and_consent.sql` | 366 | `5683ab5c8e3ce93e690275f3b21bd511cc74f1c4a89c2d1cab65bfd3e699d0c8` | `c757bc6e8a363eb0d37ee5e426687b37c9e811204a29b125077448e94da48634` |
| 7 | `0603_late_payment_agreement.sql` | 367 | `00ab3e5769d0e30dd5b800676481f31ccdb86a4a5c13c5b64e43ebe588bd6874` | `fe4b3e2f4ca8ab15c7df9f3913333d263771ccbd786f8485dcb2a03b924bcaf2` |
| 8 | `0604_tax_start_names_its_taxes.sql` | 368 | `dd6ab6925c1aed75ad2e26a14c32253d5e28faf6220f5d70d5875ff6c1920718` | `b957c9d38c344053ec847147f762fc2a5860e0db621680c00cc371b72c25f9d2` |
| 9 | `0605_admin_console_reads.sql` | 369 | `d26d8aa827466c89e87b08c1a18d25f852cb4e89abbac47b5ac7ee5e61051c2c` | `2cbf4860a739277b80ca823270f71dfc5de9127153bc16326cb06c435d73b408` |
| 10 | `0606_support_access.sql` | 370 | `8a93d09d3a99c2d9a25da0f06196e82418b26dbcc329296c6da7935a4539aa36` | `70b105b0964aac06b6e38915fc9cc635eaf0eccb07ea18a63b9b050751c15d10` |
| 11 | `0607_terms_notice.sql` | 371 | `5b83c336a4167ff4db402a6f726e25f129ed287c0893f92130cd104628ea0e5e` | `4dced4b7a57571c7636a89faecb2b5c6402551fcf7885ddceb5022f228a34bd1` |
| 12 | `0652_billing_emails_at_once.sql` | 372 | `2a8cadb0bb9140cb256acc3b22fae5533f621ee0451d1cb460f2eed870dddfc2` | `8ba8b84c8d4a1509779f6838f50e0632461cad4a6aa5ccc354913dbddce3f633` |
| 13 | `0654_signup_alert_claim_limit.sql` | 373 | `e8c1546ccd96c017304794c6d1489c773defba9aa91a709d781c1cae2ced6ed5` | `b32bc6b82bfb2f23efe41607b22a1e237151929b396d5d9228dee28f4257bb6a` |
| 14 | `0656_price_change_notice.sql` | 374 | `00e7226d716a9b1fc4774db9c1938921caee39988f19757310f3c0208089c399` | `15722a2473e8e88dd053b8f56e5f46f7e1a57fc9aa20b094b654611e3ad6e289` |
| 15 | `0658_front_desk_at_payment.sql` | 375 | `a43e8bc2774469450db5e6b0cd6b3540606c1f5d05c5774fb8a45762d9dcf478` | `61ee600ee7bcf4c1379956a247387abac7e8b848f9282706b43529cb9140dfdd` |
| 16 | `0666_platform_fee_self_service.sql` | 376 | `8a4633e266d68ef4bb7438d9237ee798603b6d7a2c0e0966460a898e520fb08d` | `c8c61c2f31d5c937fd3110cc0328536f1b5ab75a786d021829fd5264361b7141` |
| 17 | `0668_terms_notice_team.sql` | 377 | `428f400593ffc235762bcaaa6158bc30d19d8ae24abfcaa41a03638d8cf31e32` | `3e2ac7ce8d5fffeb26ea36e81f6938da2f20f1a7b66f231ee8eca972b8c46622` |
| 18 | `0669_platform_fee_notice.sql` | 378 | `b4b8408e06191059447d68f1098313fac3b55d8da8a60f7bac3e415ede9a3184` | `9c65ba0ce005c3617c939e1091a2b5bab7e5f1dc940853db1ff873fb59886753` |
| 19 | `0596_policy_version_publish_day.sql` | 379 | `63f0c529e140a7055bd0cdf530c1f79a196d9e444dae61e98194b383ccdb3e58` | `955d015cc0bf2c884a4c825266cc8dbf6da4191c4618d3c588177ba0c2c2ebcc` |

**After both:** no studio has an agreement from these files, no complimentary access was ended and no sign-up purchase was started. Paid sign-up and live subscription billing stay off.

**Still open:** the 24-hour read after this release. **Not known here:** the time of each single stage, and the catalog and permission values the commands read. No server apply time was captured.

The hosted list derived from `migration-state.json` has 379 versions and the md5 read from production. Each file in this tree has the SHA-256 of the sealed one. Source: the signed results, the read-only checks and the sealed packages.

### The charting applies of 25 December

On 2026-12-25 the owner applied four files, each as its own stage, below the maximum 0595 (approved head `f9f3e2d5a9ac79044a5c51cdb9c18c309f3c8608`, #2479; batch seal `cc5cbf10f0dcb4d041a15d283e6c3f46c38ab644bff454d76c11ce6cc53f4e2a`). Every stage ended with OVERALL PASS. Production went from 356 to 360 rows, maximum 0595 unchanged.

| Order | Migration | Pushed | Read back | Rows | Stage seal | SHA-256 of the file |
|---|---|---|---|---|---|---|
| 1 | `0411_retire_multiplex_legacy_area.sql` | 20:48:54Z | 20:49:01Z | 357 | `9b6670d8ac43593cffc0a239bf46184d3446bab3e405af95750c421116c93c86` | `f09e5b00299e94c8c83447f09d8a17a619f56c914b0c2829cf3a22a9e8ec7a6d` |
| 2 | `0490_treatment_photo_details.sql` | 20:50:25Z | 20:50:32Z | 358 | `7e97bbbfe5119b2acf5cd86bf0ac6bc90dc8039fda261764865767c9c8790bc0` | `40355866a3f682920ea810af5b1d6a43696feebf98b1b8495b45335aa8a35cd3` |
| 3 | `0511_aftercare_per_service_and_visit.sql` | 20:52:09Z | 20:52:17Z | 359 | `ca3c9cb76ae19e3758e7ec1ada9e0a502c8e7d4889c52b2cc13b2e1867b8a1b2` | `c228713482fd6be6857ff2dbf1e00dd00de3608de494385c9089586876f1cfdb` |
| 4 | `0516_link_chart_to_appointment.sql` | 20:53:49Z | 20:53:56Z | 360 | `395d8a2ae6a164020530073d4100777e162b84dd37942b801193963f553cef9e` | `a984c0e54fdbf59c25f5c43041c43ff3f459101f93a6d1dc61cfb04b1dd70842` |

The times are the runner's own. No server apply time was captured. The version-list md5 after the last file is `3f8927742f9c2296f9962f34c79d68e8`.

**The application after it:** #2479 was merged at 2026-12-26T02:57:32Z as `fdeab5ae99263dbce86306ab1ed06bf57c137180`.

**The 24-hour read** of 2026-12-27T14:55Z passed: 360 rows, maximum 0595, the same md5, and the permissions as expected. Source: the owner's apply result and the 24-hour read.

### The 0575 apply

On 2026-12-24 the owner applied `0575_studio_general_availability.sql` alone, with one sealed command. It opens tax settings, Machines and xCell charting to every studio. It sits below the maximum `0595`, so it was an out-of-order apply.

| Fact | Value |
|---|---|
| Approved head | `98a5585b01ed9413d0b9d58c24efbaa50d8a391e` (#2416) |
| Stage seal | `91bd7abed3cffbbcc48609a393386d8e71083ea2c284fcf3929d99302e41c1d2` |
| SHA-256 of the file | `42b7dcdcb711fdec617692c4f0fde3444de1396f6d5d21a4d7b1cafc2efbba1c`, the same as the file in this tree |
| Applied | 2026-12-24T20:22:05Z, from its own receipts in `admin_action_events` |
| Read back | 2026-12-24T20:22:12Z, OVERALL PASS |
| History | 355 -> 356 rows, maximum 0595 unchanged, 0575 exactly once |

**What changed:** `machine_switches` and `charting_new_view_xcell` went from pilot to all. `studio_taxes` was already all. There are three audit events, one for each, and the constraint that held Machines to a pilot is gone. No studio has a tax settings row, and none collects tax.

**The application after it:** #2416 was merged at 2026-12-24T20:29:19Z as `533888256d74883ac0ba8455822bada9a54b57f6`; its deployment `dpl_HXba49cbVF6iYR6DQ2zSrT38Qg6k` is READY. The checks after it: 12 public pages answer correctly, 10 of 10 studios have the three features, and a hash taken before and after shows charts and settings unchanged.

At that time the hosted list derived from `migration-state.json` had 356 versions and md5 `be6dbb92e232941e56ed630d5f0eba3e`, the value the sealed package expects after the apply. Source: the owner's apply result, the read-back and the release checks.

### The paid subscription applies

On 2026-12-23 the owner applied eight migrations, each as its own stage, in the order below (batch seal `11fa7482e25537eca257044fdd04ca985c85f0168e56931caf1599bef565b308`, batch summary stamp 20261223T181940Z). They were finished at about 18:19Z. #1878, which carries the files, was merged after that, at 18:51:59Z.

**Read back twice:** 355 rows, maximum 0595, version-list md5 `89a36c05035aca7aed22e7bb8b17b2da`. That is the end state in the sealed package.

**Not known here:** the time of each single stage, the times of the two reads, and the catalog and permission values they returned. No server apply time was captured.

| Order | Migration | Rows after it (from the package) | Stage seal | SHA-256 of the file |
|---|---|---|---|---|
| 1 | `0447_pending_invitations_per_studio_expiry.sql` | 348 | `fd6e65d2f4216102ccf660be39ff35544484363a39d8bc7523e1880048231525` | `f4574da4bf6d95667e5c16bd7966144391510a5b936a937d27565cc579f618f6` |
| 2 | `0481_paid_signup_expired_operator_invitations.sql` | 349 | `f77bd20a3a72b8c283ba3e33ae1006a3d561af2db44fa09e8710a5cede50e6b6` | `6c4ab5550ce8bc95cba10f42e6112bdf7dba5dd2fb11381a42314fdf107c2371` |
| 3 | `0475_welcome_email_queue_backoff.sql` | 350 | `71ac4525a1d16681b9ecf4f449a5427f41fa83f257de27d40bf340d6f800bf96` | `b901abe5b038e184ab6dfbf47d7eb1c4b68e18b4beca9cc8533887f706c27997` |
| 4 | `0505_stripe_payment_cancel_notice.sql` | 351 | `4fece6d7e7cbd1db81494e3823d0639cb4afadd77b12d5dbf9ebd4da463d2e1e` | `a33a1426f0d7487294701f8d8fb4c6004bf11ad46b72ca486a1bc72d9138bd53` |
| 5 | `0526_voided_renewal_invoices.sql` | 352 | `b89730f7ed41c7140a5ce8d8395deaf030eac12426a5c35f3741be5f41c446fd` | `38a6d8488209d2ef4e57d84125d522f39d19659806c81dda337f0d32e0fb3948` |
| 6 | `0535_invitation_link_verified_ownership.sql` | 353 | `d38e7b5425d6710b00496f6e282910f6eb0937b013e855c2cf2ec03c80a40aab` | `9b0d87268f277611512e310303f931821911194e80b1581451cb045d8eae3e1d` |
| 7 | `0536_paid_signup_verified_ownership.sql` | 354 | `80be7ec8389df9ace8092eafd74f448f9a53c533bb74f902d4ccff0487eddc87` | `0d418fdc049ad974141e09a95ffe3a36dae3327baa6bdef70826be098786e9e1` |
| 8 | `0595_cancel_schedule_binding_lock.sql` | 355 | `de5dfde47814b6817707e11a6b539e3a44f1bf42618a7ebefbc0b67530d9568b` | `88cee77446eef65be0bd7b83dce4fc49cf5f2ddd1576ad21b9f31423e8f21ada` |

Before the first stage production had 347 rows with 0574 as the newest. The first seven sit below 0574. Each file in this tree has the SHA-256 of the sealed one. `0447` is written so that it ends no invitation: every pending one gets 14 days from the apply.

After it, these files were still NOT applied: `0319`, `0375`, `0384`, `0443`, `0451` and `0453`. At that time the hosted list derived from `migration-state.json` had the same 355 versions and the same md5 as production. Source: the owner's apply result and the sealed package.

### The Charting, Books and Portal applies

On 2026-12-21 and 2026-12-22 the owner applied seventeen migrations through the sealed Mac runner, each as its own stage. Every stage reported APPLIED+VERIFIED and was reconciled. No server apply time was captured. The times below are the runner's or the reader's own.

| Apply | Migrations | Verified end state | Reads (UTC) |
|---|---|---|---|
| Batch, run stamp 20261221T021706Z, seal `55500fd6efcf5b182a89874c992109e6180f00539c24a4818c2acf222b4db1d9` | The fifteen files below, in that order | 330 -> 345 rows, maximum 0573, version-list md5 `f6fe6c6de8b8c5af3af7b38b4df88a9c`, catalog 5976, permissions 1741 | Independent read 2026-12-21T02:56:16Z. 24-hour read of all fifteen stages PASS 2026-12-22T10:14:19Z-10:14:22Z. |
| Run stamp 20261222T103423Z, seal `092353d103460062c02ab37664621120ea1c077d86d5b572936b3e3093548b24` | `0508_booking_policy_acceptances.sql`, below the maximum | 346 rows, maximum 0573, version-list md5 `9ee6d69f3c750af059bca23030dad2bd`, catalog 6007 | Read-back PASS 2026-12-22T10:36:59Z-10:37:04Z, as reported by the owner. |
| 2026-12-22, seal `4be460bbd169e0d4f3940c818d5ece8cef850034564e357f413b6bba2409c44c` | `0574_portal_v6_default.sql` | 347 rows, maximum 0574, version-list md5 `26fcbaa7170c2b625563709e31dccf54`, catalog 6007, permissions 1748 | Read-back PASS 2026-12-22T23:23:14Z-23:23:19Z. Independent read 23:35:23Z. |

**Follow-up reads:** the planned 24-hour read of 0508 and 0574 expects 347 rows. The eight applies of 2026-12-23 came before it was due, so it cannot pass any more in that form. Whether the read-back of 0574 was repeated is not known here. No push time of a single batch stage is in the records used here.

The files in this tree are the applied ones: each file's SHA-256 is the one in the sealed package.

| Batch order | Migration | SHA-256 |
|---|---|---|
| 1 | `0518_sterile_item_used_up.sql` | `662dac72961da7e022b56412aecb72b6a0c4f704a72209b3f60faa822edae902` |
| 2 | `0547_chart_write_preconditions.sql` | `26858719332c2b8eac55b3731b5d9436f040e5d8a352bba88057bbfb315a39c7` |
| 3 | `0558_chart_completion_state.sql` | `5c3c8a6b5b9623d4c36e3487a0b94093e073d0ade76fc904c2d1e4dd2d1062eb` |
| 4 | `0573_laser_chart_completion.sql` | `1879cb9ec33c2b7c836987938d57523c521f6bbd1a6d12b82f526cf636fed9d5` |
| 5 | `0569_practice_expenses.sql` | `f0f35d0cbfcd73420711bb6d5bb8ffd27e762147fa8e4a9ef3d0478889df6446` |
| 6 | `0570_practice_books_v2.sql` | `bf0898dd6f2e375cb9767a9571064880c79c006ed122ccf8789e873094b81e79` |
| 7 | `0466_client_reminder_preferences.sql` | `efa488d7073b3e930458188c867b385d12c9cad18e2472b2f1b9c0cc0bbd6495` |
| 8 | `0468_studio_intake_questions.sql` | `8a64b8d6fb643e5605a62113007b5223d6996bc0cc416418cc44d523e84502eb` |
| 9 | `0469_portal_profile_edits.sql` | `75ccc23d4bc616f1c7a6e24d0b3bd5ee0918c8ff73292cc8efe865b91de912ed` |
| 10 | `0470_booking_steps_and_holds.sql` | `45f0ac564b2b1315d7788f191cb858c01803a1f879ab4b79a83ab36f07dde0f3` |
| 11 | `0471_first_visit_inline_booking.sql` | `7d10fc7e970c561d2de35d2a03bdc204d02875deecd029f60a9720ea79a43cd9` |
| 12 | `0472_first_visit_card.sql` | `43833f00354f084c4f0eab26d4482e538b1abe0fddb735fb9f236a63d4cf6b34` |
| 13 | `0495_first_visit_returning_client_link.sql` | `cd1b2bdb4d37cdcf815c9f3cce2f8cd39d1544f95c80cbb9e652edd23b4acff4` |
| 14 | `0571_all_booking_cards.sql` | `130eba91190e163ff5a1d5037a006bfbf91ab45caff22bb34b24dd2955138fef` |
| 15 | `0572_disabled_hold_card_policy.sql` | `1656995d5dc1056d01b4fba481cd028db445248b3c4107aac1f6de1cff913383` |
| alone | `0508_booking_policy_acceptances.sql` | `eb5fb7ebd55f4e40ce161834bc54371ef9dc18151f1599d849e29af5716d5699` |
| alone | `0574_portal_v6_default.sql` | `acf39ca4ff2232208817dd8a7fcc43540f482abdd62f3c96114465e81d2c54eb` |

A read of the applied versions at 2026-12-23T02:34:20Z again gave 347 rows with 0574 as the newest. Source: the owner's apply reports and the operator's read records of 21, 22 and 23 December 2026.

### The 2026-12-16 tax applies

On 2026-12-16 the owner applied six migrations through the sealed Mac runner, each as its own stage. Every stage reported APPLIED+VERIFIED and RECONCILED ALL, with no settings write and no tax collection activated.

| Order | Migration | Verified end state | Reads (UTC, client side) |
|---|---|---|---|
| 1-4 | `0442_studio_named_taxes.sql`, `0446_sale_tax.sql`, `0460_card_payment_tax.sql`, `0461_tax_reversal.sql` (HON-137, HON-236) | 325 -> 328 rows, maximum 0477 throughout, under seal `e87856578e03b8e68e8c5ee62e0fd9bcc19d0df41e3547a7e05566373fa2d129` | Final 0461 read 03:31:52Z-03:31:54Z. Cumulative follow-up PASS 09:11:49Z-09:13:57Z. |
| 5 | `0498_owner_tax_confirmation.sql` (HON-137) | 329 rows, maximum 0498, manifest `a4c4bd0b3ed82de232f8ad4b70bf9601655474b03e163d9184e92f25aea4364b` | Initial 13:51:42Z-13:51:45Z, independent 13:51:54Z-13:52:36Z. Follow-up PASS 15:32:52Z-15:33:12Z. |
| 6 | `0499_atomic_tax_availability.sql` (HON-137) | 330 rows, maximum 0499 | Initial 15:44:14Z-15:44:16Z, independent 15:44:48Z-15:45:07Z. |

Evidence stays on the authorized Mac under `~/hone-s1`. The 0499 24-hour follow-up read is due before 2026-12-17T15:44:14Z.

An OPS read-only history read at 2026-12-16T23:14:39Z confirmed 330 rows, maximum 0499 and version-list md5 `cf46c673d8f16a3eebabafde63c108a1`. Above 0454 only `0460`, `0461`, `0477`, `0498` and `0499` are present. The same read found `0475` (welcome-email queue backoff, #2256) NOT applied: its history row is absent, and so are the `studio_welcome_emails.next_attempt_at` and `hone_subscription_notices.due_at` columns, the `studio_welcome_emails_due` index and the `hone_stuck_email_counts()` function its file creates. The status check still lacks `exhausted`.

### The 0477 apply

On 2026-12-14 the owner applied only `0477_visit_charge_claim_once.sql` (HON-255) through the sealed Mac runner. All four preflight reads passed at 323 rows, maximum 0454. The dry run listed 0477 alone. The push exited 0 without settings changes. Migration SHA-256 `a3cd75e5e9b08d273b7be8c5e9f6fcc9310783bb33474f86dee9f2e0b1e61d35`. Seal SHA-256 `a4a76eb61f3c8468bcc658229529ee6f3adb3f02c93ca14794f07bc5438f4556`.

The S1 read-back ran from 23:19:26Z to 23:19:42Z. All four claim and helper checks passed. The independent read-back at 23:20:14Z–23:20:27Z confirmed 324 rows, maximum 0477, 0477 exactly once and matching catalog and permissions. The owner recorded RECONCILED ALL at 23:20:36Z. Evidence on the authorized Mac is in `s1apply.8QVdyJ`, `online.Hz4xHa`, `s1read.NPqtWU`, `s1read.LAq7gC` and `s1-apply/RECONCILE-2026-12-14T23:20:36Z` under `~/hone-s1`. The timed follow-up is separate.

### Studio agreements and their rules (0599 and 0600, applied 2026-12-27)

`0599_studio_agreements.sql` adds new tables and commands only: the operator's drafts, the agreement of a new studio, one outbox row for each email to its owner, and the end of a studio's complimentary access. `0600_studio_agreement_rules.sql` adds triggers that act only on a studio with an accepted or open agreement and no paid plan, and gives the subscription lock of 0526 two more causes: agreed free time that is over, and complimentary access that ended after a notice sent at least 90 days before. It checks the body of `check_hone_new_work_allowed` before it replaces it, and its rollback puts that body back. Neither gives an existing studio a row, a limit, a date or a message: only an operator can start an end, one studio at a time.

### The email about new Terms (0607, applied 2026-12-27)

`0607_terms_notice.sql` lets the outbox of `0599` hold one email about new Terms for each person, mailbox and version, and gives the server four commands: read the studios and their owners, save who an operator leaves out or includes, queue the emails an operator chose, and note what the mail provider says later. It adds two columns, two unique indexes and two checks to `hone_studio_messages` and one small table, `hone_terms_notice_choices`, and replaces `claim_studio_message` with the same command that never hands such an email to the worker, so no cron and no deployment can send one. It writes no row and sends nothing. It needs `0599` only, and goes after `0597` to `0604` and before the application that has Admin, Terms notice; `0596` may come before or after it. Without it that page says that it cannot read, and everything else works. Its rollback stops while such an email exists, and drops the saved choices. Every sending needs its own approval.

`0668_terms_notice_team.sql` makes practitioners and receptionists get the same notice as owners, still one email for each person and mailbox. It adds one view over the two membership tables that only its functions read, replaces four functions of `0607`, and touches no table or row. It needs `0607` and goes before the application that has the two letters; with only one of the two, Admin, Terms notice says that it cannot read, and nothing is sent. Its rollback puts the functions of `0607` back.

### The notice before the platform fee (0669, applied 2026-12-27)

`0669_platform_fee_notice.sql` adds one kind to the outbox of `0599`, the email to every active owner at least 30 days before the platform fee can start, and two commands for the server. The first queues that email for one studio and prepares the fee without switching it on. The second saves the day of the emails as `owner_told_on`, once all of them were delivered (or an operator saw the delivery at the provider), and the check of `0597` uses it. Only an operator starts either, the worker never takes such an email, and a draft wording is refused. It adds two columns, one check and one unique index, and changes no saved row. It needs `0597`, `0607` and `0666`, and stops with an error where `0637` is applied, because it would take away the email kinds of `0637`; the Kappa line has its own version that keeps them. If `0637` comes to main after `0669`, `0637` stops too: it then needs a new version that keeps this kind and this rule. Without it Admin says that it cannot read whether a notice is needed, and nothing is sent. Its rollback stops while such an email exists.

### Billing emails at once (0652, applied 2026-12-27)

`0652_billing_emails_at_once.sql` adds one kind to the queue of owner emails, the notice before a renewal, and three commands for the server: owe that notice, claim the waiting emails of one purchase, and say whether an invoice was carried out already. It checks the view of `0602` before it replaces it and changes no saved row. It needs `0602` and goes before the application that sends billing emails from the webhook. Its rollback stops while a renewal notice is saved.

### The email about a new price (0656, applied 2026-12-27)

`0656_price_change_notice.sql` adds one kind to the queue of owner emails, the email that a Hone subscription will cost another price, one command that owes it to one studio, and one that reads who was told. Only the operator's script calls these commands, so no deployment and no scheduled job can start such an email. It asks for a day at least 31 days away and the email is due only while 30 days are left. It changes no price and no saved row. It checks the view of `0652` before it replaces it, needs `0652` and goes before the application that knows the email. Its rollback stops while such an email is saved.

### The front desk when a plan is paid (0658, applied 2026-12-27)

`0658_front_desk_at_payment.sql` counts receptionists and their open invitations again when a payment arrives and when an operator links a held purchase. Without it, a receptionist added after a Solo purchase was opened lost the place when the payment arrived. Now that payment is held for the operator as `seat_limit`, and the place stays. One rule serves opening, payment and operator, and both later steps take the front desk lock of `0390` before they count. It replaces four functions after checking their exact bodies, adds one function that nobody may call from outside, and changes no saved row. It needs `0601` and `0603`. Its rollback puts the four bodies back and goes before the rollbacks of `0603` and `0601`.

### The operator's alert for a new studio keeps to its limit (0654, applied 2026-12-27)

`0654_signup_alert_claim_limit.sql` replaces one command of `0413`, `claim_due_signup_alerts`. The daily sweep asked it for a limited number of owed alerts, and PostgreSQL could choose the rows again for each row it updated, so one run could claim more than the limit. No alert was sent twice. It changes no saved row, needs no other pending file and works with an older application. Its rollback puts the command of `0413` back.

### A new studio opens the platform fee itself (0666, applied 2026-12-27)

`0666_platform_fee_self_service.sql` adds one command, `open_studio_platform_fee`. When the owner of a studio that never took a live card payment accepts the 0.5% platform fee, the command prepares the fee, saves the acceptance and switches it on in one transaction, through the three commands of `0597` and with all their rules. A studio that already took a card payment, an exempt studio, a draft wording, another rate and a fee that an operator stopped are refused. It also adds the table `studio_platform_fee_stops`, which keeps every operator's stop, and fills it once from the stops already in the audit of `0597`. It changes no studio's fee and no exemption by being applied. It needs `0597` and goes before the application that calls it. The numbers between `0607` and `0666` are used by other open work. Its rollback drops the command and keeps every acceptance.

### A plan for the studio an owner has (0601, applied 2026-12-27)

`0601_plan_for_an_existing_studio.sql` lets an owner without a subscription buy a plan for their own studio. The purchase names the studio: its payment pays for that studio or is held for the operator, and it never makes a new studio or goes to another one. It gives no studio a row. It also changes one read in `claim_hone_another_studio`: when an owner asks for another studio while their ordinary Checkout is open, that Checkout now pays for the new studio and no longer for the one they have. A held purchase is not changed. It needs 0481 and 0536 and is independent of 0599, 0600 and 0602. Its rollback stops while a purchase names its studio.

### A late payment and an offered studio (0603, applied 2026-12-27)

`0603_late_payment_agreement.sql` adds one answer to `hone_paid_attempt_blocker`: a first payment that Stripe delivers after Hone offered this person a studio is held for an operator while that studio's agreement gives free access, and no longer goes to that studio. A studio without an agreement is not affected and no row changes. An owner who chooses a plan for this very studio themselves (0601) is not held by it. It needs 0599 and 0601, and its rollback goes before theirs.

### What the Admin pages read (0605, applied 2026-12-27)

`0605_admin_console_reads.sql` adds three read-only commands for the server: the state of each paid subscription with its Stripe ids, the payments Hone holds because it cannot tell their studio, and for each studio the time of the last recorded work and the moment new work stops. No table, row or existing object changes, and no client or amount is in an answer. It needs `0526` and `0599` to `0604` (it calls `hone_free_access_stops_at`, and its lock rule is the one of `0600`) and goes before the application that calls it; without it those pages say Unknown. Its rollback can run at any time.

### Platform fee on card treatment payments (0597, applied 2026-12-27)

`0597_platform_fee.sql` adds the 0.5% platform fee that a studio in Canada or the US pays on card treatment payments (HON-90): the owner's acceptance, the setting, its history, the exemptions an operator records and the fee stored on each payment. It switches no studio on and charges nobody. Without it the application of #2482 still charges Canada as before and refuses a live US treatment payment. Switching on a studio needs its own approval.

### Stripe's fees in Books (0598, applied 2026-12-27)

`0598_books_stripe_fees.sql` stores Stripe's own fee records of a studio's account for Hone Books, and the date the owner starts using them. It needs `0570` first, changes no payment and no existing row, and starts nothing: Books reads it only while `HONE_BOOKS_STRIPE_FEES` is `on`. The switch needs its own approval.

### Support access (0606, applied 2026-12-27)

`0606_support_access.sql` adds two tables and eight commands: a Hone operator asks to look at named parts of one studio, its owner allows or refuses, the access ends by itself or when either side stops it, and each part that was opened is written down. The history of both sides names who asked, answered and stopped, and when; the Admin audit list has the same. Nobody answers a request that they made themselves. No part reads a client record, and no command writes into a studio. No existing object changes. It needs `0599` and goes before the application that calls it. Its rollback refuses while a request exists, because the history is a record the owner may read.


### Adjusted external checkout fees (0381, applied)

The settlement command stores the original service fee, the agreed visit fee, the reason for changing it, and the amount actually received in the same transaction. It was applied to production on 2026-11-26 before the adjusted-fee checkout was deployed (see *The 0381 apply* below); reception and fees are not activated by it. Its rollback refuses to remove recorded fee evidence. The Calendar work in PR #1764 claims `0376`–`0379`, and the independent receptionist work in PR #1774 claims `0380`.

### Cancellation fee tiers (0357, applied; the app code ships with #1526)

`0357_cancellation_fee_tiers.sql` adds owner-governed notice-window and same-day cancellation fee rules, revision-based writes, an audit trail and immutable attempt timing evidence. It creates no studio enrollment, changes no policy or acknowledgement, and enables no fee. It is recorded as applied in the 0357 apply record in the section "The 0357 apply" below; the application code that uses it ships separately with #1526. See `docs/production/cancellation-fee-tiers-release.md`.

### What the two pending migrations are (no hosted claim)

- **`0313`** adds two empty tables (a follow-up item table and an invitation-to-appointment link table, both RLS on, no policy, no API-role privilege) and four service-role-only functions; nothing writes to them until the booking flag is switched on.
- **`0319`** adds one empty table and four service-role-only functions for the "times don't work" reply; nothing writes to it until its flag is switched on.
- Both are above this tree's declared hosted max, so each would be a plain push. Neither migration changes an existing table, column or row.

### Newer apply entries (recorded 2026-11-09; this tree's declared hosted max is NOT advanced by this change)

`0324`, `0325`, `0326` and `0327` have since been applied to production, one push each, under separate exact-package approvals. The four apply entries below are new; no earlier entry is rewritten. The "Pending migrations" cell above predates them and is kept as written for the same reason: it describes what this tree's declared hosted position implies, not the real hosted state. Advancing `hosted_migration_max` to `0327` in `migration-state.json` is a dated follow-up after HON-7 V1; it is blocked on the `0301`-`0303` and unallocated-number declarations, not on uncertainty about the applies.

### The 0324 apply (facts as recorded by OPS, 2026-11-09; `01-ops/0324-APPLY-RESULT-20261109T0005Z.md`)

- **What it is.** `0324_waitlist_atomic_send_allowance.sql`: it replaces the waitlist send command with a nine-argument version that enforces a send-time capacity limit and rotates a full admission round itself; the eight-argument send path is gone.
- **Package.** One plain push of the sealed package, SEAL-SHA256SUMS `f687fdd1a2842b2eb29a9a976cb14a55643fd722c19d4c34c1b18ffc9cc1d194`; apply script `fd7b4f04…`, stage conf `f1001855…`, runner `c2e92c95…`, bundle tar `7372a8fa…` (264 files), pinned CLI v2.102.0.
- **Pre-push reads.** 263 history rows, max `0323`, list md5 `66647823…`, `0324` absent; the preflight passed. The dry run listed exactly `0324_waitlist_atomic_send_allowance.sql`.
- **Read-back.** 2026-11-09T00:04:55Z-00:04:58Z: **OVERALL PASS**. History 264 rows, max `0324`, `0324` once; the new functions are postgres-owned definers with `search_path = pg_catalog, pg_temp`, the admit function executable by the service role only and the internal count function by nobody, no PUBLIC; the ACL snapshot and the function body md5 values equal the sealed values; exactly one admit overload (nine arguments).
- **Not captured.** Any server-side apply instant. Migration history is not table-content evidence.
- **Release.** #1408 merged as `7e555f6ba` about 65 s after the read-back; between the apply and its deployment the live app's earlier send path failed closed and invitations were held.

### The 0325 apply (facts as recorded by OPS, 2026-11-09; apply record `01-ops/0325-APPLY-RESULT-20261109T0205Z.md`; the read-only precheck is `01-ops/0325-PARTA-RESULT-20261109T0201Z.md`; the pilot studio's apply record)

- **What it is.** `0325_waitlist_decline_followups.sql`: the waitlist decline answers, withdrawal requests and the owner follow-up (four tables, three new triggers plus the existing entry transition-guard trigger whose function 0325 replaces, the commands, and an export-audit file-map entry).
- **Package.** One plain push of the sealed package, SEAL-SHA256SUMS `d2573a90…`; 0325 sha256 `cca62b2f…`, down draft `cd459124…`; apply script `a269520e…`, reconcile `0b2aaf69…`; pinned CLI v2.102.0.
- **Pre-push reads (Part A, 02:01Z).** 264 history rows, max `0324`, list md5 `24c1e042cb76d3e1d851d7876e9a1c10`, `0325` absent; all 17 gated preflight fields true.
- **Push.** Plain push at 2026-11-09T02:05:44Z (client side).
- **Read-back.** 2026-11-09T02:05:45Z-02:05:48Z: **OVERALL PASS**. History 265 rows, max `0325`, list md5 `751877e0…`; the 15 sealed function body md5 values, the ACLs, the four tables, the three new triggers and the replaced guard function passed.
- **What is and is not live.** The schema, the commands, the trigger on clients and the export-audit file-map entry are in the database. At the apply (02:05Z) nothing called them; the application deployed at 02:11Z with the answers flag and owner email off. Admission stays Closed, public joining stays blocked, SMS stays off. Retention clocks start when the first real answer is stored, which cannot happen while the answers flag is off.
- **Release.** #1410 merged as `7def16653` about 45 s after the push.
- **Related record line.** The commits of #1404 (a test harness for the owner decline email) landed through #1407 (`1d6c06c35`), not through a merge of #1404 itself.
- **Not captured.** Any server-side apply instant.

### The 0326 apply (facts as recorded by OPS, 2026-11-09; apply record `01-ops/0326-APPLY-RESULT-20261109T1230Z.md`; the read-only precheck is `01-ops/0326-PARTA-RESULT-20261109T1222Z.md`)

- **What it is.** `0326_waitlist_retention_cleanup.sql`: the scheduled retention cleanup for waitlist decline follow-ups. Six security-definer functions (the cleanup job, a failure recorder, a health read, a deadline helper, and replacements for two of the 0325 reads so overdue text is suppressed) and a run-log table with a bootstrap row.
- **Approval.** Sam's own words on 2026-11-09 for this exact package (SEAL-SHA256SUMS `0c663db9…`), including, in Sam's words: "Keep WAITLIST_DECLINE_ANSWERS and owner email OFF."
- **Package.** One plain push, exactly one migration; 0326 sha256 `5225f6aa…`; apply script `86230709…`; pinned CLI v2.102.0.
- **Pre-push reads.** 265 history rows, max `0325`, `0326` absent; preflight passed; no transaction older than 60 s on the three scanned tables.
- **Push.** 2026-11-09T12:30:09Z (client side).
- **Read-back.** 12:30:10Z-12:30:13Z: **OVERALL PASS**. History 266 rows, max `0326`, `0326` once. The six functions are owned by `postgres`, with `search_path` set to `pg_catalog, pg_temp`; the job, the failure recorder, the health read and the two replaced reads are executable by `service_role` only, and the deadline helper by nobody; no PUBLIC. All six body md5 values equal the sealed values. The run-log table has row-level security on, no policy and no privilege for anyone; its four indexes exist and it holds exactly the one bootstrap run row.
- **Hosted at that read-back:** 266 rows, max `0326`.
- **Release.** #1412 merged as `26de3cc3b` at 13:00:03Z and #1413 as `2e3842f93` at 13:00:38Z, after the apply was verified. The first scheduled run row is expected from the 10:00 UTC run on 2026-11-10, read in a separate window. No gap read applies: the apply record's "gap read within 24 h" line is inherited template text.
- **Not captured.** Any server-side apply instant.

### The 0327 apply (facts as recorded by OPS, 2026-11-10; apply record `01-ops/0327-APPLY-RESULT-20261110T0019Z.md`; the read-only precheck is `01-ops/0327-PARTA-RESULT-20261110T0009Z.md`)

- **What it is.** `0327_waitlist_followup_read_bound.sql`: it replaces the owner follow-up read so a withdrawal row shows the decline answer its retention clock binds to. Display only: it changes which decline answer a withdrawal row shows; retention, erase and export are unchanged. The export read and the erase-by helper keep their 0326 bodies. The file of 0327 arrived with #1419, merged as `09a84b18b` on 2026-11-10 at 00:22:08Z at head `04cb38a2e`, after the apply was read back.
- **Approval.** Sam's own words for this exact package: apply 0327 only, with a plain push and without `--include-all`, migration sha256 `3b2c9a30…`, SEAL-SHA256SUMS `0c8b6170…`, and hold the #1419 merge until Sam reviews the production read-back.
- **Package.** One plain push, exactly one migration; apply script `aedc55b3…`; bundle tar `84ea158b…` (267 files, 0001..0327, with the expected absences); pinned CLI v2.102.0.
- **Pre-push reads.** 266 history rows, max `0326`, `0327` absent (the same as the Part A result); preflight passed.
- **Push.** 2026-11-10T00:19:12Z (client side).
- **Read-back.** 00:19:13Z-00:19:15Z: **OVERALL PASS**. History 267 rows, max `0327`, `0327` once. The owner follow-up read, the export read and the erase-by helper are `postgres`-owned security-definer functions with `search_path` set to `pg_catalog, pg_temp`; EXECUTE is `service_role` only on the two reads and nobody on the helper; no PUBLIC EXECUTE. The follow-up read has the 0327 body (md5 `a1943da8…`); exactly one overload each.
- **Hosted at that read-back:** 267 rows, max `0327`.
- **Release.** #1419 (the file of 0327) was held for Sam's review of the read-back, then merged on Sam's own words ("I approve merging #1419 at 04cb38a2e"); no application change was needed for it. The scheduled cleanup at 10:00 UTC on 2026-11-10 is to record a success heartbeat.
- **Not captured.** Any server-side apply instant.

### The 0338 apply (facts as recorded by OPS, 2026-11-14; apply receipt `01-ops/0338-apply-receipt-20261114.json`)

- **What it is.** `0338_one_manual_fee_per_appointment.sql`: a unique partial index that enforces one manual late-cancel or no-show fee per appointment. The file arrived with #1433, merged as `8a1dfaba1` on 2026-11-14 at 15:02:10Z, after the apply was read back; the apply was therefore migration-first.
- **Approval.** Sam's own words on 2026-11-14 for this exact package: apply 0338 only, with a plain push and without `--include-all`, provided the seal is unchanged and the immediate pre-apply checks pass. It does not authorize live charging, fee activation or any other migration.
- **Package.** One plain push, exactly one migration; migration sha256 `1285a2e7…`; sealed package SEAL-SHA256SUMS `22c48e08…`; rehearsed on CLI 2.102.0; applied with the operator's pinned supabase-go build.
- **Pre-push reads (Part A, 2026-11-14T02:35Z).** PASS: 267 history rows, max `0327`, `0338` absent; no open transactions.
- **Read-back.** **OVERALL PASS**: 268 history rows, max `0338`, present once; the unique partial index is valid and ready; the public catalog equals the sealed post-0338 fingerprint.
- **Hosted at that read-back:** 268 rows, max `0338`. By the row count (267 through `0327`, plus `0338` once, equals 268), `0328` to `0337` are not hosted.
- **Reconcile.** Reconcile ran automatically inside the runner after the apply was verified; it makes no connection.
- **Release.** #1433 merged afterwards, and #1436 after it. The live manual-fee gate is OFF for every studio as read at merge on 2026-11-14; this apply does not activate fees.
- **Declared hosted maximum.** **Not advanced by this record.** `migration-state.json` still declares `0300`. Advancing it is a separate record change that must also declare the `0301`-`0303` and `0328`-`0337` positions; until then the "Hosted (production) migration max" cell below is the declared value, not the real hosted state.
- **Not captured.** Any server-side apply instant.

### The 0339 apply (facts as recorded by the operator, 2026-11-15; apply receipt `01-ops/0339-apply-receipt-20261115.json`)

- **What it is.** `0339_owner_only_services_and_consent_template_writes.sql`: makes INSERT and UPDATE on `consent_form_templates` owner-only and re-creates the `services` owner-only write policies identically to those from `0302`. No grant, function, column or data change. The file is carried by #1444; the apply was migration-first.
- **Approval.** The owner's approval, in their own words on 2026-11-15, for this exact sealed package: apply 0339 only, with a plain push and without `--include-all`. It covers no other migration.
- **Package.** One plain push, exactly one migration; sealed package SEAL-SHA256SUMS `ee424cd1…`.
- **Pre-apply read (Part A, 2026-11-15, 13:59:56Z to 13:59:58Z, client side).** PASS: 268 history rows, max `0338`, `0339` absent; no open transactions.
- **Read-back (2026-11-15, 14:06:49Z to 14:06:51Z, client side).** **OVERALL PASS**, reconcile ALL; the runner exited 0.
- **Hosted at that read-back:** 269 rows, max `0339`. By the row count (268 through `0338`, plus `0339` once, equals 269), `0328` to `0337` remain not hosted.
- **Scope on hosted.** Only `consent_form_templates` changed; the `services` policies were re-created identically, from `0302`.
- **Declared hosted maximum.** Advanced to `0339` in `migration-state.json` by this record, from the receipt only.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **Migration file header.** The header comment of the migration file was written before the apply and is kept unchanged, because applied migrations are frozen.

### The 0340 apply (facts as recorded by the operator, 2026-11-15; apply receipt `01-ops/0340-apply-receipt-20261115.json`)

- **What it is.** `0340_intake_terminal_identity_immutability.sql`: fixes a client intake form's client and studio once the form exists, and stops a signed-in caller changing the deletion marker of a submitted or reviewed intake. The file is carried by #1447; the apply was migration-first.
- **Approval.** The owner's approval, in their own words on 2026-11-15, for this exact sealed package: apply 0340 only, with a plain push and without `--include-all`. It covers no other migration.
- **Package.** One plain push, exactly one migration; sealed package SEAL-SHA256SUMS `36ce3dca…`.
- **Pre-apply read (Part A, 2026-11-15, 14:15:00Z to 14:15:02Z, client side).** PASS: 269 history rows, max `0339`, `0340` absent; no open transactions.
- **Read-back (2026-11-15, 14:24:23Z to 14:24:25Z, client side).** **OVERALL PASS**, reconcile ALL; the runner exited 0.
- **Hosted at that read-back:** 270 rows, max `0340`. By the row count (269 through `0339`, plus `0340` once, equals 270), `0328` to `0337` remain not hosted.
- **Scope on hosted.** Only `client_intake_forms` changed: two new triggers and one invoker function with no API execute. The existing triggers, grants and data are unchanged.
- **Declared hosted maximum.** Advanced to `0340` in `migration-state.json` by this record, from the receipt only.
- **Migration file header.** The header comment of the migration file was written before the apply and is kept unchanged, because applied migrations are frozen.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.

### The 0310 apply (out of order; facts as recorded by the operator, 2026-11-15; apply receipt `01-ops/0310-apply-receipt-20261115.json`)

- **What it is.** `0310_block_machine_identity_mode_contract.sql`: replaces the one function behind the three signed-in machine-identity commands. It refuses a machine mode the published contract does not allow for the machine's profile and version, an option-gated mode when the option is not positively present, and a profile that differs from the unit. The file is carried by #1369.
- **Out of order.** Applied out of order, below the declared hosted maximum, which is unchanged; `hosted_out_of_order` declares it.
- **Older declarations.** 0310 was removed from the `unhosted_below` lists of the nine older entries (0313, 0323 to 0327, 0338, 0339 and 0340), because a version cannot be both hosted and unhosted. Their other contents are unchanged.
- **Approval.** The owner's approval, in their own words on 2026-11-15, for this exact sealed package (`01-ops/SAM-AUTHORIZATION-0310-b00-20261115T163821Z.txt`): 0310 only, `--include-all` within its stage, a dry run listing exactly 0310, a read-back to follow. It covers no other migration and no activation.
- **Package.** Sealed package SEAL-SHA256SUMS `d10855e3…`.
- **Pre-apply read (Part A, 2026-11-15, 16:35:04Z to 16:35:06Z, client side).** PASS: 270 history rows, max `0340`, `0310` absent; no open transactions.
- **Read-back (2026-11-15, 16:39:13Z to 16:39:15Z, client side).** **OVERALL PASS**, reconcile ALL: 271 rows, max `0340`, `0310` present once.
- **Scope on hosted.** Only the function `apply_block_machine_identity` changed. Tables, policies, grants and data are unchanged.
- **Follow-up.** A 24-hour read-only re-run of the read-back, on or after 2026-11-16T16:40Z, is still to be recorded.
- **Migration file header.** The header comment of the migration file was written before the apply and is kept unchanged, because applied migrations are frozen.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.

### The 0341 apply (facts as recorded by the operator, 2026-11-15; apply receipt `01-ops/0341-apply-receipt-20261115.json`)

- **What it is.** `0341_portal_message_member_write_policies.sql`: on the client portal message and reply tables it removes the member write policies and revokes INSERT and UPDATE from `anon` and `authenticated`; the application writes both tables through the server admin client. The file is carried by #1460; the apply was migration-first.
- **Approval.** The owner's approval, in their own words on 2026-11-15, for this exact sealed package: apply 0341 only, with a plain push and without `--include-all`. It covers no other migration.
- **Package.** One plain push, exactly one migration; sealed package SEAL-SHA256SUMS `d6bb5449…`.
- **Pre-apply read (Part A, 2026-11-15, 16:47:51Z to 16:47:53Z, client side).** PASS: 271 history rows, max `0340`, `0341` absent; no open transactions.
- **Read-backs (client side).** The first read-back (16:52:46Z to 16:52:48Z) passed. The verifying read-back (16:57:20Z to 16:57:39Z) was **OVERALL PASS**, and reconcile ALL followed at 16:57:55Z.
- **Hosted at the verifying read-back:** 272 rows, max `0341`. By the row count (271 before, plus `0341` once, equals 272), `0328` to `0337` remain not hosted.
- **Scope on hosted.** Only `client_portal_messages` and `client_portal_message_replies` changed: the three member write policies were dropped and INSERT and UPDATE were revoked from `anon` and `authenticated`. The two member SELECT policies, every SELECT grant and `service_role` are unchanged; no function, trigger, column or data changed.
- **Declared hosted maximum.** Advanced to `0341` in `migration-state.json` by this record, from the receipt only.
- **Migration file header.** The header comment of the migration file was written before the apply and is kept unchanged, because applied migrations are frozen.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.

### The 0350 apply (facts as recorded by the operator, 2026-11-15; apply receipt `01-ops/0350-apply-receipt-20261115.json`)

- **What it is.** `0350_setup_option_check_null_element.sql`: replaces one function so that a setup mode that requires an installed option is recorded only when the option is positively fitted; an unknown or incomplete option list refuses it. The file is carried by #1476; the apply was migration-first.
- **Approval.** The owner's approval, in their own words on 2026-11-15 (`01-ops/SAM-AUTHORIZATION-0350-b00-20261115T171120Z.txt`), for this exact sealed package: apply 0350 only, with a plain push and without `--include-all`. It covers no other migration. After an earlier attempt that applied nothing, the owner gave a second approval, in their own words, for one new attempt under the same seal.
- **Package.** One plain push, exactly one migration; sealed package SEAL-SHA256SUMS `cee54efa…`.
- **Pre-apply read (Part A, 2026-11-15, 17:07:48Z to 17:07:49Z, client side).** PASS: 272 history rows, max `0341`, `0350` absent.
- **First attempt (17:11Z).** It did not get past the dry run, so no push was reached and nothing reached production; `0350` was absent at its pre-push read.
- **Read-back (2026-11-15, 17:21:33Z to 17:21:35Z, client side).** **OVERALL PASS**; reconcile ALL ran automatically.
- **Hosted at that read-back:** 273 rows, max `0350`. By the row count (272 before, plus `0350` once, equals 273), `0328` to `0337` remain not hosted, and so do `0342` to `0349`, which have no file on this tree.
- **Scope on hosted.** Only one function changed (replaced; invoker; EXECUTE stays revoked from public, `anon`, `authenticated` and `service_role`). No table, policy, trigger, column or data changed.
- **Declared hosted maximum.** Advanced to `0350` in `migration-state.json` by this record, from the receipt only.
- **Migration file header.** The header comment of the migration file was written before the apply and is kept unchanged, because applied migrations are frozen.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.

### The 0351 apply (facts as recorded by the operator, 2026-11-16; apply receipt `01-ops/0351-apply-receipt-20261116.json`)

- **What it is.** `0351_studio_manual_fee_settings.sql`: per-studio manual late-cancellation and no-show fee settings (every switch off, every mode fixed) with a change record. The file is carried by #1483; the apply was migration-first.
- **Approval.** The owner's approval, in their own words on 2026-11-16 (`01-ops/SAM-AUTHORIZATION-0351-b00-20261116T200359Z.txt`), for this exact sealed package: apply 0351 only, with a plain push and without `--include-all`. It covers no other migration.
- **Package.** One plain push, exactly one migration; sealed package SEAL-SHA256SUMS `cd0c7ef7…`.
- **Pre-apply read (Part A, 2026-11-16, client side).** PASS: 273 history rows, max `0350`, `0351` absent.
- **Read-back (2026-11-16, 20:18:36Z to 20:18:41Z, client side).** **OVERALL PASS**; reconcile ALL ran automatically.
- **Scope on hosted.** Per-studio manual fee settings and their change record, with the guards around them. No studio's setting was written and no fee is enabled.
- **Hosted at that read-back:** 274 rows, max `0351`. By the row count (273 before, plus `0351` once, equals 274), `0328` to `0337` remain not hosted, and so do `0342` to `0349`.
- **Declared hosted maximum.** Advanced to `0351` in `migration-state.json` by this record, from the receipt only.
- **Migration file header.** The header comment of the migration file was written before the apply and is kept unchanged, because applied migrations are frozen.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.

### The 0352 apply (facts as recorded by the operator, 2026-11-16; apply receipt `01-ops/0352-apply-receipt-20261116.json`)

- **What it is.** `0352_payment_charge_attempt_claimed_at.sql`: one nullable timestamp on charge attempts and the guard that stamps it when an attempt is claimed. The file is carried by #1483; the apply was migration-first.
- **Approval.** The owner's approval, in their own words on 2026-11-16 (`01-ops/SAM-AUTHORIZATION-0352-b00-20261116T213919Z.txt`), for this exact sealed package: apply 0352 only, with a plain push and without `--include-all`. It covers no other migration.
- **Package.** One plain push, exactly one migration; sealed package SEAL-SHA256SUMS `0df0c75f…`.
- **Pre-apply read (Part A, 2026-11-16, client side).** PASS: 274 history rows, max `0351`, `0352` absent.
- **Read-back (2026-11-16, 21:59:08Z to 21:59:10Z, client side).** **OVERALL PASS**; reconcile ALL ran automatically. The owner reported this read-back; the full transcript was not pasted, so the row count above is by the row count.
- **Scope on hosted.** One nullable timestamp on charge attempts and its guard; no existing row changed and no fee is enabled.
- **Hosted at that read-back:** 275 rows, max `0352`. By the row count (274 before, plus `0352` once, equals 275), `0328` to `0337` remain not hosted, and so do `0342` to `0349`.
- **Declared hosted maximum.** Advanced to `0352` in `migration-state.json` by this record, from the receipt only.
- **Migration file header.** The header comment of the migration file was written before the apply and is kept unchanged, because applied migrations are frozen.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.

### The 0353 apply (facts as recorded by the operator, 2026-11-16; apply receipt `01-ops/0353-apply-receipt-20261116.json`)

- **What it is.** `0353_waitlist_single_legal_name.sql`: adds a flag (default off) and its check on waitlist entries, and a second completion function, so that a waitlist entry can later carry a single legal name. The existing completion function is unchanged and the join path is unchanged. The file is carried by #1489; the apply was migration-first.
- **Approval.** The owner's approval, in their own words on 2026-11-16 (`01-ops/SAM-AUTHORIZATION-0353-b00-20261116T232243Z.txt`), for this exact sealed package: apply 0353 only, with a plain push and without `--include-all`. It covers no other migration.
- **Package.** One plain push, exactly one migration; sealed package SEAL-SHA256SUMS `f562f999…`.
- **Pre-apply read (Part A, 2026-11-16, client side).** PASS: 275 history rows, max `0352`, `0353` absent.
- **Read-back (2026-11-16, 23:25:39Z to 23:25:42Z, client side).** **OVERALL PASS**; reconcile ALL ran automatically.
- **Scope on hosted.** One flag (default off) and its check on waitlist entries, and a second completion function for the service role only; no row is flagged, nothing is backfilled, and no studio's behaviour changes. Offering a single name is a separate reviewed change made after the apply.
- **Hosted at that read-back:** 276 rows, max `0353`. By the row count (275 before, plus `0353` once, equals 276), `0328` to `0337` remain not hosted, and so do `0342` to `0349`.
- **Declared hosted maximum.** Advanced to `0353` on 2026-11-16, from the receipt only, and to `0354` by the 0354 apply recorded below.
- **Migration file header.** The header comment of the migration file was written before the apply and is kept unchanged, because applied migrations are frozen.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.

### The 0354 apply (facts as recorded by the operator, 2026-11-16; apply receipt `01-ops/0354-apply-receipt-20261116.json`)

- **What it is.** `0354_quoted_amount_explicit_zero_custom_price.sql`: replaces one function so that an explicit $0 client price is honoured. The file is carried by #1483; the apply was migration-first.
- **Approval.** The owner's approval, in their own words on 2026-11-16 (`01-ops/SAM-AUTHORIZATION-0354-b00-20261116T233132Z.txt`), for this exact sealed package: apply 0354 only, with a plain push and without `--include-all`. It covers no other migration.
- **Package.** One plain push, exactly one migration; sealed package SEAL-SHA256SUMS `25078eed…`.
- **Pre-apply read (Part A, 2026-11-16, client side).** PASS: 276 history rows, max `0353`, `0354` absent.
- **Read-back (2026-11-16, 23:33:53Z to 23:33:55Z, client side).** **OVERALL PASS**; reconcile ALL ran automatically.
- **Scope on hosted.** One function replaced (EXECUTE stays revoked from every role); no table, column or row changed, and no existing studio's prices change behaviour.
- **Hosted at that read-back:** 277 rows, max `0354`. By the row count (276 before, plus `0354` once, equals 277), `0328` to `0337` remain not hosted, and so do `0342` to `0349`.
- **Declared hosted maximum.** Advanced to `0354` in `migration-state.json` by this record, from the receipt only.
- **Migration file header.** The header comment of the migration file was written before the apply and is kept unchanged, because applied migrations are frozen.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.

### The 0357 apply (facts as recorded by the operator, 2026-11-18; apply receipt `01-ops/0357-apply-receipt.json`)

- **What it is.** `0357_cancellation_fee_tiers.sql`: the studio cancellation fee rule tables, their change record and the checks around them. The file is on this tree with this record; its application code is carried by #1526, which is **not** released by this record. The apply was migration-first.
- **Approval.** The owner's approval, in their own words on 2026-11-18 (the owner's authorization record), for this exact sealed package: apply 0357 only, with a plain push and without `--include-all`. It covers no other migration and does not release #1526's application.
- **Package.** One plain push, exactly one migration; sealed package SEAL-SHA256SUMS `7b67a22a…`, sealed file sha256 `2c639578…` (the file on this tree has that hash). The dry run listed exactly one migration, `0357`.
- **Attempt 1: NOT APPLIED.** The access token was in the wrong format at the first read-only query. Nothing was pushed and no marker was written.
- **Attempt 2: APPLIED and verified.** Pre-apply reads: 277 history rows, max `0354`, `0357` absent; the sealed preflight passed; no open transaction older than 60 seconds on the three scanned tables; the three tables were small. The marker was written at 2026-11-18T00:28:44Z.
- **Read-back (2026-11-18, 00:28:45Z to 00:28:49Z, client side).** **OVERALL PASS**: 278 history rows, max `0357`, `0357` present once; columns, constraints, row-level security and policies, table privileges, functions, triggers and comments equal to the sealed values; the public catalog equal to the sealed post-0357 fingerprint. The reconcile is done.
- **Scope on hosted.** New tables only. By design of the migration, no studio is enrolled and no fee is charged (it inserts no rows); the runner wrote no settings. A row count is to be confirmed at the 24-hour read. The migration does not touch the no-show and waitlist paths.
- **Hosted at that read-back:** 278 rows, max `0357`. By the row count (277 before, plus `0357` once, equals 278), `0355` and `0356` stay BELOW the hosted maximum and UNHOSTED: they are reserved for Roles. `0328` to `0337` and `0342` to `0349` remain not hosted as before.
- **Declared hosted maximum.** Advanced to `0357` in `migration-state.json` by this record, from the receipt only; `0357` is declared there as hosted ahead of the unhosted numbers below it (`hosted_out_of_order`), which now include `0355` and `0356`.
- **Migration file header.** The header comment of the migration file is kept as sealed, because applied migrations are frozen.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null. The declared project is not named in this record.
- **Not done by this record.** #1526's application is not released and needs the owner's separate approval. A 24-hour read-only check is due no earlier than 2026-11-19T00:29Z.

### The 0363 apply (facts as recorded by the operator, 2026-11-20; apply receipt `01-ops/RECEIPT-0363-APPLY-20261120.md`)

- **What it is.** `0363_waitlist_batch_and_replace.sql`: the waitlist batch and replacement tables and their seven service-role functions. The file is on this tree (carried by #1657) with this record. The scheduler and the first real batch are **not** authorized by this record and stay off; the application release that reads these tables is **not** released.
- **Approval.** The owner ran the apply in person, typing the confirmation twice, for this exact sealed package: apply 0363 only, a plain push, without `--include-all`.
- **Package.** SEAL-SHA256SUMS `4d9cc1f4…`; sealed file sha256 `1489dbc8…` and rollback file sha256 `4ea38d21…` (the files on this tree have those hashes). The dry run listed exactly one migration, `0363`.
- **Pre-apply reads (re-run inside the apply).** 278 history rows, max `0357`, `0363` absent; the sealed preflight passed; no open transaction older than 60 seconds on the three scanned tables; the three tables were small. No setting was written.
- **Apply.** The push exited 0; the marker was written at 2026-11-20T23:21:54Z.
- **Read-back (2026-11-20, 23:21:55Z to 23:21:58Z, client side).** **OVERALL PASS**: 279 history rows, max `0363`, `0363` present once; both new tables with row-level security on and the owner SELECT policy, columns, validated constraints and two partial indexes as sealed, no rows; `authenticated` has SELECT on the two tables only, `anon` and `service_role` nothing; the seven functions at one overload each, EXECUTE for `service_role` only, sealed bodies, SECURITY DEFINER, pinned search_path; the old 9-argument admit and 3-argument settle gone; the public catalog equal to the sealed post-0363 fingerprint (`ALL|4634|82a362c1…`). The reconcile is done.
- **Scope on hosted.** New tables and functions only; both tables are empty and nothing has been sent.
- **Hosted at that read-back:** 279 rows, max `0363`. By the row count (278 before, plus `0363` once, equals 279), `0355`, `0356` and `0358` to `0362` stay BELOW the hosted maximum and UNHOSTED; `0358` to `0362` have no file on this tree.
- **Declared hosted maximum.** Advanced to `0363` in `migration-state.json` by this record, from the receipt only.
- **Migration file header.** Kept as sealed, because applied migrations are frozen.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null. The declared project is not named in this record.
- **Not done by this record.** The scheduler and the first real batch need the owner's separate approvals. A 24-hour read-only check is due no earlier than 2026-11-21T23:22Z.

### The 0364 apply (facts as recorded by the operator, 2026-11-21; apply receipt `01-ops/RECEIPT-0364-APPLY-20261121.md`)

- **What it is.** `0364_waitlist_replace_lock_order_and_live_only.sql`: replaces one function, the invitation replace command. It takes its locks in the same order as the redeem path (so the two cannot deadlock), refuses an invitation that has ended or whose time has run out, and resets a replaced batch item to a new attempt. No table, column, index, permission or row is added. The file is on this tree (carried by #1681) with this record. The scheduler and the first real batch are **not** authorized by this record and stay off.
- **Approval.** The owner ran the apply in person, under written authorization for this exact sealed package: apply 0364 only, a plain push, without `--include-all`.
- **Package.** SEAL-SHA256SUMS `51abfb73…`; sealed file sha256 `ad7b5fde…` and rollback file sha256 `63b162e5…` (the files on this tree have those hashes). The dry run listed exactly one migration, `0364`.
- **Pre-apply reads (re-run inside the apply).** 279 history rows, max `0363`, `0364` absent; the sealed preflight passed, including the replace function and the six others equal to the sealed previous bodies.
- **Apply.** The push exited 0; the marker was written at 2026-11-21T12:52:29Z.
- **Read-back (2026-11-21, 12:52:31Z to 12:52:33Z, client side).** **OVERALL PASS**: 280 history rows, max `0364`, `0364` present once; one overload of each of the seven functions, EXECUTE for `service_role` only; the replace function has the sealed new body (md5 `5888d9eb…`) and the other six are unchanged; SECURITY DEFINER, pinned search_path, owner postgres; the public catalog equals the sealed fingerprint `ALL|4634|0fdcee8b…`; the reconcile is done.
- **Hosted at that read-back:** 280 rows, max `0364`. By the row count (279 before, plus `0364` once, equals 280), `0355`, `0356` and `0358` to `0362` stay BELOW the hosted maximum and UNHOSTED.
- **Declared hosted maximum.** Advanced to `0364` in `migration-state.json` by this record, from the receipt only.
- **Migration file header.** Kept as sealed, because applied migrations are frozen.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null. The declared project is not named in this record.
- **Not done by this record.** The scheduler and the first real batch need the owner's separate approvals. A 24-hour read-only check is due no earlier than 2026-11-22T12:53Z.

### The 0380 and 0382 apply (facts as recorded by the operator, 2026-11-27; operator record in the migration release issue)

- **What they are.** `0380_receptionist_name_rule.sql` (the receptionist directory, calendar and finder show the preferred name, else the regular name) and `0382_receptionist_close_older_contact_commands.sql` (closes the older receptionist contact commands: neither is executable by any role afterwards, while the calendar read stays open).
- **Approval.** The owner approved each sealed package separately: `0380` seal `e9b8cf7e`, then `0382` seal `a892ad57`, in that order, after a dry run for each that listed exactly that one file.
- **Apply.** One `--include-all` push for each, of exactly that file, because both sit below the hosted maximum `0386`. The owner's apply instants are not in the operator record, so none is stated here.
- **Read-back.** `0380`: the operator's independent read-back was captured at 00:14:56Z on 2026-11-27: 290 history rows, `0380` once, EXECUTE for signed-in users only with the exact ACL, sealed bodies, the catalog equal to the sealed post-`0380` fingerprint, no receptionist account. `0382`: captured at 00:32:35Z: 291 history rows, `0382` once, the two closed functions executable by no role, the `0380` bodies unchanged, the catalog equal to the sealed post-`0382` fingerprint. All checks passed.
- **Declared hosted maximum.** Stays `0386`. `0380` and `0382` are declared in `hosted_out_of_order` and no longer appear in any `unhosted_below` list.
- **Not applied.** `0384`, `0319` and `0375`.
- **24-hour read.** PENDING for each, separate records.
- **Not done by this record.** Applying any other migration, activating reception, and any studio, seat or flag change.

### The 0386 apply (facts as recorded by the operator, 2026-11-26; operator record `01-ops/ROLES-DECISIONS-LOG.md`)

- **What it is.** `0386_export_treatment_setup_readings.sql`: the studio data export records one more archive file, `treatment_setup_readings.csv` (the machine-native readings, for example xCell Pur MultiPlex). It replaces one function, `record_studio_export_audit_governed`, with the `0325` body plus exactly one new entry in its archive file map. The function's grants are unchanged (`service_role` only, revoked from `public`, `anon` and `authenticated`). It changes no row and no table.
- **Approval.** The owner approved the apply of `0386` only, for this exact sealed package (seal `2ab35495`), after a dry run that listed exactly `0386`.
- **Apply.** One plain push of `0386` only (no `--include-all`: `0386` is above the previous hosted maximum `0385`), from a stage bundle of 289 files, never from the repository tree. The push ran at 23:40:16Z. The application change that writes the new export file ships after this apply, as a separate release.
- **Read-back (2026-11-26, client side 23:40:19Z; operator independent read 23:41:21Z).** All checks passed. The reconcile completed. The operator's independent read-only check gave 289 history rows, maximum `0386`, the export audit command executable by `service_role` only, and the catalog as expected after `0386`.
- **Declared hosted maximum.** Advanced from `0385` to `0386` in `migration-state.json` by this record, from the operator record only. `0386` is declared in a `0386` row of `hosted_out_of_order` whose `unhosted_below` is the `0385` row's list (nothing below was applied by this change). The `0386` file and its rollback are added to the tree by this record, byte for byte the sealed package (sha256 `24e54277b59a037b6424ffc30e7157bf4e2caca8456de6998c83c260df871b58`), because a record that declares a hosted migration the repository does not contain is refused by the consistency check.
- **Not applied.** `0380`, `0382`, `0384`, `0319` and `0375`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: one 24-hour read-only check, due at or after 2026-11-27T23:41Z, is a separate record.
- **Not done by this record.** Applying any other migration, shipping the application change that writes the new export file, and activating reception or fees.


### The 0390 and 0391 apply (facts as recorded by the operator, 2026-11-27; operator records `01-ops/RECORD-0390-APPLIED-20261127.md` and `01-ops/RECORD-0391-APPLIED-20261127.md`)

- **0390.** `0390_front_desk_rollout_and_seats.sql` (front desk rollout row and seats). Approved by the owner for seal `1a63694e`, one plain push, APPLIED+VERIFIED; the operator's independent read-back passed at 2026-11-27T00:47:43Z (292 history rows, maximum `0390`). Nothing was activated: no seat granted, Front Desk not enabled for any studio. Its file is **not** in this tree (it belongs to a separate change), so it is declared in `hosted_without_repo_file` with the operator record above.
- **0391.** `0391_retire_direct_public_lead_inserts.sql` (applied sha256 `be224e8710c64632e65c32f7be68ba314d1479df5ce3d6d8017148d3a336e2e0`; repository sha256 `d7d59d987d173cdc6a08fd64f5f577ac614bd73d214c40a7b882ac34512972a2`, see *Repository bytes differ from the applied bytes* below): drops the two old anonymous insert policies on `demo_requests` and `waitlist` and revokes every table privilege on both from `public`, `anon` and `authenticated`; the two service-role lead commands are untouched. Approved by the owner for seal `2f89a354`, one plain push of that single file (no `--include-all`: above the previous hosted maximum `0390`), from a stage bundle of 293 files, never from the repository tree. APPLIED+VERIFIED: five read-back checks between 17:20:20Z and 17:20:23Z on 2026-11-27, the reconcile finished, and the operator's independent read-back (293 history rows, maximum `0391`, no policy on either table, no insert privilege for `anon` or `authenticated`). Live checks passed: an empty direct insert as the public key was refused (HTTP 401, 42501) on both tables, and one real `/demo` submission saved one lead and one alert.
- **Declared hosted maximum.** Advanced from `0386` to `0391` in `migration-state.json` by this record, from the operator records only. `0391` is declared in a `0391` row of `hosted_out_of_order` whose `unhosted_below` is `0387`, `0388` and `0389` (not applied, files not in this tree); `0390` is declared in `hosted_without_repo_file`. The `0391` file and its rollback (sha256 `b6f64216b54a3fedcd73a92e68c9ca54442a81709ef05ed9da418b7305e12ddd`, emergency only: it re-opens public inserts; the rollback is byte for byte the sealed one) are added by this record, together with the test changes that retire the by-design anonymous-insert pins. The `0391` file is NOT byte for byte the applied file; see the next item.
- **Repository bytes differ from the applied bytes.** The bytes production RAN (sha256 be224e8710c64632e65c32f7be68ba314d1479df5ce3d6d8017148d3a336e2e0) are NOT the bytes in this tree (sha256 d7d59d987d173cdc6a08fd64f5f577ac614bd73d214c40a7b882ac34512972a2). The repository file differs by exactly one line, the lead-alert guard: production ran `if v_first is null then` (refuse when no lead alert exists), and the repository file reads `if v_first is null and (exists (select 1 from public.demo_requests) or exists (select 1 from public.waitlist)) then` (refuse only when leads exist but no alert proves the RPC path). The applied form cannot pass on an empty database, because 0213 creates platform_lead_alerts with no rows, so a fresh chain failed at 0391; the repository form lets an empty database proceed and still refuses leads with no alert. Production at apply time held 10 leads and 1 alert, so both forms pass there and the result in production is the same; every other precondition, statement and self-check is byte-identical, and the rollback is unchanged. The repository bytes were not applied to production. A DB test (`tests/db/retire-direct-lead-inserts-guard.db.test.ts`) pins the three outcomes: leads with no alert refuse with `23514` and change nothing; leads with an alert proceed; no leads proceed.
- **Not applied.** `0387`, `0388`, `0389`, `0392` to `0397`, `0319`, `0375` and `0384`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for `0391`: due 2026-11-28T17:20Z, a separate record.
- **Not done by this record.** Applying anything, or re-verifying either apply.

### The 0398 apply (facts as recorded by the operator, 2026-11-28; operator record `01-ops/RECORD-0398-APPLIED-20261128.md`)

- **What it is.** `0398_studio_portal_presentations.sql` (sha256 `5a6c4af7…`): adds the table `studio_portal_presentations` (optional studio portal copy; draft and published, owner-read policy, `service_role` may read only `studio_id` and `published`) and the command `edit_studio_portal_presentation`, executable by `authenticated` only. It changes no existing row and table, and backfills nothing. Studios keep the classic portal until the server-only allow-list names them.
- **Apply.** One plain push of `0398` only (no `--include-all`: above the previous hosted maximum `0391`), approved by the owner for the exact sealed package, from a stage bundle, never from the repository tree. APPLIED+VERIFIED: the owner's read-back ran 2026-11-28T01:41:05-01:41:08Z and the operator's independent read-back at 01:46Z passed (294 history rows, maximum `0398`, `0398` once).
- **Declared hosted maximum.** Advanced from `0391` to `0398` in `migration-state.json` by this record. `0398` is declared in a `0398` row of `hosted_out_of_order` whose `unhosted_below` is `0387`, `0388`, `0389` and `0392` to `0397` (not applied; their reservation markers are removed by this record, as they sit below the hosted maximum).
- **Not applied.** `0387`-`0389`, `0392`-`0397`, `0319`, `0375` and `0384`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: due at or after 2026-11-29T01:41Z, a separate record.
- **Not done by this record.** Enrolling any studio in the redesign, or applying anything else.

### The Stripe batch PKG-STRIPE (0437, 0444, 0445, then 0438), applied 2026-12-13

The owner signed the batch approval at 2026-12-13T00:00:06Z for batch seal `c9a1002c820cd9923350936e800bacdf06d0999bb20dadcdae56f5f967e72279` and ran PKG-STRIPE stages 45 to 48 through hone-migrate (runner batch-2-r2, SHA256SUMS `cb758b91…`, stages file `e344fc84…`; batch summary 20261213T001022Z UTC), in the order `0437`, `0444`, `0445`, `0438`. All four sit below the hosted maximum `0454`, so each was pushed with `--include-all`, each stage in its own bundle. Every stage APPLIED+VERIFIED with its pins equal to the sealed values. The runner's final reconcile at 2026-12-13T00:25:37Z (client side) gave 323 history rows, maximum `0454`, version-list md5 `7a4ec06f64f54c91757c82b59a0bdc1d` and public catalog `ALL|5407|4b067332e43ab5806829555ce7e15463`. An independent read-only check by OPS at 00:26:44Z gave 323 history rows, maximum `0454`, the same version-list md5 (comma-joined), rows `0437`, `0438`, `0444` and `0445` present, the table `studio_booking_page_reviews` present, the charge-attempt status trigger present, `self_serve_open` false, 0 welcome rows and 0 signup attempts. The hosted maximum stays `0454`. Nothing was switched on: the application code of `0437`, `0444` and `0445` is not on main, paid signup stays disabled (its flag is unset), and no application merge, live charge or activation happened. The 24-hour read is due at 2026-12-14T00:25:37Z, a separate record. The per-stage records follow, newest first.

### The 0438 apply (facts as recorded by the operator, 2026-12-13; operator record `01-ops/RECORD-0438-APPLIED-20261213.md`)

- **What it is.** `0438_charge_attempt_status_transitions.sql` (from main, #2128, HON-167): a charge attempt's status only moves forward. Stage 48 of PKG-STRIPE, the last stage of the batch.
- **Approval.** The owner's signed batch approval naming seal `c9a1002c…`.
- **Apply.** One `db push --include-all` of exactly that file from its own bundle, because it sits below `0454`. APPLIED+VERIFIED, pins equal to the sealed values.
- **Read-back.** The batch read-back above; the independent check found row `0438` and the charge-attempt status trigger present.
- **Declared.** Its file is in this tree, so it gains a `0438` row of `hosted_out_of_order` for the numbers still unhosted below it, and is removed from every `unhosted_below` list.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-14T00:25:37Z, a separate record.
- **Not done by this record.** Activating anything, or any live charge.

### The 0445 apply (facts as recorded by the operator, 2026-12-13; operator record `01-ops/RECORD-0445-APPLIED-20261213.md`)

- **What it is.** `0445_owner_subscription_notice_claim.sql` (from #2153, which merges into #1878's branch, not main): subscription notices go to each studio owner. Stage 47 of PKG-STRIPE.
- **Approval.** The owner's signed batch approval naming seal `c9a1002c…`.
- **Apply.** One `db push --include-all` of exactly that file from its own bundle, because it sits below `0454`. APPLIED+VERIFIED, pins equal to the sealed values.
- **Read-back.** The batch read-back above; the independent check found row `0445` present.
- **Declared.** Its file is not in this tree, so it is declared in `hosted_without_repo_file` and removed from every `unhosted_below` list. The change that brings its file to main moves it to `hosted_out_of_order`, as #1924 did for `0403`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-14T00:25:37Z, a separate record.
- **Not done by this record.** Merging its application code, or activating anything.

### The 0444 apply (facts as recorded by the operator, 2026-12-13; operator record `01-ops/RECORD-0444-APPLIED-20261213.md`)

- **What it is.** `0444_paid_signup_studio_country.sql` (from #2147, which merges into #1878's branch, not main): paid signup asks for Canada or the United States. Stage 46 of PKG-STRIPE.
- **Approval.** The owner's signed batch approval naming seal `c9a1002c…`.
- **Apply.** One `db push --include-all` of exactly that file from its own bundle, because it sits below `0454`. APPLIED+VERIFIED, pins equal to the sealed values.
- **Read-back.** The batch read-back above; the independent check found row `0444` present.
- **Declared.** Its file is not in this tree, so it is declared in `hosted_without_repo_file` and removed from every `unhosted_below` list. The change that brings its file to main moves it to `hosted_out_of_order`, as #1924 did for `0403`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-14T00:25:37Z, a separate record.
- **Not done by this record.** Merging its application code, or activating anything; paid signup stays disabled.

### The 0437 apply (facts as recorded by the operator, 2026-12-13; operator record `01-ops/RECORD-0437-APPLIED-20261213.md`)

- **What it is.** `0437_paid_signup_team_invitations_and_page_review.sql` (from #2112, which merges into #1878's branch, not main): team invitations no longer block a purchase, and the table `studio_booking_page_reviews` for reviewing self-serve booking pages. Stage 45 of PKG-STRIPE, the first stage of the batch.
- **Approval.** The owner's signed batch approval naming seal `c9a1002c…`.
- **Apply.** One `db push --include-all` of exactly that file from its own bundle, because it sits below `0454`. APPLIED+VERIFIED, pins equal to the sealed values.
- **Read-back.** The batch read-back above; the independent check found row `0437` and the table `studio_booking_page_reviews` present.
- **Declared.** Its file is not in this tree, so it is declared in `hosted_without_repo_file` and removed from every `unhosted_below` list. The change that brings its file to main moves it to `hosted_out_of_order`, as #1924 did for `0403`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-14T00:25:37Z, a separate record.
- **Not done by this record.** Merging its application code, or activating anything; paid signup stays disabled.

### The 0454 apply (facts as recorded by the operator, 2026-12-11; operator receipt `01-ops/day-20261207/migrations/0454-APPLY-RECEIPT-20261211.md`)

- **What it is.** `0454_export_client_intake_forms.sql` (sealed sha256 `ea45b197…`, seal `d2e5ae98…`; equal to this tree's file): the studio export audit command's file map gains `client_intake_forms.csv` (HON-224, #2206). It replaces one function body (the `0386` body plus one map entry) and restates its grants, service_role only. No table, column, index or data change. Package stage 42, an emergency stage on its own.
- **Why.** #2206 merged and deployed before `0454` was applied. The deployed application writes `client_intake_forms.csv` into the studio data export, and the hosted `0386` map refused that file, so every studio data export failed at the audit step until this apply.
- **Approval.** The owner ran the sealed PKG-0454-EMERGENCY stage 42 through hone-migrate with the one-stage phrase naming seal `d2e5ae98…`, released by OPS. The permissions check before the stage equalled the pinned value (1585 entries, `f8e18099…`).
- **Apply.** One plain `db push` of exactly that file (run 20261211T204702Z UTC). APPLIED+VERIFIED; the runner reconciled the record (20:49:45Z, client side).
- **Read-back.** Sealed read-back OVERALL PASS (20:49:39Z to 20:49:44Z, client side). Independent read-only check just after: 319 history rows, max `0454`, `0454` exactly once, version-list md5 `bf03af02409482a31eb587ec04d84e93`, the audit command's body md5 `7caf62f71ef0d2072f9896494fdb11ff` (the file's own after-check value), EXECUTE for service_role only, public catalog `ALL|5384|547e257b3f482cb89e45cbadcdde103d`, permissions 1585 entries / `f8e18099d278329c45da159532f8c1fa` (unchanged). `0384`, `0438`, `0442`, `0443`, `0447`, `0451` and `0453` are not applied.
- **Declared.** Its file is in this tree; it is the new hosted maximum. `0442` to `0453` are declared unhosted below it in the `0454` row of `hosted_out_of_order`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **Live together.** #2206's application change and `0454` are now both live.
- **Owner check and fallback.** The owner's export acceptance passed on a synthetic test studio: the export completed, the archive passed its integrity check, and `client_intake_forms.csv` is in it and listed in its manifest. #2216, the draft fallback revert of #2206, was closed without merging. Remaining export completeness work is tracked separately.
- **24-hour read.** PENDING: due at or after 24 hours after the push, a separate record.
- **Not done by this record.** Applying anything else: `0447` stays HELD.

### Batch 2 of the 7 Dec order (0433, 0436, 0440, 0441, then 0435), applied 2026-12-10

The owner ran PKG-0433-TAIL stages 12, 19, 23, 24 and 40 as one batch through hone-migrate (run apply-20261210T010231Z UTC), in the order `0433`, `0436`, `0440`, `0441`, `0435`, from 313 rows / `0432` to 318 rows / `0441`. Every stage APPLIED+VERIFIED with the sealed pins and was reconciled by the runner; the last push (`0435`) was at 01:15:44Z (client side). The runner's final read gave 318 history rows, maximum `0441`, `0435` exactly once, version-list md5 `979f21590c9cdcbbe304060e03cace4f` and public catalog `ALL|5384|672556058f57f923b2614c7bfa07fd22`. An independent read-only check afterwards gave the same history (318 rows, maximum `0441`, the same md5, `0435` once), the same catalog (the sealed post-`0435` pin) and the permissions fingerprint the runner pins for that state (1585 entries, `f8e18099d278329c45da159532f8c1fa`). Nothing was switched on. `0442` and `0447` are in this tree and NOT applied. Operator receipt `01-ops/day-20261207/migrations/BATCH-2-APPLY-RECEIPT-20261210.md`. The per-stage records follow, newest first.

### The 0435 apply (facts as recorded by the operator, 2026-12-10; operator receipt `01-ops/day-20261207/migrations/BATCH-2-APPLY-RECEIPT-20261210.md`)

- **What it is.** `0435_machine_switches.sql` (sealed sha256 `e6206541…`, seal `ca305706…`; equal to this tree's file): the studio machine switches of #1780, renumbered from the unapplied `0419` so it runs after `0432`. Package stage 40 (row 18 of the 7 Dec order), part of batch 2.
- **Approval.** The owner ran batch 2 (the sealed PKG-0433-TAIL stages 12, 19, 23, 24 and 40) through hone-migrate with one batch phrase naming batch seal `a7ae0a45…`, released by OPS after batch 1's 24-hour read passed. The permissions check before `0433` equalled the pinned value (1557 entries, `f77a5987…`).
- **Apply.** One `db push --include-all` (below `0436`) of exactly that file at 2026-12-10T01:15:44Z (client side), the last stage of the batch. APPLIED+VERIFIED; its apply-time checks passed (3 of 3); the runner reconciled the record (RECONCILE-2026-12-10T01:15:51Z).
- **Read-back.** Sealed read-back passed with the sealed pins; the batch's final state is recorded above.
- **Declared.** Its file is in this tree. It sits below the hosted maximum `0441` and is declared in a `0435` row of `hosted_out_of_order`; history holds it exactly once.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-11T01:15:44Z (24 hours after the `0435` push), a separate record.
- **Not done by this record.** Activating anything: the `0433` invite-only Auth hook stays OFF in hosted Auth, and the `0435` machine rollout mode is `off`.

### The 0441 apply (facts as recorded by the operator, 2026-12-10; operator receipt `01-ops/day-20261207/migrations/BATCH-2-APPLY-RECEIPT-20261210.md`)

- **What it is.** `0441_team_invitations_final.sql` (sealed sha256 `d5329dc5…`, seal `a687c2bc…`; equal to this tree's file): a team invitation is final once accepted or revoked. Stage 24 of the 7 Dec order, part of batch 2.
- **Approval.** The owner ran batch 2 (the sealed PKG-0433-TAIL stages 12, 19, 23, 24 and 40) through hone-migrate with one batch phrase naming batch seal `a7ae0a45…`, released by OPS after batch 1's 24-hour read passed. The permissions check before `0433` equalled the pinned value (1557 entries, `f77a5987…`).
- **Apply.** One plain `db push` of exactly that file. APPLIED+VERIFIED; the runner reconciled the record. The receipt carries no separate push time for this stage.
- **Read-back.** Sealed read-back passed with the sealed pins; the batch's final state is recorded above.
- **Declared.** Its file is in this tree; it is the new hosted maximum.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-11T01:15:44Z (24 hours after the `0435` push), a separate record.
- **Not done by this record.** Activating anything: the `0433` invite-only Auth hook stays OFF in hosted Auth, and the `0435` machine rollout mode is `off`.

### The 0440 apply (facts as recorded by the operator, 2026-12-10; operator receipt `01-ops/day-20261207/migrations/BATCH-2-APPLY-RECEIPT-20261210.md`)

- **What it is.** `0440_consent_signatures_immutable.sql` (sealed sha256 `6b6a7ffe…`, seal `b0f171f0…`; equal to this tree's file): a consent signature cannot change once written. Stage 23 of the 7 Dec order, part of batch 2.
- **Approval.** The owner ran batch 2 (the sealed PKG-0433-TAIL stages 12, 19, 23, 24 and 40) through hone-migrate with one batch phrase naming batch seal `a7ae0a45…`, released by OPS after batch 1's 24-hour read passed. The permissions check before `0433` equalled the pinned value (1557 entries, `f77a5987…`).
- **Apply.** One plain `db push` of exactly that file. APPLIED+VERIFIED; the runner reconciled the record. The receipt carries no separate push time for this stage.
- **Read-back.** Sealed read-back passed with the sealed pins; the batch's final state is recorded above.
- **Declared.** Its file is in this tree.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-11T01:15:44Z (24 hours after the `0435` push), a separate record.
- **Not done by this record.** Activating anything: the `0433` invite-only Auth hook stays OFF in hosted Auth, and the `0435` machine rollout mode is `off`.

### The 0436 apply (facts as recorded by the operator, 2026-12-10; operator receipt `01-ops/day-20261207/migrations/BATCH-2-APPLY-RECEIPT-20261210.md`)

- **What it is.** `0436_studio_identity_guard.sql` (sealed sha256 `28acb4a8…`, seal `ece82e85…`; equal to this tree's file): studio booking links and names that belong to Hone. Stage 19 of the 7 Dec order, part of batch 2.
- **Approval.** The owner ran batch 2 (the sealed PKG-0433-TAIL stages 12, 19, 23, 24 and 40) through hone-migrate with one batch phrase naming batch seal `a7ae0a45…`, released by OPS after batch 1's 24-hour read passed. The permissions check before `0433` equalled the pinned value (1557 entries, `f77a5987…`).
- **Apply.** One plain `db push` of exactly that file. APPLIED+VERIFIED; the runner reconciled the record. The receipt carries no separate push time for this stage.
- **Read-back.** Sealed read-back passed with the sealed pins; the batch's final state is recorded above.
- **Declared.** Its file is in this tree.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-11T01:15:44Z (24 hours after the `0435` push), a separate record.
- **Not done by this record.** Activating anything: the `0433` invite-only Auth hook stays OFF in hosted Auth, and the `0435` machine rollout mode is `off`.

### The 0433 apply (facts as recorded by the operator, 2026-12-10; operator receipt `01-ops/day-20261207/migrations/BATCH-2-APPLY-RECEIPT-20261210.md`)

- **What it is.** `0433_signup_invite_only_hook.sql` (sealed sha256 `18c34596…`, seal `99ddf29c…`; equal to this tree's file): the before-user-created hook function that keeps account creation invite-only at the auth service; the hook is not enabled. Stage 12 of the 7 Dec order, part of batch 2.
- **Approval.** The owner ran batch 2 (the sealed PKG-0433-TAIL stages 12, 19, 23, 24 and 40) through hone-migrate with one batch phrase naming batch seal `a7ae0a45…`, released by OPS after batch 1's 24-hour read passed. The permissions check before `0433` equalled the pinned value (1557 entries, `f77a5987…`).
- **Apply.** One plain `db push` of exactly that file. APPLIED+VERIFIED; its apply-time check passed (1 of 1); the runner reconciled the record. The receipt carries no separate push time for this stage.
- **Read-back.** Sealed read-back passed with the sealed pins; the batch's final state is recorded above.
- **Declared.** Its file is in this tree.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-11T01:15:44Z (24 hours after the `0435` push), a separate record.
- **Not done by this record.** Activating anything: the `0433` invite-only Auth hook stays OFF in hosted Auth, and the `0435` machine rollout mode is `off`.

### Batch 1 of the 7 Dec order (0389 to 0432), applied 2026-12-09

The owner ran stages 3 to 10 as one batch through hone-migrate (run 20261209T000715Z UTC), from 305 rows / `0408` to 313 rows / `0432`. Every stage APPLIED+VERIFIED with the sealed pins; the batch finished at 00:27:18Z (client side). An independent read-only check afterwards gave 313 history rows, maximum `0432`, version-list md5 `49f64920267e37de7ea05e91823a5f07` (the sealed post-`0432` pin) and the permissions fingerprint the runner pins for that state (1557 entries, `f77a5987…`). The per-stage records follow, newest first.

### The 0432 apply (facts as recorded by the operator, 2026-12-09; operator record `01-ops/RECORD-0432-APPLIED-20261209.md`)

- **What it is.** `0432_studio_taxes.sql` (sealed sha256 `c4c15869…`, from main (#2035); equal to this tree's file): the studio taxes foundation. Global stage 10 of the 7 Dec order, part of batch 1 (stages 3 to 10).
- **Approval.** The owner approved batch 1 (seals of stages 3 to 10) and ran it through hone-migrate (#2159) with one batch phrase. The permissions check before stage 3 equalled the pinned value.
- **Apply.** One `db push` plain of exactly that file at 2026-12-09T00:27:13Z (client side); the dry run listed exactly that file. APPLIED+VERIFIED; the runner reconciled the record.
- **Read-back.** Sealed read-back OVERALL PASS, 58 derived checks ok; 313 history rows, maximum `0432`, version-list md5 `49f64920267e37de7ea05e91823a5f07`, public catalog `ALL|5308|933c6fd86a7a77851aa7ce9af9f0639a`, all equal to the sealed pins.
- **Declared.** Its file is in this tree; it is the new hosted maximum.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-10T00:27Z (24 hours after the `0432` push), a separate record.
- **Not done by this record.** Activating anything; paid signup stays off and no studio tax is configured.

### The 0430 apply (facts as recorded by the operator, 2026-12-09; operator record `01-ops/RECORD-0430-APPLIED-20261209.md`)

- **What it is.** `0430_paid_signup_another_studio_and_period_end_cancel.sql` (sealed sha256 `bba3e989…`, from #1878): paid signup for another studio, and cancelling at the period end. Global stage 9 of the 7 Dec order, part of batch 1 (stages 3 to 10).
- **Approval.** The owner approved batch 1 (seals of stages 3 to 10) and ran it through hone-migrate (#2159) with one batch phrase. The permissions check before stage 3 equalled the pinned value.
- **Apply.** One `db push` plain of exactly that file at 2026-12-09T00:25:45Z (client side); the dry run listed exactly that file. APPLIED+VERIFIED; the runner reconciled the record.
- **Read-back.** Sealed read-back OVERALL PASS, 48 derived checks ok; 312 history rows, maximum `0430`, version-list md5 `686eca6aa3a35378acb0e98f8fa9dcb7`, public catalog `ALL|5213|662ae2be3a27b344297fdcf8f98eaf4c`, all equal to the sealed pins.
- **Declared.** Its file is not in this tree (#1878 is not merged), so it is declared in `hosted_without_repo_file` and removed from every `unhosted_below` list.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-10T00:27Z (24 hours after the `0432` push), a separate record.
- **Not done by this record.** Activating anything; paid signup stays off and no studio tax is configured.

### The 0424 apply (facts as recorded by the operator, 2026-12-09; operator record `01-ops/RECORD-0424-APPLIED-20261209.md`)

- **What it is.** `0424_paid_signup_one_studio_rules.sql` (sealed sha256 `de20a27a…`, from #1878): the one-studio rules for paid signup. Global stage 8 of the 7 Dec order, part of batch 1 (stages 3 to 10).
- **Approval.** The owner approved batch 1 (seals of stages 3 to 10) and ran it through hone-migrate (#2159) with one batch phrase. The permissions check before stage 3 equalled the pinned value.
- **Apply.** One `db push` plain of exactly that file at 2026-12-09T00:24:13Z (client side); the dry run listed exactly that file. APPLIED+VERIFIED; the runner reconciled the record.
- **Read-back.** Sealed read-back OVERALL PASS, 19 derived checks ok; 311 history rows, maximum `0424`, version-list md5 `69aacf3de84f06d70787e54346826ab0`, public catalog `ALL|5166|c25095e1611d487f305588232e5cf513`, all equal to the sealed pins.
- **Declared.** Its file is not in this tree (#1878 is not merged), so it is declared in `hosted_without_repo_file` and removed from every `unhosted_below` list.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-10T00:27Z (24 hours after the `0432` push), a separate record.
- **Not done by this record.** Activating anything; paid signup stays off and no studio tax is configured.

### The 0416 apply (facts as recorded by the operator, 2026-12-09; operator record `01-ops/RECORD-0416-APPLIED-20261209.md`)

- **What it is.** `0416_public_practitioner_choice.sql` (sealed sha256 `4830e4ec…`, from main (#1966); equal to this tree's file): the public practitioner choice. Global stage 7 of the 7 Dec order, part of batch 1 (stages 3 to 10).
- **Approval.** The owner approved batch 1 (seals of stages 3 to 10) and ran it through hone-migrate (#2159) with one batch phrase. The permissions check before stage 3 equalled the pinned value.
- **Apply.** One `db push` plain of exactly that file at 2026-12-09T00:22:46Z (client side); the dry run listed exactly that file. APPLIED+VERIFIED; the runner reconciled the record.
- **Read-back.** Sealed read-back OVERALL PASS, 7 derived checks ok; 310 history rows, maximum `0416`, version-list md5 `5c17ca6d25b8cb7661059915aa3378d9`, public catalog `ALL|5151|642d9042a936a141efaf99d0edcea263`, all equal to the sealed pins.
- **Declared.** Its file is in this tree.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-10T00:27Z (24 hours after the `0432` push), a separate record.
- **Not done by this record.** Activating anything; paid signup stays off and no studio tax is configured.

### The 0413 apply (facts as recorded by the operator, 2026-12-09; operator record `01-ops/RECORD-0413-APPLIED-20261209.md`)

- **What it is.** `0413_studio_signup_alerts.sql` (sealed sha256 `f09d95a2…`, from #1878): studio signup alerts. Global stage 6 of the 7 Dec order, part of batch 1 (stages 3 to 10).
- **Approval.** The owner approved batch 1 (seals of stages 3 to 10) and ran it through hone-migrate (#2159) with one batch phrase. The permissions check before stage 3 equalled the pinned value.
- **Apply.** One `db push` plain of exactly that file at 2026-12-09T00:21:17Z (client side); the dry run listed exactly that file. APPLIED+VERIFIED; the runner reconciled the record.
- **Read-back.** Sealed read-back OVERALL PASS, 18 derived checks ok; 309 history rows, maximum `0413`, version-list md5 `b78ca30283e78e2639527cfc7468530f`, public catalog `ALL|5149|8516d3fc079cb07eaec6696a110ba82f`, all equal to the sealed pins.
- **Declared.** Its file is not in this tree (#1878 is not merged), so it is declared in `hosted_without_repo_file` and removed from every `unhosted_below` list.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-10T00:27Z (24 hours after the `0432` push), a separate record.
- **Not done by this record.** Activating anything; paid signup stays off and no studio tax is configured.

### The 0407 apply (facts as recorded by the operator, 2026-12-09; operator record `01-ops/RECORD-0407-APPLIED-20261209.md`)

- **What it is.** `0407_release_hone_checkout_generation.sql` (sealed sha256 `9936d036…`, from #1878): releasing a Hone checkout generation. Global stage 5 of the 7 Dec order, part of batch 1 (stages 3 to 10).
- **Approval.** The owner approved batch 1 (seals of stages 3 to 10) and ran it through hone-migrate (#2159) with one batch phrase. The permissions check before stage 3 equalled the pinned value.
- **Apply.** One `db push` --include-all (below `0408`) of exactly that file at 2026-12-09T00:19:50Z (client side); the dry run listed exactly that file. APPLIED+VERIFIED; the runner reconciled the record.
- **Read-back.** Sealed read-back OVERALL PASS, 2 derived checks ok; 308 history rows, maximum `0408`, version-list md5 `c705f41e50c2c670d5758b2890257e1f`, public catalog `ALL|5128|d69fd31d733c4b1f52872b8cf3029e0c`, all equal to the sealed pins.
- **Declared.** Its file is not in this tree (#1878 is not merged), so it is declared in `hosted_without_repo_file` and removed from every `unhosted_below` list.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-10T00:27Z (24 hours after the `0432` push), a separate record.
- **Not done by this record.** Activating anything; paid signup stays off and no studio tax is configured.

### The 0406 apply (facts as recorded by the operator, 2026-12-09; operator record `01-ops/RECORD-0406-APPLIED-20261209.md`)

- **What it is.** `0406_subscription_cancel_keeps_pending_change.sql` (sealed sha256 `fd064aac…`, from #1878): a subscription cancel keeps the pending change. Global stage 4 of the 7 Dec order, part of batch 1 (stages 3 to 10).
- **Approval.** The owner approved batch 1 (seals of stages 3 to 10) and ran it through hone-migrate (#2159) with one batch phrase. The permissions check before stage 3 equalled the pinned value.
- **Apply.** One `db push` --include-all (below `0408`) of exactly that file at 2026-12-09T00:18:20Z (client side); the dry run listed exactly that file. APPLIED+VERIFIED; the runner reconciled the record.
- **Read-back.** Sealed read-back OVERALL PASS, 2 derived checks ok; 307 history rows, maximum `0408`, version-list md5 `a94d6860c8dd32c1ced04b5756941059`, public catalog `ALL|5127|9ce3f986266a4d633a587ba00ca39324`, all equal to the sealed pins.
- **Declared.** Its file is not in this tree (#1878 is not merged), so it is declared in `hosted_without_repo_file` and removed from every `unhosted_below` list.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-10T00:27Z (24 hours after the `0432` push), a separate record.
- **Not done by this record.** Activating anything; paid signup stays off and no studio tax is configured.

### The 0389 apply (facts as recorded by the operator, 2026-12-09; operator record `01-ops/RECORD-0389-APPLIED-20261209.md`)

- **What it is.** `0389_subscription_self_service.sql` (sealed sha256 `0f1ea19b…`, from #1878): subscription self service. Global stage 3 of the 7 Dec order, part of batch 1 (stages 3 to 10).
- **Approval.** The owner approved batch 1 (seals of stages 3 to 10) and ran it through hone-migrate (#2159) with one batch phrase. The permissions check before stage 3 equalled the pinned value.
- **Apply.** One `db push` --include-all (below `0408`) of exactly that file at 2026-12-09T00:16:49Z (client side); the dry run listed exactly that file. APPLIED+VERIFIED; the runner reconciled the record.
- **Read-back.** Sealed read-back OVERALL PASS, 36 derived checks ok; 306 history rows, maximum `0408`, version-list md5 `b533ec0468ae6b03b99fa6609e1472be`, public catalog `ALL|5127|6ff4439808e4b2cde8c78c7e70ef5ffa`, all equal to the sealed pins.
- **Declared.** Its file is not in this tree (#1878 is not merged), so it is declared in `hosted_without_repo_file` and removed from every `unhosted_below` list.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING for the batch: due at or after 2026-12-10T00:27Z (24 hours after the `0432` push), a separate record.
- **Not done by this record.** Activating anything; paid signup stays off and no studio tax is configured.

### The 0388 apply (facts as recorded by the operator, 2026-12-07; operator record `01-ops/RECORD-0388-APPLIED-20261207.md`)

- **What it is.** `0388_subscription_team_seats.sql` (sealed sha256 `aaad9ef4…`, the bytes of #1878 at its frozen head `1649836608c`): team seat limits for paid plans. It adds the column `hone_signup_attempts.seat_revision` (default 0), the seat-count function, the owner's seat read `my_hone_team_seats` (executable by `authenticated` only), and six deferred seat checks on `practitioners`, `pending_invitations` and `hone_signup_attempts`. Each check acts only for a studio that has a paid signup; production has none, so nothing is refused. It writes no row and switches nothing on. It is stage 2 of the ten-stage order of 2026-12-07.
- **Approval.** The owner approved this exact sealed package (seal `ba126055…`) for `0388` only, run through the operator one-shot runner that ran the sealed blocks unchanged. The read-only parity check passed before the release (304 rows, maximum `0408`, `0387` present).
- **Apply.** One `db push --include-all` of exactly that file at 2026-12-07T21:26:58Z (client side), from a stage bundle of 305 files, never from the repository tree, because `0388` sits below the hosted maximum `0408`. APPLIED+VERIFIED; the runner reconciled the record.
- **Read-back.** The runner read-backs (21:26:58Z to 21:27:00Z and 21:27:00Z to 21:27:11Z) both passed. The operator's independent read-only check (21:28:12Z to 21:28:27Z) gave 305 history rows, maximum `0408`, `0388` present once, version-list md5 `717ac599fa7071b426ca7f9705f953fa`, public catalog `ALL|5103|634eaf9696bcbf26e7541ced0a0c2f8f`, and all 7 derived read-back checks ok.
- **Declared hosted maximum.** Stays `0408`. The `0388` file is not in this tree, so `0388` is declared in `hosted_without_repo_file`, as `0387` is, and no longer appears in any `unhosted_below` list.
- **Not applied.** `0389`, `0392`, `0395` to `0397`, `0405` to `0407`, `0319`, `0375`, `0384` and every later stage of the 2026-12-07 order.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: due at or after 2026-12-08T21:27Z, a separate record.
- **Not done by this record.** Merging or deploying #1878, or activating anything.

### The 0387 apply (facts as recorded by the operator, 2026-12-07; operator record `01-ops/RECORD-0387-APPLIED-20261207.md`)

- **What it is.** `0387_sandbox_subscription_signup.sql` (sealed sha256 `57f71e56…`, the bytes of #1878 at its frozen head `1649836608c`): the database side of paid signup. It adds four tables (signup attempts, billing events, renewal invoices, subscription notices), the service-role commands #1878's application will call, the owner's billing-status read, and two checks before a new booking and a new chart session that refuse only when a studio has a renewal invoice unpaid for more than 7 days. The tables start empty, so nothing is refused. It writes no row and switches nothing on: paid self-serve signup stays off. It is stage 1 of the ten-stage order of 2026-12-07.
- **Approval.** The owner approved this exact sealed package (seal `30701515…`) for `0387` only, run through the operator one-shot runner that ran the sealed blocks unchanged. The read-only parity check passed before the release; Part A was all true at 303 rows and maximum `0408`; the dry run listed exactly `0387`.
- **Apply.** One `db push --include-all` of exactly that file at 2026-12-07T21:08:09Z (client side), from a stage bundle of 304 files, never from the repository tree, because `0387` sits below the hosted maximum `0408`. APPLIED+VERIFIED; the runner reconciled the record.
- **Read-back.** The runner read-backs at 21:08:10Z and 21:08:12Z both passed. The operator's independent read-only check (21:09:47Z to 21:10:01Z) gave 304 history rows, maximum `0408`, `0387` present once, version-list md5 `af289787b500fef9d86e7ac58ec57cad`, public catalog `ALL|5087|97cc272c9ca67e2b444f6613b6500990`, and all 61 derived read-back checks ok.
- **Declared hosted maximum.** Stays `0408`. The `0387` file is not in this tree (#1878 is not merged), and a `hosted_out_of_order` row requires a repository file, so `0387` is declared in `hosted_without_repo_file`, as `0390` was. It no longer appears in any `unhosted_below` list. When #1878 merges with byte-identical `0387`, a later record moves it to a `hosted_out_of_order` row.
- **Not applied.** `0388`, `0389`, `0392`, `0395` to `0397`, `0405` to `0407`, `0319`, `0375`, `0384` and every later stage of the 2026-12-07 order.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: due at or after 2026-12-08T21:08Z, a separate record.
- **Not done by this record.** Merging or deploying #1878, or activating anything (self-service checkout, billing, SMS and every other switch stay off).

### The 0408 apply (facts as recorded by the operator, 2026-12-04)

- **What it is.** `0408_portal_redesign_default.sql` (up sha256 `9b9b94587ea57eba925884db4f8d0bcfbe688065fcb369bf236fd10d6328a605`; down sha256 `837dbc22f67c255b718cd1b4cee0359f5c7e31d3c17bb8391aa5e5d1c3fd9bed`), carried by #1940: the redesigned client portal becomes the default. It adds `studio_portal_presentations.classic` (backfilled true where no copy was published, so existing rows keep what their clients see), a check that a classic row holds no published copy, a `service_role` column grant for that switch only, and redefines `edit_studio_portal_presentation`. The rollback restores the `0398` command. Its file is in this tree.
- **Approval.** Explicit per-change authorization naming the sealed package (seal `a1a732ba…`), for `0408` only.
- **Apply.** The operator's sealed one-shot runner made one plain push of exactly `0408` (no `--include-all`: above the previous hosted maximum `0404`) at 17:18:22Z. The read-back was OVERALL PASS.
- **Read-back.** 303 history rows, maximum `0408`, version-list md5 `c12fa4a18ff1668476a385678f857957`, public catalog `ALL|5001|cc8f54ed4978e0b8ac5aafb033c5b14f`. There were 0 portal presentation rows, so 0 rows were backfilled to classic. An independent operator-side read-back matched.
- **Bytes.** The applied up file is byte-identical to `supabase/migrations/0408_portal_redesign_default.sql` at the #1940 head `8fa79ebee`, and to this tree.
- **Declared hosted maximum.** Advanced from `0404` to `0408` in `migration-state.json` by this record. `0408` is declared in a `0408` row of `hosted_out_of_order` whose `unhosted_below` is `0387`, `0388`, `0389`, `0392`, `0395`, `0396`, `0397`, `0405`, `0406` and `0407` (302 rows at `0404`, 303 at `0408`: exactly one migration was added). The `0405`, `0406` and `0407` reservation markers are removed by this record, as they now sit below the hosted maximum; the open changes that hold those numbers remain unapplied.
- **Release.** #1940 merged as `39b80be3c` after the apply; its Vercel production deployment is READY.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **Not done by this record.** Applying anything, or re-verifying the apply.

### The 0404 apply (facts as recorded by the operator, 2026-11-30; operator record `01-ops/RECORD-0404-APPLIED-20261130.md`)

- **What it is.** Migration `0404`, which replaces the four-argument `complete_stripe_account_provisioning` with a five-argument one that saves the connected account and its owning platform in one statement (carried by #1821, merged as `922838fd3`). A call without a platform records `CA`. Its file is in this tree.
- **Approval.** The owner approved this exact sealed package (seal `91d76395…`) for `0404` only.
- **Apply.** Part A preflight was all true (301 rows at `0403`, the old function is the `0103` body with its exact ACL, one function and no five-argument overload, the settings table ACL unchanged). The dry run listed exactly `0404`. One plain `db push` of `0404` only returned exit 0 at 23:28:11Z. The runner read-back was OVERALL PASS twice and the reconcile completed.
- **Independent read.** The operator's read-only check at 23:29:15Z gave 302 history rows, maximum `0404`, version-list md5 `890301bf6702e0b5adf50d561849dfd0` and public catalog `ALL|4999|38f60ab0d18acb0a19582d913870245b`; one function of that name with the five-argument definition md5 `8f2a60209566a3d7876f2f1ec095466e` and ACL postgres plus service_role. At that read, 5 bound accounts and 0 without a platform.
- **Declared hosted maximum.** `0404`, with `0403` declared in `hosted_without_repo_file` until #1924 adds its file; `0401`, `0402` and `0404` have files here. No server-side apply instant was captured; `hosted_applied_at` stays null.
- **Rollback rule.** Roll back the #1821 application first, then run the `0404` down file.
- **24-hour read.** PENDING: due after 23:28Z on 2026-12-01, a separate record.

### The 0403 apply (facts as recorded by the operator, 2026-11-30; operator record `01-ops/RECORD-0403-APPLIED-20261130.md`)

- **What it is.** Migration `0403`, the client note drafts cap function and its trigger (the autosave follow-up to `0399`). Its file is NOT in this tree until its carrier merges, and the canonical record cannot declare a hosted maximum above the repository maximum, so `0403` is recorded here and in the notes of `migration-state.json`, and `hosted_migration_max` stays `0402` until the file arrives. `0401` (applied earlier on 2026-11-30, record `01-ops/RECORD-0401-APPLIED-20261130.md`) is declared there too.
- **Approval.** The owner approved this exact sealed package (seal `0f2ea1a3…`) for `0403` only.
- **Apply.** Part A preflight was all true (300 rows at `0402`, the cap is the `0399` body, trigger attached, 0 live drafts, 0 enabled studios). The dry run listed exactly `0403`. One plain `db push` of `0403` only returned exit 0 at 20:11:27Z. The runner read-back was OVERALL PASS twice (20:11:28Z to 20:11:31Z, and 20:11:32Z to 20:11:56Z) and the reconcile completed.
- **Independent read.** The operator's read-only check at 20:12:49Z gave 301 history rows, maximum `0403`, version-list md5 `658e340349756147f780b128714a098f` and public catalog `ALL|4999|cc4e8f8db908660cce9a4a9b07fe7c9e`; the cap function definition equals the rehearsal re-up, its ACL is postgres-only, the trigger is enabled, and there are 0 drafts and 0 enabled studios. Autosave stays OFF.
- **Declared hosted maximum.** Stays `0402` here (production is at `0403`); the carrier of the `0403` file moves the declaration and adds its `hosted_out_of_order` row.
- **Update with its carrier (#1924).** The `0403` file is now in this tree, so it is no longer declared in `hosted_without_repo_file`; it has a `hosted_out_of_order` row like `0401`, `0402` and `0404` (applied while `0387`, `0388`, `0389`, `0392`, `0395`, `0396` and `0397` were unhosted). `hosted_migration_max` stays `0404`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: due after 20:11Z on 2026-12-01, a separate record.
- **Not done by this record.** Enabling autosave for any studio.

### The 0402 apply (facts as recorded by the operator, 2026-11-30; operator record `01-ops/RECORD-0402-APPLIED-20261130.md`)

- **What it is.** `0402_studio_payment_settings_stripe_platform.sql` (sealed sha256 `21d28a51…`), carried by PR #1821: one nullable column `studio_payment_settings.stripe_platform` with two check constraints (a value is `CA` or `US`; a platform requires an account), and a backfill of every existing account row to `CA`. The application code that routes an existing account by that column ships with #1821.
- **Approval.** The owner approved this exact sealed package (seal `30467d1e…`) for `0402` only.
- **Apply.** Part A preflight was all true: 5 accounts to backfill, no US-jurisdiction studio with an account, table ACL md5 `46875263…` as pinned. The dry run listed exactly `0402`. One plain `db push` of `0402` only returned exit 0 at 16:46:12Z. The runner read-back was OVERALL PASS twice (16:46:13Z to 16:46:16Z, and 16:46:17Z to 16:46:49Z with 5 rows, 5 with an account, 5 CA) and the reconcile completed.
- **Independent read.** The operator's read-only check at 16:47:41Z gave 300 history rows, maximum `0402`, version-list md5 `90a3b92c04eb15d9c5266f61062eacae` and public catalog `ALL|4999|b2703b297237b407cd5d650f5c249588`; `studio_payment_settings` held 5 rows, 5 with an account, platform CA 5, other 0, no account without a platform, and the table ACL was unchanged.
- **Meaning of NULL (clarification; the migration file and its column comment are frozen and say "derive from the studio's verified payment jurisdiction").** In the application, a bound account whose `stripe_platform` is NULL is **CA-owned**: only code from before #1821 binds an account without recording a platform, and that code only ever used the CA platform. This covers accounts bound between the `0402` apply and the #1821 deploy. The jurisdiction chooses a platform only to CREATE a new account when none is bound. Migration `0404` (prepared, not yet applied) makes `complete_stripe_account_provisioning` record the platform in the same statement as the binding, and a legacy four-argument call records CA, so no new NULL binding can be made once it is applied; until then #1821 records the platform through that function's new argument only after `0404` is applied (deploy order: `0404`, then #1821).
- **Declared.** A `0402` row of `hosted_out_of_order`; `0387`-`0389`, `0392` and `0395`-`0397` stay unhosted below it.
- **Rollback rule.** Roll the application back first. Never run the `0402` down file while the code that reads `stripe_platform` is live.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: due after 16:46Z on 2026-12-01, a separate record.
- **Not done by this record.** Deploying #1821 or activating anything.

### The 0400 apply (facts as recorded by the operator, 2026-11-29; operator record `01-ops/RECORD-0400-APPLIED-20261129.md`)

- **What it is.** `0400_visit_payment_followup.sql` (up `13d032a8…`, rollback `6910e1c1…`), carried by PR #1901: the split-payment follow-up that the refund-review flag and the blocking-dependents check use.
- **Approval.** The owner approved this exact sealed package (seal `48ed3cd2…`) for `0400` only.
- **Apply.** The first attempt at 00:46:46Z stopped at the dry run with a password authentication failure (28P01); nothing was pushed. The approved one-shot was then re-run once from 20261129T010225Z. One plain `db push` of exactly `0400` (above the previous hosted maximum `0399`) returned exit 0 at 01:07:57Z. The runner read-back was OVERALL PASS twice (history, objects, grants to `service_role` only, function bodies, catalog), and the reconcile completed. No settings write.
- **Independent read.** The operator's read-only check gave 298 history rows, maximum `0400`, version-list md5 `d372c42c4fe6a1873724148ff96bbe22` and public catalog `ALL|4996|85581eebfdf603d9687fbc989dcf5b08`, with the two changed function bodies equal to the package's measured post-`0400` bodies and no open refund reviews.
- **Declared hosted maximum.** `0400`, declared in a `0400` row of `hosted_out_of_order`; `0387`-`0389`, `0392` and `0395`-`0397` stay unhosted below it.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: due by 2026-11-30T01:08Z, a separate record.
- **Not done by this record.** Activating anything.

### The 0401 apply (facts as recorded by the operator, 2026-11-30; operator record `01-ops/RECORD-0401-APPLIED-20261130.md`)

- **What it is.** `0401_client_note_drafts_budget_stale_save.sql` (up `73eed458…`, rollback `abc21a8d…`), carried by PR #1907 (stacked on #1879): re-creates three functions of `0399`, `client_note_drafts_guard`, `client_note_drafts_clear_on_note` and `client_note_drafts_clear_on_budget`. A Save that names no draft generation ends nothing; a Save ends only the draft whose generation it names, so a newer draft from another tab survives a stale Save, for notes and for the budget. No table, column, grant or row changes. The rollback restores the three `0399` bodies. An earlier revision (seal `3931bf78…`) was withdrawn before any apply. Its file is in this tree (carried by #1907), so `0401` is not declared in `hosted_without_repo_file`.
- **Approval.** The owner approved this exact sealed package (seal `39e38c2c…`) for `0401` only.
- **Apply.** The owner's one-shot pushed at 2026-11-30T16:20:12Z. The runner's first read-back ran 16:20:13Z to 16:20:17Z and was OVERALL PASS; the second ran 16:20:18Z to 16:20:35Z and was OVERALL PASS; the reconcile completed with ALL. No settings write.
- **Independent read.** The operator's read-only read at 2026-11-30T16:21:16Z (pinned CLI 2.102.0, project ref checked): 299 history rows, maximum `0401`, version-list md5 `b07f9b3adf4a126c2dbe0f070974f82d`, public catalog `ALL|4996|438990de70f2e0e3f308902c2823aaae`. The three function bodies read `client_note_drafts_guard` `123642fd`, `client_note_drafts_clear_on_note` `697897aa` and `client_note_drafts_clear_on_budget` `bfaf87af`, equal to the package's measured `0401` bodies. At that read (2026-11-30T16:21:16Z) both draft tables held 0 rows and 0 studios were enabled.
- **Declared hosted maximum.** `0401`, declared in a `0401` row of `hosted_out_of_order`; `0387`-`0389`, `0392` and `0395`-`0397` stay unhosted below it.
- **Autosave.** Stays OFF; no studio is enabled by this record.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: due 2026-12-01T16:20Z, a separate record (`01-ops/tools/0401-24h-read`).
- **Not done by this record.** Activating autosave for any studio, or applying anything else.

### The 0399 apply (facts as recorded by the operator, 2026-11-28; operator record `01-ops/RECORD-0399-APPLIED-20261128.md`)

- **What it is.** `0399_client_note_drafts.sql` (up `315ac868…`, rollback `8c3d613e…`): autosaved client note drafts. Its file is carried by PR #1879 and is in this tree from that merge; until then production's record declared `0399` in `hosted_without_repo_file`, and that row is removed by the merge.
- **Approval.** The owner approved this exact sealed package (seal `90f40567…`) for `0399` only, run through the operator one-shot that ran the sealed blocks unchanged from 20261128T214432Z.
- **Apply and read-back.** APPLIED+VERIFIED; the runner read-back was OVERALL PASS. The operator's independent read gave 297 history rows, maximum `0399`, version-list md5 `6681235a2de295876da1a0b934ad389b` and public catalog `ALL|4996|6ad75ae6479a8fbd65642af25e385a8f`, equal to the sealed expectations.
- **State.** Autosave was OFF at the operator's read: both the drafts table and the enabled-studios table held 0 rows.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: due by 2026-11-29T21:45Z, a separate record.
- **Not done by this record.** Shipping the application change, or activating anything.

### The 0394 apply (facts as recorded by the operator, 2026-11-28; operator record `01-ops/RECORD-0394-APPLIED-20261128.md`)

- **What it is.** `0394_visit_payment_commands.sql` (sealed sha256 `b4fb849b…`): the split-payment and partial-refund commands that use the `0393` ledger.
- **Approval.** The owner approved this exact sealed package (seal `ef4ccff1…`) for `0394` only, run through the operator one-shot wrapper that ran the sealed blocks unchanged, after `0393`. The run started at 20261128T170403Z; the exact push time is in the owner's Mac receipt and is not stated here.
- **Apply.** One `db push --include-all` of exactly that file, because `0394` sits below the hosted maximum `0398` (applied out of order). The runner reconciled the record.
- **Read-back.** The runner read-back was OVERALL PASS (296 rows, `0394` once). The wrapper's extra read-back printed NOT PASS because Supabase rejected the access token format at the prompt: a credential-entry failure in a read-only re-check, not a database result. The operator's independent read-only check gave 296 history rows, maximum `0398`, `0393` and `0394` both present, version-list md5 `4ac929f19fb0425343453576faf519b4` and public catalog `ALL|4928|2e2d6bbaa73aa0badc9e29bfbd3c2499`, equal to the sealed post-`0394` expectations.
- **Declared hosted maximum.** Stays `0398`. `0394` is declared in a `0394` row of `hosted_out_of_order` and no longer appears in any `unhosted_below` list.
- **Not applied.** `0387`-`0389`, `0392`, `0395`-`0397`, `0319`, `0375` and `0384`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: due by 2026-11-29T17:10Z, a separate record.
- **Not done by this record.** Shipping the application change, or activating anything.

### The 0393 apply (facts as recorded by the operator, 2026-11-28; operator record `01-ops/RECORD-0393-APPLIED-20261128.md`)

- **What it is.** `0393_visit_payment_ledger.sql` (sealed sha256 `4d5878b6…`): the visit payment ledger tables for split payments and partial refunds. `0394` (the commands that use them) is NOT applied.
- **Approval.** The owner approved this exact sealed package (seal `9342c7b8…`) for `0393` only, run through the operator one-shot wrapper that ran the sealed blocks unchanged. Part A verified 23 of 23 pinned files; the dry run listed exactly `0393`.
- **Apply.** One `db push --include-all` of exactly that file at 2026-11-28T16:46:55Z, because `0393` sits below the hosted maximum `0398` (applied out of order, as `0390` was). The runner reconciled the record.
- **Read-back.** The runner read-back (16:46:56Z to 16:46:59Z) and a second read-back (16:47:01Z to 16:48:00Z) both passed. The operator's independent read-only check gave 295 history rows, maximum `0398`, `0393` present, `0394` absent, version-list md5 `3c6fcad57d13b3401316351c3762cf9f` and public catalog `ALL|4901|54c0d3ed75554c134692b56dbbcbcdcf`.
- **Declared hosted maximum.** Stays `0398`. `0393` is declared in a `0393` row of `hosted_out_of_order` and no longer appears in any `unhosted_below` list (it is removed from the `0398` row).
- **Not applied.** `0394`, `0387`-`0389`, `0392`, `0395`-`0397`, `0319`, `0375` and `0384`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: due by 2026-11-29T16:47Z, a separate record.
- **Not done by this record.** Applying `0394`, shipping the application change, or activating anything.

### The 0385 apply (facts as recorded by the operator, 2026-11-26; operator record `01-ops/ROLES-DECISIONS-LOG.md`)

- **What it is.** `0385_unspecified_machine.sql`: lets a studio that has not registered a machine still chart on the multi-machine plan, through one inert internal placeholder per machine version that is created the first time a practitioner saves. It adds one column to the studio machine table, one check constraint, one unique index (and rebuilds the display-name unique index to ignore the placeholder), one guard trigger that keeps the placeholder from being changed, and one new command function, executable by `authenticated` only (revoked from `public`, `anon` and `service_role`). It replaces three existing machine commands (register, retire and set default) so they refuse the placeholder. It changes no existing row, and no placeholder row exists after the apply.
- **Approval.** The owner approved the apply of `0385` only, for this exact sealed package, after a dry run that listed exactly `0385`.
- **Apply.** One plain push of `0385` only (no `--include-all`: `0385` is above the previous hosted maximum `0381`), from a stage bundle of 288 files, never from the repository tree. The app that uses it deploys after this apply.
- **Read-back (2026-11-26, 03:52:18Z to 03:52:21Z, client side).** All checks passed, including zero placeholder rows. The reconcile completed. The operator's independent read-only check gave 288 history rows, maximum `0385` and `0385` exactly once.
- **Declared hosted maximum.** Advanced from `0381` to `0385` in `migration-state.json` by this record, from the operator record only. `0385` is declared in a `0385` row of `hosted_out_of_order` whose `unhosted_below` is the `0381` row's list plus `0382`, `0383` (a claimed number with no file; its reserved marker is removed because a marker must sit strictly above the hosted maximum) and `0384`.
- **Not applied.** `0380`, `0382`, `0384`, `0319` and `0375`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: one 24-hour read-only check, due at or after 2026-11-27T03:53Z, is a separate record.
- **Not done by this record.** Applying any other migration, and activating reception or fees.

### The 0381 apply (facts as recorded by the operator, 2026-11-26; operator record `01-ops/ROLES-DECISIONS-LOG.md`)

- **What it is.** `0381_adjusted_external_checkout_fee.sql`: records the owner-agreed checkout fee together with its reason on an appointment settlement. It adds two columns to `appointment_settlements` (the reference fee and the fee-adjustment reason), one check constraint (adjustment evidence), one trigger with its own internal function (which no role can call), and one new command function, `record_adjusted_appointment_settlement`, executable by `authenticated` only (revoked from `public`, `anon` and `service_role`). It changes no existing row. Reception and fees are not activated by it.
- **Approval.** The owner approved the apply of `0381` only, for this exact sealed package, after a dry run that listed exactly `0381`.
- **Apply.** One plain push of `0381` only (no `--include-all`: `0381` is above the previous hosted maximum `0379`), from a stage bundle of 287 files, never from the repository tree.
- **Read-back (2026-11-26, 02:34:43Z to 02:34:45Z, client side).** All checks passed. The reconcile completed. The operator's independent read-only check gave 287 history rows, maximum `0381` and `0381` exactly once.
- **Declared hosted maximum.** Advanced from `0379` to `0381` in `migration-state.json` by this record, from the operator record only. `0381` is declared in a `0381` row of `hosted_out_of_order` whose `unhosted_below` is the `0379` row's list plus `0380`.
- **Not applied.** `0380`, `0382`, `0384`, `0319` and `0375`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **24-hour read.** PENDING: one 24-hour read-only check, due at or after 2026-11-27T02:35Z, is a separate record.
- **Not done by this record.** Applying any other migration, and activating reception or fees.

### The 0374 apply (out of order; facts as recorded by the operator, 2026-11-26; operator record `01-ops/ROLES-DECISIONS-LOG.md`)

- **What it is.** `0374_receptionist_name_rule.sql`: replaces three existing receptionist read functions (the client directory, the calendar and the client contacts) so they show a client's preferred name when it is not blank, and otherwise the fixed words "Name on file". The stored client name is no longer returned, searched or used for ordering. Returning the regular name comes only with the unapplied `0380`. Same names and arguments; no table, column, trigger, policy or row. Receptionist access stays off.
- **Approval.** The owner approved the apply of `0374` only, for this exact sealed package, after a dry run that listed exactly `0374`.
- **Apply.** One push of `0374` only with `--include-all`, because `0374` is below the hosted maximum `0379`, from a stage bundle that held only the hosted files, `0376` to `0379` and `0374`, so nothing else could be listed.
- **Read-back (2026-11-26, 01:52:58Z to 01:53:01Z, client side).** All checks passed. The reconcile completed. The operator's independent read-only check gave 286 history rows, maximum `0379` and `0374` exactly once.
- **Declared hosted maximum.** Unchanged at `0379`, because `0374` is below it. `0374` is declared in a `0374` row of `hosted_out_of_order` whose `unhosted_below` is the `0364` list plus `0365` to `0373`; `0374` is removed from the `unhosted_below` lists of the `0376` to `0379` rows.
- **24-hour read.** PENDING: one 24-hour read-only check, due at or after 2026-11-27T01:53Z, is a separate record.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **Not done by this record.** Applying `0375`, `0380`, `0382` or any other migration, and turning receptionist access on. `0380` needs `0374` and is a separate approval.

### The 0379 apply (facts as recorded by the operator, 2026-11-25; operator record `01-ops/ROLES-DECISIONS-LOG.md`)

- **What it is.** `0379_receptionist_calendar_client_names.sql`: two new functions the receptionist screens call, the calendar and the booking clients with the regular profile name. It creates no table, column, trigger, policy or row. Receptionist access stays off.
- **Approval.** The owner approved the apply of `0379` only, for this exact sealed package, after a dry run that listed exactly `0379`.
- **Apply.** One plain push of `0379` only (no `--include-all`: `0379` is above the previous hosted maximum `0378`).
- **Read-back (2026-11-25, 01:44:31Z to 01:44:34Z, client side).** All five checks passed. The reconcile completed. The operator's independent read-only check gave 285 history rows, maximum `0379`, `0376`, `0377`, `0378` and `0379` once each, and none of `0319`, `0374`, `0375`, `0380`, `0381`, `0382`, `0384` or `0366`.
- **Declared hosted maximum.** Advanced to `0379` in `migration-state.json` by this record, from the operator record only; the `0379` row of `hosted_out_of_order` repeats the `0378` row's unhosted list. The group `0376` to `0379` is complete.
- **24-hour read.** Under the owner's Option B the reads after `0376`, `0377` and `0378` are waived. **One** 24-hour read-only check after `0379` is **still PENDING**, due no earlier than 2026-11-26T01:45Z.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **Not done by this record.** Applying `0374`, `0375`, `0380` or any other migration, the 24-hour read, and turning receptionist access on.

### The 0378 apply (facts as recorded by the operator, 2026-11-25; operator record `01-ops/ROLES-DECISIONS-LOG.md`)

- **What it is.** `0378_receptionist_filtered_openings.sql`: one new function the receptionist screens call, the filtered opening search. It creates no table, column, trigger, policy or row. Receptionist access stays off; `0379` is not applied.
- **Approval.** The owner approved the apply of `0378` only, for this exact sealed package, after a dry run that listed exactly `0378`.
- **Apply.** One plain push of `0378` only (no `--include-all`: `0378` is above the previous hosted maximum `0377`).
- **Read-back (2026-11-25, 01:26:47Z to 01:26:50Z, client side).** All five checks passed. The reconcile completed. The operator's independent read-only check gave 284 history rows, maximum `0378`, `0376`, `0377` and `0378` once each, and no later version.
- **Declared hosted maximum.** Advanced to `0378` in `migration-state.json` by this record, from the operator record only; the `0378` row of `hosted_out_of_order` repeats the `0377` row's unhosted list.
- **24-hour read.** Waived under the owner's Option B, with **one** read after `0379`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **Not done by this record.** Applying `0379` or any other migration, and turning receptionist access on.

### The 0377 apply (facts as recorded by the operator, 2026-11-25; operator record `01-ops/ROLES-DECISIONS-LOG.md`)

- **What it is.** `0377_receptionist_appointment_contact.sql`: one new function the receptionist screens call, the appointment contact. It creates no table, column, trigger, policy or row. Receptionist access stays off; `0378` and `0379` are not applied.
- **Approval.** The owner approved the apply of `0377` only, for this exact sealed package, after a dry run that listed exactly `0377`.
- **Apply.** One plain push of `0377` only (no `--include-all`: `0377` is above the previous hosted maximum `0376`).
- **Read-back (2026-11-25, 01:11:54Z to 01:11:57Z, client side).** All five checks passed. The reconcile completed. The operator's independent read-only check gave 283 history rows, maximum `0377`, `0376` and `0377` once each, and no later version.
- **Declared hosted maximum.** Advanced to `0377` in `migration-state.json` by this record, from the operator record only; the `0377` row of `hosted_out_of_order` repeats the `0376` row's unhosted list.
- **24-hour reads.** Under the owner's Option B, the 24-hour read-only checks after the `0376` and `0377` applies are **waived**, with **one** read after `0379`.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null.
- **Not done by this record.** Applying `0378`, `0379` or any other migration, and turning receptionist access on.

### The 0376 apply (facts as recorded by the operator, 2026-11-25; operator record `01-ops/ROLES-DECISIONS-LOG.md`, entry of 2026-11-25T00:57Z)

- **What it is.** `0376_receptionist_find_and_book_openings.sql`: two new functions the receptionist screens call, find openings and book an opening. It creates no table, column, trigger, policy or row, and no receptionist account was created. Receptionist access stays off; `0377`, `0378` and `0379` are not applied.
- **Approval.** The owner approved the apply of `0376` only, for this exact sealed package, after a dry run that listed exactly `0376`.
- **Apply.** One plain push of `0376` only (no `--include-all`: `0376` is above the previous hosted maximum `0364`).
- **Read-back (2026-11-25, 00:55:22Z to 00:55:24Z, client side).** All five checks passed. The reconcile completed with the apply marker archived and the runner exit 0. The operator's independent read-only check gave 282 history rows, maximum `0376`, `0376` exactly once, and no later version.
- **Declared hosted maximum.** Advanced to `0376` in `migration-state.json` by this record, from the operator record only. `0365` to `0373`, `0374` and `0375` are now below it and unhosted, declared in the `0376` row of `hosted_out_of_order`; the nine reserved markers `0365` to `0373` were removed in the same change.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null. The declared project is not named in this record.
- **Not done by this record.** Applying `0377` to `0379` or any other migration, and turning receptionist access on. The 24-hour read after this apply is waived under the owner's Option B (one read after `0379`).

### The 0362 apply (out of order; facts as recorded by the operator, 2026-11-23; apply record `01-ops/0362-APPLY-RESULT-20261123T2332Z.md`)

- **What it is.** `0362_platform_rollout_control.sql`: the platform rollout control, two new tables with row security on and no policy, one rollout row in mode off and no pilot entry. It changes no existing table or data. **Its file is not on this tree yet**: the carrier is a separate, unmerged change, whose merge is a separate decision. No rollout is turned on and no application release is authorized by this record.
- **Approval.** The owner ran the apply in person, under written authorization for this exact sealed package: apply 0362 only.
- **Package.** SEAL-SHA256SUMS `4d572172…`; sealed file sha256 `0ad74806…` and rollback file sha256 `7bbbbf0b…`. One push of `0362` only (`db push --include-all`, because `0362` is below the hosted maximum; the dry run listed exactly `0362`).
- **Pre-apply reads (re-run inside the apply).** 280 history rows, max `0364`, `0362` absent.
- **Apply.** The push exited 0; the marker was written at 2026-11-23T23:32:42Z.
- **Read-back (2026-11-23, 23:32:43Z to 23:32:46Z, client side).** **OVERALL PASS**: 281 history rows, max `0364`, `0362` present once; both tables with row security on and no policy; one rollout row in mode off and no pilot entry; grants as sealed; the seven function bodies as sealed; the public catalog equal to the sealed post-0362 fingerprint; the reconcile is done. The operator's independent read afterwards gave 281 rows, max `0364`, `0362` once, version-list md5 `f3e28494ebab5166b855367648ed372f`.
- **Hosted at that read-back:** 281 rows, max `0364`. By the row count (280 before, plus `0362` once, equals 281), `0362` is hosted BELOW the maximum; `0355`, `0356` and `0358` to `0361` stay BELOW the hosted maximum and UNHOSTED.
- **Declared hosted maximum.** Unchanged at `0364`, because `0362` is below it.
- **How it is declared.** `0362` is declared in `hosted_without_repo_file` in `migration-state.json`, with the operator record above as its apply record, because the record cannot yet declare it in `hosted_out_of_order` (that requires a file on this tree). It is removed from the `unhosted_below` lists of the `0363` and `0364` rows. **When the carrier of the file merges**, the guard fails by design ("declared hosted_without_repo_file but has a repo file"), and that merge must, in the same change, delete the `hosted_without_repo_file` entry and add a `hosted_out_of_order` row for `0362` whose `unhosted_below` is the `0357` row's list plus `0358`, `0359`, `0360` and `0361`.
- **Carrier merged (2026-11-24, record-only).** The file of `0362` reached this tree with #1642 (`1504f05bc`). That merge deleted the `hosted_without_repo_file` entry and added the `hosted_out_of_order` row for `0362` (the `0357` list plus `0358`, `0359`, `0360` and `0361`, 82 versions), as the paragraph above required. Nothing was applied: the apply of 2026-11-23 is unchanged and the declared hosted maximum stays `0364`. The paragraph above is the record as written on 2026-11-23 and is not rewritten.
- **Not captured.** Any server-side apply instant; `hosted_applied_at` stays null. The declared project is not named in this record.
- **Not done by this record.** Merging the carrier, turning any rollout on, and any application release. A 24-hour read-only check is due before 2026-11-24T23:32Z.

### HON-7 V1 activation (a configuration change, not a migration; recorded 2026-11-09 from `01-ops/ROLES-DECISIONS-LOG.md` and `01-ops/HON7-RETENTION-DEADLINE-TRACKER.md`)

- **What changed.** Sam approved, in Sam's own words, activating HON-7 V1 in production with the corrected notice from #1414 and #1415. The activation instant is **2026-11-09T15:19:06Z**: the answers flag (`WAITLIST_DECLINE_ANSWERS`) and owner email (`HONE_WAITLIST_DECLINE_OWNER_EMAIL_ENABLED`, with `HONE_WAITLIST_DECLINE_OWNER_EMAIL_SINCE` set to that instant) were created as Production-only environment variables, then production was redeployed on `c671beb22` (READY 15:21:44Z). Variables created 15:19:06Z; redeploy READY 15:21:44Z; the deadline is counted from the earlier instant (conservative).
- **Unchanged.** Admission stays Closed, public joining stays blocked and SMS stays off. No migration was applied for this.
- **Retention.** The 30-day hard deadline for automatic cleanup (2026-12-09T15:19:06Z) is to be met by the 0326 cleanup, applied and deployed before the activation; the first scheduled run (10:00 UTC, 2026-11-10) is read separately and is not recorded here.

## Previous state (verified 2026-11-05T02:08:04Z-02:08:08Z, post-0281 apply; `0281` APPLIED OUT OF ORDER below the hosted max `0300`, `0247`, `0249`-`0252`, `0255` and `0256` NOT applied, repo == hosted)

> **CURRENT RELATIONSHIP: repo == hosted at `0300`, with `0281` applied below the max (an out-of-order apply, declared in `hosted_out_of_order`), and `0247`, `0249`-`0252`, `0255`, `0256`, `0259`-`0265`, `0267`-`0271`, `0273`, `0275`-`0280`, `0282`-`0296`, `0298` and `0299` declared unhosted.** The single sealed migration `0281_identity_revisions_audit_atomic_save.sql` (sha256 `7fe0b10a973103393718ed1ac4fd94e42e23fac87b295ed9c67c0e2ce0c9dff2`) was APPLIED to production by ONE push of one file with `--include-all` inside the sealed stage, by Sam under his own-words authorization (`01-ops/SAM-AUTHORIZATION-0281-b01-20261105T020553Z.txt`, sha256 `853d7783681d81885f9aaafdeae064be68add10c51bed53dae01115623e9ec73`). Carrier PR #1358 head `3f6c8d25563ac561d5679e5de99ec251b142e013` at the apply; stage `stage-0281-b01-mac` (internal stage id `0281-b00`), `SHA256SUMS.txt` sha256 `a0c40670db8d588e2209f8581c5a827276ca39f4b2f0459b7ccf6bf546e829a3`.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0300**, declared in `docs/production/migration-state.json`; unchanged by this apply because `0281` is below it. Read back 2026-11-05T02:08:04Z-02:08:08Z: APPLIED+VERIFIED as recorded by OPS: 256 history rows, max 0300, `0281` exactly once; reconcile ALL, apply-state marker archived. **No server apply timestamp was captured**, so `hosted_applied_at` stays null. |
| **Repo migration max** | **0300** (`0300_card_setup_legacy_event_order_bound.sql`), derived from the source files on this tree; `0281` is present at the applied bytes. |
| **Remote-only migrations** | **None.** Production has nothing the repository lacks. |
| **Pending migrations** | **None** above or below the hosted head that this tree carries. `0247`, `0249`-`0252`, `0255`, `0256`, `0259`-`0265`, `0267`-`0271`, `0273`, `0275`-`0280`, `0282`-`0296`, `0298` and `0299` are declared unhosted gaps, not a pending suffix. Every held number below `0300` (including `0287` and `0289`) is OUT OF ORDER by construction, and the staged packages for `0301`, `0287` and `0289` are VOID and are rebuilt on the 256-row base. |
| **Next free number** | Next free number is **0301** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by OPS reservation, not by this file. |
| **Project ref** | Canonical Hone production project. |

### The 0281 apply (facts as recorded by OPS, 2026-11-05; `01-ops/RECORD-0281-APPLIED-20261105.md`)

- **What it is.** HON-48 identity revisions and atomic save: `clients.name_revision` / `preferred_name_revision`, `client_legal_identities.revision` / `legal_single_name`, a widened `client_legal_identities_source_check`, the new table `client_identity_audit` (RLS, one SELECT policy), the functions `clients_identity_guard`, `client_legal_identities_revision` and `update_client_profile_if_unchanged`, and two triggers. Staff name edits record revisions and audit rows from the apply onward. A BEFORE trigger refuses a blank or over-200-character client name (the pre-apply census found none of 138).
- **Order.** One `db push --include-all` of one file, inside the sealed stage only; the dry run listed exactly `0281_identity_revisions_audit_atomic_save.sql` (a plain dry run refuses, "inserted before the last migration"). `0281` is BELOW the previous hosted max `0300`, so this was an out-of-order apply and `hosted_out_of_order` gains `0281`.
- **Package and tool.** The 256-file bundle (the 255 hosted files plus `0281`) tar sha256 `11e46f1fffe3a98d9c44baef32df26c84dd4459397aa212e0fae247cec94dc79`; installer `705d0018…`, apply script `24f82db3…`, reconcile `a49b37c1…` (full values in the OPS record); pinned CLI v2.102.0.
- **Pre-apply.** A read-only preflight earlier on 5 Nov stopped at the second APPLY (`01-ops/PRECHECK-0281-b01-RESULT-20261105.md`, confirmed in writing by the pilot studio, Insurance and Privacy). The real run's own reads (marker absent, fresh census `would_refuse` 0, 255 history rows, max 0300, expected version set, `0281` absent, G12 including the catalog fingerprint `60fb55348c04bca2691d846fd0a4f168`, 4109 entries, that Sam measured on 4 Nov) were **required by the runner's gates and Sam's conditions**, and the push would not have started otherwise. **The values recorded are the preflight's** (`01-ops/PRECHECK-0281-b01-RESULT-20261105.md`: 138 clients, `would_refuse` 0), not a separate record of the real run's reads.
- **Read-back.** 2026-11-05T02:08:04Z-02:08:08Z: OVERALL PASS, all nine checks. 256 rows, max 0300, `0281` exactly once; privileges, policies, functions, triggers, columns, the widened source check and the sealed function bodies passed. The catalog fingerprint equals the c08 gate `2f9d99fbde21899e311b6aeda2842f1a` (4133 entries): a REHEARSED value that is now **gated by the read-back (PASS relayed, not the literal c08 string)**, the same treatment as the md5. **The version-set md5 `0021deab20194f67bfe9924bcd86a22c` was gated by the read-back; Sam relayed PASS, not the literal string.** Evidence is on Sam's machine (paths in the OPS record).
- **Not captured.** Any server-side apply instant and statement-level timing. Migration history is not table-content evidence.
- **Rollback (CD3).** The held down file REFUSES (SQLSTATE 55000) once any audit row exists, any legal single-name flag is set, any legal-identity source other than `staff_entry` is stored, or any revision has moved past its initial value; a clean rollback therefore exists only until real use puts data in what it would drop, and none is approved. The migration-history row is not rewound. If a rollback is ever wanted, reverting #1328 comes first (Insurance R-1), and restore-from-backup is Sam's separate data-loss decision (Insurance R-2). This record authorizes neither.
- **Release.** #1358 was NOT merged at apply time and no application code was deployed; until it is live, an over-long public-booking name gets the database error instead of the friendly refusal. The merge is a release; this record change is in the same PR. #1328 follows after #1358 is deployed and verified (R-1).
- **Void by this apply.** `stage-0301-b00-mac` (`SHA256SUMS` `5c660dc8…`), `stage-0287-b00-mac` and `stage-0289-b01-mac`: each is rebuilt on the 256-row base (version-set md5 `0021deab…`, catalog `2f9d99fb…`, 4133 entries). `0301` remains a plain push above the max.

## Previous state (verified 2026-11-04T19:24:08Z-19:24:10Z, post-0300 apply; `0300` APPLIED above the hosted max, `0247`, `0249`-`0252`, `0255` and `0256` NOT applied, repo > hosted by the pending `0281`)

> **CURRENT RELATIONSHIP: repo > hosted (MIGRATION-FIRST PENDING `0281`, below the hosted max, to be applied as an OUT-OF-ORDER stage; hosted max `0300`), with `0247`, `0249`-`0252`, `0255` and `0256` declared unhosted and the unallocated or held numbers `0259`-`0265`, `0267`-`0271`, `0273`, `0275`-`0296`, `0298` and `0299` declared unhosted.** The single sealed migration `0300_card_setup_legacy_event_order_bound.sql` (sha256 `edf1a4a92ba4e4091721a8d23f2741025ca427874ffa5fdeab478574656b8ce0`) was APPLIED to production by ONE plain push of one file, by Sam under his own-words authorization (`01-ops/SAM-AUTHORIZATION-0300-b02-20261104T192245Z.txt`, sha256 `f8c142a014134116360ee074f0baee6cc76e71970efe66abc3d307b199b30cd8`). Carrier PR #1367 head `081827bddaa6a86362afb6d681d4eb2fd97d6851` at the apply; stage `stage-0300-b02-mac`, `SHA256SUMS.txt` sha256 `07c5ed4666e996f752874cb714b886cac73038587931cf0becd07fbe76aef4a3`.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0300**, declared in `docs/production/migration-state.json`. Read back 2026-11-04T19:24:08Z-19:24:10Z: APPLIED+VERIFIED as recorded by OPS: 255 history rows, max 0300, the expected version set, `0300` exactly once; reconcile ALL, apply-state marker archived. **No server apply timestamp was captured**, so `hosted_applied_at` stays null. |
| **Repo migration max** | **0300** (`0300_card_setup_legacy_event_order_bound.sql`), derived from the source files on this tree; the file is present at the applied bytes. The tree also carries `0281_identity_revisions_audit_atomic_save.sql`, HELD and **NOT applied**. |
| **Remote-only migrations** | **None.** Production has nothing the repository lacks. |
| **Pending migrations** | **`0281`** — `0281_identity_revisions_audit_atomic_save.sql`, authored and **NOT applied** (the MIGRATION-FIRST PENDING shape; it sits BELOW the hosted max, so its stage is out of order: `--include-all` inside the sealed stage only, a dry run of exactly that one file); held, never applied without Sam's per-change approval. `0247`, `0249`-`0252`, `0255`, `0256`, `0259`-`0265`, `0267`-`0271`, `0273`, `0275`-`0296`, `0298` and `0299` are declared unhosted gaps below it, not a pending suffix. Every held number below `0300` (including `0298`, #1357, and `0299`, a Team claim) is now OUT OF ORDER by construction: its stage must be rebuilt on the 255-row base. |
| **Next free number** | Next free number is **0301** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by OPS reservation, not by this file. |
| **Project ref** | Canonical Hone production project. |

### The 0300 apply (facts as recorded by OPS, 2026-11-04; `01-ops/RECORD-0300-APPLIED-20261104.md`)

- **What it is.** PAY-006 legacy card history: `save_client_card_on_file_ordered` replaced with the same signature so a setup success event provably newer than every pre-0245 card row of that client and mode (`ceil(epoch(created_at)) + 900 s`, writer-attested `'portal'` rows only) proceeds through 0245's ordering logic; everything else 0245 refused still returns `unknown_event_order`. Grants restated by name. No table, column, index, trigger or row was created, changed or written by the migration; legacy rows keep NULL evidence. Proof: [0300-card-legacy-event-order-bound.md](./0300-card-legacy-event-order-bound.md).
- **Order.** One plain `db push` of one file, no `--include-all`; the dry run listed exactly `0300_card_setup_legacy_event_order_bound.sql`. `0300` is above the previous hosted max `0297`, so it was not applied out of order.
- **Package and tool.** Stage `stage-0300-b02-mac` (internal stage id `0300-b00`), `SHA256SUMS.txt` sha256 `07c5ed4666e996f752874cb714b886cac73038587931cf0becd07fbe76aef4a3`; the 255-file bundle (the 254 hosted files plus `0300`) tar sha256 `be7e6732626499ba466b29509dcec8b9e8f9204b6575c5b6030e31266a345134`; apply script `68d5a9db…`, reconcile `8ce748a0…` (full values in the OPS record); pinned CLI v2.102.0.
- **Pre-apply.** Repeated inside the approved run: 254 history rows, max 0297, the expected version set, `0300` absent; the G12 preflight passed, including the public catalog fingerprint pinned to the HOSTED value `60fb55348c04bca2691d846fd0a4f168` (4109 entries) that Sam measured on 4 Nov. Apply-time prechecks (legacy-card census, P1, P1b, P2, P4) matched the 4 Nov baseline exactly and were confirmed by OPS, Insurance and Privacy.
- **Safe stop before it.** An earlier run the same day through `stage-0300-b00-mac` (`SHA256SUMS.txt` `880ee267…`) STOPPED at G12 `catalog_baseline_ok = false`: NOT APPLIED, nothing pushed, no marker. Its pin came from a migration-chain replay rather than from hosted; the diagnosis (five pre-existing hosted-vs-chain differences D1-D5, none touched by 0300) is in the OPS handoff `incident-card-20261104/catalog-diag/DIFF-REPORT-20261104.md`.
- **Read-back.** 2026-11-04T19:24:08Z-19:24:10Z: OVERALL PASS. 255 rows, max 0300, expected version set, `0300` exactly once; function facts and ACLs passed, the ordered card command equals the sealed 0300 body, the unordered save path stays closed, and every other public catalog object is unchanged. Evidence is on Sam's machine (paths in the OPS record).
- **Not captured.** Any server-side apply instant and statement-level timing. Migration history is not table-content evidence.
- **Release.** #1367 was NOT merged at apply time and no application code was deployed (none is needed: same signature). The merge is a release; this record change is in the same PR.
- **Still open, each under its own approval.** Stripe's retry of the stuck event and `POST-RECOVERY-VERIFY.sql`; the BEFORE INSERT trigger closing `service_role` table INSERT on `client_payment_methods` (Insurance F-3); the webhook change making provably permanent refusals terminal; recording D3/D5 in docs/09. No rollback.

## Previous state (verified 2026-11-04T18:06:44Z-18:06:47Z, post-0297 apply; `0297` APPLIED above the hosted max, `0247`, `0249`-`0252`, `0255` and `0256` NOT applied, repo == hosted)

> **CURRENT RELATIONSHIP: repo == hosted at `0297`, with `0247`, `0249`-`0252`, `0255` and `0256` declared unhosted and the unallocated or held numbers `0259`-`0265`, `0267`-`0271`, `0273` and `0275`-`0296` declared unhosted.** The single sealed migration `0297_calendar_source_lock_order.sql` (sha256 `1254fdb65b48a2aa740b571d35a7323531555e3ef1a92928c17046c08e773eee`) was APPLIED to production by ONE plain push of one file, by Sam under his own-words authorization (`01-ops/SAM-AUTHORIZATION-0297-20261104T180543Z.txt`, sha256 `8f2eef146cd9f3871685d8102b47e04892da2358f84eb5d8bc1d9613d11e2adf`). Carrier PR #1352 head `6e8444e4d6f29a6bfdbd572df7696ba09e633e20` at the apply; stage `0297-b00`, `SHA256SUMS.txt` sha256 `b13e94b6dff6d37476abf6126af568b865deb8e7c383574335fc35747a8e07e9`.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0297**, declared in `docs/production/migration-state.json`. Read back 2026-11-04T18:06:44Z-18:06:47Z: APPLIED+VERIFIED as recorded by OPS: 254 history rows, max 0297, the expected version set, `0297` exactly once; reconcile ALL, apply-state marker archived. **No server apply timestamp was captured**, so `hosted_applied_at` stays null. |
| **Repo migration max** | **0297** (`0297_calendar_source_lock_order.sql`), derived from the source files on this tree; the file is present at the applied bytes. |
| **Remote-only migrations** | **None.** Production has nothing the repository lacks. |
| **Pending migrations** | **None** above the hosted head. `0247`, `0249`-`0252`, `0255`, `0256`, `0259`-`0265`, `0267`-`0271`, `0273` and `0275`-`0296` are declared unhosted gaps below it, not a pending suffix. Every held number below `0297` (including `0281`, `0287` and `0289`) is now OUT OF ORDER by construction: its stage must be rebuilt on the 254-row base. |
| **Next free number** | Next free number is **0298** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by OPS reservation, not by this file. |
| **Project ref** | Canonical Hone production project. |

### The 0297 apply (facts as recorded by OPS, 2026-11-04; `01-ops/RECORD-0297-APPLIED-20261104.md`)

- **What it is.** HON-48 calendar source lock order: six calendar-source functions redefined so every path takes its locks in the same order, and `lock_structural_calendar_source_mutation` loses `service_role` EXECUTE by design. No table, column or index was created, changed or dropped, and no data was written by the migration.
- **Order.** One plain `db push` of one file, no `--include-all`; the dry run listed exactly `0297_calendar_source_lock_order.sql`. `0297` is above the previous hosted max `0274`, so it was not applied out of order.
- **Package and tool.** Stage `0297-b00`, `SHA256SUMS.txt` sha256 `b13e94b6dff6d37476abf6126af568b865deb8e7c383574335fc35747a8e07e9`; the 254-file bundle (the 253 hosted files plus `0297`) tar sha256 `45e3c4642713f94694384b4c7470860d826eb8bf584829c339dfa36359c26354`; installer `3a9d5da5…`, apply script `b6142bc5…`, reconcile `6230f84e…` (full values in the OPS record); pinned CLI v2.102.0. Apply package: `pilot studio/APPLY-PACKAGE-0297-1254fdb6.md`.
- **Pre-apply.** Repeated inside the approved run: 253 history rows, max 0274, the expected version set, `0297` absent; the G12 preflight passed (baseline ACL and function bodies). An earlier attempt the same day stopped at the history read with HTTP 401 (expired token): NOT APPLIED, nothing pushed, no marker.
- **Read-back.** 2026-11-04T18:06:44Z-18:06:47Z: OVERALL PASS. 254 rows, max 0297, expected version set, `0297` exactly once; function facts, ACL snapshot, sealed function bodies and triggers all passed. Evidence is on Sam's machine (paths in the OPS record).
- **Not captured.** Any server-side apply instant and statement-level timing. Migration history is not table-content evidence.
- **Release.** #1352 was NOT merged at apply time and no application code was deployed. The merge is a release; this record change is in the same PR.
- **Holds unchanged.** Every other migration (`0281`, `0287`, `0289`, `0290`, `0295` and the rest below `0297`); `0300` is above the max (a plain push through its own stage); no rollback.

## Previous state (verified 2026-11-01T22:02:45Z-22:03:37Z, post-S2 apply; `0274` APPLIED above the hosted max, `0247`, `0249`-`0252`, `0255` and `0256` NOT applied, repo == hosted)

> **CURRENT RELATIONSHIP: repo == hosted at `0274`, with `0247`, `0249`-`0252`, `0255` and `0256` declared unhosted and the unallocated or held numbers `0259`-`0265`, `0267`-`0271` and `0273` declared unhosted.** The single sealed migration `0274_receptionist_desk_projection.sql` (sha256 `4de5175cf6129801f99a5d83af0427469caa7e304a744ae49070b6928c987b29`) was APPLIED to production by ONE plain push of one file, by Sam under his own-words authorization (`01-ops/S2-AUTHORIZATION-20261101.md`, recorded 2026-11-01). Carrier PR #1294 head `290e55fb7029173c0f2e5aa251b09e80c6a9183f`; package manifest sha256 `85c8fd8a7b21a47ab48d24ef4b1aec190ea5da5723bae2d3c65a480f5440f62a`.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0274**, declared in `docs/production/migration-state.json`. Read back 2026-11-01T22:02:45Z-22:03:37Z: APPLIED+VERIFIED as recorded by OPS: 253 history rows, max 0274, `0274` exactly once, the S1 trio once each; reconcile ALL, apply-state marker archived. **No server apply timestamp was captured**, so `hosted_applied_at` stays null. |
| **Repo migration max** | **0274** (`0274_receptionist_desk_projection.sql`), derived from the source files on this tree; the file is present at the applied bytes. |
| **Remote-only migrations** | **None.** Production has nothing the repository lacks. |
| **Pending migrations** | **None** above the hosted head. `0247`, `0249`-`0252`, `0255`, `0256`, `0259`-`0265`, `0267`-`0271` and `0273` are declared unhosted gaps below it, not a pending suffix. |
| **Next free number** | Next free number is **0275** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by OPS reservation, not by this file. |
| **Project ref** | Canonical Hone production project. |

### The S2 apply (facts as recorded by OPS, 2026-11-01)

- **What it is.** The receptionist desk's read projection: three authenticated-only functions, `receptionist_calendar_v2`, `receptionist_client_directory` and `receptionist_studio_timezone`, and the v1 `receptionist_calendar` closed for every role. No table, column or index was created, changed or dropped, and no table lock was taken.
- **Order.** One plain `db push` of one file, no `--include-all`; the dry run listed exactly `0274`. `0274` is above the previous hosted max `0272`, so it was not applied out of order. The push is one transaction with a 5 s lock timeout.
- **Package and tool.** `machines/s2-package`, manifest sha256 `85c8fd8a7b21a47ab48d24ef4b1aec190ea5da5723bae2d3c65a480f5440f62a`; bundle `migrations-stage0274-b00.tar` sha256 `d43d0987791663f70c2d85f0c281ae78d8f5d39336b3a7bc79c2bb7415954fc0` (253 files: the 249 hosted files, the S1 trio and `0274`); installer sha256 `8cf13675cb3b36fb7c0ac326c3c10a599c8b6935914006eb832d392112219b1e`; reviewed runner `hone-stage-run.sh` sha256 `c2e92c9570ca0fd3204b4ca55428394b5bbf2eb5ba62ffcf9c6e1cc5c3e3c418`; pinned CLI v2.102.0; request `machines/APPROVAL-REQUEST-S2.md` frozen at sha256 `0763caa456e36c43e8f93b11377c70e72bc9ebe08522da67e376ebafe02bbd7f`. The rehearsal PR (#1321, never merged) ran the same single-file push on Linux and macOS arm64 and the read-back comparator and its 13 controls on a hosted-shaped stack; evidence in `machines/S2-CI-EVIDENCE.md`.
- **Pre-apply.** Reads 2026-11-01T21:55:24Z-21:56:21Z (`01-ops/s2-preapply-20261101/`): 252 history rows, max 0272, `0274` absent; 0 receptionist rows, 0 invitations, 0 overlaps; the three new functions absent. GO at 21:57Z.
- **Read-back.** 2026-11-01T22:02:45Z-22:03:37Z (`01-ops/s2-postapply-20261101/`): `check-expected-s2.py` exit 0, 31 ok lines, no failure (`CHECK-EXPECTED-S2-OUTPUT.txt`): table privileges as exact sets (identities authenticated INSERT/SELECT/UPDATE; the switch and audit tables authenticated SELECT; nothing for PUBLIC, anon or service_role; no audit-sequence privilege), zero rows in the three tables and zero preferred names, the function list exactly the eleven, every function body md5 equal to its sealed text, and the executable-by matrix as designed. The three new functions were read by hand (Insurance G-1, Privacy M2): security definer, stable, search_path `pg_catalog, pg_temp`, equal to the sealed declarations. Counts after: 0 receptionist rows, 0 invitations, 0 overlaps.
- **Not captured.** Any server-side apply instant and statement-level timing. Migration history is not table-content evidence.
- **Review state.** OPS records the S2 post-apply review as complete once Privacy reads it (`01-ops/s2-postapply-20261101/OPS-POSTAPPLY-REVIEW.md`); this record is not a Privacy or Insurance verdict.
- **Holds unchanged.** The desk app deploy and `HONE_RECEPTIONIST_DESK_ENABLED`, receptionist accounts and invitations, the legal-name switch, `0273`, `0270`, `0247`, `0249`-`0252`, `0255`, `0256`; `OWNER_JURISDICTION_CONFIRMATION_ENABLED` stays off; no charges or refunds.

## Previous state (verified 2026-11-01T16:34:53Z-16:35:29Z, post-S1 apply; `0258`, `0266` and `0272` APPLIED in numeric order above the hosted max, `0247`, `0249`-`0252`, `0255` and `0256` NOT applied, repo == hosted)

> **CURRENT RELATIONSHIP: repo == hosted at `0272`, with `0247`, `0249`-`0252`, `0255` and `0256` declared unhosted and the unallocated or held numbers `0259`-`0265` and `0267`-`0271` declared unhosted.** The three sealed migrations `0258_hon58_identity.sql` (sha256 `12c8109d41059e78fbc7df2af3a5a15b5bfcd3c17e0a5453e385cff0cc1cfd78`), `0266_legal_name_receptionist_access.sql` (sha256 `1617f11a507c84b3fb69ab262d0ca4211f07abd9a621004edc9bd7420faea04c`) and `0272_hon58_legal_identity_hardening.sql` (sha256 `d380534372728383e028c020dce1e0b7d0ab6eeb697594c59184a001ada83655`) were APPLIED to production by ONE plain push in numeric order, by Sam under his own-words authorization (`01-ops/S1-AUTHORIZATION-20261101.md`, recorded 2026-11-01T16:07Z). Carrier PR #1227 head `9ce5b145b68cc551ec7df76c09210b0661524cb6`; package manifest sha256 `284cc7a8a20d3ac763b456b114c0180fda4db6b09c806c7270fb20eb3e173f56`.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0272**, declared in `docs/production/migration-state.json`. Read back 2026-11-01T16:34:53Z-16:35:29Z: APPLIED+VERIFIED as recorded by OPS: 252 history rows, max 0272, `0258`, `0266` and `0272` exactly once each; reconcile ALL, apply-state marker archived. **No server apply timestamp was captured**, so `hosted_applied_at` stays null. |
| **Repo migration max** | **0272** (`0272_hon58_legal_identity_hardening.sql`), derived from the source files on this tree; the three files are present at the applied bytes. |
| **Remote-only migrations** | **None.** Production has nothing the repository lacks. |
| **Pending migrations** | **None** above the hosted head. `0247`, `0249`-`0252`, `0255`, `0256`, `0259`-`0265` and `0267`-`0271` are declared unhosted gaps below it, not a pending suffix. |
| **Next free number** | Next free number is **0273** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by OPS reservation, not by this file. |
| **Project ref** | Canonical Hone production project. |

### The S1 apply (facts as recorded by OPS, 2026-11-01)

- **What it is.** HON-58 identity and the receptionist legal-name boundary: `clients.preferred_name` (nullable, shape constraint validated), `client_legal_identities` (RLS), `studio_legal_name_access` (the owner switch; zero rows means OFF everywhere), `client_legal_name_access_audit` (immutable), five authenticated-only functions, v1 `receptionist_client_contacts` closed (EXECUTE for nobody but the owner) and v1 `receptionist_calendar` replaced. The stored-name and consent/intake-timestamp exposure to a receptionist calling the API directly is closed. No table or column was dropped.
- **Order.** One plain `db push`, no `--include-all`, numeric order `0258` -> `0266` -> `0272`; all three are above the previous hosted max `0257`, so none was applied out of order. A single push is not atomic across files; it completed. Sam chose this order (option A).
- **Package and tool.** `machines/s1-package`, manifest sha256 `284cc7a8a20d3ac763b456b114c0180fda4db6b09c806c7270fb20eb3e173f56`; bundle `migrations-stages1-trio-b00.tar` sha256 `df2218b01612acc815ad34a7659c38ea66ba30598e0d73039da9f84040073fb6` (the 249 hosted files plus these three); installer sha256 `6a20f658b1c04820f23c0cfa6d86429ddfa570771778b185ce7bda0ff580c986`; reviewed runner `hone-stage-run.sh` sha256 `c2e92c9570ca0fd3204b4ca55428394b5bbf2eb5ba62ffcf9c6e1cc5c3e3c418`; pinned CLI v2.102.0; request `machines/APPROVAL-REQUEST-S1.md` frozen at sha256 `d1b97dc97cce2d7ba1c12d5f150d3065963609b258b3be41301bc08862d6aa1e`.
- **Pre-apply.** Reads 2026-11-01T16:26:54Z-16:29:18Z: 249 history rows, max 0257, none of the three; 0 receptionist rows, 0 invitations, 0 overlaps; held objects absent. GO at 16:30Z.
- **Read-back.** 2026-11-01T16:34:53Z-16:35:29Z (`01-ops/s1-postapply-20261101/`): `check-expected.py` exit 0, 23 ok lines, no failure: every function body md5 equals its sealed file, grants by role, definition md5s equal the recorded rehearsal values, `clients_preferred_name_shape` validated, zero rows in the three new tables, zero preferred names. The table-privilege rows were reviewed by hand against Insurance F-1 and matched. Counts after: 0 receptionist rows, 0 invitations, 0 overlaps.
- **Accepted residual (K3).** `is_studio_member` and `is_studio_owner` stay executable by anon (they return false without auth); accepted temporarily by Sam, hardening tracked separately.
- **Verification complete.** Privacy YES (`privacy/S1-POSTAPPLY-REVIEW.json`), Insurance CONFIRMED (`insurance/S1-POSTAPPLY-REVIEW.json`), and Sam's read-only page check (directory, dashboard, global search, one records print) PASSED, recorded by OPS 2026-11-01. Evidence: `01-ops/s1-postapply-20261101/` (read-backs, `CHECK-EXPECTED-OUTPUT.txt`, `OPS-POSTAPPLY-REVIEW.md`).
- **Not captured.** Any server-side apply instant and statement-level timing. Migration history is not table-content evidence.
- **Holds unchanged.** Receptionist accounts and invitations, desk activation, the legal-name switch, `0273`, `0274`, `0270`, `0247`, `0249`-`0252`, `0255`, `0256`; `OWNER_JURISDICTION_CONFIRMATION_ENABLED` stays off; no charges or refunds.

## Previous state (as relayed 2026-10-31T20:35:52Z, post-0253 out-of-order apply; `0253`, `0254` and `0257` APPLIED, `0247`, `0249`-`0252`, `0255` and `0256` NOT applied, repo == hosted)

> **CURRENT RELATIONSHIP: repo == hosted at `0257`, with `0247`, `0249`-`0252`, `0255` and `0256` declared unhosted.** The single sealed migration `0253_member_scoped_block_authorship.sql` (sha256 `9992f4f0974ad3f9750a2437091059bb590e31c2a7728babbdab935c70f3432d`) was APPLIED to production out of order BELOW the hosted max `0257`, by Sam under explicit per-change authorization (`SAM-AUTHORIZATION-P2V2-0253-0255-20261031T201915Z.txt`, sha256 `1bd8dd796fbeb03ddb3a58c2b97fdda7f0fc33ebbbf42bc1969fda6f2b819084`). At the relayed 2026-10-31T20:35:52Z read-back the hosted history was `0001`-`0246` (less the permanently skipped `0158`), `0248`, `0253`, `0254` and `0257` (249 rows). That is declared in `docs/production/migration-state.json` as `hosted_out_of_order` (`0248` below `0247`; `0253` and `0254` above `0247` and `0249`-`0252`; `0257` above `0247`, `0249`-`0252`, `0255` and `0256`). `hosted_migration_max` stays **0257**. This record is written from OPS's completion record (`01-ops/RECORD-0253-APPLIED-20261031.md`), not from the plan.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0257**, declared in `docs/production/migration-state.json` (unchanged by this apply). Relayed result: APPLIED+VERIFIED, 249 history rows, max 0257, reconcile finished, apply-state marker archived, no settings write. **No server apply timestamp was captured**, so `hosted_applied_at` stays null. |
| **Repo migration max** | **0257** (`0257_studio_payment_jurisdiction_failed_attempt_ack.sql`), derived from the source files on this tree; `0253` is present at the applied bytes (it arrived with #1135). |
| **Remote-only migrations** | **None.** Production has nothing the repository lacks. |
| **Pending migrations** | **None** above the hosted head. `0247`, `0249`-`0252`, `0255` and `0256` are declared unhosted gaps below it, not a pending suffix. |
| **Next free number** | Next free number is **0258** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by OPS reservation, not by this file. |
| **Project ref** | Canonical Hone production project. |

### The 0253 apply (facts as relayed by Sam and recorded by OPS, 2026-10-31T20:35:52Z)

- **What it is.** 0253 (PR #1135, HON-48 F1) enforces in the database that a non-owner member creates, edits and deletes timed blocks only on their own schedule; only owners write a studio-wide block or a blockout (Sam's decision 14). It is a behaviour change for members of studios that do not use per-practitioner scheduling, who can no longer block the whole studio from the calendar.
- **Order against the application.** Database first (rule A1): the migration was applied before #1135 merged, because a merge carrying an unapplied migration file would have turned the ledger guards red. Between the apply and the deploy of #1135 a non-owner member's attempt at a studio-wide block showed the database refusal instead of the application's message; their own blocks were unaffected. Sam accepted that window in the session sheet. #1135 then merged and deployed.
- **Tool and authorization.** P2 v2 stage `0253-b00`, run by Sam on the operator Mac under the authorization above. No settings write.
- **Evidence basis.** Sam's relayed summary. The runner's full result block was not pasted to the record; the reconcile record is on the operator Mac. Same evidence class as the 0257 Stage-A record.
- **Not captured.** Any server-side apply instant and statement-level timing. Migration history is not table-content evidence.

### 0255: NOT applied

- The 0255 half of the same session did not run. Its pre-apply check stopped on `42703` (the hosted `public.waitlist` has no `source` column, which `0004` declares); nothing was pushed, no marker was written and production is unchanged by that attempt.
- Hosted read R1 (read-only, catalog and counts, relayed 2026-11-01): `public.waitlist` and `public.demo_requests` exist; `waitlist.source` is absent; `demo_requests` matches `0006`; history 249 rows, max 0257. The drift between `0004` and hosted is **documented only**: no migration adds or drops a column to resolve it, and no source column is dropped anywhere. No number of failed submissions is stated or inferred.
- Sealed `0255` is not edited and not applied.

### Holds unchanged

`0270`, `0247`, `0249`-`0252`, `0255`, `0256`; `OWNER_JURISDICTION_CONFIRMATION_ENABLED` stays off; no charges or refunds. Every later stage bundle must carry the sealed `0253` by sha256 `9992f4f0974ad3f9750a2437091059bb590e31c2a7728babbdab935c70f3432d` and the sealed `0254` by sha256 `77f34d5c9b677faad344b5b1afc2c3f26321f9060db5653a2176d9a239bbba23` as hosted.

## Previous state (verified 2026-10-31T01:31:05Z-01:31:08Z, post-0254 out-of-order apply; `0254` and `0257` APPLIED below/at the hosted max, `0247`, `0249`-`0253`, `0255` and `0256` NOT applied, repo == hosted)

> **CURRENT RELATIONSHIP: repo == hosted at `0257`, with `0247`, `0249`-`0253`, `0255` and `0256` declared unhosted.** The single sealed migration `0254_perm_hon44_role_enforcement.sql` (sha256 `77f34d5c9b677faad344b5b1afc2c3f26321f9060db5653a2176d9a239bbba23`, bytes unchanged) was APPLIED to production by ONE `db push --include-all`, by Sam under explicit per-change authorization (`SAM-AUTHORIZATION-0254A-V21-20261031T012742Z.txt` sha256 `e8069f370bbed63f4fcb31a0439cc8abf503d4177ecd7f60a5e74765473bbe7e`). It is an **out-of-order** apply BELOW the hosted max `0257`: at the 2026-10-31T01:31:05Z-01:31:08Z read-back the hosted history was `0001`-`0246` (less the permanently skipped `0158`), `0248`, `0254` and `0257` (248 rows). That is declared in `docs/production/migration-state.json` as `hosted_out_of_order` (`0248` below `0247`; `0254` above `0247` and `0249`-`0253`; `0257` above `0247`, `0249`-`0253`, `0255` and `0256`). `hosted_migration_max` stays **0257**. This record is written from OPS's completion record (`01-ops/RECORD-0254-APPLIED-20261031.md`), not from the plan.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0257**, declared in `docs/production/migration-state.json` (unchanged by this apply). Read back 2026-10-31T01:31:05Z-01:31:08Z: APPLIED+VERIFIED as recorded by OPS: 248 history rows, max 0257, `0254` exactly once; functions and sealed bodies PASS; each of `payment_charge_attempts`, `manual_fee_charge_attempts` and `appointment_settlements` has exactly one owner-gated SELECT policy. **No server apply timestamp was captured**, so `hosted_applied_at` stays null. |
| **Repo migration max** | **0257** (`0257_studio_payment_jurisdiction_failed_attempt_ack.sql`), derived from the source files on this tree; `0254` is present at the sealed bytes. |
| **Remote-only migrations** | **None.** Production has nothing the repository lacks. |
| **Pending migrations** | **None** above the hosted head. `0247`, `0249`-`0253`, `0255` and `0256` are declared unhosted gaps below it, not a pending suffix. |
| **Next free number** | Next free number is **0258** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by OPS reservation, not by this file. |
| **Project ref** | Canonical Hone production project. |

### The 0254 apply (facts as recorded by OPS, 2026-10-31T01:31:05Z-01:31:08Z)

- **What it is.** 0254 (PR #1226, PERM-HON44) moves role enforcement into the database. Financial READS of `payment_charge_attempts`, `manual_fee_charge_attempts` and `appointment_settlements` become owner-only; session-price (`set_session_price`) and client-price WRITES become owner-only; `record_appointment_settlement` answers a non-owner with the closed code `owner_only`; pinned-caution DELETE is owner-only; the `edit_client_pinned_note` command EXISTS after 0254 but the application does not call it yet, so the pinned-caution edit path is unchanged (still the service-role UPDATE scoped to the author). Audit rows are written for session-price changes, client-price changes and pinned-caution deletes **only** (amounts are not recorded; a pinned-caution EDIT is not audited). `services.price_cents` stays readable by every member: a recorded product decision. Two existing functions were replaced (their 0167 and 0187 definitions) and policy drops hit the real names.
- **Order.** Applied OUT OF ORDER and BELOW the hosted max: a plain push would refuse it, so the stage used `db push --include-all` over a 248-file bundle (`migrations-stage0254a.tar` sha256 `cb781e43b266a0c91b8a07ed18f8c87eeb297865846726b5be10c9c1e2576585`, list sha256 `446b637ce3845c65f9b5978ca41563f60939b733a8284e5c127c6a2199712675`): the hosted files as hosted plus the sealed `0254`, with `0247`, `0249`-`0253`, `0255` and `0256` absent, so the bundle itself was the control. The dry run had to list exactly `0254`, and a second, separate APPLY was typed after that listing.
- **Tool and authorization.** Sam ran package `01-ops/stage-0254a-v21-mac` (v2.1, 21 pins, installer sha256 `0d174390e3b4bb7f04a048acc8b1c1b21ab29ae3bbb713f65517cb9c883de079`) as one command on the operator Mac, under `SAM-AUTHORIZATION-0254A-V21-20261031T012742Z.txt` (sha256 `e8069f370bbed63f4fcb31a0439cc8abf503d4177ecd7f60a5e74765473bbe7e`). The sentence was byte-identical to `sentence-0254a-v21.txt`; an earlier submission with four mistyped hashes was refused and not recorded. No settings write, no heartbeat, no window, no payment hold.
- **Read-back.** 2026-10-31T01:31:05Z-01:31:08Z: APPLIED+VERIFIED: 248 history rows, max 0257, `0254` once; functions and sealed bodies PASS; three payment tables with exactly one owner-gated SELECT policy each. Reconcile done, APPLY-STATE marker archived.
- **Production after the apply (OPS).** Serving `dpl_9sqy` (`ab6496ac`); smoke 6/6; no runtime errors in the hour after.
- **Gap read: not applicable.** The read-back's "gap read within 24 h of S1" line is inherited text from the #1035 maintenance window; 0254 was an online apply with no window and no payment hold, and its read-back SQL contains no gap read.
- **Not captured.** Any server-side apply instant, statement-level timing, and a client push marker (none is stated in OPS's record). Migration history is not table-content evidence.
- **Holds unchanged.** `0270`, `0247`, `0249`-`0253`, `0255`, `0256`; `OWNER_JURISDICTION_CONFIRMATION_ENABLED` stays off; no charges or refunds. Every later stage bundle must carry the sealed `0254` by sha256 `77f34d5c9b677faad344b5b1afc2c3f26321f9060db5653a2176d9a239bbba23` as hosted.

## Previous state (verified 2026-10-30T11:35:59Z-11:36:01Z, post-0257 online apply; `0257` APPLIED out of order, `0247` and `0249`-`0256` NOT applied, repo == hosted)

> **CURRENT RELATIONSHIP: repo == hosted at `0257`, with `0247` and `0249`-`0256` declared unhosted.** The single sealed migration `0257_studio_payment_jurisdiction_failed_attempt_ack.sql` (sha256 `170b5ddaf851c4e6d2900162ccdf47d048b2cf49a4ed7f4c6e0f79217b5ad20f`, bytes unchanged) was APPLIED to production by ONE push, by Sam under explicit per-change authorization (`SAM-AUTHORIZATION-0257-STAGE-A-20261030T113007Z.txt sha256 208d1a17383a7515fc3ba3a18a9ff0bd90db37a9c0a7c4240f0a2d5b80eac39a`). It is an **out-of-order** apply: `0247` and `0249`-`0256` are held and **absent from hosted history**; that is declared in `docs/production/migration-state.json` as `hosted_out_of_order` (`0248` below `0247`; `0257` below `0247`, `0249`-`0256`). **Do not reapply `0257`, and do not apply a held number as part of this record.** THE APPLY DOES NOT ITSELF INITIALIZE THE STUDIO'S PAYMENT JURISDICTION: it only installs the v2 command and two audit columns. Initializing that studio's jurisdiction is the SEPARATE operator run (rollback dry run, then apply), separately approved by Sam, and is not recorded here.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0257**, declared in `docs/production/migration-state.json`. Read back 2026-10-30T11:35:59Z-11:36:01Z: APPLIED+VERIFIED as relayed by Sam from the runner's result block: 247 history rows, max 0257, and the function, body, constraint and permission checks passed. **No server apply timestamp was captured**, so `hosted_applied_at` stays null; see the client-side marker below. |
| **Repo migration max** | **0257** (`0257_studio_payment_jurisdiction_failed_attempt_ack.sql`), derived from the source files on this tree. |
| **Remote-only migrations** | **None.** Production has nothing the repository lacks. |
| **Pending migrations** | **None** above the hosted head. `0247` and `0249`-`0256` are declared unhosted gaps below it, not a pending suffix. |
| **Next free number** | Next free number is **0258** by this tree's derived filenames, **not claimed** or reallocated here. Numbers are allocated by OPS reservation, not by this file; availability in a finite source tree is not allocation authority. |
| **Project ref** | Canonical Hone production project. |

### The 0257 apply (facts as recorded by OPS, 2026-10-30T11:35:59Z-11:36:01Z)

- **What it is.** 0257 (PR #1267) is ADDITIVE ONLY: two columns (failed_attempts_acknowledged, failed_attempts_evidence) and one CHECK on studio_payment_jurisdiction_changes, and the new function initialize_studio_payment_jurisdiction_from_history_v2 with EXECUTE revoked from public, anon, authenticated and service_role by name, then granted to service_role only. ZERO migration-level DML (the only inserts are inside the function body); 0214's command, its two helpers and every grant on them are untouched; no data was written and no studio's jurisdiction row exists as a result.
- **Stripe evidence, stated exactly.** The 0257 command exists for ONE reason: a failed live-mode Stripe account provisioning attempt that named no account blocks 0214. The basis recorded for acknowledging it is the owner's view-only census of the live connected accounts by studio metadata, stated exactly: "No additional matching Stripe account is currently visible; the historical outcome of the 5 July request remains uncertain." This record does not state that no account was created.
- **Not the jurisdiction.** THE APPLY DOES NOT ITSELF INITIALIZE THE STUDIO'S PAYMENT JURISDICTION: it only installs the v2 command and two audit columns. Initializing that studio's jurisdiction is the SEPARATE operator run (rollback dry run, then apply), separately approved by Sam, and is not recorded here.
- **Order.** 0257 was applied OUT OF ORDER on the 0248 precedent (F-OOO-1): the stage was the production prefix plus 0257 ONLY, by plain `db push` with no `--include-all`, and its dry run listed exactly 0257 (the runner's exact-list gate requires the dry-run list to equal [0257] before it pushes, and the push ran; the listing text itself was not relayed). 0247 and 0249-0256 are NOT applied and absent from the repository (held), so hosted_out_of_order declares [{version 0248, unhosted_below [0247]}, {version 0257, unhosted_below [0247, 0249, 0250, 0251, 0252, 0253, 0254, 0255, 0256]}]. Consequence: held 0249-0256 will later apply BELOW the hosted head, exactly as 0247 does, each in its own out-of-order stage.
- **Tool and authorization.** Sam ran the 0257 stage from the operator Mac under `SAM-AUTHORIZATION-0257-STAGE-A-20261030T113007Z.txt sha256 208d1a17383a7515fc3ba3a18a9ff0bd90db37a9c0a7c4240f0a2d5b80eac39a`; pre-push pinned reads, a dry run that listed exactly `0257`, then ONE push. No settings write.
- **Client push marker (operator Mac clock; NOT a server time; never copy into `hosted_applied_at`).** not included in the receipt Sam relayed (the push is bounded only by the authorization record at 2026-10-30T11:30:07Z and the read-back start at 11:35:59Z).
- **Read-back.** 2026-10-30T11:35:59Z-11:36:01Z: APPLIED+VERIFIED as relayed by Sam from the runner's result block: 247 history rows, max 0257, and the function, body, constraint and permission checks passed.
- **Reconcile.** RECONCILED ALL (reported complete by Sam; the exact time was not in the relayed receipt; after 2026-10-30T11:36:01Z).
- **Not captured.** Any server-side apply instant, statement-level timing, and any independent confirmation of the client clock. Migration history is not table-content evidence.

## Previous state (verified 2026-10-29, post-0248 online apply; `0248` APPLIED out of order, `0247` NOT applied, repo == hosted)

> **CURRENT RELATIONSHIP: repo == hosted at `0248`, with `0247` declared unhosted.** The single sealed migration `0248_intake_protected_write_enforcement.sql` (sha256 `1f6f9ad0026cee66b970e9dc630f1497aa10966df2adb9433d8f8c85bbc44cc3`, bytes unchanged) was APPLIED to production by ONE push on 2026-10-29, by Sam under explicit per-change online authorization (`01-ops/sam-0248-online-authorization.txt`, sha256 prefix `40aad6a5`). It is an **out-of-order** apply: `0247` is allocated to the pilot studio, separately held, and **absent from hosted history**; that is declared in `docs/production/migration-state.json` as `hosted_out_of_order: [{version 0248, unhosted_below [0247]}]`. **Do not reapply `0248`, and do not apply `0247` as part of this record.**

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0248**, declared in `docs/production/migration-state.json`. Read back 2026-10-29T01:21:48Z–01:22:11Z (`window-s1read-0248.sh`): 246 history rows, max `0248`, `0248` present exactly once, `0247` absent. **No server apply timestamp was captured**, so `hosted_applied_at` stays null; see the client-side marker below. |
| **Repo migration max** | **0248** (`0248_intake_protected_write_enforcement.sql`), derived from the source files on this tree. |
| **Remote-only migrations** | **None.** The repository and production agree. |
| **Pending migrations** | **None** above the hosted head. `0247` is a declared unhosted gap below it, not a pending suffix. |
| **Next free number** | Next free number is **0249** by this tree's derived filenames, **not claimed** or reallocated here. The pilot studio `0247` is already allocated and separately held; availability in a finite source tree is not allocation authority. |
| **Project ref** | Canonical Hone production project. |

### The 0248 apply (facts as recorded by OPS, 2026-10-29)

- **Tool.** Sam ran `s1-apply-0248-online.sh` (sha256 prefix `3f2fac3f`) from the operator Mac: the reviewed online delta of `s1-apply-0248.sh` (`a31e048b`). Pre-push pinned reads (history, intake definers, open transactions and `statement_timeout`), a dry run that listed exactly `0248`, then ONE push. **No settings write** (no `ALTER ROLE`).
- **Rollout.** Under the online authorization there was no row-4/PITR prerequisite, no cron pause, no staff hold and no fixed window. The sealed SQL, the target, the migration-history checks and bounded execution were kept.
- **Client push marker (operator Mac clock; NOT a server time; never copy into `hosted_applied_at`).** Push marker 2026-10-29T01:21:47Z.
- **Read-back.** `s1read` 2026-10-29T01:21:48Z–01:22:11Z: OVERALL PASS. History 246 rows, max `0248`, `0248` exactly once, `0247` absent. The expected functions exist, and the `advance_intake_revision` body md5 `48669dd8dba82d0d15984631ea8af739` equals the verify bundle.
- **Reconcile.** RECONCILED ALL at 2026-10-29T01:23:24Z (`s1-reconcile-0248-online.sh`).
- **Not captured.** Any server-side apply instant, statement-level timing, and any independent confirmation of the client clock. Migration history is not table-content evidence.

## Previous state (verified 2026-10-27, post-S1 apply; `0213`–`0246` APPLIED, repo == hosted)

> **CURRENT RELATIONSHIP: repo == hosted at `0246`.** The 34 migrations `0213`–`0246` were APPLIED to production by ONE push on 2026-10-27 (migration-first), by Sam under explicit per-change authorization, inside the window 2026-10-27T01:11:00Z–04:30:00Z. Migration history went from 211 rows (max `0212`) to **245 rows (max `0246`)**, read back at 2026-10-27T02:37:56Z–02:38:28Z (`window-s1read.sh` `dc930b6a0c74ab5a50998b6667ff3839085687e404d416e28828be9d3ca7136a`): OVERALL PASS — 34 new versions, nothing above `0246`, the object census, the privilege closures (`0239`/`0242`/`0245`) and the function-body hashes. Migration history is not table-content evidence. **Do not reapply any of `0213`–`0246`.** `0247` and above are not applied and remain separately held.
>
> **This record carries exceptions, and none of them is a PASS** (listed in full below). In particular the row-4 recovery bracket was **WAIVED, NOT PASSED**, by Sam, the base backup identity is **UNVERIFIED**, and the row-4 point was **not restore-tested** (the S0b new-project restore of 2026-10-26 is a separate, limited validation; see exception 2).

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0246**, declared in `docs/production/migration-state.json`. Read back 2026-10-27T02:37:56Z–02:38:28Z: 245 history rows, 34 new versions `0213`–`0246`, nothing above. **No server apply timestamp was captured**, so `hosted_applied_at` stays null (the history table has no timestamp column); see the operator-observed outer bracket below. |
| **Repo migration max** | **0246** (`0246_intake_questionnaire_snapshot.sql`), derived from 245 source files on the production tip. |
| **Remote-only migrations** | **None.** The repository and production agree. |
| **Pending migrations** | **None.** Nothing authored is unapplied through `0246`. |
| **Next free number** | Next free number is **0247** by this tree's derived filenames, **not claimed** or reallocated here. The pilot studio `0247` is already allocated and separately held; availability in a finite source tree is not allocation authority. |
| **Project ref** | Canonical Hone production project. |

### The apply (facts as recorded by OPS, 2026-10-26/27)

- **Source.** Bundle `migrations-d189768b.tar` sha256 `599adf08712f6c702f5921ee54f7a83c653ee9faba60604d501aba7af841527b` (a `git archive` of `d189768b86fe1c53e330c65078f3a9f2949f8e59 supabase/migrations`: 245 files, `0001`–`0246`); file list sha256 `513035041c76717b5f8df1e2133cf2951c1b03c58d0cde5ce1e5dcdf5492c069`. The 34 pending files are `0213`–`0246`; `0214` = `a8bdcefe7b01216e986838fe336a9eb3613b6e892bd8de2c101cdd4e2f03751b` (P-2). The per-file checksums are in the previous state block below.
- **Tool.** Sam ran `s1-apply-waiver.sh` (sha256 `090c37173730af78be8223d1cc77535767b5c8cd6f24f17fe0fe59e55aa8ced3`), a variant of the reviewed `s1-apply.sh` `2dfd335461d09561d4b427cbf1918b8a5165709da3184ff7642a149344009004`; the variant differs in the row-4 gate only (Insurance PEER-S1-WAIVER: APPROVE). The dry run listed exactly the 34 versions in order; then ONE push.
- **Before.** S0a (`window.Iztxog`, verified 2026-10-27T01:22:01Z): OVERALL PASS (provider range; base backup UNVERIFIED; restore not tested); all S0-1 to S0-14 PASS; history 211 rows, max `0212`.
- **Merge.** M `7e56d2d9c8396840ebb56a80421e595679c83821` merged at 2026-10-27T01:29:42Z as a merge commit; parents `7610fd70620f196448cbb646965e3f66384080ea` and `d189768b86fe1c53e330c65078f3a9f2949f8e59`; tree `b1013bb8dff75d6e2307da914a978bc0d7dfd3de` = the tree of `d189768b`. B-1035 `dpl_DFJxuNJKpXGUtRGeXPek5LYK3SvN` was built from M; the production env gates passed.
- **Client push window (operator Mac clock; NOT a server time; never copy into `hosted_applied_at`).** From the run record `s1apply.YD1hwA/run.txt` (uploaded by Sam; `01-ops/preflight-results/mac-20261027/`): run started 2026-10-27T02:24:02Z; dry run 02:24:32Z exit 0, exactly the 34 versions in order; watchdog armed-and-watching confirmation recorded 02:37:41Z; **push started 02:37:52Z and finished 02:37:55Z, exit 0** (34 `Applying migration` lines, finish line present); dry-run log sha256 `2468260697bf054e0eade798f26a4d8556f398c4ba6a0d71accee96045fe9526`, push log sha256 `13a8059bb225f2205764004a8e0e01813ce1c7886c4da04f904c9a5dfeb1f526`; the S1 read-back (`s1read.WlJgm1`) ran 02:37:56Z–02:38:28Z, OVERALL PASS. **No server apply instant was captured** (the history table has no timestamp column), so `hosted_applied_at` stays null.
- **Promote.** B-1035 was promoted WITHOUT a rebuild at about 02:43Z (Vercel `request_promote` by OPS under Sam's delegation). `hone.care` and `www` pointed at B-1035 on reads at 02:43:48Z and 02:45:17Z. `post-s3-smoke.sh` (`0c69ce828a982234d97751284514bdd9d7d3af026871e572bfd799bfe614571c`) passed 39/39 at 02:44:27Z and 03:16:27Z. Observation 02:43Z–03:16Z: 0 runtime errors and 0 error/warning logs, with near-zero traffic (clean but LOW evidence).

### Post-release (2026-10-27)

- **Reminders.** The cron-job.org appointment-reminders job was re-enabled by Sam on 2026-10-27. Its first run, at 11:45:40Z on B-1035, returned **500 `reminder_scan_incomplete`** with reason `coverage_unconfirmed` (0 candidates, 0 attempted). That is by design: the pause left an unvisited range. **Reminders that came due during the pause were not sent and are not replayed.** The next run, at 12:00:21Z, returned **200** (cron-job.org; served by B-1035, the alias unchanged since 02:43Z). A `reminder_scheduler_stale` critical alert fired at 08:00:24Z, expected from the pause.
- **Post-cutover payment-gap read.** `obs-1035-gap-pending-payments-v2` (`5aa510c082e0484202d90503c5266a3c534250b90952e9b0a3a9d051e51e0086`) run through `window-gap-read.sh` (`f553e803`) at 2026-10-27T11:57:05Z: 19 rows, `at_hosted_0246` = 1 on every row, **all counts 0**. Result sha256 `dc1e21fef357eb33817ab31454d91a53e2f726b6f9965871f379082b61fedd74`. Counts only, over a fixed 24-hour lookback; it does not read rows older than that.

### Exceptions (each is stated plainly; none is a PASS)

1. **Row-4 recovery bracket: WAIVED, NOT PASSED**, by Sam at 2026-10-27T02:08:02Z (for this release only). The accepted provider recovery point is **2026-10-27T01:18:33Z** (PITR enabled; earliest 2026-10-20T07:37:25Z; span 6 d 17 h 41 m; read 02:18:53Z). The latest recovery point did not advance past the selection time; that the database was idle is Sam's attestation (studios offline, reminders paused), not independently measured, and it is not an established cause of the stalled recovery timestamp (T_SEL 01:38:56Z).
2. **Named restore point (Q18) and restore evidence.** The Q18 POST at 2026-10-27T01:40:50Z (as printed by restore-point.sh; the name encodes 01:40:41Z, when it was generated) returned HTTP 400 "This endpoint is unavailable at the moment". The name `hs1-20261027014041` has **OUTCOME UNKNOWN** and is never a restore target. For THIS release the row-4 point (2026-10-27T01:18:33Z) was **NOT restore-tested**, and the base backup identity is UNVERIFIED. Separately, **S0b (2026-10-26)**: a PITR restore of production to a NEW project at T 2026-10-26T20:01:40Z was validated: **S0B PASS** after the empty-table comparator correction (the first evaluation by comparator `9d9439e9` FAILED on that checker defect; re-evaluated by `fe2ca275`, Insurance PEER-S0B-EMPTY-TABLE APPROVE; record `01-ops/S0B-RESULT-20261026.md`). **Limits of S0b:** not an in-place restore of production; base backup identity UNVERIFIED; photo files not covered; `appointment_payments` was empty, so no payment rows were compared; the restore downtime of production was not measured.
3. **Watchdog:** the armed-and-watching confirmation was recorded at 02:37:41Z and the push lasted about 3 s (02:37:52Z–02:37:55Z, operator Mac clock), but the watchdog was **never pinned** to the push session. It gave no second-line protection; the server `statement_timeout` of 2 minutes was the only timeout.
4. **B6 two-read alias check** was not repeated before S1.
5. **S0-10 span minimum** was 6 days (candidate 5, Sam's decision); the S0a span was 6 d 17 h 21 m.
6. **Window guards #1124/#1153 were dropped.** The people hold was Sam's attestation (studios offline). The cron-job.org appointment-reminders job was paused from 01:11:35Z for the window.
7. **B-OLD** (the previous deployment) served the `0246` database from about 02:37Z to 02:43Z, until the promote.
8. **Post-merge CI** run 40432892536 on M: one clock-bound test failure (`tests/app/invitation/recipient-actions.test.ts`, a fixture that resolves Mondays against the real clock). A time-bomb test, not a product defect; fixed forward later. No post-merge rerun.
9. **S2 jurisdiction writes are deferred.**

## Previous state (source-composed 2026-10-22; hosted declaration `0212` unchanged; finite repo prefix through `0246`)

> **CURRENT RELATIONSHIP: repo > hosted.** This non-production candidate contains the contiguous pending `0213`–`0246` source prefix. These are published owner sources copied byte-identically, not new SQL authorship or an apply. Hosted history stays declared through `0212`; no hosted/shared/customer schema or data was changed. Migration history is not table-existence evidence. The previous 0212 reconciliation and historical apply records below remain preserved; **do not reapply 0212**.
>
> **PREPARATION ONLY, NOT READY FOR PRODUCTION.** Source-only `0247`, `0248` and `0249` are excluded; this candidate does not bypass their separate source/execution/rollout holds. #926 remains evidence-only, NEVER MERGE. Frozen `0223`/`0231` bytes and legitimate Team `0234` are preserved; the held Machines #920 alternative is excluded. No hosted apply, reset/restore, live provider action, model activation, customer-data change or consent/jurisdiction decision is authorized by this record.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0212**, unchanged canonical declaration and original apply receipts. Dated fresh read-only history preflight2026-10-22T02:54:12.810264Z:211rows,oneeach0211/0212,noneabove; no new apply or table-content claim. |
| **Repo migration max** | **0246** (`0246_intake_questionnaire_snapshot.sql`), derived from this candidate's actual245sourcefiles; source-only and pending. |
| **Remote-only migrations** | **None recorded** by canonical hosted state; original history fingerprints and apply evidence preserved. |
| **Pending migrations** | PENDING, NOT APPLIED: **0213–0246**, exactly `0213`, `0214`, `0215`, `0216`, `0217`, `0218`, `0219`, `0220`, `0221`, `0222`, `0223`, `0224`, `0225`, `0226`, `0227`, `0228`, `0229`, `0230`, `0231`, `0232`, `0233`, `0234`, `0235`, `0236`, `0237`, `0238`, `0239`, `0240`, `0241`, `0242`, `0243`, `0244`, `0245`, `0246`. Complete finite source prefix; not bulk apply authority. |
| **Next free number** | Next free number is **0247** by this tree's derived filenames, **not claimed** or reallocated here. Pilot0247 is already allocated and separately held; availability in a finite source tree is not allocation authority. Re-census the existing owner allocation process before any assignment. |
| **Project ref** | Canonical Hone production project; no connection/apply performed here. |

### Exact published source and owner application-order contracts

Every raw checksum below describes the actual file in this candidate. A raw SQL hash is not the serialized stored-history fingerprint. Existing ordered source manifest and owner receipts: General `0213-0246-readonly-source-prefix-preparation.json`; per-owner contracts remain authoritative. No source newer than these exact pins is silently substituted.

| Version / source file | Published source commit | Raw SHA-256 | Application-order contract / NOT an apply grant |
|---|---|---|---|
| 0213 / `0213_platform_lead_alerts.sql` | `4f1b20b85cc0346cac24b3d1d002525217551126` | `5186bca250713e8db8eb17dc6a354202f98ea00388d489fb9f7d74d93c960d2b` | After #827/#832 lineage; migration-first; old app compatible during apply/deploy interval. |
| 0214 / `0214_studio_payment_jurisdiction.sql` | `5452f0ec697320bcae1b61ac2aec75eb41dd3460` | `a8bdcefe7b01216e986838fe336a9eb3613b6e892bd8de2c101cdd4e2f03751b` | **P-2 (D1, Sam 2026-10-25): amended bytes T-0214-1 v3.1 replace the base `8ff9350eb53070c970b9548e4e4093e2aa878116fd7ad9dc118bfb3d401a3289` (the published source commit in the previous column is the BASE file); insertions only, 788 to 1187 lines; still no automatic CA/CAD assignment or backfill.** After0213; reviewed verified-onlyschema, no automatic CA/CAD assignment/backfill. Seven per-studio evidence attestations and separate hostedper-changeapproval/reconciliation remain; currency-aware consumers/activation separatelyauthorized. |
| 0215 / `0215_delivery_incidents.sql` | `6b2d9c02f52c55eceaaf045c37cacce00f7f300d` | `612f98fe62b9bb7113e32956a46eaeab07238fbf94cb305f6c1ab6ddaa2ec168` | After0214; migration-first; ledger producers deploy only after schema. |
| 0216 / `0216_receptionist_membership_foundation.sql` | `7c8758ff71c921f0365dbc9bb23c9a14842ad49f` | `1039bd49ab49849f2e0632aa896961572b4598ab46786fa194866730de10563e` | After0215; migration-first; receptionist app follows foundation. |
| 0217 / `0217_studio_sms_sender_registrations.sql` | `8187e59668e5003cf4fe615757b3ebb94dfadf3a` | `beda95b6594c01da4f5b1eb9d52bbd5838991a51526874cfac41e18f9ccbb1f6` | After0216; migration-first; evidence SQL does not activate provider. |
| 0218 / `0218_receptionist_invitations.sql` | `41ea94b984426d4fc39a9531ae656c41e04d1b32` | `58ad44c705797f3d5c48b9cea1fadcef2da23ab46a41ec41cc67ea7dcf0c3a7a` | After0217; migration-first; invitation app follows tables. |
| 0219 / `0219_public_practitioner_selection.sql` | `15a604838e52009bdec5d91eb6d7d9871861632e` | `4d44fc6603301ad1b94d7af9ecd56f1d28cd798742271bd6b1b0cd25b3bd69fe` | After0218; migration-first; read-side selection alone is not complete picker. |
| 0220 / `0220_receptionist_scheduling.sql` | `de68b7c70d1bfb4a945afb0437ffd52d705285f1` | `329d70744996abe73a24c836e87e10bd842e9ba9f124940f9c95a5338fa4b0e2` | After0219; migration-first; scheduling follows shared core. |
| 0221 / `0221_delivery_concerns_and_purposes.sql` | `d2e3bd64895bef3b142be928b0b21c243e74ef06` | `b881fa9052edabee0af3140ee8b7e09108b2013b16268dce894003f5bec4e19a` | After0220; migration-first; delivery app follows schema. |
| 0222 / `0222_public_practitioner_booking_command.sql` | `2e9f47dd922a942199c75419b3219ab650efe821` | `9d85ba09f8ddcd308848a5c8711b7e8da5b58e7c707f040a6b69cf0333a6b798` | After0221; migration-first; routes use v2 command only after apply. |
| 0223 / `0223_machine_inventory_and_setup_readings.sql` | `e928c11f844922c7f40cf48598223407299e2644` | `12038b1eab95d84f0ed84b235f0bf00641f6e06007e6ba5008066fc0d852b948` | After0222; migration-first; frozen bytes; separate model activation hold. |
| 0224 / `0224_us_settlement_method_guard.sql` | `ccc4be50024e017092cad2171a7d39017eb623ad` | `761a76fbb04adc03f13b82d1e7e22594d688a7ba9d7bf53ae6fe742f83003246` | After0223; migration-first; US settlement app follows apply. |
| 0225 / `0225_public_new_client_practitioner_selection.sql` | `2e9f47dd922a942199c75419b3219ab650efe821` | `61d69c6f50ea66963298ff44ad27f21a8cef640e81f1f428b9c778d29a5892ab` | After0224; migration-first; picker ships only with0222 v2 route. |
| 0226 / `0226_studio_sms_sender_unpurchased_release.sql` | `1f813dfa843471b086678953754613a4460c733f` | `1ee108d11c2ce3ffe7bcd7baa9a44082c6c6d5369bfb7f3ca1d80489fd9ca0e4` | After0225; migration-first; no provider purchase/provision/send. |
| 0227 / `0227_email_receipt_quarantine_bound.sql` | `92fcdcccc4543b433827e44754f08f0078852505` | `8b62d4d8b9c32608a0d2c9884184752068c64679eab2f913b04de9ba3a7e0313` | After0226; migration-first; per-change apply approval. |
| 0228 / `0228_legacy_new_client_refusal_atomicity.sql` | `2e9f47dd922a942199c75419b3219ab650efe821` | `0d43f23e16ec67a54cbe7df98e5c1a09f66321149ded4f43062fd2baae4841a3` | After0227; migration-first. |
| 0229 / `0229_studio_sms_sender_campaign_bindings.sql` | `b290d12591cccbd268f947384e8462db50c297d1` | `fe1499a590a90ad13597627c186010aaf0a486be7e2c3890cd31264d97d96f86` | After0228; migration-first; additive campaign-binding snapshot. |
| 0230 / `0230_studio_sms_sender_stop_preflights.sql` | `e61e5e6611ac48af0ba094ea1bf91934c84d44d2` | `6fd46332f04a463890350041005626ffc7977751fd2e6c976c5530a8812aceaa` | After0229; migration-first; STOP-preflight extension replaces0229 snapshot. |
| 0231 / `0231_client_identification_portrait.sql` | `affcb86727324b2c2505f5185b3ba3db3e9f4545` | `b9ad60aa947cb63a8f4b8c1c5dd273d03d6f58dbaa1bdb8dba895cfce1bcddf1` | Approvedcomplete0213–0230 ownerprefix→0231b9ad BEFORE matchingportraitapp;0232d58after0231 BEFOREstage-selectingapp. No claimthese two alone implyevery0213–0246dependencyneededforanyparticularapp. General/root ownminimalprefixclassification. Frozen0223unchanged; legitimateowner0234 scope mustfollowOPS, staleoldpacket held#920/0234 wording not newexclusionauthority. |
| 0232 / `0232_treatment_image_capture_stage.sql` | `a4a717f456db2113aa523eec299500495442e207` | `d58a05a21bb0de0a7cab8ac84ed936aa269634d6dc6b2c735760f291d2f526d4` | Approvedcomplete0213–0230 ownerprefix→0231b9ad BEFORE matchingportraitapp;0232d58after0231 BEFOREstage-selectingapp. No claimthese two alone implyevery0213–0246dependencyneededforanyparticularapp. General/root ownminimalprefixclassification. Frozen0223unchanged; legitimateowner0234 scope mustfollowOPS, staleoldpacket held#920/0234 wording not newexclusionauthority. |
| 0233 / `0233_clinical_records_audit_command.sql` | `d07f0b354278190c705ffaa2ce015d9d19c9abca` | `2f2844fd92ff5ad744757ad8955ad238d79a99ceac9c25b5c5d77d864ab8621c` | After 0232 and entire contiguous prefix; before clinical-print application release. Hosted apply remains held. |
| 0234 / `0234_client_self_service_controls.sql` | `02617476ec948588c5dc222d3993991b72e16226` | `41af062c7c44d647589fc98fc5fc7b5956812a6b696be1bc57efad12d7f9633f` | Preserve existing reviewed per-owner contract; no new apply/activation authority. See existing source-manifest and held release packets. |
| 0235 / `0235_machine_finite_readings.sql` | `77a005f27b6104f70499cfd05c9f85ae16eed10a` | `2161c333016c28ddf473b05dae31c57674dc41fa8f18373b75d58ce7ee15fbb2` | Preserve existing reviewed per-owner contract; no new apply/activation authority. See existing source-manifest and held release packets. |
| 0236 / `0236_delivery_incident_retained_failures.sql` | `77a005f27b6104f70499cfd05c9f85ae16eed10a` | `b83747ac1b86f54b8633571bd72ec732d904b0acf6bd1d073bc93f50b4c30060` | Preserve existing reviewed per-owner contract; no new apply/activation authority. See existing source-manifest and held release packets. |
| 0237 / `0237_machine_native_text_readings.sql` | `77a005f27b6104f70499cfd05c9f85ae16eed10a` | `e565db62660ad237fa8b8541a2e021d9d755a8b7fb89492d436c251979db24e2` | Preserve existing reviewed per-owner contract; no new apply/activation authority. See existing source-manifest and held release packets. |
| 0238 / `0238_stripe_account_country_alert.sql` | `16161329878d1536e001bb42bb24f4a5c4d02d5e` | `716e833ecafd1b82d20edda7aca76d88c59f294548e5c27a3abaa4ea6f9d251a` | SCHEMA FIRST for dependent dedup caller; additive function compatible with old runtime but old writers still duplicate. New runtime without function retains country mismatch refusal but cannot persist first incident. No mixed-version dedup guarantee. |
| 0239 / `0239_bound_payment_event_reconciliation.sql` | `c3dda9d53f40d15654652b4a6b4e6c000d673985` | `85a59bb59e6686d571043b290fa7c502729537d3be5afb65df10aff71914810a` | COORDINATED SCHEMA+RUNTIME WITH MONEY-WRITE HOLD. Old unbound3arg success RPC loses all runtime EXECUTE. New runtime requires new bound command; missing RPC fails/refuses and retains event retry. Old direct failed/refund writers remain a risk until drained; ACL closure is not universal table-write closure. |
| 0240 / `0240_provider_refund_status.sql` | `e858d1c9ade2acff3d22aa9069303652bae4ed39` | `129f5e77b41de437e03a198c8947f8e86398b397f61e63e1c2db34d5acfbb89f` | 0239 BEFORE0240; compatible schema/evidence required before actual-refund callers, including the two nullable charge-aggregate provenance columns. Signed full captured charge plus complete distinct bound Refund set; actual succeeded amounts must sum to the original total. Actual individual Refund fields stay truthful and separate. Money-write hold/old-writer drain; no new caller against old240 shape. |
| 0241 / `0241_session_appointment_coalesce_identity.sql` | `f1f4785d54c109570f6b3dffef9e7902f762a41a` | `39aa9596f97717c8e153267da62e8cbb0da15818645d9e6a559e640cafc641b8` | SCHEMA FIRST compatible with existing old/new four/five-argument start_session APIs; code containment4f102 may precede. |
| 0242 / `0242_close_direct_generic_audit_inserts.sql` | `b9c421bbd287d38422168aff26626f93091e108a` | `98707acb9053dfa78fadb7eaff59fcc98db678a9aee19b2375ec6ffa011c2f40` | COORDINATED WRITE HOLD / SCHEMA+APP. Two fixed trusted-owner definer commands retain0178 runtime practitioners SELECT-only; exactowner/nonassumability/non-grantable serviceEXEC/context preflight. Current actor/member/owner rowlock and fixedaudit INSERT atomic. MissingRPC withholds export; archive warning preserves committedstate. No old directINSERT fallback. |
| 0243 / `0243_intake_revision_cas_and_profile_sync.sql` | `d2d515e389dfc1e358a82eb0cdde2ad4c1317db4` | `3e8c89a857b3c450ac3c87257208b206ea42dcb415fcf46720ee35256976d332` | ADDITIVE SCHEMA FIRST: revision/all-writer bump and service-only CAS/profile RPC remain compatible with legacy direct writes. Transitional stage does NOT close direct-DML clobber. Deploy/verify all public/assisted CAS callers and rollback artifacts, drain old editors/processes/profile callbacks, then separately gated0248 enforcement. |
| 0244 / `0244_treatment_reading_change_history.sql` | `50fafeb50a8e7ca232ada57f08559d63ec06c0dc` | `046d5d11f06d011fd00fc994770382e1bf72079694d4eb0aaac0a69be2bb5964` | SCHEMA/REGISTRY TOGETHER on reviewed aligned prefix; old command APIs remain but every supported reading UPDATE now needs a real active attributed actor. Not blanket old-app/maintenance compatibility. |
| 0245 / `0245_ordered_card_setup_success.sql` | `c878000792a8d7058fa750ec3e19be7d00b61756` | `623f967469cbc4bb5d29b38828fa95fd51539d4187af6b2b4d50a6900ca323ad` | Coordinated schema/runtime with setup-write drain; old unordered API closes, unknownlegacy order refuses; no automatic evidence adoption. |
| 0246 / `0246_intake_questionnaire_snapshot.sql` | `131db9a8618a1cfd52ccc94fb4e4ca10d251b211` | `03a30dab56524b87ebefdf2e7b915d7717b1a9de6bed87f34b039a41dfc64b1a` | SCHEMA FIRST before known snapshot issuance; compatible serving/rollback decoders or hold known-row writes. Legacy NULL remains UNKNOWN/no adoption/backfill/grants. Preserve243 atomic CAS/profile write and issued clinical evidence basis. |

**Ordering is staged, never one bulk apply.** 0242 requires matching governed callers, a coordinated affected-write hold and old generic-INSERT/transaction disposition. BOTH0243AND0246 precede intake serving, including explicit NULL issuers; the selected serving AND rollback artifacts retain CAS, strict decoder and NULL-unverified issuance. 0244 requires protected pending registry, active-actor attribution and accountable cleanup/retention; no export grant or purge rollback. Transitional direct writes are NOT claimed closed: separately held0248 enforcement follows verified serving/rollback readers and a finite old DB/HTTP/JavaScript/editor/post-submit-profile continuation disposition. 0239/0240 and0245 require their exact compatible financial callers and old-writer holds/drain; the four-file caller union and finite246 fixtures remain preparation gates. The0249 producer/fence/queued-provider-work cutover is separate and excluded, not silently activated by this prefix. Verified studio jurisdictions/onboarding currencies and portrait consent/retention remain open scoped decisions; no default backfill is inferred.

**Executed evidence and limits:** APP-onlyed237 had524testsPASS/two missing-source casesFAIL plus two collection failures for absent0242/0243/0246; these failures remain retained. Registry test type error was corrected by its owner with all assertions retained, successor44bb:27registryPASS/lint/prepush/fullTSC0. In the2026-10-22 source-only composition, the34published files were copied byte-identically; no SQLcommand was executed. At commit029390b8, the22selected clinical/audit suites passed588cases after source dependencies were included; the original missing-source failures remain retained. Canonical checks passed121cases and failedX3 on present-tense source wording; that documentation wording is being corrected without changing the test. Financial-union/fixture integration, realDB/browser/currentreview/CI and exact serving/rollback deployment artifacts remain UNRUN. Existing source and prior integrated proof are reused only by unchanged scope, never as new246 database acceptance. Historical failures and physical/provider/human acceptance remain open.

## Previous state (reconciled 2026-10-20; historical 0212 source reconciliation preserved)

> **This is a documentation/source reconciliation of an existing apply, not an authorization or execution of an apply.** A fresh read-only query on 2026-10-19 at 21:23:10.258674Z ran with `transaction_read_only=on` against the verified canonical Hone production project: migration history max **0212**, **211** rows, exactly one each for 0211 and 0212, and no entries above 0212. Migration-history presence establishes a recorded apply; it does not by itself claim a table's present existence or contents.
>
> Existing apply receipt `cead71c5` records the successful migration-first apply from reviewed PR #832 head `7116c66848574b0e02e7c2b8f500a6d3198edb58`. The exact source is `supabase/migrations/0212_email_delivery_events.sql`, 44,462 bytes, Git blob `cd8a4908fdad8b68e917842d5ffe1590c86eb875`, raw SHA-256 `cc2abfa3059157b841c1c1c095a84045410121be13d96ff93e34f8332f81d6d1`. The source was restored here byte-identically from existing commit `cbb567afed08550e29e165bdc91adb4324a93181`; no SQL bytes were edited. The stored-history statement serialization hash `bc13731bb8c36b8a1db2f5a5185d0700308e598e92347a3ab87df696814ef142` is not the raw migration checksum. No server apply timestamp was captured, so `hosted_applied_at` remains null.
>
> The prior production record's 0211 declaration and missing 0212 source were stale repository documentation/source, not grounds to reapply. The full 0211 apply account below remains unchanged as historical evidence. **Do not reapply 0212.** No hosted database, migration history, schema, table or row was changed in this reconciliation.
>
> Repository and hosted migration state reconcile, with nothing pending and nothing remote-only.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0212** (`0212_email_delivery_events.sql`), recorded in read-only history as described above. |
| **Repo migration max** | **0212** on this branch; the restored source file matches the existing applied source checksum exactly. |
| **Remote-only migrations** | **none** after restoring the exact applied 0212 source. |
| **Pending migrations** | **none** on this branch. |
| **Next free migration** | Next free number is **0213**, derived by `npm run migration:state` from this tree's migration filenames; not claimed by this record. |
| **Project ref** | Canonical Hone production project; see the verified linked-project evidence retained in the apply receipt. No credentials or new project identifiers are recorded here. |
| **0212 apply source** | PR #832 reviewed head `7116c66848574b0e02e7c2b8f500a6d3198edb58`; exact raw file SHA-256 `cc2abfa3059157b841c1c1c095a84045410121be13d96ff93e34f8332f81d6d1`; source reintroduced unchanged from `cbb567afed08550e29e165bdc91adb4324a93181`. |
| **Apply timestamp** | `hosted_applied_at` remains `null`; the receipt contains client-side bounds and a server history bracket, not a server-generated apply timestamp. |


## Previous state (verified 2026-10-12, post-0211 apply; historical 0211 record preserved)

> **0211 APPLIED MIGRATION-FIRST, FROM THE REVIEWED #827 HEAD, BEFORE ANY MERGE.**
> `0211_client_sms_permission_guard.sql` was applied to production on
> 2026-10-12 under explicit per-change owner authorization (D1 / DEC-1), from
> `481e60c60ae8c873a2e1b6e2a0ccc5b9dc0b8c11`. **#827 was NOT merged and no
> application code was deployed.**
>
> **THE RULES ADOPTED WITH THE APPROVAL** (#827 "Remaining decisions" 1 and 2, as recommended):
> - a member may record a client's withdrawal by a direct write, with source `practitioner`, stamped by the database clock;
> - trusted roles also obey write-once consent and terminal opt-out, so any future START or re-subscribe flow needs its own migration.
>
> **THE GATES, EACH REQUIRED TO PASS BEFORE THE PUSH.**
> - The file's sha256 `33232496322727b2db67e33f15a38bd6281898d112d4d6b4d3b25534766578c3` matched the authorized value.
> - The linked project read the production project, named **Hone**, in the link file, `linked-project.json` and `supabase projects list`.
> - A **fresh detached throwaway** worktree at the reviewed head, with a clean tree, never a shared checkout.
> - `supabase migration list --linked` showed remote max `0210` with `0211` as the **only** local-only row and **no** remote-only row, across 210 rows.
> - The **dry run listed exactly `0211_client_sms_permission_guard.sql`**.
> - The read-only preflight found **no** trigger on `public.clients`, and recorded 136 clients, 54 consents (54 with a source) and 0 opt-outs.
> - The head carried green CI (run `38164242975`). The operator **accepted a missing shepherd receipt** for this migration-only apply: the shepherd returned `UNKNOWN` (`read_failed`) because `HONE_ENG_READ_TOKEN` was not set in the applying session. **It is recorded as UNKNOWN, never green.**
>
> **THE APPLY.** One `supabase db push --linked` (CLI 2.102.0), **without `--include-all`**, run once,
> **exit code 0**. The only output beyond progress was the expected NOTICE from the file's own
> `drop trigger if exists`. The client-side window, from the final gate assertions to the push
> returning, was `2026-10-12T19:40:01.830Z`-`19:41:21.758Z`. It bounds the push from outside and is
> **not** a server apply time, so `hosted_applied_at` stays null. Server bracket: `19:39:21.592596Z`
> (0210, 209 rows) to `19:41:53.41194Z` (0211, 210 rows).
>
> **WHAT IT ADDED, AND ONLY THAT:**
> - one `SECURITY INVOKER` function, `public.clients_sms_permission_guard()`: `prosecdef` false, `search_path` pinned to `pg_catalog, pg_temp`, execute revoked from `public`, `anon`, `authenticated` and `service_role`;
> - one trigger, `clients_sms_permission_guard`, `BEFORE INSERT OR UPDATE OF sms_consent_at, sms_consent_source, sms_opted_out_at, sms_opt_out_source`, enabled (`O`).
>
> **WHAT IT DID NOT CHANGE:**
> - no table, column, constraint, policy, index or grant; `authenticated` still holds INSERT and UPDATE on `clients`;
> - **zero rows written**: 136 clients, 54 consents (54 sources) and 0 opt-outs after the apply, identical to the preflight.
>
> **POST-APPLY VERIFICATION, all read-only.**
> - `supabase migration list --linked`: 210 rows, no mismatch. `0211` present exactly once, `0210` exactly once and not re-applied, nothing above `0211`.
> - `verify-production.mjs`: **10 PASS, 1 FAIL, 1 INCOMPLETE**, with "Remote migration max: = 0211". The FAIL is the two accepted historical payment alerts (`session_payment_succeeded_write_zero_rows`, 2026-09-17 and 2026-09-27), unchanged. The INCOMPLETE is the scheduler heartbeat, with no Upstash env on the apply host.
> - `check-stripe-gates.mjs`: **15 PASS, 0 FAIL**.
> - **0** critical-or-error `ops_alerts` in the preceding hour, and 0 since 19:40Z.
>
> **`0212` (#832) WAS NOT APPLIED.** Its approval (DEC-2) is conditional on clean exact-head Codex
> review evidence for `ba8fc5057c1ab3c331caec4be64801f5e8d901b0`, which was requested and was not
> available at the time of this record.
>
> `0211` is now **FROZEN**. Any correction is a new forward migration; there is no
> manual down-migration.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0211** (`0211_client_sms_permission_guard.sql`), applied 2026-10-12 from #827's reviewed head. |
| **Repo migration max** | **0211** on this branch, so repo and hosted are equal here: the PARITY shape. A branch stacked above it carries its own pending suffix. |
| **Remote-only migrations** | **none**: no migration exists on production that this branch lacks. |
| **Pending migrations** | **none** on this branch. |
| **Next free migration** | Next free number is **0212**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`, and is **not claimed** here. The coordination record already holds it for #832. |
| **Project ref** | the production project, the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` and `supabase projects list`. |
| **Reviewed release head** | `481e60c60ae8c873a2e1b6e2a0ccc5b9dc0b8c11` (PR #827): CI green (run `38164242975`), 0 review threads, migration bytes reviewed byte-identical inside #831. The shepherd was UNKNOWN (`read_failed`), and that was accepted by the operator for this migration-only apply. |
| **Production application SHA at apply time** | `6c5eac80` (the #821 merge). **No application behaviour was deployed by this apply.** |

## Previous state (verified 2026-10-11, post-0210 apply; `0210` APPLIED, `0211` AUTHORED AND PENDING on the G3 branch)

> **0211 IS AUTHORED AND PENDING (added after the 0210 apply), on the draft G3 branch `fix/g3-client-sms-field-guard` only.**
> `0211_client_sms_permission_guard.sql` closes finding G3: studio members could rewrite a client's SMS consent and opt-out through the database API. It adds ONE `SECURITY INVOKER` trigger function and ONE trigger on `public.clients`, nothing else:
> - a member (`anon` / `authenticated`) can never add, change or remove SMS consent;
> - recorded consent evidence is write-once, and an opt-out is terminal, for every role;
> - a member may still record a withdrawal (source `practitioner`, on the database clock).
>
> No table, column, constraint, policy, index or grant changes, and no row is written. The census of every writer of the four fields, which the trigger must keep working, is in the migration header: the 0204 new-client booking command, the public booking action and the inbound STOP route.
>
> **NUMBERING, from a fresh census at authoring time (2026-10-11 ~18:00Z):** hosted max `0210` (read-only query), repository max `0210`, and no remote branch, open PR (#823 and #825 included) or worktree on this host carrying a migration above `0210`. `0211` was free and is used here. **It is not reserved beyond this draft:** issue #824 and WAIT v4 allocate their own numbers at write time, and the pending suffix must stay contiguous, so a lane that needs a migration before this one merges re-censuses, and stacks or renumbers. `0209` and `0210` stay frozen and byte-identical (pinned by `tests/migrations/0211-client-sms-permission-guard.test.ts`).
>
> **NOT APPLIED, NOT MERGED.** Apply it migration-first, under separate approval, from the exact reviewed head. No application change depends on it: either order is safe for the application, and the guard binds only raw member writes that no screen makes.
>
> **THE BLOCK BELOW IS THE 0210 APPLY RECORD.** Its hosted row is still current. Its repo-max, pending and next-free rows have been updated for `0211` while it is pending.

> **0210 APPLIED MIGRATION-FIRST, FROM THE REVIEWED #822 HEAD, BEFORE ANY MERGE.**
> `0210_sms_waitlist_join_acknowledgement.sql` was applied to production on
> 2026-10-11 under explicit per-change owner authorization (A4), from
> `3096e1f41dd00291e14885c16b8061e078b4b05d`. **#822 was NOT merged and no
> application code was deployed.**
>
> **THE GATES, EACH REQUIRED TO PASS BEFORE THE PUSH.**
> - The file's sha256 `b1d33743235644447da41a17778e890c05c14deda6c299303cc5febdceea7157` (28,104 bytes, blob `a6168bba87efc1d776c6780b3f2144bc1195b51c`) matched the authorized value.
> - The linked project read the production project, named **Hone**, in the link file and in `supabase projects list`.
> - A **fresh detached throwaway** worktree at the reviewed head — never a shared checkout.
> - Census: repo 0210, hosted 0209, pending `0210`, next free 0211, permanently skipped 0158.
> - `supabase migration list --linked` showed `0210` as the **only** local-only row, with **no** remote-only row.
> - The **dry run listed exactly `0210_sms_waitlist_join_acknowledgement.sql`**, asserted programmatically from the bullet lines.
> - The read-only preflight: 0 rows that would fail the new purpose, subject or version checks; the FK target `UNIQUE (id, studio_id)` present; none of 0210's objects present; `public.sms_normalized_phone` IMMUTABLE and byte-identical to the reviewed chain; `studios_waitlist_sms_on` 0.
> - The head carried green CI (run 38107988921), a clean explicit exact-head review ("Reviewed commit `3096e1f41d`"), 0 unresolved review threads, and the operator's live shepherd `CANDIDATE_READY_FOR_HUMAN_REVIEW` (2026-10-11T08:08:55Z).
>
> **THE APPLY.** One `supabase db push --linked --yes`, **without `--include-all`**,
> run once, **exit code 0**, no NOTICE, WARNING or ERROR. The client-side window was
> `2026-10-11T08:20:37.447Z`-`08:21:07.383Z` (~29.9 s), which is **not** a server
> apply time; `hosted_applied_at` stays null.
>
> **COMPLETE STATEMENT INVENTORY — thirty statements**, inside the file's own
> `begin;` / `set local lock_timeout = '5s';` / `commit;`:
> - **one `add column`** (`sms_outbound_messages.waitlist_entry_id uuid`, nullable, no default);
> - **three `drop constraint` and four `add constraint`**: the ledger's purpose and subject checks replaced whole for the fifth purpose `waitlist_join_acknowledgement` and its entry subject; the composite same-studio FK `(waitlist_entry_id, studio_id)` → `new_client_waitlist_entries (id, studio_id)` on delete cascade; the entries' wording-version check widened to v1 or v2;
> - **one `create unique index`** (`sms_outbound_messages_one_join_ack_per_entry`) and **one `create index`** (`new_client_waitlist_entries_sms_number_idx` on `public.sms_normalized_phone(phone)`, the cooldown lookup's access path, from the D3 architecture review for Codex P2 4239987967);
> - **three `create or replace function`**: the identity guard (one write-once clause added), `claim_waitlist_join_ack_sms` (serialised per normalized number by a transaction-level advisory lock, every lock wait bounded by its own 5 s `lock_timeout`) and `join_new_client_waitlist_with_phone_and_sms_answer`;
> - **eight `revoke execute`, two `grant execute … to service_role`, one `revoke all`** on the guard, and **six `comment on`**.
>
> NO table created or dropped, NO column dropped, NO trigger or policy created, and
> **zero** migration-level DML. 0208's signup command is not redefined, dropped or re-granted.
>
> **WHAT IT CHANGED, AND ONLY THAT**, across the read-only before/after pair:
> `max_version` 0209 → **0210**; `history_rows` 208 → **209**; `v0210_rows` 0 → **1**;
> `has_waitlist_entry_id` false → **true**; `new_commands` 0 → **2** (both `service_role`
> only); `version_check` v1 → **v1 or v2**; `public_columns` 1,481 → **1,482**; and the
> catalog equals `EXPECTED_POST_APPLY_0210.json` on all ten fields — including the function
> fingerprints (claim `b9721f23…`, signup `49bf151a…`, guard `1f5ff03a…`), the **exact**
> values pre-proved on an isolated PostgreSQL 17.6 stack matching production's 17.6.
>
> **WHAT IT DID NOT CHANGE**, each verified against the before reading:
> - `signup_0208_md5` `f5fd4ac6fb32769e892b4aa13dbe8d6a` and `other_functions_md5` `c50c4578b3a79db07d20c686371ce2e0`;
> - `studio_switches_md5` `6aa05fe5c3cf36c6d72d29402c7a9a5f` and **`studios_waitlist_sms_on` 0 — the pilot studio's waitlist SMS remains OFF**;
> - `join_ack_rows` 0; `unresolved_critical_ids`, still exactly the two accepted historical payment alerts; `critical_error_24h` 0;
> - `ledger_rows` 3, `entries_total` 61, `consents_total` 1 — none moved during the window.
>
> **POST-APPLY VERIFICATION, all read-only.**
> - `supabase migration list --linked`: `0210` on both sides; nothing local-only or remote-only. `0210` present exactly once, `0209` exactly once and not re-applied, nothing above `0210`.
> - `verify-production.mjs`: **10 PASS, 1 FAIL, 1 INCOMPLETE**, with "Remote migration max: = 0210". The FAIL is the two accepted payment alerts; the INCOMPLETE is the scheduler heartbeat, no Upstash env on the apply host.
> - `check-stripe-gates.mjs`: **15 PASS**.
> - **0** critical-or-error `ops_alerts` in the preceding hour, and 0 alerts of any kind since the apply.
>
> `0210` is now **FROZEN**. Any correction is a new forward migration; there is no
> manual down-migration.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0210** (`0210_sms_waitlist_join_acknowledgement.sql`), applied 2026-10-11 from #822's reviewed head. |
| **Repo migration max** | **0211** — `0211_client_sms_permission_guard.sql`, authored on the draft G3 branch: one `SECURITY INVOKER` trigger function and one trigger on `public.clients`. `0209` and `0210` are byte-identical. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0211`** — `0211_client_sms_permission_guard.sql`, **NOT applied**, so `repo > hosted` by exactly one: the MIGRATION-FIRST PENDING shape. Apply it migration-first, under separate approval, before or with the merge of its branch. |
| **Next free migration** | Next free number is **0212**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`, and is **not claimed** here. A lane that needs it must stack on `0211` or wait for it, because the pending suffix must be contiguous. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` and `supabase projects list`. |
| **Reviewed release head** | `3096e1f41dd00291e14885c16b8061e078b4b05d` (PR #822) — CI green (run 38107988921), explicit exact-head review clean ("Reviewed commit `3096e1f41d`"), 3 of 3 review threads resolved, operator shepherd `CANDIDATE_READY_FOR_HUMAN_REVIEW` (2026-10-11T08:08:55Z). |
| **Production application SHA at apply time** | `0e16257ed7332d512cc4d500377a790d7c66b9b5` (the #820 merge). **No application behaviour was deployed by this apply.** |

## Previous state (verified 2026-10-10, post-0209 apply; `0209` APPLIED, `0210` AUTHORED AND PENDING on the SMS-04 branch)

> **0210 IS AUTHORED AND PENDING (added after the 0209 apply), on the SMS-04 branch `feat/sms-04-waitlist-join-ack` only.**
> `0210_sms_waitlist_join_acknowledgement.sql` does two things:
> - **A phone number becomes required for every new public waitlist signup.** A new signup command, `join_new_client_waitlist_with_phone_and_sms_answer`, refuses a missing or unsendable phone for a Yes and a No alike, and records a Yes as wording version 2. 0208's command is left in place, unchanged, for the deployed application.
> - **The waitlist join acknowledgement text.** It adds a fifth SMS ledger purpose with its own subject column, a once-per-entry index, and the `service_role`-only claim `claim_waitlist_join_ack_sms`.
>
> It also widens the wording-version check to v1 or v2, and indexes the entries' normalized phone (`new_client_waitlist_entries_sms_number_idx`) for the claim's one-text-per-number check. It writes no data.
>
> **0209 IS APPLIED AND FROZEN** (WAIT #820, merged into production as `0e16257e`). This tree carries it byte-identical (sha256 `9fa04999b974d70d838ba27800a22338b1f08fd7977f553dec38fba034e3f877`), so the pending suffix is exactly `0210`, contiguous from hosted + 1. `0210` is applied migration-first from this PR's reviewed head under its own approval, before this PR's application deploys.
>
> **NOT APPLIED, NOT MERGED.**
>
> **THE BLOCK BELOW IS THE 0209 APPLY RECORD.** Its hosted row is still current. Its repo-max, pending and next-free rows have been updated for `0210` while it is pending.

> **0209 APPLIED MIGRATION-FIRST, FROM THE REVIEWED #820 HEAD, BEFORE ANY MERGE.**
> `0209_public_slot_candidate_buffer_window.sql` was applied to production on
> 2026-10-10 under explicit per-change owner authorization (A1), from
> `0d45c3ca50e6d8840b3106a13dbfe19ae2278417`. **#820 was NOT merged and no
> application code was deployed.**
>
> **THE GATES, EACH REQUIRED TO PASS BEFORE THE PUSH.**
> - The file's sha256 `9fa04999b974d70d838ba27800a22338b1f08fd7977f553dec38fba034e3f877` (19,620 bytes, blob `bc185ae384ade382db874f8f4aad34a471dfd6cd`) matched the authorized value.
> - The linked project read the production project, named **Hone**.
> - A **fresh detached throwaway** worktree at the reviewed head — never a shared checkout.
> - Census: repo 0209, hosted 0208, pending `0209`, next free 0210, permanently skipped 0158.
> - `supabase migration list --linked` showed `0209` as the **only** local-only row, with **no** remote-only row.
> - The **dry run listed exactly `0209_public_slot_candidate_buffer_window.sql`**, asserted programmatically from the bullet lines.
>
> **THE APPLY.** One `supabase db push --linked --yes`, **without `--include-all`**,
> run once, **exit code 0**, no NOTICE, WARNING or ERROR. The client-side window was
> `2026-10-10T16:07:27.389Z`-`16:08:05.718Z` (~38.3 s), which is **not** a server
> apply time; `hosted_applied_at` stays null.
>
> **COMPLETE STATEMENT INVENTORY — twelve statements**, inside the file's own
> `begin;` / `set local lock_timeout = '5s';` / `commit;`: **two
> `create or replace function`** (`public_booking_slot_candidates(uuid, date, integer)`
> and `public_reschedule_slot_candidates(uuid, date, integer, uuid, uuid)`, **both
> signatures unchanged**, so the 0170/0171 bodies are replaced in place), **eight
> `revoke execute`** (each function from `public`, `anon`, `authenticated` and
> `service_role`, by name) and **two `grant execute … to service_role`**. NO table,
> column, index, constraint, trigger, policy or `COMMENT ON`, and **zero**
> migration-level DML.
>
> **WHAT IT CHANGED, AND ONLY THAT**, across the read-only before/after pair:
> `max_version` 0208 → **0209**; `history_rows` 207 → **208**; `v0209_rows` 0 → **1**;
> and `slot_functions_md5` `4c09e5966982df27370d0a2ba803d9aa` →
> **`2adca657b9a1bd8113fefc6c7d64f04c`**, the exact value pre-proved on an isolated
> PostgreSQL 17.6 stack matching production's 17.6.
>
> **WHAT IT DID NOT CHANGE**, each verified against the before reading:
> - `slot_function_signatures`, and `slot_function_privileges` (`service_role` true, `anon` and `authenticated` false, for both);
> - `other_functions_md5` `12993331c7e48a354a2f24403a097f7c`;
> - 1,481 public columns, 119 user triggers, 7 studios;
> - `studio_switches_md5` `6aa05fe5c3cf36c6d72d29402c7a9a5f` and **`studios_waitlist_sms_on` 0 — the pilot studio's waitlist SMS remains OFF**;
> - `unresolved_critical_ids`, still exactly the two accepted historical payment alerts; `critical_error_24h` 0;
> - `ledger_rows` 2, `entries_total` 61, `consents_total` 1 — none moved during the window.
>
> **POST-APPLY VERIFICATION, all read-only.**
> - Both new bodies **executed** against production's schema (`booking_candidates` 0, `reschedule_candidates` 0; counts informational).
> - `verify-production.mjs`: **10 PASS, 1 FAIL, 1 INCOMPLETE**, with "Remote migration max: = 0209". The FAIL is the two accepted payment alerts; the INCOMPLETE is the scheduler heartbeat, no Upstash env on the apply host.
> - `check-stripe-gates.mjs`: **15 PASS**, 0 FAIL.
> - **0** critical-or-error `ops_alerts` in the preceding hour.
>
> `0209` is now **FROZEN**. Any correction is a new forward migration; there is no
> manual down-migration.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0209** (`0209_public_slot_candidate_buffer_window.sql`), applied 2026-10-10 from #820's reviewed head. |
| **Repo migration max** | **0210** — `0210_sms_waitlist_join_acknowledgement.sql`, authored on the SMS-04 branch (`feat/sms-04-waitlist-join-ack`).<br>It adds:<br>• a ledger subject column with a composite same-studio FK, its purpose and subject checks and a once-per-entry index;<br>• the ledger identity guard redefined with one clause;<br>• the wording-version check widened to v1/v2;<br>• an index on the entries' normalized phone for the claim's per-number check;<br>• two `service_role`-only commands.<br>No data. `0199`, `0202`, `0204`, `0206`, `0207` and `0208` stay byte-identical. `0209` (WAIT #820) is applied and frozen, and this tree carries it byte-identical. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0210`** only — `0210_sms_waitlist_join_acknowledgement.sql`, authored on the SMS-04 branch and **NOT applied**, so `repo > hosted` is the MIGRATION-FIRST PENDING shape and **not** a parity violation. `0209` is applied, so the suffix is contiguous. Apply `0210` from the reviewed head of its own PR, before that PR's application deploys. |
| **Next free migration** | Next free number is **0211**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. It is **not claimed** and **not allocated** — availability is not allocation. It must be re-censused immediately before anyone authors against it. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` and `supabase projects list`. |
| **Reviewed release head** | `0d45c3ca50e6d8840b3106a13dbfe19ae2278417` (PR #820) — CI **9 pass / 3 skipping / 0 fail** (run 38018893247), explicit exact-head Codex review clean ("Reviewed commit `0d45c3ca50`"), 0 review threads. |
| **Production application SHA at apply time** | `4564383c3171dac66cb21e40dc3190d26f22c072` (the #819 merge). **No application behaviour was deployed by this apply.** |

## Previous state (verified 2026-10-10, post-0208 apply; `0208` APPLIED, `0209` AUTHORED AND PENDING)

> **AUTHORED, NOT APPLIED — MIGRATION-FIRST PENDING.** WAIT-v4 PR0 authors
> `0209_public_slot_candidate_buffer_window.sql`. It is **not** applied to
> production, no production write was performed, and
> `docs/production/migration-state.json` is **untouched** — `hosted_migration_max`
> stays **0208**. The repository therefore sits legitimately ABOVE hosted, which
> is the second of the two legal shapes the parity guard admits.
>
> **COMPLETE STATEMENT INVENTORY.** Twelve statements, and nothing else: **two
> `create or replace function`** (`public_booking_slot_candidates`, 0170, and
> `public_reschedule_slot_candidates`, 0171), **eight `revoke execute`** — each
> function from `public`, `anon`, `authenticated` and `service_role` by name —
> and **two `grant execute` to `service_role`**, which is the posture 0170/0171
> already had. The revoke block is required, not decorative: Supabase's
> `ALTER DEFAULT PRIVILEGES` grants EXECUTE to `anon`, `authenticated` **and**
> `service_role` at function-create time, so each must be revoked explicitly by
> name (CLAUDE.md §5; missed once in 0129 and again in 0164). **NO** table,
> column, index, constraint, trigger, policy or `COMMENT ON`, and **zero**
> migration-level DML — no top-level `insert`/`update`/`delete`/`truncate`.
>
> **WHAT THE TWO FUNCTIONS DO WRONG TODAY.** Both read
> `studio_calendar_reservations` with `cr.ends_at > v_win_start` — the ACTUAL end
> — while re-applying the studio buffer to reach the PROTECTED end, so a 23:50
> appointment under a 30-minute buffer is protected to 00:20 and was never loaded
> for the following day. **Local midnight was offered and the write authority then
> refused it.** No table, column, index, constraint or trigger is touched, and
> there is **zero** migration-level DML. The file opens its own `begin;`/`commit;`
> with `set local lock_timeout = '5s'` inside the transaction. Both signatures are
> preserved exactly, so `create or replace` replaces the bodies in place.
>
> **THE EARLIER STACKING DEPENDENCY IS CLEARED.** `0209` was previously illegal
> standalone: the parity guard requires the pending suffix to be **CONTIGUOUS**
> from `hosted + 1`, admitting only PERMANENTLY-skipped slots, and `0208` was then
> only pending on the SMS-01 consent branch. `0208` is now **merged and applied**
> (#819, hosted max 0208), so the pending suffix is exactly `0209` and contiguous.
> Nothing about this change is stacked on another lane any more.
>
> **NONE OF 0206, 0207 OR 0208 TOUCHES THIS SURFACE.** None references
> `public_booking_slot_candidates` or `public_reschedule_slot_candidates`, so
> `0209` replaces the two bodies production is actually running.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0208** (`0208_waitlist_sms_consent_practitioner_and_signup_answer.sql`) — unchanged by this branch; no apply was performed or claimed. |
| **Repo migration max** | **0209** — this branch authors `0209_public_slot_candidate_buffer_window.sql` (WAIT-v4 PR0): **two `create or replace function`**, **eight `revoke execute`** and **two `grant execute` to `service_role`** — twelve statements total. No table, column, index, constraint, trigger, policy or `COMMENT ON`, and **no top-level `insert`/`update`/`delete`/`truncate`**. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0209`** only — authored on this branch and **NOT applied**, so `repo > hosted` is the MIGRATION-FIRST PENDING shape and **not** a parity violation. |
| **Next free migration** | Next free number is **0210**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`, and is **not claimed** here. |
| **Project ref** | the production project — the canonical **Hone** production project. No Supabase command was run against it for this change. |

## Previous state (verified 2026-10-10, post-0208 apply; `0208` APPLIED, repo == hosted)

> **0208 APPLIED MIGRATION-FIRST, FROM THE REVIEWED #819 HEAD, BEFORE ANY MERGE.**
> `0208_waitlist_sms_consent_practitioner_and_signup_answer.sql` was applied to production on 2026-10-10 under explicit per-change owner authorization, from the reviewed PR #819 head `82d2ef1acb7f17145ccfbb5274f587f87f85eceb`. It lets a studio owner record SMS consent a prospect gave outside Hone, and makes the public signup ask Yes or No. It is applied before the SMS-01 application that calls its commands is deployed, as runbook §1b requires.
>
> **THE GATES, EACH REQUIRED TO PASS BEFORE THE PUSH.**
> - The file's sha256 `1c6c512b6f59fc7cde5cc61f538b8acac4a526d9131df7c3e4a4b35d324637f0` (33,598 bytes) matched the authorized value.
> - The linked project read the production project, named **Hone**, in both the link file and `supabase projects list`.
> - `npm run migration:state` read repo `0208`, hosted `0207`, pending `0208`, next free `0209`.
> - `supabase migration list --linked` showed `0208` as the **only** local-only row, with no remote-only row.
> - The **dry run listed exactly `0208_waitlist_sms_consent_practitioner_and_signup_answer.sql`**, re-asserted programmatically.
> - The preflight read **0** practitioner-sourced consents, so 0208's own preflight could not refuse.
>
> **THE APPLY.**
> - One `supabase db push --linked --yes`, **without `--include-all`**, run once, **exit code 0**. Three expected notices (`drop constraint if exists`, skipping).
> - The client-side window was `2026-10-10T01:26:13.191Z` to `01:26:41.823Z` (about 28.6 s). It is **not** a server apply time.
> - The server-observed bracket: max `0207` with 206 history rows at 01:25:58.059Z, and max `0208` with 207 rows at 01:26:44.636Z.
>
> **WHAT IT CHANGED, AND ONLY THAT.**
> - Four nullable provenance columns on `new_client_waitlist_entries`; public columns 1,477 → 1,481.
> - Its four constraints, all validated.
> - The transition guard, now carrying the write-once clause for consent evidence.
> - The two commands, `record_waitlist_sms_consent_by_practitioner` and `join_new_client_waitlist_with_sms_answer`, with `EXECUTE` for `service_role` only.
> - It wrote no data.
>
> **WHAT IT DID NOT CHANGE**, each verified against a read-only baseline taken just before:
> - every other public function definition (fingerprint unchanged);
> - 119 user triggers, 0 SMS ledger rows, 7 studios, and every studio's four SMS switches (fingerprint unchanged);
> - **the pilot studio's SMS settings**: confirmation, 24h and 2h on; waitlist invitation off;
> - 0 studios with waitlist SMS on;
> - 60 waitlist entries, 0 consents, 0 practitioner-sourced consents, 0 opted-out prospects;
> - 0 critical or error alerts in 24h, with exactly the two accepted historical payment alerts unresolved.
>
> **NO APPLICATION CODE WAS DEPLOYED.** Production stays at `1bdc10ba` until #819 merges under separate approval, and the deployed application calls neither 0208 command. The consent backfill, activation and real messages are separate approvals.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0208** (`0208_waitlist_sms_consent_practitioner_and_signup_answer.sql`) |
| **Repo migration max** | **0208**: `0208_waitlist_sms_consent_practitioner_and_signup_answer.sql`, on PR #819. Four nullable columns, one composite FK, three consent checks (one replacing 0202's evidence check), the 0203 guard redefined with one write-once clause, and two `service_role`-only commands. No data. `0202`, `0203`, `0204` and `0207` stay byte-identical. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **none** — repo == hosted, PARITY. |
| **Next free migration** | Next free number is **0209**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. It is **not claimed** and **not allocated** — availability is not allocation. It must be re-censused immediately before anyone authors against it, and the parked WAIT-v4 PR0 candidate re-derives its number when it lands. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` and `supabase projects list` before the push. It is distinct from **Hone Staging** (the staging project), which was never contacted. |
| **Reviewed release head** | `82d2ef1acb7f17145ccfbb5274f587f87f85eceb` (PR #819, draft). At apply time: CI green (run 38002593747, database lane included); the exact-head Codex review was clean, naming the commit (`Reviewed commit: 82d2ef1acb`, comment 6090799757); all 3 review threads were resolved under explicit owner authorization. **Not merged at apply time.** |
| **Production application SHA at apply time** | `1bdc10ba271484ffd3fba7979fce77ab486fe9fa`. **No application code was deployed by this apply.** |

## Previous state (verified 2026-10-09, post-0207 apply; `0207` APPLIED, `0208` AUTHORED AND PENDING on the SMS-01 consent branch)

> **0208 IS AUTHORED AND PENDING (added after the 0207 apply), on the local SMS-01 consent branch only.**
> `0208_waitlist_sms_consent_practitioner_and_signup_answer.sql` lets a studio owner record SMS consent a prospect gave OUTSIDE Hone, and makes the public signup ask Yes or No. It adds four nullable provenance columns to `new_client_waitlist_entries` (who recorded it, through a same-studio composite FK; the permission scope; an evidence reference; and the day they agreed, when known), replaces 0202's evidence check with three legal shapes (none, self-service, practitioner), and carries 0203's transition guard forward verbatim with one added clause: consent evidence is **write-once**. It adds two `service_role`-only commands, `record_waitlist_sms_consent_by_practitioner` and `join_new_client_waitlist_with_sms_answer`. **No existing row is changed, no data is written, and no applied migration is edited.** It was numbered by `npm run migration:state` at 0208, the derived next free number, with nothing else claiming it in this tree.
>
> **NOT APPLIED, NOT PUSHED, NOT MERGED.** It is a tested patch for the SMS-01 owner. Apply it migration-first, under separate approval, before any application change that calls its commands is deployed: the signup form and the owner's consent control both call commands that exist only after 0208.
>
> **THE BLOCK BELOW IS THE 0207 APPLY RECORD.** Its hosted row is still current. Its repo-max, pending and next-free rows have been updated for `0208` while it is pending.

> **0207 APPLIED MIGRATION-FIRST, FROM THE REVIEWED #812 HEAD, BEFORE ANY MERGE.**
> `0207_sms_invitation_claim_serialized.sql` was applied to production on 2026-10-09 under explicit per-change owner authorization, from the reviewed PR #812 head `2998b6a30ecb656bc5b7b1b4bb946481f6f6af04`. It is the forward correction for Codex P2 4225516723: 0206's `FOR SHARE` let two claims of one invitation decide at once, so a claim waiting behind a rollback could claim an expired invitation. It was reviewed under Roadmap v1.25's convergence rule (handoff `SMS_01_INVITATION_CLAIM_CONCURRENCY_REVIEW_2026-10-09`) and proved by real two-session races with a negative control. **0206 was not re-applied** and stays byte-identical. **#812 was not merged and no application code was deployed.** The throwaway worktree's link files were removed and the worktree deleted afterwards.
>
> **THE GATES, EACH REQUIRED TO PASS BEFORE THE PUSH.**
> - The file's sha256 `e85239e027623daac7b21c0541458f370c9a7ecedf78baef171575aeb4ed87b5` (6,890 bytes) matched the authorized value, and 0206's was unchanged.
> - The linked project read the production project, named **Hone**.
> - `supabase migration list --linked` showed `0207` as the **only** local-only row.
> - The **dry run listed exactly `0207_sms_invitation_claim_serialized.sql`**, re-asserted programmatically.
>
> **THE APPLY.** One `supabase db push --linked --yes`, **without `--include-all`**, run once, **exit code 0**. The client-side window was `2026-10-09T01:54:40.901Z`–`01:55:09.382Z` (~28.5 s), which is **not** a server apply time. The server-observed bracket was 01:53:44.443Z (max 0206) to 01:55:30.447Z (max 0207).
>
> **WHAT IT CHANGED, AND ONLY THAT.** `claim_waitlist_invitation_sms` now locks the invitation row **`FOR NO KEY UPDATE`** instead of `FOR SHARE`, so claimers of one invitation run one at a time. Its catalog comment now says so. It is still `SECURITY DEFINER`, still has `search_path` pinned, and is still `service_role`-only.
>
> **WHAT IT DID NOT CHANGE**, each verified against a read-only baseline taken just before:
> - every other public function definition (fingerprint unchanged);
> - 1,477 public columns, 128 user triggers, 0 ledger rows, 7 studios;
> - **the pilot studio's SMS settings**: confirmation on, 24h on, 2h on, waitlist invitation off, and no sender rows;
> - 0 critical or error alerts.
>
> **PRODUCTION HEALTH.**
> - `check-stripe-gates.mjs`: **15 PASS**.
> - `verify-production.mjs`: **10 PASS** (remote max **0207**), 1 INCOMPLETE (the heartbeat, no Upstash env), and the **same pre-existing FAIL** recorded at the 0206 apply: 2 unresolved critical payment alerts from 2026-09-17 and 2026-09-27, which must be resolved, or accepted by the owner, before #812 merges.
>
> **THE BLOCK BELOW IS NOW HISTORY.** Its repo-max / pending / next-free rows were updated by #812 while `0207` was authored and pending, and are **preserved exactly as written**.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0207** (`0207_sms_invitation_claim_serialized.sql`) |
| **Repo migration max** | **0208** — `0208_waitlist_sms_consent_practitioner_and_signup_answer.sql`, authored on the SMS-01 consent branch. Four nullable columns, one composite FK, two checks (one replacing 0202's evidence check), the 0203 guard redefined with one write-once clause, and two `service_role`-only commands. No data. `0202`, `0203`, `0204` and `0207` stay byte-identical. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0208`** — `0208_waitlist_sms_consent_practitioner_and_signup_answer.sql`, **NOT applied**, so `repo > hosted` by exactly one and the chain is at MIGRATION-FIRST PENDING. Apply it migration-first, under separate approval, before the application that calls it is deployed. |
| **Next free migration** | Next free number is **0209**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. It is **not claimed** and **not allocated** — availability is not allocation. It must be re-censused immediately before anyone authors against it, and the parked WAIT-v4 PR0 candidate re-derives its number when it lands. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` and `supabase projects list` before the push. It is distinct from **Hone Staging** (the staging project), which was never contacted. |
| **Reviewed release head** | `2998b6a30ecb656bc5b7b1b4bb946481f6f6af04` (PR #812). At apply time: CI **13 pass** (run 37869009493), exact-head Codex review clean naming the commit (`Reviewed commit: 2998b6a30e`), **0** unresolved review threads (the two 2026-10-09 threads resolved under explicit owner authorization), and `mergeStateStatus` **CLEAN**. **Not merged at apply time.** |
| **Production application SHA at apply time** | `88f5e3cdea32845e6a40002b3627ea315d2bf70c`. **No application code was deployed by this apply.** |

## Previous state (verified 2026-10-09, post-0206 apply; `0206` APPLIED, repo == hosted)

> **0206 APPLIED MIGRATION-FIRST, FROM THE REVIEWED #812 HEAD, BEFORE ANY MERGE.**
> `0206_sms_delivery_foundation.sql` (SMS-00) was applied to production on 2026-10-09
> under explicit per-change owner authorization, from the reviewed PR #812 head
> `2467f347e1cad53a02d4d160957bb21ccae34afb`, using a throwaway detached worktree at that
> head and the pinned Supabase CLI 2.102.0. **#812 was NOT merged at apply time and no
> application code was deployed.** The worktree's link files were removed and the
> worktree deleted afterwards.
>
> **THE GATES, EACH REQUIRED TO PASS BEFORE THE PUSH.**
> - The linked project read the production project, named **Hone**.
> - The file's sha256 `e3cdaf222f39fc34fe04f7bf93cdbbef62f0b08c2b1033fd9c44010cda86b0ab` (32,472 bytes) matched the authorized value.
> - `supabase migration list --linked` showed `0206` as the **only** local-only row, and no remote-only row.
> - The **dry run listed exactly `0206_sms_delivery_foundation.sql`**, re-asserted programmatically before the push.
>
> **THE APPLY.** One `supabase db push --linked --yes`, **without `--include-all`**, run once, **exit code 0**, with no retry and no hand-copied SQL. The operator-observed **client-side** window was `2026-10-09T00:00:03.146Z`–`00:00:41.870Z` (~38.7 s), which is **not** a server apply time. The server emitted two expected NOTICEs from the file's own `drop trigger if exists` statements.
>
> **WHAT IT CREATED (additive only).**
> - One table, `sms_outbound_messages`: no body and no phone number; RLS on, no policy, no grant; two triggers on it.
> - One column, `studios.send_waitlist_invitation_sms boolean not null default false`.
> - Five `SECURITY DEFINER` commands executable by `service_role` only, with `search_path` pinned.
> - Two trigger functions closed to every role.
>
> **No trigger on any existing table, and no migration-level DML.**
>
> **POST-APPLY VERIFICATION (read-only).**
> - History: max(version) `0206`, 204 → 205 rows (exactly +1), `0206` once, `0205` not re-applied, nothing above.
> - The ledger table: 0 rows, RLS on, 0 policies, no table privilege for `anon`, `authenticated` or `service_role`.
> - The commands: all five present and executable by `service_role` only.
> - The studio switch: boolean, NOT NULL, default false, with **0 of 7** studios on (7 before and 7 after).
> - Triggers: only the two new ones, both on the new table (126 → 128).
> - Alerts: 0 critical or error ops alerts in the hour before and after.
>
> **PRODUCTION HEALTH.**
> - `check-stripe-gates.mjs`: **15 PASS**.
> - `verify-production.mjs`: **10 PASS, 1 INCOMPLETE, 1 FAIL**.
>   - The INCOMPLETE is the reminder heartbeat: no Upstash env on the apply host, the runbook's accepted case.
>   - The FAIL **pre-dates this apply and is unrelated to it**: 2 unresolved critical payment ops alerts, `session_payment_succeeded_write_zero_rows`, raised 2026-09-17 and 2026-09-27. Per the migration-first runbook it must be **resolved, or explicitly accepted by the owner, before #812 merges.**
>
> **0207 IS AUTHORED AND PENDING (added after the 0206 apply).** Codex P2 4225516723, on the head that recorded this apply, found that 0206's `FOR SHARE` let two claims of one invitation decide at once. If the first rolled back after expiry, the waiting second could claim an expired invitation. The forward correction `0207` serializes claimers on the invitation row. It was reviewed under Roadmap v1.25's convergence rule (handoff `SMS_01_INVITATION_CLAIM_CONCURRENCY_REVIEW_2026-10-09`) and proved by real two-session races with a negative control. The rows below that name `0207` were updated while it is pending.
>
> **NOTHING SENDS.** Every new path is behind a studio switch that defaults off. The application that calls the new commands ships only when #812 merges, which needs its own approval.
>
> **THE BLOCK BELOW IS NOW HISTORY.** Its repo-max / pending / next-free rows were updated by #812 while `0206` was authored and pending, and are **preserved exactly as written** rather than re-derived.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0206** (`0206_sms_delivery_foundation.sql`) |
| **Repo migration max** | **0207** — this branch (#812) now also authors `0207_sms_invitation_claim_serialized.sql`, the forward correction for Codex P2 4225516723. It redefines `claim_waitlist_invitation_sms` with the identical body apart from the row lock (`FOR SHARE` → `FOR NO KEY UPDATE`), re-asserts its revokes and `service_role` grant by name, and corrects its catalog comment. No table, index, constraint or trigger changes, and no data. `0206` stays byte-identical. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0207`** — `0207_sms_invitation_claim_serialized.sql`, authored on #812 and **NOT applied**, so `repo > hosted` by exactly one and the chain is at MIGRATION-FIRST PENDING. Apply it migration-first, under separate approval, before #812 merges. |
| **Next free migration** | Next free number is **0208**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. It is **not claimed** and **not allocated** — availability is not allocation. It must be re-censused immediately before anyone authors against it, and the parked WAIT-v4 PR0 candidate re-derives its number when it lands. |
| **Project ref** | the production project — the canonical **Hone** production project (PostgreSQL 17.6.1.121), confirmed from the applying worktree's `supabase/.temp/project-ref` and `supabase projects list` before the push. It is distinct from **Hone Staging** (the staging project), which was never contacted. |
| **Reviewed release head** | `2467f347e1cad53a02d4d160957bb21ccae34afb` (PR #812). At apply time: CI **13 pass** (run 37825205985), exact-head Codex review clean naming the commit (`Reviewed commit: 2467f347e1`), **0** unresolved review threads (two resolutions ratified by the owner on 2026-10-08), and `mergeStateStatus` **CLEAN**. **Not merged at apply time.** |
| **Production application SHA at apply time** | `88f5e3cdea32845e6a40002b3627ea315d2bf70c`. **No application code was deployed by this apply.** |

## Previous state (verified 2026-10-03, post-0205 apply; `0205` APPLIED, repo == hosted)

> **ONE DEFAULT, TWO COLUMN COMMENTS, AND ZERO ROWS WRITTEN.** The complete
> inventory is: **one `alter table public.studios alter column
> new_client_admission_mode_set_at set default now()`**, **two `comment on column`**
> (`_set_at`, `_set_by`), and **one `do` block containing two `update public.studios`
> statements PER REPAIR CANDIDATE** — a guard probe executed in order to be *refused*,
> inside an exception-handled subtransaction that rolls back on every path, and the
> bounded repair itself. No table created or dropped, no column added or dropped, no
> index, no constraint, no function, no trigger, **no grant or revoke**, and no
> `insert`/`delete`/`truncate` anywhere. The migration opens its own `begin;`/`commit;`
> with `set local lock_timeout = '5s'` **inside** the transaction.
>
> **THE WINDOW THE REPAIR EXISTS FOR WAS EMPTY, SO THE APPLY WROTE NOTHING.** A column
> default cannot reach a row that already exists, so 0205 carries a bounded repair for
> any studio created between the 2026-10-01 census and this apply. At apply time
> production held exactly **7** studios and **all 7 were census members**: zero
> candidates, the loop never executed, and the server emitted
> `0205: apply-time repair stamped 0 studio(s)`. **The per-candidate guard probe
> therefore did not run at all**, which is correct by construction — it exists to prove
> the guard polices the writes this migration actually makes, and it made none.
> All **7** studio rows were verified **byte-for-byte identical** before and after,
> across `mode`, `set_at`, `set_by` and `created_at`: the five unstamped legacy studios
> keep their NULL and their cutover ceremony, and the two owner-stamped studios are
> untouched. **None of the four fail-closed gates tripped** — census lineage 7 of 7
> present, zero off-shape unstamped non-census rows, no probe required, post-condition
> clean.
>
> **WHAT THE APPLY DID CHANGE.** `set_at` now defaults to `now()`, so every studio
> created from here is **born stamped and system-initialized at `open`** and no longer
> inherits the legacy cutover ceremony that belongs only to pre-0204 rows. The two
> column comments were replaced **forward**, because `0204` is applied and FROZEN and
> its descriptions had become false: non-null `set_at` no longer means "an owner chose".
> Both now also disclaim INSERT-time validation.
>
> **NO APPLICATION BEHAVIOUR SHIPPED WITH THIS APPLY.**
> `lib/booking/new-client-admission.ts` is byte-identical to production once comments
> are stripped, so unlike `0204` this release had **no deploy-order constraint** and the
> post-merge deployment is behaviourally a no-op.
>
> ⚠️ **ONE NUMBER WAS DISPLACED, AND THE WORK IT NAMED IS STILL OPEN.**
> [new-client-admission-execution-record.md](./new-client-admission-execution-record.md)
> earmarked **`0205`** for closing the `studios_admission_mode_guard()` grant deviation
> that `0204` left behind. `0205` was used for this change instead and contains **zero**
> grant or revoke statements, so **that deviation remains open** and must be closed by a
> NEW migration — `0206` at the earliest, re-censused immediately before anyone authors
> against it. The execution record is a historical release record and is **not** rewritten
> here.
>
> **THE BLOCK BELOW IS NOW HISTORY.** Its repo-max / pending / next-free rows were
> updated by #780 while `0205` was authored and pending, and are **preserved exactly as
> merged** rather than restored or re-derived.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0205** (`0205_new_studio_admission_default.sql`) |
| **Repo migration max** | **0206** — this branch authors `0206_sms_delivery_foundation.sql` (SMS-00): **one new table**, `sms_outbound_messages` (the outbound SMS delivery ledger, which holds no message body and no phone number), its four indexes and two triggers on it (none on any existing table); **four `service_role`-only commands** (`begin_appointment_sms_message`, `claim_waitlist_invitation_sms`, `settle_sms_message`, `record_sms_delivery_status`); and **one column on `studios`**, `send_waitlist_invitation_sms boolean not null default false`. Every new object is revoked from `public`, `anon`, `authenticated` and `service_role` BY NAME before the four commands are granted to `service_role` only; the table has RLS on and no policy. **Zero migration-level DML.** **AUTHORED, NOT APPLIED** — the chain has left parity and sits at **MIGRATION-FIRST PENDING**, the ordinary pre-apply position of a migration-bearing branch, not drift. The hosted row above carries the production claim and is unchanged by this branch. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0206`** — `0206_sms_delivery_foundation.sql`, authored on the SMS-00 branch and **NOT applied**, so `repo > hosted` by exactly one and the chain is at MIGRATION-FIRST PENDING. ⚠️ **NUMBER NOTE:** the parked WAIT-v4 PR0 candidate (local commit `e4a74605`, never pushed, no PR) authored a DIFFERENT `0206_public_slot_candidate_buffer_window.sql` and applied it to the shared LOCAL stack only; it holds no repository or hosted claim, and whichever of the two lands second re-derives its number with `npm run migration:state` at that moment. `0205` was the previous pending set and it was applied on **2026-10-03**, which is how the chain reached parity before this branch authored above it. |
| **Next free migration** | Next free number is **0207**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. It is **not claimed** and **not allocated** — availability is not allocation, nothing may assume it, and it must be re-censused immediately before anyone authors against it. **`0205` IS NO LONGER FREE** — it is applied and FROZEN. **`0206` IS NO LONGER FREE EITHER** — it is authored on this branch and pending apply. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` **before every** Supabase command and distinct from **Hone Staging** (the staging project), which was never contacted. |
| **Reviewed release head** | `da15b753f1547da7978ac995a5cc32fbeb0cbf5b` (PR #780) — the exact authorized head: CI **10 pass / 2 skipping / 0 non-green**, exact-head Codex review clean and naming the commit (`Reviewed commit: da15b753f1`), **0** unresolved review threads, and `mergeStateStatus` **CLEAN**. Merged as `ef611b8460a41613d6b98fcc2932b49f2b831867`; the applying tree's `0205` blob is identical to the reviewed head's. |
| **Production application SHA at apply time** | `ef611b8460a41613d6b98fcc2932b49f2b831867` (the #780 merge). **No application behaviour was deployed by this apply** — see above. |

## Previous state (verified 2026-10-01, post-0204 apply; `0204` APPLIED, repo == hosted)

> **ADDITIVE SCHEMA PLUS NEW AUTHORITY. ZERO MIGRATION-LEVEL DML.** The complete
> inventory is: **three `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`** on
> `public.studios` (`new_client_admission_mode` text NOT NULL DEFAULT `'open'`,
> `new_client_admission_mode_set_at` timestamptz, `new_client_admission_mode_set_by`
> uuid), **one CHECK constraint** (`studios_new_client_admission_mode_check`, closed
> to `open | waitlist | closed`), **six `create or replace function`**, **one
> `before update ... for each row` trigger** (`studios_admission_mode_guard`), and the
> revoke/grant block. No table created or dropped, no index, and **no top-level
> `insert`/`update`/`delete`/`truncate`** — verified by eliding all **seven**
> dollar-quoted function bodies before scanning. The migration opens its own
> `begin;`/`commit;` with `set local lock_timeout = '5s'` **inside** the transaction.
>
> **MIGRATION-FIRST, AND THE ORDER IS LOAD-BEARING.** The apply **preceded** the
> application deploy. An earlier revision of the activation plan deployed code at
> step 1 and applied at step 2; that became wrong the moment new-client booking
> started calling `create_public_appointment_for_new_client`, because between those
> two steps the function does not exist and **every ordinary new-client booking would
> have failed**. The fix was the order, not a missing-RPC fallback in the booking path.
>
> **THE APPLY CHANGED NO STUDIO'S BEHAVIOUR.** Every one of the **7** studio rows was
> left unstamped — `set_at` NULL, `set_by` NULL, mode `'open'` — so the legacy env
> bridge remained the sole authority until a studio was deliberately cut over. That is
> a dated reading taken immediately after the apply, not a claim about the table today.
>
> **THE TWO `drop function if exists` STATEMENTS WERE NO-OPS.**
> `create_public_appointment_for_new_client` had **zero** hosted overloads before the
> apply, confirmed read-only. The apply emitted three `NOTICE`s saying exactly that —
> the trigger did not exist, and neither overload existed. **Nothing live was dropped.**
> The statements exist so the migration stays safely re-appliable, not because
> production held an older shape.
>
> ⚠️ **ONE GRANT DEVIATION, CARRIED FORWARD AND NOT FIXED HERE.**
> `public.studios_admission_mode_guard()` received **no explicit `REVOKE`**, so
> Supabase's `ALTER DEFAULT PRIVILEGES` left `EXECUTE` with `anon`, `authenticated`,
> `service_role` **and `PUBLIC`**. It is **not exploitable** — its return type is
> `trigger`, and PostgreSQL refuses to invoke such a function outside a trigger
> context — but it is inconsistent with the discipline `0204` states for its own five
> other functions. **`0204` is APPLIED and FROZEN: this must be closed by a NEW
> migration, never by editing `0204`.**

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0204** (`0204_new_client_admission_mode.sql`) |
| **Repo migration max** | **0205** — this branch authors `0205_new_studio_admission_default.sql` (NEW-STUDIO-ADMISSION-DEFAULT): one `alter column ... set default now()` on `studios.new_client_admission_mode_set_at`, two `comment on column`, and **TWO `update public.studios` STATEMENTS**. The first is a PER-CANDIDATE GUARD PROBE: for each row the repair is about to write, it attempts **that row's own `set_at` write without the permit** and requires the guard to refuse it, inside an exception-handled subtransaction so the attempt is rolled back on every path and **can never persist** — a precondition, not a change. It probes the repair's exact mutation because a narrower probe does not cover it: a guard scoped to `set_by` refuses a `set_by` write while never firing for `set_at`. With no candidates it performs no probe and no repair. The second is the **BOUNDED APPLY-TIME REPAIR** over the census-to-apply window, and **that one CAN write rows** — it stamps `new_client_admission_mode_set_at = created_at` for studios provably created after 0204 that are still unstamped, which is the apply's real blast radius; it preserves every owner-stamped row and every genuine pre-0204 legacy row, and it aborts the apply rather than write under a model that does not match the data. **AUTHORED, NOT APPLIED** — the chain has left parity and sits at **MIGRATION-FIRST PENDING**, which is the ordinary pre-apply position of a migration-bearing branch, not drift. The hosted row above carries the production claim and is unchanged by this branch. |
| **Remote-only migrations** | **none** — derived by set arithmetic between the live remote version list (203 versions) and the applied tree's `supabase/migrations/*.sql`. ⚠️ **NOT** derived from `migration list --linked`: that command reports **false** remote-only rows when run from a worktree whose branch predates them, which it did during this release's preflight (a branch topping out at `0201` reported `0202`/`0203` as remote-only). Use the live version list, not the CLI's local comparison, whenever the invoking tree may not be the release tree. |
| **Pending migrations** | **`0205`** — `0205_new_studio_admission_default.sql`, authored on the NEW-STUDIO-ADMISSION-DEFAULT branch and **NOT applied**. Hosted remains at **`0204`**: verified live after the 0204 apply, `max(version)` in `supabase_migrations.schema_migrations` is **`0204`** with **203** rows total, and re-confirmed still `0204` immediately before this branch was refreshed onto the post-#779 production head. |
| **Next free migration** | Next free number is **0206**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. It is **not claimed** and **not allocated** — availability is not allocation, nothing may assume it, and it must be re-censused immediately before anyone authors against it. **`0204` IS NO LONGER FREE** — it is applied and FROZEN. **`0205` IS NO LONGER FREE** — this branch authors it. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` before every Supabase command and distinct from **Hone Staging** (the staging project), which was never contacted. |
| **Reviewed release head** | `d8617859831152306178b3ddca1126adcd5df54a` (PR #773) — the exact authorized head: tree clean and `tree == HEAD`, PR open and `MERGEABLE`/`CLEAN`, **0** non-green checks with the `browser e2e (local stack)` aggregator green, Vercel GREEN, exact-head Codex review **Completed at `d861785` with zero findings**, and **0 of 25** review threads unresolved. |
| **Production application SHA at apply time** | `a5e179f2e29789c3a1bfc93041d65ed1b4820eac` (the #770 merge). **Unchanged by this apply: no application code was deployed by it.** The #773 application was deployed afterwards — see the release record below. |
| **CLI** | `supabase` **2.102.0**, the pinned version — a grants-parity invariant, not a convenience. Invoked as `npx --yes supabase@2.102.0`; the ambient CLI on the apply host was **2.119.0** and was deliberately **not** used. |
| **Command** | `supabase db push --linked`, **without** `--include-all`, preceded by `--dry-run` which listed **`0204` only**. The dry-run set was then **re-asserted programmatically** (size `== 1` **and** name `== 0204_new_client_admission_mode.sql`) so the push could not execute on any other set. Applied **once**; exit code 0. No retry, no hand-copied SQL. |
| **`0204` sha256** | `186fa6cb3154c85d2987f1e75aeee6f7361004f1b535cc44a46a27f96b4db219` — computed from the file at the apply host immediately before the dry-run and re-checked at the moment of apply. ⚠️ **`0204` was revised during review**: an earlier head carried `ae778f2a1df114de4cb15d8ef3326b41b8bbaa58aa45f228a83ef0b9f2a36b29` (294 lines, later 794). That hash is **void** and must not be quoted. **An applied migration is FROZEN: never edit it.** |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` stays `null`. `supabase_migrations.schema_migrations` carries only `(version, statements, name)` — there is no timestamp column — so this limitation recurs by construction. **An operator-observed client-side window IS asserted**: `2026-10-01T20:01:04.049Z` – `2026-10-01T20:01:34.852Z` (~30.8 s), read from the apply host's clock around the single CLI invocation. **That window is NOT a server apply time and must never be copied into `hosted_applied_at`.** |
| **Pre-apply evidence (read-only)** | hosted max **`0203`** / **202** history rows · `0203` present exactly once · **`0204` ABSENT** · nothing above `0203` · **0** duplicate versions · no remote-only migration · `studios` columns matching `%admission%` = **0** · **all six** functions `0204` creates **ABSENT** · `create_public_appointment` **present** and not touched by `0204` · **5** pre-existing non-internal triggers on `public.studios`. |
| **Post-apply verification (read-only)** | hosted max **`0204`** / **203** history rows (**+1 exactly**) · `0204` present **exactly once** · `0203` still present exactly once and **not re-applied** · **nothing above `0204`** · **0** duplicate versions · the three columns present with expected types/nullability · CHECK constraint present · the five callable functions present · trigger present and **enabled** (`tgenabled = 'O'`), `studios` triggers **5 → 6** · exactly **ONE** FK relates `studios` and `practitioners` (`practitioners_studio_id_fkey`), so the `studio:studios(*)` embeds are intact · **all 7** studio rows unstamped (`set_at` NULL, `set_by` NULL, mode `'open'`). |
| **Old-application inertness (verified BEFORE the apply, both sides)** | The then-serving application `a5e179f2` referenced **none** of `0204`'s new names anywhere in `app/`, `lib/`, `middleware` or `types` — **0 files** for each of `set_new_client_admission_mode`, `effective_new_client_admission`, `assert_new_client_admission`, `join_new_client_waitlist_guarded`, `create_public_appointment_for_new_client`, `new_client_admission_mode`, `studios_admission_mode_guard`, `hone.admission_mode_studio_id`. Its public booking commit was `rpc("create_public_appointment")`, which `0204` neither creates nor replaces. The new trigger computes `is distinct from` on the three new fields and **returns early** when none changed, which an application without those columns in its generated types cannot do. |
| **Grants verified post-apply** | Revoked from `public`, `anon`, `authenticated` **and** `service_role` **by name**, then granted narrowly — re-verified with `has_function_privilege` plus an `aclexplode` check for `PUBLIC`: `set_new_client_admission_mode` → **`authenticated` only**; `join_new_client_waitlist_guarded` → **`service_role` only**; `create_public_appointment_for_new_client` → **`service_role` only**; `effective_new_client_admission` and `assert_new_client_admission` → **NOBODY**. The one exception is `studios_admission_mode_guard()`, recorded in the warning block above. |
| **`effective_new_client_admission` is NOT a presentation read** | It is `volatile` and executes `perform 1 from public.studios s where s.id = p_studio_id for no key update` — it takes a **row lock**. It is a commit-time authority. It was deliberately **not** invoked during verification; effective mode was derived behaviourally from the public page instead, so that no verification step took a lock on a studio row mid-cutover. |

| Migration | Hosted status | sha256 |
|---|---|---|
| `0200_waitlist_redeemed_unbooked_exit.sql` | **APPLIED** | `a6037f262c38df16fafe51a3178afc90c8fe2b814410eec4f2ad510fdd795158` |
| `0201_waitlist_exit_authority_contraction.sql` | **APPLIED** | `1567610577e84cb717c77cf8451d57a97150f8fc169de33df2d48370be5ef82f` |
| `0202_waitlist_profile_and_sms_consent_authority.sql` | **APPLIED** | `7a95e4e66c7c5fe50dbb2d7e73d54f7155c54f376a504ff2fbac47826dbb4ce1` |
| `0203_waitlist_mobile_verification_authority.sql` | **APPLIED** | `c9453ebb8d9a6c94ff1af534c4f2e9930470f2274d205ecf2ad52ecfadbe340b` |
| `0204_new_client_admission_mode.sql` | **APPLIED** | `186fa6cb3154c85d2987f1e75aeee6f7361004f1b535cc44a46a27f96b4db219` |

### NEW-CLIENT-MODE-01 release record — deploy, studio cutover, and step-G acceptance

The apply above is **one** of four distinct authorities exercised in this release.
They are separate on purpose and are recorded separately. The step-by-step execution
record lives in
[new-client-admission-execution-record.md](./new-client-admission-execution-record.md)
— split out of the activation plan, verbatim, so that plan could be frozen as the
operator contract; the plan itself is
[new-client-admission-activation.md](./new-client-admission-activation.md). This is the
release-level summary.

| Authority | Outcome |
|---|---|
| **1 · Migration apply** (plan step B) | `0204` applied, verified — the table above. |
| **2 · Code release** (plan step D) | PR **#773** merged as **`d7e712efa28c4c9ef8d2e224f9250cc68c4e6ae4`** at **2026-10-01T20:25:16Z** — a **true merge commit**, parents `[a5e179f2, d8617859]`; no squash, no rebase, no force push. Deployed as `dpl_AQrWznf5fKqLKPZiH4RNCgDFwxsZ`, `target=production`, `READY`, `aliasError=null`, holding `hone.care` and `www.hone.care`, ready **2026-10-01T20:27:33.821Z**. Containment verified: `d8617859` is an ancestor of `d7e712ef`. |
| **3 · Studio cutover** (plan step F — **one studio written; completeness UNKNOWN**) | **the pilot studio** (`id withheld`, slug withheld from this record) moved from stored `'open'`/unstamped to stored **`waitlist`**, `set_at` **`2026-10-01T21:35:33.139540Z`** — a **server-generated** instant, unlike the apply window. Written by **its own owner** through the product UI (Settings → Booking → `new-client-admission`), which calls `set_new_client_admission_mode`. **Not** written by the release controller: that connection runs as `postgres` with `auth.uid()` NULL, and the command re-derives authority via `is_studio_owner(p_studio_id)`, so it answers `not_authorized` and writes nothing. `set_by` resolves to a **`practitioners` row of this studio with `role = 'owner'`** — matched on `practitioners.id`, not `user_id`, because the command stores the resolved practitioner. **WHAT THIS WRITE DEFINITIVELY DID:** it moved the pilot studio's new-client admission **authority** from the legacy env bridge to the persisted `studios` row. A stamped row is answered as `persisted` before the bridge is consulted, so the env list no longer moves the pilot studio. **The pilot studio's effective ADMISSION MODE did not change** — it read WAITLIST on the public surface both before and after, which is a measured observation either side of the write, not an inference. ⚠️ **WHAT CANNOT BE SAID, AND WAS WRONGLY SAID IN AN EARLIER REVISION OF THIS ROW:** whether the pilot studio's **commit point** changed at that instant is **UNKNOWN**. Read on **2026-10-01**, immediately before the cutover, the pilot studio had **48** `new_client_waitlist_entries` rows pre-dating it — a dated reading, not a claim about the table now. Because an email-only join writes no row, those rows showed the pilot studio used the **durable** path **at the instants they were written**. They prove nothing about `NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS` immediately before step F, because **step E deliberately never read it**. The earlier revision used those rows to conclude the pilot studio was still on the live durable list and that its commit point therefore did not move; both conclusions are **withdrawn as unsupported**. This is precisely the inference the activation plan already prohibits — *"a studio that has waitlist entries may have been opened since"* — so the record had contradicted its own governing document. **Establishing it would require contemporaneous configuration evidence that was never captured, and it must not be asserted from rows, from `docs/`, or from stampedness.** |
| **4 · Durable-join acceptance** (plan step G) | **PASSED.** One synthetic prospect joined through the **public** waitlist form of the pilot studio at **2026-10-01T22:25:36.347700Z**, committing entry **`ff942ef2-a272-4549-a3b9-c5d000b05b69`** — `status` **`waiting`**, `source` **`public_booking`**, `joined_at_provenance` **`form`**, and `removed_at`/`claimed_at`/`invited_at`/`converted_at`/`converted_client_id`/`created_by_practitioner_id` all **NULL**. The pilot studio entries **48 → 49**; **globally 51 → 52**, so exactly one row was created anywhere. **The row is the check, and the row exists** — the legacy email-only path writes no row, so its non-use is proven by the row's existence rather than asserted. **No appointment** (the pilot studio 330 → 330) and **no client record** (78 → 78; three pre-existing clients carry that address, newest created 2026-09-19, zero since). **No SMS**: `sms_consent_at`, `sms_consent_source` and `mobile_verified_at` all NULL, and the waitlist surface has no SMS field at all. Both emails fired: the **studio notification was provider-accepted** (`new_client_waitlist_joined` logged `notification: "sent"`, a branch reached only on `accepted`), and the **client acknowledgement logged no failure** — it logs only on failure, so acceptance is inferred from silence rather than positively confirmed. |

> **THE STUDIO ID AND AN APPLIED MIGRATION (record, 2026-11-24 scrub).** The pilot studio's id is withheld from this record and from the other editable documents. It still appears once in the repository, inside an already-applied migration file (`0205_new_studio_admission_default.sql`). An applied migration is frozen and is never edited, so that occurrence stays; removing it would need a new migration and an owner decision, and nothing here changes it.

> **WHAT THIS RELEASE DELIBERATELY DID NOT DO.**
>
> - **Plan step E was NOT performed.** The live `NEW_CLIENT_WAITLIST_STUDIO_SLUGS` and
>   `NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS` values were **never read**. **No slug set
>   is recorded anywhere in these documents, and none may be inferred from them** — not
>   from which studios are stamped, not from which hold waitlist rows. The live env
>   remains the only authority for that, read at cutover by whoever holds the credential.
>   **This is why the step-F row above records the pilot studio's commit-point behaviour as
>   UNKNOWN rather than unchanged:** with step E unperformed there is no
>   contemporaneous evidence of durable-list membership, and historical rows are not a
>   substitute for it.
> - **ONE STUDIO WAS WRITTEN. STEP_F_COMPLETENESS = UNKNOWN.** The pilot studio was stamped and
>   verified. The other **6** studios were read as stored `'open'` and **unstamped** on
>   2026-10-01, and **were therefore governed by the env bridge AT THAT READING**. ⚠️ **Whether
>   they still are is UNKNOWN** — if any of those six owners has since written a mode, the
>   persisted row took authority over from the bridge for that studio. **Re-read the rows
>   before asserting any studio's current authority source.** ⚠️ **An earlier
>   revision called step F "INCOMPLETE BY DESIGN"; that is withdrawn**, because it
>   presumed the slug list has more members than the one studio written. F applies only to
>   studios in `NEW_CLIENT_WAITLIST_STUDIO_SLUGS`, **step E never read that list**, and
>   **unstamped means neither listed nor unlisted** — so **if the pilot studio was the only listed
>   studio, F is already COMPLETE.** Stamping an unlisted studio `waitlist` would move a
>   currently OPEN studio, which is not what this release set out to do. Until a studio is stamped its owner **cannot** select OPEN or CLOSED — the
>   command answers `legacy_waitlist_cutover_required`, and writing `waitlist` is the way out.
> - **Step H was NOT started, and STEP_H_ELIGIBILITY = UNKNOWN** — not negative. H is
>   gated on every studio in `NEW_CLIENT_WAITLIST_STUDIO_SLUGS` being stamped and
>   verified; one was, and step E never read the list, so **if that was the whole list H
>   is already eligible.** "Not started" and "not eligible" are different claims and only
>   the first is supported. **BOTH BRIDGES REMAIN INTACT** in the deployed tree:
>   `envForcesWaitlist` in `lib/booking/new-client-admission.ts`, and
>   `lib/booking/new-client-waitlist-durability-bridge.ts` with
>   `isNewClientWaitlistDurableEnabled`. No environment variable was deleted.
> - **Twilio/Verify was NOT armed** and no provider was contacted beyond the two emails
>   the join itself sends. The release touched **no** runtime Twilio/Verify/OTP/SMS code —
>   the only matching paths in the whole diff are three **test** files.
> - **The step-G synthetic entry was RETAINED, not removed.**
>   `ff942ef2-a272-4549-a3b9-c5d000b05b69`. **TWO DATED OBSERVATIONS, and no claim
>   about any instant after the second:**
>   - **2026-10-01T22:25:36Z (at step-G acceptance)** — status **`waiting`**; position
>     **47 of 47** of the pilot studio's Waiting section (ordered `joined_at` ASC, `id` ASC,
>     `SECTION_PAGE_SIZE` 100, so then the last row on page one); a submitted phone
>     number, no SMS consent.
>   - **2026-10-02T00:14:55Z (controlled invitation-acceptance exercise)** — the same
>     entry was **claimed** (`00:14:55.732594Z`) and then **invited by a practitioner**
>     (`00:14:55.792262Z`); status **`invited`**, so it was **no longer in the Waiting
>     section at all**. The invitation's `delivery_disposition` read **`accepted`**
>     (`00:14:56.001805Z`) and its stored `expires_at` is **`2026-10-04T00:14:55Z`**;
>     `redeemed_at`, `declined_at`, `expired_at`, `released_at` and `closed_at` were all
>     NULL. **Real inbox receipt was OPERATOR-OBSERVED** — that one is reported, not
>     measured here; everything else in this bullet is a read-only database reading.
>   ⚠️ **NOTHING IS ASSERTED ABOUT ITS STATE AFTER 2026-10-02T00:14:55Z.** The expiry
>   above is a stored value, not a prediction, and an earlier revision of this bullet
>   said the row "sits in" Waiting — **withdrawn**: by the time that wording was read it
>   was already false, which is precisely why a status belongs to an instant.
>   **Locate it by id**, never by queue position or status.
>   **ORIGIN, which does not change: this row was created by a synthetic acceptance
>   test, not by a real prospect, and its address is a real inbox.** **NO CLEANUP WAS
>   PERFORMED IN THIS CHANGE.** Whoever picks this up must **re-read the entry and its
>   invitation by id first**; if either is still outstanding at that moment, removing the
>   entry or releasing the invitation is a **SEPARATELY AUTHORIZED** action. **This
>   record deliberately makes no claim about whether they are outstanding now** — an
>   earlier revision said the row "now carries a live invitation", which asserted a
>   present state three lines below a promise not to, and is **withdrawn**.

## Previous state (verified 2026-09-27, post-0203 apply; `0203` APPLIED, repo == hosted)

> **AUTHORITY AND METADATA ONLY. NO SCHEMA CHANGE AND NO DATA WRITE.** The complete
> statement inventory is: two `create or replace function` statements — a forward
> redefinition of the live `new_client_waitlist_entries_transition_guard` and the new
> command `mark_waitlist_mobile_verified(uuid, text)` — four `revoke execute`, one
> `grant execute` to `service_role`, and **THREE `COMMENT ON` STATEMENTS**: one on the
> new function and two on the `mobile_verified_at` and `phone` columns.
>
> **THE THREE COMMENTS MUTATE PRODUCTION `pg_description`, AND THAT IS A REAL CHANGE
> RATHER THAN A NO-OP.** An earlier revision of this record described the apply as
> two function definitions plus ACL statements, which omitted them; they are named
> here because they replaced `0202`'s now-false column descriptions — that column
> text asserted the column had NO writer, was NULL for every row, and that the guard
> refused every change, all three of which this migration falsified. Verified
> read-only after the apply: `mobile_verified_at`'s stored description no longer
> contains the `0202` text and now carries the `0203` text, and `phone`'s description
> likewise changed. **NO OTHER `pg_description` ROW CHANGED** — that is the precise
> claim, and an earlier revision of this block overstated it as "no other catalog
> metadata was altered", which is plainly false and contradicted the inventory
> directly above it: both `CREATE OR REPLACE FUNCTION` statements alter `pg_proc`,
> and the four revokes plus one grant alter the new function's ACL. Those are
> catalog changes, they are intended, and they are inventoried above.
>
> **No table created or dropped, no column added
> or dropped, no index, no constraint, and ZERO migration-level DML**: the only
> `UPDATE` in the file sits inside the command's own body, verified by eliding both
> function bodies and finding no top-level `insert`/`update`/`delete`/`truncate`.
>
> **NO CUSTOMER DATA WAS CREATED, MODIFIED OR DELETED, AND THE COMMAND WAS NOT
> EXERCISED.** Measured read-only either side of the apply: **31** rows before and
> **31** after, with `mobile_verified_at` non-null on **0** before and **0** after.
> Those are dated readings, not a claim about the table today. `mark_waitlist_mobile_verified`
> was **not invoked**, the permit GUC was not set by hand, **no provider was
> contacted and no message was sent**. **#768 was not merged at apply time**, no
> application code was deployed, and `verifiesMobile` therefore remains **false** in
> the deployed application.
>
> **WHY THE GUARD REDEFINITION WAS THE BLAST RADIUS.** `create or replace function`
> silently drops every rule the new body omits, so the risk here was never a wrong
> new clause but a quiet loss of an old one. The deployed body is **byte-identical**
> to the reviewed definition (md5 `fe315eb0f729ba14a71317fe4bf05f99`, 8853 chars)
> and was confirmed read-only to still carry the one-writer raise,
> immutable-once-proved, may-not-be-cleared, the row-scoped permit checked against
> `new.id`, and every rule carried from `0202`.
>
> ⚠️ **THE DATABASE DOES NOT PROVE POSSESSION.** The command's identity arguments are
> exactly `(p_entry_id uuid, p_expected_phone text)` — **it receives no provider
> proof**. Provider-first ordering is an APPLICATION contract held by
> `lib/waitlist/mobile-verification-server.ts`, which is unmerged at this apply. A
> non-NULL `mobile_verified_at` means the command ran; it is evidence of a
> provider-accepted proof only to the extent that every caller honours that
> ordering.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0203** (`0203_waitlist_mobile_verification_authority.sql`) |
| **Repo migration max** | **0204** — this branch authors `0204_new_client_admission_mode.sql` (NEW-CLIENT-MODE-01): one CHECK-closed column on `studios`, two audit columns, and one owner-authorized command. **AUTHORED, NOT APPLIED** — the repository now sits one above hosted. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks, confirmed from the live `migration list --linked` (zero rows present remotely and absent locally). |
| **Pending migrations** | **`0204`** — `0204_new_client_admission_mode.sql`, authored on the NEW-CLIENT-MODE-01 branch and **NOT applied**. Hosted remains at **`0203`**: verified live at the 0203 apply, `max(version)` in `supabase_migrations.schema_migrations` is **`0203`** with **202** rows total. |
| **Next free migration** | Next free number is **0205**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. It is **not claimed** and **not allocated** — availability is not allocation, nothing may assume it, and it must be re-censused immediately before anyone authors against it. **`0203` IS NO LONGER FREE** — it is applied and FROZEN. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` before every Supabase command and distinct from **Hone Staging** (the staging project), which was never contacted. Both were seen side by side in `projects list`: different organisations. |
| **Reviewed release head** | `1275486e7197d834294f58a85da774f4244aa176` (PR #768) — the exact authorized head: tree clean, PR open and `MERGEABLE`/`CLEAN`, required CI GREEN, Vercel GREEN, exact-head Codex review completed with **zero** new findings, and **0** unresolved review threads. |
| **Production application SHA at apply time** | `4e8ea7aec8aea3b93ab149fb197f1caf190fc405` (post-B2a). **Unchanged by this apply: no application code was deployed.** |
| **CLI** | `supabase` **2.102.0**, the pinned version — a grants-parity invariant, not a convenience. Invoked as `npx --yes supabase@2.102.0`; the ambient CLI on the apply host was 2.118.0 and was deliberately **not** used. |
| **Command** | `supabase db push --linked`, **without** `--include-all`, preceded by `--dry-run` which listed **`0203` only**. Applied **once**; exit code 0. No retry, no hand-copied SQL. |
| **`0203` sha256** | `c9453ebb8d9a6c94ff1af534c4f2e9930470f2274d205ecf2ad52ecfadbe340b` — computed from the file immediately before the push and re-checked against the same value at the moment of apply. **An applied migration is FROZEN: never edit it.** |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` stays `null`. `supabase_migrations.schema_migrations` carries only `(version, statements, name)` — there is no timestamp column — so this limitation recurs by construction. **An operator-observed client-side window IS asserted**: `2026-09-27T20:03:35.176Z` – `2026-09-27T20:04:02.911Z` (~27.7 s), read from the apply host's clock around the single CLI invocation. **That window is NOT a server apply time and must never be copied into `hosted_applied_at`.** |
| **Pre-apply evidence (read-only)** | hosted max **`0202`** / **201** history rows · `0202` present exactly once · **`0203` ABSENT** · nothing above `0202` · no remote-only migration · `new_client_waitlist_entries` **31** rows with `mobile_verified_at` non-null on **0** · `mark_waitlist_mobile_verified` **did not exist** · guard body md5 `52f65c8d8bcfe72b2b101e1d3f9e5c02` (7377 chars, the `0202` body) · trigger enabled (`tgenabled = 'O'`). |
| **Post-apply verification (read-only)** | hosted max **`0203`** / **202** history rows (**+1 exactly**) · `0203` present **exactly once** · `0202` still present exactly once and **not re-applied** · **nothing above `0203`** · **31** rows **unchanged** · `mobile_verified_at` non-null still **0** · command **present**, `SECURITY DEFINER`, `search_path` pinned to `pg_catalog, pg_temp` · EXECUTE granted to **`service_role` only** — `anon` **NO**, `authenticated` **NO**, and **PUBLIC absent from `proacl`** (`postgres=X/postgres`, `service_role=X/postgres`) · **no generic table DML introduced**: on `new_client_waitlist_entries`, `anon` holds nothing, `authenticated` holds **SELECT only**, and `service_role` holds **no INSERT/UPDATE/DELETE**, so `0185`'s wall is intact · guard **byte-identical** to the reviewed definition · trigger still enabled. |
| **How the one-writer rule was verified** | **BY CONSTRUCTION, NOT BY EXERCISE, AND SCOPED TO THE APPLICATION ROLES.** For the roles the application can reach — `anon`, `authenticated`, `service_role` — none holds `UPDATE` on the table (`relacl` = `postgres=arwdDxtm/postgres`, `authenticated=r/postgres`), so no browser- or service-reachable caller can write `mobile_verified_at` outside the command. **THIS IS NOT A UNIVERSAL DATABASE INVARIANT and an earlier revision of this record wrongly stated it as one.** The table owner `postgres` retains `UPDATE` — that is precisely how the `SECURITY DEFINER` command writes — and the guard compares the permit GUC only against `new.id`, so it cannot prove the permit originated *inside* the command. **A privileged owner or admin session can therefore set the same GUC and issue a direct update.** That is an accepted property of superuser access, not a hole the guard closes, and it is recorded rather than implied. The command was deliberately **not** invoked against production data merely to demonstrate any of this; the behavioural proof lives in `tests/db/waitlist-mobile-verification-authority.db.test.ts`, which runs the candidate inside a rolled-back transaction on a local database. |

| Migration | Hosted status | sha256 |
|---|---|---|
| `0200_waitlist_redeemed_unbooked_exit.sql` | **APPLIED** | `a6037f262c38df16fafe51a3178afc90c8fe2b814410eec4f2ad510fdd795158` |
| `0201_waitlist_exit_authority_contraction.sql` | **APPLIED** | `1567610577e84cb717c77cf8451d57a97150f8fc169de33df2d48370be5ef82f` |
| `0202_waitlist_profile_and_sms_consent_authority.sql` | **APPLIED** | `7a95e4e66c7c5fe50dbb2d7e73d54f7155c54f376a504ff2fbac47826dbb4ce1` |
| `0203_waitlist_mobile_verification_authority.sql` | **APPLIED** | `c9453ebb8d9a6c94ff1af534c4f2e9930470f2274d205ecf2ad52ecfadbe340b` |

## Previous state (verified 2026-09-21, post-0202 apply; `0202` APPLIED, `0203` AUTHORED AND PENDING)

> **ADDITIVE SCHEMA ONLY, ON A 31-ROW TABLE. NO DATA WAS WRITTEN.** This apply
> added **9 nullable columns** to `public.new_client_waitlist_entries`
> (`first_name`, `last_name`, `treatment_area_ids`, `sms_consent_at`,
> `sms_consent_source`, `sms_consent_text_version`, `sms_opted_out_at`,
> `sms_opt_out_source`, `mobile_verified_at`), **10 CHECK constraints**, and
> **5 functions** — 4 new `service_role` commands plus a forward redefinition of
> the existing `new_client_waitlist_entries_transition_guard` trigger function.
> **No table was created or dropped, no column dropped, no index, no DML.**
>
> **NO CUSTOMER DATA WAS CREATED, MODIFIED OR DELETED, AND NO COMMAND WAS
> EXERCISED.** Measured read-only immediately after the apply, **2026-09-21T12:29Z**:
> **31** row(s) — the same figure read before it — with `first_name` populated on
> **0** and `sms_consent_at` on **0**. Those are dated readings, not a claim about
> the table today. **No provider was contacted and no message was sent.** **#753 was not
> merged at apply time** and the production application SHA is unchanged at
> `27a4c960`.
>
> **WHY THE VALIDATED CHECKS WERE SAFE.** All 10 constraints were added
> *validated* (no `NOT VALID`), which normally means a full scan under ACCESS
> EXCLUSIVE. The table was measured read-only at **31 rows** before the apply, so
> each scan is microseconds, and `set local lock_timeout = '5s'` bounds lock
> acquisition rather than the scan. On a large table this same file would need
> `NOT VALID` + a later `VALIDATE CONSTRAINT`.
>
> **THE TRIGGER REDEFINITION IS 3x STRICTER AND 1x LOOSER, DELIBERATELY.** The
> live `BEFORE UPDATE` guard previously refused **all** contact-detail changes.
> It now additionally refuses re-writing a terminal opt-out and any change to
> `mobile_verified_at` (which has no writer in this release), and still refuses
> name/email changes — but a **NULL `phone` may now be filled in**, while a
> stored mobile still may not be replaced or cleared. That single relaxation is
> WAIT-04B's purpose and was diffed against production's live definition before
> the apply.
>
> ⚠️ **ONE CONSTRAINT NAME WAS TRUNCATED BY POSTGRES, AND THE SOURCE STILL READS
> THE LONG NAME.** `0202` writes
> `new_client_waitlist_entries_mobile_verified_requires_number_check` (65 chars);
> the stored name is
> `new_client_waitlist_entries_mobile_verified_requires_number_che` (63, the
> identifier limit), reported as `NOTICE (42622)` during the apply. This is
> **cosmetic and idempotent** — the parser truncates the `drop constraint if
> exists` and the `add constraint` identically, so the block still re-runs
> cleanly. It matters only for anything matching the constraint **by name**: use
> the 63-character stored name, never the source literal. `0202` is FROZEN, so
> this is recorded rather than corrected.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0202** (`0202_waitlist_profile_and_sms_consent_authority.sql`) |
| **Repo migration max** | **0203** — `0203_waitlist_mobile_verification_authority.sql` (WAIT B2b mobile verification authority), derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. **AUTHORED, NOT APPLIED.** The chain has left parity and is back at **MIGRATION-FIRST PENDING**, which is the ordinary pre-apply position of a migration-bearing branch, not drift. This row states the BRANCH-derived position; the hosted row above carries the production claim, and the Pending row below states how the two stand. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0203`** — `0203_waitlist_mobile_verification_authority.sql`, authored on the WAIT B2b verified-mobile branch and **NOT applied**; apply is a separate gate. So `repo > hosted` by exactly one. **THE PRODUCTION READING BELOW IS DATED AND UNCHANGED BY THIS**: verified live at the 0202 apply, `max(version)` in `supabase_migrations.schema_migrations` was **`0202`** with **201** rows total. `0203` adds nothing to production until it is applied. |
| **Next free migration** | Next free number is **0204**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. It is **not claimed** and **not allocated** — availability is not allocation, nothing may assume it, and it must be re-censused immediately before anyone authors against it. **`0203` IS NO LONGER FREE** — it is allocated to WAIT B2b, authored on that branch and **NOT applied**. **`0202` IS NO LONGER FREE** — it is applied and FROZEN. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` before every Supabase command and distinct from **Hone Staging** (the staging project), which was never contacted. |
| **Reviewed release head** | `b8fc30a60a11f643897bd3389261970f0d8a6259` (PR #753) — the exact authorized head: tree clean, current production incorporated (0 behind), exact-head CI GREEN, Vercel GREEN, exact-head Codex `COMPLETE_CLEAN` with 0 fresh findings. |
| **Production application SHA at apply time** | `27a4c9603f1170b5e84edc1da86fe740117eb3f7` (post-#751). **Unchanged by this apply: no application code was deployed.** |
| **CLI** | `supabase` **2.102.0**, the pinned version — a grants-parity invariant, not a convenience. |
| **Command** | `supabase db push --linked`, **without** `--include-all`, preceded by `--dry-run` which listed **`0202` only**. Applied **once**; exit code 0. |
| **`0202` sha256** | `7a95e4e66c7c5fe50dbb2d7e73d54f7155c54f376a504ff2fbac47826dbb4ce1` — computed from the file immediately before the push. **An applied migration is FROZEN: never edit it.** |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` stays `null`. `supabase_migrations.schema_migrations` carries only `(version, statements, name)` — there is no timestamp column — so this limitation recurs by construction. **An operator-observed client-side window IS asserted**: `2026-09-21T12:28:57Z` – `2026-09-21T12:29:20Z` (~23 s), read from the apply host's clock around the single CLI invocation. **That window is NOT a server apply time and must never be copied into `hosted_applied_at`.** |
| **Post-apply verification (read-only)** | hosted max **`0202`** / **201** total · **9/9** columns present · **5/5** functions present · EXECUTE granted to **`service_role` only** on all four commands, with **zero** `anon` or `authenticated` grants · trigger `new_client_waitlist_entries_transition_guard` still **enabled** (`tgenabled = 'O'`) · table still **31** rows with **0** profile values written. |

| Migration | Hosted status | sha256 |
|---|---|---|
| `0200_waitlist_redeemed_unbooked_exit.sql` | **APPLIED** | `a6037f262c38df16fafe51a3178afc90c8fe2b814410eec4f2ad510fdd795158` |
| `0201_waitlist_exit_authority_contraction.sql` | **APPLIED** | `1567610577e84cb717c77cf8451d57a97150f8fc169de33df2d48370be5ef82f` |
| `0202_waitlist_profile_and_sms_consent_authority.sql` | **APPLIED** | `7a95e4e66c7c5fe50dbb2d7e73d54f7155c54f376a504ff2fbac47826dbb4ce1` |

## Previous state (verified 2026-09-20, post-0201 apply; `0201` APPLIED, `0202` AUTHORED and PENDING)

> **ONE COMMAND REDEFINITION. NO SCHEMA CHANGE AT ALL.** This apply ran a single
> `create or replace function` — `close_unbooked_new_client_waitlist_invitation`
> — and created, altered or dropped nothing else. **No table, column, index,
> constraint, trigger, grant change, and no DML.** It is the forward correction
> of three behavioural defects in the FROZEN `0200`, which was **not edited and
> not re-applied**; its bytes are unchanged
> (`a6037f262c38df16fafe51a3178afc90c8fe2b814410eec4f2ad510fdd795158`).
>
> **NO CUSTOMER DATA WAS CREATED, MODIFIED OR DELETED, AND THE COMMAND WAS NOT
> EXERCISED.** Verified read-only immediately after the apply: `closed_at` is set
> on **0** invitations and **0** entries are `released`. **No provider was
> contacted and no message was sent.** **Neither #747 nor #741 was merged**, and
> the production application branch is unchanged at `85252e82`.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0201** (`0201_waitlist_exit_authority_contraction.sql`) |
| **Repo migration max** | **0202** — `0202_waitlist_profile_and_sms_consent_authority.sql` (WAIT-04B durable prospect profile and SMS consent authority), derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. **AUTHORED, NOT APPLIED.** This row states the BRANCH-derived position; the hosted row above carries the production claim, and the Pending row below states how the two stand. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0202`** — `0202_waitlist_profile_and_sms_consent_authority.sql`, authored on the WAIT-04B profile branch and **NOT applied**. `0202` is currently pending, so `repo > hosted` by exactly one and the chain is at MIGRATION-FIRST PENDING. `0201` was the previous pending set and it was applied on **2026-09-20**, which is how the chain reached parity before this branch authored above it. |
| **Next free migration** | Next free number is **0203**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. **`0202` IS NO LONGER FREE** — it is allocated to WAIT-04B, authored on this branch and **NOT applied**. `0203` is **not claimed** by this lane and **not allocated**: availability is not allocation, and it must be re-censused immediately before anyone authors against it. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` before every Supabase command and distinct from **Hone Staging** (the staging project), which was never contacted. |
| **Reviewed release head** | `1f1f582314a6aa63b503e4d3850ae52e304138f5` (PR #747) — the exact authorized head, tree clean, exact-head CI GREEN with zero failing lanes (including `db integration`) and exact-head Codex **Completed, no major issues**. **Open and unmerged at the moment of the apply.** The apply was authorized at this head and performed from it; **the merge did not cause the apply, and the apply does not merge the PR.** |
| **Stack base** | `399da488ebb1ec8ff220b5d8b6dca425dd943de5` (PR #741) — also **open and unmerged**. `0201` is stacked above it so the review diff carried only the forward repair. |
| **Production application SHA at apply time** | `85252e828f59e75bde162603d544039de14429d3`. **Unchanged by this apply: no application code was deployed.** The deployed application contains **no caller** for `close_unbooked_new_client_waitlist_invitation` — verified by search across `app/` and `lib/` at that SHA — which is why redefining it has no runtime effect on production today. |
| **CLI** | `supabase` **2.102.0**, the pinned version — a grants-parity invariant, not a convenience. |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` stays `null`. `supabase_migrations.schema_migrations` carries only `(version, statements, name)` — there is no timestamp column — so this limitation recurs by construction. **An operator-observed client-side window IS asserted**: `2026-09-20T20:45:12Z` – `2026-09-20T20:45:37Z` (~25 s), read from the apply host's clock around the single CLI invocation. **That window is NOT a server apply time and must never be copied into `hosted_applied_at`.** |

| Migration | Status | sha256 |
|---|---|---|
| `0200_waitlist_redeemed_unbooked_exit.sql` | **APPLIED** | `a6037f262c38df16fafe51a3178afc90c8fe2b814410eec4f2ad510fdd795158` |
| `0201_waitlist_exit_authority_contraction.sql` | **APPLIED** | `1567610577e84cb717c77cf8451d57a97150f8fc169de33df2d48370be5ef82f` |

**NO `--include-all`.** `supabase db push --linked --dry-run` named exactly
`0201_waitlist_exit_authority_contraction.sql` and nothing else, and the apply
named the same single file. Exit status **0**.

### Post-apply verification — read-only

All by `supabase db query --linked` against the confirmed production ref:

- `max(version)` = **0201**; **200** history rows (199 → 200, exactly **+1**);
  `0201` present **exactly once**; `0200` present exactly once and **not
  re-applied**; **nothing above 0201**.
- **The deployed body is the authored body.** `md5(prosrc)` =
  `1a490ada8d07b47779fe4074f28d9ea6`, identical to the same file applied to a
  disposable local stack. The executable body references **no**
  `public.appointments`, **no** `public.clients`, and **no**
  `record_new_client_waitlist_conversion`; `converted_instead` is gone.
  `SECURITY DEFINER` with `search_path = pg_catalog, pg_temp`.
- **EXECUTE is `service_role` only** — `anon` **false**, `authenticated`
  **false**, `service_role` **true**.
- **`0200`'s objects are intact**: both columns on
  `new_client_waitlist_invitations`, the partial unique index,
  `requeue_new_client_waitlist_entry`, and all three non-internal triggers on
  that table. `record_new_client_waitlist_conversion` **still exists** — `0201`
  stops calling it; it is not dropped.
- **No data effect**: 0 invitations carry `closed_at`, 0 entries are
  `released`.

### What this apply does NOT mean

It does **not** merge #747 or #741, does **not** deploy application code, and
does **not** put the exit command into service — production still has no caller
for it. It does **not** license a `0202`, and it does **not** alter any earlier
apply record.

## Previous state (verified 2026-09-20, post-0200 apply; `0200` APPLIED, `0201` AUTHORED and PENDING)

> **ONE COMMAND REDEFINITION. NO SCHEMA CHANGE AT ALL.** `0201` redefines
> exactly one function — `close_unbooked_new_client_waitlist_invitation` — and
> creates, alters and drops nothing. No table, no column, no index, no
> constraint, no trigger, no grant change, no DML. It is the forward correction
> of three behavioural defects in the FROZEN `0200`, which is not edited and
> must never be.
>
> **WHAT THE REDEFINITION REMOVES.** `0200`'s Step 6 scanned
> `public.appointments` to decide whether to record a conversion the entry did
> not carry. That scan is deleted, together with the `public.clients ... FOR
> SHARE` beside it and the `record_new_client_waitlist_conversion` call it fed.
> The exit now closes the cycle on evidence it holds under its own lock and
> claims no conversion it cannot prove. The three defects it closes are: a
> cancellation committing across the decision, a qualifying creation committing
> across it, and a predicate weaker than `0195`'s own scope rules — so `0200`
> could move an entry to a TERMINAL `converted` on an appointment
> `create_waitlist_public_appointment` would have refused.
>
> **`0201` is PENDING**: authored here, **NOT applied**, and apply is a separate
> gate that has not been requested. Hosted remains **0200** and every apply
> record below is untouched. **No customer data was read, created or modified;
> no provider was contacted; no message was sent.**

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0200** (`0200_waitlist_redeemed_unbooked_exit.sql`) |
| **Repo migration max** | **0201** — this branch authors `0201_waitlist_exit_authority_contraction.sql` (WAIT-P1-EXIT successor), derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. A SINGLE `create or replace function`, and the apply path carries no other DDL or DML — pinned by `tests/migrations/0201-waitlist-exit-authority-contraction.test.ts`. The lock order is unchanged from `0200`: entry `FOR UPDATE`, then invitation `FOR UPDATE`, so the one pairing that must serialise — the exit against `create_waitlist_public_appointment` — still does through the entry mutex, in both commit orders. This row states the BRANCH-derived position, not a production claim. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0201`** — the repository sits ONE migration above hosted, which is the ordinary MIGRATION-FIRST PENDING shape rather than the parity the block below records. `0192`–`0200` remain applied and every apply record below is untouched. This row remains the ledger's own exemption: the current block is the single place permitted to state that relationship. |
| **Next free migration** | Next free number is **0202**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. **`0200` IS NO LONGER FREE** — it is allocated to WAIT-P1-EXIT and is applied to production. **`0201` IS NO LONGER FREE EITHER** — it is allocated exclusively to the WAIT-P1-EXIT successor under explicit owner allocation, authored on this branch and **NOT applied**. `0202` is **not claimed** by this lane and **not allocated**: availability is not allocation, and it must be re-censused immediately before anyone authors against it. |
| **Project ref** | the production project — the canonical **Hone** production project, distinct from **Hone Staging** (the staging project). **Neither was contacted by this change**: nothing here was applied, and the project ref is recorded for the apply gate that has not yet been requested. |
| **Reviewed release head** | ⚠️ **NONE YET.** This block records an AUTHORED migration, not an apply. No head has been authorized for apply, and the apply record for `0201` does not exist because the apply has not happened. |
| **Evidence** | Fresh chain from zero on an isolated local stack (`project_id` distinct, ports 563xx): **200** migrations, max `0201` — 200 not 201 because `0158` is permanently skipped, which is what `npm run migration:state` reports as `total in repo`. Behavioural proof: `tests/db/waitlist-exit-authority-contraction.db.test.ts` (30 tests) and the `0200` suite carried forward (37 tests), both green, including independent-session race tests in BOTH commit orders and the service/date/weekday scope matrix. **MEASURED AND RECORDED**: the exit is NOT lock-free against ordinary booking — its entry `update` fires the audit trigger whose `INSERT` takes `FOR KEY SHARE` on `studios` through the event table's FK, and `create_public_appointment` holds that row `FOR UPDATE` — but its ANSWER cannot change, and it cannot deadlock against `0195`, whose `for no key update` does not conflict with `FOR KEY SHARE`. That wait is pre-existing: `0200` updates the same entry through the same trigger. |

| Migration | Status | sha256 |
|---|---|---|
| `0200_waitlist_redeemed_unbooked_exit.sql` | **APPLIED** | `a6037f262c38df16fafe51a3178afc90c8fe2b814410eec4f2ad510fdd795158` |
| `0201_waitlist_exit_authority_contraction.sql` | **PENDING** | `1567610577e84cb717c77cf8451d57a97150f8fc169de33df2d48370be5ef82f` |

**`0201` IS NOT APPLIED.** No `supabase db push` has been run for it, no
dry-run was performed against production, and no apply has been authorized.
`0200`'s row above restates the applied head so this block states the whole
relationship in one place; its bytes are unchanged and its apply record below
is untouched.

## Previous state (verified 2026-09-20, post-0200 apply; `0200` APPLIED)

> **ADDITIVE SCHEMA + ONE COMMAND REDEFINITION. NO TABLE REWRITE.** This apply
> added **two nullable columns** to `new_client_waitlist_invitations`
> (`closed_at`, `closed_by_practitioner_id`) with no default and no generation
> expression, so PostgreSQL updated the catalogue and did **not** rewrite the
> heap; one partial unique index; one same-studio actor FK; one close-evidence
> CHECK; one forward redefinition of that table's append-only trigger; one new
> `SECURITY DEFINER` command, `close_unbooked_new_client_waitlist_invitation`;
> and **one forward redefinition of the EXISTING
> `requeue_new_client_waitlist_entry`**, adding a single exclusion to its UPDATE
> predicate. **No DML backfill and no destructive statement.**
>
> **NO CUSTOMER DATA WAS CREATED, MODIFIED OR DELETED, AND THE NEW COMMAND WAS
> NOT EXERCISED.** Verified read-only immediately after the apply: `closed_at`
> is set on **0** rows and **0** entries are `released`. **No provider was
> contacted and no message was sent.** Nothing from **#716** was applied or
> deployed, and **`0199` was not re-applied** — it is present exactly once and
> its bytes are unchanged.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0200** (`0200_waitlist_redeemed_unbooked_exit.sql`) |
| **Repo migration max** | **0200** — `0200_waitlist_redeemed_unbooked_exit.sql` (WAIT-P1-EXIT), derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. This row states the BRANCH-derived position; the hosted row above carries the production claim, and the Pending row below states how the two stand. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **none** — `0200` was the entire pending set, and it was applied on **2026-09-20**, so the repository no longer sits above hosted. Repository and hosted are at parity, which is the PARITY shape rather than MIGRATION-FIRST PENDING. `0192`–`0199` remain applied and every apply record below is untouched. This row remains the ledger's own exemption: the current block is the single place permitted to state that relationship. |
| **Next free migration** | Next free number is **0201**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. **`0200` IS NO LONGER FREE** — it is allocated to WAIT-P1-EXIT and is now applied to production. `0201` is **not claimed** by this lane and **not allocated**: availability is not allocation, and it must be re-censused immediately before anyone authors against it. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` before every hosted command and distinct from **Hone Staging** (the staging project), which was never contacted. |
| **Reviewed release head** | `6de5fb4c6c3197ad3d2f1abdf33ef5c23f9d87b6` (PR #741) — the exact authorized head, tree clean, CI GREEN across 12 checks and exact-head Codex `COMPLETE_CLEAN` with zero fresh findings. **Open and unmerged at the moment of the apply.** The apply was authorized at this head and performed from it; **the merge did not cause the apply, and the apply does not merge the PR.** |
| **Production application SHA at apply time** | `d6295aa90dac79ff04ca8a011084f06422eec231` — the #740 merge, normal-merged into this branch before the apply. Unchanged by this apply: no application code was deployed. |
| **CLI** | `supabase` **2.102.0**, the pinned version — a grants-parity invariant, not a convenience. |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` stays `null`. **An operator-observed client-side window IS asserted**: the single `supabase db push --linked` invocation was bracketed with captured clock readings, `2026-09-20T14:06:05.471Z` – `2026-09-20T14:06:28.703Z`, **23.232 s**, read from the apply host's clock. **That window is not a server apply time and is never represented as one.** Same limitation as `0187`–`0191` and `0197`–`0199`. |
| **Verified applied** | **2026-09-20** — read back by read-only query immediately after the apply: `max(version)` **0200**, **199** history rows (198 → 199, exactly +1), `0200` present **exactly once**, `0199` still present exactly once, **nothing above 0200**, **zero** duplicate versions. That is an observation of STATE, not of an apply instant. |

| Migration | Status | sha256 (gated before the write) |
|---|---|---|
| `0200_waitlist_redeemed_unbooked_exit.sql` | **APPLIED** | `a6037f262c38df16fafe51a3178afc90c8fe2b814410eec4f2ad510fdd795158` |

**NO `--include-all`.** `supabase db push --linked --dry-run` named exactly
`0200_waitlist_redeemed_unbooked_exit.sql` and nothing else, and the apply named
exactly the same one file. Exit **0**, first attempt, **no retry**.

### Post-apply verification — read-only

| Check | Result |
|---|---|
| CLI outcome | exit **0**, exactly one migration named, no ambiguity and **no retry** |
| History | 198 → **199** rows, exactly **+1**, `0200` exactly once, **0** duplicates, nothing above |
| `0199` untouched | present **exactly once**, not re-applied, bytes unchanged (sha256 `9561024b…`) |
| **Close columns** | `closed_at` and `closed_by_practitioner_id` both present on `new_client_waitlist_invitations` |
| **Index** | `new_client_waitlist_invitations_one_open_redeemed_per_entry` present |
| **Constraints** | `..._close_evidence_check` and `..._closed_by_same_studio_fk` both present |
| **New command** | `close_unbooked_new_client_waitlist_invitation` present, `prosecdef` **true** (SECURITY DEFINER) |
| **Execute grants** | `service_role` **true**; `authenticated` **false**; `anon` **false** — the `0129`/`0164` trap, closed |
| **Requeue ACL preserved** | `requeue_new_client_waitlist_entry`: `service_role` **true**, `authenticated` **false** |
| **Requeue shape** | carries the redeemed exclusion; takes **no row lock** — the schedule `waitlist-invitation-wall-clock` measures is preserved |
| **Append-only trigger** | carries the new write-once arm for the operator close |
| **Column grants** | `authenticated` SELECT on **14** columns (12 → 14, the two lifecycle stamps); `token_hash` **not** among them |
| **No data mutated** | entries **31**, invitations **3**, clients **136**, appointments **473**; `closed_at` set on **0** rows; **0** entries `released` |
| **No message sent** | no provider contacted; nothing from #716 applied or deployed |

### What this apply does NOT mean

- **PR #741 is applied, not merged.** The migration is on production; the PR was
  open at the moment of the apply. **The merge did not cause the apply.**
- **No application was deployed by the apply.** The runtime pin stayed
  `d6295aa9`, so the practitioner surface does not yet render the new control.
- **The escape hatch has not been used.** The command exists and is reachable
  only through a server action that is not deployed. `closed_at` is set on zero
  rows.

## Previous state (verified 2026-09-18, post-0199 apply; `0199` APPLIED)

> **SCHEMA CHANGE, NOT PRIVILEGE ONLY.** This apply created two `IMMUTABLE`
> normalisers, two `STABLE` `SECURITY DEFINER` selection functions, one
> `security_invoker` view, and **one `STORED` generated column on
> `public.clients`, which rewrote that table under `ACCESS EXCLUSIVE`**.
> **No table, index, trigger, policy or RLS change, and no DML backfill** —
> PostgreSQL populated the generated column itself as part of the `ADD COLUMN`.
> **PR #716 was NOT merged and no application code was deployed.** No customer
> data was created, modified or deleted; **no provider was contacted and no
> message was sent**; `studio_sms_senders` remains empty and no sender was
> provisioned.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0199** (`0199_reminder_sms_candidate_selection.sql`) |
| **Repo migration max** | **0200** — this branch authors `0200_waitlist_redeemed_unbooked_exit.sql` (WAIT-P1-EXIT): two nullable columns on `new_client_waitlist_invitations`, one partial unique index, one forward redefinition of that table's append-only trigger, one new `SECURITY DEFINER` command, `close_unbooked_new_client_waitlist_invitation`, and **one forward redefinition of an EXISTING shipped command, `requeue_new_client_waitlist_entry`**. No table rewrite, no DML backfill and no destructive statement. **THE REQUEUE REDEFINITION IS THE RUNTIME BLAST RADIUS OF THIS MIGRATION and is named here rather than left to the diff**: it carries 0188's body through unchanged -- authority resolution, cleared cycle evidence, and the `unique_violation` -> `already_active` handler -- and adds ONE exclusion to its UPDATE predicate, so a `released` or `expired` entry holding a REDEEMED invitation is refused with `already_redeemed` instead of being returned to the queue. That state was unreachable before this migration (release and expire both refuse a redeemed entry, and removal has no edge from `invited`), so the exclusion matches no row and no path that exists today; every other requeue answer, including `not_requeueable` for an `invited` entry, is returned unchanged. It takes NO row lock, deliberately: `tests/db/waitlist-invitation-wall-clock` measures that requeue is excluded by its own predicate and never parks, and a lock here would change that schedule. **`0200` is PENDING**: authored here, **not applied**, apply is a separate gate. Hosted remains **0199** and the apply record above is unchanged; this row is the BRANCH-derived position, not a production claim. It also carries `0199` itself, whose file and apply record were authored on `feat/wait-s3-studio-sender-routing` (PR #716) and are imported here byte-identical, because a branch taken from production derives `next free = 0199` — a number production has already used. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0200`** — the repository now sits ONE migration above hosted, which is the ordinary MIGRATION-FIRST PENDING shape rather than the parity the previous reading recorded. `0192`–`0199` remain applied and every apply record below is untouched. This row remains the ledger's own exemption: the current block is the single place permitted to state that relationship. |
| **Next free migration** | Next free number is **0201**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. **`0199` IS NO LONGER FREE** — it is allocated to WAIT S3 candidate selection and is applied to production. **`0200` IS NO LONGER FREE EITHER** — it is allocated to WAIT-P1-EXIT, authored on this branch and **NOT applied**. `0201` is **not claimed** by this lane and **not allocated**: availability is not allocation, and it must be re-censused immediately before anyone authors against it. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` before every hosted command and distinct from **Hone Staging** (the staging project), which was never contacted. |
| **Reviewed release head** | `0b6e5f6f47e67fec0bb895b05064cdd7b73c9a3f` (PR #716) — the exact authorized head, tree clean, applied from a throwaway worktree checked out at that commit. **A draft and unmerged at the moment of the apply.** The apply was authorized at this head and performed from it; **the merge did not cause the apply, and the apply does not merge the PR.** |
| **Production application SHA at apply time** | `b1d4badba085ecfee36e81ee9719d26fa0cc4ddc` — the runtime pin, unchanged by this apply. It carries WAIT S3 **Part 1** (the resolver, PR #715) and **not** Part 2; the routing rewire is still unmerged. |
| **CLI** | `supabase` **2.102.0**, the pinned version — a grants-parity invariant, not a convenience. |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` stays `null`. **An operator-observed client-side window IS asserted**: the single `supabase db push --linked` invocation was bracketed with captured clock readings, `2026-09-18T11:19:12.148Z` – `2026-09-18T11:19:35.142Z`, **22.994 s**, read from the apply host's clock. **That window is not a server apply time and is never represented as one.** Same limitation as `0187`–`0191`, `0197` and `0198`. |
| **Verified applied** | **2026-09-18** — read back by read-only query immediately after the apply: `max(version)` **0199**, **198** history rows, `0199` present **exactly once**, **nothing above 0199**, **zero** duplicate versions. That is an observation of STATE, not of an apply instant. |

| Migration | Status | sha256 (gated before the write) |
|---|---|---|
| `0199_reminder_sms_candidate_selection.sql` | **APPLIED** | `9561024b06311526ea04e91b81a006abd8dd92c89296cb761887e34a6d04fca5` |

The hash was recomputed from the file at the authorized head and required to match
byte-for-byte before the write, and the dry run was required to name `0199` and
nothing else. **No `--include-all`** — exactly one migration was pending and the
CLI named exactly one.

### What was applied

One transaction, opening its own `begin;` with `set local lock_timeout = '5s'`
and `set local statement_timeout = '60s'`:

- `public.sms_trimmable_whitespace()` and `public.sms_normalized_phone(text)` —
  both `IMMUTABLE`, `parallel safe`, `search_path` pinned to `pg_catalog, pg_temp`.
- `alter table public.clients add column sms_phone text generated always as
  (public.sms_normalized_phone(phone)) stored;` — **a full table rewrite under
  `ACCESS EXCLUSIVE`**.
- `public.reminder_sms_eligible_appointments` — a `security_invoker` view,
  revoked from every role by name.
- `public.reminder_sms_candidates(...)` and
  `public.reminder_sms_unroutable_studios(...)` — `STABLE`, `SECURITY DEFINER`,
  `search_path` pinned, **`service_role` only**.

No DML backfill ran; PostgreSQL populated `sms_phone` during the `ADD COLUMN`.

### Why it was applied

A routing refusal is deliberately free — nothing sent, no attempt claimed — so an
unroutable row's eligibility is unchanged and it re-occupies the same page slot on
every later pass. A fixed page was therefore filled forever by the same unroutable
prefix. The predicate "this appointment's studio can send" is a join, and the join
now lives in the database, so the application asks one bounded question and
receives one bounded page.

### Post-apply verification — read-only

| Check | Result |
|---|---|
| CLI outcome | exit **0**, exactly one migration named, no ambiguity and **no retry** |
| History | 197 → **198** rows, exactly **+1**, `0199` exactly once, **0** duplicates, nothing above |
| **Generated column** | `sms_phone` present, `attgenerated` = **`s`** (STORED), type `text`, expression **`sms_normalized_phone(phone)`** |
| **No data mutated** | `clients` **135** rows before and after; **81** rows with a phone before and after |
| **Derivation correct** | **81** of 81 phone-bearing rows normalised to a sendable destination; **0** disagreements against `sms_normalized_phone(phone)`; **0** rows with a phone but no sendable destination |
| **Normalisation behaviour** | `'+14155550123'` → `+14155550123`; `'(415) 555-0123'` → `+14155550123`; `'(415) 555'`, `'abc'`, `'   '` and `null` → **NULL** |
| **Function posture** | helpers **IMMUTABLE**, selection functions **STABLE** + `SECURITY DEFINER`; all four pin `search_path=pg_catalog, pg_temp` |
| **Execute grants** | `reminder_sms_candidates` and `reminder_sms_unroutable_studios`: `anon` **false**, `authenticated` **false**, `service_role` **true**. Production's default ACL grants EXECUTE to all three at create time, so all three were revoked **by name** — the `0129`/`0164` trap, closed. The two pure normalisers are deliberately executable by all three; neither reads a table. |
| **View posture** | `relkind` **`v`**, `security_invoker=true`, `SELECT` **false** for `anon`, `authenticated` **and** `service_role` |
| **Table integrity after rewrite** | RLS still **enabled**, **3** policies, **8** constraints, **33** inbound FKs, **5** indexes all **valid**; `authenticated` retains `SELECT`/`INSERT`/`UPDATE`. Heap compacted 144 kB → **120 kB**, as a rewrite does. |
| **Schema delta** | public functions 484 → **488** (exactly the four created); public tables **96**, unchanged — **no table was created** |
| **No lock left behind** | **0** exclusive locks on `clients`, **0** transactions older than 5 s, **0** idle-in-transaction |
| **No message sent** | **0** reminder SMS in the apply window; lifetime totals **129** (24h) and **126** (2h) unchanged; `studio_sms_senders` **0 rows** — no sender provisioned, no provider contacted |

### What this apply does NOT mean

- **PR #716 is applied, not merged.** The migration is on production; the branch
  was a draft at the moment of the apply. **The merge did not cause the apply.**
- **No application was deployed by the apply.** The runtime pin stayed
  `b1d4badb`, which carries WAIT S3 Part 1 only.
- **SMS routing is not live.** `studio_sms_senders` was measured at **0 rows**
  on **2026-09-18**, so on that evidence Part 2 cannot send until it merges *and*
  a sender is provisioned. Provisioning is a separate, unauthorised gate.


## Previous state (verified 2026-09-16, post-0198 apply; `0198` APPLIED)

> **PRIVILEGE ONLY.** This apply ran ONE statement — a single **column** grant —
> and created nothing. **PR #713 was NOT merged and no application code was
> deployed**; #713 carries no application source at all, so its merge will deploy
> no application change. No customer data was read, created or modified; no
> provider was contacted; no message was sent; the controlled canary entry was
> not touched.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0198** (`0198_waitlist_live_invitation_read.sql`) |
| **Repo migration max** | **0199** — this branch authors `0199_reminder_sms_candidate_selection.sql` (WAIT S3): two read-only `SECURITY DEFINER` selection functions, two `IMMUTABLE` normalisers, one `security_invoker` view, one generated column `clients.sms_phone`. No table, index or DML backfill. **The ALTER rewrites `clients` under `ACCESS EXCLUSIVE`**; `lock_timeout` armed; rollback is `drop column` after the view. **`0199` is PENDING**: authored here, **not applied**, apply is a separate gate. Hosted remains **0198** and the apply record above is unchanged; this row is the BRANCH-derived position, not a production claim. Census 2026-09-17: no pushed branch (0 of 710 refs), open PR, worktree or stash held an `0199`. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0199`** — the repository now sits ONE migration above hosted, which is the ordinary MIGRATION-FIRST PENDING shape rather than the parity the previous reading recorded. `0192`–`0198` remain applied and every apply record below is untouched. This row remains the ledger's own exemption: the current block is the single place permitted to state that relationship. |
| **Next free migration** | Next free number is **0200**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. **`0199` IS NO LONGER FREE** — it is allocated to WAIT S3 candidate selection, authored on this branch and **NOT applied**. `0200` is **not claimed** by this lane and **not allocated**: availability is not allocation, and it must be re-censused immediately before anyone authors against it. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` before every hosted command and distinct from **Hone Staging** (the staging project), which was never contacted. |
| **Reviewed release head** | `c3182292336d2a219fc8da57bd95e1024c12598a` (PR #713) — the exact authorized head, tree clean. **Still a draft, still unmerged.** The apply was authorized at this head and performed from it; **the merge did not cause the apply, and the apply does not merge the PR.** |
| **CLI** | `supabase` **2.102.0**, the pinned version — a grants-parity invariant, not a convenience. |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` stays `null`. **An operator-observed client-side window IS asserted**: the single `supabase db push --linked --include-all` invocation was bracketed with captured clock readings, `2026-09-16T19:36:50.688Z` – `2026-09-16T19:37:12.235Z`, **21.547 s**, read from the apply host's clock. **That window is not a server apply time and is never represented as one.** Same limitation as `0187`–`0191` and `0197`. |
| **Verified applied** | **2026-09-16** — read back by read-only query immediately after the apply, and **re-verified read-only by this reconciliation lane before writing this block**: `max(version)` **0198**, **197** history rows, `0198` present **exactly once**, **nothing above 0198**, **zero** duplicate versions. That is an observation of STATE, not of an apply instant. |

| Migration | Status | sha256 (gated before the write) |
|---|---|---|
| `0198_waitlist_live_invitation_read.sql` | **APPLIED** | `91072df94586e9f78536962ddc8c4c601b080b4e6237374a5315e218dbc0c792` |

The hash was recomputed from the file at the authorized head and required to match
byte-for-byte before the write. It was **recomputed again during this
reconciliation** and still matches, and the statements recorded in production's
own migration history were compared against the repository file and are
character-identical.

### What was applied

One statement, inside its own transaction with `set local lock_timeout = '5s'`:

```sql
grant select (declined_at) on public.new_client_waitlist_invitations to authenticated;
```

No data backfill, table rewrite, function, trigger, policy, RLS change, index or
column creation.

### Why it was applied

Liveness is defined by `0192`'s own index `one_live_per_entry`: `redeemed_at`,
`expired_at`, `released_at` **and** `declined_at` all null. An authenticated owner
could read three of those four terms; `declined_at` was granted to nobody, so the
practitioner surface's already-correct query raised **42501** and a DECLINED
invitation was indistinguishable from a LIVE one. **Production held a declined
invitation at preflight, so the defect was live rather than theoretical.**

`declined_at` is a lifecycle timestamp of the same class as its three granted
siblings — not credential or authority material.

### Post-apply authority verification — read-only

| Check | Result |
|---|---|
| CLI outcome | exit **0**, exactly one migration named, no ambiguity and no retry |
| History | 196 → **197** rows, exactly **+1**, `0198` exactly once, **0** duplicates, nothing above |
| **Authority delta** | eleven readable columns → **twelve**: `declined_at`, `delivery_disposition`, `delivery_recorded_at`, `entry_id`, `expired_at`, `expires_at`, `id`, `issued_at`, `issued_by_practitioner_id`, `redeemed_at`, `released_at`, `studio_id` |
| **Nothing protected leaked** | **0 of 13** — `token_hash`, every `proof_*` challenge and capability field, all four `scope_*` columns and `admission_round_id` all still ungranted |
| **No table-wide grant** | `authenticated` **0**, `anon` **0**, `service_role` **0** — no `SELECT *`, and `anon`/`service_role` hold no privilege on the table at all |
| **RLS unchanged** | enabled, single policy `new_client_waitlist_invitations_owner_select` → `is_studio_owner(studio_id)`. The apply widened **what** an owner may read about their own studio's rows and **nothing** about **whose** rows they are. |
| **No data rows mutated** | entries **29**, invitations **2**, declined **1**, redeemed **1**, converted **1** — identical before and after |

### What this apply does NOT mean

- **PR #713 is applied, not merged.** The migration is on production; the branch
  is still a draft. **The merge did not cause the apply.**
- **No application was deployed.** #713 contains one migration, its tests and this
  record — no application source — so merging it changes no runtime code. This
  block asserts **no application SHA of its own**; the runtime pin is
  [current-state.md](./current-state.md)'s to declare.
- **`0199` is not allocated.** It is merely the next free number.

### Rollback

`revoke select (declined_at) on public.new_client_waitlist_invitations from
authenticated;` — metadata only, instant, no data implication. It would restore
the 42501 and with it the declined/live ambiguity.

## Previous state (verified 2026-09-16, post-0197 apply; `0197` APPLIED)

> **SCHEMA ONLY.** This apply added ONE function and widened no table privilege.
> **PR #709 was NOT merged and no application code was deployed** — production
> still runs `a47eca0f8ec08718aa16b8a18e95e0416778418d`, which does not call the
> new function. No customer data was read, created or modified; no provider was
> contacted; no message was sent; the controlled canary entry was not touched.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0197** (`0197_waitlist_consumed_count_gateway.sql`) |
| **Repo migration max** | **0198** — this branch authors `0198_waitlist_live_invitation_read.sql` (WAIT-LIVE-READ-01), a SINGLE column grant: `select (declined_at)` on `public.new_client_waitlist_invitations` to `authenticated`. It completes the liveness predicate the database itself uses (`one_live_per_entry`), whose fourth term was readable by nobody, so an authenticated owner hit 42501 and a declined invitation was indistinguishable from a live one. **`0198` is PENDING**: authored here, **not applied**, and not authorized for apply — that is a separate gate. Hosted remains **0197** and the apply record above is unchanged; this row states the BRANCH-derived position, not a production claim. The number was derived from PRODUCTION `5ac323117bcee88f6d166b2ba439012ce85b3ab9` (repo max 0197), not from an older stacked tree, and **when enumerated on 2026-09-16 no pushed branch, open PR or local worktree held an `0198`** — a branch pushed after that reading is not covered by it. The next free number is stated once, in its own row below. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0198`** — repo `0198`, hosted `0197`, so the repository sits **one migration above hosted**: MIGRATION-FIRST PENDING, which is the ordinary pre-apply position of a migration-bearing branch and not drift. `0197` remains applied and its apply record above is untouched. This row remains the ledger's own exemption: the current block is the single place permitted to state that relationship. |
| **Next free migration** | Next free number is **0199**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. **`0198` IS NO LONGER FREE** — it is allocated to WAIT-LIVE-READ-01 (S6) and authored on this branch, so availability and allocation have parted company here exactly as they did for `0197` one row below. `0199` is **not claimed** by this lane: availability is not allocation. |
| **Project ref** | the production project — the canonical **Hone** production project, confirmed from the applying worktree's `supabase/.temp/project-ref` immediately before the write and distinct from **Hone Staging** (the staging project). |
| **Reviewed release head** | `48225a91afaa74d854a2f13f6e81a90addca37e5` (PR #709) — CI run `35040544956` green and Codex clean at that exact head, tree clean. **Still a draft, still unmerged.** |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` stays `null`. **An operator-observed client-side window IS asserted** — unlike the 0192–0196 apply, this invocation was bracketed with captured clock readings: `2026-09-16T01:39:48.843Z` – `2026-09-16T01:40:14.124Z`, **25.281 s**, read from the apply host's clock around the CLI invocation. **That window is not a server apply time and is never represented as one.** |
| **Verified applied** | **2026-09-16** — read back by read-only query immediately after the apply: `max(version)` **0197**, **196** history rows, `0197` present **exactly once**, `0192`–`0196` each still **exactly once**, **nothing above 0197**, **zero** duplicate versions. That is an observation of STATE, not of an apply instant. |

| Migration | Status | sha256 (gated before the write) |
|---|---|---|
| `0197_waitlist_consumed_count_gateway.sql` | **APPLIED** | `2018cca6cefd140227106aa97388eaecedf290df797f384d01461a8e50072ee1` |

The hash was recomputed from the file at the reviewed head and required to match
byte-for-byte before the write. **An earlier authorization carried a
mis-transcribed 65-character hash and the apply was refused** until it was
reissued correctly — the gate did its job.

### Pre-apply gates

| Gate | Result |
|---|---|
| Release head / tree | `48225a91…` exact, 0 changes, local = remote = PR head |
| Production source | `a47eca0f…` exact, unchanged |
| 0197 sha256 | **MATCH**, 64 characters, 6,475 bytes |
| Hosted max before | **0196**, 195 history rows, `0197` absent, nothing above |
| Pending set | **exactly `{0197}`** — the CLI's own `migration list --linked` showed `0197` local-only and every version through `0196` on both sides |
| Gateway pre-existing | **no** — 0 name collisions |
| Data preconditions | 0 rounds, 0 orphan round studios, 0 duplicate round ids, 0 cross-studio round links — **no backfill required** |

### Post-apply authority verification

| Check | Result |
|---|---|
| CLI outcome | exit **0**, exactly one migration named, no ambiguity and no retry |
| History | 195 → **196** rows, exactly **+1**, `0197` exactly once, **0** duplicates |
| **Function created** | `read_waitlist_admission_round_consumed(uuid,uuid)` → `integer`, owner `postgres` |
| **Security** | `SECURITY DEFINER`, `search_path=pg_catalog, pg_temp` |
| **ACL** | `postgres=X/postgres,service_role=X/postgres` — `service_role` EXECUTE **yes**; `anon`, `authenticated`, PUBLIC **no** |
| **No widened table authority** | `service_role` SELECT on `new_client_waitlist_invitations` **false**, on `studio_waitlist_admission_rounds` **false**, **0** column grants on either |
| **Canonical function unchanged** | `waitlist_admission_round_consumed(uuid)` still `SECURITY INVOKER`, ACL unchanged |
| **Negative paths** | unknown studio/round pair → **NULL**; null ids → **NULL**. No count leaked. |
| Positive live row-path | **DEFERRED** — production holds **0** admission rounds, and no fixture was created merely to prove a function. Deferred to the controlled test-studio canary. |

## Previous state (verified 2026-09-15, post-0196 apply; `0192`, `0193`, `0194`, `0195` and `0196` APPLIED)

> **This block is an APPLY RECORD written by the lane that PERFORMED the apply.**
> It records both the pre-write gates and the independently read-back result. The
> apply itself was one `supabase db push --linked` from the reviewed release
> worktree; no SQL was hand-copied and no migration file was modified.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0196** (`0196_waitlist_invitation_delivery_outcome.sql`) |
| **Repo migration max** | **0197** — this branch carries `0197_waitlist_consumed_count_gateway.sql` (WAIT-CAPACITY-01), derived by `npm run migration:state` from **this tree's** `supabase/migrations/*.sql`. It states the BRANCH-derived position, not a production claim; hosted remains **0196** and the apply record above is unchanged. See the Pending row for what that means. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks. |
| **Pending migrations** | **`0197`** — `0197_waitlist_consumed_count_gateway.sql`, authored on this branch and **NOT APPLIED**. `0192`–`0196` were the previous pending set and were applied on **2026-09-15**; the repository and hosted database were at parity from that apply until `0197` was authored. **They are NOT at parity now: the repository is one migration ahead of hosted.** That is the ordinary migration-first position for a branch carrying an unapplied migration, not drift. This row remains the ledger's own exemption — the current block is the single place permitted to state that relationship, and every other document references it rather than keeping a copy that can drift. |
| **Next free migration** | Next free number is **0198**, derived by `npm run migration:state` from this tree's `supabase/migrations/*.sql`. **0197 is no longer free** — it is allocated to WAIT-CAPACITY-01 and authored on this branch. **0198 is not claimed** by this lane. |
| **Project ref** | the production project — the canonical **Hone** production project, re-confirmed from the release worktree immediately before the write and distinct from **Hone Staging** (the staging project). |
| **Reviewed release head** | `6d2f302666244a79d01f96e1f40cc272030be57f` (PR #708) — CI-green and Codex-clean at that head, tree clean. |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` stays `null`. **No precise client-side window is asserted either**: the invocation was not bracketed with captured clock readings, so unlike `0190`/`0189`/`0188`/`0187` there is no start/end pair. The only client-side anchor is the **date, 2026-09-15**. |
| **Verified applied** | **2026-09-15** — read back by read-only query immediately after the apply: `max(version)` `0196`, **195** history rows, each of `0192`–`0196` present **exactly once**. That is an observation of STATE, not of an apply instant. |

### Per-migration status

| Migration | Status | sha256 (gated before the write) |
|---|---|---|
| `0192_waitlist_recipient_proof_authority.sql` | **APPLIED** | `dc6a64100d84b9d6ddfebeba55054108dfff9b20c8896316e52b77c72545a410` |
| `0193_waitlist_admission_authority.sql` | **APPLIED** | `5255222309f7cb3d3fe678ec1447a5a267e849373117e4212eb718594112f2a2` |
| `0194_studio_sms_sender_outbound_lookup.sql` | **APPLIED** | `b4a40929acf4e7d291b1752ea1615aa63f1ee19120a33906b3bfa67ab6ce725b` |
| `0195_waitlist_atomic_booking_conversion.sql` | **APPLIED** | `d08a4bdb37d5000a97e1751846404b755daac239271feca8e8bb3977ec9856c5` |
| `0196_waitlist_invitation_delivery_outcome.sql` | **APPLIED** | `e12b13b167a733cfb0124c8a196435468f3f17713ac862cf8663120b98289397` |

### Pre-write gates, re-run immediately before the apply

| Gate | Result |
|---|---|
| Release head / tree | `6d2f3026…` exact, 0 changes |
| Hash equality, all five | MATCH |
| Hosted max before | **0191**, 190 history rows, 0 of 5 packet versions present |
| **0193 blocking rows** | **0** of 28 entries |
| **0194 blocking duplicate groups** | **0** |
| Partial/manual packet objects | **none** |
| Apply plan (dry run) | exactly `0192`→`0193`→`0194`→`0195`→`0196`, no `0197`, no replay |

**Why the `0193` gate is not ceremonial.** `0193` adds CHECK constraints that read
`source` — a column it does **not** create; it already existed from `0185` — while
`joined_at_provenance` arrives defaulted to `'form'` and `created_by_practitioner_id`
arrives `NULL`. There is **no backfill before the constraints**, so a single hosted
entry with `source <> 'public_booking'` would have failed the apply. It measured
zero, and it must be re-measured before any comparable apply elsewhere.

### Post-apply verification — catalog and `SELECT` only, no production function invoked

| Check | Result |
|---|---|
| History | 190 → **195** rows, exactly **+5**, each version **exactly once**, **0** duplicates, no `0197` |
| CLI outcome | exit **0**, definite success — no ambiguity, no retry, no rollback |
| **Object verification** | **PASS** — admission-round table; 6 invitation scope/decline columns; 2 entry provenance columns; 2 delivery columns; the admit, atomic-booking, sender-lookup, proof, decline, issue-scoped and delivery-record functions; 3 new indexes |
| **ACL verification** | **PASS** — every new authority function is **service_role-only** (`anon` and `authenticated` hold no EXECUTE); `service_role` has **no direct table read** on `studio_sms_senders`; browser roles cannot read provider identifiers |
| Constraint validity | **0** unvalidated CHECKs on either waitlist table; the 28 pre-existing entries still satisfy them |
| **Unexpected drift** | **none** — entries 28 → 28, invitations 0 → 0, `ops_alerts` untouched; **no data was repaired, resolved or deleted** |

### What this apply does NOT mean

> **THE DATABASE IS AHEAD OF THE APPLICATION UNTIL #708 MERGES.**
>
> PR #708 was **still unmerged when this apply occurred** and remains unmerged. No
> application code was deployed. This ordering is deliberate and safe: `0192`–`0196`
> are additive, so the currently deployed application tolerates them.
>
> **WAIT-03 runtime is NOT in production merely because these migrations are applied.**
>
> **`0194` remains a DORMANT database capability.** #674's SMS runtime is separate and
> unmerged; **no provider was activated**, and no email or SMS was sent. The pilot studio WAIT is
> **not enabled**. The WAIT-04 contract — SMS runtime, consent/STOP, reminders, the 48h
> deadline, restriction rules, owner exception — is **not built**.

Durable evidence outside the repository:
`WAIT_FINAL_HOSTED_APPLY_2026-09-15.md` in the operator's handoff folder and
`WAIT_FINAL_HOSTED_PREFLIGHT_2026-09-15.md` in the operator's handoff folder.

---

## Previous state (hosted observation dated 2026-09-06, post-0191 apply; `0192`, `0193`, `0194`, `0195` and `0196` authored and PENDING on this branch)

> **This block is an APPLY RECORD written by a RECONCILIATION lane, not by the lane
> that applied `0191`.** It therefore records the **verified result** of the apply and
> deliberately does **not** assert the apply's own mechanics — no client-side window, no
> exit code, no CLI transcript, no pre-apply census, no apply worktree. Those are the
> applying lane's evidence, they were not captured here, and inventing them would be
> exactly the fabrication this ledger exists to prevent. Every value below was read
> read-only from production; nothing is copied from prose.

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0191** (`0191_studio_sms_sender_provisioning.sql`) |
| **Repo migration max** | **0196** — this branch is the **DATABASE ASSEMBLY** of two independently reviewed components and carries five pending migrations, **contiguous with no hole**: `0192_waitlist_recipient_proof_authority.sql` (WAIT-03B, #681), `0193_waitlist_admission_authority.sql` (WAIT-ADMIT-01, #685), `0194_studio_sms_sender_outbound_lookup.sql` (COMMS-01B2, extracted by #692), `0195_waitlist_atomic_booking_conversion.sql` (WAIT-03 atomic invitation booking + conversion, #691) and `0196_waitlist_invitation_delivery_outcome.sql` (WAIT-DELIVERY-OUTCOME-DURABLE, #703). The repository therefore sits **five migrations above hosted** here. **`0192` is PENDING**, **`0193` is PENDING**, **`0194` is PENDING**, **`0195` is PENDING** and **`0196` is PENDING**: none is applied to production, and none is authorized for apply — that is a separate gate. Hosted remains **0191** and the apply record above is unchanged; this row states the BRANCH-derived position, not a new production claim. **`0194` IS NOW PRESENT, and the hole earlier lanes recorded at `0194` IS CLOSED.** It is present through the **extracted DATABASE CAPABILITY** on #692, whose SQL is byte-identical to #674's (`sha256 b4a40929acf4e7d291b1752ea1615aa63f1ee19120a33906b3bfa67ab6ce725b`), taken so the database capability can land independently of SMS runtime activation. **#674's RUNTIME REMAINS SEPARATE AND UNMERGED** — it stays the owner of sender-routing activation, `sendSmsSafely`, the Twilio path, the cron routing and every env/deployment change, and **none of that is present in this tree**. **No SMS activation is implied or enabled by this assembly**; `0194` adds a lookup capability only. `0195` follows `0194` and is unchanged by the assembly. The earlier ledger revisions that recorded a deliberate hole at `0194`, and that named `0194` or `0195` as the max while the other component was absent, are superseded by this row: both components now share one tree, which is the condition those revisions said would close the hole. **`0196` was authored on this branch** — `0196_waitlist_invitation_delivery_outcome.sql` (WAIT-DELIVERY-OUTCOME-DURABLE), which records the provider disposition on the EXISTING invitation row so the practitioner's answer survives navigation. **`0196` is PENDING** on the same terms as the four above it, and it is named in both enumerations above rather than only here — listing it once at the end while the lead enumerations stopped at `0195` is exactly how this row came to say "five" in three places and enumerate four in two. The number was not assumed from adjacency. **When enumerated on 2026-09-14, no pushed remote branch carried a migration above `0195`**, and this tree's own `0192`–`0195` were contiguous, so `0196` was both derived and confirmed unclaimed at that moment — a branch pushed after that reading is not covered by it. Next free number is **0197**, derived from **this tree's** `supabase/migrations/*.sql` by `npm run migration:state` and **not claimed** by this lane. The derivation sees only this working tree and is **not** a statement about any other branch. |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks |
| **Total migrations in repo** | **196** — derived by `npm run migration:state` on this branch, which reports **196** with `0197` pending. This row moves with the repo max above it: leaving it at 195 would make the ledger contradict the very command it cites. |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` is `null`. **AND NO OPERATOR-OBSERVED CLIENT-SIDE WINDOW IS ASSERTED EITHER** — unlike 0190, 0189, 0188 and 0187, this record was written by a lane that did not perform the apply and had no CLI invocation to bracket. See `hosted_applied_at_precision`. |
| **Verified applied** | **2026-09-06** — state observed at `2026-09-06T16:03:53Z` (server clock), read-only |
| **Applied from** | **not captured by this lane.** The migration in production matches `0191_studio_sms_sender_provisioning.sql` as merged in **PR #673** (merge `7e4e09d897f403dd560571978fb33b72516f0fa7`). The apply owner is the **#673 production operator lane**. |
| **Application production, observed at reconciliation** | **NOT an ordering claim.** This lane captured no apply instant, so it cannot establish whether the deployment preceded or followed the `0191` apply, and does not assert either. What was observed on 2026-09-06, after the fact: production application head `7e4e09d897f403dd560571978fb33b72516f0fa7` (#673 merge), Vercel production deployment **success** recorded at `2026-09-06T14:49:18Z`, and `hone.care` smoke `/`, `/login`, `/privacy`, `/terms` all **200**. |
| **Project ref** | the production project — confirmed as **Hone**, not **Hone Staging** (the staging project), before every command |
| **Supabase CLI** | **2.102.0** — read-only `supabase db query --linked` only; **no `db execute`, no `db push`** was issued by this lane |
| **Post-apply verification** | hosted max **0191**; **190** history rows; `0191` present **exactly once**; **`0192` absent**; nothing above `0191` |
| **Schema objects** | `public.studio_sms_senders` exists — **18** CHECK constraints, **2** foreign keys, **6** unique indexes (5 declared + pkey), **3** triggers, **1** RLS policy, **0 rows** |
| **Functions** | **8** — five `SECURITY DEFINER` (`claim_studio_sms_provisioning`, `finalize_studio_sms_provisioning`, `fail_studio_sms_provisioning`, `renew_studio_sms_lease`, `resolve_studio_by_sms_messaging_service`) and three invoker (`studio_sms_lease_window`, `studio_sms_senders_server_timestamps`, `studio_sms_senders_transition_guard`). **All eight** carry `search_path=pg_catalog, pg_temp`. |
| **EXECUTE posture** | `authenticated` **false** and `anon` **false** on all eight. `service_role` **true** on exactly the five definer commands, **false** on the three internal functions. |
| **Table privilege** | table-level `SELECT`/`INSERT`/`UPDATE`/`DELETE` are **false for `anon`, `authenticated` AND `service_role`**. `service_role` reaches rows only through the definer commands. |
| **Column grant** | `authenticated` may read **only**: `id`, `studio_id`, `provider`, `status`, `country`, `requested_area_code`, `phone_number`, `provisioned_at`, `last_test_ok_at`, `last_error_code`, `last_error_at`, `released_at`, `created_at`, `updated_at`. **Verified WITHHELD in production**: `claimed_phone_number`, `phone_number_sid`, `messaging_service_sid`, `provisioning_claim_key`, `provisioning_claim_at`, `provisioning_claim_by_practitioner_id`, `provisioning_lease_generation` — **no provider SID, claim key or lease internal is reachable from a browser session**. |
| **RLS** | **enabled**; policy `studio_sms_senders_owner_select` for `SELECT` using `is_studio_owner(studio_id)` |
| **Live SMS path** | **By source inspection, not by before/after comparison:** `lib/sms/twilio.ts` resolves its sender from `TWILIO_MESSAGING_SERVICE_SID` / `TWILIO_FROM_NUMBER`; `lib/sms/send-appointment.ts` holds **no** reference to the new table; `studio_sms_senders` was empty when read on 2026-09-06 (**0 rows**). The only production code naming the table is `lib/export/resource-registry.ts` (registered `kind: "pending"`, ticket **TRUTH-01B**) and comments in `lib/sms/provider/types.ts` — **neither is on the transport**. |
| **Business-data observations** | Observed **after** the apply, on 2026-09-06: studios with `send_confirmation_sms` **1**; client SMS consent **53** with **0** opt-outs. **These are not before/after comparisons** — this lane captured no pre-apply census, so it cannot claim the values held across the apply interval. What IS structural: `0191` performs no `INSERT`/`UPDATE`/`DELETE`/`TRUNCATE` against any pre-existing table and alters none, so the migration itself could not have moved them. No row was written by this lane. |
| **Not observed, and therefore not claimed** | The apply's own exit code, CLI output, confirmation prompt, notice/error classes, pre-apply census and apply host — none were captured by this lane and none are asserted. No SMS was sent and **no Twilio call was made by this lane**, so **external provider state is NOT OBSERVED**: Hone database sender rows observed **0**, but a provider resource created manually or orphaned outside the database would not appear in that table, so neither its existence nor its absence is claimed. |

### What 0191 establishes

`0191` creates the **per-studio SMS sender model** — the table, its lifecycle guard,
and the provisioning commands that make "one claim, one number" a schema invariant
rather than a convention. It is **deployed and dark**: nothing in the running
application reads it, and the live SMS path is untouched.

The privilege shape is the point. Provider identifiers and the provisioning claim key
are **excluded from the browser's column grant**, so a Twilio SID can never become
something the browser knows — and therefore never something it can echo back as
authority. `service_role` was granted no table privilege at all when read on 2026-09-06, and
reaches rows only through the five definer commands.

**SLOT OWNERSHIP MOVED AFTER THIS RECORD WAS WRITTEN.** An earlier revision of this
paragraph said `0192` was authored on PR #674 and absent from this tree. That is no longer
true and contradicted the Current-state row above, so it is corrected here rather than left
standing: **WAIT owns `0192`**, this branch carries
`0192_waitlist_recipient_proof_authority.sql` (recipient-proof **and** admission-round
authority), and `npm run migration:state` reports it as one of this tree's **pending**
migrations. #674's SMS-routing migration was renumbered to **`0194`**, and that migration is
now **carried here**: extracted byte-identically so the DATABASE capability can land
independently of SMS runtime activation. **#674 itself is NOT merged and is NOT obsolete** —
it remains the owner of the send path that consults this table, and that remains a separate
gate.

**THIS PARAGRAPH DESCRIBES `0192` ONLY, AND THE BRANCH HAS SINCE MOVED.** An earlier revision
ended with "repo max **0192** … pending **0192**", written when `0192` was the only migration
here. WAIT-ADMIT-01 then authored `0193_waitlist_admission_authority.sql` on this same branch,
so that sentence contradicted the Current-state row above it — the very failure this paragraph
was added to correct, reintroduced from the other direction. IT HAS SINCE MOVED AGAIN: `0194`
was extracted from #674 onto this branch, and the same failure reappeared a third time —
the table rows were updated while this prose still said `0193`. A guard cannot catch it,
because the rule reads the table ROW by regex and never reaches this paragraph. IT HAPPENED A
FOURTH TIME, HERE: the DB assembly of #691 and #692 rewrote the table to `0195` and four
pending, and carried THIS paragraph across byte-identically from #692, where `0194` really was
the max and the sentence was true. A merge can import a true sentence into a tree that makes
it false, and the local test run stays green for the reason stated above. It was caught by
independent review of the assembly, not by a guard. The **Current-state table is the
authority** for this tree's position: repo max **0196**, with `0192`, `0193`, `0194`,
`0195` and `0196` all pending.

**AND IT HAPPENED A FIFTH TIME, IN THIS VERY PARAGRAPH.** The sentence above said `0195`
and four pending while the table two screens up already said `0196` and five: `0196` was
authored on the delivery-outcome branch, the table rows were updated, and this narrative was
carried across unchanged — the exact failure the paragraph exists to describe. Caught again
by independent review of the release assembly rather than by a guard, for the reason stated
above: the rule reads the table ROW and never reaches this prose. **When this paragraph and
the Current-state table disagree, the TABLE is authoritative and this prose is the defect.**

**Hosted is still `0191`.** Nothing above records a hosted `0192`, `0193`, `0194`, `0195` or
`0196`, and the apply evidence for `0191` in this block is unchanged: all five are authored
and **UNAPPLIED**. Hosted max is a DECLARED observation, not derived from this tree, and it
is unchanged by this repair — nothing here re-observes production.

## Previous state (verified 2026-09-04, post-0190 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0190** (`0190_waitlist_invitation_ttl_anchor.sql`) |
| **Repo migration max** | **0191** — the repository sits **one migration ABOVE hosted**. **`0191` is PENDING**: authored for COMMS-01B (per-studio SMS sender provisioning), **not applied to production**, and not authorized for apply. This is the ordinary pre-apply position of a migration-bearing branch, not drift. Next free number is **0192** (available, **not claimed**). |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks |
| **Total migrations in repo** | **190** (`0001` … `0157`, `0159` … `0191` — **no `0158`**) — derived by `npm run migration:state`, not counted by hand |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` is `null`. The **operator-observed client-side window** is `2026-09-04T05:46:48.031Z` – `2026-09-04T05:47:04.197Z`, **16.166 s**, read from the apply host's clock around the CLI invocation. **That window is not a server apply time and is never represented as one.** |
| **Verified applied** | **2026-09-04** |
| **Applied from** | the exact reviewed **PR #664** head `86d52da81d9c796e11bbb0eda1586a158d7e8ee0` — **applied BEFORE #664 merged**, so the merge commit did not exist at apply time |
| **Application production at apply time** | **unchanged by this database apply.** No deploy occurred and #664 remains open. **Consequence:** the removal-caller refusal-copy fix on this branch is **not yet application production code**, and does not become so until #664 merges and deploys. |
| **`0190` raw checksum (frozen)** | `3e4f1a0229576ed92715d8a1fec1e49d4bb531247e751c1062a2381c2abecc00` — **23,123 bytes**, 455 lines, git blob `a0df4d1ecbc802b11c691bf62e8acdd7ea1b1f88`; computed from the reviewed head's blob **and** recomputed from the detached apply tree's on-disk file, both identical, not copied from console history |
| **Project ref** | the production project — confirmed byte-identical to the ref in `migration-state.json`, and confirmed as **Hone**, not **Hone Staging** (the staging project, a different org), before every command |
| **Supabase CLI** | **2.102.0** (invoked as `npx --yes supabase@2.102.0`) · **PostgreSQL 17.6** |
| **Where the apply ran** | the apply worktree — a **dedicated throwaway worktree DETACHED at the exact reviewed SHA**, carrying no branch, proven clean by `git status --porcelain`, and verified to hold `0188`, `0189` and `0190` at their expected checksums before the link material was installed. Same posture as the 0187, 0188 and 0189 applies. **The credential/link material was removed and the worktree deleted after verification**, and no pooler URL or password-bearing string remained. |
| **Final pre-apply authority** | Read from production immediately before mutation: hosted max **0189**, **188** history rows, `0188` and `0189` present, `0190` absent, nothing above `0189`, **zero** duplicate versions, **zero** remote-only. The CLI preview named **exactly one** migration — `0190_waitlist_invitation_ttl_anchor.sql` — and a full-list census found no other local-only row. |
| **Apply exit status** | ✅ **PUSH EXIT CODE 0 EXPLICITLY CAPTURED** from `$?`, not inferred from output text. Output: `Applying migration 0190_waitlist_invitation_ttl_anchor.sql...` → `Finished supabase db push.` |
| **Confirmation prompt** | The CLI printed `Do you want to push these migrations to the remote database? [Y/n]` and, with stdin at `/dev/null`, **took the default yes**. The operator's authorization preceded the command, but **no human typed that keystroke** — recorded rather than glossed. |
| **Observed notices** | **ZERO** `NOTICE` — the same as 0189, and for the same reason: **0190 has no DDL to guard**. |
| **Observed error classes** | **No `ERROR`, no `WARNING`, no `25P01`, no `55P03`, no `57014`.** That is a statement about **those specific classes** — not a claim that no conceivable diagnostic of any kind occurred. |
| **Post-apply verification** | hosted max **0190**; **189** versions, exactly one more than the 188 read before; `0188`, `0189`, `0190` all present; **zero** pending, **zero** remote-only, **zero** duplicates, nothing above `0190`. |

### What 0190 establishes

**Two evidence repairs the frozen migrations could not make.** 0188 and 0189 are
applied and frozen, so both defects — each found by review against those files,
and each **reproduced on the schema before anything was written** — had to be
repaired forward.

**1. The requested TTL now starts when the invitation is ISSUED.**
`issue_new_client_waitlist_invitation` took the entry mutex and read a post-lock
instant for the entry's `invited_at`, but computed the invitation's window as
`now() + ttl` — transaction-start. The 0188 BEFORE INSERT trigger then overwrote
`issued_at` with the same stale value, so the stored row was internally
consistent and nothing looked wrong, while redemption (correctly repaired by
0189) compares against the current post-lock wall clock. **Measured at PostgreSQL
microsecond precision, asking for the RPC's minimum one-hour TTL:** a transaction
aged 3s lost **3,021,461 µs** of its window, and one that parked on the entry
mutex lost **3,122,452 µs**. In both cases the shortfall was not approximately
the transaction's age — it *was* the transaction's age. After the repair both
measure **0 µs**.

**2. A legal status transition is no longer a licence to rewrite history.**
The transition guard validated only that the `(old.status, new.status)` pair was
legal, then let the same statement write anything to evidence the transition does
not own. **Reproduced:** one legal `claimed -> released` statement moved
`claimed_at` back ten days and replaced `claimed_by_practitioner_id` with another
practitioner; the row was accepted and the append-only event log then credited
the **substitute** as the actor of the release. The guard now encodes a
per-transition evidence delta, derived from the `set` clause of every command
that updates the table. **Requeue** is the one transition that legitimately
clears earned evidence — exactly the five cycle columns — and may not reach
`converted_*` or `removed_*`. The map **fails closed**: a transition added to the
legal list but not the map refuses every evidence change rather than permitting
all of them.

**Mutation surface, derived from the executable SQL rather than the header:**

- **3 `CREATE OR REPLACE FUNCTION` targets** —
  `issue_new_client_waitlist_invitation`,
  `new_client_waitlist_invitations_server_timestamps`, and the
  `new_client_waitlist_entries_transition_guard` trigger function.
- **12 REVOKE + 1 GRANT** re-assertions by name across those three, closing the
  create-time default-grant window (the 0129 / 0164 failure class).
- **Zero** table, column, index, constraint, policy or trigger DDL. **Zero**
  top-level DML. **No backfill** — `APPLY_TIME_DATA_ROWS_CHANGED = 0`, and the
  post-apply census is byte-identical to the preflight census.

**A note on the invitation count.** Production holds **zero extant invitation
rows**. That is *not* evidence the invitation lifecycle was never exercised:
both invitation foreign keys are `ON DELETE CASCADE`, so a removed entry takes
its invitations with it.

## Previous state (verified 2026-09-03, post-0189 apply, 0190 authored and PENDING)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0189** (`0189_waitlist_invitation_wall_clock_expiry.sql`) |
| **Repo migration max** | **0190** (`0190_waitlist_invitation_ttl_anchor.sql`) — **authored above the hosted head and NOT APPLIED**. Repository and hosted are **deliberately not at parity**: migration-first is the normal state while a repair is in review. Exactly **one** migration is pending — `0190`. Next free number is **0191** (available, **not claimed**). |
| **Remote-only migrations** | **none** — no migration exists on production that the repository lacks |
| **Pending (repo-only, awaiting an authorized apply)** | **`0190_waitlist_invitation_ttl_anchor.sql`** — reviewed on PR #664, **not applied**. It anchors an invitation's TTL to the post-lock issuance instant; production continues to run 0189's behaviour until an authorized apply advances hosted state. Every apply row below describes the **0189** apply and is not rewritten. |
| **Total migrations in repo** | **189** (`0001` … `0157`, `0159` … `0190` — **no `0158`**) — derived by `npm run migration:state`, not counted by hand |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` is `null`. The **operator-observed client-side window** is `2026-09-03T13:57:50.801Z` – `2026-09-03T13:58:07.253Z`, **16.452 s**, read from the apply host's clock around the CLI invocation. **That window is not a server apply time and is never represented as one.** |
| **Verified applied** | **2026-09-03** |
| **Applied from** | the exact reviewed **PR #664** head `0f5cbf78c930ac5ebd0f058a9bdc6af91b7f3b42` — **applied BEFORE #664 merged**, so the merge commit did not exist at apply time |
| **Application production at apply time** | `389a3e12588eda7e03624eb98d5efc9b6d1107e3` — **unchanged by this database apply**. No deploy occurred and #664 remains open. **Consequence:** the removal-caller refusal-copy fix on this branch is **not yet application production code**, and does not become so until #664 merges and deploys. |
| **`0189` raw checksum (frozen)** | `3abb5ff14778958114057cd358bd59d5b9a91cc50b5fa33ee837ff5fc9d8c46e` — **54,943 bytes**, 1,177 lines, git blob `d7d1a00351ca0916fe89afffdad5282e1c99fd7e`; computed from the reviewed head's blob **and** recomputed from the detached apply tree's on-disk file, both identical, not copied from console history |
| **Project ref** | the production project — confirmed byte-identical to the ref in `migration-state.json`, and confirmed as **Hone**, not **Hone Staging** (the staging project, a different org), before every command |
| **Supabase CLI** | **2.102.0** (invoked as `npx --yes supabase@2.102.0`) |
| **Where the apply ran** | the apply worktree — a **dedicated throwaway worktree DETACHED at the exact reviewed SHA**, carrying no branch, proven clean by `git status --porcelain`, and verified to hold both `0188` and `0189` at their expected checksums before the link material was installed. Same posture as the 0187 and 0188 applies. |
| **Why a new apply tree was needed** | The credentialed main checkout sits detached at `a3b85af22bc85c68afcbcb5a2b161ac60697be51`, whose `supabase/migrations` **end at 0187** — a push from it would have found nothing to apply. The preflight caught that before the apply window, which is the reason this tree exists. |
| **Final pre-apply authority** | Read from production immediately before mutation: hosted max **0188**, **187** history rows, `0188` present, `0189` absent, nothing above `0188`, **zero** duplicate versions, **zero** remote-only. The CLI preview named **exactly one** migration — `0189_waitlist_invitation_wall_clock_expiry.sql` — and nothing else was local-only. |
| **Apply exit status** | ✅ **PUSH EXIT CODE 0 EXPLICITLY CAPTURED** from `$?`, not inferred from output text. Output: `Applying migration 0189_waitlist_invitation_wall_clock_expiry.sql...` → `Finished supabase db push.` |
| **Confirmation prompt** | The CLI printed `Do you want to push these migrations to the remote database? [Y/n]` and, with stdin at `/dev/null`, **took the default yes**. The operator's authorization preceded the command, but **no human typed that keystroke** — recorded rather than glossed. |
| **Observed notices** | **ZERO** `NOTICE`. This is a real difference from 0187 and 0188, which each emitted **13**: those migrations carried `drop … if exists` re-runnability guards for tables, triggers, constraints and policies, and **0189 has no DDL to guard**. |
| **Observed error classes** | **No `ERROR`, no `WARNING`, no `25P01`, no `55P03`, no `57014`.** That is a statement about **those specific classes** — not a claim that no conceivable diagnostic of any kind occurred. |
| **Post-apply verification** | `0188 \| 0188`, `0189 \| 0189`, **zero pending**, no remote-only row, nothing above `0189`; **188** versions in the history table, exactly one more than the 187 read before; **zero** duplicate versions. |

### What 0189 establishes

**A temporal-authority repair, and nothing else.** PostgreSQL's `now()` is
`transaction_timestamp()`, fixed at the instant a transaction begins and never
advancing however long that transaction runs or waits. 0188 decided every WAIT-03
TTL question with `now()`, so a command that *began* while an invitation was live
decided as though it still were — up to and including redeeming an
already-expired invitation. 0189 replaces those authorities so every decision and
stamp comes from a **post-lock `clock_timestamp()`**, and identifies the current
invitation cycle **structurally** — through the `one_live_per_entry` partial
unique index — rather than by timestamp or UUID ordering.

**Mutation surface, derived from the executable SQL rather than the header:**

- **9 `CREATE OR REPLACE FUNCTION` targets** — `redeem_new_client_waitlist_invitation`,
  `expire_new_client_waitlist_invitation`, `release_new_client_waitlist_entry`,
  `claim_new_client_waitlist_entries`, `claim_new_client_waitlist_entry`,
  `record_new_client_waitlist_conversion`, `remove_new_client_waitlist_entry`,
  `issue_new_client_waitlist_invitation`, and the
  `new_client_waitlist_entries_record_event` trigger function.
- **44 ACL re-assertions** around those same authorities — the reviewed privilege
  model restated, not a new one.
- **Zero** table, column, index, constraint, policy or trigger DDL; **zero**
  `ALTER DEFAULT PRIVILEGES`; **zero** top-level DML.
- Wrapped in its own `begin`/`commit` with `SET LOCAL lock_timeout = '5s'` inside
  the transaction, so the setting actually arms.

**No backfill, and no retroactive repair of history.** 0189 changes what future
executions do. The timestamps recorded under 0188 are evidence of what was
recorded at the time and are **not** rewritten.

### Verified result (read-only, production, after the apply)

- **9 of 9 live function definitions matched the reviewed 0189 bodies**, after
  normalising only comments and whitespace.
- **Identity arguments, return types, owner (`postgres`), SECURITY DEFINER
  posture, volatility (`v`) and `search_path` (`pg_catalog, pg_temp`) matched
  target by target** — including the deliberate exception that
  `new_client_waitlist_entries_record_event` is SECURITY **INVOKER**, exactly as
  it was under 0188.
- **The repair was confirmed present rather than assumed.** All 9 live bodies use
  `clock_timestamp()`, and **exactly one executable `now()`** survives across the
  whole set: `issue_new_client_waitlist_invitation`'s
  `v_expires := now() + make_interval(hours => v_ttl)` TTL anchor, which is
  intentional. Two further `now()` strings appear in
  `expire_new_client_waitlist_invitation` but sit in **comments** describing
  0188's defect — confirmed as comments, not counted from a raw grep.
- **ACL posture:** `anon` EXECUTE **false** and `authenticated` EXECUTE **false**
  on all 9; `service_role` EXECUTE **true** on the 8 operator commands and
  **false** on the trigger function, which 0189 revokes from and issues no grant
  to.
- **Structure:** the lifecycle event trigger is still attached to
  `new_client_waitlist_entries` and still enabled (`tgenabled = 'O'`); RLS remains
  enabled on all three WAIT-03 tables; the
  `new_client_waitlist_invitations_one_live_per_entry` partial unique index is
  intact; all **10** same-studio foreign keys are intact; `authenticated` still
  cannot `SELECT` `new_client_waitlist_invitations.token_hash`.
- **Schema surface unchanged:** 3 waitlist tables, 5 invitation indexes, 3
  waitlist policies — identical to the pre-apply reading.

### Business-data observations — measured immediately before and after

| | before | after |
|---|---|---|
| `new_client_waitlist_entries` | 13 (12 `waiting`, 1 `removed`) | 13 (12 `waiting`, 1 `removed`) |
| `new_client_waitlist_invitations` | 0 | 0 |
| `new_client_waitlist_entry_events` | 3 | 3 |

**Unchanged, as a migration with no DML requires.** Impossible-state counts were
**zero before and after**: no entry with more than one live invitation, no
invitation with more than one terminal outcome, no orphaned invitation, no
cross-studio contradiction, no `invited` entry lacking a live invitation, no
orphaned lifecycle event.

**What the zero invitation count means, and what it cannot mean.** It establishes
that there were **no extant invitations to repair** and that the apply changed no
rows, so 0189's invitation-side repairs took effect with nothing outstanding to
correct. It does **not** establish that the lifecycle has never been exercised —
an earlier draft of this record wrongly said so. Both invitation foreign keys are
`ON DELETE CASCADE` (`0188` lines 193–216), so invitations belonging to a deleted
studio or entry would have gone with it and would not appear in a present-day
count; **lifetime usage is not observable from this measurement.** Nor is this a
claim that the database carries no production traffic — the entries table holds
real rows, and `remove_new_client_waitlist_entry` has a live application caller.

### Live caller compatibility

Exactly **one** runtime caller exists across `app/`, `lib/` and `components/`:
`app/(app)/settings/waitlist/actions.ts` calling
`remove_new_client_waitlist_entry`. The live post-apply definition still takes
`(p_studio_id uuid, p_entry_id uuid, p_actor_user_id uuid)`, still returns `text`,
and still returns exactly `already_removed`, `invalid_input`, `not_found`,
`not_removable`, `release_required`, `removed` — so **the deployed application
continues to work unchanged against 0189**.

### Production health

**Zero** deadlocks, **zero** conflicts, **zero** fatal sessions, **zero**
lock-timeout failures, **zero** WAIT-03 lock waiters. No apply-attributable
critical or database error was observed. Lock exposure was structurally small:
`CREATE OR REPLACE FUNCTION` locks the function rather than the table.

### Credential hygiene

The link material copied into the disposable apply tree — `pooler-url`,
`project-ref`, `linked-project.json` and the CLI version files — was **deleted
after verification**, along with the CLI's 7.5 MB `pgdelta` production-catalog
cache. `supabase/.temp` no longer exists in that tree and **no file in it contains
a pooler host**. The tree itself is retained at the exact head for release review
and holds no secret.

### Not observed, and therefore not claimed

No server-generated apply timestamp. No dry-run was executed for 0189 — the
final `migration list --linked` preview served as the pre-apply authority, and the
`db push` confirmation prompt listed the single migration before applying it. No
application deploy, and therefore no claim that the branch's runtime fix is live.
No statement about diagnostic classes beyond those enumerated above.

**0189 is now frozen production truth.** It is never edited or reverted; any
future correction to its behaviour requires migration **0190** or later.

## Previous state (verified 2026-09-01, post-0188 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0188** (`0188_new_client_waitlist_invitations.sql`) |
| **Repo migration max** | **0189** — **repo > hosted.** `0189_waitlist_invitation_wall_clock_expiry.sql` (the WAIT-03 TTL wall-clock repair) is **AUTHORED AND TESTED, NOT APPLIED** — it exists in the repository and production does not have it. **Pending: `0189`.** Next free number is **0190** (available, **not claimed**). |
| **Total migrations in repo** | **188** (`0001` … `0157`, `0159` … `0189` — **no `0158`**) — derived by `npm run migration:state` |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` is `null`. The **operator-observed client-side window** is `2026-09-01T21:40:32.695Z` – `2026-09-01T21:40:52.645Z`, **19.950 s**, read from the apply host's clock around the CLI invocation. **That window is not a server apply time and is never represented as one.** |
| **Verified applied** | **2026-09-01** |
| **Applied from** | the exact reviewed **PR #664** head `378ec6949808d1e34f01debb8a3ea6ac1bc9353f` — **applied BEFORE #664 merged**, so the merge commit did not exist at apply time |
| **Application production at apply time** | `389a3e12588eda7e03624eb98d5efc9b6d1107e3` — **verified UNCHANGED after the apply**. No deploy occurred and #664 remains open. |
| **`0188` raw checksum (frozen)** | `2bf43f0d49280d0095f627f4a3a2e6e169b5111c0d988496244003db377b7bf0` — **73,564 bytes**, 1,608 lines, git blob `509fdfb0aaac67fbd7e836ea8e2abbbdc65b3c6b`; computed from the reviewed head's blob **and** recomputed from the detached apply tree's on-disk file, both identical, not copied from console history |
| **Project ref** | the production project — confirmed byte-identical to the ref recorded in `migration-state.json`, and confirmed as **Hone**, not **Hone Staging**, before every command |
| **Supabase CLI / PostgreSQL** | **2.102.0** (invoked as `npx --yes supabase@2.102.0`) / reported **17.6** |
| **Where the apply ran** | the apply worktree on the `the repository host` repository host — a **throwaway worktree DETACHED at the exact reviewed SHA**, carrying no branch, proven clean by `git status --porcelain` **and** `git diff HEAD --exit-code`, linked specifically for this authorized apply. Same posture as the 0178 and 0187 applies. |
| **Dry run** | `2026-09-01T21:39:21.188Z` – `21:39:26.734Z`; proposed `0188_new_client_waitlist_invitations.sql` **and nothing else**; **DRY-RUN EXIT 0** |
| **Pre-apply remote state** | `0187 \| 0187` applied, `0188` pending with a **blank** remote column, **no** other pending row, **no** remote-only row, nothing above `0188`. **186** versions carried a populated remote column — a count of the CLI's reported remote rows, **not** a row count of `supabase_migrations.schema_migrations`, which was never queried. |
| **Apply exit status** | ✅ **PUSH EXIT CODE 0 EXPLICITLY CAPTURED** from `$?`, not inferred from output text. Output: `Applying migration 0188_new_client_waitlist_invitations.sql...` → `Finished supabase db push.` |
| **Confirmation prompt** | The CLI printed `Do you want to push these migrations to the remote database? [Y/n]` and, with stdin at `/dev/null`, **took the default yes**. The operator's authorization preceded the command, but **no human typed that keystroke** — recorded rather than glossed. |
| **Observed notices** | exactly **13** `NOTICE (00000)` — **6** `constraint … does not exist, skipping`, **5** `trigger … does not exist, skipping`, **2** `policy … does not exist, skipping`. Every one is the file's own re-runnability `drop … if exists` guard firing against an object created moments earlier in the same transaction, or not yet existing. |
| **Observed error classes** | **No `ERROR`, no `WARNING`, no `25P01`, no `55P03`.** That is a statement about **those specific classes** — not a claim that no conceivable diagnostic of any kind occurred. |
| **Post-apply verification** | `0187 \| 0187`, `0188 \| 0188`, **zero pending**, no remote-only row, nothing above `0188`; **187** versions carried a populated remote column, one more than the 186 read before. |

### What 0188 establishes

The **WAIT-03 private invitation lifecycle** — `public.new_client_waitlist_invitations`
(token-hash-only, append-only provenance) and `public.new_client_waitlist_entry_events`
(append-only lifecycle log written by trigger), plus **17 functions**: ten
`service_role` commands, one internal authority helper, and six trigger functions.

**This is NOT a purely additive migration, and is not recorded as one.** It also
modifies the **live** 0185 table `public.new_client_waitlist_entries`: it adds a
`(id, studio_id)` UNIQUE constraint, **widens** the status CHECK from three values
to seven, adds seven nullable columns and two composite same-studio FKs, adds
`cycle_evidence_check`, **replaces** the partial unique index
`one_waiting_per_email` with `one_active_per_email` over `waiting|claimed|invited`,
replaces the transition guard, and **replaces the two live commands**
`join_new_client_waitlist` and `remove_new_client_waitlist_entry`.

**Backward compatibility was proven before the apply, not assumed.** Production
carried **byte-identical** signatures and return types for both replaced commands,
so `create or replace` **replaced** them and could not create an overload; their
ACLs are unchanged at `postgres=X` + `service_role=X`; the status CHECK only
**widens**, so no currently-legal value became illegal; and **zero deployed code**
referenced any 0188 object.

### Verified structural result (read-only, production)

- `new_client_waitlist_invitations` — **10** columns, **8** constraints, **5**
  indexes, **3** user triggers, RLS **enabled**, **exactly one** policy.
- `new_client_waitlist_entry_events` — **7** columns, **4** constraints, **3**
  indexes, **1** user trigger, RLS **enabled**, **exactly one** policy.
- `new_client_waitlist_entries` — now **19** columns, **13** constraints, **4**
  indexes, **4** user triggers.
- **The index replacement landed:** `one_waiting_per_email` is **gone** (0 rows in
  `pg_class`); `one_active_per_email` is **present** with
  `WHERE (status = ANY (ARRAY['waiting','claimed','invited']))`.
- **The status CHECK now reads**
  `CHECK ((status = ANY (ARRAY['waiting','claimed','invited','converted','expired','released','removed'])))`.
- **All three policies** are SELECT-only, to `authenticated`, using
  `is_studio_owner(studio_id)`. There is **no** INSERT, UPDATE or DELETE policy for
  any role on any of the three tables.
- Every same-studio composite FK is present and transcribed from
  `pg_get_constraintdef`: entry→`practitioners(id, studio_id)` and
  →`clients(id, studio_id)` on the entries table; entry and issuer on invitations;
  entry and actor on the event log.

### Verified ACL — transcribed from the production query output, not paraphrased

- `new_client_waitlist_invitations` relacl reads `{postgres=arwdDxtm/postgres}`
  **only** — no application role holds a **table-level** grant, and PUBLIC holds no
  entry.
- **Column privileges:** `authenticated` holds SELECT on **exactly nine** columns
  (`id, studio_id, entry_id, issued_at, expires_at, issued_by_practitioner_id,
  redeemed_at, expired_at, released_at`) and **`token_hash` is not among them**.
  `anon`, `service_role` and PUBLIC hold **no** column privilege at all.
- **Proven live, not inferred:** under `set role authenticated`,
  `select token_hash` and `select *` each returned **`ERROR 42501: permission
  denied for table new_client_waitlist_invitations`**, while the nine-column
  projection **succeeded** and returned zero rows.
- `has_table_privilege` was evaluated for **all eight verbs including `MAINTAIN`**,
  the PostgreSQL 17 privilege that survived 0183's by-name denylist. On
  `new_client_waitlist_invitations` `anon`, `authenticated` and `service_role` are
  **FALSE on all eight** — `authenticated`'s access is column-level, which is
  exactly why the table-level probe is FALSE while the nine-column projection
  succeeds. On `new_client_waitlist_entry_events` `authenticated` is TRUE on SELECT
  and FALSE on the other seven; `anon` and `service_role` are FALSE on all eight.
- **Functions:** 18 public functions match `new_client_waitlist` (the 17 from 0188
  plus `new_client_waitlist_entries_server_timestamps` from 0185, which 0188 does
  not touch). **`anon` holds EXECUTE on none. `authenticated` holds EXECUTE on
  none.** `service_role` holds EXECUTE on **exactly ten**, and they are exactly the
  ten intended commands. The remaining eight —
  `new_client_waitlist_resolve_owner` and the seven trigger functions — read
  `postgres=X/postgres` and are granted to nobody among the application roles.
  **The 0129 (`anon`) and 0164 (`service_role`) enumeration trap is shut in
  production, verified by measurement rather than by reading the file.**

### Append-only and cascade semantics — verified structurally, not by writing

`new_client_waitlist_invitations_no_delete` and
`new_client_waitlist_entry_events_append_only` were read from production with
`pg_get_functiondef`. Each raises `check_violation` on DELETE **only while**
`exists (select 1 from public.studios st where st.id = old.studio_id)` — so a
**direct** delete is refused while a **studio cascade**, during which the studio row
is already gone, passes and returns `old`. The event log additionally refuses
UPDATE **unconditionally**.

**No behavioural test was run against production.** Every such test writes, and none
was authorized. The 106 behavioural and contract tests (65 DB + 41 source) were
proven on a local stack; only **structure and privilege** are claimed here.

### Business-data observations — measured immediately before and after

- `new_client_waitlist_invitations` was **created empty, row count 0 — no invitation
  was issued**.
- `new_client_waitlist_entry_events` was **created empty, row count 0**, which
  independently confirms the migration performed **zero apply-time DML**: the
  `record_event` trigger fires on every INSERT and status UPDATE, and fired not once.
- ⚠️ **Correction to a stale prior record.** The 0185 record described this feature
  as **dark** with a row count of 0. **That is no longer true and was not true at
  this apply.** `new_client_waitlist_entries` held **10 real rows** across 1 studio
  — 9 `waiting`, 1 `removed` — every one joined within the preceding 7 days, most
  recent `2026-09-01T00:38:35.279Z`. **This migration altered a LIVE table under
  real traffic, and the apply window was not a zero-traffic window.**
- Because of that, the two validations that could have aborted the apply were
  **proven against the live rows before the push**, not reasoned about: 0188's exact
  `cycle_evidence_check` predicate over all 10 rows with the seven new columns
  simulated as NULL returned **10 passing, 0 failing**; duplicate
  `(studio_id, email_normalized)` pairs among `waiting|claimed|invited` numbered **0**.
- After the apply: entries **10 → 10**, waiting **9 → 9**, removed **1 → 1**, and
  **0** entries in any of the five new states. clients **130 → 130**, appointments
  **404 → 404**, practitioners **7 → 7**, studios **6 → 6**,
  `payment_charge_attempts` **54 → 54**.
- **Precision, deliberately not overstated:** these are measured row-count
  observations paired with the migration's **source contract** — the file's
  executable apply path contains **zero top-level DML**, its 15 INSERT/UPDATE/DELETE
  statements all sitting inside function bodies that run at RPC call time. They are
  **not** a claim that concurrent production traffic was globally absent during the
  window; that was not measured, and an UPDATE would leave a count untouched.

### Outbound effects

**Stripe calls 0, emails 0, SMS 0.** Stated as an executable-contract fact plus
observed zero actions: a pre-apply scan of the exact applied bytes found **no**
apply-time invocation of `pg_net`, `net.http`, `extensions.http`, `http_post`,
`create extension`, `pg_cron`, `cron.schedule`, `dblink`, `COPY … FROM PROGRAM`,
`pg_read_file`, `pg_ls_dir`, `lo_import` or `lo_export`, so the migration has **no
outbound surface at all**; and measured across the window, `stripe_events`,
`stripe_charge_attempts`, `stripe_refunds`, `stripe_payment_audit`,
`practitioner_notifications`, `client_portal_messages`,
`conversion_event_deliveries` and `admin_action_events` each recorded **0** new rows
after `2026-09-01T21:40:00Z`.

**A separate fact, deliberately not conflated:** one live charge attempt and one
Stripe webhook **did** occur earlier the same day, both at `2026-09-01T16:02Z` —
roughly **5.6 hours before** the apply began. They are ordinary production business
traffic, recorded here precisely so the delta against the 12:00Z preflight reading
is not misread as an apply effect.

### Production health

`verify-production.mjs` → **11 PASS, 0 FAIL, 1 INCOMPLETE**, the sole INCOMPLETE
being the known local Upstash reminder heartbeat the runbook accepts, with
`Remote migration max: = 0188` **PASS** and `RLS on critical tables: 12/12, all
enabled` **PASS**. `check-stripe-gates.mjs` → **15 PASS, EXIT 0**. Ops alerts:
**0** critical/error in the hour spanning the apply, **0** unresolved critical.

### The CI waiver — recorded rather than glossed

The reviewed head `378ec694` was **not fully CI-green**. Exactly **one** test failed
out of **12,908** (681 of 682 files passed):
`tests/docs/canonical-production-facts.test.ts` →
*"repo and hosted agree, so no document can contradict another about parity"*,
asserting `repo_migration_max == hosted_migration_max` and reading
`expected '0188' to be '0187'`.

**That assertion requires nothing to be pending**, which is the exact opposite of
what the migration-first runbook requires, so **no pre-apply head of this PR could
satisfy it**. It was introduced 2026-08-23 in `1560a460` and was **absent** at
`eb7e8240`, the #636 head 0187 was applied from, which carried the identical pending
shape and was green.

The operator waived **that red specifically and only that red**, in writing, before
authorizing the apply. Every other lane was green: db integration, the browser
aggregator, all four extended shards, changed-path detection and Vercel.

**The guard should be made pending-aware**, so a future migration-first apply is not
forced to choose between a red head and pre-filling `migration-state.json`.

### Not observed, and therefore not claimed

No authenticated application surface was rendered, no synthetic invitation smoke was
run, and no behavioural contract was exercised against production. **0188 is now
frozen** — its bytes are production truth, and any correction is a **new** migration.
**0189 is available and not claimed.**

## Previous state (verified 2026-08-24, post-0187 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0187** (`0187_appointment_settlement.sql`) |
| **Repo migration max** | **0188** — **repo > hosted.** `0188_new_client_waitlist_invitations.sql` (WAIT-03, the private invitation lifecycle) is **AUTHORED AND TESTED, NOT APPLIED** — it exists in the repository and production does not have it. Next free number is **0189** (available, **not claimed**). |
| **Total migrations in repo** | **187** (`0001` … `0157`, `0159` … `0188` — **no `0158`**) — derived by `npm run migration:state` |
| **Apply timestamp** | ⚠️ **NO SERVER-GENERATED APPLY TIMESTAMP WAS CAPTURED**, so `hosted_applied_at` is `null`. The **operator-observed client-side window** is `2026-08-24T23:36:31.509Z` – `2026-08-24T23:36:51.291Z`, **19.782 s**, read from the apply host's clock around the CLI invocation. **That window is not a server apply time and is never represented as one.** |
| **Verified applied** | **2026-08-24** |
| **Applied from** | the exact reviewed **PR #636** head `eb7e824031fb715f23b0c6da6def4e7ea97fc4de` — **applied BEFORE #636 merged**, so the merge commit did not exist at apply time |
| **Application merge (after the apply)** | `f9ad0f727503ec7aaa6208aa4aa7e5c84ad5eb1e` — a normal two-parent merge of `4b9636f6…` and `eb7e8240…` |
| **`0187` raw checksum (frozen)** | `0201f9b8f9e2ca7c5c8f9c702bc020f6bfd5a4046c0490ae3d7be495509e5dc0` — **98,309 bytes**, derived from the reviewed head's blob and independently from the GitHub raw contents API at that ref, not copied from console history |
| **Project ref** | the production project — confirmed from the apply checkout's `supabase/.temp/project-ref` before every command |
| **Supabase CLI / PostgreSQL** | **2.102.0** / reported **17.6.1.121** |
| **Where the apply ran** | the apply worktree on the `the repository host` repository host — a **throwaway worktree DETACHED at the exact reviewed SHA**, carrying no branch, linked specifically for this authorized apply. The long-lived checkout was deliberately **not** used: it sat at `ecb6a1ce…`, one merge behind production, and held **no `0187` file at all**. Same posture as the 0178 apply. |
| **Dry run** | `2026-08-24T23:36:07Z` – `23:36:12Z`; proposed `0187_appointment_settlement.sql` **and nothing else**; **DRY-RUN EXIT 0** |
| **Pre-apply remote state** | `0186 \| 0186` applied, `0187` pending with a **blank** remote column, **no** other pending row, **no** remote-only row. **185** versions carried a populated remote column in that listing — a count of the CLI's reported remote rows, **not** a row count of `supabase_migrations.schema_migrations`, which was never queried. |
| **Apply exit status** | ✅ **PUSH EXIT CODE 0 EXPLICITLY CAPTURED** from `$?`, not inferred from output text. Output: `Applying migration 0187_appointment_settlement.sql...` → `Finished supabase db push.` |
| **Confirmation prompt** | The CLI printed `Do you want to push these migrations? [Y/n]` and, with stdin at `/dev/null`, **took the default yes**. The operator's authorization preceded the command, but **no human typed that keystroke** — recorded rather than glossed. |
| **Observed notices** | exactly **13** `NOTICE (00000)` — **8** `constraint … does not exist, skipping`, **4** `trigger … does not exist, skipping`, **1** `policy … does not exist, skipping`. All 13 were predicted beforehand: they are the file's own re-runnability `drop … if exists` guards firing against a table created moments earlier in the same transaction. |
| **Observed error classes** | **No `ERROR`, no `25P01`, no `55P03`.** That is a statement about **those specific classes** — not a claim that no conceivable warning of any kind occurred. |
| **Post-apply verification** | `0186 \| 0186`, `0187 \| 0187`, **zero pending**, no remote-only row, nothing above `0187`; **186** versions carried a populated remote column, one more than the 185 read before. |

### What 0187 establishes

The **PAY-SETTLE** settlement authority: `public.appointment_settlements` plus
`record_appointment_settlement`, `waive_appointment_fee` and
`supersede_appointment_settlement`; the new `service_role` reconciliation
authority `reconcile_card_payment_succeeded`; five internal helpers and three
trigger functions.

It is **not purely additive**. It **replaces one existing function** —
`claim_session_payment_charge_attempt(uuid, uuid, text)` (`0075` → `0083` →
`0101` → `0187`) — with a **byte-identical signature** and an **unchanged ACL**.
The replacement body is the `0101` body plus exactly one addition: a non-locking
appointment resolve, the shared appointment advisory lock, and a
`settled_externally` refusal.

The structural guarantee is the **absence of a value**: `method` has **no `card`
and no `hone` member**, so an attestation that a card was charged is
*unrepresentable* rather than merely discouraged.

### Verified structural result (read-only, production)

| Property | Verified value |
|---|---|
| `public.appointment_settlements` | exists |
| Columns | **16** — `id`, `studio_id`, `appointment_id`, `method`, `amount_cents`, `currency`, `quoted_amount_cents`, `recorded_by_practitioner_id`, `recorded_at`, `created_at`, `updated_at`, `note`, `supersedes_id`, `superseded_at`, `superseded_by_settlement_id`, `supersede_reason` |
| CHECK constraints | **8** |
| Foreign keys | **5** |
| Indexes | **5** |
| User triggers (`not tgisinternal`) | **4** — `set_updated_at`, `server_timestamps`, `append_only`, `no_delete` |
| RLS | **enabled** |
| Policies | **exactly 1** — `appointment_settlements_member_select`, `polcmd` `'r'` (SELECT), roles `{authenticated}`, `USING is_studio_member(studio_id)`. No INSERT, UPDATE or DELETE policy for any role. |
| **Row count** | **0** |

**The closed vocabulary landed intact**, transcribed from `pg_get_constraintdef`:

```sql
CHECK ((method = ANY (ARRAY['paid_cash'::text, 'paid_e_transfer'::text,
                            'paid_other_external'::text, 'waived'::text,
                            'still_owes'::text])))
```

**The five foreign keys**, transcribed — tenancy is structural, not merely
policed:

- `appointment_settlements_appointment_same_studio_fk` — `FOREIGN KEY (appointment_id, studio_id) REFERENCES appointments(id, studio_id) ON DELETE RESTRICT`
- `appointment_settlements_actor_same_studio_fk` — `FOREIGN KEY (recorded_by_practitioner_id, studio_id) REFERENCES practitioners(id, studio_id) ON DELETE RESTRICT`
- `appointment_settlements_studio_id_fkey` — `FOREIGN KEY (studio_id) REFERENCES studios(id) ON DELETE CASCADE`
- `appointment_settlements_supersedes_id_fkey` — `FOREIGN KEY (supersedes_id) REFERENCES appointment_settlements(id) ON DELETE RESTRICT`
- `appointment_settlements_superseded_by_fk` — `FOREIGN KEY (superseded_by_settlement_id) REFERENCES appointment_settlements(id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED`, with `condeferrable` **and** `condeferred` both **true** — the deferral the single-transaction correction path depends on

**The two single-truth indexes**, transcribed:

```sql
CREATE UNIQUE INDEX appointment_settlements_one_live_per_appointment
  ON public.appointment_settlements USING btree (studio_id, appointment_id)
  WHERE (superseded_at IS NULL);
CREATE UNIQUE INDEX appointment_settlements_one_successor_per_row
  ON public.appointment_settlements USING btree (supersedes_id)
  WHERE (supersedes_id IS NOT NULL);
```

### Verified ACL — transcribed from the production query output, not paraphrased

**Table.** `relacl` reads `{postgres=arwdDxtm/postgres,authenticated=r/postgres}`,
so **PUBLIC holds no entry at all**. `has_table_privilege` was evaluated
explicitly for all eight verbs **including `MAINTAIN`** — the PostgreSQL 17
privilege that survived 0183's by-name denylist:

| Role | SELECT | INSERT | UPDATE | DELETE | TRUNCATE | REFERENCES | TRIGGER | **MAINTAIN** |
|---|---|---|---|---|---|---|---|---|
| `anon` | false | false | false | false | false | false | false | **false** |
| `authenticated` | **true** | false | false | false | false | false | false | **false** |
| `service_role` | false | false | false | false | false | false | false | **false** |

**None of the three application roles holds any table-write privilege, and
none should be inferred for them.** That scope is deliberate: the `relacl`
above shows `postgres=arwdDxtm/postgres`, so the **owner** does hold the full
set — as every table's owner does. Only `anon`, `authenticated` and
`service_role` were checked, and only they are claimed.

**Functions**, each evaluated for `anon` / `authenticated` / `service_role` /
`PUBLIC`:

| Function | anon | authenticated | service_role | PUBLIC |
|---|---|---|---|---|
| `record_appointment_settlement(uuid, uuid, text, integer, text, boolean)` | false | **true** | false | false |
| `waive_appointment_fee(uuid, uuid, integer, text, boolean)` | false | **true** | false | false |
| `supersede_appointment_settlement(uuid, uuid, text, integer, text, text, boolean)` | false | **true** | false | false |
| `reconcile_card_payment_succeeded(uuid, text, text)` | false | false | **true** | false |
| `claim_session_payment_charge_attempt(uuid, uuid, text)` | false | false | **true** | false |
| `appointment_settlement_lock_key(uuid)` | false | false | false | false |
| `appointment_quoted_amount_cents(uuid, uuid)` | false | false | false | false |
| `retire_ready_card_attempts(uuid, uuid, uuid)` | false | false | false | false |
| `appointment_has_live_card_money(uuid, uuid, boolean)` | false | false | false | false |
| `appointment_has_blocking_settlement(uuid, uuid)` | false | false | false | false |
| `appointment_settlements_server_timestamps()` | false | false | false | false |
| `appointment_settlements_append_only()` | false | false | false | false |
| `appointment_settlements_no_delete()` | false | false | false | false |

Three intended **`authenticated`** commands; two **`service_role`-only** payment
authorities (the reconciler and the claim authority); **eight** helpers and
trigger functions granted to **nobody** among the application roles.

### Business-data observations — measured before and after

| Table | Before → after |
|---|---|
| `appointment_settlements` | created **empty**, row count **0** |
| `payment_charge_attempts` | **40 → 40** (`succeeded` **36 → 36**, `failed` **4 → 4**) |
| `payment_charge_attempts` in `ready` / `pending_stripe` / `cancelled` / `blocked` | **0 → 0** |
| `appointments` | **382 → 382** |
| `practitioners` | **7 → 7** |
| `studios` | **6 → 6** |

No attempt was **created**, **retired** or **cancelled** by this apply, and no
settlement was recorded — `unknown` remains the **absence of a row** for every
appointment in production history.

**Precision, deliberately not overstated.** These are measured row-count
observations paired with the migration's **source contract**: the file's
executable apply path contains **zero top-level DML** across its 124 statements,
its only `INSERT` and `UPDATE` statements sitting inside function bodies that run
at RPC call time and never during the apply. **They are not a claim that
concurrent production traffic was globally absent** during the window; that was
not measured. `public.clients` was read only **after** the apply (129) and
therefore carries **no** before/after claim.

### Outbound effects

**Stripe calls 0 · emails 0 · SMS 0.** Stated as an executable-contract fact plus
observed zero actions: a pre-apply scan of the exact applied bytes found **no**
apply-time invocation of `pg_net`, `net.http`, `extensions.http`, `http_post`,
`create extension`, `pg_cron`, `cron.schedule`, `dblink`,
`COPY … FROM PROGRAM`, `pg_read_file` or `pg_ls_dir` — the migration has no
outbound surface to reach the network with, and no such action was performed.

### The order of events

1. the exact reviewed **#636** head `eb7e8240` was CI-green on every applicable
   lane and carried a **clean exact-head Codex review**, zero findings raised
   against that SHA;
2. **0187 was applied** from that exact **detached** reviewed head;
3. 0187 was **verified** in production;
4. **only then** did #636 merge, pinned to that exact head;
5. application production advanced to `f9ad0f727503ec7aaa6208aa4aa7e5c84ad5eb1e`;
6. the **Vercel Production deployment for that exact production SHA succeeded**;
7. a **read-only** production smoke was clean — `/` and `/login` both 200;
   `/dashboard`, `/clients` and `/calendar` each **307 to `/login`** rather than
   500; the public booking page 200 while rendering **live service rows** through
   the newly deployed runtime; no schema or runtime mismatch marker on any
   surface;
8. the same production counters were re-read after that smoke and were
   **unchanged**. **That is the measurement, not a proof of no mutation** — an
   `UPDATE` leaves a row count untouched, and an offsetting create and delete
   would too. No mutation audit and no before/after content comparison was
   performed, so only the unchanged counters are claimed. Separately, and as a
   statement about what the smoke *did*: it issued **GET requests only** — no
   `POST`, no form submission, no server action invoked.

**Not observed, and therefore not claimed:** the **authenticated** application
shell and the **Checkout and settlement surfaces** were never rendered, because
the verifying session held no production credential. The **synthetic settlement
smoke was not run** and requires its own authorization.

**`0187` IS NOW FROZEN.** Its bytes are production truth; any correction is a
NEW migration. `0188` is available and **not claimed**.

## Previous state (verified 2026-08-24, post-0186 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0186** (`0186_intake_reminder_24h_2h.sql`) |
| **Repo migration max** | **0186** — **hosted == repo.** Nothing pending. Next free number is **0187** (available, **not claimed**). |
| **Total migrations in repo** | **185** (`0001` … `0157`, `0159` … `0186` — **no `0158`**) — derived by `npm run migration:state` |
| **Apply date/time** | ⚠️ **NOT CAPTURED** — `hosted_applied_at` is `null`. No apply instant, no apply window and no calendar date were captured, and none is invented. |
| **Verified applied** | **2026-08-24** — when the applied state was read and recorded. |
| **Applied from** | application production `5bbd37a5ceaeb105e65840971392823a2e68aabd` (the **PR #632** merge commit) |
| **`0186` raw checksum (frozen)** | `4041b38653198976233e5bf1ea41b68b349a587ed2c1fa43c251d9c6c629e66e` — derived from the production blob, not copied from console history |
| **Also not captured** | dry-run output and exit code, push exit code, server-generated migration timestamp, CLI version, project ref, and where the apply ran. **None of it is invented.** |
| **Post-apply verification** | hosted maximum reads **`0186`** with **zero pending**; the new column was read and is recorded below. |

### The one thing 0186 adds

```sql
alter table public.studios
  add column if not exists send_intake_reminders boolean not null default true;
```

Executable surface: `begin` · `set local lock_timeout` ·
`alter table … add column if not exists` · `comment on column` · `commit`.
**No `INSERT`, `UPDATE`, `DELETE` or `TRUNCATE` anywhere in the migration** — a
statement about the file, pinned by
`tests/migrations/0186-intake-reminder-24h-2h.test.ts`, not a measured
production row count.

### Verified structural result (read-only, production)

| Property | Verified value |
|---|---|
| `public.studios.send_intake_reminders` | exists |
| Type | `boolean` |
| Nullability | **`NOT NULL`** |
| Default | **`true`** |
| Existing rows | **6 studios — 6 `true`, 0 `null`** |

### The 0098 7d/3d state is preserved, not reinterpreted

`intake_reminder_7d_*` and `intake_reminder_3d_*` — the columns, their partial
indexes, and the two `claim_email_send` / `record_email_result` branches from
`0098` — **remain intact** and are **historical**. The application simply stops
writing them; removing them is a separate, later change.

**`0186` IS NOW FROZEN.** Its bytes are production truth; any correction is a
NEW migration. `0187` is available and **not claimed**.

## Previous state (verified 2026-08-23, post-0185 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0185** (`0185_new_client_waitlist_entries.sql`, applied **2026-08-23**, operator-observed apply window `20:31:19Z` – `20:31:39Z`) |
| **Repo migration max** | **0185** — **hosted == repo.** Nothing pending. Next free number is **0186** (available, **not claimed**). |
| **Total migrations in repo** | **184** (`0001` … `0157`, `0159` … `0185` — **no `0158`**) — derived by `npm run migration:state` |
| **Total applied in production** | **NOT COUNTED, AND NOT CLAIMED.** The post-apply `migration list` was read to confirm the ordered tail `0184 \| 0184`, `0185 \| 0185` and that **zero** migrations remain pending; the history table was **not** row-counted. |
| **`0185` raw checksum (frozen)** | `663a5d826d4c9e610c3bf7ec599dea577772ba521326488add77153f39a14ffc` — derived from the production blob (`git cat-file blob <prod>:supabase/migrations/0185_new_client_waitlist_entries.sql`), not copied from console history |
| **`0184` raw checksum (frozen)** | `aa110edadd459e0f11062e3904ea7ad54a54a75c31d9342b762a533ecc07694c` |
| **`0183` raw checksum (frozen)** | `a7b8926832747319024d7c89213688b68fb363d09e88317e3bba6dbb17c6fbeb` |
| **Dry run** | proposed `0185_new_client_waitlist_entries.sql` **and nothing else**; **DRY-RUN EXIT 0** |
| **Apply exit status** | ✅ **PUSH EXIT CODE 0 EXPLICITLY CAPTURED.** CLI output ended `Finished supabase db push.` |
| **Apply timestamp** | ⚠️ **OPERATOR-OBSERVED CLIENT-SIDE WINDOW**, `2026-08-23T20:31:19Z` – `20:31:39Z`. **No server-generated migration timestamp was captured, and none is invented.** |
| **Applied from** | application production `48f0238900c07bd5d2dfed5c1ebbd832e77fdc50` (PR #629, WAIT-02B Stage A, already merged and deployed) |
| **Project ref** | the production project — confirmed from `supabase/.temp/project-ref` against the ref named in this ledger and in `migration-state.json` before any command ran |
| **Supabase CLI** | pinned `2.102.0` |
| **Where the apply ran** | the **the repository host repository host**, from the operator-authenticated Supabase CLI session. *(This differs from earlier records: that host previously held no production credential. It does now, via an operator CLI login.)* |
| **Post-apply verification** | `migration list --linked` read `0185 \| 0185` with **zero pending**; structural proof taken by read-only `db query --linked`. |

### Application ordering — the reverse of 0183/0184

`0184` was applied while its application code sat in an unmerged PR. `0185` is
the opposite and deliberately so: **the code shipped first and dark.** PR #629
merged to `48f02389`, deployed successfully, and only then was the migration
applied. The capability is therefore live in code and live in schema while
being reachable by nobody.

### Post-apply structural proof (read-only, production)

| Property | Verified value |
|---|---|
| `public.new_client_waitlist_entries` | exists |
| Row count | **0** — no synthetic prospect was inserted, and none is claimed |
| RLS | `relrowsecurity = true`, `relforcerowsecurity = false` |
| Policies | exactly **one**: `new_client_waitlist_entries_owner_select`, `cmd = r`, `using is_studio_owner(studio_id)` |
| Table grants | `authenticated` = **SELECT only**; `postgres` = owner. **`anon` and `service_role` hold nothing** — neither appears in `role_table_grants` |
| `email_normalized` | generated **STORED**, expression `lower(btrim(email))` |
| Foreign keys | `new_client_waitlist_entries_studio_id_fkey`, `new_client_waitlist_entries_removed_by_same_studio_fk` |
| Studio-scoped uniqueness | `CREATE UNIQUE INDEX new_client_waitlist_entries_one_waiting_per_email ON (studio_id, email_normalized) WHERE (status = 'waiting')` |
| Queue index | `(studio_id, status, joined_at, id)` |
| Triggers | `new_client_waitlist_entries_server_timestamps`, `..._set_updated_at`, `..._transition_guard` |
| `join_new_client_waitlist` | exists, `SECURITY DEFINER`, ACL `postgres=X, service_role=X` **only**; deployed body contains the `on conflict (studio_id, email_normalized) where status = …` atomic join and the `already_waiting` code |
| `remove_new_client_waitlist_entry` | exists, `SECURITY DEFINER`, same ACL; deployed body contains `not_a_member` and `not_owner` |
| Write-once removal evidence | deployed `transition_guard` body contains the removal-evidence clause, the `waiting -> removed` transition law, and the frozen-contact clause |

### Dark-state facts at this record

```
CODE            = LIVE
0185            = APPLIED
TABLE / RPCS    = LIVE BUT EMPTY
DURABLE FLAG    = EMPTY
ANY STUDIO      = NOT ENABLED
PILOT          = NOT ENABLED
PUBLIC POLICY   = UNCHANGED
```

`NEW_CLIENT_WAITLIST_DURABLE_STUDIO_SLUGS` was confirmed **absent** from the
Vercel Production environment both immediately before and after the apply, by
read-only inspection of variable NAMES only — no value was read or printed, and
no Vercel configuration was modified. The pilot studio's public booking page still renders
`newClientWaitlistEnabled: true`, i.e. the **WAIT-01** behaviour, unchanged.

**Two separate facts, deliberately not merged into one.**

**MEASURED — zero business-row CREATIONS.** Rows *created* in `clients`,
`appointments`, `sessions` and `client_intake_forms` during the operator-observed
apply window were counted as `0, 0, 0, 0`.

**NOT MEASURED — updates and deletions.** That count says nothing about `UPDATE`
or `DELETE` performed by concurrent production traffic in the same window. Only
creations were counted, so only creations are claimed. An earlier draft of this
record read "no business data was mutated"; that overstated the evidence and is
corrected here.

**SOURCE CONTRACT — 0185 itself performs no DML against those tables during
apply.** This is a statement about the migration file, not about the database's
concurrent traffic: its only `insert` sits inside the body of
`join_new_client_waitlist` (between that function's `$$` delimiters) and
therefore executes when the RPC is invoked, never while the migration is being
applied.

**`0185` IS NOW FROZEN.** Its bytes are production truth; any correction is a
NEW migration.

**Stage B remains separate and blocked**, on the truthful public privacy
disclosure for waitlist prospects, the policy's `lastUpdated` / future
`effectiveDate` and the notice process that policy itself requires, explicit
studio-enablement GO, and human activation smoke. None of that is done, and
nothing here should be read as progress on it.

## Previous state (verified 2026-08-17, post-0184 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0184** (`0184_client_budget_context_least_privilege.sql`, applied **2026-08-17**, operator-observed apply window `12:02:40Z` – `12:03:01Z`) |
| **Repo migration max** | **0184** — **hosted == repo.** Nothing pending. Next free number is **0185** (available, **not claimed**). |
| **Total migrations in repo** | **183** (`0001` … `0157`, `0159` … `0184` — **no `0158`**) — derived by `npm run migration:state` |
| **Total applied in production** | **NOT COUNTED, AND NOT CLAIMED.** The post-apply `migration list` was read to confirm the ordered tail `0182 \| 0182`, `0183 \| 0183`, `0184 \| 0184`; the history table was **not** row-counted. |
| **`0184` raw checksum (frozen)** | `aa110edadd459e0f11062e3904ea7ad54a54a75c31d9342b762a533ecc07694c` |
| **`0183` raw checksum (frozen)** | `a7b8926832747319024d7c89213688b68fb363d09e88317e3bba6dbb17c6fbeb` |
| **Dry run** | proposed `0184_client_budget_context_least_privilege.sql` **and nothing else**; observed `12:00:42Z` – `12:00:46Z`; **DRY-RUN EXIT 0** |
| **Apply exit status** | ✅ **PUSH EXIT CODE 0 EXPLICITLY CAPTURED.** CLI output: `Applying migration 0184_client_budget_context_least_privilege.sql...` / `Finished supabase db push.` |
| **Apply timestamp** | ⚠️ **OPERATOR-OBSERVED CLIENT-SIDE WINDOW**, `2026-08-17T12:02:40Z` – `12:03:01Z`. **No server-generated migration timestamp was captured, and none is invented.** |
| **Applied from** | the authorized #593 head `74e41327b6909ec068619f9743e8099e5dd3c76a` |
| **Application merge** | **NONE YET.** #593 remains **OPEN and UNMERGED**; application production is still `a1047c7a5fdcad58bf033b6ae1cdcc8f7f1b5875`. Production holds the budget schema with **no UI writing to it** — the intended migration-first ordering, not a defect. |
| **Where the apply ran** | the **operator's own credentialed machine** — *not* the repository host, which holds no production credential. |
| **Post-apply verification** | `migration list` read `0184 \| 0184`; remote schema dump exit 0. |

### Final privilege state — the 0183 drift is closed

From the post-apply schema dump:

```
GRANT SELECT,INSERT,UPDATE ON TABLE "public"."client_budget_context" TO "authenticated";

REVOKE ALL ON FUNCTION "public"."client_budget_context_immutable_fields"()  FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."client_budget_context_server_timestamps"() FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."client_budget_context_set_studio_id"()     FROM PUBLIC;
```

| Grantee | Table `client_budget_context` | The three trigger functions |
|---|---|---|
| `PUBLIC` | **nothing** | **nothing** |
| `anon` | **nothing** | **nothing** |
| `authenticated` | `SELECT`, `INSERT`, `UPDATE` — and **no** `REFERENCES`, `TRIGGER` or `MAINTAIN` | **nothing** |
| `service_role` | **nothing** | **nothing** |

`REFERENCES`, `TRIGGER` and `MAINTAIN` are gone. The measured escalation — an
authenticated member could `CREATE TRIGGER` on the table, because that needs
only table `TRIGGER` + function `EXECUTE` and never ownership — is closed.

**Zero business-row mutation** here is a statement about 0184's **executable
contract** (begin · `set local lock_timeout` · one `REVOKE ALL` · one `GRANT` ·
three function `REVOKE ALL PRIVILEGES` · commit, pinned by a positive
statement allowlist), **not** a measured production row count. No row count was
captured and none is claimed.

`public.set_updated_at()` was **deliberately not touched** — a shared helper
since 0015 carrying the same permissive create-time default. That remains an
open repository-wide hardening item, not a 0184 omission.

**Both `0183` and `0184` are now FROZEN.** Any further correction is a NEW
migration.

## Previous state (verified 2026-08-17, post-0183 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0183** (`0183_client_budget_context.sql`, applied **2026-08-17**, operator-observed apply window `01:03:11Z` – `01:04:02Z`) |
| **Repo migration max** | **0184** — **repo > hosted.** `0184_client_budget_context_least_privilege.sql` is **AUTHORED AND TESTED, NOT APPLIED.** Next free number is **0185** (available, not claimed). |
| **Pending** | **`0184`** — awaiting an explicit credentialed apply gate. |
| **Total migrations in repo** | **183** (`0001` … `0157`, `0159` … `0184` — **no `0158`**) — derived by `npm run migration:state` |
| **Total applied in production** | **NOT COUNTED, AND NOT CLAIMED.** The post-apply `migration list` was read to confirm `0183 \| 0183`; the history table was **not** row-counted. |
| **`0183` raw checksum (frozen)** | `a7b8926832747319024d7c89213688b68fb363d09e88317e3bba6dbb17c6fbeb` |
| **`0183` executable checksum (frozen)** | `1a968807444b8b7d8d2c93d7f50bf134e613068bfb84c36b3de76615507f778d` (comment-stripped) |
| **Dry run** | proposed `0183_client_budget_context.sql` **and nothing else**; observed `01:01:11Z` – `01:02:11Z`; **DRY-RUN EXIT 0** |
| **Apply exit status** | ✅ **PUSH EXIT CODE 0 WAS EXPLICITLY CAPTURED** — not inferred from output. This closes the gap the 0182 record had to declare. |
| **Apply timestamp** | ⚠️ **OPERATOR-OBSERVED CLIENT-SIDE WINDOW**, `2026-08-17T01:03:11Z` – `01:04:02Z`. This is when the operator's console started and finished the command. **No server-generated migration timestamp was captured, and none is invented.** |
| **Applied from** | the authorized #593 reviewed head `e43330a0c2cf8b84dac4f8538611febce4f013f1` — **DATABASE FIRST, before any application merge.** #593 remains **OPEN and UNMERGED.** |
| **Application merge** | **NONE YET.** The application code for this feature has not shipped. |
| **Where the apply ran** | the **operator's own credentialed machine** — *not* the repository host. A read-only capability recon of `the repository host` on 2026-08-17 found no project-ref in any of its seven checkouts, no `SUPABASE_ACCESS_TOKEN`, no stored CLI token and no database URL. |
| **Post-apply verification** | `migration list` read `0183 \| 0183`. A full schema dump completed successfully (exit 0) — and it is what surfaced the privilege drift below. |

### 🚨 Known defect in the applied 0183 — repair authored, NOT applied

The post-apply schema dump revealed that 0183 **stated** its privilege contract
as an allowlist ("authenticated gets SELECT/INSERT/UPDATE") but **enforced** it
as a denylist (`revoke delete, truncate`). Supabase's `ALTER DEFAULT PRIVILEGES`
grants the full set at create time, so every unnamed privilege survived.
Production reads:

```
GRANT SELECT,INSERT,REFERENCES,TRIGGER,MAINTAIN,UPDATE
  ON TABLE public.client_budget_context TO authenticated;
```

and the three new trigger functions carry `EXECUTE` to `PUBLIC`, `anon`,
`authenticated` and `service_role`.

`MAINTAIN` is a PostgreSQL 17 privilege that **no by-name revoke list written
for 0183 could have contained** — which is why the repair replaces enumeration
with `REVOKE ALL` followed by an explicit grant-back. This is the same root
cause already recorded for **0129** (`anon` missed) and **0164**
(`service_role` missed).

**Measured exploitability** on a local database migrated to 0183:

| Privilege | Status |
|---|---|
| `TRIGGER` | **EXERCISABLE** — `create trigger … on public.client_budget_context` **succeeds** as `authenticated`. CREATE TRIGGER needs only table `TRIGGER` + function `EXECUTE`, never ownership (ownership is required only to *drop* one). A member could attach an existing trigger function and disrupt writes. |
| `MAINTAIN` | Exercisable (`analyze` runs). No data exposure. |
| `REFERENCES` | Granted but **unreachable** — the referencing table needs `CREATE` on schema `public`, which is denied. |
| Function `EXECUTE` | **Not** exploitable as an RPC: PostgreSQL refuses a `returns trigger` function ("trigger functions can only be called as triggers"). |

**0183 is FROZEN and was not edited.** The repair is
`0184_client_budget_context_least_privilege.sql` — `REVOKE ALL` then grant back
exactly `SELECT`/`INSERT`/`UPDATE`, plus `REVOKE ALL PRIVILEGES ON FUNCTION` for
the three 0183 trigger functions. Revoking that `EXECUTE` does **not** affect
trigger firing (the mechanism does not check `EXECUTE` at fire time), proven by
revoking on a real migrated database and re-running the full behavioural suite.
`public.set_updated_at()` carries the same permissive default and is
**deliberately untouched** — a shared helper since 0015, belonging to its own
change with its own blast radius.

**0184 is NOT APPLIED.** Until it is, production carries the wider grant.

## Previous state (verified 2026-08-16, post-0182 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0182** (`0182_sterile_item_discard_lifecycle.sql`, applied **2026-08-16 — CALENDAR DATE ONLY**, see *Apply timestamp* below) |
| **Repo migration max** | **0182** — **hosted == repo.** Nothing pending. Next free number is **0183** (available, not claimed). |
| **Total migrations in repo** | **181** (`0001` … `0157`, `0159` … `0182` — **no `0158`**) — derived by `npm run migration:state` |
| **Total applied in production** | **NOT COUNTED, AND NOT CLAIMED.** The post-apply `migration list` was read to confirm `0182 \| 0182` and the ordered tail `0176`…`0182`; the history table was **not** row-counted. The 0181 record's measured total was 180, so 181 is the *expected* total — but it is an inference, not an observation, and is labelled as one. |
| **`0182` raw checksum (frozen)** | `07ee23e1254329168e205f42b47c351205ebb306afc0f7d524b69c8d14ecda57` |
| **`0182` executable checksum (frozen)** | `799690db5fba3a4c24d0c100384784344a5b6c14c5d83a4eeec4e9418fba8fba` |
| **Apply exit status** | 🚨 **PUSH EXIT CODE WAS NOT CAPTURED — and none is claimed.** The **dry run** immediately before the apply exited **0**, and that captured `0` belongs to the **dry run only**. No client exit code for the `db push` itself was observed. |
| **Apply timestamp** | ⚠️ **DATE ONLY — 2026-08-16.** No exact apply timestamp was captured, and none is invented. See *Apply timestamp: what is and is not known* below. |
| **Applied from** | the authorized #590 head `c020e1022b585daecdb2ef5ad7784e987c2fbb3d` — **DATABASE FIRST, before any application merge** |
| **Application merge** | `bf1b18a920b5a1d0ddb10910335a865e96aa61bf` (PR #590), normal two-parent merge, parent 1 `0943c31e9b35845b566f7dbae366746a66f650c0` (previous production), parent 2 = the authorized head |
| **Where the apply ran** | the **operator's own credentialed machine** — *not* the repository host, which holds no production credential. Every apply observation below is an **operator-reported console observation**, transcribed verbatim. |

> ✅ **REPOSITORY AND HOSTED MIGRATION TRUTH ARE RECONCILED AT 0182.**
>
> **WHAT 0182 DOES.** `record_keeping_sterile_items` gains one nullable `date_discarded date`
> column: `NULL` = no structured discard recorded, a date = the practitioner asserted the physical
> stock was discarded that day. It mirrors `record_keeping_disinfectants.date_discarded`
> (0085/0096) exactly — same type, same nullability, no default, no CHECK — so the two logbooks
> stay one concept rather than two dialects. Before it, a practitioner who physically threw away an
> expired box of probes could only say so in free-text `notes`, and Hone kept counting the row as
> actionable CURRENT stock: expiry warnings kept firing and the lot kept being offered.
>
> **NOTHING INFERS A DISCARD FROM TEXT.** There is deliberately **no backfill**. Reading the word
> "discarded" out of a sentence would silently reinterpret *"do not discard"* and *"discarded the
> OTHER box"* as compliance assertions — the exact failure the structured column exists to replace.
> Every pre-existing production row therefore arrives as `date_discarded IS NULL`, which is
> precisely "no structured discard recorded", so no existing row changes meaning.
>
> **CURRENT INVENTORY IS NOT HISTORICAL RECORD EXISTENCE.** Discarded stock leaves *current-stock*
> behaviour (expiry warnings, lot suggestion/auto-fill, the usable-now chooser) but stays fully
> readable in the record list, lot traceability, export and search. The migration hides nothing;
> the gating lives in the application, at the current-stock selectors only.

> **APPLY EVIDENCE — EXACTLY WHAT WAS OBSERVED, AND NOTHING MORE.**
>
> | Step | Observation |
> |---|---|
> | Pre-apply `migration list` | `0180 \| 0180`, `0181 \| 0181`, `0182 \| <empty remote>` — present locally, absent remotely |
> | Dry run | proposed **`0182_sterile_item_discard_lifecycle.sql` and nothing else**; **dry-run exit code 0 captured** |
> | Confirmation | CLI prompted *"Do you want to push these migrations to the remote database? `0182_sterile_item_discard_lifecycle.sql`"*; the operator confirmed |
> | Apply output | *"Applying migration 0182_sterile_item_discard_lifecycle.sql…"* then *"Finished supabase db push."* |
> | Push exit code | 🚨 **NOT CAPTURED** |
> | Post-apply `migration list` | `0176 \| 0176`, `0177 \| 0177`, `0178 \| 0178`, `0179 \| 0179`, `0180 \| 0180`, `0181 \| 0181`, **`0182 \| 0182`** — recorded **locally and remotely** |
> | Post-apply schema | production remote schema dump contains `"date_discarded" "date"` on `public.record_keeping_sterile_items` — **nullable, no default** |
>
> Project the production project, pinned Supabase CLI **2.102.0**. The other `date_discarded` in
> that dump is the pre-existing `record_keeping_disinfectants` precedent, not a second new column.
> The production database password was removed from the operator shell after use.

> 🚨 **EVIDENCE LIMITATIONS — READ THESE BEFORE QUOTING ANYTHING ABOVE.**
>
> 1. **NO PUSH EXIT CODE.** Stated once more because it is the single most quotable-out-of-context
>    line here: the `db push` client exit status is **unknown**. The captured `0` is the **dry
>    run's**. This is not the 0181 case (where the push exit code **was** captured, by deliberately
>    backgrounding the command); it is the 0180 situation — unknown, and recorded as unknown.
> 2. **NO ROW-COUNT PROOF.** No pre/post business-row count was captured for any table, so **no
>    zero-row-mutation claim is made from measurement.** What *is* asserted is a claim about the
>    migration **text**, which any reader can re-check against the frozen bytes: 0182's only
>    SCHEMA-AFFECTING statements are one `alter table … add column if not exists date_discarded
>    date` and one `comment on column`. The migration also executes `set local lock_timeout = '5s'`
>    inside the transaction — a session-local guard that touches no object and no row. Those three
>    statements sit inside a single `begin;`/`commit;`, and there is no `UPDATE`, `INSERT`,
>    `DELETE`, backfill, index, constraint, policy, grant, trigger, function or view. That is
>    pinned by
>    `tests/migrations/0182-sterile-item-discard-lifecycle.test.ts`, which also pins the raw
>    checksum above.
> 3. **NO DIRECT SQL VERIFICATION.** `supabase db query --linked` was **unavailable** — the
>    Management API returned **403**. The post-apply proof therefore rests on the **successful
>    remote schema dump** plus the remote `migration list`, not on an ad-hoc query.
> 4. **NO SERVER-SIDE APPLY TIMESTAMP EXISTS**, for 0182 or any other migration:
>    `supabase_migrations.schema_migrations` carries only `(version, statements, name)` and has no
>    timestamp column. No later archaeology can recover one.

> ⚠️ **APPLY TIMESTAMP: WHAT IS AND IS NOT KNOWN.**
>
> `hosted_applied_at` in [`migration-state.json`](./migration-state.json) reads **`2026-08-16`** —
> a **calendar date, not an instant**. For 0177–0181 that field held an *observed client-side apply
> marker* read off the operator console; for 0182 **no clock reading was attached to the report**,
> and the apply ran on a machine this repository has no telemetry from. A parser that renders the
> value as `2026-08-16T00:00:00Z` is reading precision that does not exist, which is why the record
> carries an explicit `hosted_applied_at_precision` field saying so.
>
> **Repository-verifiable bound:** the apply preceded the merge commit
> `bf1b18a920b5a1d0ddb10910335a865e96aa61bf`, committer date **2026-08-16T15:08:27Z** — the rollout
> was migration-first and the post-apply `migration list` was reported before that merge.
>
> **Narrower bound, non-repository source, cited as such:** the operator host's release-session
> record brackets the apply to **after 2026-08-16T14:12:22Z** (the release run stopped at the
> credential boundary with 0182 still unapplied) and **before 2026-08-16T15:07:24Z** (the completed
> apply was reported). That record is **not** a repository artifact and cannot be re-checked from
> this repository, so it is cited here as context and is deliberately **not** promoted into
> `hosted_applied_at` as a precise value.

> **MIGRATION-FIRST WAS FOLLOWED, AND FOR 0182 THE SKEW IS BENIGN IN BOTH DIRECTIONS.** The database
> was applied **first**, before #590 merged. 0182 is purely additive and nullable, so **old app +
> new DB** is safe (the old application simply never reads or writes the new column). The reverse
> skew is also safe: a rollback that dropped the column would return the product to its pre-0182
> behaviour rather than breaking it. The production release was **subsequently verified healthy**.

> **Numbers in this block are the CURRENT hosted truth and move on every apply.** The single
> machine-readable owner is [`migration-state.json`](./migration-state.json); repo-side totals are
> **derived** by `scripts/migration-state.mjs` and must never be hand-maintained here. Sections
> below this one are **frozen historical records** — they state what was true at their own apply and
> are never rewritten when a later migration lands.

> ⚠️ **LEDGER GAP (unchanged, still open).** `0170` and `0171` have no narrative entry in this
> file — their apply records live only in `migration-state.json`'s `hosted_note` history. That gap
> is pre-existing and is **not** back-filled here.

> **The block below is FROZEN.** It is the ledger's former Current state, reproduced
> byte-for-byte from production commit `bf1b18a`; only its heading is reclassified from
> Current to Previous. Its wording, tense and numbers are left exactly as they were written
> when 0181 was the hosted max — including its "next free number is 0182 (available, not
> claimed)" line, which was true then and is history now. Duplication is preferable to editing
> historical evidence.

## Previous state (verified 2026-08-13, post-0181 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0181** (`0181_multi_studio_command_authority.sql`, applied 2026-08-13) |
| **Repo migration max** | **0181** — **hosted == repo.** Nothing pending. Next free number is **0182** (available, not claimed). |
| **Total migrations in repo** | **180** (`0001` … `0157`, `0159` … `0181` — **no `0158`**) — derived by `npm run migration:state` |
| **Total applied in production** | **180**, each applied **exactly once**. Applied count moved 179 → 180. |
| **`0181` raw checksum (frozen)** | `2f5bcbd5854b1201835f6151debffa940e98035e6a4d88865da1d86fb3da195f` |
| **Deployed 5-arg body (frozen)** | md5 `aeb2aaab97ce887739725ddd749dd355`, length `6569` |
| **Deployed 4-arg wrapper body (frozen)** | md5 `82a3c07bd53d48661089bb0454703902`, length `1042` |
| **Apply exit status** | **exit code 0 CAPTURED.** The push was backgrounded specifically so a harness timeout could not obscure it — the exact failure that left the 0180 apply with no client exit code. |
| **Applied from** | the authorized #573 head `634a06a7c9a7d81eb1c78ae4fc6803af263215ac` — **DATABASE FIRST, before any application merge** |
| **Application merge** | `ac9c1c0f77439f201dcd432c188a5e7265b8d289` (PR #573), normal two-parent merge, parent 1 `10426997bea765b02f3e66f1eadfcb849d964adb` |
| **Production deployment** | Vercel `dpl_9H5fTFTBUWBk2RXSGyGdgpYXY6QC`, Ready; hone.care **proven** to route to it by matching live request logs |
| **Production branch governance** | protected throughout — PR required, four stable CI contexts, force push and deletion blocked, linear history not required, `enforce_admins` true; not bypassed |

> ✅ **REPOSITORY AND HOSTED MIGRATION TRUTH ARE RECONCILED AT 0181.**
>
> **THE P1 INCIDENT.** A practitioner with **two active studio memberships** could open
> `/clients/<id>/sessions/new` (HTTP 200) and then get **HTTP 500** on selecting a modality:
> `Failed to start session: Client not found in this studio.` (digest `2140849265`).
> 0167 resolved the acting studio with `where user_id = auth.uid() and active = true limit 1` —
> **no studio input, no predicate, no `ORDER BY`**. The application resolves it correctly through
> `getCurrentPractitionerWithStudio()`, which honours the validated studio selection, so the page
> rendered against the **selected** studio while the command ran against an **arbitrary** one.
> `start_session` was the only session command that had to resolve a studio at all — every other
> command in 0167 anchors to an existing session row — so it was the one place forced to guess.
>
> **THE FIX.** An explicit `p_studio_id` (no `DEFAULT`), **not taken on trust**: an ACTIVE
> practitioner row for `auth.uid()` in that studio is re-proven at the SECURITY DEFINER boundary and
> the practitioner id is derived from that same row. `ORDER BY` was rejected — no ordering rule
> expresses "the studio this human is working in".
>
> **A SECOND DEFECT WAS CLOSED IN THE SAME FILE.** 0167 claimed `FOR UPDATE` closed the
> read-then-insert race. That is **false when the coalesce window is empty** — `for update` locks
> rows, and an empty result set locks nothing — so two overlapping first taps could both insert.
> 0181 takes a transaction-scoped **advisory lock** keyed on (studio, client, practitioner,
> modality), after authority is proven and before the lookup. A read-only census before the apply
> found **0 suspicious pairs across 167 live sessions**: the race was possible but never fired.
>
> **MIGRATION-FIRST WAS MANDATORY AND WAS FOLLOWED.** The four-argument signature is retained as a
> thin delegating wrapper — studio derived from the **client** plus an active membership, no
> arbitrary pick — so OLD APP + NEW DB is safe. The database was applied first and verified, the old
> application was confirmed healthy against the new database, and only then was #573 merged. The
> application also carries a **PGRST202 single-retry floor** for the reverse skew (new app,
> rolled-back DB), which degrades to today's behaviour rather than a total outage.
>
> **LIVE-SCHEMA CENSUS: unsafe unconstrained `auth.uid()` practitioner LIMIT-1 resolvers = 0.**
> `treatment_image_actor` carried the same defect class but was **already fixed by 0178** — verified
> against the live schema, not migration file text.
>
> **ZERO BUSINESS-ROW MUTATION.** No table DDL, no index change, no backfill, no row mutation.
> Post-deploy logs on the new deployment: **zero** `Client not found in this studio`, **zero**
> `start_session_studio_aware_signature_missing`, zero error-level rows.
>
> ✅ **MANUAL PRODUCTION SMOKE: PASS — user-performed.** After this rollout, the previously failing
> multi-studio practitioner account was retested **by hand in production**: client profile →
> Log session → the previously failing modality/session-start path, with **no HTTP or application
> error observed**. This is a **manually reported** result from a real account — not synthetic
> automation and not server-side instrumentation. No session id, client id, precise timestamp or
> server trace is recorded, because none was captured and none is invented.
>
> The two proofs are kept deliberately distinct:
>
> | Evidence | Kind | Result |
> |---|---|---|
> | Live-schema verification + read-only membership/authority proof | automated / structural, measured | production holds exactly 2 users with 2+ active memberships; before 0181 four reachable clients per user failed the arbitrary pick (one user could reach **none** of its four); after 0181 **54/54 and 4/4 pass, 0 still broken** |
> | Previously failing account, real Log-session path | **manual, user-performed** | **PASS — no application error** |
>
> No production session was created *by the rollout itself*; the session created during the manual
> retest was created by the practitioner in the ordinary course of using the product.

## Previous state (verified 2026-08-13, post-0180 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0180** (`0180_card_payment_method_replacement_integrity.sql`, applied 2026-08-13) |
| **Repo migration max** | **0180** — **hosted == repo.** Nothing pending. Next free number is **0181** (available, not claimed). |
| **Total migrations in repo** | **179** (`0001` … `0157`, `0159` … `0180` — **no `0158`**) — derived by `npm run migration:state` |
| **Total applied in production** | **179**, each applied **exactly once**. Applied count moved 178 → 179. |
| **`0180` raw checksum (frozen)** | `d5d8271da38588a89e0727ce7a2a5c417ee8e079ad283acdc1fa55f90727eb8d` |
| **`0180` executable checksum (frozen)** | `160b39a7ad419438df96e240003bf814146e601dfeefc83bd5c1bbff23f5c4ea` |
| **Deployed function body (frozen)** | md5 `9bdcfd4d67a2c6c7538c37a7c5b34fd4`, length `4432` — byte-identical to the reviewed migration's `$$`-delimited body |
| **Applied from** | the reviewed #562 head `d0b4a311825f9a98a61b09726c61678982c46af7` — **DATABASE FIRST, before any application merge** |
| **Application merge** | `acfddf2b7ac0b4e3c548a956f5cce4830ca28584` (PR #562), normal two-parent merge, parent 1 `773dbc7008b5e3683387cdf1e92d04f4682fead1` |
| **Production deployment** | Vercel `5879768147`, built from `acfddf2b7ac0b4e3c548a956f5cce4830ca28584`, success |
| **Production branch governance** | protected throughout — PR required, four stable CI contexts, force push and deletion blocked, linear history not required, `enforce_admins` true; not bypassed |

> ✅ **REPOSITORY AND HOSTED MIGRATION TRUTH ARE RECONCILED AT 0180.**
> **PAY-01 (card-on-file persistence integrity) is PRODUCTION-CLOSED.** Card replacement is now
> ONE database transaction: `public.save_client_card_on_file` re-validates customer and signature
> lineage, takes a same-mode advisory xact lock, and retires the same-mode active card and inserts
> its replacement together — so a failed insert rolls the retirement back and **the previous active
> card survives**. Before 0180 the retire and the insert were two separate PostgREST round trips,
> each its own transaction, which could leave a client with **no active card at all**.
> The command is **SECURITY DEFINER**, `search_path = ''`, and **service_role only** —
> `PUBLIC`, `anon` and `authenticated` are all denied EXECUTE.
> **Zero business-row mutation.** Independent T3 review **P0 0 / P1 0 / P2 0**.

> 🚨 **APPLY EXIT STATUS: THE CLIENT PROCESS EXIT CODE WAS NOT CAPTURED — and none is claimed.**
> The `db push` process was terminated by the operator harness timeout before it returned.
> **Server-side commit was proven independently, without relying on the client**: 0180 is a single
> `begin;`/`commit;` transaction whose only object statements are one `CREATE OR REPLACE FUNCTION`
> and one `COMMENT ON FUNCTION`, so partial application is impossible — it committed whole or
> rolled back whole. Observed after the process ended: hosted max **0180** with `0180` recorded
> **exactly once** and nothing above it; `save_client_card_on_file` present **exactly once** with
> the expected 12-argument signature; the deployed body **byte-identical** to the reviewed
> migration (md5 `9bdcfd4d67a2c6c7538c37a7c5b34fd4`, length `4432`); the migration's **final**
> object statement (the `COMMENT`, 607 chars) present, proving execution reached the end of the
> transaction body; `prosecdef` true; `proconfig` `search_path=""`; EXECUTE granted to
> `service_role` and denied to `PUBLIC`/`anon`/`authenticated`; and zero open transactions, zero
> lock waiters and zero ungranted locks remaining.

> ⚠️ **NO SERVER-SIDE APPLY TIMESTAMP EXISTS.** `supabase_migrations.schema_migrations` carries only
> `(version, statements, name)` — there is **no timestamp column**, for any migration. The
> `hosted_applied_at` recorded in [`migration-state.json`](./migration-state.json) for 0180
> (`2026-08-13T00:00:11Z`) is the **observed client-side apply start marker**, not a database fact,
> and is labelled as such. Earlier records quoting precise apply windows took them from the same
> client-side observation.

> **DB-FIRST WAS MANDATORY AND WAS FOLLOWED.** 0180 is additive, so **old app + new DB is safe**
> while **new app + old DB is not** — the application calls `save_client_card_on_file`
> unconditionally. The database was applied and verified **first**; the old application was then
> confirmed healthy against the new database (`/` 200, `/login` 200, `/dashboard` 307 → `/login`,
> `/portal/login` 200, zero new critical/error ops alerts) **before** PR #562 was merged.

> **Numbers in this block are the CURRENT hosted truth and move on every apply.** The single
> machine-readable owner is [`migration-state.json`](./migration-state.json); repo-side totals are
> **derived** by `scripts/migration-state.mjs` and must never be hand-maintained here. Sections
> below this one are **frozen historical records** — they state what was true at their own apply and
> are never rewritten when a later migration lands.

> ⚠️ **LEDGER GAP (unchanged, still open).** `0170` and `0171` have no narrative entry in this
> file — their apply records live only in `migration-state.json`'s `hosted_note` history. That gap
> is pre-existing and is **not** back-filled here.

> **The block below is FROZEN.** It is the ledger's former Current state, reproduced
> byte-for-byte from production commit `acfddf2`; only its heading is reclassified from
> Current to Previous. Its wording, tense and numbers are left exactly as they were written
> when 0179 was the hosted max. Duplication is preferable to editing historical evidence.

## Previous state (verified 2026-08-12, post-0179 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0179** (`0179_actor_fk_integrity.sql`, applied 2026-08-12T01:40:39Z→01:40:52Z) |
| **Repo migration max** | **0179** — **hosted == repo.** Nothing pending. Next free number is **0180**. |
| **Total migrations in repo** | **178** (`0001` … `0157`, `0159` … `0179` — **no `0158`**) — derived by `npm run migration:state` |
| **Total applied in production** | **178**, each applied **exactly once**. Applied count moved 177 → 178. |
| **`0179` checksum (frozen)** | `ce9993d86f67d4f5d82c908980f44baf11e404b371cc0611862e0c253cef059a` |
| **Applied from** | production merge commit `91b81cd35abfbab6686a5dbe7560124fa56c3fea` (PR #560) — **MERGED before the apply**, normal two-parent merge |
| **Production branch governance** | protected **before** the apply — PR required, four stable CI contexts required, force pushes and deletion blocked, linear history **not** required, `enforce_admins` true |

> ✅ **REPOSITORY AND HOSTED MIGRATION TRUTH ARE RECONCILED AT 0179.**
> **ACTOR FK INTEGRITY is closed.** All **39** genuine actor/author/creator practitioner
> relationships are same-studio composite FKs and **validated** — final catalog **58 composite /
> 9 simple / 0 NOT VALID**. Durable historical actor attribution is **delete-safe**: 35
> relationships are `ON DELETE RESTRICT`, and exactly 4 operational ones deliberately keep
> `SET NULL`. `client_clinical_notes_practitioner_same_studio` moved **CASCADE → RESTRICT**, so
> deleting a practitioner can no longer destroy their append-only clinical notes.
> **Zero business-row mutation.** Independent T3 review **P0 0 / P1 0 / P2 0**.

> **Numbers in this block are the CURRENT hosted truth and move on every apply.** The single
> machine-readable owner is [`migration-state.json`](./migration-state.json); repo-side totals are
> **derived** by `scripts/migration-state.mjs` and must never be hand-maintained here. Sections
> below this one are **frozen historical records** — they state what was true at their own apply and
> are never rewritten when a later migration lands.

> ⚠️ **LEDGER GAP (unchanged, still open).** `0170` and `0171` have no narrative entry in this
> file — their apply records live only in `migration-state.json`'s `hosted_note` history. That gap
> is pre-existing and is **not** back-filled here. Back-fill from their own apply evidence
> as separate work.

> **The block below is FROZEN.** It is the ledger's former Current state, reproduced
> byte-for-byte from production commit `91b81cd`; only its heading is reclassified from
> Current to Previous. Its wording, tense and numbers are left exactly as they were written
> when 0178 was the hosted max — including its own ledger-gap warning. Duplication is
> preferable to editing historical evidence.

## Previous state (verified 2026-08-11, post-0178 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0178** (`0178_practitioner_identity_boundary.sql`, applied 2026-08-11T21:39:05Z→21:39:15Z) |
| **Repo migration max** | **0178** — **hosted == repo.** Nothing pending. Next free number is **0179**. |
| **Total migrations in repo** | **177** (`0001` … `0157`, `0159` … `0178` — **no `0158`**) — derived by `npm run migration:state` |
| **Total applied in production** | **177**, each applied **exactly once**. Applied count moved 176 → 177. |
| **`0178` checksum (frozen)** | `6fc6a85038144933a7091b20b082aba4dcc5987c36c604c1cde52ec01bef234f` |
| **Applied from** | production merge commit `463198e21560f172e45aca32d5043d61ecc540fb` (PR #558) — **MERGED before the apply**, deliberately app-first |
| **Production application source** | `463198e21560f172e45aca32d5043d61ecc540fb` — Vercel Production `dpl_5M2wCnoh9XUzVV3ZugypDuQESLwN`, Ready |

> ✅ **REPOSITORY AND HOSTED MIGRATION TRUTH ARE RECONCILED AT 0178.**
> `public.practitioners` is **SELECT-only for every runtime role** — PUBLIC holds nothing, and anon,
> authenticated and service_role each hold SELECT with INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/
> TRIGGER/**MAINTAIN** all false and **zero effective column-level write authority**. Own preferences
> are governed commands bound to `auth.uid()` with an explicit studio; the treatment-image actor is
> deterministic per resource studio. Final independent T3 review **P0 0 / P1 0 / P2 0**.

> **Numbers in this block are the CURRENT hosted truth and move on every apply.** The single
> machine-readable owner is [`migration-state.json`](./migration-state.json); repo-side totals are
> **derived** by `scripts/migration-state.mjs` and must never be hand-maintained here. Sections
> below this one are **frozen historical records** — they state what was true at their own apply and
> are never rewritten when a later migration lands.

> ⚠️ **LEDGER GAP (unchanged, still open).** `0170` and `0171` have no narrative entry in this
> file — their apply records live only in `migration-state.json`'s `hosted_note` history. That gap
> is pre-existing and is still **not** back-filled here. Back-fill from their own apply evidence
> as separate work.

> **The block below is FROZEN.** It is the ledger's former Current state, reproduced
> byte-for-byte from production commit `2358082`; only its heading is reclassified from
> Current to Previous. Its wording, tense and warnings are left exactly as they were written
> when 0173 was the hosted max — including the ledger-gap warning, which also appears in the
> Current state block above. Duplication is preferable to editing historical evidence.

## Previous state (verified 2026-08-09, post-0173 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0173** (`0173_appointment_repair_commands.sql`, applied 2026-08-09T12:06:37Z→12:06:47Z) |
| **Repo migration max** | **0173** — **hosted == repo.** Next free number is **0174** (reserved for B5). |
| **Total migrations in repo** | **172** (`0001` … `0157`, `0159` … `0173` — **no `0158`**) |
| **Total applied in production** | **172**, each applied **exactly once**. Applied count moved 171 → 172. |
| **`0173` checksum (frozen)** | `04973b15c7b4b5675faa0d4260e29d7e6ccac9fd4a96cd83cbfbea2b90ab97cb` |
| **Applied from** | B4 head `0f2d58eec1e6a667d1c123f539a32f24e74f2362` (PR #534) — **UNMERGED at apply time, deliberately** |
| **Production application source** | `59ffb28f6df48d483b80a8ffcd2286844ec56124` — contains **neither `0173` nor the B4 UI**; unchanged by this apply |

> ⚠️ **DATABASE-FIRST APPLY — DELIBERATE INTERMEDIATE STATE.** `0173` was applied *before* its
> application code shipped, so the B4 UI and server actions will deploy against RPCs that already
> exist rather than the reverse. All six functions are `service_role`-only, and the deployed
> application at `59ffb28f` does not call them, so they are **inert** until #534 merges.
> This ledger entry records the DATABASE truth; #534 remains open and unmerged.

> ⚠️ **LEDGER GAP (unchanged, still open).** `0170` and `0171` have no narrative entry in this
> file — their apply records live only in `migration-state.json`'s `hosted_note` history. That gap
> is pre-existing and is still **not** back-filled here. Back-fill from their own apply evidence
> as separate work.

### 0173 — APPOINTMENT BOUNDARY B4: governed repair commands + L23 closure

**Class: additive command layer + privilege cutover.** Two subjects in one migration, kept in
clearly separated groups: `GROUP 1` shared helpers · `GROUP 2` `revert_appointment_outcome` ·
`GROUP 3` `set_appointment_notes` · `GROUP 4` EXECUTE posture · `GROUP 5` L23 parent-delete
closure. The L23 closure was briefly drafted as a companion `0174` and withdrawn, because the
canonical appointment-DML program reserves `0174` for B5, `0175` for B6, `0176` for B7 and `0177`
for B8.

**Why the repair commands exist.** `0172` revoked direct browser DML on `appointments`, which
closed an operational hatch: after it there was no way to correct a mis-marked outcome, and
appointment notes were immutable through the browser. `0173` supplies the governed replacements.

| Field | Value |
|---|---|
| Migration | `0173_appointment_repair_commands.sql` |
| sha256 (frozen) | `04973b15c7b4b5675faa0d4260e29d7e6ccac9fd4a96cd83cbfbea2b90ab97cb` |
| git blob | `61be257cb75d7944891f0fa70477b67606d88a02` |
| Applied | 2026-08-09T12:06:37Z → 12:06:47Z (~10s) |
| Command | `supabase db push --linked --yes` |
| CLI | `supabase@2.102.0` |
| Project | the production project (production) |
| Applied from | B4 head `0f2d58eec1e6a667d1c123f539a32f24e74f2362` |
| Exit code | **0** |
| Output | THREE benign `NOTICE`s: policies `services_member_select` / `services_member_insert` / `services_member_update` … *does not exist, skipping* — GROUP 5's own re-run-safety `drop policy if exists` preceding each `create policy`. **No error, no 25P01, no 55P03.** |

**Pre-apply gates.** `migration list --linked`: 171 applied, hosted max `0172`, pending **exactly
`0173`**, zero remote-only, no `0174`. `db push --linked --dry-run`: exit 0, exactly one migration.

**Post-apply verification (read-only catalog introspection).**

| Check | Result |
|---|---|
| Hosted max | `0172` → **`0173`** |
| Applied count | 171 → **172**; exactly one `0173` record; nothing pending; no remote-only; no `0174` |
| Six functions | **all present**, exact bare-type signatures, **no overloads** |
| Security posture | all six `SECURITY DEFINER`, owner `postgres`, `search_path=pg_catalog, pg_temp` |
| EXECUTE matrix | `service_role` **YES**; `PUBLIC`, `anon`, `authenticated` **all NO** |
| B3 boundary | **preserved** — on `appointments` and `appointment_audit`, `anon`/`authenticated` retain SELECT and remain false on all seven write/maintenance verbs; `service_role`/`postgres` retain all eight. `0173` reopened nothing. |
| L23 — `services` | `anon`/`authenticated` **DELETE = NO**; `authenticated` retains SELECT/INSERT/UPDATE; `services_member_all` **ABSENT**; `services_member_select`/`_insert`/`_update` **PRESENT** (`TO authenticated`, `is_studio_member(studio_id)`); **no DELETE policy** |
| L23 — `practitioners` | `anon`/`authenticated` **DELETE = NO**; `"practitioners: owners delete"` **ABSENT**; members-read / owners-insert / owners-update **preserved unchanged** |
| Privileged roles | `service_role` and `postgres` retain DELETE on both parents |
| FK semantics | **UNCHANGED** — `appointments_service_same_studio_fk` and `appointments_practitioner_same_studio_fk` still `ON DELETE SET NULL`; every appointment parent FK still `ON UPDATE NO ACTION`. **L23 was closed by removing browser AUTHORITY, not by altering referential actions.** |
| Business data | **UNCHANGED — measured, not asserted.** Probe 6 immediately before (12:05:57Z) and after (12:09:30Z) was identical on every field: appointments **153** (71 confirmed, 31 cancelled, 47 completed, 4 no_show), `appointment_audit` **241**, policy acknowledgements **13**, calendar reservations **128**, and `max(appointments.updated_at)` unchanged at **2026-08-09 10:12:00.700758+00**. |

**No production mutation testing was performed.** None of the six RPCs was invoked against
production, and no `DELETE` was attempted on `services` or `practitioners`. Both postures are
proven by catalog introspection alone — deliberately, because invoking a repair command or
attempting a parent delete would each itself be a production mutation.

**L23 status: CLOSED BY AUTHORITY BOUNDARY.**

## Previous state (verified 2026-08-09, post-0172 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0172** (`0172_revoke_authenticated_appointment_dml.sql`, applied 2026-08-09T02:41:35Z→02:41:45Z) |
| **Repo migration max** | **0172** — **hosted == repo.** Next free number is **0173**. |
| **Total migrations in repo** | **171** (`0001` … `0157`, `0159` … `0172` — **no `0158`**) |
| **Total applied in production** | **171**, each applied **exactly once**. Applied count moved 170 → 171. |
| **`0172` checksum (frozen)** | `b89b0d47a70ea2d4a7574bcc4223081cfe1d527394b3ef8b6d4c82bb090f42f1` |
| **Production source SHA** | `ac3af8490d52928f3a8ecc50c5c5abaac242de45` (merge of PR #532 at reviewed head `4c1193e71aa1427d37d44d02df28bf5b196d9df0`, merged 2026-08-09T02:21:27Z) |
| **Authorized head** | `4c1193e71aa1427d37d44d02df28bf5b196d9df0` (PR #532); exact-head CI `31285133122` SUCCESS; post-merge CI `31290167663` SUCCESS on the **full matrix** (11 lanes, all with real steps); Vercel Production `5814720964` success at the merge SHA |

> ⚠️ **LEDGER GAP — `0170` and `0171` have no narrative entry here.** Both are applied in
> production (`0170` and `0171_public_reschedule_command_v2.sql`, the latter 2026-08-05T10:50:53Z,
> sha256 `f4e8535093721c6fb9c677925a3e4a8f202e3f2ad56b6d6208da608f5d2a62e6`), and their apply
> records live in `migration-state.json`'s `hosted_note` history rather than in this file. This
> ledger's "Current state" block had therefore been stale at `0169` since 2026-08-03. That gap is
> **pre-existing and is deliberately NOT back-filled here** — this reconciliation records only the
> `0172` apply it witnessed, and fabricating two apply narratives after the fact would be worse
> than naming the gap. Back-fill `0170`/`0171` from their own apply evidence as separate work.

### 0172 — APPOINTMENT BOUNDARY B3: direct `anon`/`authenticated` appointment DML revoked

**Class: privilege cutover (destructive).** The P1 closure from the appointment-DML boundary
audit. `public.appointments` and `public.appointment_audit` had never received a `GRANT` or
`REVOKE` in 171 migrations, so both still carried the Supabase default table grants for the two
browser-reachable API roles — a practitioner holding a valid JWT, or an unauthenticated visitor,
could issue INSERT/UPDATE/DELETE straight at PostgREST, outside the reviewed command layer. For
`appointment_audit` the 0010 `FOR INSERT` policy actively permitted a member to **forge audit
rows** for their own studio.

**Zero application change.** PR B1 (#522) froze a compiler-API census proving shipped code
contains **7** direct `appointments` writers, **0** direct `appointment_audit` runtime writers,
and **0** authenticated-client writers among them — all seven are `service_role` PostgREST
updates touching only `postcare_email_*` bookkeeping under a server-resolved `studio_id`.

| Field | Value |
|---|---|
| Migration | `0172_revoke_authenticated_appointment_dml.sql` |
| sha256 (frozen) | `b89b0d47a70ea2d4a7574bcc4223081cfe1d527394b3ef8b6d4c82bb090f42f1` |
| Applied | 2026-08-09T02:41:35Z → 02:41:45Z (~10s) |
| Command | `supabase db push --linked --yes` |
| CLI | `supabase@2.102.0` |
| Project | the production project (production) |
| Production source | `ac3af8490d52928f3a8ecc50c5c5abaac242de45` |
| Exit code | **0** |
| Output | ONE benign `NOTICE`: policy `appointments_member_select` … does not exist, skipping — GROUP 3's own re-run-safety `drop policy if exists` immediately preceding its `create policy`. **No error, no 25P01, no 55P03** — the file's own `begin;`/`commit;` armed correctly. |

**Pre-apply gates.** `migration list --linked`: 170 applied, hosted max `0171`, pending **exactly
`0172`**, zero remote-only, `0158` correctly absent. `db push --linked --dry-run`: exit 0, exactly
one migration listed.

**Post-apply verification (read-only).**

| Check | Result |
|---|---|
| Hosted max | `0171` → **`0172`** |
| Applied count | 170 → **171**; exactly one `0172` row; nothing pending; no remote-only; no `0173` |
| `anon` / `authenticated` on **both** tables | **SELECT retained**; INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, **MAINTAIN** all **false** |
| `service_role` | all eight privileges on both tables — **unchanged** (it is the governed write authority) |
| `postgres` | all eight privileges on both tables — **unchanged** |
| `appointments_member_select` | **PRESENT** — SELECT, `{authenticated}`, predicate `is_studio_member(studio_id)` reused verbatim |
| `appointments_member_all` | **ABSENT** |
| `appointment_audit_member_read` | **PRESENT** (unchanged; its `studio_id` redesign is later work) |
| `appointment_audit_member_insert` | **ABSENT** — the audit-forgery path is closed |
| Business data | **UNCHANGED — measured, not asserted.** Probe 6 immediately before (02:40:29Z) and after (02:43:00Z) was identical on every field: appointments **152** (70 confirmed, 31 cancelled, 47 completed, 4 no_show), `appointment_audit` **240**, policy acknowledgements **13**, calendar reservations **127**, and `max(appointments.updated_at)` unchanged at **2026-08-09 02:16:35.499742+00** — the strongest available proof no row was touched. |

**No production mutation probe was run.** Denial was verified by catalog/privilege introspection
only, deliberately: a write attempt would itself be a production mutation, and `42501` does not
discriminate a privilege denial from an RLS denial.

**What this does NOT close — L23.** A foreign-key referential action runs as the *constraint's*
owner and consults neither the table ACL nor RLS, so deleting a **parent** row still writes
`appointments` for a caller holding no privilege on it: a member deleting a `services` row nulls
`appointments.service_id`, and an owner deleting a `practitioners` row nulls
`appointments.practitioner_id` — silently, with no audit row and no `updated_at` touch. **L23 is
OPEN in production.** Its closure is B4's `0173` GROUP 5, which is **unmerged and unapplied**.


## Previous state (verified 2026-08-03, post-0169 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0169** (`0169_revoke_authenticated_clinical_direct_dml.sql`, applied 2026-08-03T18:25:41Z→18:25:51Z) |
| **Repo migration max** | **0169** — hosted == repo at that time. |
| **Total applied in production** | **168**, each applied exactly once. Applied count moved 167 → 168. |
| **`0169` checksum (frozen)** | `e8fb5aaa28de9a76c2196a22d60bcf8529d004ba164e570a5c1fe0b6ba5b07b6` |
| **Authorized head** | `dc6dd45c34e76ac05f1076cdd826f1325d6ffa3f` (PR #507); PR CI `30840204981` SUCCESS and on-demand full matrix `30840247936` SUCCESS |

### 0169 — L18 FINAL: direct `authenticated` DML revoked on the clinical tables

**Class: privilege cutover (destructive).** This is the migration that closes L18 at the
database layer: it removes the *capability* that `0164`–`0168` made unnecessary by moving
all 25 original direct writers onto 16 narrow commands.

Revokes `INSERT`, `UPDATE`, `DELETE` from `authenticated` on `sessions`, `session_blocks`,
`session_block_areas`, `electrolysis_entries`, `laser_entries` and `treatment_images`.
Six explicit statements; **no `REVOKE ALL`**, **no `GRANT`**, and no schema, policy,
trigger, function, storage or data change.

**Post-apply verification (production, read-only):**

| Check | Result |
|---|---|
| Hosted max | `0168` → **`0169`** |
| Applied count | 167 → **168** |
| `authenticated` write grants across the six tables | **12 → 0** |
| `authenticated` SELECT | **retained on all six** |
| `authenticated` INSERT / UPDATE / DELETE | **false on all six** |
| `authenticated` TRUNCATE | false on all six (unchanged) |
| `service_role` | SELECT+INSERT+UPDATE+DELETE on all six — **unchanged** |
| `anon` | unchanged (SELECT only where it had it; no writes) |
| `PUBLIC` | **0 grants of any kind** — unchanged |
| Row counts | `sessions` 83, `session_blocks` 61, `session_block_areas` 27, `electrolysis_entries` 45, `laser_entries` 2, `treatment_images` 3 — **all unchanged** |
| The 16 commands | **16 present**, **16 `authenticated`-EXECUTE only**, **16 `SECURITY DEFINER` with `search_path=""`** |

⚠️ **Behavioural write-probing was NOT performed in production.** The `db query` classifier
blocks INSERT/UPDATE-bearing SQL. The revocation is verified by **effective
`has_table_privilege`** and by ACL counts, which is a direct measurement of the privilege
itself rather than an inference. Behaviour — that the commands still work with the grants
gone — is proven on a fresh local stack: 126 command cases, a 1254-test DB lane, and a full
browser matrix (`30840247936`) in which the entire E2E suite passes against a chain
including `0169`.

⚠️ **`session_block_areas` was a deliberate NO-OP.** Measured before the apply, it already
had no `authenticated` write grant. It is named in the migration so the posture is explicit
for all six tables in one auditable place.

**L18 is now CLOSED at the database layer.** A studio member's browser JWT can no longer
write any clinical table directly; every write goes through a reviewed command. The PR
carrying the docs and test updates (#507) is still open.

**Reversal**, if ever needed, is a NEW migration re-granting the privileges. `0169` is
frozen.

---

## Previous state (verified 2026-08-03, post-0168 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0168** (`0168_treatment_image_write_commands.sql`, applied 2026-08-03T17:23:06Z→17:23:14Z) |
| **Repo migration max** | **0168** — **hosted == repo.** Next free number is **0169**. |
| **Total migrations in repo** | **167** (`0001` … `0157`, `0159` … `0168` — **no `0158`**) |
| **Total applied in production** | **167**, each applied **exactly once**. Applied count moved 166 → 167. |
| **`0168` checksum (frozen)** | `8408af03df458391e75820c0a78ffa04628965b3cf1ae65af3897f1e390adac9` |
| **Authorized head** | `c8c99caf95890a68eefc6302cfe00e1c39cbe213` (PR #506), CI run `30835292509` SUCCESS |

### 0168 — L18 Phase 4: the `treatment_images` write-command boundary

**Class: additive function/RPC.** Three `authenticated`-only commands
(`create_treatment_image_metadata`, `set_treatment_image_note`,
`archive_treatment_image`) plus one fully-revoked internal helper
(`treatment_image_actor`). **No table, column, constraint, index, policy or
trigger change; no data change; no privilege revoked.** Applied
**migration-first**, ahead of the PR #506 code merge.

**This completes the L18 application-writer programme.** With Phases 1A–4
applied, EVERY L18 table has zero direct runtime writers:
`sessions` 0 · `session_blocks` 0 · `session_block_areas` 0 ·
`electrolysis_entries` 0 · `laser_entries` 0 · `treatment_images` 0.

**Post-apply verification (production, read-only):**

| Check | Result |
|---|---|
| Hosted max | `0167` → **`0168`** |
| Applied count | 166 → **167** |
| `treatment_images` rows | **3 → 3** (2 live, unchanged) |
| `sessions` / `session_blocks` / `electrolysis_entries` | **83 / 61 / 45**, all unchanged |
| Functions present before | **0 of 4** |
| Effective EXECUTE | 3 commands `authenticated` only; `anon` ✗, `service_role` ✗ and **0 PUBLIC grants** on all 4; the helper denied to every client role |
| `SECURITY DEFINER` + `search_path=""` | **4 of 4** |
| Any command can reach storage | **0** |
| Any command issues a hard DELETE | **0** |
| Any command consults `current_user` | **0** |
| Actor derived from `auth.uid()` | confirmed |
| Fixed `treatment-images` bucket validated | confirmed |
| Studio/client/image-bound path validated | confirmed |
| Session/block/client consistency validated | confirmed |
| Note length + archived-row protection | confirmed |
| `deleted_at` / `deleted_by` derived | confirmed |
| `treatment_images` triggers | **3 of 3 intact** |
| Direct `authenticated` INSERT on `treatment_images` | **still granted** — nothing revoked |

⚠️ **Behavioural write-probing was NOT performed.** The `db query` classifier blocks
INSERT/UPDATE-bearing SQL, so these commands are **source- and privilege-verified in
production, never behaviourally exercised there.** Behaviour is proven on a fresh
local stack (28 DB cases) and in the extended browser lane.

⚠️ **Storage and Postgres are still NOT one transaction.** The upload writes a
storage object through the service-role client and then records metadata through
this command. The application's compensating cleanup — remove the object on
metadata failure, CRITICAL alert if that removal also fails — remains load-bearing
and must not be removed on the grounds that the metadata write is now a command.

**L18 REMAINS OPEN.** Direct authenticated table DML is **not** revoked by this
migration. The final L18 revocation is a separate migration, now unblocked because
every application writer is gone.

---

## Previous state (verified 2026-08-03, post-0167 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0167** (`0167_session_write_commands.sql`, applied 2026-08-03T16:04:38Z→16:04:40Z) |
| **Repo migration max** | **0167** — **hosted == repo.** Next free number is **0168**. |
| **Total migrations in repo** | **166** (`0001` … `0157`, `0159` … `0167` — **no `0158`**) |
| **Total applied in production** | **166**, each applied **exactly once**. Applied count moved 165 → 166. |
| **`0167` checksum (frozen)** | `507034dd01987308f976a3097da5fabd902165ea66a699e0b9550d67d5619b2e` |
| **Authorized head** | `aee9dd94fc0835f24bcd0fb45b965fea82bff299` (PR #505), CI run `30828905065` SUCCESS |

### 0167 — L18 Phase 3: the `sessions` write-command boundary

**Class: additive function/RPC.** Eight `authenticated`-only commands
(`start_session`, `set_session_price`, `set_next_session_note`, `set_session_performer`,
`edit_session_started_at`, `soft_delete_session`, `set_session_treatment_plan`,
`set_session_aftercare_explained`) plus two fully-revoked internal helpers. **No table,
column, constraint, index, policy or trigger change; no data change; no privilege
revoked.** Applied **migration-first**, ahead of the PR #505 code merge.

**Post-apply verification (production, read-only):**

| Check | Result |
|---|---|
| Hosted max | `0166` → **`0167`** |
| Applied count | 165 → **166** |
| `sessions` rows | **83 → 83** (unchanged) |
| `session_audit` rows | **12 → 12** (unchanged) |
| `treatment_plans` rows | **10 → 10** (unchanged) |
| `appointments` rows | **124 → 124** (unchanged) |
| Functions present before | **0 of 10** |
| Effective EXECUTE | 8 commands `authenticated` only; `anon` ✗ and `service_role` ✗ on **all 10**; both helpers denied to all three roles |
| `SECURITY DEFINER` + `search_path=""` | **10 of 10** |
| `start_session` closes the duplicate race | `for update` present in deployed `prosrc` |
| `edit_session_started_at` writes its audit row atomically | `insert into public.session_audit` present |
| `soft_delete_session` derives the actor | `deleted_by` + `auth.uid()` present |
| Any command writes `record_status` | **0** |
| Any command accepts `p_studio_id` | **0** |
| `sessions` triggers | **4 of 4 intact** |
| Direct `authenticated` UPDATE on `sessions` | **still granted** — nothing revoked |

⚠️ **Behavioural write-probing was NOT performed.** The `db query` classifier blocks
INSERT/UPDATE-bearing SQL, so these commands are **source- and privilege-verified in
production, never behaviourally exercised there.** Behaviour is proven on a fresh local
stack (34 DB cases) and in the targeted browser lane, not against production data.

**L18 REMAINS OPEN.** `treatment_images` still has **3** direct writers, and direct
authenticated DML on `sessions` is **not** revoked. Revocation is a separate final
migration once treatment_images also reaches zero.

---

## Previous state (verified 2026-08-03, post-0166 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0166** (`0166_session_block_electrolysis_commands.sql`, applied 2026-08-03T12:40:31Z→12:40:42Z) |
| **Repo migration max** | **0166** — **hosted == repo.** Next free number is **0167**. |
| **Total migrations in repo** | **165** (`0001` … `0157`, `0159` … `0166` — **no `0158`**) |
| **Total applied in production** | **165**, each applied **exactly once**. Applied count moved 164 → 165. |
| **`0166` checksum (frozen)** | `8bd0779661819444a083485df4fe69ea9d5ec5a6b976faadcbc9f4b9d9815b43` |
| **Authorized head** | `669cc3646e7f95aaf02af1688bacb8ba467a801d` (PR #503), CI run `30777890502` SUCCESS |

### 0166 — L18 Phase 2: session_blocks + electrolysis_entries command boundary

**Class: additive function/RPC.** Four `authenticated`-only commands
(`create_block_with_entry`, `update_block_with_entry`, `add_electrolysis_pass`,
`soft_delete_session_block`) plus four fully-revoked internal helpers. **No table, column,
constraint, index, policy or trigger change; no data change; no privilege revoked.** The
deployed application kept writing directly and worked unchanged throughout — this apply is
**migration-first**, ahead of the PR #503 code merge.

**Post-apply verification (production, read-only):**

| Check | Result |
|---|---|
| Hosted max | `0165` → **`0166`** |
| Applied count | 164 → **165** |
| `session_blocks` rows | **61 → 61** (unchanged) |
| `electrolysis_entries` rows | **45 → 45** (unchanged) |
| `session_block_areas` rows | **27 → 27** (unchanged) |
| Functions present before | **0 of 8** |
| Effective EXECUTE | 4 commands `authenticated` only; `anon` ✗ and `service_role` ✗ on **all 8**; 4 helpers denied to all three roles |
| `SECURITY DEFINER` + `search_path=""` | **8 of 8** |
| Seven-key allow-list incl. `probe_inventory_item_id` | present in deployed `prosrc` |
| `p_areas` NULL preserves the area set | present in deployed `prosrc` |
| Entry UPDATE omits `probe_type` | confirmed |
| Dead `p_probe_inventory_item_id` parameter | **absent from all signatures** |

⚠️ **Behavioural write-probing was NOT performed.** The `db query` classifier blocks
INSERT/UPDATE-bearing SQL, so the commands are **source- and privilege-verified in production,
never behaviourally exercised there.** Their behaviour is proven on a fresh local stack
(41 DB cases) and in the browser lane, not against production data.

**L18 REMAINS OPEN.** Direct authenticated table DML is not revoked by this migration.
`sessions` (10 direct writers) and `treatment_images` (3) are untouched.

---

## Previous state (verified 2026-08-02, post-0165 apply)

| Field | Value |
|---|---|
| **Hosted (production) migration max** | **0165** (`0165_revoke_service_role_laser_entry_execute.sql`, applied 2026-08-02T20:20:02Z→20:20:06Z) |
| **Repo migration max** | **0165** — **hosted == repo.** Parity restored by the 2026-08-02T20:20Z apply. Next free number is **0166**. |
| **Total migrations in repo** | **164** (`0001` … `0157`, `0159` … `0165` — **no `0158`**) |
| **Total applied in production** | **164**, each applied **exactly once** (0 duplicate versions, no repaired or reverted entry). Every file on disk is applied. |
| **`0158`** | **Deliberately skipped, permanently.** DRAFT PR #481 carries a *different*, superseded migration under that number on a branch retained as audit evidence; two artifacts must never share a number. `0158` will never be applied. |
| **`0160`** | **APPLIED 2026-07-30**, exactly once. Immutable clinical lineage. Its source merge (PR #483) completed on 2026-07-30 (merge `c64366c9ba4130283932bbe21e32bf2ed62c4975`) and deployed successfully. |
| **Immediately preceding `0160`** | `0159` (which is itself immediately preceded by `0157`) |
| **Reconciliation** | `supabase migration list --linked` shows Local and Remote matching at **every** version, including `0162` — there is no longer any pending row. `0159`/`0160` Remote populated 2026-07-30. **`0161` was APPLIED 2026-07-30 and is present in Remote exactly once (sha256 `e2a3e4a770c79799042b542d9f2fcbdc13d2a9f1e30774221c1777ccbae33a46`).** **`0162` was APPLIED 2026-08-02 and is present in Remote exactly once (sha256 `41ccc745536806a417614b92202634811f0ae9e854f584f26badbf6ec01c1088`).** |

**Every migration `0001`–`0157` plus `0159`–`0165` is applied in production.** The recent tail was applied
**migration-first** — the migration applied to production and verified *before* the code
merge — with two deliberate exceptions noted below.

### Apply-order discipline

- **Migration-first (default).** Apply and verify against production, then merge the code.
  Required whenever the new application code reads or writes the new object.
- **Code-first (destructive only).** Used when a migration destructively drops a column the
  deployed code still writes. **0116** is the one code-first apply in the recent tail — it
  dropped the raw `practitioners.calendar_feed_token` after PR #395's hash-only code was
  already live.
- **App-first batch.** The `0134`→`0151` capacity/onboarding window was applied in one push
  *after* the final application commit was live, because every new flag defaulted OFF and the
  code was written to be safe pre-migration.

### Migration classes used in this ledger

- **Migration-first** — applied before its code merged.
- **Code-only PR** — a PR that ships behaviour with *no* migration (the hosted max does not move).
- **Dormant migration** — applied and merged, but nothing in production reads or writes it
  because a flag is off, no worker exists, or no tenant is eligible.

### 0165 — APPLIED 2026-08-02

**`0165_revoke_service_role_laser_entry_execute.sql` — revoke the unintended `service_role`
EXECUTE that `0164` left on `create_laser_entry`.**

| Field | Value |
|---|---|
| **Migration** | `0165_revoke_service_role_laser_entry_execute.sql` |
| **Status** | ✅ **APPLIED 2026-08-02T20:20:02Z → 20:20:06Z** at authorized head `2fe88d6e176b13b3620921280e75182e6cdedae2` (CI run `30764322410`, success at that exact sha). Hosted max `0164`→**`0165`**; applied 163→164; repo == hosted. No error, no notices. |
| **Frozen checksum** | `sha256 b3a150bd1d6478b7eaafe42f0ec599bcae123bacb8bc7106085196f921492193`. **FROZEN — never edit.** |
| **Post-apply verification** | ACL `{postgres=X/postgres,authenticated=X/postgres}` — was `{postgres,authenticated,service_role}`. `service_role` EXECUTE **true → false**; `authenticated` **true**; `anon` **false**; PUBLIC **0 ACL entries**. Function UNCHANGED: `pg_get_functiondef` md5 **`b25acad06fda86adb9a85e334ca0570d`** identical before and after, `prosecdef=true`, `proconfig=search_path=""`, owner `postgres` — REVOKE does not touch the definition. Direct table DML unchanged: `laser_entries` INSERT **true**, `electrolysis_entries` INSERT **true**. ZERO clinical rows changed across the apply (laser 2, electrolysis 44, sessions 82 before and after). |
| **Class** | One `REVOKE` on one exact function signature. **No** function recreation, body change, schema, policy, trigger or data change; **no** table-privilege change; **no** `ALTER DEFAULT PRIVILEGES` change. |
| **Defect** | `0164` intended EXECUTE for `authenticated` only and said so in its header. Supabase's `ALTER DEFAULT PRIVILEGES` grants EXECUTE to `anon`, `authenticated` AND `service_role` at create time; `0164` revoked only `public` and `anon`. Deployed ACL after the apply: `{postgres=X, authenticated=X, service_role=X}`. |
| **Precedent** | Identical class to `0129` (revoked only `from public`, leaving `anon`) which `0130` repaired. `0164` quoted that lesson and reproduced it one role over. |
| **Exposure** | **None found.** `create_laser_entry`'s first statement requires a non-null `auth.uid()`; a `service_role` caller has no JWT so it raises `check_violation` before touching a row. A least-privilege deviation and a false source comment, not a reachable path. |
| **Preserved** | `authenticated` EXECUTE; `anon`/PUBLIC already none; `postgres` ownership; the function body, `prosecdef` and `search_path` (no `create or replace`); all direct table DML. |
| **Prevention** | `tests/security/clinical-rpc-grant-guard.test.ts` now requires every authenticated-only clinical RPC to revoke from `public`, `anon` AND `service_role` explicitly, searching all migrations so a later repair counts. `returns trigger` functions are excluded — they are not directly callable (`0A000`), so EXECUTE on them is inert. |
| **Transaction + locks** | Own `begin; … commit;` with `set local lock_timeout = '5s'`, per the 0159–0164 precedent. |
| **Editable?** | **NO — FROZEN as of the 2026-08-02 apply.** `0159`–`0165` are applied and must never be edited. |
| **Proof** | `tests/migrations/0165-revoke-service-role-laser-entry-execute.test.ts` (19 source-contract cases + the repo migration-max tripwire, moved here from the 0164 test) and `tests/db/entry-create-commands.db.test.ts` (23 cases; asserts the full post-0165 ACL is exactly `{authenticated, postgres}` with `service_role` **false** and `postgres` still owner). |

### 0164 — APPLIED 2026-08-02

**`0164_clean_entry_create_commands.sql` — L18 Phase 1A: a narrow reviewed create command for the
ONE genuinely entry-only writer (`addLaserEntryAction`).**

| Field | Value |
|---|---|
| **Migration** | `0164_clean_entry_create_commands.sql` |
| **Status** | ✅ **APPLIED 2026-08-02T19:39:45Z → 19:39:49Z** at authorized head `eca934b5cc9e1fa8a5149d87f8e04793d6975d12` (CI run `30762245378`, success at that exact sha). Hosted max `0163`→**`0164`**; applied 162→163. No error, no notices, no 25P01/55P03. |
| **Frozen checksum** | `sha256 a1f3aa2754378ee5c171d62fa2a60b5c787801953f4a887b031db4ec439a3826`. **FROZEN — never edit.** |
| **Post-apply verification** | `create_laser_entry` present exactly once; `create_electrolysis_entry` absent (count 0); `prosecdef=true`, `proconfig=search_path=""`; `authenticated` EXECUTE **true**, `anon` **false**, PUBLIC **false** (0 PUBLIC ACL entries); direct DML on `laser_entries` and `electrolysis_entries` both **still true** — additive confirmed; ZERO clinical rows changed (electrolysis 43, laser 2, sessions 81, blocks 59; both id-hashes byte-identical across the apply). |
| ⚠️ **Defect found AFTER the apply** | **`service_role` EXECUTE was `true`, contrary to this migration's own header claim of "deliberately no service_role grant".** Supabase's `ALTER DEFAULT PRIVILEGES` grants EXECUTE to `service_role` at create time and `0164` revoked only from `public` and `anon`. Deployed ACL: `{postgres=X/postgres, authenticated=X/postgres, service_role=X/postgres}`. Same defect class as `0129`→`0130`, one role over. **No exposure found** — the command requires a non-null `auth.uid()`, so a service-role caller raises `check_violation` before touching a row. Repaired by **`0165`** (written, NOT applied). `0164` is frozen and was **not** edited. |
| **Class** | **Purely additive** — ONE SECURITY DEFINER function plus its EXECUTE grants. **No** schema, column, constraint, index, policy, trigger or grant-removal change; **no** data change, backfill or deletion. **Nothing is revoked**, so direct DML keeps working throughout this phase and the deployed application is unaffected by the apply. |
| **Finding** | `L18` — `authenticated` holds direct row DML on five clinical tables. Closing it requires moving every legitimate runtime writer onto narrow commands FIRST, deploying, and only then revoking. This is the first step. |
| **Writer census** | Phase 0 recon verified **25** runtime write sites, **not the 26** the findings register records — the register's figure came from a proximity grep; the corrected count follows each `.from()` statement chain to bracket depth zero. See [l18-command-inventory.md](./l18-command-inventory.md). |
| **What it adds** | `create_laser_entry(...)` — SECURITY DEFINER; `search_path = ''`; requires a non-null `auth.uid()`; resolves `studio_id`/`client_id` from the trusted `sessions` row; requires the caller to be an **ACTIVE practitioner of that same studio** matched by `auth.uid()`; re-checks the asserted client against the session's real client; explicit typed parameters only; no dynamic SQL; no generic JSON patch; returns only the new row id. |
| **Attribution** | The command takes no studio, practitioner or actor parameter, so a caller cannot assert another practitioner or redirect a row to another tenant. |
| **Validation** | Unchanged and un-reimplemented: every clinical value passes through verbatim, so the existing CHECK constraints and the 0119/0159 `guard_finalized_clinical_write` and 0160 `guard_immutable_clinical_lineage` triggers remain the sole authority. |
| **Privileges** | EXECUTE revoked from `PUBLIC` **and** `anon` explicitly (the 0129/0130 lesson), granted to `authenticated` only. **No service-role command** — ordinary practitioner charting must not run through an admin client, and both commands require a non-null `auth.uid()` anyway. `postgres` retains ownership. |
| **Scope — honest** | **LASER-ONLY.** PARTIAL — the clean laser-entry creation path uses a narrow command. Electrolysis entry writers remain direct because each relevant user workflow can depend on `session_blocks` and must move atomically in the combined phase. Direct table grants remain in place. **All three** electrolysis writers are block-coupled and deferred: `createTreatmentAreaWithEntryAction` and `updateTreatmentAreaWithEntryAction` write a block then an entry, and `addElectrolysisEntryAction` can create a default `session_blocks` row through `ensureBlockForSession` before creating the electrolysis entry; the two writes are not atomic today and must move together. ⚠️ **Correction:** an earlier revision of this migration wrongly classified `addElectrolysisEntryAction` as cleanly separable and created a `create_electrolysis_entry` command; both were removed. **`electrolysis_entries` is NOT command-bound. Neither entry table is command-boundary complete. L18 is NOT closed.** |
| **Drift guard** | `tests/security/entry-direct-dml-guard.test.ts` fails CI if a runtime direct writer reappears. Exactly **three** exceptions, pinned to exact file AND function, each labelled `TEMPORARY L18 BLOCK-ENTRY ATOMICITY EXCEPTION` in source; the count is asserted, so a fourth cannot be appended quietly. It also asserts that `laser_entries` has **no** direct writer left and that electrolysis direct DML is **not** claimed closed. It is not a growable allowlist. |
| **Transaction + locks** | Opens its own `begin; … commit;` with `set local lock_timeout = '5s'`, per the 0159–0163 precedent. |
| **Editable?** | **NO — FROZEN as of the 2026-08-02 apply.** `0159`–`0164` are applied and must never be edited. |
| **Proof** | `tests/db/entry-create-commands.db.test.ts` (22 cases on a fresh pinned reset) and `tests/migrations/0164-clean-entry-create-commands.test.ts` (source contract + the repo migration-max tripwire, moved here from the 0163 test), plus `tests/app/sessions/entry-actions-use-commands.test.ts`. |

### 0163 — APPLIED 2026-08-02

**`0163_revoke_authenticated_intake_insert.sql` — remove the `authenticated` INSERT capability on
`client_intake_forms`, closing the residual 0162 could not reach.**

| Field | Value |
|---|---|
| **Migration** | `0163_revoke_authenticated_intake_insert.sql` |
| **Status** | ✅ **APPLIED 2026-08-02T17:37:23Z → 17:37:27Z** from `~/Hone-intake-insert` at authorized head `d04f15ed299304f99a982970910fca95b1bc6950` (CI run `30758514555`, completed/success at that exact sha). Hosted max `0162`→**`0163`**; applied count 161→162; repo == hosted. |
| **Frozen checksum** | `sha256 71bc681aa87740af7696cb602c188acc9bbd9be6d0989dcc1f09000f3d8960d6`. **This file is now FROZEN and must never be edited.** |
| **Apply evidence** | Guard PASS `project-ref = the production project. Pre-apply: hosted max `0162`, `0163` the ONLY pending row, `db push --dry-run` listed only `0163`, all four inconsistency probes **0**, `client_intake_forms` **0** ungranted locks / **0** conflicting transactions / DB **0** active backends. **Privilege-source check (the gate):** INSERT reached both browser roles via a DIRECT ACL entry granted by `postgres` (`anon=arwdDxtm/postgres`, `authenticated=arwdDxtm/postgres` — the `a` bit); **PUBLIC held ZERO INSERT grants** and neither role inherits from any other role (`pg_auth_members` empty for both), so the two REVOKEs remove the ONLY path. Applied with `supabase db push --linked --yes`: four benign `policy … does not exist, skipping` NOTICEs (confirming no legacy broad policy existed), **no error, no 25P01, no 55P03** — the file's own `begin; … commit;` worked. |
| **Post-apply verification** | Hosted max **`0163`**, present exactly once. **Effective privileges via `has_table_privilege` (not merely `information_schema`):** `anon` INSERT **false** · `authenticated` INSERT **false** · `authenticated` SELECT **true** · `authenticated` UPDATE **true** · `service_role` INSERT **true**. Table ACL now `anon=rwdDxtm/postgres, authenticated=rwdDxtm/postgres` — the `a` (INSERT) bit is GONE from both, while `postgres`/`service_role` keep `arwdDxtm`. `pg_policies` holds exactly `client_intake_forms_member_select` (SELECT) and `client_intake_forms_member_update` (UPDATE) — **no INSERT policy, no ALL policy**. 0162 UNCHANGED: trigger `client_intake_forms_terminal_immutability` `tgenabled='O'`, `tgtype=19`, `prosecdef=false`, `proconfig=search_path=""`, function md5 **`9e50a57a0781d5caa045224f2dd05970`** — byte-identical to the 0162 apply. |
| **Zero data change** | 35 rows before and after; status split 9 in_progress / 6 submitted / 20 reviewed unchanged; stable state hash `2e53949e8eb2e1df336ff5a176def3ea` **byte-identical** across the apply; all four inconsistency probes still **0**. |
| **Verification method** | This is a privilege-removal migration, so **no production INSERT probe was performed** and the classifier was not worked around. The production evidence is: effective `has_table_privilege` results, policy inspection, the table ACL bits, the exact applied source, and the green real-DB `db integration` lane of CI run `30758514555`. |
| **Class** | Privilege + policy change only. **No** schema, column, constraint, index, trigger or function change; **no** data change, backfill or deletion. |
| **Finding** | The `client_intake_forms` authenticated INSERT residual. 0162's guard is a BEFORE **UPDATE** trigger, so it never fires on INSERT: a member could skip the guarded transition entirely and INSERT a row already `status='reviewed'` with a NULL `submitted_at` and a forged `reviewed_at`. Two things made it reachable — the `authenticated` INSERT grant, and `client_intake_forms_member_insert`, whose `WITH CHECK` was only a studio-membership test (which studio, never what state). |
| **Caller audit (the gate)** | At baseline `b176f115d40f25ad0efb3fc02aa6bc4db61ebda0`, `client_intake_forms` has exactly **two** runtime INSERT writers and **both are service role**: `lib/intake/queries.ts :: ensureIntakeForClient` and `:: createIntakeRequestForClient`, each via `createAdminClient()`. No upsert, no INSERT-performing RPC, no raw INSERT. **Zero legitimate authenticated INSERT paths**, so the capability is removed outright rather than constrained. |
| **What it does** | Defensively drops any legacy `FOR ALL` policy (a FOR ALL policy would silently re-grant INSERT); drops `client_intake_forms_member_insert`; `REVOKE INSERT … FROM authenticated`; `REVOKE INSERT … FROM anon`. Revoking both the policy and the grant means two independent things must be undone before a browser role can insert again. |
| **`anon`** | Revoked explicitly by role name — the 0129/0130 lesson: `revoke … from public` alone leaves `anon` holding a privilege, because Supabase's `ALTER DEFAULT PRIVILEGES` grants it at create time. Defence in depth; `anon` could not satisfy a membership check today. |
| **Preserved** | `authenticated` **SELECT** and **UPDATE** (both policies untouched, so reading an intake and the 0162-guarded review transition keep working). **service_role / admin INSERT** — the two legitimate writers are unaffected. 0162's trigger and function are **not** touched; 0162 is APPLIED and FROZEN. |
| **Scope — honest** | `client_intake_forms` authenticated INSERT residual closed by 0163; broader direct clinical DML findings remain open. `authenticated` retains direct row DML on `sessions`, `session_blocks`, `electrolysis_entries`, `laser_entries` and `treatment_images`; this migration does not touch them. **Do not describe L18 as closed.** |
| **Transaction + locks** | Opens its own `begin; … commit;` with `set local lock_timeout = '5s'`, following the 0159/0160/0161/0162 precedent (`db push` does not wrap a file in a transaction, so a bare `SET LOCAL` would emit 25P01 and never arm). On lock timeout (55P03) COMMIT is never reached and the previous grants and policies remain in place. |
| **Idempotent** | Every statement is `drop … if exists` or a plain `REVOKE`, so it replays cleanly on a fresh database and on one already at 0163. Verified: a pinned-CLI `db reset --local` applied it with only four benign "policy does not exist, skipping" notices — confirming no legacy broad policy exists at this baseline. |
| **Editable?** | **NO — FROZEN as of the 2026-08-02 apply.** `0159`, `0160`, `0161`, `0162` and now `0163` are applied and must never be edited. |
| **Proof** | `tests/db/intake-insert-boundary.db.test.ts` (14 cases: same-studio in_progress and already-reviewed INSERT denied, cross-studio denied, anon denied, service-role INSERT succeeds, both writer shapes still create rows, SELECT/UPDATE preserved, 0162's transition still enforced, and no INSERT policy or privilege remains) and `tests/migrations/0163-revoke-authenticated-intake-insert.test.ts` (source contract + the repo migration-max tripwire, which moved here from the 0162 test). The former `RESIDUAL: the INSERT path is NOT closed by 0162` cases in `tests/db/intake-review-db-boundary.db.test.ts` are **inverted**. Local: 58/58 focused intake DB cases pass on a fresh pinned-CLI reset. |
| **Post-apply verification** | Carried as a comment at the foot of the migration: no INSERT privilege for `anon`/`authenticated`; only `member_select` (SELECT) and `member_update` (UPDATE) policies remain and none is INSERT or ALL; the 0162 trigger and function md5 unchanged; row count unchanged. |

### 0162 — APPLIED 2026-08-02

**`0162_intake_review_transition_integrity.sql` — an intake may only become `reviewed` from a
genuinely SUBMITTED row, by the caller's own active practitioner in that studio, at a
database-stamped time.**

| Field | Value |
|---|---|
| **Migration** | `0162_intake_review_transition_integrity.sql` |
| **Status** | ✅ **APPLIED 2026-08-02T14:10:32Z → 14:10:36Z** from `~/Hone-0162` at authorized head `dddfae60524fb6e179f35269e5c102abd7d017ba` (tree clean apart from the untracked local-only `supabase/config.toml`). Repo max `0162` = hosted max `0162`; applied count 160 → 161. |
| **Frozen checksum** | `sha256 41ccc745536806a417614b92202634811f0ae9e854f584f26badbf6ec01c1088`. **This file is now FROZEN and must never be edited.** |
| **Apply evidence** | Guard PASS `project-ref = the production project. Pre-apply: hosted max `0161`, 160 applied, `0162` the ONLY row with a blank Remote column, `db push --dry-run` listed only `0162`, all four inconsistency counts **0**, `client_intake_forms` had **0** ungranted locks and the DB **0** active backends. Applied with `supabase db push --linked --yes`. **No SQL error, no NOTICE, no 25P01, no 55P03** — the file's own `begin; … commit;` worked, as with 0159/0160/0161. One benign CLIENT-SIDE warning only: the CLI could not write its local `pgdelta` catalog cache (missing `supabase/.temp/pgdelta/*.crt`); it is a caching step that runs after the migration and has no bearing on the applied SQL. |
| **Post-apply verification** | Hosted max **`0162`**, present exactly once; `0158` still absent (permanently skipped). Trigger `client_intake_forms_terminal_immutability` on `client_intake_forms` → `enforce_intake_terminal_immutability`, `tgenabled='O'`, `tgtype=19` (BEFORE UPDATE FOR EACH ROW), `prosecdef=false` (**SECURITY INVOKER**), `proconfig=search_path=""`. Exactly 2 triggers on the table (the guard + the pre-existing `set_updated_at`), no duplicates. Function replaced: length 2002 → **8291**, md5 `689014c8…` → `9e50a57a…`. **The deployed function body is byte-identical to the reviewed source in this file** — comment-stripped, whitespace-normalized sha256 `5b2826dda11efdf44535ab15ff4fc343f1fc4f80b59ff0ec8898d5343745679a` on both sides, 3003 chars each. All ten guard predicates present, and the section-1 reviewer predicate precedes the `auth.uid() is null` early return (offsets 155 < 4144), so service-role review transitions fail closed. |
| **Zero data change** | `client_intake_forms` 34 rows before and after; state md5 `26c7795adb311d39ae9fd8552f25bb6b` **byte-identical** across the apply; status split unchanged (20 reviewed / 5 submitted / 9 in_progress); all four inconsistency counts still **0**. |
| **⚠️ Verification limit — stated plainly** | **No production behavioural write-probe was performed.** The intended negative control (attempt `in_progress -> reviewed` as `authenticated` inside `begin; … rollback;`) was refused by the environment's auto-mode classifier, which blocks UPDATE-bearing SQL through `supabase db query`. It was **not** worked around. Behavioural proof therefore rests on (a) the exact deployed-source verification above and (b) the green `db integration (local supabase)` lane of CI run `30750450652` at head `dddfae6`, which exercises the full adversarial refusal matrix against a real migrated database. Production refusal is inferred from identical source, not observed. |
| **Class** | Trigger-function replacement. **No** schema, column, constraint, index, policy or grant change; **no** data change, backfill or deletion. |
| **Finding** | `F-CLIN-004`. Migration `0118` nests every review check inside `if old.status in ('submitted','reviewed')`, so an `in_progress` OLD row skipped the block entirely and an authenticated direct PostgREST `PATCH` could drive `in_progress -> reviewed` with `submitted_at` NULL (`UPDATE 1`). |
| **Depends on** | `0118` (whose function body it replaces). Trigger **name** and attachment are unchanged. |
| **Contract added** | For any `new.status = 'reviewed'` where `old.status IS DISTINCT FROM 'reviewed'`: `old.status = 'submitted'`; `old.submitted_at IS NOT NULL`; `new.submitted_at` unchanged; non-null `reviewed_by` that is an **active** practitioner with `user_id = auth.uid()` **and** `studio_id = old.studio_id`; and `reviewed_at` **stamped by the database** via `transaction_timestamp()`. |
| **Hardenings** | **Three**, in body order. **(7)** `reviewed` becomes terminal for end users (0118 blocked only `-> in_progress`, leaving `reviewed -> submitted` open as two-step attribution laundering). **(9)** **Only the CLIENT may submit** — without this rule the contract above is bypassable in TWO statements (forge `status='submitted', submitted_at=now()`, then review it: step one manufactures the evidence step two checks). Found by the adversarial pass and reproduced end-to-end as `authenticated`; safe because `status: "submitted"` is written in exactly ONE place in the repository — the public tokenized route, which runs as service role and is exempt. **(8)** review metadata may not be attached to a non-reviewed row. |
| **Service role** | The 0118 blanket `auth.uid() is null` exemption is **not** preserved for the review transition — a caller audit found `status: "reviewed"` written in exactly one place in the repository, on the authenticated path — so a service-role review **fails closed**. Service-role client submission (`in_progress -> submitted`), inserts and link-metadata writes are untouched and still exempt from the end-user rules. |
| **App compatibility** | The DEPLOYED `markIntakeReviewedAction` (PR #497, merge `b7d85f5`) still succeeds: it selects back only `id, client_id` and never asserts the `reviewed_at` it sent, so the DB stamp is invisible to it. Proven by the "deployed PR #497 application compatibility" cases in the DB suite. |
| **Transaction + locks** | Opens its own `begin; … commit;` with `set local lock_timeout = '5s'`, following the 0159/0160/0161 precedent (`db push` does not wrap a file in a transaction, so a bare `SET LOCAL` would emit 25P01 and never arm). On lock timeout (55P03) COMMIT is never reached and the previous 0118 function and trigger remain in place. |
| **Idempotent** | `CREATE OR REPLACE FUNCTION` + `DROP TRIGGER IF EXISTS` + `CREATE TRIGGER` — replays cleanly on a fresh database. |
| **Editable?** | **NO — FROZEN as of the 2026-08-02 apply.** `0159`, `0160`, `0161` and now `0162` are applied and must never be edited. |
| **Pre-apply requirement** | ✅ Satisfied. The read-only aggregate at the foot of the migration was re-run immediately before the apply and returned **zero** on all four counts for both studios holding intake rows (`My Studio`, `the pilot studio`). The defect was reachable but never exercised. |
| **Proof** | `tests/db/intake-review-db-boundary.db.test.ts` (adversarial matrix + a real two-connection concurrency race) and `tests/migrations/0162-intake-review-transition-integrity.test.ts` (source contract + the repo migration-max tripwire, which moved here from the 0161 test). |

### 0160 — current purpose and status

**`0160_immutable_clinical_lineage.sql` — a treatment record belongs to ONE client and ONE encounter.**

| Field | Value |
|---|---|
| **Migration** | `0160_immutable_clinical_lineage.sql` |
| **Applied to production** | **2026-07-30T17:52:48Z → 17:52:51Z** (~3 s) |
| **SHA-256** | `e56a1ee7efc95e561cd17a0c33750ee4aaaf2a956f425576af39ce4a0e6094d4` |
| **Applied from** | PR #483 head `ba6c62a2ed0c2a294313a0d89d110c0ef8a9028f`, clean worktree; dry run listed **only** 0160 |
| **Transaction** | **Explicit `begin;` / `set local lock_timeout = '5s'` / `commit;` inside the file** |
| **Lock timeout** | **Armed correctly** — unlike 0159, whose `SET LOCAL` never took effect |
| **`25P01`** | **None.** The 0159 `SET LOCAL can only be used in transaction blocks` warning did **not** recur |
| **`55P03`** | **None.** No lock timeout fired; the pre-apply check found a completely quiet database |
| **Errors** | **None** |
| **Notices** | **5**, all benign `DROP TRIGGER IF EXISTS … does not exist, skipping` |
| **Business-data operations** | **ZERO** — no row inserted, updated or deleted; no flag changed; counts and lineage checksums identical across the apply window |
| **Provider operations** | **ZERO** — Stripe, Google, Twilio, Resend all untouched |
| **Installed** | **2 functions** (`guard_immutable_clinical_lineage`, `guard_clearable_clinical_lineage`) and **5 triggers** (`sessions_immutable_lineage`, `session_blocks_immutable_lineage`, `electrolysis_entries_immutable_lineage`, `electrolysis_entries_clearable_lineage`, `laser_entries_immutable_lineage`) |
| **Preserved** | Migration 0093's `treatment_images_enforce_integrity` remains enabled; 0160 added **no** trigger to `treatment_images` |
| **Migration max** | **0159 → 0160**; `0158` remains deliberately absent |

**Why the explicit transaction.** Applying 0159 proved that `supabase db push` does not wrap a
migration file in a transaction: its `SET LOCAL lock_timeout` raised `WARNING (25P01)` and never armed,
leaving that apply non-atomic. 0160 therefore opens its own transaction, which was validated before the
apply on a CI-parity database under a real competing `SHARE ROW EXCLUSIVE` lock — it failed in ~5 s with
`55P03` instead of hanging, and rolled back to **zero** ledger rows, functions, triggers and comments.

> **Neither `0159` nor `0160` may be edited.** Both are applied; their recorded checksums must keep
> describing the files on disk. Behaviour changes require a **new** migration — the next number is
> `0163`, since `0158` is permanently skipped, `0161` is applied, and `0162` is already allocated
> (written but NOT applied).

### 0159 — current purpose and status

**`0159_retire_signed_clinical_records.sql` — retire signed / cryptographically finalized
clinical records, and harden the clinical write surface where nothing exercises it.**

| Field | Value |
|---|---|
| **Migration** | `0159_retire_signed_clinical_records.sql` (595 lines) |
| **Applied to production** | **2026-07-30T13:25:39Z → 13:25:43Z** (~4 s) |
| **SHA-256** | `ea39fc360cc75609a92a3686d677486720e9d234c4b70b81a07913c31fb889f8` |
| **Applied from** | PR #482 head `04c8832f1fe176b9ff136f512e2c1e71b6bc8faf`, clean worktree; dry run listed **only** 0159 |
| **`0158`** | **Intentionally skipped** — see the table above |
| **`0160`** | **Absent / not applied** |
| **Business-data operations** | **ZERO.** No row inserted, updated or deleted; no flag value changed; no snapshot created, regenerated or rehashed; no amendment; no clinical audit event; no session status changed. All counts identical before and after; nothing created in the apply window. |
| **Purpose** | Make the retired capability unreachable at the database layer rather than only in the UI — the flags were browser-reachable through the `studios: owners update` policy plus `EXECUTE` on the retired RPCs. |

**What it enforces.** Both clinical flags pinned `false` by validated CHECK constraints
(`studios_clinical_finalization_retired`, `studios_clinical_corrections_retired`); `EXECUTE`
revoked from `PUBLIC`/`anon`/`authenticated`/`service_role` on all **10** retired functions (the 5
RPCs plus the 5 `_apply_*_correction` appliers) while the owner retains it for the documented
read-only hash re-derivation; a *transition* guard refusing any move into `finalized`/`void`;
`INSERT` refused on all three signed ledgers; the 0120 `hone.correction_session_id` permit
**removed**; and privilege hardening that no code path exercises — every remaining `anon` write
removed from the six clinical tables, `TRUNCATE`/`REFERENCES`/`TRIGGER` removed from `anon` **and**
`authenticated` on all six plus the three ledgers, `session_block_areas` reduced to a SELECT-only
policy, and the 0128 studio-derive trigger widened to `session_block_id, studio_id`.
**It drops nothing** — the 0119/0120 objects and the guards protecting the legacy artifact are kept.

> **Apply anomaly — recorded truthfully.** The migration's `set local lock_timeout = '5s'` emitted
> **`WARNING (25P01): SET LOCAL can only be used in transaction blocks`**, because the CLI did not
> execute the file inside an explicit transaction. **The intended five-second lock timeout did not
> arm, and the apply was therefore NOT atomic.** The migration nonetheless completed successfully
> with no errors (7 benign `drop … if exists` NOTICEs), and **every section was independently
> verified afterward** rather than assumed from all-or-nothing rollback: both CHECK constraints
> present and validated; 10/10 functions with zero runtime `EXECUTE`; all 4 retirement triggers
> present and enabled; the GUC permit and every `current_setting` reference gone from
> `guard_finalized_clinical_write` (definition md5 `af50bdcf…` → `ddc5fa69…`, its 5 triggers intact);
> the legacy snapshot byte-identical (md5 `e3c47f5e133e724a78d3aefc866c35c5`, 1389 bytes, hash
> `34ecc21a…`, still re-deriving byte-identically); `anon` writes 6→0 and `anon`/`authenticated`
> TRUNCATE·REFERENCES·TRIGGER 20→0 while `authenticated` kept every row-DML privilege the deployed
> application uses; `session_block_areas` reduced to one `_member_select` policy with the derive
> trigger widened.
>
> **Do not "fix" the lock-timeout line in `0159` — it is already applied.** A migration file must
> never be rewritten after it has been applied; the checksum above is the historical record.
> **The same `set local lock_timeout` line in `0160` HAS BEEN CORRECTED** (DRAFT PR #483,
> 2026-07-30): that migration now opens its own `begin;` … `commit;` so the timeout genuinely arms
> and the apply is atomic. Proven under real lock contention on a CI-parity database — it failed in
> ~5 s with SQLSTATE 55P03 instead of hanging, and left zero ledger rows, zero functions and zero
> triggers behind. **`0160` was subsequently applied to production on 2026-07-30 — see its own
> section above — and must not be edited either.**

### 0157 — purpose and status

**`0157_whole_session_copy_setup.sql` — whole-session "Copy areas and settings from last
session": atomic, idempotent, source-authoritative batch commit + provenance ledger.**

- **Applied to production 2026-07-27T02:01:29Z**, from the whole-session-copy worktree at
  PR #478 head `1dbca69`. The dry-run showed **only** 0157; the apply was clean with no
  notices, warnings or errors.
- **Applied BEFORE PR #478 merged** (13:12:34Z) — migration-first, so the deployed commit
  path never faced a missing-function window.
- **Additive.** It adds **one provenance table** and **four functions**. There is **no
  backfill** and **no mutation of any existing clinical object** — no existing table, column,
  index, policy or grant was changed.
- **Provenance table** `public.session_copy_operations` — `(target_session_id,
  idempotency_key)` UNIQUE and **three** same-studio composite foreign keys (target session,
  source session, and the committing practitioner). **0 rows in production**:
  no real copy has ever been performed.
- **Verified privilege posture** (`has_table_privilege` / `has_function_privilege`, 2026-07-27):

| Object | anon | authenticated | service_role |
|---|---|---|---|
| `session_copy_operations` (table) | **no privileges at all** | **SELECT only** — no INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER | full |
| `copy_session_setup(...)` — the commit RPC | no EXECUTE | **no EXECUTE** | EXECUTE |
| `whole_session_copy_source_descriptor(uuid, uuid)` | no EXECUTE | EXECUTE | EXECUTE |
| `_whole_session_copy_fingerprint(uuid)` — private helper | no EXECUTE | no EXECUTE | EXECUTE |
| `_whole_session_copy_source_id(uuid, uuid)` — private helper | no EXECUTE | no EXECUTE | EXECUTE |

  All four functions are `SECURITY DEFINER` with `search_path = ""`. The commit RPC is
  **service-role only** — the browser cannot call it. It is invoked solely by the
  authenticated Next.js server action, which passes a **server-derived** practitioner id, and
  the RPC re-verifies active studio membership because service_role bypasses RLS.
- The authenticated `SELECT`-only grant on the ledger is studio-scoped by RLS. Revoking
  TRUNCATE / REFERENCES / TRIGGER matters because **RLS does not protect those** — see
  [../09_DATABASE_AND_RLS.md](../09_DATABASE_AND_RLS.md).
- The RPC body enforces the product contract: reusable setup only (**minutes and outcomes are
  never copied**) and `galvanic_intensity_percent` is written as a **literal `NULL`** at the
  destination, with the source fingerprint excluding it so a forged spec cannot reintroduce it.

### Test tripwire

`tests/scripts/verify-production.test.ts` pins the **derived** expected migration max — it
reads `supabase/migrations/` at run time rather than hardcoding a literal, so the pin moves
automatically when a new migration lands. Per-migration shape tests assert repo contents.

> **Scope of this ledger.** The tail from 0089 is enumerated below with a one-line purpose
> and applied status. Full per-migration narrative for **0001–0088** lives in
> [../09_DATABASE_AND_RLS.md](../09_DATABASE_AND_RLS.md) and the dated per-PR entries in
> [../13_BACKLOG_AND_DECISIONS.md](../13_BACKLOG_AND_DECISIONS.md) /
> [../14_AI_HANDOFF.md](../14_AI_HANDOFF.md).

---

## Recent tail (0089 → 0157)

| # | Filename | Purpose | Applied |
|---|---|---|---|
| 0089 | `0089_imported_treatment_memory.sql` | Imported treatment-memory tables (studio-scoped, RLS, read-model) | ✅ |
| 0090 | token hash-at-rest (cancellation) | Hash appointment/cancellation tokens at rest | ✅ |
| 0091 | drop raw cancellation_token column | Destructive hardening after the 0090 hash cutover | ✅ |
| 0092 | `0092_treatment_images.sql` | Private `treatment-images` bucket + metadata table + studio-scoped RLS | ✅ |
| 0093 | `0093_harden_treatment_image_storage.sql` | Service-role-only storage; path/identity CHECKs + integrity trigger | ✅ (NOT pending) |
| 0094 | `0094_tenant_consistency_constraints.sql` | Composite same-studio FKs (sessions/blocks/intake/imported) | ✅ (NOT pending) |
| 0095 | `0095_charting_numbing_and_probe_lot_confirm.sql` | `session_blocks.numbing_status` + `probe_lot_confirmed` | ✅ |
| 0096 | `0096_disinfectant_discard_due_date.sql` | Record-keeping disinfectant "replace by" date | ✅ |
| 0097 | intake link columns | Intake link last-sent / send-count / expires | ✅ |
| 0098 | intake reminder columns | Intake 7d/3d reminder columns + indexes + RPC branches | ✅ |
| 0099 | `0099_treatment_image_notes.sql` | `treatment_images.practitioner_note` | ✅ |
| 0101 | payment live-capability | Make payment rows live-capable (supervised live session payments are now enabled for approved studios) | ✅ |
| 0103 | mode-scoped payment settings | Per-studio test/live payment settings scoping (live/test isolation is live) | ✅ |
| 0105 | mode-scoped attempt uniqueness | Test + live attempt uniqueness per session; underpins live/test card + attempt isolation | ✅ |
| 0106 | `0106_*studio_marketing_tracking*.sql` | Per-studio marketing tracking settings + booking consent | ✅ |
| 0107 | `0107_studio_tracking_encrypted_token.sql` | Encrypted provider token storage + owner-only RLS | ✅ (NOT pending) |
| **0108** | `0108_electrolysis_observation_chips.sql` | **Treatment observation chips** — structured `observation_chips` on `session_blocks`; per-row backfill from legacy `comments` on edit | ✅ |
| **0109** | `0109_studio_time_format_preference.sql` | **Studio 12h/24h time-format preference** (`studios.time_format_preference`, default `12h`; existing studios → 12h) | ✅ |
| **0110** | `0110_studio_postcare_delivery_mode.sql` | **Postcare delivery mode** (`studios.postcare_delivery_mode` text, default `manual`, CHECK `manual`/`auto_on_complete`) — enables opt-in auto-send; default OFF | ✅ |
| **0111** | `0111_client_portal_access_events.sql` | **Client portal access events** — append-only, studio-scoped, SELECT-only RLS (`is_studio_member`), no INSERT/UPDATE/DELETE policy (service-role writes only), composite same-studio FK, no token/URL/PII columns | ✅ |
| **0112** | `0112_public_booking_horizon_expand.sql` | **Public booking horizon 1–12** — widen `studios.public_booking_horizon_months` CHECK from `(3,4,6)` to `(1..12)`; default 3 unchanged; existing values unchanged | ✅ |
| **0113** | `0113_admin_action_events.sql` | **Admin Action Audit Log** — append-only `admin_action_events` (operator-action events). RLS enabled with **no policies** (service-role reads + writes only; admin authorized at the app layer); **no foreign keys** (audit durability); write grants revoked from `authenticated`/`anon`; **no token/URL/IP/email/clinical/payment columns**; metadata allowlisted + redacted | ✅ |
| **0114** | `0114_entry_soft_delete.sql` | **Audited "Remove/void pass"** — adds `deleted_at`/`deleted_by`/`delete_reason` (+ active partial indexes) to `electrolysis_entries` and `laser_entries`, mirroring the `session_blocks` soft-delete triad (0019). Lets a practitioner remove ONE pass from a multi-pass area without hard-deleting the clinical record. **Additive**; nullable; no backfill; **no RLS change** (the pre-existing entry DELETE policy is left intact but unused — the code PR switches the entry delete actions to soft-delete). Applied **migration-first** (before the code merge). | ✅ |
| **0115** | `0115_entry_hard_delete_hardening.sql` | **Entry hard-delete hardening** — closes the residual hard-delete path an independent audit confirmed: **drops** the `for delete to authenticated` RLS policy on `electrolysis_entries` + `laser_entries` (kept by 0087) and **revokes** `truncate, delete` from `anon, authenticated`, so removals go only through the audited soft-delete UPDATE (0114/#391). **Policy/grant-only**; no schema/data change; **hardens** RLS (does not weaken it); `service_role` unaffected (maintenance path preserved). Applied **migration-first**. | ✅ |
| **0116** | `0116_drop_calendar_feed_raw_token.sql` | **Calendar-feed credential hash-only at rest** — **drops** the raw `practitioners.calendar_feed_token` column + its partial unique index (kept `calendar_feed_token_hash` from 0079, which the feed route authenticates by). Removes the only same-studio-member-readable feed credential; raw token now surfaced only once at generate/rotate. Existing subscriptions keep working (hash lookup); no reconnect. **Drop-only**; no other schema/data/RLS change. Applied **code-first** (2026-07-10, after PR #395's hash-only code deployed — destructive drop of a written column). | ✅ |
| **0117** | `0117_session_audit_cross_tenant_insert_hardening.sql` | **session_audit cross-tenant INSERT hardening** — tightens the `session_audit_studio_member_insert` policy so a new audit row's `session_id` must belong to a studio the caller is an active member of (mirrors the SELECT scoping), in addition to the existing actor binding. Closes a confirmed cross-tenant integrity-write (Studio A could attach a fabricated audit event to a Studio B session). **Policy-only** (INSERT policy replaced, stricter); no SELECT/UPDATE/DELETE/grant/schema/data change; **hardens** RLS. A read-only audit found **0** cross-studio-mismatched historical rows. No code change needed (the sole app writer already complied). Applied **migration-first**. | ✅ |
| **0118** | `0118_intake_terminal_immutability.sql` | **Intake terminal-state immutability** — adds a `BEFORE UPDATE` trigger on `client_intake_forms` so that, for authenticated end-users (service-role exempt), once `status ∈ (submitted, reviewed)` the answers (`responses`) and `submitted_at` are immutable, status cannot regress to `in_progress`, and `reviewed_by` must be the caller's own active practitioner (review attribution immutable once reviewed). Closes a same-tenant clinical-record integrity defect (a member could directly PATCH a submitted/reviewed intake). **Trigger-only**; no schema/policy/grant/data change; no RLS weakening. Draft editing, review, and reissue-based corrections (a NEW intake row) are unaffected — the multi-row model already preserves originals. No code change needed. Applied **migration-first**. | ✅ |
| **0119** | `0119_clinical_record_finalization_phase1.sql` | **Clinical Record — Phase 1: finalization boundary.** Additive `sessions` lifecycle (`record_status` draft/finalized/void, `finalized_at/by`, `record_version`, `current_snapshot_id`) + provenance (`record_origin` native/legacy, `legacy_classification`); a studio-scoped `clinical_finalization_enabled` flag (**default OFF**); an immutable **append-only** `clinical_record_snapshots` artifact (RESTRICT/NO-ACTION FKs — **never cascade-deletes**; UPDATE/DELETE blocked for *all* roles); a deterministic **UTC-canonical** snapshot builder (excludes soft-deleted children, image bytes, and operational `price_paid_cents`; captures practitioner display-name evidence); DB **write-guards** freezing the finalized aggregate — sessions clinical/attribution/soft-delete/lifecycle, child `session_blocks`/`electrolysis_entries`/`laser_entries` INSERT+UPDATE+DELETE, and `treatment_images` INSERT/UPDATE/reassign/soft-delete/hard-delete — with **NO service-role / `auth.uid()` / GUC bypass**; a `practitioners` BEFORE DELETE trigger retaining finalized attribution (deactivation still allowed); and a trusted native-only, flag-enforced, min-charting, compare-and-set, idempotent `finalize_session` RPC (session/snapshot version = 1, no increment). **Purely additive + inert** (every existing/new row is `draft`; guards fire only after an explicit, flag-gated finalize), so **migration-first is safe** (no break window). Legacy: all pre-existing rows → `record_origin='legacy'` via metadata-only default (no physical rewrite); `legacy_classification` deferred to a manual review queue (the historical data has no reliable completion signal). **Scope note (honest):** finalized treatment-image *metadata + attachment relationships* are locked; full content-addressed object immutability is a later photo-integrity phase. No treatment-memory read change; no Stripe/payment/email/SMS/booking change; `price_paid_cents`/`appointment_id`/`treatment_plan_id` stay operational/mutable. **✅ APPLIED to hosted 2026-07-10 (migration-first, additive/inert)** — remote max now 0119; read-only verify confirmed all 59 legacy sessions unchanged (`record_origin='legacy'`, `record_status='draft'`, classification/finalized/snapshot NULL), 0 snapshots, `clinical_finalization_enabled=false` for all studios, all guards/triggers enabled, RESTRICT FKs, Stripe gates 15 PASS, 0 unresolved ops alerts. **PR #399 code MERGED + deployed** (merge `d84180f`, 2026-07-10); flag remains OFF for all studios (production-exercised once on Sam's controlled studio, then disabled — the finalized record stayed locked). | ✅ applied + merged |
| **0120** | `0120_clinical_record_corrections_amendments_phase2.sql` | **Clinical Record — Phase 2: corrections & amendments.** Adds two attributable ways to evolve a FINALIZED record without changing/deleting the original: **amendments** (append-only additions — late note / clarification / late photo — recorded in a new append-only `clinical_record_amendments` table; NEVER overwrite a recorded value; no version/normalized change) and **corrections** (fix a wrong value → new immutable snapshot **version N+1**, `record_version`+1 once, supersede the prior version, preserve all priors). Adds snapshot **lineage** columns (`version_type` original/correction, `supersedes_snapshot_id` RESTRICT, `correction_reason`, `corrected_by` RESTRICT, `corrected_by_display_name`, `corrected_at`) + a lineage CHECK; a dedicated append-only **`clinical_audit_events`** table (PHI-safe — ids + version numbers + reason only); a separate studio flag **`clinical_corrections_enabled`** (**default OFF**). The correction path introduces the codebase's FIRST narrow bypass: a **transaction-local, session-scoped GUC `hone.correction_session_id`** the guard permits ONLY when it equals the exact row's `session_id`, set only inside the SECURITY DEFINER `correct_finalized_session` / `amend_finalized_session_with_image` RPCs (structurally unreachable from PostgREST — a client cannot compose a `SET` + frozen-row write in one transaction; row-scoped; auto-discarded at COMMIT/ROLLBACK). Corrections apply through **typed, allow-listed per-entity appliers** (no arbitrary columns; no studio/client/lifecycle reassignment); rebuild + re-hash + re-validate min-charting on the persisted snapshot; are atomic (FOR UPDATE, compare-and-set, one-winner concurrency, no partial commit). `session_audit` left as-is; treatment-memory reads UNCHANGED; no Stripe/payment/email/SMS/booking change. **Purely additive + inert** (gated by the new flag, default OFF; guards only permit the trusted RPCs), so **migration-first is safe**. Legacy rows remain ineligible. **✅ APPLIED to hosted 2026-07-11 (migration-first, additive/inert)** — remote max now 0120; read-only post-apply verify confirmed: existing snapshot count unchanged (1, the synthetic v1, correctly labeled `version_type='original'`), synthetic record still version 1/finalized/unchanged, 59 legacy sessions unchanged, **0 corrections / 0 amendments / 0 audit events created**, `clinical_corrections_enabled=false` for all studios (and `clinical_finalization_enabled` unchanged), lineage columns + CHECK present, both new tables RLS-on + SELECT-only + append-only + RESTRICT FKs (no cascade), guard permit session-scoped with **no** service-role/`auth.uid()`/role bypass, 3 RPCs SECURITY DEFINER + authenticated-only (appliers revoked), Stripe 15 PASS, 0 ops alerts, verifier `Remote migration max = 0120` PASS. **PR #400 code MERGED + deployed** (merge `6de3b5d`, 2026-07-11); `clinical_corrections_enabled` OFF for all studios — the corrections/amendments **customer workflow is PARKED** and no production correction/amendment has been created. | ✅ applied + merged (dormant) |
| **0121** | `0121_google_calendar_connection_foundation.sql` | **Google Calendar — Phase A (connection & OAuth foundation).** Four studio flags (`google_calendar_connection_enabled` + outbound/inbound/two-way), **all default OFF**; `calendar_connections` (per-practitioner non-secret metadata + sync/health state; member-SELECT RLS; service-role writes; one-per-practitioner + ≤1 studio-calendar-owner-per-studio; same-studio composite FKs); `calendar_connection_secrets` (the ONLY place the encrypted refresh token lives — RLS on + **no** browser policy + explicit REVOKE, so a same-studio peer cannot read another practitioner's credential; `encryption_key_version`; access token never persisted). Additive + **dormant** (nothing reads/writes until the flag is ON + code ships). Applied **migration-first** 2026-07-11. **PR #404 MERGED + deployed** (merge `1bfdf7b`). Subsequently production-exercised on Sam's controlled studio (1 connection created, least-privilege Phase-A scopes, no event scope); all sync flags OFF; the pilot studio not connected. | ✅ applied + merged (dormant) |
| **0122** | `0122_google_oauth_state.sql` | **Google Calendar — Phase A (OAuth state).** `google_oauth_states` single-use OAuth binding: state stored **hash-only**, session nonce **hash-only** (raw nonce is an httpOnly cookie), PKCE verifier **encrypted**, 10-min TTL, `consumed_at` CAS (single-use), same-studio composite FK; **default-deny** (RLS + REVOKE, service-role only). Additive + **dormant**. Applied **migration-first** 2026-07-11 (alongside 0121). **PR #404 MERGED + deployed** (merge `1bfdf7b`). Post-exercise: exactly one state consumed on Sam's studio, none reusable. | ✅ applied + merged (dormant) |
| **0123** | `0123_soft_delete_session_area.sql` | **the pilot studio P1-B — remove an incorrectly-recorded treatment area.** An atomic aggregate soft-delete `SECURITY DEFINER` RPC `soft_delete_session_area(p_session_id, p_block_id, p_reason)` that, in **one transaction**, soft-deletes the block + its block-scoped electrolysis passes + block-scoped `treatment_images` and writes a `session_audit` `area_removed` event; **NO hard delete** (existing per-row soft-delete RLS untouched). `search_path` pinned (`pg_catalog, pg_temp`); EXECUTE **authenticated-only** (anon/public revoked); studio derived from the row via `is_studio_member` + active practitioner from `auth.uid()`; **rejects finalized/void**; requires a ≥10-char reason. Additive (one function). Applied **migration-first** 2026-07-11. **PR #406 MERGED + deployed** (merge `306a473`). The RPC was **NOT** called against real data (0 `area_removed` events) — production data unchanged. | ✅ applied + merged |
| **0124** | `0124_google_calendar_outbound_sync_foundation.sql` | **Google Calendar — Phase B1: dormant outbound-sync schema & queue foundation.** Adds `calendar_event_links` (polymorphic Hone-entity → Google-event mapping; **no** FK to appointments/blocks; same-studio composite FK to `calendar_connections(id, studio_id)` **ON DELETE RESTRICT**; active-entity + active-google-event partial uniques; member-SELECT + **no** browser writes) and `calendar_sync_outbox` (durable at-least-once queue; **four-state** `status` pending/processing/done/dead; deterministic idempotency key under a FULL unique index; `priority` 0..1000; bidirectional claim-metadata CHECK; entity CHECK; **default-deny** — RLS on + REVOKE ALL from browser roles + no policy + service-role only), plus two `SECURITY DEFINER`, service-role-only RPCs `claim_calendar_sync_op` (`FOR UPDATE SKIP LOCKED`, batch 1..25, fixed 5-min lease, stale-at-max → dead reaper) and `record_calendar_sync_result` (token/terminal-state validation, backoff bounded 5..21600s, exhaustion → dead, 500-char error cap). **Additive + DORMANT at the time of apply:** no enqueue path, no drain worker, no trigger enqueues, no outbound-sync UI, no Google API call, no event scope requested; `calendar_event_links` + `calendar_sync_outbox` were empty (0 rows) **at the 2026-07-12 apply — each has held ONE row since the single controlled `event.create` validation of 2026-07-18**; all Google sync flags OFF; the pilot studio not connected. Applied **migration-first** 2026-07-12 (dry-run showed ONLY 0124; post-apply read-only verify confirmed unchanged data + flags, empty tables, RPC service-role-only EXECUTE, 0 triggers on the new tables). **PR #407 MERGED + deployed** (merge `bcccce4`; Vercel prod deploy `wPWQYZgee9QjgFS6QLGEngGrM6Jx` success). **Exercised ONCE under control on 2026-07-18** — the single `event.create` that produced the one row now held in each of `calendar_sync_outbox` and `calendar_event_links`; dormant before and after. | ✅ applied + merged (dormant) |
| **0125** | `0125_google_calendar_outbound_enqueue_activation_boundary.sql` | **Google Calendar — Phase B2.3-a: intent-gated enqueue + claim boundary.** Adds the durable-**intent** enqueue path over the 0124 outbox — the DB trigger records outbound intent only while the INTENT gate holds (studio outbound flag + owner connection + `write_calendar_id`), plus the repair primitives (`repair_bump`, `repair_enqueue_orphan_link_delete`) and the `calendar_sync_queue_health` view the later reconciliation sweep orchestrates. Claim-time HEALTH gate distinct from the enqueue-time INTENT gate; global worker control **default OFF**. **Additive + DORMANT today** (worker flag off; no intent-eligible studio at present). Applied **migration-first** 2026-07-13. **PR #412 MERGED + deployed.** **Exercised ONCE under control on 2026-07-18** — this enqueue path produced the single `calendar_sync_outbox` row (`op_type='event.create'`, `status='done'`). | ✅ applied + merged (dormant) |
| **0126** | `0126_client_clinical_notes.sql` | **the pilot studio — dedicated consultation + skin/hair analysis clinical notes.** Append-only `client_clinical_notes` (studio-scoped, author-attributed). Applied **migration-first** 2026-07-13. **PR (the pilot studio clinical notes) MERGED + DEPLOYED LIVE for all studios (no flag).** | ✅ applied + merged (live) |
| **0127** | `0127_fix_client_clinical_notes_author_insert_policy.sql` | **the pilot studio clinical notes — RLS defense-in-depth fix.** Tightens the `client_clinical_notes` author INSERT policy (author must be the caller's own active practitioner). Policy-only hardening; no schema/data change. Applied **migration-first** 2026-07-13. **MERGED + deployed.** | ✅ applied + merged (live) |
| **0128** | `0128_session_block_areas.sql` | **the pilot studio — multi-area per block.** Session-block treatment-area model enabling multiple recorded areas per block. Applied **migration-first**. **MERGED + deployed.** | ✅ applied + merged |
| **0129** | `0129_atomic_session_block_area_writes.sql` | **the pilot studio — atomic session-block area writes (laterality).** Makes multi-area + laterality writes atomic (one-transaction, no partial commit). Applied **migration-first**. **MERGED + deployed.** | ✅ applied + merged |
| **0130** | `0130_revoke_anon_calendar_charting_rpc_execute.sql` | **Hardening — revoke the residual `anon` EXECUTE on the TWO 0129 multi-area charting RPCs** (`create_session_block_with_areas`, `update_session_block_with_areas`). Grant-only tightening; no schema/data change; hardens (does not weaken). Needed because Supabase `ALTER DEFAULT PRIVILEGES` grants `anon` EXECUTE at create time, so 0129's `revoke … from public` alone was not sufficient — **always revoke from `anon` explicitly**. Applied **migration-first**. **MERGED + deployed.** | ✅ applied + merged |
| **0131** | `0131_google_calendar_dual_destination.sql` | **Google Calendar — Phase B2.4: dual-destination + destination-derived scope.** Replaces the broad `calendar.events` model with a destination contract — **dedicated** (`calendar.app.created`, an app-created "Hone Appointments" calendar) vs **existing-owned** (`calendar.events.owned`) — with NULL-safe CHECKs on the connection destination columns. **Additive + DORMANT.** Applied **migration-first** 2026-07-14. **PR #424 MERGED + deployed** (merge `8a25df6`; Vercel prod deploy `h9b58cLZtJ4w3MMrY5WU959w5tDB` success). **Production-exercised once on Sam's controlled studio:** one "Hone Appointments" destination calendar created 2026-07-14 (grants app.created=1 / events.owned=0 / broad=0), **empty at that time**; **one real event was subsequently created into it on 2026-07-18** during the single controlled outbound validation. All sync flags OFF; the pilot studio not connected. | ✅ applied + merged (dormant) |
| **0132** | `0132_google_calendar_event_link_transitions.sql` | **Google Calendar — Phase B2.3-c1: event-link transitions.** One transactional service-role-only `calendar_event_link_transition` RPC + placeholder-aware `enqueue_calendar_outbound` refresh. **Additive + DORMANT.** Applied **migration-first** 2026-07-16. PR #428 **MERGED** 2026-07-16T14:51:32Z (merge `013a741`). Full apply narrative in [../14_AI_HANDOFF.md](../14_AI_HANDOFF.md). | ✅ applied + merged (dormant) |
| **0133** | `0133_practitioner_move_appointment.sql` | **Practitioner Move appointment — atomic same-record move.** One SECURITY DEFINER RPC `practitioner_move_appointment` (hardened `search_path`, `service_role`-only EXECUTE, active-practitioner check, `FOR UPDATE` lock, `confirmed + future` gate, **optimistic concurrency** on expected `starts_at`/`ends_at`, duration preserved, one-row `UPDATE`, `moved` audit event; does **not** catch `23P01` so a booking conflict rolls the move back). **Additive** — one function, no column/data change, no trigger/Google/Stripe touch. | ✅ applied + merged |
| **0134** | `0134_practitioner_capacity_foundation.sql` | **Practitioner-capacity foundation (PR A).** The additive, **default-OFF** collision/resource-key model that lets a studio run several practitioners in parallel without double-booking a practitioner or a studio-wide resource. Changes **no** booking/assignment behaviour by itself. | ✅ applied + merged (dormant at the pilot studio) |
| **0135** | `0135_practitioner_availability.sql` | **Per-practitioner availability (PR B).** Adds an optional `practitioner_id` dimension to `studio_availability_default` (weekly) and `studio_availability_overrides` (date-specific). `practitioner_id IS NULL` remains the studio-wide fallback — today's behaviour, unchanged. Additive + default-neutral. | ✅ applied + merged |
| **0136** | `0136_practitioner_capacity_booking_flag.sql` | **Separate structural capacity from the booking kill-switch.** 0134 conflated the structural model with booking acceptance; once a studio has legitimate parallel appointments, flipping capacity OFF cannot roll back cleanly. Adds `practitioner_capacity_booking_enabled` as the independent public-booking switch. **FALSE on every studio.** | ✅ applied + merged (**held OFF everywhere**) |
| **0137** | `0137_scoped_blocks_and_breaks.sql` | **Practitioner-scoped timed blocks + recurring breaks.** Optional practitioner scope on one-off timed blocks and recurring break rules/occurrences; full-day blockouts stay studio-wide. Adds the scope-aware reservation synchronizer. | ✅ applied + merged |
| **0138** | `0138_scoped_sources_lock_and_dormancy.sql` | **Scoped-source lock coverage + lock-then-read.** Corrects five engine defects in 0137: DELETE and blockouts bypassed the capacity advisory lock; fixes the canonical lock order (studios row → advisory) across all four source tables. Hardening. | ✅ applied + merged |
| **0139** | `0139_scoped_conflict_lookup_and_rule_guard.sql` | **Recurring-rule guard + scoped conflict lookup.** Closes the bypass where toggling a rule from inactive→active with an unchanged inactive practitioner skipped validation. Hardening. | ✅ applied + merged |
| **0140** | `0140_studio_onboarding.sql` | **First-time studio onboarding (owner onboarding v2).** Additive, **default-OFF** foundation for a guided, resumable first-run experience: welcome email, dashboard wizard, setup-progress card, admin-visible invite/onboarding status. | ✅ applied + merged (enabled on the controlled test studio only) |
| **0141** | `0141_onboarding_invitation_reconciliation.sql` | **Invitation reconciliation + one authoritative consent.** Provisioning and legal acceptance for invited users (new *and* existing Auth accounts) move to sign-in time with exactly one authoritative acceptance event. `handle_new_user()` becomes a NO-OP: **nothing fabricates consent, and nothing activates a membership merely because an Auth user was created.** | ✅ applied + merged |
| **0142** | `0142_internal_booking_command.sql` | **Canonical atomic INTERNAL booking command.** Replaces the direct `appointments` INSERT (which self-assigned the caller, took no capacity lock, ignored the booking flag, and had a TOCTOU window) with one reviewed SECURITY DEFINER transaction. Authorization is **parameter-based** — the server action resolves actor + studio server-side; nothing is trusted from the browser. Superseded by the 0146 v2 command and wrapped by 0147. | ✅ applied + merged |
| **0143** | `0143_move_or_reassign_appointment.sql` | **Atomic MOVE + REASSIGNMENT command.** One same-record transaction that can change an appointment's time, its practitioner, or both, preserving the id and every relationship. Supersedes the time-only 0133 for the internal move surface. | ✅ applied + merged |
| **0144** | `0144_move_target_integrity_and_legacy_wrapper.sql` | **Move final-target integrity + 0133 legacy wrapper.** 0143 validated the target only on a reassignment, so a time-only move could commit a new interval while retaining a now-inactive or ineligible practitioner. Now the **resulting** practitioner is validated on every capacity-ON move. | ✅ applied + merged |
| **0145** | `0145_move_preserve_target_race_fix.sql` | **Remove the time-only move stale-target race.** Both the 0133 wrapper and the move action read the current practitioner *before* the locks were taken, so a concurrent reassignment could silently revert the appointment to a stale practitioner. A NULL target now means "preserve the CURRENT practitioner", resolved under lock. | ✅ applied + merged |
| **0146** | `0146_authoritative_duration_and_availability_validator.sql` | **Authoritative in-DB duration + one shared availability validator.** 0142 trusted a caller-supplied duration — a forged POST could book any length. The v2 command derives duration from the **locked, revalidated service row inside the transaction**; an OWNER-only explicit override (15..360, multiple of 15) is the single sanctioned way to book a non-default length and never bypasses collision/block/break/blockout/pause rules. Security hardening. | ✅ applied + merged |
| **0147** | `0147_internal_booking_legacy_wrapper.sql` | **Close the old 0142 creation-command bypass.** 0142 remained service_role-executable and still trusted a caller-controlled duration, so a stale deployment or second adapter could bypass every v2 guarantee. The old signature is redefined as a thin wrapper around v2. Security hardening. | ✅ applied + merged |
| **0148** | `0148_move_reassign_availability_validator.sql` | **Wire the shared availability validator into move/reassign.** A move onto a closed day or outside the practitioner's hours previously committed silently. Every capacity-ON move now runs `validate_appointment_availability` on the final target and resulting interval; the per-resource GiST exclusion remains the final authority on intervals. | ✅ applied + merged |
| **0149** | `0149_save_weekly_availability_atomic.sql` | **Atomic full-week availability save under the capacity lock.** The weekly save wrote seven independent upserts, so a failure on day 4 left a half-applied week, and it took no capacity lock. `save_weekly_availability` writes all supplied days in one transaction after taking the canonical lock order. | ✅ applied + merged |
| **0150** | `0150_single_row_schedule_writers_locked.sql` | **Lock the single-row schedule writers.** The single-row availability writers and the practitioner-active writer wrote directly from the browser-role client under no capacity lock, so a schedule edit could interleave with a booking that had already validated the old window. Narrow typed SECURITY DEFINER commands now take the canonical lock order. Hardening. | ✅ applied + merged |
| **0151** | `0151_appointment_tenant_consistency.sql` | **Appointment tenant-consistency composite FKs (RC hardening).** 0010 created `appointments.client_id / service_id / practitioner_id` as single-column FKs; 0094 hardened the clinical child tables with composite same-studio FKs but **omitted appointments** — so a member could insert an appointment in their own studio referencing another studio's client/service/practitioner. Closes that gap. Security hardening. | ✅ applied + merged |
| **0152** | `0152_actual_overlap_hard_buffer_soft.sql` | **Actual overlap HARD, configured buffer SOFT.** Fixes the manual-override booking blocker: a close-but-non-overlapping override booking was wrongly rejected by the buffer-expanded GiST exclusion. Actual treatment overlap remains **never bypassable**; the buffer becomes a soft constraint an authenticated internal OWNER override may cross. | ✅ applied + merged (live) |
| **0153** | `0153_service_calendar_color.sql` | **Explicit per-SERVICE calendar colour.** Replaces the djb2 hash-of-service-id colour derivation (unrelated services collided, reading as "duration-based"). Allowed values only: amber, emerald, teal, sky, indigo, violet — **the rose/red family is deliberately excluded**, reserved for allergy / EpiPen / clinical-caution signals. Additive + forward-only; rewrites no appointment rows. | ✅ applied + merged (live) |
| **0154** | `0154_practitioner_notifications_dedupe_key.sql` | **Durable external-event dedupe key for `practitioner_notifications`.** The `setup_intent.succeeded` webhook arm writes a studio notification when a client adds or replaces a card. Stripe may re-deliver an event or emit more than one Event for the same SetupIntent, so the key is scoped to the **mode-scoped SetupIntent**, under a partial UNIQUE. Additive nullable column; **no backfill**. | ✅ applied + merged (live) |
| **0155** | `0155_probe_inventory_chart_linkage.sql` | **Inventory-backed probe-lot linkage.** Makes the charted probe lot a durable, probe-specific, same-studio-safe pointer into `record_keeping_sterile_items` (adds `probe_key` + `session_blocks.probe_inventory_item_id` with a composite same-studio FK, `ON DELETE SET NULL` — pointer-only, frozen snapshot). The legacy `probe_lots` table and `electrolysis_entries.probe_lot_id` stay **dormant** and are neither read nor written. **Nothing is backfilled; no RLS policy added, removed or weakened.** | ✅ applied + merged |
| **0156** | `0156_conditional_numbing_notes.sql` | **Conditional numbing notes.** One nullable `session_blocks.numbing_notes` text column plus both atomic RPCs taught to carry it. **No default, no backfill, no CHECK/length cap, no RLS/policy/trigger change** — a clinical free-text note has no fixed real-world maximum, and the app already trims/normalizes (kept only when `numbing_status='used'`). Rollout was **migration-first** because the new application reads and writes the column. | ✅ applied + merged (live) |
| **0157** | `0157_whole_session_copy_setup.sql` | **Whole-session copy — atomic, idempotent, source-authoritative batch commit + provenance ledger.** One table (`session_copy_operations`) + four SECURITY DEFINER functions with `search_path=""`. The preview is ephemeral; exactly one explicit action reaches the server, which calls the service-role-only `copy_session_setup`. **Additive: no backfill, no existing clinical object mutated.** Applied **2026-07-27T02:01:29Z, BEFORE PR #478 merged.** Full purpose + verified privilege matrix in the header section above. **0 ledger rows — never production-exercised.** | ✅ applied + merged (never exercised) |

### Code-only PRs in this window (the hosted max does **not** move)

These shipped behaviour with **no migration**, so they never advance the migration max:

- **Google Calendar B2.3-b** (PR #426, merge `f664f0f`, 2026-07-15) — reconciliation sweep +
  heartbeat + dead-row alerting + `/api/cron/calendar-reconcile`, orchestrating the existing
  0124/0125 repair RPCs. Deployed **dormant**; CRON_SECRET-protected.
- **Google Calendar B2.3-c2** (PR #429) — authenticated worker-drain route. Deployed dormant.
- **Google Calendar B2.3-c3** (PR #430) — cron schedule registration. Registration did **not**
  activate sync; the worker flag stays off.
- **PR #476** — charting usability polish (collapsed add-block CTA, split chip groups, larger
  notes).
- **PR #473 / #474** — safe in-form "Copy settings"; containment of the earlier unsafe
  whole-session copy (both superseded by 0157 + PR #478).
- **PR #479 — the Phase A charting correction** (merge `3cabdca`): unified
  *Treatment observations & skin response* box, galvanic-intensity retirement,
  *Thermolysis pulse count* relabel, exact `0.733 seconds` display, larger notes.
  **Code-only — no migration, no data operation, no flag change.**

(Numbers not listed in the 0100–0107 band, e.g. 0100/0102/0104, are documented per-PR in
`docs/13` / `docs/14`; all are applied. For the current maximum see **Current state** at the
top of this file.)

---

## Notes on 0108–0113 *(historical detail — these were the newest six as of 2026-07-10. For the current production max, see **Current state** at the top of this file and [`migration-state.json`](./migration-state.json); this heading previously named a "now" max of its own and went stale.)*

- **0108 observation chips** — additive; legacy chip data is backfilled from the free-text
  `comments` field **on row edit**, so rows never re-edited retain unstructured chips (a
  known, non-blocking data-quality tail; see the readiness audit).
- **0109 time-format preference** — additive text column, default `12h`; drives client-facing
  time rendering (calendar labels, SMS, emails). Machine values stay 24h.
- **0110 postcare delivery mode** — additive; default `manual` means **no behavior change on
  deploy**. Auto-send is opt-in and fail-soft.
- **0111 client portal access events** — append-only audit log; the table has **no column**
  for any token, URL, IP, email, or clinical/payment value; SELECT-only for studio members;
  inserts only via the app's service-role paths.
- **0112 booking horizon expand** — CHECK-only change; no column add, no default change, no
  data backfill; existing `3/4/6` values remain valid.
- **0113 admin action events** — append-only operator-action audit log; **service-role-only**
  (RLS enabled, no policies + write grants revoked), **no FK** (event survives referenced-row
  deletion), and **no column** for any token, URL, IP, email, or clinical/payment value.
  Applied **migration-first** (before the #374 code merge); reads/writes go only through
  `lib/audit/admin-actions.ts` from `isAdmin`-gated `/admin` code.

## Correcting prior stale statements

Historical per-PR prose in `docs/09`, `docs/13` and `docs/14` was written at a point in time
and contains pending/unapplied language that is now superseded. Those dated entries are
retained as history; they are **not** current state.

Superseded claims you may still encounter in dated material:

<!-- canonical-facts:ignore-start reason=quotes-superseded-max-claims-verbatim -->
- **"the production max is now 0157"** (this file's own 0108–0113 heading, and the
  `release-changelog.md` preamble) — superseded. **No document restates a current max in prose
  any more.** Hosted max is declared once in [`migration-state.json`](./migration-state.json);
  repo max and the next free number are derived by `npm run migration:state`. Pinned by
  `tests/docs/canonical-production-facts.test.ts`.
- **"Production migration max is 0165 / 0163 / 0162 / 0160"** in `current-state.md`,
  `capability-register.md` and `known-limitations.md` — superseded 2026-08-23. Each document
  had hand-copied its own number and each drifted independently; `current-state.md` reached the
  point of carrying **three different numbers in a single table cell**. The copies are removed,
  not corrected. **Historical apply records in this file keep their literal numbers** — they
  are evidence of what was true at each apply and are never rewritten.

- "0096 not yet applied" / "0095 NOT yet applied" / "0093 / 0094 must not be applied until
  approved" — **all applied.**
- "production max is 0112 / 0113 / 0124 / 0132 / 0133 / 0157" — **all superseded.** The
  correction that used to stand here named a maximum of its own and went stale in turn; see
  **Current state** at the top of this file.
- "0133 repo-added, hosted apply pending" — **0133 is applied.**
- "0157 is pending / unapplied / awaiting authorization" — **0157 was applied
  2026-07-27T02:01:29Z**, before PR #478 merged.
- "0159 is in repo but not yet applied" / "hosted max is still 0157" / "0159 needs
  migration-only authorization" / "apply 0159 first" — **0159 was applied
  2026-07-30T13:25:39Z–13:25:43Z** and verified. The signed-record retirement is
  **database-enforced in production now**. PR #482's code and documentation merge/deploy is also
  complete (merged `d77d4434`, deployed 2026-07-30).
- "production max is 0159" / "hosted max 0159, repo max 0160" / "0160 is not applied / pending /
  not authorized" / "apply 0160 first" / "0160 needs migration-only authorization" / "PR #483
  contains an unapplied migration" / "the same-studio lineage defect remains open" — **all
  superseded. `0160` was applied 2026-07-30T17:52:48Z–17:52:51Z and independently verified**,
  and the lineage defect is database-enforced. *(This bullet previously ended by restating a
  current maximum of its own — the same defect it was written to correct. The apply timestamp is
  history and stays; the maximum is derived and lives in **Current state**.)*
- "`calendar_sync_outbox` and `calendar_event_links` are 0 rows" — each holds **one row**
  from the single controlled Google Calendar validation on 2026-07-18. See
  [capability-register.md](./capability-register.md) §9.
<!-- canonical-facts:ignore-end -->

> **Why the whole list above is inside a frozen-region marker.** Every bullet **quotes a
> superseded claim verbatim** so the correction stays auditable — that is the marker's documented
> purpose. It also has to be frozen for a reason this file learned the hard way: three of these
> corrections each **named a replacement maximum of its own**, and every one of the three then
> went stale exactly the way the claim it was correcting had. **A correction must state that
> something is superseded; it must not name the replacement.** The one current position lives in
> **Current state** at the top of this file and nowhere else — that is what makes it the single
> prose authority rather than the newest of several competing ones.

## 0173 — appointment repair commands (applied 2026-08-09T12:06:37Z–12:06:47Z)

Superseded as the CURRENT hosted max by 0174, but the apply itself is history and is
preserved here verbatim. `sha256 04973b15c7b4b5675faa0d4260e29d7e6ccac9fd4a96cd83cbfbea2b90ab97cb`,
applied from B4 head `0f2d58ee` (PR #534, **UNMERGED at apply time** — a deliberate database-first
apply so the B4 UI/server actions deployed against RPCs that already existed).

- **Non-mutating:** probes immediately before (12:05:57Z) and after (12:09:30Z) were identical on
  every field — appointments 153 (71 confirmed / 31 cancelled / 47 completed / 4 no_show),
  appointment_audit 241, policy acknowledgements 13, calendar reservations 128 — and
  `max(appointments.updated_at) unchanged` at 2026-08-09 10:12:00.700758+00.
- **service_role ONLY:** all six functions SECURITY DEFINER, owner postgres,
  `search_path=pg_catalog, pg_temp`, EXECUTE granted to service_role only (PUBLIC, anon and
  authenticated all false). **NO RPC WAS INVOKED AGAINST PRODUCTION** — the posture was proven by
  catalog introspection alone, because invoking a repair command would itself be a mutation.
- **L23 CLOSED BY AUTHORITY BOUNDARY:** anon and authenticated hold no DELETE on `public.services`
  or `public.practitioners`; zero DELETE-capable policies remain on either.
  **FOREIGN-KEY REFERENTIAL SEMANTICS ARE DELIBERATELY UNCHANGED** — L23 was closed by removing the
  browser's authority to trigger a parent delete, not by altering referential actions.

## 0174 — appointment attribution + audit integrity (applied 2026-08-10T00:36:44Z–00:36:54Z)

`sha256 479dc58dd76d6030bc33bd83fb30b0a7f930ca58330067bb98a3f6c16a949bbc`, applied from B5 head
`d8cde5bd` (PR #542, **UNMERGED at apply time**). Database-first was mandatory here and
migration-first was forbidden: 0174 takes `appointments → practitioners` from one FK to four, so a
bare PostgREST embed raises `PGRST201`. The qualification shipped ahead of it as **#546**.

- **Zero business-data movement, measured:** appointments **308 → 308**, appointment_audit
  **260 → 260**. 0174 updates attribution columns only.
- **Durability:** `appointment_audit_appointment_id_fkey` is `ON DELETE SET NULL` (not cascade), so
  an audit row outlives its appointment; `appointment_audit_studio_fk` is `RESTRICT`; tenant RLS
  reads `appointment_audit.studio_id`, so orphaned rows stay tenant-authorizable.
- **`appointment_audit_actor_id_type_ck` is intentionally `NOT VALID`** and was **not** validated in
  the apply ceremony. Historical violations measured read-only as **0** before and after, so it may
  be eligible for a future explicit validation migration — a separate decision. No row repaired.
- **service_role:** SELECT only on both tables; its sole write authority is column-level UPDATE on
  exactly the six B8 postcare columns; EXECUTE on `write_appointment_audit` revoked. Proven by
  catalog introspection — no RPC invoked, no production row mutated to test it.
- **Synthetic Twin preserved exactly:** 50 / 50 / 141 / 65 / 65 / 4, 115 reservations, 52
  record-keeping audit rows, 0 appointment_audit, 0 Google outbox, attribution 0/0/0 — correct,
  since the Twin's appointments carry no audit history for 0174 to attribute from.
- **PostgREST live-credential probe: NOT RUN.** No approved read-only REST credential existed and
  none was introduced; the guarantee rests on the live #546 shim, the four validated FKs, and CI.

Trust this ledger plus `supabase migration list --linked` — never historical prose, and never
one document as evidence for another.

## 0175 — appointment transition integrity + early completion (applied 2026-08-10T11:56:35Z–11:56:45Z)

`sha256 7a00f67159a31dcdf90db8a35521ba26f258980b415ddd1aea214e63f4af3ad1`, applied from B6 head
`8ed5115f` (PR #551, **UNMERGED and still DRAFT at apply time**). 10 seconds, exit 0, dry run listed
only 0175. Two benign `does not exist, skipping` NOTICEs from the migration's own re-run-safe
`drop trigger if exists` guards.

**Database-first was safe here because 0175 only WIDENS when completion is legal** (`ends_at` →
`starts_at`). The shipped application still gates its button on `ends_at`, so until the app deploys
the database merely permits a case the UI never requests. The reverse order would have offered a
button the database refused. The action's error map already recognises **both** refusal strings, so
neither deploy order can show a wrong message.

- **The artifact was frozen before apply.** The comment-stripped **executable** sha256
  `73e14c484b214a62671dacc49b4363af13fbc7b9d05ea6a97b567b69f52a989f` is identical at `590e399b`,
  `a710cb88` and `8ed5115f` — proof the final review amendment changed comments only.
- **Zero application-row mutation, measured two ways:** appointments **310 → 310** (157/90/57/6
  unchanged), reservations **257 → 257**, appointment_audit **262 → 262**, Google outbox **1 → 1**,
  payment attempts **24 → 24**; and — stronger than count equality — **zero** appointments rows carry
  `updated_at` after the apply start and **zero** audit rows were created. 0175's own new
  `BEFORE UPDATE` trigger would have stamped anything it touched. It is DDL only.
- **Transition matrix enumerated against the live catalog:** exactly **six** edges
  (`confirmed→completed/cancelled/no_show`, `completed/cancelled/no_show→confirmed`) and nothing
  else — evaluated as a pure immutable predicate, with **no appointment row touched**. The guard has
  no GUC bypass, no `service_role` exception, and writes no audit row; neither does `set_updated_at()`.
- **Capacity trigger narrowed, function untouched:** it now watches only `studio_id,
  practitioner_id`; `set_appointment_capacity_enabled()` is byte-identical across the apply
  (`md5 93e3f569…` before and after). 0175 changed the *trigger*, never the function. Triggers 7 → 9.
- **Legacy retirement complete:** all three exact legacy signatures absent, all three successors
  present. Audit writers **10 → 9**, losing exactly `reschedule_appointment`.
- **Standing prohibition honoured and now quantified.** `snapshot_appointment_buffer()` is unchanged
  across the apply — `md5 05c86bbac73661e739eab98f2f1d6f06`, length 1053, `current_setting` present.
  Preflight measured why this matters: the repo-derived local build is `md5 06810efa…`, length 892,
  with **no** `current_setting`. Production's body is 161 bytes longer and carries GUC behaviour this
  repository's migration source cannot reproduce, so re-emitting it from repo source would **delete
  live production behaviour**. 0175 has zero executable references to it.
- **Privileges unchanged, no broadening:** anon/authenticated SELECT on 62 columns, no DML, no
  EXECUTE (so `PUBLIC` holds none); service_role EXECUTE plus column-level UPDATE on exactly the six
  B8/0177 postcare columns — no seventh — and no table-level DML.
- **Why the reservation layer is what matters here:** both `no_overlapping_appointments_*` exclusions
  carry `WHERE status = 'confirmed'`, so they stop covering a row the instant it completes. After an
  early completion, `studio_calendar_reservations` is the **only** authority still holding the booked
  tail — and production's `sync_appointment_to_calendar_reservation()` keeps the reservation for
  `status in ('confirmed','completed')`, verified in the live catalog before apply.
- **Reservation integrity:** 0 orphaned, 0 malformed, 0 duplicate identities, 0 terminal rows holding
  a reservation, 0 **future-dated** active appointments missing one. The 12 completed appointments
  without a reservation are pre-existing and were deliberately **not** repaired: all past-dated, with
  monthly coverage 0/3 May → 7/13 Jun → 22/25 Jul → **49/49 Aug** — a historical backfill boundary
  already closed, holding no future capacity.
- **Synthetic Twin preserved exactly:** appointments 141 (75 confirmed / 40 completed), reservations
  115, appointment_audit 0 — identical before and after. No Twin mutation command was executed.
- At apply time production application source was `6cffaaf9` and exact-head CI `31382337578` was
  11/11 success. Public health after apply: `hone.care` `/`, `/login`, `/portal/login` all 200.

## 0176 — public cancellation + policy acknowledgement atomicity (applied 2026-08-10T15:21:18Z–15:21:29Z)

`sha256 4ed5ad84168d6c6f9a8372709b737990af57a5dde08a4e56a7a983308951af20`, applied from B7 head
`92675cd9` (PR #553, **UNMERGED at apply time**). 11 seconds, exit 0, dry run listed only 0176.

**Deliberately MIGRATION-FIRST — the opposite of B6's order, and the reason is the design.** 0176
*narrows* what the legacy five-argument command may do, so applying it first makes the old
application **fail closed** (policy-bearing cancellations refused, zero mutation) rather than bypass
evidence. App-first would have been unsafe: the new route no longer writes the acknowledgement, so a
new app against a 0175 database would have cancelled with **no evidence** — which is exactly why the
earlier `PGRST202 → legacy` fallback was removed in final review.

- **Applied into a measured quiet window.** Preflight had found real live traffic on this path (most
  recent cancellation 14:36Z; one in the prior hour), so the gate was re-checked 42 seconds before
  apply: **zero** cancellations in the preceding 5 minutes, zero lock waiters, zero
  idle-in-transaction, oldest transaction 0s.
- **Zero application-row mutation, measured two ways:** appointments **310 → 310** (156/90/58/6
  unchanged), audit **263 → 263**, acknowledgements **14 → 14**, reservations **256 → 256**, outbox
  **1 → 1**, payments **24 → 24** — and **zero** appointments rows carry `updated_at` after the apply
  start, which B6's own `BEFORE UPDATE` trigger would have stamped. 0176 is function DDL only.
- **The hardened five-argument shim is live and verified.** Its body is no longer the legacy
  `a7070010…`; it is `076ca485…`, locks the studio, answers `ack_required`, and contains **no**
  `UPDATE appointments`, **no** audit insert and **no** acknowledgement insert. The seven-argument
  command (`c44c3af5…`) locks studios before appointments, re-derives the policy hash, compares it
  **unconditionally**, and inserts the acknowledgement inside its own transaction. Both are
  `service_role` EXECUTE only.
- **Dependencies byte-identical across the apply:** reservation sync `5eb87185…`, Google outbound
  `f8d175f3…`, and `snapshot_appointment_buffer` `05c86bba…` / 1053 / `current_setting` present.
  0176 changed no trigger and has zero executable references to the buffer function.
- **Fail-closed window: 15:21:29Z → 15:24:59Z — 3 minutes 30 seconds**, with **zero** client-token
  cancellation events inside it, so no client met the temporary refusal. #553 merged as `7850e6aa`
  (parents `0196e099` + `92675cd9`); Production deployment `5834833066` at that exact SHA succeeded;
  `/`, `/login`, `/portal/login` all 200.
- **Synthetic Twin preserved exactly:** appointments 141, reservations 115, acknowledgements 0.

## 0177 — APPOINTMENT BOUNDARY B8: the postcare write boundary (applied 2026-08-10T23:26:11Z–23:26:21Z)

`sha256 a9c15f1c92a7deb24c8e04dbf123e82806fe35f28be814b84222c1c13ae82744` (executable
`2a3fa8c81ecb1b47…`), applied from the production merge commit `2358082737ef47e30d68883dedbbfea930590d8f`
(PR #555, **MERGED before the apply**; parents `f2d4a5aa` + reviewed head `fef11e71`). 10 seconds, dry
run listed only 0177. The CLI reported 0177 applied with no SQL error, no `25P01` and no lock timeout;
**the shell exit-code capture was lost**, so success is asserted from the authoritative post-state —
the hosted migration ledger and the exact live catalog — rather than from a process exit code.
**This closes the LAST direct appointment-writer surface.**

**Deliberately APP-FIRST — the opposite of B7's order, and again the shape of the change decides it.**
0177 *removes* B5/0174's temporary six-column grant, so a DB-first apply would have made the old
application's **direct claim UPDATE itself receive a permission denial, before the provider call** —
the send would never have been attempted. App-first instead makes the new application fail on a
**missing function**, equally before any provider handoff. Both orders are integrity-safe; app-first
was preferred because the new application fails closed on an absent command of its own rather than
depending on the legacy direct-DML denial.

- **Applied from a THROWAWAY worktree detached at the exact production merge SHA**, not from a
  long-lived checkout. `~/Hone` was still at the *previous* production SHA and would have pushed a
  migrations directory that did not contain 0177 at all. The pinned checkout needs
  `supabase/.temp/` copied in, since `--workdir` selects both the project link and the migrations
  directory. `--dry-run` first is the real no-replay gate: it printed **exactly one** pending
  migration.
- **Privilege closure — the point of B8.** `service_role` on `public.appointments` is now
  **SELECT only**: INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES and TRIGGER all false, and
  **column-level UPDATE grants are ZERO**, so the six-column postcare exception
  (`postcare_email_claimed_at`, `_failed_at`, `_last_attempt_at`, `_last_error`, `_send_attempts`,
  `_sent_at`) is gone. `anon` and `authenticated` hold no appointment write grant, table or column.
  Census **7 → 0**.
- **Commands installed, `service_role` EXECUTE only** (public/anon/authenticated all false),
  `SECURITY DEFINER`, `search_path` pinned: `claim_postcare_send` (`77e619dd…`) and
  `settle_postcare_send` (`f05d748b…`), both byte-identical to the reviewed 0177 bodies. The
  integrity primitive is a DB-issued claim token, because a provider call cannot sit inside a
  transaction.
- **B4 integration.** `appointment_has_blocking_dependents` was REPLACED (`1c22fe43…`, still
  `STABLE` + `SECURITY DEFINER` + pinned + `service_role` only) and now returns **six** classes in
  fixed order — rescheduled, linked_session, payment_state, manual_fee, postcare_sent,
  **postcare_in_flight last** — closing a race where an owner could reopen a completed appointment
  between claim and settlement and still have the aftercare email land.
  `revert_appointment_outcome` was **not** redefined: its body is still exactly 0173's
  (`2f42d4a4…`); 0177 changed only its catalog `COMMENT`, which now says six classes.
- **Zero row mutation:** appointments **312 → 312** (158/90/58/6 unchanged), audit **265 → 265**,
  reservations **258 → 258**, outbox **1 → 1**. 0177 is function DDL, comments, EXECUTE privilege
  statements (a revoke-then-grant pair for each of the three functions) and the final six-column
  `UPDATE` `REVOKE` on `public.appointments` — **seven privilege statements in total** — all inside
  its own transaction; no table `ALTER`, no trigger, no index, no backfill, and **zero
  `appointment_audit` delta by design**.
- **Standing prohibition honoured:** `snapshot_appointment_buffer` unchanged across the apply
  (`be4b3ac1…` before and after, `current_setting` behaviour present). 0177 has zero executable
  references to it.
- **Postcare cutover was clean:** zero non-null and zero fresh claims both immediately before and
  immediately after, so no in-flight send was stranded (24 historical sends, 0 failures).
- **Synthetic Twin preserved exactly:** appointments 141, reservations 115.
- Vercel Production `dpl_Hk7EPDJo8DTpacpEokiwwbVu3SYc` Ready at the exact merge SHA; after the apply
  `/`, `/pricing`, `/login`, `/robots.txt`, `/sitemap.xml` all 200 and gated routes 307 to auth.
  Final independent-review verdict **P0 0 / P1 0 / P2 0** — **B8 CLOSED**.

## 0179 — ACTOR FK INTEGRITY (applied 2026-08-12T01:40:39Z–01:40:52Z)

`sha256 ce9993d86f67d4f5d82c908980f44baf11e404b371cc0611862e0c253cef059a` (executable
`9c7498264caaf72a…`), applied from the production merge commit
`91b81cd35abfbab6686a5dbe7560124fa56c3fea` (PR #560, reviewed head `273dbc69881a199f6f25ba409f49bf7412ce1512`,
**MERGED before the apply**; normal two-parent merge, parent 1 `d22605b03db834ee3b32dee0179e526fe6045309`).
**12,920 ms**, dry run listed only 0179, **captured process exit code 0**, no SQL error, no `25P01`,
no `55P03`, no `23503`, no deadlock. This closes actor attribution integrity for the practitioner
model: **who did it, and can that correlation survive?**

**The census came first, and it is the load-bearing artifact.** All 67 practitioner FK constraints
were enumerated from `pg_constraint` — 47 simple + 20 composite, **no column carrying both** — and
classified by **writer evidence, not column name**. The result splits **39 changed + 25 unchanged +
3 deferred = 67**. Two reclassifications drove the design: `client_portal_access_events.practitioner_id`
is an **ACTOR** (every non-null writer passes the acting `practitioner.id`; the client-side magic-link
writer passes none), while `record_keeping_disinfectants.operator_practitioner_id` is **not** — it is a
dropdown-picked staff member, and its sibling `created_by_practitioner_id` carries the actor.

**Ordering was chosen for lock footprint, and it is recorded because it changed.** 0179 **ADDs** all 39
composite constraints `NOT VALID`, **VALIDATEs** all 39 fail-closed, and only **then DROPs** the 38
superseded simple FKs and retires the old CASCADE composite. An earlier revision dropped each old
constraint before adding its replacement, which took `DROP CONSTRAINT`'s lock on many central tables at
the *start* and held it across every validation scan. `NOT VALID` is the **ADD-time lock strategy, never
a terminal state**.

- **Fail-closed validation.** An earlier revision caught `exception when others`, downgraded a failed
  `VALIDATE` to a `WARNING` and committed anyway. The shipped migration pins the 39 constraint names,
  catches **only** `foreign_key_violation` (to report every dirty relationship in one pass), then
  **raises and rolls back**; it re-proves the postcondition from `pg_constraint.convalidated` before
  succeeding. **Committing implies 39/39 validated.**
- **Preflight was clean before a single byte was written.** Read-only census across all 39:
  **0 missing practitioner ids, 0 cross-studio-invalid rows**. Production `treatment_images`
  attribution was **clean** — the 5+1 dirty rows seen during development existed only in accumulated
  **local** test state, never in production. Activity snapshot at the gate: 0 active, 0
  idle-in-transaction, 0 waiting, 0 blocked, 0 ungranted locks on the 33 touched tables.
- **Final catalog:** 67 practitioner FKs — **58 composite, 9 simple, 0 NOT VALID**. All 39 present,
  arity 2, referencing `public.practitioners`, **convalidated**.
- **Delete semantics as designed:** **35 RESTRICT** for durable business/clinical/audit evidence;
  exactly **4 SET NULL** kept deliberately for current operational state
  (`client_personal_notes`, `pending_invitations`, `studio_recurring_break_rules`,
  `studio_timed_blocks`). No other delete action on any of the 39.
- **`client_clinical_notes`.** It was *already* same-studio composite — but `ON DELETE CASCADE`, so
  deleting a practitioner would have **destroyed their append-only clinical notes**, contradicting the
  0119 retention contract that historical attribution survives account deletion. Because the old
  constraint held the canonical name through validation, the replacement was added and validated as
  `…_same_studio_0179`, then the CASCADE constraint was dropped and the candidate **renamed back**.
  `RENAME CONSTRAINT` is catalog-only and preserves the validated state. Final: canonical name present
  exactly once, composite, validated, **RESTRICT**, **zero** `_0179` names surviving, no practitioner
  CASCADE left on the table.
- **RESTRICT was already safe.** `0173` revoked `DELETE` on `public.practitioners` from `anon` and
  `authenticated` and dropped the owners-delete policy; the team UI deactivates rather than deletes.
- **Recorded residual — parent-scoped actors with no local studio lineage.**
  `electrolysis_entries.deleted_by`, `laser_entries.deleted_by` and
  `session_audit.edited_by_practitioner_id` carry no local `studio_id`, so the composite cannot be
  expressed without inventing tenant lineage. **Unchanged**, still simple FKs with `SET NULL`. Not a
  production severity — a separately designed parent-lineage pass.
- **`ops_alerts` partial closure, stated rather than hidden.** `ops_alerts.studio_id` is the only
  nullable `studio_id` in scope, and a composite FK is `MATCH SIMPLE`, so the same-studio half is not
  enforced for global (studio-less) alerts — only the delete semantics are. `MATCH FULL` is
  deliberately **not** used: it would reject resolving a global alert outright. The three existing
  global rows were untouched.
- **Untouched by explicit ruling:** `sessions.practitioner_id` (assignee),
  `sessions.performed_by_practitioner_id` and `aftercare_and_risks_explained_by` (clinical performer
  provenance), `practitioner_notifications.practitioner_id` (recipient),
  `studio_calendar_reservations.practitioner_id` (resource), `appointment_audit.actor_id` (polymorphic
  namespace, carries no practitioner FK), and the four `auth.users` import-provenance columns on
  `import_batches` / `imported_treatment_memories`.
- **ZERO business-row mutation:** practitioners **7 → 7**, clients **114 → 114**, sessions
  **165 → 165**, treatment_images **3 → 3**, client_clinical_notes **21 → 21**. FK DDL only — and
  **zero attribution backfill**: every populated actor value already carried authoritative evidence,
  and no NULL could be reconstructed without inference the backfill rule forbids.
  **NO PILOT MUTATION. NO SYNTHETIC TWIN MUTATION.**
- **No maintenance mechanism exists in Hone and none was invented.** The apply used the quiet window
  plus the migration's own `set local lock_timeout = '5s'`. Public health after the apply:
  `hone.care /` and `/login` both **200**. Applied bytes rehashed after the apply and **unchanged**.

## 0178 — PRACTITIONER IDENTITY + MUTATION BOUNDARY (applied 2026-08-11T21:39:05Z–21:39:15Z)

`sha256 6fc6a85038144933a7091b20b082aba4dcc5987c36c604c1cde52ec01bef234f` (executable
`311a685a41c8ac3e…`), applied from the production merge commit
`463198e21560f172e45aca32d5043d61ecc540fb` (PR #558, reviewed head `48c5db72d779e5b6157704d07d4ce5c17e3537df`,
**MERGED before the apply**; normal two-parent merge). 10 seconds, dry run listed only 0178,
**captured process exit code 0**, no SQL error, no `25P01`, no `55P03`. This is the trust boundary
after the appointment program: **business actor identity**.

**Deliberately APP-FIRST, and the shape of the change decides it again.** 0178 *removes* privileges,
so a DB-first apply would have made the old application take a permission denial on a direct UPDATE
it still believed it could issue. App-first instead makes the new application fail on **its own
missing RPCs**. Vercel Production `dpl_5M2wCnoh9XUzVV3ZugypDuQESLwN` was **Ready at the exact merge
SHA (21:37:07Z) before the migration ran**, so the **app-first skew window was 21:37:07Z → 21:40:22Z,
3 minutes 15 seconds** — own-preference writes could not complete during it, there was no direct-DML
fallback in either direction, and the window is integrity-safe.

- **Applied from a THROWAWAY worktree detached at the exact merge SHA**, never a long-lived checkout.
- **Privilege closure — the point of 0178.** `public.practitioners` is now **SELECT-only**: PUBLIC
  holds nothing; `anon`, `authenticated` and `service_role` each hold SELECT with INSERT, UPDATE,
  DELETE, TRUNCATE, REFERENCES, TRIGGER and **MAINTAIN** all false, and **effective column-level
  INSERT/UPDATE/REFERENCES all false**. MAINTAIN is named deliberately: this is PostgreSQL 17, an
  earlier revision revoked a hand-enumerated verb list and MAINTAIN survived it, so the shipped
  migration **REVOKEs ALL PRIVILEGES and grants back only SELECT**. Hosted production pre-0178
  matched the reviewed 17.6 model exactly — no drift.
- **Policies:** `practitioners: members read` **retained** (the roster is read across the product);
  the obsolete `owners insert` and `owners update` policies are **absent**, leaving no misleading
  direct-write shadow.
- **Commands installed once each:** `own_practitioner_in_studio(uuid)` plus
  `update_own_practitioner_profile`, `set_own_calendar_feed_token_hash` and
  `set_own_default_machine_frequency`. The three commands are `authenticated`-EXECUTE only (PUBLIC,
  anon, service_role false) and bind the actor to `auth.uid()` with an explicit studio for
  multi-membership determinism — **no practitioner id crosses the boundary**. The helper is granted
  to nobody.
- **Treatment image:** the global no-argument `treatment_image_actor()` is **gone**;
  `treatment_image_actor(uuid)` is installed once and granted to nobody, so actor resolution follows
  the **resource's studio** instead of a planner-dependent `LIMIT 1`. The three application-facing
  command signatures are retained and still authenticated-callable, so the application needed no
  change. Team/invitation commands are unchanged and still installed.
- **Zero business-row mutation:** practitioners **7 → 7**, active **6 → 6**, active owners **5 → 5**,
  active non-owners **1 → 1**. 0178 is function/policy/privilege DDL only — no table `ALTER`, no
  trigger, no index, no backfill.
- **Verification was CATALOG-ONLY.** No production own-profile write, no production treatment-image
  create/note/archive, and no team or invitation command was invoked. No the pilot studio mutation.
- **Appointment boundary unchanged:** 0177 frozen at `a9c15f1c…`, `service_role` UPDATE on
  `public.appointments` false, appointment column-level UPDATE grants 0, `snapshot_appointment_buffer`
  untouched.
- Public health after the apply: `/` and `/login` both 200. Final independent T3 review
  **P0 0 / P1 0 / P2 0**. **Next free migration: 0179.**
