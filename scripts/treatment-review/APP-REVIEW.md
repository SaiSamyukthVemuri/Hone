# Treatment review in Hone

Keep the flag unset for existing releases. The offline example in this
directory is independent of the actual in-app integration.

## Review order

* Compare feat/treatment-app-20261226 against main. It contains the four
  modules and mounts Intelligence, Capture and Metrics on the current app.
* Compare feat/treatment-claim-page-20261226 against duet/insurance-claims
  at 7ae2814e32 (#2478). This adds the owner claim page integration on its
  actual prerequisite. Both branches share identical claim and model helpers.
  After #2478 and the app changes land, apply the page hunk once. Confirm
  ownerInsurance and the studio-scoped loadClaim still precede the assistant.
* Use an isolated test build with NEXT_PUBLIC_HONE_TREATMENT_REVIEW=1.
  Turn it off by removing the build variable and rebuilding. No new tables,
  provider credentials, live transactions or background jobs are required.

## Test configuration

For the admin route, the current platform admin must also be listed by auth
user UUID in HONE_METRICS_FOUNDER_IDS (comma separated). HONE_METRICS_COHORT
is server-only JSON. Include opted-in independent studios and churned studios
from either week. Exclude Willow, fixtures and internal studios. Example using
fake IDs only

```json
[
  {"id":"de123456-0000-0000-0000-000000000001","plan":"paid","currency":"USD","monthlyCents":4900},
  {"id":"de123456-0000-0000-0000-000000000002","plan":"free"},
  {"id":"de123456-0000-0000-0000-000000000003","plan":"inactive"}
]
```

CAD and USD amounts stay separate. Billing is operator-supplied. There is
no read of Stripe, no inference of payment from clinical activity and no
editing-time instrumentation. The dashboard refuses partial snapshots,
including more than 25 studios or 1,000 completions across 14 days.

## Acceptance

1. Test the disabled state first. Confirm no metrics access, no AI buttons,
   and unchanged booking, payments, charting and messaging.
2. In an enabled build, open a synthetic returning client's overview as a
   practitioner and compare the latest two recorded visits for each area.
   Follow source links. Check opposite sides, duplicate blocks, a changed
   machine, missing history, and receptionist and foreign-studio refusal.
3. With an eligible empty numeric setting group on an active machine, use
   a synthetic machine-only photo. Verify each value. Filling creates an
   editable draft only. Check cancellation, concurrent typing, wrong mode,
   wrong units and ordinary chart validation. Test images on each supported
   physical model and record per-field corrections before enabling for clinics.
4. With insurance enabled on the stacked branch, test draft, denial, rejection,
   expired approval and closed cases. Review the chart-derived statement.
   Edits are temporary. No submission, coding, eligibility or payment action
   belongs to this assistant. Recheck insurer access as a non-owner.
5. Check /admin/treatment-metrics as a founder, another platform admin, a
   revoked operator and a non-admin. Compare UTC counts with synthetic chart
   completions, including a reopened chart and a voided visit.
6. AI runs only on user action using the browser LanguageModel API. A first
   use may download model weights. Test a compatible secure browser and a
   browser without the API. Check cancellation and unavailable states.
   The inputs are change categories, a scaled machine photo and field schema,
   missing-field keys and up to 1,500 characters of a denial or rejection,
   or aggregated metrics. There is no remote fallback. Review on-device
   data handling before enabling for real studios.
7. Run the full repository gates with a disposable local Supabase stack.
   Compare page and interaction timings on the same records with the flag
   disabled and enabled before rollout. No sub-100 ms claim is implied.
