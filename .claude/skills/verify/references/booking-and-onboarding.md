# Booking and onboarding: what to try

For booking, moving, cancelling, the waitlist, invitations, studio setup and sign-up. Each fault named here was really found in Hone and fixed.

**The time on the screen is the time that is stored**
- Set the device to another zone than the studio, book, then read the stored time. The browser sends what was typed; only the server turns it into a moment (`lib/booking/typed-time.ts`): `tests/app/calendar/visit-time-from-old-browser.test.ts`.
- Change the day while the page is still loading. The first day's times replaced those of the chosen day, and the visit was booked on the wrong day: `tests/app/clients/book-appointment-date-change.test.ts`.
- Try both days on which the clocks change: `tests/lib/booking/tz-dst-two-pass.test.ts`.

**An offered time can be booked**
- Take a time from every list you changed and finish the booking. "Any available" offered times that no practitioner could take. The list and the confirmation must use the same rule: `tests/lib/booking/public-slot-range.test.ts`.

**There is more than one way in**
- Calendar, client page, public page, first visit, portal rebooking and waitlist invitation are separate paths, listed in `docs/04_BOOKING_AND_PORTAL_FLOWS.md`. A rule added to one was missing in another: a studio that makes all bookings itself still accepted first visits (`tests/app/book/first-visit-studio-managed.test.ts`).
- Studios use either the newer or the earlier booking steps. Say which one you tested, and try a waitlist invitation on both: the newer steps once refused every invitation.
- A matching email does not prove who somebody is. A new booking never joins an existing client's record because of it.
- Change the booking policy while a client is at the last step. They must agree to the new words: `tests/app/book/finish-sign-intake-mounted.test.ts`.
- For locks in the waitlist commands use the skill `verify-waitlist-lock-order`.

**Invitations**
- Try one address invited by two studios: `tests/lib/auth/pending-invitation-lookup.test.ts`.
- Try an expired invitation. It can still say "pending" in the table, and so it held a team seat and blocked a purchase. Compare `expires_at` too: `tests/db/invitations-per-studio-expiry-0447.db.test.ts`.

**Setup says "Done" only when it is**
- Open setup for a studio with nothing filled in, one with treatments but no hours, one closed to new clients, and one whose read fails. It said "Done" while nobody could book, and a closed studio could never finish: `tests/lib/onboarding/booking-page-signal.test.ts`.
- Lose the request on the way: the typed details stay, and the page never claims to be finished: `e2e/onboarding.spec.ts`.

**Where the harnesses are**
- From invitation to money in Books: `e2e-payment/new-studio-full-journey.spec.ts`. Public booking: `e2e/portal-v6-booking-steps.spec.ts`, `tests/db/public-booking-slot-parity.db.test.ts`.
