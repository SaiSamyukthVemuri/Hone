# Review a document on this device

The four readers are off by default. Review them together because they use the same browser worker, local assets, confirmation step and accuracy checks.

| Where | What to check |
| --- | --- |
| Settings → Import, operator with owner access | Select Paper cards with an empty draft. Add individual handwritten values from one card or read labelled print. Check the original before preparing a single import row. Preview and import remain separate. |
| Chart → Machine readings, treatment editor | Scan one labelled Senior 3G or Junior 3G display matching the selected machine and mode. Include model, mode and units. The reader shows the source of each value and cannot enter chart data. |
| Books → Add expense, owner | Scan a paid receipt with explicit currency. Check the original before filling the new draft. Edits take precedence. Attachments, saving, duplicate detection and accounting rules remain separate. |
| Client → Billing, owner with available billing | Read one insurance document and check the labelled identifiers, dates, quantity and unit. This preview has no upload, coverage, submission or claim action. |

For a handwritten value, choose the field and position the band on one line. Crop out existing labels and adjacent columns first. Review the line beside the source crop, correct it if needed, then choose Add checked line. If the reader cannot corroborate a suggestion, type that line in Document text. For print, use a clear, upright JPG or PNG of one block with one field per line. Type corrections directly, then select Check fields. Corrections discard prior confirmation. Close and clear before switching documents.

## Local verification

Use a clean checkout with the locked dependencies and Chromium. Keep the builds isolated from customer and hosted data.

```sh
node scripts/document-review/prepare.mjs
node scripts/document-review/evaluate.mjs
npm test -- --maxWorkers=1 tests/lib/document-review tests/components/document-review
NEXT_PUBLIC_HONE_DOCUMENT_REVIEW=1 npm run build
```

Set CHROMIUM_PATH for a system Chromium executable. Set HONE_OCR_SMALL_RUNNER=1 on a memory-limited host to restart Chromium between the print and handwriting checks. The preparation script downloads public binaries and weights, verifies pinned SHA-256 digests and stages assets in an ignored directory. An optional first argument names a private cache directory keyed by digest. Do not commit the assets. Build assets before the flagged application. Default builds require no downloads.

The evaluation runs the actual React reader, production worker policy and local models against synthetic images on a loopback server. A synthetic HTTP-only cookie stands in for the signed-in session required by Hone’s middleware. The evaluation checks all six machine modes, exact field values, unexpected fields, rejected readings, clearing, confirmation and network activity. It prints elapsed times including model startup. Handwriting fixtures include one italic word and eight synthetic pen drawings. The four additional drawings measure how often the reader declines to guess. The check requires every suggestion to match and allows at most one manual entry on those four. A manual entry is reported separately from exact matches. These fixtures cannot establish accuracy on real handwriting. Do not put real paperwork or transcripts in this tool.

## Review boundaries

- Printed forms use Tesseract LSTM English. For handwriting, the reader compares Tesseract’s line and word readings. If usable readings disagree or score below 80, it checks them with the quantized Xenova conversion of Microsoft TrOCR Small Handwritten via Transformers.js. It discards unsupported guesses. An OCR score is a heuristic, never a guarantee. The first read loads assets on demand. Expect about 8 MiB of print assets and up to 93 MiB more for TrOCR. Limit one active reader per loaded tab. A timeout, cancellation or failure terminates the worker. Manual entry remains available.
- Senior 3G supports Thermo Flash, MicroFlash, MultiPlex and Electrolysis. Junior 3G supports Flash Thermo and Thermolysis. A missing or ambiguous required reading withholds the whole screen. This cannot validate a setting for treatment or change the available machines.
- Insurance headings and labelled fields are suggestions. Document review does not depend on pending Claims code. Use the original whenever checking identities or dates. Do not treat submitted claims, coverage or amounts as confirmed from this preview.
- The image stays in memory. Local model requests use the existing same-origin session and refuse redirects. Confirmed fields can enter the existing forms. Their normal preview, save and access checks still apply. The worker alone gets WebAssembly execution. Do not enable analytics or session replay on document content.
- Before rollout, validate access and studio changes in the signed-in application, compare against the original on representative permissioned handwriting, displays and documents, and review failed reads, exact decimal and currency matches, memory and latency on actual devices. Verify the model distribution terms and the hosting budget for large static files.
- To remove the controls, rebuild with the flag unset and omit public/document-review/v1. No database rollback is required.
