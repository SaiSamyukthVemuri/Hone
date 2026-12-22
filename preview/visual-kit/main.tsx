import { StrictMode, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { LineChart } from "@/app/(app)/financials/analytics/charts";
import { Donut } from "@/components/charts/donut";
import { TrendChart } from "@/components/charts/trend-chart";
import { Button } from "@/components/ui/button";
import { DataDot } from "@/components/ui/data-dot";
import { DATA_TEXT, type DataTone } from "@/components/ui/data-tone";
import { EmptyState } from "@/components/ui/empty-state";
import { Explain } from "@/components/ui/explain";
import { ErrorState, SuccessState } from "@/components/ui/feedback-state";
import { MetricTile, MetricTileSkeleton, type MetricTileProps } from "@/components/ui/metric-tile";
import { Option, OptionGroup } from "@/components/ui/option";
import { Panel } from "@/components/ui/panel";
import { Progress } from "@/components/ui/progress";
import { RankBars } from "@/components/ui/rank-bars";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Sparkline } from "@/components/ui/sparkline";
import { StatusPill } from "@/components/ui/status-pill";
import { STATUS_TONE, type ProductStatus } from "@/components/ui/status-tone";
import { SwitchRow } from "@/components/ui/switch";
import { Trend } from "@/components/ui/trend";
import { money } from "@/lib/practice-finance/format";

import { categories, inAndOut, moneyIn, otherMonth, result, spending, visits, visitsBefore, week } from "./synthetic";
import "./preview.css";

const TONES: readonly DataTone[] = ["positive", "attention", "negative", "result", "comparison", "neutral"];
const CAD = { currency: "CAD" } as const;
const EXAMPLE_TEXT = { positive: "Money in, done", attention: "Needs a person", negative: "Overdue, failed", result: "Result, target", comparison: "Last year", neutral: "Nothing to do" } as const;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

const TILES: MetricTileProps[] = [
  { label: "Money in", tone: "positive", value: "$5,707.50", change: { bp: 1240 }, history: { values: moneyIn, label: "Money in over the last 12 months" }, href: "#money-in" },
  { label: "Spending", tone: "attention", value: "$2,875.87", change: { bp: 190, goodWhenUp: false }, history: { values: spending, label: "Spending over the last 12 months" }, onClick: () => undefined },
  { label: "Cash surplus", tone: "result", value: "$2,831.63", change: { bp: null }, history: { values: moneyIn, label: "Cash surplus over the last 12 months" } },
  { label: "Still owed", tone: "attention", value: null, unavailable: "The balance list could not be read.", href: "#owed" },
];
const COMPACT: MetricTileProps[] = [
  { size: "compact", label: "Visits today", tone: "result", value: "7", note: "2 still to come", href: "#today" },
  { size: "compact", label: "Money in today", tone: "positive", value: "$640.00", history: { values: moneyIn, label: "Money in over the last 12 days" }, href: "#money" },
  { size: "compact", label: "Unpaid visits", tone: "attention", value: "2", change: { bp: 5000, goodWhenUp: false }, onClick: () => undefined },
  { size: "compact", label: "Waiting list", value: "14" },
];

function Tiles() {
  return (
    <Section title="Metric tiles">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" data-set="tiles">{TILES.map((t) => <MetricTile key={t.label} {...t} />)}</div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4" data-set="tile-skeletons">
        <MetricTileSkeleton label="Money in" tone="positive" />
        <MetricTileSkeleton label="Spending" tone="attention" />
        <MetricTileSkeleton label="Cash surplus" tone="result" />
        <MetricTileSkeleton />
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-set="compact">{COMPACT.map((t) => <MetricTile key={t.label} {...t} />)}</div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-set="compact-skeletons">
        <MetricTileSkeleton size="compact" label="Visits today" tone="result" foot="note" />
        <MetricTileSkeleton size="compact" label="Money in today" tone="positive" />
        <MetricTileSkeleton size="compact" label="Unpaid visits" tone="attention" foot="change" />
        <MetricTileSkeleton size="compact" label="Waiting list" foot="none" />
      </div>
    </Section>
  );
}

function Charts() {
  const [view, setView] = useState<"inout" | "net">("inout");
  const [month, setMonth] = useState<"dec" | "nov">("dec");
  const parts = month === "dec" ? categories : otherMonth;
  return (
    <Section title="Charts">
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Panel title="Last 12 months" aside={<SegmentedControl kind="buttons" label="Chart view" value={view} onChange={setView} items={[{ key: "inout", label: "In and out" }, { key: "net", label: "Result" }]} />}>
          <TrendChart
            data={view === "inout" ? inAndOut : result}
            series={view === "inout" ? [{ name: "Money in", tone: "positive" }, { name: "Spending", tone: "attention" }] : [{ name: "Result", tone: "result", negativeTone: "negative" }]}
            format={CAD}
          />
        </Panel>
        <Panel title="Spending by category" aside={<SegmentedControl kind="buttons" label="Month" value={month} onChange={setMonth} items={[{ key: "nov", label: "Nov" }, { key: "dec", label: "Dec" }]} />}>
          <Donut parts={parts} total={parts.reduce((n, p) => n + p.value, 0)} format={CAD} centerLabel="Total" />
        </Panel>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Completed visits by date" aside="November">
          <LineChart idPrefix="kit-line" title="Completed visits by date" caption="Completed visits, each day in November." valueHeading="Visits" currentName="November" previousName="October" points={visits} previous={visitsBefore} formatValue={(v) => `${v} ${v === 1 ? "visit" : "visits"}`} formatTick={String} />
        </Panel>
        <Panel title="Where revenue comes from" aside="Opens each row">
          <RankBars
            format={(v) => money(v, "CAD")}
            onPick={() => undefined}
            rows={[
              { key: "a", label: "Face", value: 321000, sub: "41 visits", tone: "result" },
              { key: "b", label: "Body", value: 184000, sub: "18 visits", tone: "positive" },
              { key: "c", label: "Refunded packages", value: -24000, tone: "negative" },
              { key: "d", label: "Consultations", value: null, sub: "Treatment time unavailable" },
            ]}
          />
          <Explain>Money received for completed visits in this period, before processing fees.</Explain>
        </Panel>
      </div>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Panel title="Visits this week" aside="Opens each day">
          <TrendChart data={week} series={[{ name: "Visits", tone: "result" }]} format={{ one: "visit", many: "visits" }} />
        </Panel>
        <Panel title="Progress, trends and lines">
          <div className="grid gap-4 sm:grid-cols-3">
            <span className="flex flex-col gap-1 text-sm">On track<Progress shareBp={5800} tone="positive" label="Supplies budget used" /></span>
            <span className="flex flex-col gap-1 text-sm">Near limit<Progress shareBp={8450} tone="attention" label="Utilities budget used" /></span>
            <span className="flex flex-col gap-1 text-sm">Over<Progress shareBp={11300} tone="negative" label="Software budget used" /></span>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <Trend bp={1240} /><Trend bp={-410} /><Trend bp={-190} goodWhenUp={false} /><Trend bp={0} /><Trend bp={null} />
            <Sparkline values={moneyIn} tone="comparison" label="Last year" />
          </div>
        </Panel>
      </div>
    </Section>
  );
}

function Colours() {
  const statuses = Object.keys(STATUS_TONE) as ProductStatus[];
  return (
    <Section title="Colour meanings">
      <Panel title="Data colours">
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {TONES.map((t) => <li key={t} className="flex items-center gap-2 text-sm"><DataDot tone={t} className="h-3 w-3" /><span className={DATA_TEXT[t]}>{EXAMPLE_TEXT[t]}</span></li>)}
        </ul>
      </Panel>
      <Panel title="Status tones">
        <div className="flex flex-wrap gap-2">
          {statuses.map((s) => <StatusPill key={s} tone={STATUS_TONE[s]}>{(s.charAt(0).toUpperCase() + s.slice(1)).replaceAll("_", " ")}</StatusPill>)}
        </div>
      </Panel>
    </Section>
  );
}

function Controls() {
  const [scope, setScope] = useState<"mine" | "everyone">("mine");
  const [tab, setTab] = useState<"notes" | "photos">("notes");
  const [method, setMethod] = useState<"card" | "cash">("card");
  const [saving, setSaving] = useState(false);
  return (
    <Section title="Controls">
      <Panel title="Segmented control">
        <div className="flex flex-wrap items-center gap-4">
          <SegmentedControl kind="links" label="Calendar view" current="week" items={[{ key: "day", label: "Day", href: "#day" }, { key: "week", label: "Week", href: "#week" }, { key: "month", label: "Month", href: "#month" }]} />
          <SegmentedControl kind="buttons" label="Show appointments for" value={scope} onChange={setScope} items={[{ key: "mine", label: "Mine" }, { key: "everyone", label: "Everyone" }]} />
          <SegmentedControl kind="tabs" label="Visit record" value={tab} onChange={setTab} items={[{ key: "notes", label: "Notes", id: "tab-notes", controls: "panel-notes" }, { key: "photos", label: "Photos", id: "tab-photos", controls: "panel-photos" }]} />
        </div>
        {(["notes", "photos"] as const).map((k) => <p key={k} role="tabpanel" id={`panel-${k}`} aria-labelledby={`tab-${k}`} hidden={tab !== k} className="text-sm text-fg-muted">{k === "notes" ? "Notes from this visit." : "Photos from this visit."}</p>)}
      </Panel>
      <Panel title="Switch">
        <form className="flex flex-col divide-y divide-line">
          <SwitchRow name="reminders" label="Appointment reminders" description="Sent 24 hours before the visit." defaultChecked />
          <SwitchRow name="waitlist" label="Offer cancelled times to the waitlist" />
          <SwitchRow name="saving" label="Saving" pending={saving} checked={saving} onChange={() => { setSaving(true); setTimeout(() => setSaving(false), 1500); }} />
          <SwitchRow name="busy" label="Pending" pending defaultChecked />
          <SwitchRow name="off" label="Unavailable, off" description="Connect a phone number first." disabled />
          <SwitchRow name="on" label="Unavailable, on" disabled defaultChecked />
        </form>
      </Panel>
      <Panel title="Options">
        <OptionGroup legend="How are they paying?" className="grid gap-2 sm:grid-cols-3">
          <Option kind="button" label="Card" description="Charge the card on file" selected={method === "card"} onClick={() => setMethod("card")} />
          <Option kind="button" label="Cash" description="Record cash taken today" selected={method === "cash"} onClick={() => setMethod("cash")} />
          <Option kind="button" label="Payment link" disabledReason="No phone number or email is saved." selected={false} onClick={() => undefined} />
        </OptionGroup>
        <OptionGroup legend="Tip" className="flex flex-wrap gap-2">
          {["No tip", "10%", "15%", "20%"].map((t) => <Option key={t} kind="radio" size="chip" name="tip" value={t} label={t} defaultChecked={t === "15%"} />)}
          <Option kind="radio" size="chip" name="tip" value="other" label="Other" disabled />
        </OptionGroup>
      </Panel>
    </Section>
  );
}

function States() {
  const [pending, setPending] = useState(false);
  const retry = () => { setPending(true); setTimeout(() => setPending(false), 1500); };
  return (
    <Section title="States">
      <div className="flex flex-col gap-3">
        <ErrorState title="Payments could not be loaded." description="Nothing was charged. Your other figures are up to date." retry={{ onRetry: retry, pending }} />
        <ErrorState title="This page could not be loaded." retry={{ href: "#retry" }} />
        <SuccessState title="Reminder saved." action={<Button size="sm">Undo</Button>} />
      </div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Panel title="Waitlist"><EmptyState inset title="No one is waiting." description="New requests from your booking page appear here." action={<Button>Add someone</Button>} /></Panel>
        <Panel title="Checkout"><SuccessState size="page" title="$145.00 paid" description="A receipt was sent by email." action={<Button variant="primary">Book the next visit</Button>} /></Panel>
      </div>
      <EmptyState title="No visits today" description="Booked visits appear here." />
    </Section>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <main className="min-h-screen bg-canvas text-fg">
      <div className="mx-auto flex max-w-6xl flex-col gap-8 px-4 py-6 sm:px-6">
        <h1 className="text-3xl font-semibold tracking-tight">Visual kit</h1>
        <Tiles />
        <Charts />
        <Colours />
        <Controls />
        <States />
      </div>
    </main>
  </StrictMode>,
);
