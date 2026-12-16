# Machine contract publication record, 2026-12-09

Record only. This follows [the 2026-11-18 record](machines-publication-record-2026-11-18.md), which is left
as written. Nothing here registers a machine for any studio or authorizes any further publication.

## What happened

The owner published the two remaining Junior 3G v3 contracts to production under a per-change approval, from the
clean production commit `58648dd2021b44048d2d99d39bc31e5440d83343` (declared hosted migration max 0432), with the
hosted runner (`scripts/publish-machine-contracts-hosted.mjs`) and the plan below. #1780 (`0c74c3756`) had
lifted the catalogue holds on these two modes on 2026-12-08.

- Plan sha256: `361c1a4e8f58ded1b63cded56de8491a43d6023b79d9cab5543968e817a00030` (13 planned contracts).
- Approval token sha256: `c17085453749256be1831d42c433b43e6eee3d534a8f29eb256512185af88e69`.
- Runner receipt: `docs/production/hosted-publication-receipts/c17085453749256be1831d42c433b43e6eee3d534a8f29eb256512185af88e69.json`,
  committed byte for byte as the runner wrote it. It holds a fingerprint of the project reference, not the reference.
- Result: status `complete`; two published, `dectro-apilus:junior-3g@3:thermolysis` and
  `dectro-apilus:junior-3g@3:omniblend` (4 fields each); the other 11 planned contracts returned 0 inserted fields
  and are recorded as unchanged; no partial run, nothing not attempted, no read-back mismatch, nothing unreadable.
- The token declared 11 existing rows, matching the 10 contracts of 2026-11-18 plus `dectro-apilus:xcell-pur@1:multiplex`
  (receipt `6355db77…`, 2026-11-25).

## Read-back (read-only, after the run)

- `machine_profile_mode_contract` holds 13 `dectro-apilus:%` rows: Senior 3G v3 flash, microflash, multiplex, blend,
  omniblend, multiblend and electrolysis; Junior 3G v3 flash, blend, electrolysis, thermolysis and omniblend; and
  xCell Pur v1 multiplex.
- `machine_profile_field_contract` holds 4 fields each for Junior 3G v3 thermolysis and omniblend.

## Target binding note

On the owner's machine the usual `supabase link` was interrupted, so the checkout's `supabase/.temp/project-ref` was
copied from another local checkout of the same production project. The runner checks that this file, the hosted URL,
the token and the service key's ref claim all name the same project (`key_binding: jwt_ref_claim`), and the
receipt's project-ref fingerprint equals the one in the 2026-11-18 and 2026-11-25 receipts.

## Not established by this record

- That a studio's Junior 3G mode picker now offers Thermolysis and OmniBlend: that served check needs a registered
  Junior 3G unit and is the owner's own look.
- Registration of any machine for any studio, and physical acceptance of a studio's own unit against the manual
  edition and firmware: separate acts and gates.
- The project kind and migration head are asserted by the approval token (the approver's separate read-only check),
  not proven by the runner; the receipt says so itself.
