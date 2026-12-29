# Quick Book search benchmark

Run the normal 200-client checks with `npm test -- tests/eng/ops-search.test.ts`. For the 10,000-client benchmark, run this from the repository root on an otherwise idle machine.

```sh
HONE_SEARCH_BENCHMARK=1 npm test -- --maxWorkers=1 --no-file-parallelism tests/eng/ops-search.test.ts
```

The calendar directory loader reads a deterministic dataset through a local PostgREST fake. The fake applies the studio, archive and paging filters from the request. A same-name archived client and another studio's client must stay outside the result set. This exercises the request shape and calendar projection. Database policies and authenticated access require separate database tests.

The benchmark calls Quick Book’s production ranking function with its 12-result limit. A miss means the target is absent from those results. The supported sample includes preferred names, accents, punctuation, reversed tokens, non-Latin names, phone digits, email and similar names. Fifteen specific queries must rank their labelled target first. The ambiguous first name allows the target anywhere in the first three. Four negative queries must return nothing. Three misspellings have separate scores so a low typo hit rate remains visible without claiming fuzzy matching.

The large run prints aggregate JSON. Quality counts use unique cases. Timing covers three passes of 24 lookups, including a crowded prefix. The first pass is included. Percentiles use nearest rank. The clock covers in-memory matching and sorting only. Directory loading, network, rendering and browser input time fall outside the measurement. Compare runs on the same host and runtime. Machine-dependent timing has no pass threshold.
