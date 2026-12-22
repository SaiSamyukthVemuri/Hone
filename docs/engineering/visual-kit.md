# Visual kit

Shared parts lifted from Books, for every screen. The colour meanings are in `DESIGN.md` (*Visual benchmark*).
To see every part in every state, build the sample page:

```bash
npx vite build --config preview/visual-kit/vite.config.mjs
node preview/financials/inline.mjs preview/visual-kit/dist preview/visual-kit/dist/visual-kit.html
```

Everything in `components/ui/` works in a server component. The charts in `components/charts/` are client components.
A server component can render a chart, but it cannot pass a function to one. Use the serializable forms shown below.

## Rules that apply to every part

- A figure that opens something gets `href` or `onClick`. Without either it is plain text and does not react.
- An unknown value is `null`, never `0`. The kit writes "Not available" and draws nothing.
- Pass a `tone`, never a colour. Always put a word next to it.

## Tones

| `DataTone` | Use for | Words in this colour |
|---|---|---|
| `positive` | money in, done, on track | `text-data-positive-fg` |
| `attention` | needs a person, spending, near a limit | `text-data-attention-fg` |
| `negative` | over, failed, overdue, refused | `text-data-negative-fg` |
| `result` | result, target, information, booked | `text-data-result-fg` |
| `comparison` | last year, a second series | `text-data-comparison` |
| `neutral` | nothing to do, the rest | `text-data-neutral-fg` |

The solids `attention` and `neutral` are under 3:1 on white. Use them for dots, bars and lines that have a label, not for icons that stand alone.
`DATA_TEXT[tone]` gives the class for words. `STATUS_DATA_TONE[statusTone]` gives the bar tone that matches a pill.

## StatusPill and STATUS_TONE

The pill has not changed. `STATUS_TONE` says which tone a common product status takes. Map your own state to one of its keys.

```tsx
import { StatusPill } from "@/components/ui/status-pill";
import { STATUS_TONE } from "@/components/ui/status-tone";

<StatusPill tone={STATUS_TONE.needs_action}>Needs a card</StatusPill>
```

| Tone | Statuses |
|---|---|
| `success` | `done`, `paid`, `active`, `on_track` |
| `warning` | `needs_action`, `waiting`, `near_limit` |
| `danger` | `overdue`, `failed`, `refused`, `over_limit` |
| `info` | `booked`, `information` |
| `neutral` | `nothing_to_do`, `cancelled`, `draft`, `off` |

Do not add clinical words to the table. A clinical state keeps its own component and wording.

## Panel

```tsx
<Panel title="Spending by category" aside={total}>…</Panel>
```

Leave 16px between panels (`gap-4`). Set `headingLevel` when the panel sits under another heading.

## MetricTile

```tsx
<MetricTile
	label="Money in"
	tone="positive"
	value={read.ok ? money(read.cents, currency) : null}
	unavailable="Payments could not be read."
	change={{ bp: read.changeBp }}
	history={{ values: read.months, label: "Money in over the last 12 months" }}
	href="/financials"
/>
```

- `size="compact"` is for the dashboard. `note` is a short line under the value.
- `history.shape="bars"` draws one small bar for each value, for amounts on separate days. Zero is a short grey mark.
- `change.goodWhenUp={false}` turns the pill colours around, for spending and unpaid balances.
- Leave 12px between tiles (`gap-3`).

`MetricTileSkeleton` has the same height as the tile it stands for. Say what the tile's last line holds:

```tsx
<Suspense fallback={<MetricTileSkeleton size="compact" label="Visits today" tone="result" foot="note" />}>…</Suspense>
```

`foot` is `"history"` (default), `"change"`, `"note"` or `"none"`.

## Trend, Sparkline, Progress, DataDot

```tsx
<Trend bp={1240} />                                             {/* Up 12.4% */}
<Trend bp={null} />                                             {/* No comparison */}
<Sparkline values={[4, null, 6]} tone="result" label="Visits over the last 3 weeks" />
<Progress shareBp={8450} tone="attention" label="Supplies budget used" />
<DataDot tone="comparison" /> Last year
```

`bp` and `shareBp` are basis points: 100 is 1%.

## RankBars

```tsx
<RankBars rows={[{ key: "face", label: "Face", value: 321000, sub: "41 visits", tone: "result", href: "/financials?area=face" }]} format={formatCents} />
```

Give each row an `href`, or give the list one `onPick(key)`.

## TrendChart

```tsx
<TrendChart
	data={months.map((m) => ({ key: m.key, label: m.label, tick: m.short, values: [m.inCents, m.outCents] }))}
	series={[{ name: "Money in", tone: "positive" }, { name: "Spending", tone: "attention" }]}
	format={{ currency: "CAD" }}
/>
```

- `values` follow the order of `series`. One or two series fit.
- `format` takes `{ currency }` for cents and `{ one: "visit", many: "visits" }` for counts. A client component may pass a function for cents.
- To open a month, give the point an `href`, or give the chart `onPick(key)`.
- `negativeTone` recolours the bars under zero.

## Donut

```tsx
<Donut parts={[{ key: "rent", label: "Rent", value: 185000, tone: "result" }]} total={185000} format={{ currency: "CAD" }} centerLabel="Total" />
```

Use `seriesTone(index)` for parts that have no meaning of their own. Fold small parts into one `neutral` part.

## Explain

```tsx
<Explain>Money received for completed visits, before processing fees.</Explain>
```

`summary` changes the question. Consent, legal, tax and money-accuracy wording may be folded here, never removed.

## SegmentedControl

```tsx
<SegmentedControl
	kind="links"
	label="Calendar view"
	current="week"
	pendingLabel="Loading view…"
	items={[{ key: "day", label: "Day", href: dayHref, "data-testid": "calendar-view-day" }, { key: "week", label: "Week", href: weekHref }]}
/>
<SegmentedControl kind="buttons" label="Chart view" value={view} onChange={setView} items={[{ key: "net", label: "Result" }, { key: "yoy", label: "Year over year" }]} />
<SegmentedControl kind="tabs" label="Visit record" value={tab} onChange={setTab} items={[{ key: "notes", label: "Notes", id: "tab-notes", controls: "panel-notes" }]} />
```

| `kind` | For | Announced as |
|---|---|---|
| `links` | a view with its own address | `aria-current="page"` in a `nav`. Use `as="group"` and `currentIs="true"` for a choice inside a page |
| `buttons` | a choice that redraws something on the page | `aria-pressed` |
| `tabs` | panels with `role="tabpanel"` | `role="tab"`, one tab stop, arrow keys |

Every segment is 44px high (`DESIGN.md` law 5). `compact` makes it 36px for a mouse or trackpad and leaves touch at 44px.
Ask for it only in a dense toolbar or beside a chart, never for the tabs that move between pages. With `segmentClass`, pass `SEGMENT_COMPACT`.

## Switch and SwitchRow

```tsx
<SwitchRow name="reminders" label="Appointment reminders" description="Sent 24 hours before the visit." defaultChecked={on} />
<Switch aria-label="Appointment reminders" checked={on} pending={saving} onChange={(e) => save(e.target.checked)} />
```

A switch is a checkbox underneath. It takes the same `name`, `value` and `defaultChecked`, and a form receives the same field.
Off sends nothing, as a checkbox does. If your action needs the word "false", keep building the `FormData` yourself.
`pending` ignores presses but keeps the focus and the value.

## Option and OptionGroup

```tsx
<OptionGroup legend="How are they paying?">
	<Option kind="button" label="Card" description="Charge the card on file" selected={method === "card"} onClick={() => setMethod("card")} />
	<Option kind="button" label="Payment link" disabledReason="No email is saved." selected={false} onClick={sendLink} />
</OptionGroup>
<OptionGroup legend="Tip" className="flex flex-wrap gap-2">
	<Option kind="radio" size="chip" name="tip" value="15" label="15%" defaultChecked />
</OptionGroup>
```

Use `kind="radio"` when a form sends the choice and `kind="button"` when the screen holds it. `disabledReason` disables the option and shows why.
The radio is transparent and lies over the tick mark, as a plain radio would. The words beside it are its label. A press on either one chooses the option. Do not put another control inside an option.

## Empty, error and success

```tsx
<EmptyState inset title="No one is waiting." description="New requests appear here." action={<Button>Add someone</Button>} />
<ErrorState title="Payments could not be loaded." description="Nothing was charged." retry={{ onRetry: reload, pending }} />
<ErrorState title="This page could not be loaded." retry={{ href: "/dashboard" }} />
<SuccessState title="Reminder saved." />
<SuccessState size="page" title="$145.00 paid" action={<Button variant="primary">Book the next visit</Button>} />
```

- Use `inset` inside a `Panel`, so there is no box in a box.
- Show `SuccessState` only after the server says yes. `mark` replaces the tick.
- Loading is a skeleton with the final shape, not a state component.

## Business analytics line chart

`LineChart` in `app/(app)/financials/analytics/charts.tsx` reads its values out through `components/charts/line-readout.tsx`.
The pointer reads the nearest point. The keyboard has one stop, and the arrow keys, Home and End move through the points.
`openData` renders the paper version with a plain key.
