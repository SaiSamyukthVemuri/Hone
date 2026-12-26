"use client";

import { Suspense, use, useCallback, useMemo, useRef, useState, type ReactNode } from "react";

import { PendingLink } from "@/components/pending-link";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { Button } from "@/components/ui/button";
import { ErrorState } from "@/components/ui/feedback-state";
import { Panel } from "@/components/ui/panel";
import { Skeleton } from "@/components/ui/skeleton";
import type { PracticeFinanceData } from "@/lib/practice-finance/data";
import type { OutstandingRead } from "@/lib/practice-finance/outstanding";
import { rangeLabel } from "@/lib/practice-finance/format";
import type { Overview } from "@/lib/practice-finance/overview";
import type { Period } from "@/lib/practice-finance/period";
import { revenueForPeriod } from "@/lib/practice-finance/revenue";
import { covers, overviewRange, type ServiceBook, type ServiceBookRead } from "@/lib/practice-finance/service-book";

import type { OverviewReads, PracticeFinanceApi } from "./api";
import { MonthsLoading } from "./bits";
import { Collected } from "./collected";
import { FitTogether } from "./fit-together";
import { LookingAhead } from "./looking-ahead";
import { OutstandingBalances, OutstandingNote, outstandingReach } from "./outstanding";
import { ServiceValue, ServiceValueSkeleton } from "./service-value";
import { Sheet } from "./sheet";
import { VisitLines, type VisitDrill } from "./visit-lines";

const HEADING = "text-base font-semibold";

function Loaded<T>({ read, children }: { read: Promise<T>; children: (value: T) => ReactNode }) {
  return children(use(read));
}

function BookFailed({ what, reason, onRetry }: { what: string; reason: Extract<ServiceBookRead, { ok: false }>["reason"]; onRetry: () => void }) {
  if (reason === "refused") return <ErrorState title="Only the studio owner can see this" description="Reload the page if you switched studios in another tab." />;
  if (reason === "too_many") return <ErrorState title="There are too many visits to add up here" description="No total is shown, because it would leave some visits out." />;
  if (reason === "too_long") return <ErrorState title="These dates are too long to add up here" description="Choose dates that cover one year or less." />;
  return <ErrorState title={`${what} couldn't be read`} description="This does not mean it is zero." retry={{ onRetry }} />;
}

type Again<T> = { readonly of: Promise<unknown>; readonly read: Promise<T> };
const newest = <T,>(first: Promise<T>, again: Again<T> | null): Promise<T> => (again?.of === first ? again.read : first);

function PanelSkeleton({ label, className }: { label: string; className: string }) {
  return <div role="status" aria-label={label} className={cx("flex flex-col gap-3", className)}><Skeleton className="h-8 w-40" /><Skeleton className="w-full flex-1" /></div>;
}

export function OverviewHome({ data, api, reads, period, overview, children }: { data: PracticeFinanceData; api: PracticeFinanceApi; reads: OverviewReads; period: Period; overview: Overview; children: ReactNode }) {
  // Constraint: a second try belongs to the read it replaced, so new figures from the server always win.
  const [serviceAgain, setServiceAgain] = useState<Again<ServiceBookRead> | null>(null);
  const [owedAgain, setOwedAgain] = useState<Again<OutstandingRead> | null>(null);
  const service = newest(reads.service, serviceAgain);
  const owed = newest(reads.owed, owedAgain);
  const [drill, setDrill] = useState<VisitDrill | null>(null);
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState(false);
  const [asked, setAsked] = useState<(Period & Again<ServiceBookRead>) | null>(null);
  const { currency, taxLabel } = data.studio;
  const today = data.todayLocal;
  const openDrill = useCallback((d: VisitDrill) => { setDrill(d); setOpen(true); }, []);
  const close = useCallback(() => setOpen(false), []);
  const readVisits = (p: Period) => api.loadServiceBook(p.start, p.end).catch((): ServiceBookRead => ({ ok: false, reason: "read_failed" }));
  const loaded = overviewRange(today);
  const retryService = () => setServiceAgain({ of: reads.service, read: readVisits(loaded) });
  const inFirstRead = covers(loaded, period);
  const askForSteps = () => { focusToggle.current = true; setAsked({ ...period, of: reads.service, read: readVisits(period) }); setSteps(true); };
  const stepsRead = inFirstRead ? service : asked && asked.of === reads.service && asked.start === period.start && asked.end === period.end ? asked.read : null;
  const paid = useMemo(() => revenueForPeriod(data.revenue, period), [data.revenue, period]);
  const focusToggle = useRef(false);
  const toggleRef = useCallback((el: HTMLDivElement | null) => { if (el && focusToggle.current) { focusToggle.current = false; el.querySelector("button")?.focus(); } }, []);
  const retryOwed = () => setOwedAgain({ of: reads.owed, read: api.loadOutstanding().catch((): OutstandingRead => ({ status: "failed" })) });
  const withBook = (what: string, show: (book: ServiceBook) => ReactNode, read = service, onRetry = retryService) => (
    <Loaded read={read}>{(r) => (r.ok ? show(r.book) : <BookFailed what={what} reason={r.reason} onRetry={onRetry} />)}</Loaded>
  );

  return (
    <div className="flex flex-col gap-4">
      <section id="service-value" aria-labelledby="service-value-title" className="flex scroll-mt-24 flex-col gap-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <h2 id="service-value-title" className={HEADING}>Service value</h2>
          <PendingLink href="/financials?period=month" className={cx("inline-flex min-h-[44px] items-center rounded-sm text-sm underline underline-offset-4 pointer-fine:min-h-8", FOCUS_RING)}>Payment counts in Financials</PendingLink>
        </div>
        <Suspense fallback={<ServiceValueSkeleton />}>{withBook("Service value", (book) => <ServiceValue book={book} currency={currency} onOpen={openDrill} />)}</Suspense>
      </section>

      <Collected loading={data.loadingMonths} revenue={data.revenue} period={period} today={today} currency={currency} taxLabel={taxLabel} moneyIn={overview.ok ? overview.current : null} onOpen={openDrill} />

      <Panel title="Outstanding payments" aside={<Suspense fallback={null}><Loaded read={owed}>{(r) => (r.status === "ok" ? outstandingReach(r) : null)}</Loaded></Suspense>}>
        <Suspense fallback={<PanelSkeleton label="Loading balances" className="h-64" />}>
          <Loaded read={owed}>{(r) => (r.status === "ok" ? <OutstandingBalances owed={r} revenue={data.revenue} currency={currency} />
            : r.status === "off" ? <p className="text-sm text-fg-muted">The list of balances still owed is not turned on for your studio yet. Unpaid visits are not counted as money collected.</p>
              : <ErrorState title="Balances couldn't be read" description="This does not mean nothing is owed." retry={{ onRetry: retryOwed }} />)}</Loaded>
        </Suspense>
        <OutstandingNote href={data.outstandingHref} />
      </Panel>

      <h2 className={cx(HEADING, "pt-2")}>Performance</h2>
      {children}

      <Panel title="Looking ahead">
        <Suspense fallback={<PanelSkeleton label="Loading scheduled visits" className="h-80" />}>{withBook("Scheduled value", (book) => <LookingAhead book={book} currency={currency} onOpen={openDrill} />)}</Suspense>
      </Panel>

      <Panel title="How the numbers fit together" aside={rangeLabel(period)}>
        {!paid.ok && paid.months.some((x) => data.loadingMonths?.includes(x)) ? <MonthsLoading /> : !paid.ok ? <p className="text-sm text-fg-muted">Payments aren&apos;t available for all of these dates, so the steps can&apos;t be shown.</p>
          : !paid.entriesComplete ? <p className="text-sm text-fg-muted">Some payments in these dates are only known as a monthly total, so they can&apos;t be matched to visits.</p>
            : stepsRead === null ? (
              <>
                <p className="text-sm">See why booked service value, completed service value and net collected are different for these dates.</p>
                <Button className="self-start" aria-expanded={false} onClick={askForSteps}>Show the steps</Button>
              </>
            ) : (
              <Suspense key={`${period.start}:${period.end}`} fallback={<PanelSkeleton label="Loading the steps" className="h-40" />}>
                {withBook("The steps", (book) => <FitTogether book={book} paid={paid} period={period} currency={currency} taxLabel={taxLabel} expanded={steps} onExpanded={setSteps} toggleRef={toggleRef} onOpen={openDrill} />, stepsRead, inFirstRead ? retryService : askForSteps)}
              </Suspense>
            )}
      </Panel>

      <Sheet open={open} title={drill?.title ?? ""} onClose={close} wide>{drill ? <VisitLines key={drill.title} drill={drill} currency={currency} /> : null}</Sheet>
    </div>
  );
}
