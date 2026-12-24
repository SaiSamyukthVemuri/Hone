# Layout and behavior

Start from `components/ui`: `PageHeader`, `Card`, `Button`, `FieldLabel`, `SegmentedControl`, `Option`, `Switch`, `StatusPill`, `EmptyState`, `ErrorState`, `SuccessState`, `Skeleton`. If a shared component is wrong, fix it there when that is in scope. Do not copy it.

## Layout

- The main task is visible without scrolling on a 14-inch laptop (1440 x 900 with browser bars).
- Use the shared page container and its width before you wrap or truncate. No narrower box inside it, except for long reading text.
- One border level. A card inside a card means one of them is spacing.
- Siblings share height, edges and baseline.
- Nothing moves on load, hover or selection. Reserve the space. Do not change font weight to show selection.
- Colour carries a state. No gradient, glow, pulse, decorative icon or sparkle. A coloured left border is only for a clinical caution or a practitioner or service colour.

## Rows and lists

- A row that opens something is one target, looks pressable before hover, and works with the keyboard. Its own buttons stay separate targets.
- Summary first. A long secondary list gets Show more.
- Details open inline or in one drawer. Never a dialog on a dialog. Closing returns to the same place, scroll and focus.
- Filters and tabs survive refresh and Back, in the address when they are not sensitive. Names, emails, search terms and private links never go into an address.

## Forms

- Ask only for what is needed now. Fill in what Hone already knows.
- Show an error beside its field and keep what was typed.
- A press is acknowledged at once. Confirm only what is hard to undo.

## States

- Loading: one skeleton in the shape of the result. Never an empty state first, never one skeleton after another.
- Empty: say what is empty, with an action only when this person can add it now.
- Failed: say so, and offer to try again. A failed read is never shown as empty or zero.
- Not applicable: show nothing.
