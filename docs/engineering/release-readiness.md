# Release readiness view

One read-only view of what a pull request still lacks before a release, at its
exact commit. It runs on the operator's machine with the operator's own `gh`
login. It is not part of the app or of any workflow, and it holds no credential.

```bash
npm run eng -- readiness 1234                  # one or more pull requests
npm run eng -- readiness                       # every pull request with an evidence file
npm run --silent eng -- readiness 1234 --html > readiness.html
npm run --silent eng -- readiness 1234 --json
```

It cannot approve, merge or write anything. The page goes to standard output, so
saving it is your choice. An empty list of open items is not approval: the merge
rules in `CLAUDE.md` section 4 still decide. The exit code is `0` when
everything could be read and `3` when something could not. It never says whether
a release may go ahead, so do not chain a merge to it.

## Where each item comes from

| Item | Source |
|---|---|
| Pull request, checks, browser checks | GitHub, at the head commit, with the required checks read from the branch rules |
| Codex review, earlier findings | The same reader as `npm run eng -- status` |
| Release receipt | `docs/production/pending-releases/<PR>.json` at the head commit, compared with the changed files |
| Migrations | The receipt, `docs/production/migration-state.json`, and the `production apply evidence` check |
| Other reviews, staging, rollback, owner acceptance, production authorization, blockers, engineer, next decision | The evidence file, written by hand |

Two answers can differ from `eng status`. When a workflow ran more than once at
a commit, only its newest run counts here, and every check of an older run is
dropped, so a cancelled run cannot hold the release back. And checks are not done
until every required one has started. Earlier findings stay open because this
view cannot see whether a review thread is settled.

- Browser checks say Passed only when a browser test ran and passed. When CI
  skipped them all, they say Not needed. The `browser e2e (local stack)` check
  alone proves nothing, because it also succeeds when no browser test ran.
- The Codex review is read from its verdict or from the state Codex keeps in its
  own summary comment. That comment is never counted as a request.
- A migration production already has must not change. Editing, removing or
  renaming one, or adding a second file with its number, shows as not passed.

## The evidence file

One file per pull request, `~/.hone/release-evidence/<PR>.json`, or another
folder with `--evidence <folder>`. Keep it outside the repository: the repository
is public, and committing evidence to the pull request would change the commit it
describes.

```json
{
  "pr": 1234,
  "engineer": "Booking engineer",
  "next_decision": { "commit": "<40 characters>", "text": "Owner to choose the release day" },
  "blockers": [{ "commit": "<40 characters>", "text": "Staging has no test card yet" }],
  "evidence": {
    "other_reviews": { "commit": "<40 characters>", "result": "passed", "by": "Privacy reviewer", "at": "2026-12-22" },
    "staging": { "commit": "<40 characters>", "result": "not_passed", "by": "Booking engineer", "at": "2026-12-22T15:00Z", "note": "Step 3 failed" },
    "rollback": { "commit": "<40 characters>", "result": "passed", "by": "Booking engineer", "at": "2026-12-22" },
    "owner_acceptance": { "commit": "<40 characters>", "result": "passed", "by": "Owner", "at": "2026-12-22" },
    "authorization": { "commit": "<40 characters>", "result": "not_needed", "by": "Coordinator", "at": "2026-12-22", "note": "Routine change under the standing rule" }
  }
}
```

- With `--evidence`, a folder that does not exist stops the command with exit code `2`.
- Every part is optional. A missing one shows as not recorded.
- `result` is `passed`, `not_passed` or `not_needed`. `not_needed` must say why in `note`.
- Evidence for any other commit shows as out of date. A blocker for another commit stays open until someone removes it.
- A file with a mistake is not used at all, and the view names the mistake.
- A change with a migration cannot be recorded as needing no authorization. When
  the changed files cannot be read, that shows as not known.
- The view repeats what the file says. It does not check that the named person said it.
