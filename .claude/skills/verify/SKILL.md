---
name: verify
description: How an engineer proves that a Hone change works before calling it done, handing it over, asking for review or recommending a release. Use when planning how to prove a change, before any completion report, after a material change to the code, and again after a compaction. Every change, sized to its risk; a wording change needs only a few lines.
---

# Prove it before you report it

Hone's reviews keep finding faults the author could have found in minutes: a missing fee shown as $0.00, a receipt that could never be sent, an alert that names a program that does not exist, a neighbouring screen nobody updated, a test that fails at the very commit handed over. Find yours first.

`ENGINEERING_STANDARDS.md` sets how much proof a risk needs, and `npm run ci:plan -- --json` gives the baseline. This skill never lowers either and adds no suite of its own.

## Before you build

Write one line: "It works when [who] does [what] and then sees or has [result]." Add the one or two ways it could be wrong that would hurt most. Those decide the checks.

## Check

1. **Run the changed thing** along the path its user takes, in the running app or its closest existing harness. Reading the code is not running it.
2. **Try to break it.** Take the cases that fit from this list of what has really slipped through:
   - unknown, missing or failed to load: does it say so, or show zero, "none" or nothing?
   - the second step: the retry, the later email, the renewal, the refund after the first success
   - pressed twice, answered late, or saved from a tab that was already open
   - another role, another studio, the switch turned off
   - every other place that shows or uses the same thing: search for it
   - every name you wrote (command, file, page, setting) exists
3. **Read what is stored**, not only the message on the screen.
4. **Fix and recheck** what the fix touches. For a bug, see the new test fail on the old code.
5. **Check the commit you hand over**, merged with current main when main moved: `npm run verify:changed`, then `npm run verify:prepush`.

Visible work also follows `.claude/skills/hone-design/SKILL.md`; one look serves both.
Read only the references for what you touch:

- subscriptions, tax, card payments, fees, Books: `references/money.md`
- studio records, roles, links, exports, database functions: `references/studio-isolation.md`
- texts, emails, reminders: `references/messaging.md`
- booking, waitlist, invitations, studio setup: `references/booking-and-onboarding.md`

## Reuse before you rerun

Targeted tests while you build. A database or browser suite once, on the final commit. A result belongs to its commit: after a change, read the difference, repeat what it can affect, and name the old commit for the rest. Where the exact head is required, an older result does not count. The same command failing twice for the same reason is a cause to find, not a third run.

## Say how far it is proven

Use these words, and only for what happened:

| Word | Means |
|---|---|
| Implemented | written, nothing proven |
| Static | types, lint and guards passed |
| Tested | unit, component or database tests passed |
| Local end to end | done as a user in a running app |
| Simulated provider | against a fake; says nothing about the real provider |
| Provider sandbox | the real provider's test account answered; say what it confirmed |
| Kappa | done on the test site, at that build |
| Owner accepted | the owner said so; note exactly what |
| Production deployed | live, not yet proven to work there |
| Production verified | seen working live, by permitted means |

## Report

Inside the normal handoff, never a second document. Skip a heading with nothing under it; a small change needs three lines.

- **Works now:** what the user can do, with branch and commit
- **Proven:** word from the table, what was done, what was seen
- **Found and fixed:** faults your own checks caught
- **Reused:** result and its commit
- **Not done:** each relevant check that did not run, and why. Skipped tests are not passed tests.
- **Risk and next step**

Put the path of this file in every engineering brief.
