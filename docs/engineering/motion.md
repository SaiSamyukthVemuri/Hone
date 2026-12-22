# Motion

How a screen uses the shared motion layer. The rules are in `DESIGN.md` (laws 12 to 14, *Motion*).
The code is `app/motion.css`, `components/motion/` and `components/ui/`.

## What you get without doing anything

- Every `transition*` utility runs at 180ms, `ease-out`.
- Links, buttons, summaries, tabs and radio or checkbox labels ease their colours and answer a press.
  Rows and text links tint. A leaf control with a rounded box also scales to .98.
- A bordered, rounded control gets a hover fill if it has none of its own.
- Every `<details>` opens and closes smoothly, and every native `<dialog>` fades.
- Reduced motion, print and disabled controls are handled.

A choice is the exception to the easing: a toggle, a tab in a `nav` and a radio label change colour at once, because dark on
light turning into light on dark goes through grey on grey. Say which one is chosen with `aria-pressed`, `aria-selected`
or `aria-current`. The style depends on it, and so does a screen reader.

Do not write a duration in a class or a style. Delete `duration-150`, `duration-200` and similar.
A control that must stay still can say `transition-none active:scale-100`.

## Interactive card

One link covers the card. Other controls inside it need `relative` so they stay on top.

```tsx
import { Card } from "@/components/ui/card";
import { COVER_LINK } from "@/components/ui/control-base";

<Card interactive>
  <Link href={href} className={COVER_LINK}>Ada Example</Link>
  <p>Next visit Tuesday</p>
</Card>
```

If the card itself is the link or button, use the class: `<Link className={cx("rounded-xl border border-line bg-surface p-4", INTERACTIVE_CARD)}>`.
A card that goes nowhere stays a plain `Card`.

## Interactive row

Works on a link, a button, a `<li>` or a `<tr>`. A row with no link or button inside does not react.

```tsx
import { INTERACTIVE_ROW } from "@/components/ui/control-base";

<tr className={INTERACTIVE_ROW}>
  <td><Link href={href}>Ada Example</Link></td>
</tr>
```

## Tabs

Keep the indicator mounted on every tab. It fades and widens in place, so nothing shifts.

```tsx
<button role="tab" aria-selected={active} className="relative …">
  {label}
  <span aria-hidden className={cx("absolute inset-x-0 -bottom-px h-0.5", tabIndicatorClass(active))} />
</button>
```

## Content that replaces other content

`ContentSwap` puts a light tint behind its content when `swapKey` changes and fades the tint away. The words are never
faded, so they can be read from the first frame. It never remounts and does nothing on first render.

```tsx
import { ContentSwap } from "@/components/motion/content-swap";

<ContentSwap swapKey={tab}>{panel}</ContentSwap>
<ContentSwap swapKey={rows ? "ready" : "loading"}>{rows ? <Rows rows={rows} /> : <RowsSkeleton />}</ContentSwap>
```

For content that replaces a Suspense fallback, add `reveal` inside the boundary: `<ContentSwap reveal>…</ContentSwap>`.
The tint shows when the content arrives later. Content already in the server's page gets nothing.

## Something that opens and closes

Wrap the condition in `Presence` and name the moving parts.

```tsx
import { Presence } from "@/components/motion/presence";

<Presence>
  {open && (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center">
      <div aria-hidden data-motion="backdrop" className="absolute inset-0 bg-black/40" />
      <div role="dialog" aria-modal="true" data-motion="sheet" className="relative …">…</div>
    </div>
  )}
</Presence>
```

| `data-motion` | For | `data-motion-from` |
|---|---|---|
| `backdrop` | the dimmed layer | |
| `panel` | a centred dialog | |
| `sheet` | a bottom sheet on a phone, a centred panel from `sm` up | |
| `drawer` | a side drawer | `left` (default is right) |
| `menu` | a dropdown | `top-left`, `top-right`, `bottom` (default is top) |
| `toast` | a small notice | |

- When it closes, the last content stays for the exit, but it is inert, hidden from assistive tech and no longer
  `aria-modal` at once, and focus is back on the opener. Never wait for the exit before running an action.
- A panel, sheet, menu or native `<dialog>` fades in at its final size and place. It scales or slides only on the way
  out, when it is inert. So a 44px control is 44px from the first frame it can be pressed, and a press cannot land on
  something that was still moving. A drawer slides in from its edge.
- It takes no space of its own, but it is a `<div>`: do not put it directly inside a `<ul>`, `<tr>` or `<p>`.
- With a portal, put it inside: `createPortal(<Presence>…</Presence>, document.body)`.
- If the parent mounts the component only while it is open, the parent must hold the `Presence`, or there is no exit.
- `returnFocus={false}` when the component already gives focus back itself, or when focusing the opener opens it again.
- `open` can be passed when the children are always built: `<Presence open={open}>`.
- `usePresenceClosing()` is true while leaving. A component with its own key listener should stop listening then;
  `useDialogKeyboard` and `ConfirmDialog` already do.
- A native `<dialog>` needs no `data-motion`. If its content unmounts on close, wrap that content in
  `<Presence returnFocus={false}>`, or the box empties before it has faded.
- No blur on a backdrop: fading a full-screen blur drops frames.

## Success

Show it only after the server has confirmed, beside the words.

```tsx
import { SuccessCheck } from "@/components/ui/success-check";

<p role="status" className="flex items-center gap-1.5"><SuccessCheck /> Saved</p>
```

`still` draws no stroke. Use it for something that was already true when the page loaded.
Both `SaveStatus` components and `SuccessState` already include the tick. For a `SuccessState` that is already true
when the page loads, pass `mark={<SuccessCheck still />}`.

## Sections

Use a native `<details>`. A chevron turns with `DISCLOSURE_CHEVRON`.

```tsx
<details className="group">
  <summary className={cx("flex justify-between", DISCLOSURE_ROW_FEEDBACK)}>
    Hours <Chevron className={DISCLOSURE_CHEVRON} />
  </summary>
  …
</details>
```

## Chart marks

`CHART_MARK` eases `clip-path`, `translate`, colour, opacity and stroke. Size a bar with `clip-path: inset(…)`,
not with `width` or `height`.

```tsx
<span className={cx("block h-2 w-full", CHART_MARK)} style={{ clipPath: `inset(0 ${100 - pct}% 0 0 round 999px)`, background: color }} />
```
