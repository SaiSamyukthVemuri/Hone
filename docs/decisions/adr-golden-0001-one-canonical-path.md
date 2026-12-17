# ADR golden-0001: one canonical path per user flow

| Field | Value |
|---|---|
| **Status** | ACCEPTED, 2026-12-07 |
| **Decided by** | Operator directive (golden-path lock) |
| **Enforced by** | `scripts/golden-paths.mjs` (`GOLDEN_PATHS`), `tests/golden/registry.test.ts`, `scripts/browser-groups.mjs`, `scripts/classify-changes.mjs` |

## Law

Each flow that must always work has exactly one entry in `GOLDEN_PATHS`. The entry names
the files that own the flow, its formal model, the code that model describes, its one
end-to-end spec, its DB-write test and its fuzz suite. No second list of golden flows exists.

A user action on a golden path reaches the database through one entry point. A new route
that does the same job replaces the old one in the same change. It never runs beside it.

## Why

The audit (`docs/golden-paths/audit-2026-12-07.md`) found the same flow reached through
several commit RPCs, copied token resolvers, and legacy actions nothing called. Each copy
looked green because the tests covered a different copy.

## How it is checked

- `tests/golden/registry.test.ts` fails when a registry entry names a missing file, an owner
  pattern matches no code, a modeled anchor no longer resolves, or an owner change does not
  select the path's end-to-end spec.
- CI selection reads the registry and nothing else. A change to an owner file, or a migration
  that redefines a modeled SQL function, always runs that path's spec. Golden selection only
  adds coverage and never narrows it.
