# Replay browser shard assignments

This local experiment leaves the required workflow unchanged. Use the ordinary
Chromium pass from two successful extended runs on the same test inventory and original width (three or six shards).
Download the `junit-playwright-shard-*` artifacts into separate directories.
Keep one ordinary Playwright XML report per shard in each directory. Exclude
the separate single-worker `@exclusive` report and the supplemental 3G pass.
Confirm each set comes from one complete run. Use only trusted timing inputs.

From the repository root, run these commands with a locally configured test
environment. Discovery uses Playwright's list mode. It starts no browser.

```sh
set -eu
tool=scripts/ci/browser-shard-plan.mjs
dir=$(mktemp -d)
npx playwright test --list --reporter=list --grep-invert @exclusive > "$dir/list"
node "$tool" plan "$dir/list" training/*.xml > "$dir/plan.json"
sha=$(shasum -a 256 "$dir/plan.json" | cut -d' ' -f1)
node "$tool" replay "$dir/list" "$dir/plan.json" "$sha" held-out/*.xml
for i in $(seq 1 "$(node -p 'require(process.argv[1]).shards.length' "$dir/plan.json")"); do
  node "$tool" shard "$dir/list" "$dir/plan.json" "$sha" "$i" > "$dir/specs-$i"
  npx playwright test --list --reporter=list --grep-invert @exclusive \
    --test-list "$dir/specs-$i" > "$dir/list-$i"
done
grep '^  \[chromium\]' "$dir/list" | sort > "$dir/expected"
cat "$dir"/list-* | grep '^  \[chromium\]' | sort > "$dir/actual"
diff -u "$dir/expected" "$dir/actual"
```

Create one plan and share the same bytes and pinned digest with all consumers.
Each reader verifies the inventory and complete, disjoint file membership.
Stop the experiment on any mismatch. Keep the existing Playwright split in CI.

The planner assigns each file in descending historical test duration to the
lightest shard. Replay compares sums of test milliseconds. A positive
`heaviestDeltaMs` means the proposed heaviest shard has more work. The metric
excludes queue, setup and worker scheduling. Validate on separate hosted runs
before using a different assignment for required checks.
