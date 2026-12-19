## Default development workflow

Use pstack for all Hone development work. Before starting a task, read
[Hone's pstack workflow](docs/engineering/pstack.md), then load the upstream
entry point and the relevant playbook as directed there. Apply it to the current
task; do not require the operator to repeat a slash command.

`ENGINEERING_STANDARDS.md`, `DESIGN.md`, repository delivery rules, and the
operator's current authorization take precedence over upstream defaults.

## DRAFT-DEFERRED

A draft PR does not run the heavy lanes (database, browser shards, payment,
mobile, Google, storage-photos, webkit). When the diff needs any of them, the
stable `browser e2e (local stack)` check **fails** with
`DRAFT-DEFERRED: draft PR: required coverage for this diff was deferred.`

- It means required coverage has **not run**. It is not evidence of an
  application defect.
- Do not weaken tests, and do not rerun or push to the draft to make it green.
- Mark the PR ready for review when you want full verification; the
  `ready_for_review` run executes the required coverage on the same head.
- The PR is **not mergeable** until all required coverage has passed.

## Webhook output and handoffs

Never return raw webhook destinations, headers, environment dumps or provider
errors to a tool transcript, log, screenshot or engineering handoff.
Pipe webhook inventory JSON directly into node scripts/webhook-summary.mjs
within one shell call with tracing off, pipefail on and provider stderr
suppressed. Check exit status and pagination. Use only the summary in handoffs.
For connectors, project the same allowlisted fields before emitting anything.
If raw output would be captured first, skip that path. Never pass credentials
as command arguments.
