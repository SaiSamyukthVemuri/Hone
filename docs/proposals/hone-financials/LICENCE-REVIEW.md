# Licence and dependency review

- **Freshbos** is MIT (`Copyright (c) 2026 Freshbos contributors`). MIT allows copying and changing the code
  in a closed product if the copyright and permission notice go with it. Done by: the full licence at
  `lib/vendor/freshbos/LICENSE`, an `@license MIT` header naming the upstream file and commit in every copied
  file, and `lib/vendor/freshbos/UPSTREAM.md`. Keep these when files move.
- **Copied files import no third-party packages.** No new npm dependency was added to Hone. The ZIP export
  uses `jszip`, already in Hone's `package.json`.
- **Not copied:** Freshbos's Noto Sans subset (SIL Open Font License 1.1, would need `OFL.txt` shipped) and
  every Freshbos npm dependency (better-auth, TanStack, drizzle, zod, lucide-react and the rest).
- **Receipt prompt text** is part of Freshbos's MIT-licensed source and carries the same notice.
- No licence advice beyond this mechanical check; a lawyer's review is only needed if Hone changes its own
  licensing model.
