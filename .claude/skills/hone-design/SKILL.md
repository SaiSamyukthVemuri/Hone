---
name: hone-design
description: How to design, change and review anything a person sees in Hone. Use before planning, building, delegating or reviewing a page, component, form, table, chart, dialog, drawer, setting, email, empty, loading or error state, mobile layout or customer-facing words, in the studio app, client portal, booking, Admin or public pages, also when the edit is made through the shell. Not for backend-only work.
---

# Hone design

Every Hone screen should look as if one experienced product designer made it. People use it between two appointments, often on a tablet, with a client in the room.

`DESIGN.md` holds the binding laws and the shared components. This skill is how to reach a design that keeps them. Where they disagree, `DESIGN.md` wins: keep the protection and report the conflict.

## Size the work first

- **Small** (a label, spacing, an alignment, less text): apply the rules below, look at the result, done.
- **Normal** (a feature, a new page): all four steps.
- **Major redesign**: read `references/redesign.md`. The owner chooses a design before any product code.

## Four steps

**1. Decide.** Finish this sentence before opening a component: "A [person] comes here to [one task], and must see [these facts] to do it." Open the nearest approved sibling page and use its pattern and its words.

**2. Remove.** Go through every element and ask what the person would do wrong without it. Nothing? Delete it. That covers text, counts, timestamps, tiles, badges for the normal state, borders, icons, charts of nothing and sections that do not apply. Say each fact once.

**3. Arrange.** One thing leads the view. Related things sit close, groups sit apart, a control sits beside what it changes. Type and space do this work before borders and colour. At most one filled button in a view, and it names its exact action.

**4. Look.** Open the rendered screen. Code that reads well can still look wrong. Use `references/review.md`.

## Never simplify away

Allergies and cautions, treatment history, consent, legal text, amounts, fees, tax, renewal terms, missing-data warnings, dates and times, who the practitioner and studio are, visible focus, touch size, error recovery, confirmations of consequential actions. Unknown is not zero. Unresolved is not unpaid. No studio money on the dashboard. A function that is switched off on purpose stays in the code.

## Load only what the task needs

| Task | Read |
|---|---|
| Words, labels, buttons, messages, emails | `references/copy.md` |
| Page structure, forms, rows, dialogs, loading and empty states | `references/layout-and-behavior.md` |
| Money, tables, charts | `references/money-and-charts.md` |
| Phone, tablet, keyboard, screen reader | `references/mobile-and-access.md` |
| Checking your own work or another's | `references/review.md` |
| A major redesign | `references/redesign.md` |

## Delegating and reporting

Put the path of this file in every brief for UI work. Functional checks belong to the normal test workflow: reuse its browser runs and pictures, and add no second one.

Report in a few lines: what you looked at, what you corrected, what evidence you reused, what is unverified, and any departure from these rules.
