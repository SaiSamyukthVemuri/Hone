# Hone engineering workbench

The workbench helps agents check assignments before editing and gives OPS a view of selected pull requests. Run commands from the root of a trusted Hone checkout on Node 24 with the normal dependency install. Use synthetic data for diagnostics. No command writes to GitHub, runs a migration, initiates a charge, sends a message, merges or deploys.

## Before editing

Use the same short task identifier for the same outcome. Different changes under one Linear issue can have separate task names. Quote file paths containing brackets or parentheses. End a directory path with a slash.

~~~sh
node scripts/eng/workbench.mjs agents
node scripts/eng/workbench.mjs check HON-73-shards scripts/browser-groups.mjs
node scripts/eng/workbench.mjs claim build-1 HON-73-shards scripts/browser-groups.mjs
node scripts/eng/workbench.mjs pulse build-1
node scripts/eng/workbench.mjs finish build-1
~~~

The registry lives under the common Git directory. Linked worktrees share it. To coordinate separate clones, set HONE_ENG_REGISTRY to the same absolute private directory outside the checkouts, on a filesystem with atomic directory creation and rename. Each agent must opt in. Inventory shows the last recorded branch, revision, task, paths and time. It cannot discover unregistered chats or other machines. Use short identifiers without client data. A pulse updates the timestamp and revision on the owning branch. After four hours an entry is marked stale and remains visible until finished.

A check compares case-insensitive task names and literal, case-sensitive paths. A claim repeats the check under a short local lock. A duplicate exits 1 without saving the claim. Review intentional sharing with the owner before using --shared on a new claim. It never overwrites an existing ID. If a writer crashes, inspect assignments.json and confirm no writer is active before removing the empty writing directory. A damaged registry, bad input or missing tool exits 2. The files are coordination notes for trusted collaborators. They confer no authority.

## Local diagnostics

Install the pinned development tools separately. Hone, the application lockfile and the shared CI jobs have no dependency on this install.

~~~sh
npm ci --prefix scripts/eng/workbench --ignore-scripts --no-audit --no-fund
node scripts/eng/workbench.mjs audit
node scripts/eng/workbench.mjs audit 'app/(app)/calendar/CalendarFindTime.tsx' --json
npm test -- --maxWorkers=1 tests/eng/
~~~

See [architecture and pattern rules](workbench-structure.md) and [React checks and Chrome traces](workbench-performance.md). The full audit runs all three source analyzers in sequence. Advisories exit 0. Incomplete analysis exits 2. Keep the existing verification plan and all required tests.

## OPS review

Use a selection of 1 to 50 open Hone PRs. Live mode uses the existing GitHub CLI reader. It reads current PRs, files, checks, reviews and comments, then checks the branch tips again. It does not poll. Keep generated reports private and out of the repository.

~~~sh
work="$(mktemp -d)"
node scripts/eng/workbench.mjs queue 2670 2689 --json > "$work/queue.json"
node scripts/eng/workbench.mjs check HON-109-example lib/supabase/queries.ts --queue "$work/queue.json"
node scripts/eng/workbench.mjs queue 2670 2689 --html > "$work/review.html"
~~~

The optional --queue flag on check and claim compares the proposed paths with the PRs in a saved JSON queue. Inspect its generation time and regenerate it after movement. Unobserved work and other PRs remain out of scope.

For offline use, pass --snapshot pulls.json instead of numbers. Supply an array with number, title, draft (boolean), head, base (full commit IDs), headRef, baseRef (branch names) and files (repository paths) for each PR. Offline input cannot supply positive CI or review evidence. For example, use this for a separate conflict analysis with the existing overlap tool when that change is present in the checkout.

~~~sh
node -e 'console.log(JSON.stringify(require(process.argv[1]).rows))' "$work/queue.json" > "$work/pulls.json"
node scripts/eng/overlap.mjs --snapshot "$work/pulls.json" > "$work/pairs.json"
node scripts/eng/workbench.mjs queue --snapshot "$work/pulls.json" --overlap "$work/pairs.json" --html > "$work/offline.html"
~~~

Live mode reads the latest 100 production-apply workflow runs once per queue. It looks for the newest matching pull request number, head, base and branch names in the workflow's PR associations. Missing associations or runs outside this window leave production evidence unknown. Documentation-only changes may skip records preflight. The stable browser check remains required.

The overlap import is optional and requires matching full revisions for the entire selection. Without that report, Git conflicts are unchecked. File overlap and Git ancestry never automatically supersede a PR. A partial replacement needs an explicit note preserving the remaining changes.

Use --plan plan.json for a private array of OPS decisions. Each entry names a number and full head. Add a hold string for a pause or partial replacement, an after array of objects containing number and head for review order, or a supersededBy object containing number and head for an explicit whole-PR replacement. All related PRs must be in the input. Stale references, duplicate entries or cycles stop the report. No instructions are written back.

Parents appear before dependent changes. A hold or conflict takes priority over the draft label. ACTION calls out failing checks or new findings. UNKNOWN indicates missing evidence. OPS_REVIEW means the observed checks and reviewer evidence warrant human review. It never authorizes a release. Confirm scope, holds, reviewer threads, privacy and quality reviews, CI, acceptance and release records on the current revision. Existing delivery rules and priority work remain in effect.
