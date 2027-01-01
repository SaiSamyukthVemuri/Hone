# Freshbos (vendored)

- Upstream: https://github.com/wesbos/freshbos
- Pinned commit: `80e65030bbfa26f36030f5687bbed747009303db` (merge of PR #358, 2026-12-18)
- Licence: MIT, `Copyright (c) 2026 Freshbos contributors` (full text in `LICENSE` beside this file)
- Third-party code inside the copied files: none. The copied files import nothing outside themselves
  except each other. Freshbos's Noto Sans font (SIL OFL 1.1) and its npm dependencies are not copied.

Every copied file starts with an `@license MIT` block naming its upstream path and what changed.
The body is kept as upstream wrote it, so Hone's no-comments lint rule is switched off inside
those files only. To update: re-copy from a newer commit, keep the header, re-run
`tests/lib/vendor/freshbos` (Freshbos's own tests) and `tests/lib/practice-finance`.

| Hone file | Upstream file | Change |
|---|---|---|
| money.ts | src/shared/money.ts | none |
| business-minor.ts | src/shared/business.ts | excerpt: toMinor, fromMinor |
| expense-duplicates.ts | src/shared/expense-duplicates.ts | import path only |
| csv.ts | src/client/lib/csv.ts | none |
| file-storage.ts | src/server/file-storage.ts | none (R2 interface unused) |
| export-range.ts | src/client/pages/expense-export.tsx | excerpt: date presets |
| schedule.ts | src/server/recurring/recurring.ts | excerpt: pure schedule functions |
| receipt-normalize.ts | src/server/ai/receipt-scan.ts | excerpt: prompt, schema, normalizer; provider layer dropped |
| ../../../components/practice-finance/vendor/decimal-input.tsx | src/client/components/decimal-input.tsx | none |
| ../../../components/practice-finance/vendor/camera-capture.tsx | src/client/components/camera-capture.tsx | Hone button classes, inline icon |
| ../../../tests/lib/vendor/freshbos/money.test.ts | src/shared/money.test.ts | runner import, paths |
| ../../../tests/lib/vendor/freshbos/expense-duplicates.test.ts | src/shared/expense-duplicates.test.ts | runner import, paths |
