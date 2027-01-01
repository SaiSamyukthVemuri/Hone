# Check a studio recovery against its database snapshot

Follow photo-recovery.md first. Run immediately on the restricted host after verifying the receipt and checksums. Use a disposable offline database restored to the matching point and an authorized read-only connection. Confirm full visibility of all three tables, including archived rows. Filtered results cannot prove completeness. Never run with an application user's session.

Set STUDIO_ID to the same lowercase UUID used during recovery. Set PGDATABASE and the normal libpq connection settings to the isolated restore. Use a private, encrypted scratch parent and turn off command tracing. From the repository root run in Bash

    set -o pipefail
    psql -XAtq -v ON_ERROR_STOP=1 -v studio="$STUDIO_ID" -f scripts/ops/photo-recovery/inventory.sql |
      STUDIO_ID="$STUDIO_ID" node scripts/ops/photo-recovery/reconcile.mjs /private/scratch/new-drill/verified

Do not save the intermediate JSON or send it to logs. Record only aggregate output, snapshot receipt reference, matching database recovery point, elapsed time and exit status in the restricted drill record. Check both sides of the pipe. The command accepts one studio up to 32 MiB of JSON.

* Zero means expected originals and portraits agree by path and byte count, including archived treatment photos. Matching optional thumbnails are counted separately. This presumes the previous verified recovery and an unmodified directory. It does not establish consent or authorize import.
* Two means a discrepancy or no matched record. A queued deletion or upload reservation with lingering bytes requires review. Missing optional thumbnails are fine. Investigate source loss, wrong snapshot time and disabled portrait coverage before accepting recovery.
* One means invalid input, unsafe layout, empty inventory or failed read. Treat any other nonzero pipeline status as a failed drill.

On any failure quarantine the scratch output. Never remove originals based on this report. Reconcile with the current deletion register and consent separately. Archived files must remain archived even on a clean comparison. Dispose of scratch data after authorized review.
