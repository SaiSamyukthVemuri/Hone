# Reserved migration numbers

One empty marker file per reserved number, named with the four-digit number (for example `0333`).

A number is reserved when it is claimed for work that is not in this tree yet, so its absence below a higher migration is not a hole.
`scripts/migration-state.mjs` reads this directory through the same validation as the array in `migration-state.json`
(`reserved_unallocated_above_hosted`): an above-hosted reservation must be strictly above the hosted max and below the repo max, and must have no
repo file. A number declared both here and in the array is invalid.

- **Add** a marker in the change that records the claim.
- **Remove** a marker in the same commit that adds the migration file for that number, and only that marker. A marker left beside its
  migration file fails the migration-state checks.

## When an approved apply passes an existing reservation

Keep the original empty marker. Record the version in the sorted `held_markers_below_hosted` list
and explicitly list it as unhosted under `hosted_out_of_order`. This preserves the claim while
the version is below the new hosted maximum. The validator rejects missing markers, missing gaps,
duplicate declarations, versions already applied or present in this tree and invalid files.
A marker alone never creates a declaration or an approval.

When the migration file eventually arrives, remove that marker and its matching held-list entry
in the same reviewed change. Keep the unhosted declaration until an actual apply is verified.
