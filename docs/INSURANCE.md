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

The dashboard gets one word per visit. No insurer, number, diagnosis or amount is sent to it.

## Files

Private bucket `insurance-documents`. No signed-in person can read or write it directly: Hone's server signs one upload for the document a person started. The server reads the bytes and checks the type before the file can be opened. Each opening is noted in `insurance_history` first; only then does the server make a link, which works for one minute. Removing a file hides it from everyone; the stored bytes stay with the studio's records until a retention rule exists (HON-85).

## Not claimed

Hone is not verified as HIPAA compliant. Use made-up records until HON-85 is settled.

Migration: `0670`. Rollback: `supabase/rollbacks/0670_insurance_records.down.sql`. To hide insurance without losing records, turn the rollout off.
