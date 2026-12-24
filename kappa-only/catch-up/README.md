# Kappa-only catch-up scripts

Never merge this branch to main and never run these files in production. OPS runs them on Kappa, one at a time.

| Script | Brings Kappa's file to | Run it |
| --- | --- | --- |
| `0506_catch_up.sql` | #2324 | Any time. Works with the current app and the new one |
| `0490_catch_up.sql` | #2270 | With the app build that holds #2270. The old app cannot save photo details after it |
| `0514_catch_up.sql` | #2325 | Any time. The current app treats the new `in_flight` answer as "claim failed" and sends nothing |
| `0501_catch_up.sql` | #2313 | Any time. The current app keeps working: it ignores the two extra receipt fields |

Each script first checks that the functions it replaces are exactly the ones in `b80b5a422`. If not, it stops and changes nothing, so a second run is refused. Each `.down.sql` is the way back and checks the same way.

Rows Kappa already holds keep every value. What is added:

- **0514, `first_claimed_at`:** a row claimed once gets its own claim time. A row tried more than once has lost its first time, so it gets a time old enough that it is never retried.
- **0501, `client_legal_name`:** empty on receipts already issued, because an issued receipt never changes.
- **0506:** no row changes. A studio that published only a design before the script still has no published wording until it publishes again or restores Hone's default.
