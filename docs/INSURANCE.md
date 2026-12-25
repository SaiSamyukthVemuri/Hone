# Insurance

What a studio records about client insurance, and how a visit's insurance status is worked out. Off for every studio until the platform rollout `insurance` names it **and** its owner turns it on in Settings > Insurance.

## Rules

- Hone records. It never decides coverage, never writes a diagnosis or a code, and never sends anything to an insurer.
- "Verified" needs a recorded, recent answer that electrolysis is covered, or an approval with visits left. An active policy alone reads "Insurance". A failed or old check reads "Check", never as the last good answer.
- The status is worked out each time (`lib/insurance/status.ts`) and never stored.
- A finished visit keeps the insurance of its own date. Before a client's insurance changes, `insurance_keep_visits` writes down what each finished visit used.
- Editing a record corrects it, for past visits too, and every version stays in `insurance_history`. New insurance from a date is a replacement: visits from that day on use it, earlier ones keep the old one.
- An empty start date means the day the record was made. Insurance or an approval never claims earlier visits unless its start date says so.
- A visit counts once against an approval. Cancelled visits stop counting. A visit moved by the client, once or often, keeps the choice made for the first one. An approval entered late takes the finished visits of its own dates, except where somebody chose otherwise.
- A finished visit is judged by the check of its own day, so it never turns into a warning because time passed.
- Plan amounts keep the currency they were written in.

## Who can see it

| | Owner | Practitioner | Front desk |
|---|---|---|---|
| Client insurance, checks, approvals, documents | Yes | Only if the owner allows it | No |
| Insurers, billing details, provider numbers, history | Yes | No | No |
| Claims, superbills, month end, insurer payments, the insurance report | Yes | No | No |

The dashboard gets one word per visit. No insurer, number, diagnosis or amount is sent to it.

## Files

Private bucket `insurance-documents`. No signed-in person can read or write it directly: Hone's server signs one upload for the document a person started. The server reads the bytes and checks the type before the file can be opened. Each opening is noted in `insurance_history` first; only then does the server make a link, which works for one minute. Removing a file hides it from everyone; the stored bytes stay with the studio's records until a retention rule exists (HON-85).

## Money

There is one payment ledger, the visit's own bill. Insurance adds no second one.

| What happened | What Hone writes |
|---|---|
| The client pays a copay | An ordinary payment on the visit |
| A claim is prepared, sent or expected to pay | No money at all |
| The insurer pays | A confirmed outside payment on the visit, linked from `insurance_payments` |
| An agreed write-off | A lower version of the bill |
| The insurer pays more than the visit owes | The visit takes what it owes. The rest is kept as `credit_minor` to review and is not income |
| A payment is taken back | The payment's own reversal, and the bill goes back up |

- Money nobody has answered for shows as "not assigned". Hone never moves it to the client or charges a saved card for it.
- Statements, Books and commission read the same payments as before, so an insurer's payment counts once. Card fees come only from card payments.
- The same insurer payment entered twice is refused by its number. Every command carries a request id, so a retry changes nothing.
- An insured visit can be paid in parts even where the studio's split payment switch is off. Checkout suggests the copay on file, never the insurer's part.
- Checkout and the chart page never offer the full price of an insured visit to the card, and the amount received starts empty. The visit keeps its booked price. They say that insurance pays part and offer "Take the client's part", which fills in the copay on file.
- The server refuses a card charge outside the visit's bill on an insured visit, except where the visit is recorded as "Still owes". There, and on the visit's bill (card, cash or transfer), it takes no more than the client's part: the share on the claim, or else the copay on file, less what the client already paid or is paying. With neither on file it only refuses the whole price, also when the fee was reduced. Tax counts as part of each amount. A card payment is checked when it is prepared and again when it runs.
- Cash or a transfer recorded without a bill has no such limit: a client may have paid in full and wait for the insurer's money themselves.
- Turning insurance off, by the owner or the rollout, does not end this for a visit whose claim is still open, or was closed and the visit not changed to self-pay since (`insurance_claim_holds`, 0672). The owner turns insurance on again to finish the claim. Nothing can be written while it is off.
- When Hone cannot read whether a visit is insured, no payment can be prepared, charged or recorded. The page says so and offers "Check again". A database without these functions counts as "not insured".
- What is asked of the client (unpaid list, client statement) comes from `clientParts`: nothing while a claim is open or nobody has set the client's share, then only the unpaid rest of that share, also after the claim is closed. A visit that is changed to self-pay is the client's. Closing a claim without a share does not make the rest the client's: it stays not assigned, and the claim stays under Needs you until the share is set or the visit is changed to self-pay. Anything else open shows as "not assigned". The unpaid list and the statement show no balance when this cannot be read.
- An insured visit that only waits for its insurer is left off the owner's unpaid list. If that cannot be read, the list says it could not be loaded.
- CAD and USD are never added together.

## Claims

A claim keeps a copy of what it was prepared from: client, insurance, approval, chart time, provider numbers. A visit has one open claim for each insurance. Correcting a sent claim closes it and opens the next version; the old one and its reason stay. Sending is recorded, not done: Hone sends nothing. A visit with a claim, open or closed, cannot be set back from finished (0673).

The monthly worksheet is a plain CSV billing worksheet. It is **not** an Office Ally import file, and no screen says it is. An electronic file needs a real clearinghouse agreement and its own checks.

## The made-up insurer

`lib/insurance/clearinghouse` has the types a real connection would fill, and one simulated insurer. It appears on a claim only when `HONE_INSURANCE_SIMULATOR=1` **and** Stripe is in test mode. The member number picks the answer: `SIM-PAID`, `SIM-PART`, `SIM-DENIED`, `SIM-REJECTED`, `SIM-EXTRA`, `SIM-TWICE`, `SIM-DOWN`. Each step it takes is marked as a test in the claim's history. It makes no network call.

Made-up practices for Kappa: `scripts/ops/insurance-test-studios.sql`. Browser test: `e2e/insurance.spec.ts`.

## What a live connection still needs

The code side is one new file that fills the types in `clearinghouse/types.ts`. Everything it reports goes through the same commands a person uses. What is missing is not code:

1. **The owner picks a clearinghouse and signs its agreement**, a business associate agreement included. The comparison of 24 December 2026 recommends Stedi (82 of 100), then Claim.MD (67) and Office Ally (54), read from public pages only.
2. **HON-85 is settled**: where US health records are kept, for how long, and who can read them.
3. **An insurer's written yes** that it accepts this procedure from this studio and this kind of provider.
4. **Each studio is enrolled** with each insurer for claims and for payment statements.
5. **A real test account** passes: one claim, one rejection, one denial, one part payment and one repeated payment statement, compared with what the made-up insurer does.
6. **A server-only place for the key**, a signed webhook or a scheduled read, and a list of messages that matched no claim.

## Not claimed

Hone is not verified as HIPAA compliant. Use made-up records until HON-85 is settled.

Migrations: `0670`, then `0671` (needs `0620`, `0621` and `0622`), then `0672`, then `0673`. Undo them in the opposite order, with the files in `supabase/rollbacks`. To hide insurance without losing records, turn the rollout off.
