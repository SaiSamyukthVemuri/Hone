# Monthly review

Open Business → Analytics → Sources → Monthly review as a studio owner.
Select a closed month in the studio’s time zone. This is a whole-studio
report. It does not inherit the team member filter on Sources.

## Checks and coverage

The existing appointment reader checks history through yesterday. Its limit
is fewer than 10,000 appointments. A failed read, count mismatch, missing
client, unknown status or duplicate ID prevents a report. Completions for
one client at the same instant may be duplicates. Review them in Calendar
before using the totals. Missing services, durations, past confirmed
appointments and incomplete payment or referral evidence appear as counts.

Only completed visits qualify as client history. Outstanding outcomes can
change the results when corrected. The report reads current records, so
a later correction or refund can change the numbers for an earlier month.
The reads are separate and cannot guarantee one transactionally consistent
snapshot. The counts cannot detect appointments never entered into Hone.

## What changed

Compare the selected month with the previous six complete months. Each
baseline month needs at least ten appointments. Bookings count all scheduled
appointments by visit date, including cancellations and missed visits.
Cancellations use the share of bookings and require ten bookings in the
selected month too. Amounts use the studio currency. The statement ledger
excludes fully refunded card charges from collected amounts. Partial refunds
reduce net collections once. Fees count in these monthly totals.

The usual value is the median after adjusting totals to the selected month’s
length. Flag changes of at least 25% of that median and three median absolute
deviations. Minimum differences are five appointments, five percentage points
equivalent to at least three cancellations, $50 refunded or $100 net collected.
These are review prompts. Sparse history or unavailable evidence suppresses
the affected comparison. There is no outbound alert.

## Value by source

Group clients by their first recorded completed visit in the selected month.
Use its reported referral source for all returns. Include the first day and
stop before day 30, 60, 90, 180 or 365 counted from day zero. Two visits
on one day add their payments but count as one visit date. Count a return
once, on the first later visit date. Show the number of clients who have
had the full observation period beside each average. Unknown payments
withhold that average. No lifetime value is extrapolated.

Value is money kept on completed treatment visits, including recorded tax
and tips, after applicable refunds. It excludes cancellation fees. Enter
the whole month’s acquisition spend for each source in the studio currency.
The input stays in the browser until the page changes. Cost per client is
spend divided by all new clients. After everyone has the full window, subtract
spend from the group total. Divide this difference by spend to get the net
return percentage. Zero spend has no percentage. Other operating expenses
are outside the calculation. These are attributed receipts, not net profit.

## Compare saved forecasts

Choose **Forecast upcoming service value** on Monthly review. The forecast
uses current bookings and the past 12 weeks of activity. It starts tomorrow
in studio time, even when reviewing a previous month. Use **Save forecast**
to download a copy when both estimates have service prices. Save a file each month to keep a comparison history. Keep these files
private. Each holds the issue date, studio and service IDs, currency, original
list prices and forecast ranges. It contains no client, appointment or chart
details. Forecast files are supplied by the owner and can be edited. Hone
does not certify their origin or automatically retain them.

Choose files from this studio in Forecast accuracy. Use up to 36 distinct
issue dates and 480 KB in total. The authenticated comparison reads the
saved estimates and returns aggregate results. The 30 and 90 day periods
start the day after issue. Outstanding appointments prevent a final score.
Missing original prices withhold service value. The difference is actual
minus typical. Absolute error is divided by actual when nonzero. Actual
service value uses original list prices for completed appointments. The
time comparison uses scheduled minutes of completed appointments.
Neither measure estimates cash receipts.

## Operational scope

No migration, write, background job, model service or provider call is
required. The signed-in owner session and studio determine all reads.
The entry link disables prefetch. Ledger reads run only in this report,
in sequential batches of 240 appointments using Hone’s existing readers.
Forecast generation runs only when requested. Reverting the report removes
both the download and comparison controls. Files owners have saved remain
on their devices.
