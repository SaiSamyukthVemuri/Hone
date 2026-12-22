# Local DB testing by migration risk class

On-demand reference, moved out of the auto-loaded `CLAUDE.md` (HON-143 instruction audit). Read it before a DB reset
or a DB test run.

**Scope: only your own isolated local stack.** Everything below assumes a stack you own and have verified as the
run-scoped target (`CLAUDE.md` §5 *Local test-stack isolation*: source SHA, project/container, API and SQL endpoints).
Never query, reset or exec into another lane's stack, and never use another stack to answer a question about your
own tree: a task that must run without a database is proved from the repository, not from someone else's database.

## Before a rehearsal: the preflight

```bash
node scripts/ops/rehearsal-preflight.mjs --target local --workdir <folder that holds supabase/config.toml>
node scripts/ops/rehearsal-preflight.mjs --target restore-drill
```

Read-only: it pulls no image, starts no container and deletes nothing. It reports the first check that stops the run,
each pinned image with its registry, digest and cache state, free disk against the need, busy ports with the stack that
holds them, and what the last run left behind. `READY` exits 0, `HOLD` 1, `NOT CHECKED` 2.

- Images and digests come from `.github/supabase-image-digests.json`; the registry is the one this start will use
  (`public.ecr.aws`, or `ghcr.io` where `SUPABASE_INTERNAL_IMAGE_REGISTRY` says so, as in CI). `--exclude` takes the
  same list as `supabase start -x`; the default is the CI database lane's. Postgres, Realtime and Storage are always
  listed, because the start pulls them even when excluded. An image that is not cached is pointed out, not refused.
- The disk need is 30 GiB kept free, the shared test host's floor, plus 512 MiB for the run: a run that began just
  above the floor once stopped halfway. On another machine pass `--keep-free-gib`. The size of images still to download is not known, so it is not counted.
- `HOLD at running` means a restore drill started from your account has not ended yet. Wait for it.
- `HOLD at cleanup` names what is left. Find its owner first; never clear another lane's stack.

## Validation by migration risk class

1. **Privilege-only / comment-only / metadata-only** — source-contract test,
   focused DB privilege test, one fresh DB reset, migration-state guards.
   No full unit suite.
2. **Additive function/RPC** — focused DB behavioural tests, affected
   application tests, typecheck, one fresh DB reset. No full unit suite unless
   shared runtime code changed.
3. **Table / trigger / RLS / destructive / payment** — focused DB tests,
   affected unit tests, one full unit suite, broader CI as appropriate.

One fresh DB reset per migration head, maximum. Use the **pinned** CLI:

```bash
npx --yes supabase@2.102.0 db reset --local
```

A newer CLI's `db reset` strips Data-API grants; every authenticated query then
fails at the privilege layer and it looks exactly like an application bug.
Confirm `has_table_privilege(...)` before trusting a failing lane.

## When a browser test fails

Every Playwright configuration writes `failure-summary.md` into the run's output folder (`test-results/` unless
`--output` names another). For each failure it gives the commit, browser and screen, failed step, expected and actual
result, screenshot name and the command to run that test again. It is written only when something failed or passed on a
second try. Start your own stack first (above), then run the command.

The summary is safe to paste: it leaves out tokens, cookies, request bodies, typed text, call logs and traces. Compared
objects are named, not printed. For those, open the trace beside it. The screen size is the project's default; a spec
can set its own, so the picture's real size in pixels is given too. Code: `e2e/reporters/`.
