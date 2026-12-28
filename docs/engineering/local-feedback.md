# Fast local feedback

After `npm ci`, run `npm run verify:feedback` from the repository root. It compares the working tree to the merge base with the production branch. Set `HONE_BASE_BRANCH` for a different remote branch. Use `npm run verify:feedback -- --base HEAD` for uncommitted edits only. The command includes non-ignored untracked files.

It checks changed TypeScript files for syntax and semantic errors under the project configuration, parses changed JS files and prints time to preliminary diagnostics. It selects all changed Vitest unit files, then fills any remaining slots up to 40 with direct and transitive static importers. It reports deferred file counts and runs the selection on two workers. Dynamic imports, deleted modules, source-reading tests and changes outside this graph can require additional tests. A broad change can take longer than a minute.

Exit 0 covers only the diagnostics and tests printed. Exit 2 can mean no focused checks were available. Any nonzero result needs attention. Use `npm run ci:plan -- --json` for required coverage, `npm run verify:changed` for broader checks and `npm run verify:prepush` on the committed tree. All CI and review requirements still apply.
