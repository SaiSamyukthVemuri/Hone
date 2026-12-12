# Deploy before apply

Binding operator rule after #2206 (2026-12-11), delivered by #2215. `CLAUDE.md`
(*Deploy before apply*) states the rule in short and points here for the full procedure.
This file holds the text that `CLAUDE.md` carried when #2215 merged, unchanged.

A PR that adds or changes a migration sets `deploy_before_apply` in its
pending-release receipt: `"safe"` (the deployed app works before the apply) or
`"requires_apply_first"`, plus a one-sentence `deploy_before_apply_reason`. A
migration that must be in production before any app change that needs it says so
in its leading comment block, spelled exactly
`-- ORDER: apply this BEFORE the application change ships`. Such a header always
means `"requires_apply_first"`, even in a migration-only PR: `records pre-flight`
refuses `"safe"` beside it, and refuses `"requires_apply_first"` without one.
Every NEW migration, and every migration above version 0454 (the repository max
when this rule landed, pinned as `ORDER_RULE_CUTOFF` in the workflow and
`scripts/deploy-before-apply.mjs`) that a PR edits, must state its order in that
block: the
apply-first line above, or
`-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)`.
App-independent means only the database itself uses what the migration changes:
a backfill, an index, a grant, a trigger or function the app never calls. Any
schema that app code reads or writes, now or in a later PR (an additive column
included), is apply-first. A migration with neither header fails `records
pre-flight` and the evidence check. Migrations already on main at or below 0454
are exempt when edited, even if not yet applied.
Only an app-independent migration may be `"safe"` and merge before its apply.
The label is self-declared, so a wrong one passes every mechanical check; for a
wrong app-independent label, review is the only backstop (the post-merge
detector does not see it).

An apply-first PR merges in this order, so main never holds an unapplied
apply-first migration. A later app-only PR is safe whenever it merges only if
every migration it depends on was labelled honestly:

1. Every lane runs green on the PR head. Nothing waits on the apply.
2. Sam approves the apply and applies the migration.
3. OPS runs `scripts/ops/post-production-apply-status.mjs --pr N --sha HEAD
   --project-ref REF` (operator side, never in CI). It reads `schema_migrations`
   read-only and prints the payload `<head sha>|<versions>|<read time>`. It proves
   the versions are in production, not which bytes were applied.
4. Sam signs that payload on his Mac, with the ed25519 key that exists only there
   (`docs/engineering/production-apply-signing.md`). No agent host, CI job or
   repository file holds the private key.
5. OPS posts it with `--payload` and `--signature`. The script refuses a signature
   that does not verify against the public key on the base branch, then posts a
   `hone/production-apply` status on the head SHA: description
   `applied: <versions> read: <ISO time>`, target_url ending `#sig=<signature>`.
6. Start a fresh `production apply evidence` run by editing the PR description
   (a re-run keeps the original base commit, so it reuses that commit's gate and
   key, including an empty one). The check
   (`.github/workflows/production-apply-evidence.yml`) runs on
   `pull_request_target`, so its definition is the base branch's and the PR's own
   diff does not change the gate; it checks out nothing and runs no PR code.
   Someone acting with Sam's identity can still retarget the PR to a branch with
   a weaker copy and re-run that passing run, so the same job also runs on every
   push to main, re-verifies each merged PR's signed status, and fails loudly.
   A push run uses the merged commit's copy of the workflow, so a PR that edits
   the workflow is checked by its own copy; Sam's sign-off is the only guard
   there. It
   holds the PR when the receipt says `"requires_apply_first"` or a changed
   migration's header orders apply-first, and then fails unless the head's newest
   `hone/production-apply` status is a success from the trusted creator, lists
   exactly the migrations the PR adds or changes, and carries a signature over
   that head, those versions and that read time that verifies against the pinned
   public key. A new push needs a new signed status. The PR's own ledger and
   migration-state.json are never read as evidence.
7. Merge.

Until Sam's public key is pinned in that workflow, the check holds every
apply-first PR. It is a required check only once Sam adds it to the ruleset
(proposal: `docs/engineering/proposals/production-apply-evidence-rulesets.md`).

A PR whose last event predates #2215's merge has no `production apply evidence`
run; trigger one (a push, or an edit of the PR description) before merging. Operator rule after #2206 (2026-12-11).

## The third sanctioned credential

**Third sanctioned credential: production-apply evidence (#2215, Sam,
2026-12-11).** The `production apply evidence` job of
`.github/workflows/production-apply-evidence.yml` runs on `pull_request_target`
and on push to main (the post-merge detector), and holds that workflow's own read-only token at job level with exactly
`contents`, `pull-requests` and `statuses: read`. It passes the token to its one
step only, through one env entry (`APPLY_READ_TOKEN`). That step reads, GET-only,
compares, git trees, blobs by SHA, the PRs merged by a push, and each head's
`hone/production-apply` statuses. It
trusts only the pinned creator and an ed25519 signature that verifies against the
pinned public key. It uses no secret and no action, checks out nothing, and runs
no repository or PR code. Its shape is pinned in `tests/ci/ci-config.test.ts`;
its behaviour in `tests/ci/production-apply-evidence.test.ts`.
