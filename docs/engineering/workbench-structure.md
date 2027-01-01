# Check dependencies and TypeScript patterns

Run from the root of a trusted Hone checkout with the application dependencies installed. Install the additional tools once in their own directory. The checks do not install packages, edit source files or post review comments.

```sh
npm ci --prefix scripts/eng/workbench --ignore-scripts --no-audit --no-fund
node scripts/eng/workbench.mjs architecture
node scripts/eng/workbench.mjs patterns 'app/(app)/settings/availability/AvailabilityClient.tsx'
node scripts/eng/workbench.mjs audit --json
```

Each command accepts zero or more repository-relative `.ts` and `.tsx` paths under `app/`, `components/` or `lib/`. Omit the paths for all three roots. Quote paths with brackets or parentheses. Add `--json` to return an array of tool reports. The combined audit also runs the React Doctor rules.

Findings are advisory. Exit code 2 means the command failed, for example because a binary was unavailable or coverage was incomplete. The tools use the local checkout, including uncommitted files. A scan does not establish CI or release status.

## Dependency checks

Dependency-cruiser resolves relative imports and the `@/` alias using Hone's TypeScript config. The rules flag direct dependencies between these groups.

| Importer | Target to review |
| --- | --- |
| Appointment, billing, booking, calendar, charting, clinical note, clinical record, payment, session and Stripe libraries | Modules under `app/` |
| Charting, clinical notes and clinical records | Billing, payments and Stripe |
| Billing, payments and Stripe | Charting, clinical notes and clinical records |
| Booking | Charting, clinical notes and clinical records |

Explicit type-only imports are excluded. A focused scan reports findings on the selected importers. To inspect incoming dependencies after moving a module, scan all three roots. The rules cannot prove indirect or dynamically computed dependencies are safe.

## Pattern checks

| Rule | What to verify |
| --- | --- |
| `studio-today` | Slicing a fresh UTC timestamp to get the date can disagree with local time around midnight. Use `todayInTz` for a studio-local day. This check covers scheduling and session folders. |
| `typed-amount-cents` | A floating-point conversion can accept a partial amount or round incorrectly. Check prior validation and prefer an existing integer parser such as `parseCadAmountToCents` where applicable. |
| `formatter-per-row` | A formatter constructed inside a map can be reused if the locale, currency and time zone stay constant across rows. |

These checks match code syntax. They do not infer the intended time zone, follow variables through assignments or measure an interaction. Inspect the reported line before changing it.

Run `npm test -- --maxWorkers=1 tests/eng/workbench-structure.test.ts` with the additional tools installed to include the synthetic checkout. It exercises all four dependency rules, the three code patterns, permitted alternatives and a type-only import.
