# WALK-IN-CHECKOUT-01: check out a walk-in chart by linking it to a visit

| Field | Value |
|---|---|
| **Decision** | An owner checks out a walk-in chart by linking it to one appointment of the same client. Checkout then runs on that appointment, through the one Checkout dialog. Hone does not add a second, appointment-less payment path. |
| **Date** | 2026-12-17 |
| **Decided by** | Sam (operator), relayed by OPS on 2026-12-17: walk-in checkout is prepared for separate review. On 2026-12-25 it became part of the complete charting release. |
| **Status** | PROPOSED. Part of the charting release. `0516` is not applied to production, and the release does not merge, until the operator approves its apply. |
| **Scope of this record** | The database command, its rules, and the chart screen panel that calls it. The panel ships only after `0516` is applied. |

## The problem

A chart started with Log session (a walk-in) has no appointment. Every payment record in Hone is keyed on an appointment: settlements, visit bills, card attempts and the claim-once rule of `0477`. So the chart shows "Not linked to an appointment" and sends the owner to the Calendar, where no visit exists for that chart.

## Why link instead of a second payment path

- Settlements, refunds, receipts, tax snapshots and claim-once all resolve one visit from `coalesce(attempt.appointment_id, chart.appointment_id)`. Linking keeps every one of them unchanged.
- An appointment-less payment would need its own copy of each of those rules, and two copies drift.
- The owner already books the visit for a walk-in from the Calendar (or books it after the fact). Linking is the one missing step.

## The command: `public.link_chart_to_appointment(studio, chart, appointment)`

Callable by signed-in users only (`anon` and `service_role` are revoked). It returns one code and never raises for an expected refusal.

| Code | When |
|---|---|
| `linked` | The chart is now linked to the visit. |
| `already_linked` | The chart was already linked to this visit. Nothing changes. |
| `not_owner` | The caller is not an active owner of the named studio. |
| `not_found` | The chart or the visit is not in the named studio, or the chart is deleted. |
| `linked_elsewhere` | The chart is linked to another visit. A chart is never relinked. |
| `chart_finalized` | The chart is a legacy finalized or void record. |
| `different_client` | The visit is for another client. |
| `different_practitioner` | The visit is assigned to another practitioner. This matches `start_session`, which refuses the same case. |
| `not_checkout_eligible` | The visit is not confirmed or completed. |
| `appointment_has_chart` | The visit already has a live chart. |
| `chart_has_card_attempt` | A card attempt was made on the standalone chart. Linking it would move card money between visits. |

## Locks

1. `start_session`'s coalesce key (studio, client, practitioner, modality), from `0241`.
2. The visit's settlement key, as the settlement and charge commands take it.
3. The chart row, then the appointment row, `for update`.

Advisory locks come before row locks, in the order the other commands use, so no lock cycle is added.

**Open item.** A chart start for the same visit by another practitioner or another modality uses another coalesce key. It can race the `appointment_has_chart` check, and the visit then has two live charts. `start_session` already gives two charts in these cases today, without a link and without a race, so `0516` does not cause it and cannot close it: the check is missing in `start_session`. The visit is still paid once, because payment is recorded per visit. The database test proves each order on two connections. A unique index on live `sessions.appointment_id` would close it, but needs a check of hosted data first, so it is left for its own change.

## Order and rollback

- **ORDER:** apply `0516` before the application change that calls it. `0516` alone changes no behaviour. It sits below the highest number already applied to production, so its apply needs `--include-all`.
- **Rollback:** `supabase/rollbacks/0516_link_chart_to_appointment.down.sql` drops the command. Links it made stay, because each is an ordinary `sessions.appointment_id` value.

## Proof

- `tests/migrations/link-chart-to-appointment-0516.test.ts`: transaction, grants, lock order and refusal codes.
- `tests/db/link-chart-to-appointment.db.test.ts`: every code on a local stack, two simultaneous links, a double submit, that linking changes no money or visit row and leaves a finished chart finished (`0558`), plus the `anon` and `service_role` refusals. The CI database lane runs it.

## What the chart screen offers

An owner sees "Not linked to a visit" on an unlinked chart, in both charting views. Nothing is linked, completed or charged until they press a button, and linking takes no payment.

- **Visits offered:** the client's confirmed and completed visits on the chart's own studio day first, then today's, at most five. Only visits the command would accept are offered. A visit from another day is named with its date, because a link cannot be changed later.
- **No visit to use:** the owner is sent to book one for today. Hone books only future times, so a visit cannot be booked for an earlier day.
- **Visits could not be read:** the panel says so. It never says that there is no visit.
- **A price already recorded as paid on the chart:** the panel asks the owner to check it before taking payment again, because Checkout does not subtract that older record.

## Not decided here

- Whether linking should also book the visit when none exists. That needs a product decision.
