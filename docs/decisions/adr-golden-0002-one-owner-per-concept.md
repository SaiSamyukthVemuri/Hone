# ADR golden-0002: one owner per concept

| Field | Value |
|---|---|
| **Status** | ACCEPTED, 2026-12-07 |
| **Decided by** | Operator directive (golden-path lock) |
| **Enforced by** | `CONCEPT_OWNERS` in `scripts/golden-paths.mjs`, lint rule `hone-golden/one-owner` (`scripts/eslint/golden-one-owner.mjs`), `tests/golden/guards.test.ts` |

## Law

Every concept a golden path depends on (a token hash, an IP reader, a redirect check, a status
type, a charge allowlist) is declared in one file. Every other file imports it.

## How it is checked

- `hone-golden/one-owner` fails lint when a listed name is declared anywhere except its owner.
  The message names the owner and the import to use.
- A name in `retired` was a duplicate whose callers moved. Declaring it again fails lint.
- `recorded` lists copies that predate the rule and wait for an owner decision. The list only
  shrinks: `tests/golden/guards.test.ts` fails when a recorded copy is gone but still listed.
- Adding a concept means adding a row. Moving a concept means changing `owner` in the same
  change that moves the code.

## Open decision

`clientIpFromHeaders` has two recorded copies in the portal sign-in and consent actions. They
read `x-forwarded-for` before `x-real-ip`, which the owner in `lib/rate-limit/public.ts` does not.
Moving them changes the stored IP fingerprint on an auth path, so it waits for the product owner.
