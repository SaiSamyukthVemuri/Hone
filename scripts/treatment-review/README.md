# Hone treatment review

Offline engineering preview. All four panels run on fixtures. No app route,
database client, network integration, payment operation or production flag.
Changing panels resets edits. Never use patient data in this tool.

From the repo root with dependencies installed, run

```sh
npx vitest run tests/lib/treatment-review
node scripts/treatment-review/build.mjs > /tmp/hone-review.html
node scripts/treatment-review/check.mjs /tmp/hone-review.html
```

Open the generated HTML locally. Set CHROME_PATH if using a local Chromium.
To test OCR, supply a trusted, cropped, synthetic PNG as the optional argument
to build.mjs before redirection. This requires a local Tesseract with English
data. The output embeds the transcription, never the photograph. Delete the
file after testing. The smoke check expects the demo readings in capture.ts.

## Review cases and integration boundaries

1. Intelligence pairs the latest two finalized visits per area and side.
   Filter to changes and inspect the single-visit area. Use authorized
   existing history only. Validate chart access, corrections and source links
   before mounting alongside Before Today. Avoid another dashboard query.
2. Capture only recognizes the five-line Senior 3G Thermo Flash fixture.
   Change the percentage to 132 or duplicate Pulse. Confirmation must clear.
   The real profile remains blocked. No device approval, calibrated confidence,
   clinical limits or physical accuracy is implied. Collect consented machine-only
   test images across lighting and firmware, measure exact per-field accuracy,
   then review the held catalogue and native validator before any chart wiring.
3. Claims consumes a subset of #2478 at 7ae2814e32. Check its draft missing
   keys and approval window, then switch to denial. Recheck compatibility on
   the integrated head. Preserve server permissions and the server's missing
   list. No coding inference, coverage decision, appeal or submission.
4. Metrics takes one row per studio for adjacent completed seven-day periods,
   including churned studios. Supply approved founder-only aggregates, current
   paid monthly amounts by currency, deduplicated finalized charts and active
   editing seconds. Collect timing separately before making any savings claim.
   Exclude internal and test cohorts. Retention here measures repeat charting,
   not subscription renewals.

These helpers use deterministic rules. No model, provider or secret is required.
Keep separate from current releases. Review as a branch. Run the full Hone
gates before a PR and repeat authorization and browser tests on any future
application wiring. Reverting this change removes only new files.
