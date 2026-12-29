# Studio planning

The four views use existing, studio-scoped records. They do not change charts,
send messages, hold appointment slots or post revenue. There is no background
job, new permission, database migration, model provider or cross-studio dataset.

## 1. Compare treatment dates

Open an area in Treatment Intelligence on a client profile. The comparison
uses the existing history of up to 200 sessions. It groups blocks by area,
side, modality and local date. Six dates are required. The last three are
compared with the previous three. Multiple visits on a date count as one day.
Tracked unfinished charts, future visits and deleted records are excluded.

Each period shows mean minutes and hair counts per treatment date, total
hairs divided by total minutes, and mean days between visits. A shared block or
an incomplete measurement withholds the affected value for the period. Laser
has no hair count. These are descriptions of recorded work. They do not establish
treatment efficacy or recommend equipment settings.

## 2. Review rebooking

In Analytics → Clients, open **Follow-up review**. It covers named clients seen
in the selected period before table filters. It uses existing studio-wide visit
histories and future bookings. The four groups show how many have rebooked by
days since their last completed visit. These are current snapshots.

Up to five unbooked clients whose gap exceeds 1.5 times their usual interval
appear in order of excess days. The existing filter opens the full list.
A single visit date is insufficient for an interval. Check for a completed
course or a planned pause before following up. The panel is owner-only and
excluded from the print layout.

## 3. Plan intake

In Analytics → Waitlist choose the consultation, then **Plan intake and
forecast revenue**. The planning read runs only on request. The owner supplies
total treatment hours for today and the next 27 local dates, including booked
treatment and excluding breaks and consultations. The initial occupancy target
is 90%. These inputs stay in the browser.

- Count clients whose first completed visit observed in 168 days was the
  selected consultation at least 29 days ago. Count treatment after it through
  day 28, including later appointments on the consultation date. Require 10
  consultations and five clients with treatment. Use the mean treatment minutes
  of those who started, including repeats.
- For each client set aside the larger of scheduled treatment in the window
  (including completed treatment today) and half their treatment minutes in the
  prior 56 days. Allow at least one start for recent first consultations and
  scheduled consultations. Reserve one start per outstanding invitation.
- Subtract those minutes from the occupancy target and round remaining starts
  down. Cap this round by starts, waiting entries and open invitation allowance.
  Owners must still check practitioner availability, duration and client fit.
- Estimate consultations over several rounds using observed conversion. Estimate
  the number of waitlist entries only with at least 20 distinct entries, no
  re-invitations, five linked bookings still standing and no unattributed
  conversions. Use studio-wide invitations issued 29–168 days ago. This assumes
  attendance at every uncancelled booking. It may underestimate demand for names.

## 4. Compare service revenue scenarios

The same page shows confirmed time and value over 30 and 90 days from tomorrow.
For estimates, require 24 completed visits in at least eight of the last 12
weeks. Draw 500 reproducible schedules in weekly blocks matched by weekday.
For confirmed bookings, use the sampled week's share of scheduled minutes
completed, counting cancellations and missed appointments as lost minutes.
Use the pooled share when a week has no attendance evidence. Add only sampled
demand above those adjusted bookings to avoid double counting.

Low, typical and high are the 10th, 50th and 90th percentiles. These are
scenarios at current service list prices. Discounts, special client pricing,
fees, tips, taxes, refunds, changes in staffing and holidays are outside the
model. Use Statements for payments collected. No real-studio accuracy study
has been performed. The intake assumptions do not change the revenue model.

## OPS review and release checks

- Review the shared retention helper and tests with PR #2610. If that work
  lands first, retain one identical copy. Recheck the profile and analytics
  changes against the current HON-109 branches before integration.
- Missing services, durations, incomplete reads and unresolved past bookings
  can suppress planning. Missing prices or currency withhold money. Missing
  invitation counts withhold the waitlist estimate. Do not substitute zeros.
- Run the repository checks, database suite and browser suite on a disposable
  local stack matching this branch. Use the [smoke checklist](../12_SMOKE_TESTS.md#studio-planning).
  Check owner and member access, both viewport sizes and the ordinary page
  without the planning query. Compare profile and analytics response times on
  the same fixtures before release.
- Keep release on hold until those checks and independent review pass. Roll
  back through the feature diff only. Preserve any independently merged
  retention helper. There are no stored estimates or schema changes to undo.
