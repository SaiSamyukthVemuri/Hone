# Local DB testing by migration risk class

On-demand reference, moved out of the auto-loaded `CLAUDE.md` (HON-143 instruction audit). Read it before a DB reset
or a DB test run.

**Scope: only your own isolated local stack.** Everything below assumes a stack you own and have verified as the
run-scoped target (`CLAUDE.md` §5 *Local test-stack isolation*: source SHA, project/container, API and SQL endpoints).
Never query, reset or exec into another lane's stack, and never use another stack to answer a question about your
own tree: a task that must run without a database is proved from the repository, not from someone else's database.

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
