# Disposable SQL replay checks

Run these commands from the repository root with Node 24. The test dependency
is pinned separately so the application and its CI install stay unchanged.

```sh
npm ci --prefix tests/replay-sql --ignore-scripts --no-audit --no-fund
node --test --test-concurrency=1 tests/replay-sql/*.test.mjs
```

All inputs are synthetic. Each file creates its own PostgreSQL database using
PGlite. These tests read migration files from the checkout. They never use a
connection string, the network, Supabase credentials or provider clients.
The files use minimal tables and substitute functions for dependencies such
as identity, scheduling and access checks. Each database has one session.
The native concurrent, permission and full-schema suites are still required.

| File | Exercise |
| --- | --- |
| review | Lead email decisions, service role access and one audit event per choice |
| clinical-books | Replayed notes, laser and electrolysis passes, aborted transactions and import audit counts |
| waitlist-portal | Recipient supersession and the previous duplicate hold behaviour, including a late retry |
| commands | Tax, waitlist, calendar, recurring breaks, rolled-back email settlement, duplicate machine readings (7217) and photo binding (7310, 7410) |
| visits | Seeds 6331–6333 against the old commands, the new migration and its reversal |
| demo | Seed 6601 against the old and new signatures, with lead and alert counts after rollback |
| intake | Form and email receipts, terminal status, changed recipient and worker exit |
| import | Atomic history and completion failure, changed paste, wrong actor and receipt replay |

For seed 6506 a child process commits the form and reserves the email in a
temporary file-backed database, then closes the database connection. The test
kills the child before dispatch, reopens the database, checks the original
receipt, simulates dispatch and settles twice. A second restart must show one
settlement and no need to dispatch. This tests a worker failure between
transactions. It does not simulate a database server crash or prove email
delivery. The test removes its own temporary directory on completion.
