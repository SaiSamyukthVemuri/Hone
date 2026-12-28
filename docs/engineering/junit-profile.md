# Profile test time and repeated executions

Use Node 24 with this checkout's dependencies. Place the original trusted
`junit-*.zip` artifacts from **one** Actions run in a private directory.
Keep each run and attempt separate. The command reads the archives in memory,
ignores loose XML and emits JSON without test titles, logs or error text.

```sh
node scripts/ci/junit-profile.mjs /path/to/one-run
```

Check the report list against the jobs that ran. Missing archives cannot be
detected from the other archives. This offline tool never selects tests.

- `reportMs` comes from the JUnit root. `testMs` sums executed case durations.
  Parallel workers can make this sum exceed elapsed time. Neither includes the
  whole Actions job. Each report shows the five slowest files and cases.
  Append `--all` to include the complete rankings.
  `position` counts from one inside the XML suite, including skips.
- `sameProject` lists matching cases executed in separate reports. The ID
  hashes the repository test path and title after removing the Playwright
  project prefix. Check the environments, coverage and required gates before
  concluding that two executions test the same behaviour.
- `crossProject` and `nativeAndOrdinary` separate device and flag variations.
  `executedOnceWithSkips` counts matches that only ran in one place.
  `repeatedWithinReport` counts ambiguous names, including parameterized cases.
  These categories can overlap. The later of two timestamped ordinary reports
  on browser shard 1 is labelled `exclusive` by workflow order.

## Two full runs

| Actions run | Executions | Skips | Same-project matches | Ordinary photo cases | Storage photo cases |
| --- | ---: | ---: | ---: | ---: | ---: |
| 52199159875 | 48,146 | 239 | 19 | 212.272 s | 177.324 s |
| 52200442011 | 48,168 | 239 | 19 | 221.021 s | 171.554 s |

The times sum the same 19 Chromium cases across six photo specs in each lane.
The slowest case in both runs exercises real signed URL expiry in
`e2e/fett-photos-thumbnail-recovery.spec.ts`. Its 65-second wait crosses a
60-second boundary. Preserve that behaviour. The storage job also ran eight
database cases skipped elsewhere. In both runs the 24 native 3G cases executed
only once and the five exclusive cases were disjoint. These measurements show
where to investigate. They do not establish recoverable wall time.
