# Six-runner browser allocation

This candidate changes only the ordinary extended Chromium pass in PR and push CI. Targeted groups, the five exclusive cases, the 24 native cases, Google, payment, storage, mobile and nightly keep their existing execution rules.

## Evidence

The reviewed snapshot came from the six ordinary JUnit reports in Actions run 52200442011. It covers 1,340 ordinary case entries in 214 files. On the separate run 52211328835, replay reduced the busiest runner's sum of file timings from 1,079.320 to 753.969 seconds. The two browser workers overlap. These sums do not measure wall-clock time. Count discovery overhead and the actual worker finish times when deciding whether to keep the new schedule.

## Coverage and rollback

The classifier job chooses one plan digest for every worker from the same Git tree. A changed browser test, helper under e2e, Playwright config, package metadata or matrix size selects Playwright's original full partition for everyone. A consumer cannot choose its own fallback. Every worker rediscovering the suite must agree with the snapshot on the exact inventory, shard count, file assignments and test names. Playwright then lists its actual selection with the same file and grep filters used for execution. A mismatch fails the job. The exclusive pass still runs if ordinary tests fail.

Do not infer success from the count of tests alone. Compare complete JUnit multisets including projects, skip states, duplicate titles and the independent native pass. Revert this scheduling change on a mismatch or a persistent runtime regression. No protection setting needs to change.

## Refresh

Create one reviewed snapshot from one successful first-attempt full workflow. Discover Playwright with `--list --reporter=list --grep-invert @exclusive`. Use the ordinary XML only, excluding the separate native and exclusive reports. Run `node scripts/ci/browser-shard-plan.mjs plan LIST XML...` and replay on an independent matching pass. Use the exact output bytes including the final newline. Update the reviewed source tree hash and snapshot digest together with the fixture and repeat the inventory and negative checks. Never let individual runners update the schedule while a matrix is running.
