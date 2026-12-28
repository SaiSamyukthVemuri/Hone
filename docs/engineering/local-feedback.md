# Fast local feedback

After `npm ci`, run `npm run verify:feedback` from the repository root. It compares the working tree to the merge base with the production branch. Set `HONE_BASE_BRANCH` for a different remote branch. Use `npm run verify:feedback -- --base HEAD` for uncommitted edits only. The command includes non-ignored untracked files.

Changed-file TypeScript syntax and semantic checks and JS parsing run alongside test discovery. The first timing reports these diagnostics. Vitest starts only if they pass. It selects all changed unit files, then fills any remaining slots up to 40 with the original static importers first, followed by additional importers and tests that name affected source files. It follows transitive imports, including JS imports that resolve to TypeScript, and uses up to four workers within the available CPU count.

| Exit | Meaning |
| --- | --- |
| 0 | The printed focused checks passed. Full CI still applies. |
| 2 | No checks available, deferred tests, or incomplete mapping. Review the printed paths and run full verification. |
| Other nonzero | A check or command failed. Vitest failures retain the child exit code, which can also be 2. |

Deleted or unmapped files, shared settings, lockfiles and test infrastructure can require checks beyond this command. A broad change can take longer than a minute. Runtime imports, computed file reads and changes to downstream types can escape static analysis. Use `npm run ci:plan -- --json` for required coverage, `npm run verify:changed` for broader checks and `npm run verify:prepush` on the committed tree. All CI and review requirements still apply.

## First hosted result

Open the last step of the records pre-flight job for a non-documentation PR. It compares the committed merge checkout to its first parent and reports changed TypeScript diagnostics and JavaScript parsing errors. It ignores untracked files and never launches a second copy of the unit tests. Unchanged files can still break through a downstream type dependency, so the full typecheck, build and test checks remain mandatory. A diff without TS or JS prints that no diagnostics apply. A failed ledger check stays failed even if diagnostics pass.
