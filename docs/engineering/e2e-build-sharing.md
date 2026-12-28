# Shared Playwright application builds

The CI job graph keeps every existing gate and every test invocation. On a full first attempt, two jobs compile in parallel with validation. Six ordinary shards and the storage lane consume the browser build. The two payment shards and the mobile lane consume the payment build. Each consumer starts a fresh server with the original Playwright config and a separate disposable database. The eight eliminated compilations ran the same Next command at the same revision with the same build inputs within each group.

The production build keeps its own environment checks and Google Fonts guard. Google OAuth and WebKit still compile independently. The native network and exclusive passes retain their existing local build reuse. No database, authentication state, ledger or dependency directory travels with the build.

## Compatibility rules

1. Resolve the guarded server environment from the actual Playwright config. Require the local origin, local Supabase, fake email and the profile-specific Stripe setting. Reject paid signup, dotenv overrides, changed build commands and reuse of a running server.
2. Bind the compressed bytes to the workflow run, first attempt, checked-out commit, lockfile, Node version, platform, architecture, directory and server settings. Browser mailboxes are read per request by the fake email transport. The fake payment ledger uses its own run ID at runtime. Only those per-process fields are omitted from the respective fingerprints. Keep them server-only.
3. Download the producer's numeric artifact ID within this run. Require an exact digest before extracting into a clean directory. Missing, corrupted and mismatched outputs fail the consumer. A failed producer cannot authorize reuse. CI reruns and intentionally unbundled jobs compile locally.
4. Keep archive retention at one day and exclude compiler caches. The contents are synthetic test builds only. Never deploy these archives or restore them in a different run.

## Acceptance

Compare first-attempt full runs using the CI budget and JUnit reports. Charge both producers, all download and unpack times, and the required and optional jobs. Confirm all expected test IDs, projects, skip states, payment shards, native shards and storage cases. Check negative controls in `tests/ci/e2e-bundle.test.ts`. Treat repeated test IDs as leads for investigation. The 65-second signed-URL expiry probe must keep testing actual expiry.

If reuse regresses startup, integrity, runner occupancy or coverage, revert the build-sharing change. The existing server commands and full matrix remain the reference. No external cache service, runner registration, branch protection change or production credential is needed.
