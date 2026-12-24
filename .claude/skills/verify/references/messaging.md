# Texts and emails: what to try

For anything that sends, schedules, retries or words a text or email. Never a real recipient. Each fault named here was really found in Hone and fixed.

**May this person be texted?**
- STOP belongs to the phone number, not to one client record. Put one number on two clients, let one send STOP, then trigger a confirmation and a reminder for the other: `tests/lib/sms/appointment-sms-phone-wide-stop.test.ts`.
- When the STOP list cannot be read, or is longer than one page, nothing goes to a stopped number: `tests/db/sms-stop-read-beyond-row-limit.db.test.ts`.
- Our reply to STOP is empty, because the carrier already confirms it: `tests/app/api/twilio-inbound-prospect-stop.test.ts`.
- A new kind of reminder must ask the choice the client made in the portal: `lib/portal/reminder-preferences.ts`.
- Newer studios cannot turn texts on yet, older ones keep their switches, and off always works. Try one of each: `tests/app/settings/new-studio-texts.test.ts`.

**When does it go out?**
- Reminder texts go between 8 AM and 9 PM in the studio's zone. Try an early visit, a late one, and a studio in another zone. Messages that are only waiting must not fill the batch and push out those that are due: `tests/app/api/cron/reminder-sms-quiet-hours.test.ts`.
- A job stops before its time limit, leaves the rest owed, and never claims a message it cannot finish: `tests/app/cron/lead-alerts-route.test.ts`.

**The second try**
- Refuse the first send, then run the job again some minutes later. A receipt that was refused once was never sent, because a link that changes on every read made the second try look like another message: `tests/lib/subscriptions/notice-email.test.ts`.
- Now lose the answer instead. The message may have arrived: keep the same key, and do not send again once the provider has forgotten that key (24 hours).
- "Nothing to send" can also mean "another try holds it now". Press the manual button while the job runs and count the messages: `tests/lib/email/renewed-owner-welcome.test.ts`.

**Is the message true?**
- Read the whole text with the feature it links to switched off. The reminder kept its portal link after the portal was turned off: `tests/lib/email/reminder-authority-parity.test.ts`.
- The screen says "sent" only when the provider took it. Let the send fail and read the words: `tests/components/invite-form-truthful-copy.test.ts`.

**Where the harnesses are**
- Browser runs use fakes: `e2e/helpers/twilio-egress.ts` (the last four digits of the number choose the outcome) and `e2e/helpers/resend-ledger.ts`. Count there what was sent. They prove Hone's side only, not the carrier, the registration or the delivery.
