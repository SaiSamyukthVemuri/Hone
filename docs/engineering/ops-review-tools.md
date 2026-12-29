# Review overlapping pull requests and rerun offline checks

These tools are optional. Use them from a trusted, full Hone checkout with the repository's Node dependencies. None adds a workflow, changes a runtime path, turns on a provider or grants release approval.

## Compare pull requests

Use a recent Git with `merge-tree --write-tree` and `--no-lazy-fetch` support (tested with 2.56). The live command uses the existing read-only GitHub CLI adapter. It requires the base and head commits in the local repository. For example, refresh the branches and fetch the two PR tips before comparing.

```sh
git fetch --no-tags origin
git fetch --no-tags origin refs/pull/2684/head refs/pull/2685/head
node scripts/eng/overlap.mjs 2684 2685
```

The first two commands fetch Git objects. The analyzer itself leaves the checkout and refs unchanged. It takes 2 to 50 distinct open PRs from the Hone repository, compares all pairs, then reads the GitHub pins again. A missing object, ambiguous merge base, cycle, unavailable PR or observed movement stops the report with exit code 2. A valid report exits 0 even when it identifies conflicts.

For offline comparisons, use `node scripts/eng/overlap.mjs --snapshot pins.json`. The file contains an array of objects. Each requires a unique positive integer `number` and full commit IDs in `base` and `head`. Supply `baseRef` and `headRef` together when comparing stacks by branch name. Without names, the analyzer uses exact commit matches and ancestry. An offline snapshot makes no claim about current GitHub state.

| Field | Interpretation |
| --- | --- |
| `reviewGroups` | Inspect earlier groups first. Parent branches and contained commits take precedence. Groups do not authorize merging. |
| `stacks` | A child's base points at another input. Where the recorded base differs from the current parent, review both tips. The file list includes differences on either side. |
| `exclusivePaths` | Only this PR's change list contains the path. A rename counts as a removal and an addition. |
| `identical` | Both changes have the same before and after file IDs, modes and status at that path. |
| `sameResult` | Different starting versions end with the same file and mode or both remove it. |
| `different` | Both change the path with different results. Git may still combine them cleanly. |
| `included` | Git ancestry puts the numbered head inside the other. A later commit could still reverse the effect. |
| `merge` and `conflictPaths` | Git's pairwise result for the two heads, including inherited conflicts outside their individual file lists. |
| `recheck` | The local CI planner uses the current checkout’s dependency graph and the union of changes, stack differences and conflict paths. Recalculate the plan on the integrated tree and run its required checks. |

Use this to reduce repeat reading. Shared paths alone cannot establish supersession. Even a clean pairwise result can have a behavioral conflict or fail in a larger stack. Keep any separate changes from a partially replaced PR.

## Run the other checks

Run all offline checks in this group with `npm test -- --maxWorkers=1 tests/eng/ops-`. The tests create temporary Git histories, validate synthetic query plans, replay simulated failures and score a small directory. No app server or provider credentials are required.

| Check | What to inspect |
| --- | --- |
| [Database query plans](ops-query-plans.md) | Four real PostgreSQL reads on temporary tables with migrated indexes. Requires an owned, migrated local stack. Check studio and result counts before interpreting scan budgets. |
| [Fault replay](ops-fault.md) | Lost acknowledgements, delayed events, repeated billing events, SMS provisioning recovery and draft retries. Check business effects independently of delivery. |
| [Quick Book search](ops-search.md) | First and top-three matches, misses, negative cases and in-memory ranking time. The optional larger run uses 10,000 synthetic clients. |

For database and authenticated browser runs, follow the local stack isolation procedure in `CLAUDE.md` section 5. Do not use a shared studio, Kappa or hosted data for these fixtures.
