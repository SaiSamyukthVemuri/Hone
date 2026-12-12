Read <pstack>/skills/poteto-mode/worker.md before anything else.

GOAL: The operator wants a read-only audit that questions every big-picture abstraction in the Hone repo (<repo>, Next.js + Supabase + TypeScript) and plans how to cut branches and lines of code by 2-4x, toward extreme simplicity, strict typing and discriminated unions. You audit ONE slice (below). DO NOT EDIT ANY FILE. No git writes. No network. No DB, build or test runs.

Method:
1. Map the slice: list its modules, main exported types and entry points, and who calls them (rg across app/ lib/ components/).
2. For each big abstraction (registry, layered helper chain, state flags, parallel type copies, wrappers, duplicated flows, hand-rolled validators, giant files), ask: does it remove branches or invalid states, or only add indirection? Would one discriminated union, one table, or deletion replace it?
3. Look specifically for: boolean pairs/status strings that should be a DU; if/else or switch chains repeated across files over the same variant; one-caller wrappers and pass-through layers; near-duplicate files or functions; hand-written row types that duplicate lib/types/database.ts; `as` casts and non-null assertions hiding unparsed DB/JSON data; dead exports (rg shows no importer outside tests); long comment blocks that restate history rather than constraints.
4. Measure, don't guess: give real line counts (wc -l) and real counts of branches/callers for each finding.

Return at most 12 findings, ranked by (lines saved x confidence) / risk. Each finding, in this exact shape:
- id + title
- files (path:line for the key spots)
- what it is today, in 2 sentences, with measured LOC and branch/caller counts
- the cut: delete / inline / collapse into DU / table-drive / merge duplicates; show the target type in a 3-10 line TypeScript sketch when a DU or table is the answer
- estimated LOC before -> after (and ratio), with how you estimated
- risk tier T0-T3 (T3 = payment, auth, RLS/security, clinical records, migrations; T2 = shared runtime/booking flows; T1 = app UI/logic; T0 = docs/tooling) and what could break
- confidence (high/medium/low) and what you did not verify
Then: one paragraph naming any abstraction you judged KEEP (earns its place) and why. Then the slice's honest achievable reduction ratio. Keep the whole report under 1,400 words. Comments that explain clinical, security, payment or compatibility constraints must be kept; say so where it limits a cut.
